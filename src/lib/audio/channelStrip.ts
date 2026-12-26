import { STRIP_CONTROLS } from '../studio/stripControls';
import type { ControlMove } from './controlMoves';

/** A mixer move is made just before its beat, so the first hit is wholly in or wholly out, without a click. */
export const switchLead = .004;
export const switchTime = .001;
const LOW_MID = 250;
const MID_HIGH = 2500;
/** Browsers read the Q of a low- or highpass in decibels: this is the flat Butterworth shape. */
const FLAT = -3.0103;

type Moves = readonly Pick<ControlMove, 'from' | 'to' | 'start' | 'end'>[];
type Curve = { map?: (value: number) => number; exponential?: boolean };

/** Puts a control as it stands, and every move armed for it, on the audio clock. */
export function programParam(param: AudioParam, value: number, moves: Moves, now: number, { map = v => v, exponential }: Curve = {}) {
    const glide = (target: number, at: number) => exponential
        ? param.exponentialRampToValueAtTime(map(target), at) : param.linearRampToValueAtTime(map(target), at);
    param.cancelScheduledValues(now);
    if (moves.some(({ start, end }) => start <= now && now < end)) param.setValueAtTime(map(value), now);
    // A hand on the control: glide there, so it doesn't crackle.
    else param.setTargetAtTime(map(value), now, .01);
    for (const { start, end, from, to } of moves) {
        if (end <= start) {
            if (start > now) param.setTargetAtTime(map(to), Math.max(now, start - switchLead), switchTime);
            continue;
        }
        if (end <= now) continue;
        const begun = start <= now, first = begun ? value : from;
        if (!begun) param.setValueAtTime(map(from), start);
        // The filter turns from one kind into the other at 0.
        if (exponential && first * to < 0) glide(0, end - (end - Math.max(start, now)) * (to / (to - first)));
        glide(to, end);
    }
}

const filterNode = (context: BaseAudioContext, type: BiquadFilterType, hz: number, q = FLAT) => {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = hz;
    node.Q.value = q;
    return node;
};
const gainNode = (context: BaseAudioContext, value = 1) => {
    const node = context.createGain();
    node.gain.value = value;
    return node;
};
/** Takes one connection out. Strudel may have dropped the orbit, and with it the connection, already. */
export function letGoOf(from: AudioNode, to: AudioNode) {
    try { from.disconnect(to); } catch { /* It is apart already. */ }
}
/** Connects nodes one after the other and returns the last. */
const chain = (...nodes: AudioNode[]) => nodes.reduce((before, node) => before.connect(node));

/** Chrome and Edge add one block of 128 samples to every trip round a delay loop, which would let repeats drift. Measured once, in silence. */
let loopExtra = 128;
let loopMeasured: Promise<void> | undefined;
async function measureLoop(rate: number) {
    const length = 512, context = new OfflineAudioContext(1, 4 * length, rate), click = context.createBufferSource(), delay = context.createDelay(1);
    click.buffer = context.createBuffer(1, 1, rate);
    click.buffer.getChannelData(0)[0] = 1;
    delay.delayTime.value = length / rate;
    click.connect(delay).connect(gainNode(context)).connect(delay);
    delay.connect(context.destination);
    click.start();
    const heard = (await context.startRendering()).getChannelData(0);
    const second = heard.findIndex((sample, at) => at > length + 8 && Math.abs(sample) > .5);
    if (second > 0) loopExtra = second - 2 * length;
}

/** A delay to loop through. The way in makes up for the extra block, so every trip takes exactly the time asked for. */
function loopLine(context: BaseAudioContext) {
    const input = context.createDelay(1), delay = context.createDelay(4);
    void (loopMeasured ??= measureLoop(context.sampleRate).catch(() => {}));
    return { input, delay, setTime(seconds: number, at: number, glides = false) {
        const extra = loopExtra / context.sampleRate, time = Math.min(4, seconds) - extra;
        input.delayTime.value = extra;
        if (glides) delay.delayTime.linearRampToValueAtTime(time, at);
        else delay.delayTime.setValueAtTime(time, at);
    } };
}

type Loop = { start: number; end: number; seconds: number };

/**
 * Three-band isolator, filter and stutter for one channel, between two nodes that are already connected.
 * Until a control is first used, the sound passes untouched.
 */
export class ChannelStrip {
    /** The sum that the strip works on. */
    readonly input: GainNode;
    /** The sound after the strip. Its gain closes with the channel's mute, so a stutter falls silent too. */
    readonly out: GainNode;
    private plain: GainNode;
    private tone?: ReturnType<ChannelStrip['build']>;
    private loops: Loop[] = [];

    constructor(readonly context: BaseAudioContext, private from: AudioNode, private to: AudioNode) {
        this.input = gainNode(context);
        this.plain = gainNode(context);
        this.out = gainNode(context);
        chain(this.input, this.plain, this.out, to);
        letGoOf(from, to);
        from.connect(this.input);
    }

    private build() {
        const { context, input } = this;
        const gain = (value = 1) => gainNode(context, value);
        const pair = (type: 'lowpass' | 'highpass', hz: number) => [filterNode(context, type, hz), filterNode(context, type, hz)];
        const bands = { low: gain(), mid: gain(), high: gain() }, sum = gain(), shaped = gain(0);
        // Linkwitz-Riley, 24 dB per octave. The low band gets the phase shift of the upper crossover, so the three add up flat.
        const upper = pair('highpass', LOW_MID);
        chain(input, ...pair('lowpass', LOW_MID), filterNode(context, 'allpass', MID_HIGH, Math.SQRT1_2), bands.low, sum);
        chain(input, ...upper, ...pair('lowpass', MID_HIGH), bands.mid, sum);
        chain(upper[1], ...pair('highpass', MID_HIGH), bands.high, sum);
        const darken = filterNode(context, 'lowpass', 20_000), thin = filterNode(context, 'highpass', 10);
        const live = gain(), record = gain(0), slice = loopLine(context), loop = gain(0), again = gain(0);
        chain(sum, darken, thin, live, shaped);
        chain(thin, record, slice.input, slice.delay, loop, shaped);
        chain(slice.delay, again, slice.delay);
        shaped.connect(this.out);
        // The filters settle before they are heard.
        const now = context.currentTime;
        for (const [node, before, after] of [[this.plain, 1, 0], [shaped, 0, 1]] as const) {
            node.gain.setValueAtTime(before, now + .008);
            node.gain.linearRampToValueAtTime(after, now + .02);
        }
        return { ...bands, darken, thin, live, record, slice, loop, again };
    }

    program(control: 'low' | 'mid' | 'high' | 'filter', value: number, moves: Moves) {
        if (!this.tone && value === STRIP_CONTROLS[control].rest && !moves.length) return;
        const tone = this.tone ??= this.build(), now = this.context.currentTime;
        if (control !== 'filter') return programParam(tone[control].gain, value, moves, now);
        programParam(tone.darken.frequency, value, moves, now, { map: v => 20_000 * (80 / 20_000) ** Math.max(0, -v), exponential: true });
        programParam(tone.thin.frequency, value, moves, now, { map: v => 10 * 800 ** Math.max(0, v), exponential: true });
        // The more it is turned, the more it sings at the edge. At rest it is flat.
        for (const { Q } of [tone.darken, tone.thin]) programParam(Q, value, moves, now, { map: v => FLAT + 7 * Math.abs(v) });
    }

    /**
     * Plays one slice as it comes, records it, and repeats it until the next change. `seconds` is the slice that is on now
     * (0 for none) and begins at `line` unless it runs already.
     */
    stutter(seconds: number, line: number, changes: readonly { at: number; seconds: number }[]) {
        if (!this.tone && !seconds && !changes.length) return;
        const { live, record, slice, loop, again } = this.tone ??= this.build();
        const now = this.context.currentTime, rate = this.context.sampleRate, fade = .002, soon = now + fade;
        const later = changes.filter(change => change.at > now);
        const running = this.loops.find(item => item.start <= now && now < item.end);
        // While the tempo glides, the same slice comes out a little shorter or longer. The one that runs stays as it is.
        const kept = running && Math.abs(seconds / running.seconds - 1) < .1;
        const plan: Loop[] = [...(kept || !seconds ? [] : [{ at: Math.max(line, soon), seconds }]), ...later]
            .map(({ at, seconds }, i, all) => ({ start: at, end: all[i + 1]?.at ?? Infinity, seconds })).filter(item => item.seconds > 0);
        this.loops = [...(running ? [{ ...running, end: kept ? later[0]?.at ?? Infinity : seconds ? Math.max(line, soon) : soon }] : []), ...plan];
        for (const param of [live.gain, record.gain, loop.gain, again.gain, slice.delay.delayTime]) param.cancelScheduledValues(now);
        const turn = (node: GainNode, target: number, at: number) => {
            if (at <= now) return;
            node.gain.setValueAtTime(1 - target, Math.max(now, at - fade));
            node.gain.linearRampToValueAtTime(target, at);
        };
        for (const { start, end, seconds } of this.loops) {
            // A whole number of samples: anything else would dull the sound a little on every repeat.
            const length = Math.max(256, Math.round(seconds * rate)) / rate, second = start + length;
            if (start > now) slice.setTime(length, Math.max(now, start - 2 * fade));
            turn(record, 1, start);
            if (second >= end) { turn(record, 0, end); continue; }
            turn(record, 0, second); turn(live, 0, second); turn(loop, 1, second); turn(again, 1, second);
            if (end < Infinity) { turn(live, 1, end); turn(loop, 0, end); turn(again, 0, end); }
        }
    }

    /** Take the strip out and connect its neighbours again. */
    release() {
        letGoOf(this.from, this.input);
        // Nothing holds on to the nodes behind these two, so they go as well.
        for (const node of [this.input, this.plain, this.out]) node.disconnect();
        this.from.connect(this.to);
    }
}

/** An echo, a little darker and quieter each time. `follow` sets the time between repeats, now and at later moments. */
export function createEcho(context: BaseAudioContext, to: AudioNode) {
    const { input, delay, setTime } = loopLine(context), damp = filterNode(context, 'lowpass', 2600), again = gainNode(context, .54), out = gainNode(context, .85);
    chain(input, delay, damp, again, delay);
    chain(damp, out, to);
    return { input, out, follow(points: readonly { time: number; seconds: number; glides: boolean }[]) {
        delay.delayTime.cancelScheduledValues(context.currentTime);
        for (const { time, seconds, glides } of points) setTime(seconds, time, glides);
    } };
}

/** A short, deterministic stereo room impulse, allocated only when the return is used. */
export function createRoom(context: BaseAudioContext, to: AudioNode) {
    const length = Math.floor(context.sampleRate * 1.4);
    const buffer = context.createBuffer(2, length, context.sampleRate);
    let seed = 17;
    for (let ch = 0; ch < 2; ch++) {
        const samples = buffer.getChannelData(ch);
        for (let i = Math.floor(context.sampleRate * .014); i < length; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            samples[i] = (seed / 2147483648 - 1) * Math.pow(1 - i / length, 3);
        }
    }
    const input = context.createConvolver(), out = gainNode(context, 0);
    input.buffer = buffer;
    chain(input, out, to);
    return { input, out };
}

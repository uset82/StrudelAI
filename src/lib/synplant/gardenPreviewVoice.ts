import type { GardenTimbre } from '@/lib/studio/gardenComparison';
import { projectGardenEvent } from '@/lib/studio/gardenSoundEdit';
import type { ComparisonPhrase, ComparisonPhraseEvent } from './growVariations';
import type { loadGardenSample } from './gardenSamples';
import { gardenWheelRestPosition, type GardenFilterWheel } from './gardenFilterWheel';
import type { ResolvedGardenPatchControls } from './gardenPatchControls';

type Decoded = NonNullable<Awaited<ReturnType<typeof loadGardenSample>>>;

const bounds = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
type Controls = Record<string, number | string>;
const numeric = (controls: Controls, key: string, fallback: number) =>
    typeof controls[key] === 'number' ? controls[key] : fallback;

/** Only the selected sound enters this bus. Other members of a captured kit bypass it. */
export class GardenPatchBus {
    readonly input: GainNode;
    private readonly level: GainNode;
    private readonly panner: StereoPannerNode;
    private readonly pitch: ConstantSourceNode;
    private readonly roomSend: GainNode;
    private readonly capturedRooms: GainNode;
    private convolver?: ConvolverNode;
    private kitRoom?: ConvolverNode;
    private impulse?: AudioBuffer;
    private readonly sourcePans = new Map<StereoPannerNode, number>();
    private disposed = false;
    private controls: ResolvedGardenPatchControls = { pitchCents: 0, gain: 1 };

    constructor(private readonly ctx: AudioContext, private readonly output: AudioNode) {
        this.input = ctx.createGain();
        this.level = ctx.createGain();
        this.panner = ctx.createStereoPanner();
        this.roomSend = ctx.createGain();
        this.capturedRooms = ctx.createGain();
        this.pitch = ctx.createConstantSource();
        this.pitch.offset.value = 0;
        this.roomSend.gain.value = 0;
        this.input.connect(this.panner).connect(this.level).connect(output);
        this.panner.connect(this.roomSend);
        this.pitch.start();
    }

    bindRecordedRoom(source: AudioNode, amount: number, targeted: boolean) {
        if (amount <= 0) return;
        const send = this.ctx.createGain();
        send.gain.value = bounds(amount, 0, 1);
        if (targeted) {
            this.openRoom();
            send.connect(this.capturedRooms);
        } else {
            if (!this.kitRoom) {
                this.kitRoom = this.createRoom();
                this.kitRoom.connect(this.output);
            }
            send.connect(this.kitRoom);
        }
        source.connect(send);
        return () => send.disconnect();
    }

    bind(pitches: AudioParam[], panner?: StereoPannerNode) {
        for (const param of pitches) this.pitch.connect(param);
        if (panner) {
            this.sourcePans.set(panner, panner.pan.value);
            if (this.controls.pan !== undefined) panner.pan.value = 0;
        }
        return () => {
            if (!this.disposed) for (const param of pitches) this.pitch.disconnect(param);
            if (panner) this.sourcePans.delete(panner);
        };
    }

    // Fixed-seed stereo room impulse with decorrelated reflections and a short natural tail.
    private createRoom() {
        const ctx = this.ctx;
        if (!this.impulse) {
            const ir = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * 0.82), ctx.sampleRate);
            for (let channel = 0; channel < 2; channel++) {
                let state = channel + 37;
                const pcm = ir.getChannelData(channel);
                for (let i = 0; i < pcm.length; i++) {
                    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
                    const t = i / ctx.sampleRate;
                    if (t > 0.014) pcm[i] = (state / 0x80000000 - 1) * Math.exp(-8.5 * t);
                }
            }
            this.impulse = ir;
        }
        const room = ctx.createConvolver();
        room.buffer = this.impulse;
        return room;
    }

    private openRoom() {
        if (this.convolver) return;
        this.convolver = this.createRoom();
        this.roomSend.connect(this.convolver).connect(this.level);
        this.capturedRooms.connect(this.convolver);
    }

    set(next: ResolvedGardenPatchControls, immediate = false) {
        const previous = this.controls;
        this.controls = next;
        const set = (param: AudioParam, value: number) => {
            const now = this.ctx.currentTime;
            if (immediate) {
                param.cancelScheduledValues(now);
                param.setValueAtTime(value, now);
            } else param.setTargetAtTime(value, now, 0.014);
        };
        if (previous.pitchCents !== next.pitchCents || immediate) set(this.pitch.offset, next.pitchCents);
        if (previous.gain !== next.gain || immediate) set(this.level.gain, next.gain);
        if (previous.pan !== next.pan || immediate) {
            for (const [panner, native] of this.sourcePans) set(panner.pan, next.pan === undefined ? native : 0);
            set(this.panner.pan, (next.pan ?? 0.5) * 2 - 1);
        }
        if (next.room && !this.convolver) this.openRoom();
        if (previous.room !== next.room || immediate) {
            set(this.roomSend.gain, next.room ?? 0);
            set(this.capturedRooms.gain, next.room === undefined ? 1 : 0);
        }
    }

    clearTail() {
        this.kitRoom?.disconnect();
        this.kitRoom = undefined;
        if (!this.convolver) return;
        this.roomSend.disconnect(this.convolver);
        this.capturedRooms.disconnect(this.convolver);
        this.convolver.disconnect();
        this.convolver = undefined;
    }

    dispose() {
        this.disposed = true;
        this.clearTail();
        this.pitch.stop();
        this.pitch.disconnect();
        this.input.disconnect();
        this.level.disconnect();
        this.panner.disconnect();
        this.roomSend.disconnect();
        this.capturedRooms.disconnect();
        this.sourcePans.clear();
    }
}

function envelope(controls: Controls, duration: number, releaseOverride?: number) {
    const number = (key: string, fallback: number) => numeric(controls, key, fallback);
    const attack = bounds(number('attack', 0.001), 0.001, duration);
    const decay = bounds(number('decay', 0.001), 0.001, 10);
    const release = releaseOverride ?? bounds(number('release', 0.01), 0.01, 4);
    const sustain = bounds(number('sustain', controls.decay === undefined ? 1 : 0.001), 0.001, 1);
    const decayUsed = Math.min(duration - attack, decay);
    const held = 1 - (1 - sustain) * decayUsed / decay;
    const energy = (attack + decayUsed * (1 + held + held * held) + release * held * held) / 3
        + Math.max(0, duration - attack - decay) * sustain * sustain;
    return {attack, decayUsed, release, held, energy};
}

const sampleMatch = new WeakMap<AudioBuffer, Map<string, number>>();

// Estimate the exact hit's dry energy through the same low-pass and envelope.
// Caching by buffer and settings avoids repeating the scan for every loop hit.
function sampleEnergy(buffer: AudioBuffer, start: number, rate: number, duration: number, controls: Controls) {
    const cutoff = numeric(controls, 'cutoff', buffer.sampleRate / 2);
    const resonance = numeric(controls, 'resonance', 0);
    const env = envelope(controls, duration);
    const key = JSON.stringify([start, rate, duration, cutoff, resonance, env]);
    let cache = sampleMatch.get(buffer);
    if (!cache) {
        cache = new Map();
        sampleMatch.set(buffer, cache);
    }
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const from = Math.round(start * buffer.length);
    const count = Math.min(buffer.length - from, Math.ceil((duration + env.release) * rate * buffer.sampleRate));
    const omega = 2 * Math.PI * bounds(cutoff / rate / buffer.sampleRate, 0.0001, 0.499);
    const cos = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * 10 ** (resonance / 20));
    const b0 = (1 - cos) / (2 * (1 + alpha));
    const a1 = -2 * cos / (1 + alpha);
    const a2 = (1 - alpha) / (1 + alpha);
    let energy = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const pcm = buffer.getChannelData(channel);
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (let i = 0; i < count; i++) {
            const x = pcm[from + i];
            const y = b0 * (x + 2 * x1 + x2) - a1 * y1 - a2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            const t = i / (buffer.sampleRate * rate);
            let amp = env.held;
            if (t < env.attack) amp = t / env.attack;
            else if (t < env.attack + env.decayUsed) amp = 1 + (env.held - 1) * (t - env.attack) / env.decayUsed;
            else if (t > duration) amp *= 1 - (t - duration) / env.release;
            energy += (y * amp) ** 2;
        }
    }
    if (cache.size >= 64) cache.clear();
    cache.set(key, energy);
    return energy;
}

function waveRms(sound: string) {
    if (sound === 'square') return 1;
    if (sound === 'triangle' || sound === 'sawtooth') return 1 / Math.sqrt(3);
    return Math.SQRT1_2;
}

/** Render one frozen event, with a per-voice trim on altered events only. */
export function scheduleGardenPhraseVoice(ctx: AudioContext, output: AudioNode, start: number, seconds: number,
    event: ComparisonPhraseEvent, phrase: ComparisonPhrase, patch: GardenTimbre | undefined,
    sample: Decoded | undefined, frequency: number, noise: AudioBuffer, ended: () => void, wheel: GardenFilterWheel,
    patchBus?: GardenPatchBus, patchRelease?: number) {
    const originalEvent = {onset:event.onsetBeats / 4, duration:event.durationBeats / 4, note:event.note,
        sound:event.sampleToken, sampleIndex:event.sampleIndex, velocity:event.velocity, gain:event.gain ?? 0.8,
        controls:event.controls};
    const target = { trackId:phrase.trackId, drumVoice:phrase.targetSampleToken };
    const original = projectGardenEvent(originalEvent, target);
    // Performance controls are applied continuously by the selected voice bus; project only the static genes.
    const genes = patch && patchBus ? {synth:patch.synth, cutoffHz:patch.cutoffHz, resonance:patch.resonance,
        attack:patch.attack, decay:patch.decay} : patch;
    const controls = projectGardenEvent(originalEvent, target, genes);
    const targeted = phrase.trackId !== 'drums' || (phrase.targetSampleToken
        ? event.sampleToken === phrase.targetSampleToken
        : phrase.targetDrumVoice === undefined || event.drumVoice === phrase.targetDrumVoice);
    const number = (key: string, fallback: number) => numeric(controls, key, fallback);
    const originalSound = String(original.s ?? 'sine');
    const sound = String(controls.s ?? originalSound);
    const drumVoice = event.drumVoice;
    const isNoise = /^(pink|white|brown)$/.test(sound) || Boolean(drumVoice && drumVoice !== 'kick');
    const speed = bounds(Math.abs(number('speed', 1)), 0.05, 8);
    const rate = (sample?.playbackRate ?? 1) * speed;
    const begin = bounds(number('begin', 0), 0, 1);
    const end = bounds(number('end', 1), begin, 1);
    const sampleSeconds = sample ? (end - begin) * sample.buffer.duration / rate : Infinity;
    const duration = Math.min(seconds * bounds(number('clip', 1), 0.01, 8), sampleSeconds);
    if (!(duration > 0)) return null;

    let source: OscillatorNode | AudioBufferSourceNode;
    if (sample && sound === originalSound) {
        const buffer = ctx.createBufferSource();
        buffer.buffer = sample.buffer;
        buffer.playbackRate.value = rate;
        buffer.start(start, begin * sample.buffer.duration, (end - begin) * sample.buffer.duration);
        source = buffer;
    } else if (isNoise) {
        const buffer = ctx.createBufferSource();
        buffer.buffer = noise;
        buffer.loop = true;
        buffer.start(start);
        source = buffer;
    } else {
        const oscillator = ctx.createOscillator();
        oscillator.type = sound === 'triangle' || sound === 'square' || sound === 'sawtooth' ? sound : 'sine';
        oscillator.frequency.setValueAtTime(drumVoice === 'kick' ? 135 : number('freq', frequency), start);
        if (drumVoice === 'kick') oscillator.frequency.exponentialRampToValueAtTime(45, start + 0.075);
        oscillator.start(start);
        source = oscillator;
    }

    const env = envelope(controls, duration, targeted ? patchRelease : undefined);
    const originalEnv = envelope(original, duration);
    const changed = controls.s !== original.s || controls.cutoff !== original.cutoff || controls.resonance !== original.resonance
        || controls.attack !== original.attack || controls.decay !== original.decay;
    let trim = 1;
    if (changed) {
        if (sample && sound === originalSound) {
            trim = Math.sqrt(sampleEnergy(sample.buffer, begin, rate, duration, original)
                / Math.max(1e-12, sampleEnergy(sample.buffer, begin, rate, duration, controls)));
        } else {
            const waveTrim = drumVoice || isNoise ? 1 : waveRms(originalSound) / waveRms(sound);
            // Loudness-match the genes before applying the musician's intentional release override.
            trim = waveTrim * Math.sqrt(originalEnv.energy / envelope(controls, duration).energy);
        }
    }
    const peak = bounds(number('gain', 0.8), 0, 4) * bounds(number('velocity', 1), 0, 2)
        * bounds(number('postgain', 1), 0, 4) * bounds(trim, 0.25, 6) * (sample || drumVoice ? 0.88 : 0.55);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = bounds(number('cutoff', ctx.sampleRate / 2), 20, ctx.sampleRate / 2);
    lowpass.Q.value = bounds(number('resonance', 0), 0, 32);
    const releaseWheel = targeted ? wheel.attach(lowpass, gardenWheelRestPosition(lowpass.frequency.value)) : undefined;
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = bounds(number('hcutoff', 0), 0, ctx.sampleRate / 2);
    const panner = ctx.createStereoPanner();
    panner.pan.value = bounds(number('pan', 0.5) * 2 - 1, -1, 1);
    const level = ctx.createGain();
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(peak, start + env.attack);
    if (env.decayUsed > 0) level.gain.linearRampToValueAtTime(peak * env.held, start + env.attack + env.decayUsed);
    level.gain.setValueAtTime(peak * env.held, start + duration);
    level.gain.linearRampToValueAtTime(0, start + duration + env.release);
    const bus = targeted ? patchBus : undefined;
    const unbind = bus?.bind([source.detune], panner);
    const unbindRoom = patchBus?.bindRecordedRoom(panner, number('room', 0), targeted);
    source.connect(lowpass).connect(highpass).connect(level).connect(panner).connect(bus?.input ?? output);
    source.onended = () => {
        releaseWheel?.();
        unbind?.();
        unbindRoom?.();
        for (const node of [source, lowpass, highpass, level, panner]) node.disconnect();
        ended();
    };
    source.stop(start + duration + env.release);

    return (now: number) => {
        if (now < start) level.gain.cancelScheduledValues(now);
        else if (typeof level.gain.cancelAndHoldAtTime === 'function') level.gain.cancelAndHoldAtTime(now);
        else level.gain.cancelScheduledValues(now);
        level.gain.linearRampToValueAtTime(0, now + 0.012);
        source.stop(now + 0.018);
    };
}

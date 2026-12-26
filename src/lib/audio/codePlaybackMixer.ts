import { ensureCodeStemGate, ensureCodeStemInsert, ensureCodeStemOutput, getCodeMixerInput } from 'superdough';
import { CODE_ORBITS, CODE_STEMS } from '../studio/codeMixerRouting';
import { CODE_CHANNELS, controlRange, isMixValue, MIX_CONTROLS, type CodeChannel, type MixControl } from '../studio/stripControls';
import { ChannelStrip, createEcho, createRoom, letGoOf, programParam, switchLead, switchTime } from './channelStrip';
import { armMove, levelAt, planLevel, settledLevel, takeBackMoves, touch, type ControlMove } from './controlMoves';
import { ensureStudioMasterLimiter, getMeterChannels, getOutputAnalyser, getStudioMasterOutput, readStudioOrbitLevel } from './studioMeter';
import { sampleMeterTaps } from './studioMixerLevels';
import { playGates, type CodeMixerStrip, type Gate, type GateChanges, type GateCue } from './gateTimeline';
import { barBeats } from '../strudel/meter';
import { cycleOf, timeOf, type MusicClock } from '../strudel/tempoMap';
import type { InstrumentType } from '@/types/sonic';

export type CodeMixChannel = 'master' | InstrumentType | 'reverb';
export type { CodeMixerStrip, GateChanges };
type Strip = CodeMixerStrip;
type Mix = Record<CodeMixChannel, Strip>;
type StripChanges = Partial<Record<CodeMixChannel, Partial<Strip>>>;
type Clock = () => MusicClock | null;
type Move = { from: number; to: number; start: number; end: number; until?: number };

const laneOf = (channel: CodeMixChannel, control: MixControl) => `${channel}.${control}` as const;
/** Every control that a move can reach. */
export const MIX_LANES = CODE_CHANNELS.flatMap(channel => MIX_CONTROLS.map((control): [CodeChannel, MixControl] => [channel, control]));
const splitLane = (lane: string) => lane.split('.') as [CodeMixChannel, MixControl];
/** How much of the whole mix goes into the room is the Reverb fader, so the master has no second control for it. */
const homeOf = (channel: CodeMixChannel, control: MixControl): [CodeMixChannel, MixControl] =>
    channel === 'master' && control === 'reverb' ? ['reverb', 'volume'] : [channel, control];

const isGateKey = (key: string): key is keyof Gate => key === 'muted' || key === 'solo';
/** The mutes and solos that lead from one state of the mixer to another. */
const gatesBetween = (from: Mix, to: Mix): GateChanges => Object.fromEntries(CODE_STEMS.flatMap(stem => {
    const changed = (['muted', 'solo'] as const).filter(key => from[stem][key] !== to[stem][key]);
    return changed.length ? [[stem, Object.fromEntries(changed.map(key => [key, to[stem][key]]))]] : [];
}));

export class CodePlaybackMixer {
    private mix = Object.fromEntries(['master', ...CODE_STEMS, 'reverb'].map(channel =>
        [channel, { volume: channel === 'reverb' ? 0 : 1, muted: false, solo: false }])) as Mix;
    private listeners = new Set<() => void>();
    private master: GainNode | null = null;
    private baseGain = 1;
    private stemOutputs = new Map<InstrumentType, { node: GainNode; baseGain: number; gate: GainNode }>();
    private strips = new Map<CodeMixChannel, ChannelStrip>();
    /** How much of a channel goes into the echo or the room, by lane. Made when it is first used. */
    private sends = new Map<string, { from: AudioNode; node: GainNode }>();
    private echo: ReturnType<typeof createEcho> | null = null;
    private room: ReturnType<typeof createRoom> | null = null;
    private stems: readonly InstrumentType[] = [];
    /** The moves armed for each control, by lane. */
    private moves = new Map<string, ControlMove[]>();
    private gates: GateCue[] = [];
    private displayTimer?: ReturnType<typeof setInterval>;

    /** The clock tells how long a beat is, for the echo and the stutter. */
    constructor(private clock: Clock = () => null) {}

    subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
    snapshot = () => this.mix;

    private get now() { return this.master?.context.currentTime ?? 0; }
    /** How long this many beats last from a moment on. */
    private lasts(beats: number, from = this.now) {
        const clock = this.clock(), bars = beats / barBeats();
        return clock ? timeOf(clock, cycleOf(clock, from) + bars) - from : bars * 2;
    }
    private stored(channel: CodeMixChannel, control: MixControl) {
        return this.mix[channel][control] ?? controlRange(control).rest;
    }
    private store(channel: CodeMixChannel, control: MixControl, value: number) {
        if (this.stored(channel, control) === value) return false;
        this.mix = { ...this.mix, [channel]: { ...this.mix[channel], [control]: value } };
        return true;
    }

    /** Where a control stands on the audio thread, even if the UI timer was throttled, or will stand at a later moment. */
    valueAt(ofChannel: CodeMixChannel, ofControl: MixControl, at = this.now) {
        const [channel, control] = homeOf(ofChannel, ofControl);
        return levelAt(this.stored(channel, control), this.moves.get(laneOf(channel, control)) ?? [], at);
    }

    /** Where a control will stand once every armed move is done. */
    targetValue(ofChannel: CodeMixChannel, ofControl: MixControl) {
        const [channel, control] = homeOf(ofChannel, ofControl);
        return this.moves.get(laneOf(channel, control))?.at(-1)?.to ?? this.stored(channel, control);
    }

    gainAt(channel: CodeMixChannel) { return this.valueAt(channel, 'volume'); }

    private stripWith(channel: CodeMixChannel, until: number, read: (control: MixControl) => number): Strip {
        const strip = { ...playGates(this.mix, this.gates, until).strips[channel] };
        for (const control of MIX_CONTROLS) if (this.moves.has(laneOf(channel, control))) strip[control] = read(control);
        if (channel === 'master' && this.mix.reverb.volume) strip.reverb = read('reverb');
        return strip;
    }

    effectiveStrip = (channel: CodeMixChannel): Strip => this.stripWith(channel, this.now, control => this.valueAt(channel, control));
    targetStrip = (channel: CodeMixChannel): Strip => this.stripWith(channel, Infinity, control => this.targetValue(channel, control));

    /** Mute or solo from `at` on, or only until `until`. */
    scheduleGates(id: string, changes: GateChanges, at: number, until?: number) {
        const now = this.master?.context.currentTime;
        if (now === undefined || !Number.isFinite(at) || at <= now || this.master?.context.state !== 'running')
            throw Error('The gate needs a future boundary on the running audio clock.');
        if (until !== undefined && !(until > at)) throw Error('A gate has to end after it starts.');
        for (const [name, change] of Object.entries(changes)) {
            const stem = name as InstrumentType;
            if (this.gates.some(cue => Math.abs(cue.at - at) < .0001 && Object.keys(change).some(key =>
                key in (cue.changes[stem] ?? {})))) throw Error('Another change to that control is armed at this boundary.');
        }
        const cue: GateCue = { id, at, changes, cancelled: false, ...(until !== undefined ? { until } : {}) };
        const context = this.master!.context;
        this.gates.push(cue);
        this.gates.sort((left, right) => left.at - right.at);
        this.scheduleGateTimeline();
        this.startDisplayTimer();
        return () => !cue.cancelled && context.currentTime >= cue.at;
    }

    cancelGates(id: string) {
        this.settleGates();
        const mine = this.gates.filter(item => item.id === id);
        if (!mine.length) return;
        for (const cue of mine) {
            cue.cancelled = true;
            this.letGo(cue);
        }
        this.gates = this.gates.filter(item => !mine.includes(item));
        this.scheduleGateTimeline();
    }

    /** End a move with a length early: put back what it still holds. */
    private letGo(cue: GateCue) {
        for (const [name, change] of Object.entries(cue.back ?? {})) {
            const stem = name as InstrumentType;
            this.mix = { ...this.mix, [stem]: { ...this.mix[stem], ...change } };
        }
    }

    private settleGates() {
        const now = this.now;
        if (!this.gates.some(cue => (cue.started ? cue.until! : cue.at) <= now)) return false;
        const { strips, back } = playGates(this.mix, this.gates, now);
        this.mix = strips;
        for (const cue of this.gates) {
            if (cue.at <= now) cue.started = true;
            cue.back = back.get(cue);
        }
        this.gates = this.gates.filter(cue => (cue.until ?? cue.at) > now);
        return true;
    }

    private scheduleGateTimeline() {
        if (!this.master) return;
        const now = this.now;
        this.settleGates();
        const moments = this.gates.flatMap(cue => [cue.at, cue.until ?? cue.at]).filter(at => at > now);
        const timeline = [now, ...[...new Set(moments)].sort((a, b) => a - b)]
            .map(at => ({ at, strips: playGates(this.mix, this.gates, at).strips }));
        for (const [stem, { gate }] of this.stemOutputs) {
            // The second gate silences a stutter, which repeats what it recorded behind the first. It closes a little later
            // and opens a little earlier, so the first one alone shapes the switch.
            const strip = this.strips.get(stem), params = [{ param: gate.gain, late: 0 }, ...(strip ? [{ param: strip.out.gain, late: .003 }] : [])];
            for (const { param } of params) param.cancelScheduledValues(now);
            let previous: number | undefined;
            for (const { at, strips } of timeline) {
                const hasSolo = this.stems.some(id => strips[id].solo);
                const gain = strips[stem].muted || (hasSolo && !strips[stem].solo) ? 0 : 1;
                // The audio clock makes the switch, independently of the UI observer.
                if (gain !== previous) for (const { param, late } of params) param.setTargetAtTime(gain, Math.max(now, at - switchLead + (gain ? -late : late)), switchTime);
                previous = gain;
            }
        }
    }

    private startDisplayTimer() {
        this.displayTimer ??= setInterval(() => this.refreshControls(), 35);
    }

    /** Is there anything to move? Stems that the score doesn't have aren't routed. */
    private isRouted(channel: CodeMixChannel) {
        return channel === 'master' || channel === 'reverb' ? Boolean(this.master) : this.stemOutputs.has(channel);
    }

    /** Put a control as it stands, and every move armed for it, on the audio clock. */
    private program(ofChannel: CodeMixChannel, ofControl: MixControl) {
        const [channel, control] = homeOf(ofChannel, ofControl);
        if (!this.isRouted(channel) || this.master!.context.state === 'closed') return;
        const now = this.now, moves = this.moves.get(laneOf(channel, control)) ?? [], value = this.valueAt(channel, control);
        const strip = this.strips.get(channel);
        if (control === 'stutter') {
            strip?.stutter(this.lasts(value), value ? this.nextLine(value) : now, moves.filter(move => move.start > now).map(({ start, to }) => ({ at: start, seconds: this.lasts(to, start) })));
        } else if (control === 'low' || control === 'mid' || control === 'high' || control === 'filter') strip?.program(control, value, moves);
        else if (control === 'volume' && channel !== 'reverb') {
            const output = channel === 'master' ? { node: this.master!, baseGain: this.mix.master.muted ? 0 : this.baseGain } : this.stemOutputs.get(channel)!;
            programParam(output.node.gain, value, moves, now, { map: level => level * output.baseGain });
        } else {
            const send = this.sendOf(channel, control, value > 0 || moves.length > 0);
            if (send) programParam(send.gain, value, moves, now);
        }
    }

    /** A stutter by hand waits for the next line of its own length. */
    private nextLine(beats: number) {
        const clock = this.clock();
        if (!clock) return this.now;
        const bars = beats / barBeats();
        return timeOf(clock, Math.ceil(clock.cycle / bars + .05) * bars);
    }

    /** The echo and the room are shared. Their sound returns before the master strip, so the master shapes it as well. */
    private sendOf(channel: CodeMixChannel, control: MixControl, wanted: boolean) {
        const lane = laneOf(channel, control), known = this.sends.get(lane);
        if (known || !wanted) return known?.node;
        const context = this.master!.context, back = this.strips.get('master')?.input;
        // A stem sends what its fader lets through. The whole mix sends the sum before the returns, so nothing goes round.
        const from = channel === 'master' || channel === 'reverb' ? getCodeMixerInput() as AudioNode | null : this.stemOutputs.get(channel)!.node;
        if (!from || !back) return undefined;
        let bus: AudioNode;
        if (control === 'echo') {
            if (!this.echo) { this.echo = createEcho(context, back); this.tuneEcho(); }
            bus = this.echo.input;
        } else {
            if (!this.room) { this.room = createRoom(context, back); this.programRoom(); }
            bus = this.room.input;
        }
        const node = context.createGain();
        node.gain.value = 0;
        from.connect(node).connect(bus);
        this.sends.set(lane, { from, node });
        return node;
    }

    /** The echo repeats every three quarters of a beat, also while the tempo changes. */
    private tuneEcho() {
        const { now } = this, points = this.clock()?.map?.points(now) ?? [{ time: now, cps: .25 / this.lasts(1), glides: false }];
        this.echo?.follow(points.map(({ time, cps, glides }) => ({ time, glides, seconds: .75 / barBeats() / cps })));
    }

    /** The tempo plan has changed. Everything that is armed keeps its bar, and `moved` tells where each moment goes. */
    retime(moved: (time: number) => number) {
        this.settleGates();
        const now = this.now;
        for (const move of [...this.moves.values()].flat()) {
            if (move.end <= now) continue;
            // A ramp that has begun goes on from where it is.
            if (move.start <= now) Object.assign(move, { from: levelAt(move.from, [move], now), start: now });
            else move.start = moved(move.start);
            move.end = moved(move.end);
        }
        for (const cue of this.gates) {
            if (!cue.started) cue.at = moved(cue.at);
            if (cue.until !== undefined) cue.until = moved(cue.until);
        }
        for (const lane of this.moves.keys()) this.program(...splitLane(lane));
        this.scheduleGateTimeline();
        this.tuneEcho();
    }

    private programRoom() {
        this.room?.out.gain.setTargetAtTime(this.mix.reverb.muted ? 0 : 1, this.now, .01);
    }

    /** Move a control between `start` and `end`, or at once when they are equal. With `until` it then goes back to where it was. */
    scheduleMove(toChannel: CodeChannel, ofControl: MixControl, { from, to, start, end, until }: Move, id: string = globalThis.crypto.randomUUID()) {
        const [channel, control] = homeOf(toChannel, ofControl);
        const context = this.master?.context;
        // A stem that isn't in the score yet takes its moves along when it enters.
        if (!context || context.state !== 'running') throw Error('The Code mixer is not running.');
        const now = context.currentTime;
        if (![from, to, start, end].every(Number.isFinite) || !isMixValue(control, from) || !isMixValue(control, to) || end < start || start < now)
            throw Error('Invalid control value or a musical boundary in the past.');
        if (control === 'stutter' && end > start) throw Error('A stutter starts at once: it can not be ramped.');
        const lane = laneOf(channel, control);
        const { move, moves } = armMove(this.valueAt(channel, control), this.moves.get(lane) ?? [], { id, from, to, start, end, until }, now);
        this.moves.set(lane, moves);
        this.program(channel, control);
        this.startDisplayTimer();
        return () => !move.cancelled && context.currentTime >= move.start;
    }

    /** Take back one armed move of a control, or all of them, and stay where it is. */
    cancelMoves(ofChannel: CodeMixChannel, ofControl: MixControl, id?: string) {
        const [channel, control] = homeOf(ofChannel, ofControl), lane = laneOf(channel, control), list = this.moves.get(lane);
        if (!list || (id !== undefined && !list.some(move => move.id === id))) return;
        const { value, moves } = takeBackMoves(this.stored(channel, control), list, this.now, id);
        if (moves.length) this.moves.set(lane, moves);
        else this.moves.delete(lane);
        this.store(channel, control, value);
        this.program(channel, control);
        this.refreshControls();
        this.listeners.forEach(notify => notify());
    }

    /** The mixer as it stands once what is under way has ended. Moves that are armed for later don't count. */
    standing(): Mix {
        this.settleGates();
        const mix = structuredClone(this.mix);
        for (const cue of this.gates) for (const [stem, change] of Object.entries(cue.back ?? {})) Object.assign(mix[stem as InstrumentType], change);
        for (const [lane, list] of this.moves) {
            const [channel, control] = splitLane(lane), value = settledLevel(list.map(move => ({ ...move })), this.now);
            if (value !== undefined) mix[channel][control] = value;
        }
        return mix;
    }

    /** Where the armed moves will have brought everything by `at`. */
    planAt(at: number) {
        const { strips, back } = playGates(this.mix, this.gates, at - touch);
        const mix = structuredClone(strips);
        for (const held of back.values()) for (const [stem, change] of Object.entries(held)) Object.assign(mix[stem as InstrumentType], change);
        return { at, mix, controls: MIX_LANES.map(([ofChannel, ofControl]) => {
            const [channel, control] = homeOf(ofChannel, ofControl);
            return planLevel(this.stored(channel, control), this.moves.get(laneOf(channel, control)) ?? [], at);
        }) };
    }

    /**
     * From `at` on everything stands as it did in `earlier`. What was armed before is dropped. With a `plan`, that holds
     * until the moment of the plan: there each control continues as if nothing had happened.
     */
    scheduleReturn(id: string, earlier: Mix, at: number, plan?: ReturnType<CodePlaybackMixer['planAt']>) {
        const goesOn = (time: number) => plan !== undefined && time >= plan.at - touch;
        this.settleGates();
        for (const cue of [...this.gates]) if (!goesOn(cue.at)) this.cancelGates(cue.id);
        // Someone who muted the whole mix in a hurry shouldn't hear it again before the loop is back.
        if (this.mix.master.muted && !earlier.master.muted) this.set('master', { volume: 0, muted: false });
        MIX_LANES.forEach(([ofChannel, ofControl], i) => {
            const [channel, control] = homeOf(ofChannel, ofControl), lane = laneOf(channel, control);
            for (const move of this.moves.get(lane) ?? []) if (!goesOn(move.start)) this.cancelMoves(channel, control, move.id);
            const safe = earlier[channel][control] ?? controlRange(control).rest;
            if (this.valueAt(channel, control) !== safe) this.scheduleMove(ofChannel, ofControl, { from: safe, to: safe, start: at, end: at }, id);
            if (!plan || this.moves.get(lane)?.some(move => Math.abs(move.start - plan.at) < touch)) return;
            const { value, to = value, end = plan.at } = plan.controls[i];
            if (value !== safe || to !== safe) this.scheduleMove(ofChannel, ofControl, { from: value, to, start: plan.at, end }, id);
        });
        const back = gatesBetween(this.mix, earlier);
        if (Object.keys(back).length) this.scheduleGates(id, back, at);
        if (!plan) return;
        const onwards = gatesBetween(earlier, plan.mix);
        // A switch that the plan makes at that very moment has the last word.
        for (const cue of this.gates) if (Math.abs(cue.at - plan.at) < touch) for (const [stem, change] of Object.entries(cue.changes)) {
            for (const key of Object.keys(change)) if (isGateKey(key)) delete onwards[stem as InstrumentType]?.[key];
        }
        if (Object.values(onwards).some(change => Object.keys(change).length)) this.scheduleGates(id, onwards, plan.at);
    }

    /**
     * Complete every move that has begun at its target, so a take ending mid-ramp never strands a control halfway (F-005).
     * Moves that haven't begun are cancelled. Returns where each moved control ended.
     */
    finishMoves(): { channel: CodeMixChannel; control: MixControl; value: number }[] {
        const finished: { channel: CodeMixChannel; control: MixControl; value: number }[] = [];
        for (const [lane, list] of [...this.moves]) {
            const [channel, control] = splitLane(lane);
            const value = settledLevel(list, this.now);
            this.moves.delete(lane);
            if (value !== undefined) {
                finished.push({ channel, control, value });
                this.store(channel, control, value);
            }
            this.program(channel, control);
        }
        this.refreshControls();
        if (finished.length) this.listeners.forEach(notify => notify());
        return finished;
    }

    private refreshControls() {
        let changed = this.settleGates();
        const now = this.now;
        for (const [lane, list] of this.moves) {
            const [channel, control] = splitLane(lane);
            changed = this.store(channel, control, this.valueAt(channel, control)) || changed;
            const waiting = list.filter(move => now < move.end);
            if (!waiting.length) this.moves.delete(lane);
            else if (waiting.length !== list.length) this.moves.set(lane, waiting);
        }
        if (!this.moves.size && !this.gates.length) {
            clearInterval(this.displayTimer);
            this.displayTimer = undefined;
        }
        if (changed) this.listeners.forEach(notify => notify());
    }

    set(channel: CodeMixChannel, changes: Partial<Strip>) {
        this.updateStrips({ [channel]: changes });
    }

    updateStrips(changes: StripChanges) {
        this.settleGates();
        for (const [name, change] of Object.entries(changes) as [CodeMixChannel, Partial<Strip>][]) {
            const { muted, solo } = change;
            // A hand on the control wins: the move that holds it must not put it back later.
            for (const cue of this.gates) for (const key of Object.keys(change)) delete cue.back?.[name as InstrumentType]?.[key as keyof Gate];
            this.mix = { ...this.mix, [name]: { ...this.mix[name], ...(muted !== undefined ? { muted } : {}), ...(solo !== undefined ? { solo } : {}) } };
            for (const key of MIX_CONTROLS) {
                const value = change[key];
                if (value === undefined) continue;
                const [channel, control] = homeOf(name, key), lane = laneOf(channel, control);
                for (const move of this.moves.get(lane) ?? []) if (this.now < move.start) move.cancelled = true;
                this.moves.delete(lane);
                this.store(channel, control, value);
                this.program(channel, control);
            }
            if (muted !== undefined && name === 'master') this.program('master', 'volume');
            if (muted !== undefined && name === 'reverb') this.programRoom();
        }
        this.scheduleGateTimeline();
        this.listeners.forEach(notify => notify());
    }

    /** Bring every fader, switch and tone control back to an earlier state of the mixer. */
    restore(earlier: Mix) {
        this.updateStrips(Object.fromEntries(Object.entries(earlier).map(([channel, strip]) =>
            [channel, { ...Object.fromEntries(MIX_CONTROLS.map(control => [control, controlRange(control).rest])), ...strip, ...(channel === 'master' ? { reverb: undefined } : {}) }])));
    }

    activate(stems: readonly InstrumentType[]) {
        // Called after transport unlock. The first scheduled note may not have created its orbit yet.
        const master = getStudioMasterOutput();
        if (!master || master.context.state === 'closed') return;
        if (master !== this.master) {
            this.release();
            this.master = master;
            this.baseGain = master.gain.value;
            ensureStudioMasterLimiter(master);
            const sum = getCodeMixerInput() as AudioNode | null;
            if (sum) this.strips.set('master', new ChannelStrip(master.context, sum, master));
            for (const control of MIX_CONTROLS) this.program('master', control);
        }
        // A stem that isn't in the new score keeps its strip: its last notes still sound when this is called.
        this.stems = stems;
        for (const stem of stems) {
            if (this.stemOutputs.has(stem)) continue;
            const orbit = CODE_ORBITS[stem];
            const node: GainNode | null = ensureCodeStemOutput(orbit), gate: GainNode | null = ensureCodeStemGate(orbit);
            if (!node || !gate) continue;
            this.stemOutputs.set(stem, { node, baseGain: node.gain.value, gate });
            const place: { from: AudioNode; to: AudioNode } | null = ensureCodeStemInsert(orbit);
            if (place) this.strips.set(stem, new ChannelStrip(master.context, place.from, place.to));
            for (const control of MIX_CONTROLS) this.program(stem, control);
        }
        // The tempo may have changed since the echo was made.
        this.tuneEcho();
        this.scheduleGateTimeline();
    }

    level(channel: CodeMixChannel) {
        if (!this.master || this.master.context.state !== 'running') return null;
        if (channel !== 'master' && channel !== 'reverb') return readStudioOrbitLevel(CODE_ORBITS[channel]);
        const output = channel === 'reverb' ? this.room?.out : (ensureStudioMasterLimiter(this.master) ?? this.master);
        return output ? sampleMeterTaps(getMeterChannels(getOutputAnalyser(output))) ?? null : null;
    }

    /** F-025: Read live peak/RMS levels for every active Code stem regardless of the active sub-view. */
    readStemLevels(): Partial<Record<InstrumentType, { peakDbfs: number; rmsDbfs: number }>> {
        if (!this.master || this.master.context.state !== 'running') return {};
        const out: Partial<Record<InstrumentType, { peakDbfs: number; rmsDbfs: number }>> = {};
        for (const stem of CODE_STEMS) {
            const measured = readStudioOrbitLevel(CODE_ORBITS[stem]);
            if (measured) {
                out[stem] = { peakDbfs: measured.peakDbfs, rmsDbfs: measured.rmsDbfs };
            }
        }
        return out;
    }

    /** Disconnect what a channel sends into the echo and the room, and take out its strip. */
    private releaseChannel(channel: CodeMixChannel) {
        for (const [lane, { from, node }] of this.sends) {
            if (splitLane(lane)[0] !== channel) continue;
            letGoOf(from, node);
            node.disconnect();
            this.sends.delete(lane);
        }
        this.strips.get(channel)?.release();
        this.strips.delete(channel);
    }

    private releaseStem(stem: InstrumentType) {
        this.releaseChannel(stem);
        const output = this.stemOutputs.get(stem);
        if (output && output.node.context.state !== 'closed') {
            const now = output.node.context.currentTime;
            output.node.gain.cancelScheduledValues(now);
            output.node.gain.setValueAtTime(output.baseGain, now);
            output.gate.gain.cancelScheduledValues(now);
            output.gate.gain.setValueAtTime(1, now);
        }
        this.stemOutputs.delete(stem);
    }

    release() {
        this.settleGates();
        for (const cue of this.gates) {
            cue.cancelled = true;
            this.letGo(cue);
        }
        this.gates = [];
        for (const stem of this.stemOutputs.keys()) this.releaseStem(stem);
        this.finishMoves();
        this.releaseChannel('reverb');
        this.releaseChannel('master');
        for (const bus of [this.echo, this.room]) bus?.out.disconnect();
        this.echo = this.room = null;
        if (this.master && this.master.context.state !== 'closed') {
            const now = this.master.context.currentTime;
            this.master.gain.cancelScheduledValues(now);
            this.master.gain.setValueAtTime(this.baseGain, now);
        }
        this.master = null;
        this.stems = [];
        clearInterval(this.displayTimer);
        this.displayTimer = undefined;
    }
}

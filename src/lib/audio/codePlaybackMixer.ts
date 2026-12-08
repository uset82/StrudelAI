import { ensureCodeStemGate, ensureCodeStemOutput, getCodeMixerInput } from 'superdough';
import { CODE_ORBITS, CODE_STEMS } from '../studio/codeMixerRouting';
import { ensureStudioMasterLimiter, getMeterChannels, getOutputAnalyser, getStudioMasterOutput, readStudioOrbitLevel } from './studioMeter';
import { sampleMeterTaps } from './studioMixerLevels';
import type { InstrumentType } from '@/types/sonic';

export type CodeMixChannel = 'master' | InstrumentType | 'reverb';
export type CodeMixerStrip = { volume: number; muted: boolean; solo: boolean };
type Strip = CodeMixerStrip;
type Mix = Record<CodeMixChannel, Strip>;
type GainRamp = { id: string; from: number; to: number; start: number; end: number; before: number; cancelled: boolean };

type StripChanges = Partial<Record<CodeMixChannel, Partial<Strip>>>;
type Gate = Pick<Strip, 'muted' | 'solo'>;
export type GateChanges = Partial<Record<InstrumentType, Partial<Gate>>>;
type GateCue = { id: string; at: number; changes: GateChanges; cancelled: boolean };

function rampLevel(ramp: GainRamp, now: number) {
    if (now < ramp.start) return ramp.before;
    if (now >= ramp.end) return ramp.to;
    if (ramp.end === ramp.start) return ramp.to;
    return ramp.from + (ramp.to - ramp.from) * ((now - ramp.start) / (ramp.end - ramp.start));
}

/** A short, deterministic stereo room impulse, allocated only when the return is used. */
function createRoom(context: BaseAudioContext) {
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
    const room = context.createConvolver();
    room.buffer = buffer;
    return room;
}

export class CodePlaybackMixer {
    private mix = Object.fromEntries(['master', ...CODE_STEMS, 'reverb'].map(channel =>
        [channel, { volume: channel === 'reverb' ? 0 : 1, muted: false, solo: false }])) as Mix;
    private listeners = new Set<() => void>();
    private master: GainNode | null = null;
    private baseGain = 1;
    private stemOutputs = new Map<InstrumentType, { node: GainNode; baseGain: number; gate: GainNode }>();
    private room: { input: AudioNode; convolver: ConvolverNode; wet: GainNode } | null = null;
    private stems: readonly InstrumentType[] = [];
    private ramps = new Map<InstrumentType, GainRamp[]>();
    private gates: GateCue[] = [];
    private rampDisplayTimer?: ReturnType<typeof setInterval>;

    subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
    snapshot = () => this.mix;

    /** The interpolated fader level on the audio thread, even if the UI timer was throttled. */
    gainAt(channel: CodeMixChannel) {
        const list = this.ramps.get(channel as InstrumentType);
        if (!list?.length || !this.master) return this.mix[channel].volume;
        const now = this.master.context.currentTime;
        let level = this.mix[channel].volume;
        for (const ramp of list) {
            if (now < ramp.start) return level;
            level = rampLevel(ramp, now);
            if (now < ramp.end) return level;
        }
        return level;
    }

    private stripAt(stem: InstrumentType, until: number) {
        let strip = this.mix[stem];
        for (const cue of this.gates) {
            if (cue.at > until) break;
            if (cue.changes[stem]) strip = { ...strip, ...cue.changes[stem] };
        }
        return strip;
    }

    effectiveStrip = (stem: InstrumentType): Strip => ({
        ...this.stripAt(stem, this.master?.context.currentTime ?? 0), volume: this.gainAt(stem),
    });

    targetStrip = (stem: InstrumentType): Strip => {
        const list = this.ramps.get(stem);
        const last = list?.at(-1);
        return {
            ...this.stripAt(stem, Infinity),
            volume: last?.to ?? this.mix[stem].volume,
        };
    };

    scheduleGates(id: string, changes: GateChanges, at: number) {
        const now = this.master?.context.currentTime;
        if (now === undefined || !Number.isFinite(at) || at <= now || this.master?.context.state !== 'running')
            throw Error('The gate needs a future boundary on the running audio clock.');
        for (const [name, change] of Object.entries(changes)) {
            const stem = name as InstrumentType;
            if (!this.stemOutputs.has(stem)) throw Error('This track is not routed to the Code mixer.');
            if (this.gates.some(cue => Math.abs(cue.at - at) < .0001 && Object.keys(change).some(key =>
                key in (cue.changes[stem] ?? {})))) throw Error('Another change to that control is armed at this boundary.');
        }
        const cue = { id, at, changes, cancelled: false };
        const context = this.master!.context;
        this.gates.push(cue);
        this.gates.sort((left, right) => left.at - right.at);
        this.scheduleGateTimeline();
        this.startDisplayTimer();
        return () => !cue.cancelled && context.currentTime >= cue.at;
    }

    cancelGates(id: string) {
        this.settleGates();
        const cue = this.gates.find(item => item.id === id);
        if (!cue) return;
        cue.cancelled = true;
        this.gates = this.gates.filter(item => item !== cue);
        this.scheduleGateTimeline();
    }

    private settleGates() {
        const now = this.master?.context.currentTime ?? 0;
        let changed = false;
        while (this.gates.length && this.gates[0].at <= now) {
            const cue = this.gates.shift()!;
            for (const [name, change] of Object.entries(cue.changes)) {
                const stem = name as InstrumentType;
                this.mix = { ...this.mix, [stem]: { ...this.mix[stem], ...change } };
            }
            changed = true;
        }
        return changed;
    }

    private scheduleGateTimeline() {
        if (!this.master) return;
        const now = this.master.context.currentTime;
        this.settleGates();
        const sorted = [now, ...new Set(this.gates.map(cue => cue.at))];
        for (const [stem, { gate }] of this.stemOutputs) {
            gate.gain.cancelScheduledValues(now);
            let previous: number | undefined;
            for (const at of sorted) {
                const strip = this.stripAt(stem, at);
                const hasSolo = this.stems.some(id => this.stripAt(id, at).solo);
                const gain = strip.muted || (hasSolo && !strip.solo) ? 0 : 1;
                // The short de-click starts on the downbeat independently of the UI observer.
                if (gain !== previous) gate.gain.setTargetAtTime(gain, at, .002);
                previous = gain;
            }
        }
    }

    private startDisplayTimer() {
        this.rampDisplayTimer ??= setInterval(() => this.refreshFaders(), 35);
    }

    private programRampTimeline(stem: InstrumentType) {
        const output = this.stemOutputs.get(stem);
        if (!output || !this.master || output.node.context.state === 'closed') return;
        const now = this.master.context.currentTime;
        const list = this.ramps.get(stem) ?? [];
        const gain = output.node.gain;
        gain.cancelScheduledValues(now);
        const currentLevel = this.gainAt(stem);
        gain.setValueAtTime(currentLevel * output.baseGain, now);
        for (const ramp of list) {
            if (ramp.end <= now) continue;
            if (ramp.start <= now) {
                if (ramp.end > now) gain.linearRampToValueAtTime(ramp.to * output.baseGain, ramp.end);
                else gain.setValueAtTime(ramp.to * output.baseGain, now);
            } else {
                gain.setValueAtTime(ramp.from * output.baseGain, ramp.start);
                if (ramp.end > ramp.start) gain.linearRampToValueAtTime(ramp.to * output.baseGain, ramp.end);
                else gain.setValueAtTime(ramp.to * output.baseGain, ramp.start);
            }
        }
    }

    scheduleGainRamp(stem: InstrumentType, from: number, to: number, start: number, end: number, id = globalThis.crypto.randomUUID()) {
        const output = this.stemOutputs.get(stem);
        if (!output || !this.master || this.master.context.state !== 'running') throw Error('The requested stem is not routed to a running Code mixer.');
        const now = this.master.context.currentTime;
        if (![from, to, start, end].every(Number.isFinite) || from < 0 || from > 1 || to < 0 || to > 1 || end < start || start < now)
            throw Error('Invalid fader range or a musical boundary in the past.');
        const existing = (this.ramps.get(stem) ?? []).filter(r => now < r.end);
        const overlaps = existing.some(r => start < r.end - 0.0005 && end > r.start + 0.0005);
        if (overlaps) throw Error('This fader already has an overlapping ramp armed.');
        const before = this.gainAt(stem);
        const ramp: GainRamp = { id, from, to, start, end, before, cancelled: false };
        const nextList = [...existing, ramp].sort((a, b) => a.start - b.start);
        this.ramps.set(stem, nextList);
        this.programRampTimeline(stem);
        this.startDisplayTimer();
        return () => !ramp.cancelled && output.node.context.currentTime >= start;
    }

    cancelGainRamp(stem: InstrumentType, id?: string) {
        const list = this.ramps.get(stem);
        if (!list?.length) return;
        const now = this.master?.context.currentTime ?? 0;
        const volume = this.gainAt(stem);
        if (id) {
            const target = list.find(r => r.id === id);
            if (!target) return;
            if (now < target.start) target.cancelled = true;
            const remaining = list.filter(r => r !== target);
            if (remaining.length) this.ramps.set(stem, remaining);
            else this.ramps.delete(stem);
            this.mix = { ...this.mix, [stem]: { ...this.mix[stem], volume } };
            this.programRampTimeline(stem);
        } else {
            for (const ramp of list) {
                if (now < ramp.start) ramp.cancelled = true;
            }
            this.ramps.delete(stem);
            const output = this.stemOutputs.get(stem)?.node;
            if (output && output.context.state !== 'closed') output.gain.cancelScheduledValues(output.context.currentTime);
            this.mix = { ...this.mix, [stem]: { ...this.mix[stem], volume } };
        }
        this.apply();
        this.refreshFaders();
        this.listeners.forEach(notify => notify());
    }

    /**
     * Complete any in-flight ramp at its target gain so a take ending mid-ramp
     * never strands the fader at an interpolated value (F-005).
     * Unstarted future ramps are cancelled without mutating the current fader.
     */
    finishGainRamp(stem: InstrumentType): number | undefined {
        const list = this.ramps.get(stem);
        if (!list?.length) return undefined;
        const now = this.master?.context.currentTime ?? 0;
        let finalTarget: number | undefined;
        for (const ramp of list) {
            if (now >= ramp.start) {
                finalTarget = ramp.to;
            } else {
                ramp.cancelled = true;
            }
        }
        this.ramps.delete(stem);
        if (finalTarget !== undefined) {
            const output = this.stemOutputs.get(stem);
            if (output && output.node.context.state !== 'closed') {
                output.node.gain.cancelScheduledValues(now);
                output.node.gain.setValueAtTime(finalTarget * output.baseGain, now);
            }
            this.mix = { ...this.mix, [stem]: { ...this.mix[stem], volume: finalTarget } };
        } else {
            const output = this.stemOutputs.get(stem);
            if (output && output.node.context.state !== 'closed') {
                output.node.gain.cancelScheduledValues(now);
            }
        }
        this.apply();
        this.refreshFaders();
        this.listeners.forEach(notify => notify());
        return finalTarget;
    }

    /** Finish every in-flight gain ramp across all stems; returns final target per stem. */
    finishAllGainRamps(): Partial<Record<InstrumentType, number>> {
        const finished: Partial<Record<InstrumentType, number>> = {};
        for (const stem of [...this.ramps.keys()]) {
            const value = this.finishGainRamp(stem);
            if (value !== undefined) finished[stem] = value;
        }
        return finished;
    }

    private refreshFaders() {
        let changed = this.settleGates();
        const now = this.master?.context.currentTime ?? 0;
        for (const [stem, list] of this.ramps) {
            const volume = this.gainAt(stem);
            if (this.mix[stem].volume !== volume) {
                this.mix = { ...this.mix, [stem]: { ...this.mix[stem], volume } };
                changed = true;
            }
            const remaining = list.filter(ramp => now < ramp.end);
            if (!remaining.length) this.ramps.delete(stem);
            else if (remaining.length !== list.length) this.ramps.set(stem, remaining);
        }
        if (!this.ramps.size && !this.gates.length) {
            clearInterval(this.rampDisplayTimer);
            this.rampDisplayTimer = undefined;
        }
        if (changed) this.listeners.forEach(notify => notify());
    }

    set(channel: CodeMixChannel, changes: Partial<Strip>) {
        this.updateStrips({ [channel]: changes });
    }

    updateStrips(changes: StripChanges) {
        this.settleGates();
        for (const [name, change] of Object.entries(changes)) {
            const channel = name as CodeMixChannel;
            if (change.volume !== undefined) this.cancelGainRamp(channel as InstrumentType);
            this.mix = { ...this.mix, [channel]: { ...this.mix[channel], ...change } };
        }
        this.apply();
        this.listeners.forEach(notify => notify());
    }

    setStrips(changes: Partial<Mix>) {
        this.updateStrips(changes);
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
        }
        for (const stem of this.stemOutputs.keys()) {
            if (!stems.includes(stem)) this.releaseStem(stem);
        }
        this.stems = stems;
        this.apply();
    }

    private apply() {
        if (!this.master) return;
        const { context } = this.master;
        const now = context.currentTime;
        const smooth = (param: AudioParam, gain: number) => {
            param.setTargetAtTime(gain, now, .01);
        };
        smooth(this.master.gain, this.mix.master.muted ? 0 : this.baseGain * this.mix.master.volume);
        for (const stem of this.stems) {
            let output = this.stemOutputs.get(stem);
            if (!output) {
                const node: GainNode | null = ensureCodeStemOutput(CODE_ORBITS[stem]);
                const gate: GainNode | null = ensureCodeStemGate(CODE_ORBITS[stem]);
                if (!node || !gate) continue;
                output = { node, baseGain: node.gain.value, gate };
                this.stemOutputs.set(stem, output);
            }
            if (!this.ramps.get(stem)?.length) smooth(output.node.gain, this.mix[stem].volume * output.baseGain);
        }
        this.scheduleGateTimeline();
        const wetLevel = this.mix.reverb.muted ? 0 : this.mix.reverb.volume;
        if (wetLevel && !this.room) {
            const input = getCodeMixerInput() as AudioNode | null;
            if (input) {
                const convolver = createRoom(context);
                const wet = context.createGain();
                wet.gain.value = 0;
                input.connect(convolver).connect(wet).connect(this.master);
                this.room = { input, convolver, wet };
            }
        }
        if (this.room) smooth(this.room.wet.gain, wetLevel);
    }

    level(channel: CodeMixChannel) {
        if (!this.master || this.master.context.state !== 'running') return null;
        if (channel !== 'master' && channel !== 'reverb') return readStudioOrbitLevel(CODE_ORBITS[channel]);
        const output = channel === 'reverb' ? this.room?.wet : (ensureStudioMasterLimiter(this.master) ?? this.master);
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

    private releaseStem(stem: InstrumentType) {
        this.settleGates();
        for (const cue of this.gates.filter(cue => cue.changes[stem])) this.cancelGates(cue.id);
        this.finishGainRamp(stem);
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
        for (const cue of this.gates) cue.cancelled = true;
        this.gates = [];
        for (const stem of this.stemOutputs.keys()) this.releaseStem(stem);
        if (this.room) {
            this.room.input.disconnect(this.room.convolver);
            this.room.convolver.disconnect();
            this.room.wet.disconnect();
            this.room = null;
        }
        if (this.master && this.master.context.state !== 'closed') {
            const now = this.master.context.currentTime;
            this.master.gain.cancelScheduledValues(now);
            this.master.gain.setValueAtTime(this.baseGain, now);
        }
        this.master = null;
        this.stems = [];
        clearInterval(this.rampDisplayTimer);
        this.rampDisplayTimer = undefined;
    }
}

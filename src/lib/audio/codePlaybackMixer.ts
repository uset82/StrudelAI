import { ensureCodeStemOutput, getCodeMixerInput } from 'superdough';
import { CODE_ORBITS, CODE_STEMS } from '../studio/codeMixerRouting';
import { getMeterChannels, getOutputAnalyser, getStudioMasterOutput, readStudioOrbitLevel } from './studioMeter';
import { sampleMeterTaps } from './studioMixerLevels';
import type { InstrumentType } from '@/types/sonic';

export type CodeMixChannel = 'master' | InstrumentType | 'reverb';
export type CodeMixerStrip = { volume: number; muted: boolean; solo: boolean };
type Strip = CodeMixerStrip;
type Mix = Record<CodeMixChannel, Strip>;
type GainRamp = { from:number; to:number; start:number; end:number; before:number; audible?:boolean };

function rampLevel(ramp: GainRamp, now: number) {
    if (now < ramp.start) return ramp.before;
    if (now >= ramp.end) return ramp.to;
    return ramp.from + (ramp.to - ramp.from) * ((now-ramp.start) / (ramp.end-ramp.start));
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
    private stemOutputs = new Map<InstrumentType, { node: GainNode; baseGain: number }>();
    private room: { input: AudioNode; convolver: ConvolverNode; wet: GainNode } | null = null;
    private stems: readonly InstrumentType[] = [];
    private ramps = new Map<InstrumentType,GainRamp>();
    private rampDisplayTimer?: ReturnType<typeof setInterval>;

    subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
    snapshot = () => this.mix;

    /** The interpolated fader level on the audio thread, even if the UI timer was throttled. */
    gainAt(channel: CodeMixChannel) {
        const ramp = this.ramps.get(channel as InstrumentType);
        return ramp && this.master ? rampLevel(ramp,this.master.context.currentTime) : this.mix[channel].volume;
    }

    scheduleGainRamp(stem: InstrumentType, from: number, to: number, start: number, end: number) {
        const output = this.stemOutputs.get(stem);
        if (!output || !this.master || this.master.context.state !== 'running') throw Error('The requested stem is not routed to a running Code mixer.');
        const now = this.master.context.currentTime;
        if (![from,to,start,end].every(Number.isFinite) || from < 0 || from > 1 || to < 0 || to > 1 || end < start || start < now)
            throw Error('Invalid fader range or a musical boundary in the past.');
        const active = this.ramps.get(stem);
        if (active && now < active.end) throw Error('This fader already has a pending or active ramp.');
        const before = this.gainAt(stem);
        this.ramps.set(stem,{from,to,start,end,before});
        this.apply();
        this.rampDisplayTimer ??= setInterval(() => this.refreshFaders(),80);
    }

    cancelGainRamp(stem: InstrumentType) {
        const ramp = this.ramps.get(stem);
        if (!ramp) return;
        const volume = this.gainAt(stem);
        this.ramps.delete(stem);
        const output = this.stemOutputs.get(stem)?.node;
        if (output) output.gain.cancelScheduledValues(output.context.currentTime);
        this.mix = { ...this.mix, [stem]:{...this.mix[stem],volume} };
        this.apply();
        this.refreshFaders();
        this.listeners.forEach(notify => notify());
    }

    private refreshFaders() {
        let changed = false;
        for (const [stem,ramp] of this.ramps) {
            const volume = this.gainAt(stem);
            if (this.mix[stem].volume !== volume) {
                this.mix = {...this.mix,[stem]:{...this.mix[stem],volume}};
                changed = true;
            }
            if (this.master && this.master.context.currentTime >= ramp.end) this.ramps.delete(stem);
        }
        if (!this.ramps.size) { clearInterval(this.rampDisplayTimer); this.rampDisplayTimer = undefined; }
        if (changed) this.listeners.forEach(notify => notify());
    }

    set(channel: CodeMixChannel, changes: Partial<Strip>) {
        if (changes.volume !== undefined) this.cancelGainRamp(channel as InstrumentType);
        this.setStrips({ [channel]: { ...this.mix[channel], ...changes } });
    }

    setStrips(changes: Partial<Mix>) {
        for (const [key,strip] of Object.entries(changes)) {
            const stem = key as InstrumentType;
            if (strip.volume !== this.mix[stem]?.volume) this.cancelGainRamp(stem);
        }
        this.mix = { ...this.mix, ...changes };
        this.apply();
        this.listeners.forEach(notify => notify());
    }

    activate(stems: readonly InstrumentType[]) {
        // Called after transport unlock. The first scheduled note may not have created its orbit yet.
        const master = getStudioMasterOutput();
        if (!master || master.context.state === 'closed') return;
        if (master !== this.master) {
            this.release();
            this.master = master;
            this.baseGain = master.gain.value;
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
        const hasSolo = this.stems.some(stem => this.mix[stem].solo);
        for (const stem of this.stems) {
            let output = this.stemOutputs.get(stem);
            if (!output) {
                const node: GainNode | null = ensureCodeStemOutput(CODE_ORBITS[stem]);
                if (!node) continue;
                output = { node, baseGain: node.gain.value };
                this.stemOutputs.set(stem, output);
            }
            const { muted, solo, volume } = this.mix[stem];
            const audible = !muted && (!hasSolo || solo);
            const ramp = this.ramps.get(stem);
            if (!ramp) { smooth(output.node.gain,audible ? volume * output.baseGain : 0); continue; }
            if (ramp.audible === audible) continue;
            ramp.audible = audible;
            const gain = output.node.gain;
            const scale = audible ? output.baseGain : 0;
            gain.cancelScheduledValues(now);
            gain.setValueAtTime(rampLevel(ramp,now)*scale,now);
            if (now < ramp.start) gain.setValueAtTime(ramp.from*scale,ramp.start);
            if (now < ramp.end) gain.linearRampToValueAtTime(ramp.to*scale,ramp.end);
        }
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
        const output = channel === 'reverb' ? this.room?.wet : this.master;
        return output ? sampleMeterTaps(getMeterChannels(getOutputAnalyser(output))) ?? null : null;
    }

    private releaseStem(stem: InstrumentType) {
        if (this.ramps.has(stem)) {
            this.mix = {...this.mix,[stem]:{...this.mix[stem],volume:this.gainAt(stem)}};
            this.ramps.delete(stem);
        }
        const output = this.stemOutputs.get(stem);
        if (output && output.node.context.state !== 'closed') {
            const now = output.node.context.currentTime;
            output.node.gain.cancelScheduledValues(now);
            output.node.gain.setValueAtTime(output.baseGain, now);
        }
        this.stemOutputs.delete(stem);
    }

    release() {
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

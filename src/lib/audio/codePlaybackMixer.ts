import { ensureCodeStemOutput, getCodeMixerInput } from 'superdough';
import { CODE_ORBITS, CODE_STEMS } from '../studio/codeMixerRouting';
import { getMeterChannels, getOutputAnalyser, getStudioMasterOutput, readStudioOrbitLevel } from './studioMeter';
import { sampleMeterTaps } from './studioMixerLevels';
import type { InstrumentType } from '@/types/sonic';

export type CodeMixChannel = 'master' | InstrumentType | 'reverb';
export type CodeMixerStrip = { volume: number; muted: boolean; solo: boolean };
type Strip = CodeMixerStrip;
type Mix = Record<CodeMixChannel, Strip>;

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

    subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
    snapshot = () => this.mix;

    set(channel: CodeMixChannel, changes: Partial<Strip>) {
        this.setStrips({ [channel]: { ...this.mix[channel], ...changes } });
    }

    setStrips(changes: Partial<Mix>) {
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
            smooth(output.node.gain, muted || (hasSolo && !solo) ? 0 : volume * output.baseGain);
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
    }
}

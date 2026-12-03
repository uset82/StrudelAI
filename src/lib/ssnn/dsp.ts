import { SSNNState } from '../../types/ssnn';
import { SSNN_NEURONS_PER_LAYER, SSNN_LAYERS } from './engine';
import { createSsnnFallbackSample, decodeSsnnFactorySample, type PitchedSample, type SampleEngine } from './samples';
import { SSNN_GENE_ROOT_MAX, type SsnnGenePatch } from './genes';
import { getSsnnGeneVoiceDuration, renderSsnnGene, SSNN_GENE_PREVIEW_VELOCITY } from './geneVoice';

const COLUMN_COUNT = 4;
const MAX_VOICES_PER_COLUMN = 8;
const MAX_CACHED_NOTES_PER_PATCH = 16;
const SCALE_ROOT_HZ = 130.81; // C3
const DEFAULT_FREE_ROOTS = [220, 330, 440, 550];

function foldIntoRegister(freq: number, ceiling = 2200) {
    while (freq > ceiling) freq *= 0.5;
    return freq;
}

export interface SSNNOutputCharacter {
    presenceDb: number;
    makeupGain: number;
    stereoWidth: number;
}

/**
 * Translate the SSNN dry/wet control into a stable output character. A drier
 * mix is intentionally closer, brighter, and narrower; a wetter mix remains
 * wider without dropping behind the workstation mix.
 */
export function getSsnnOutputCharacter(wetDry: number): SSNNOutputCharacter {
    const wet = Math.max(0, Math.min(1, Number.isFinite(wetDry) ? wetDry : 0.32));
    return {
        presenceDb: 1.5 + (1 - wet) * 3.0,
        makeupGain: 1.08 + (1 - wet) * 0.22,
        stereoWidth: 0.5 + wet * 0.35,
    };
}

// Helper to map index to frequencies in various musical scales
export function getScaleFrequencies(scaleName: string, rootFreq = SCALE_ROOT_HZ): number[] {
    const freqs: number[] = [];
    
    // Scale patterns (semitone offsets from root)
    let pattern: number[] = [];
    switch (scaleName.toLowerCase()) {
        case 'pentatonic':
            pattern = [0, 2, 4, 7, 9]; // Major Pentatonic
            break;
        case 'diatonic':
            pattern = [0, 2, 4, 5, 7, 9, 11]; // Major
            break;
        case 'wholetone':
            pattern = [0, 2, 4, 6, 8, 10]; // Whole tone
            break;
        case 'xenakis_dial':
            // Custom non-tempered Xenakis-inspired scale
            pattern = [0, 1.5, 3.8, 5.1, 7.3, 8.9, 11.2]; 
            break;
        case '5th':
            pattern = [0, 7]; // Perfect fifths
            break;
        default:
            pattern = [0, 2, 4, 7, 9]; // default to pentatonic
    }

    const patternLen = pattern.length;
    for (let i = 0; i < SSNN_NEURONS_PER_LAYER; i++) {
        const octave = Math.floor(i / patternLen);
        const noteIdx = i % patternLen;
        const semitones = octave * 12 + pattern[noteIdx];
        // Calculate frequency: f = root * 2^(semitones/12)
        const freq = rootFreq * Math.pow(2.0, semitones / 12.0);
        freqs.push(Number(foldIntoRegister(freq).toFixed(2)));
    }

    return freqs;
}

export class SSNNSynthManager {
    private ctx: BaseAudioContext;
    private state: SSNNState;
    private scaleFreqs: number[] = [];
    private presenceFilter: BiquadFilterNode;
    private bodyFilter: BiquadFilterNode;
    private makeupGain: GainNode;
    private readonly dryGain: GainNode;
    private readonly wetGain: GainNode;
    private readonly columnBuses: { gain: GainNode; analyser: AnalyserNode; voiceEnds: number[] }[];
    private readonly columnPeaks = new Float32Array(COLUMN_COUNT);
    private readonly meterSamples = new Float32Array(256);
    private readonly samples: Record<SampleEngine, PitchedSample>;
    private readonly geneNotes = new WeakMap<SsnnGenePatch, Map<number, AudioBuffer>>();
    private samplesPrepared: Promise<void> | null = null;

    private recordBuffer: AudioBuffer | null = null;
    private captureActive = false;
    private hasCapture = false;
    private noiseBuffer: AudioBuffer | null = null;

    constructor(ctx: BaseAudioContext, outputNode: GainNode, initialState: SSNNState) {
        this.ctx = ctx;
        this.state = initialState;

        const rumbleFilter = ctx.createBiquadFilter();
        rumbleFilter.type = 'highpass';
        rumbleFilter.frequency.value = 38;
        rumbleFilter.Q.value = 0.7;

        this.presenceFilter = ctx.createBiquadFilter();
        this.presenceFilter.type = 'highshelf';
        this.presenceFilter.frequency.value = 1050;

        this.bodyFilter = ctx.createBiquadFilter();
        this.bodyFilter.type = 'lowshelf';
        this.bodyFilter.frequency.value = 420;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -22;
        compressor.knee.value = 18;
        compressor.ratio.value = 3.2;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.12;

        this.makeupGain = ctx.createGain();
        rumbleFilter.connect(this.presenceFilter);
        this.presenceFilter.connect(this.bodyFilter);
        this.bodyFilter.connect(compressor);
        compressor.connect(this.makeupGain);

        this.dryGain = ctx.createGain();
        this.wetGain = ctx.createGain();
        const room = ctx.createConvolver();
        room.buffer = this.createRoomImpulse();
        this.makeupGain.connect(this.dryGain).connect(outputNode);
        this.makeupGain.connect(room).connect(this.wetGain).connect(outputNode);

        this.columnBuses = Array.from({ length: COLUMN_COUNT }, () => {
            const gain = ctx.createGain();
            const analyser = ctx.createAnalyser();
            analyser.fftSize = this.meterSamples.length;
            gain.connect(analyser).connect(rumbleFilter);
            return { gain, analyser, voiceEnds: [] };
        });
        this.applyOutputCharacter(true);
        this.updateColumnGains(true);
        
        this.updateScale();
        this.initializeNoiseBuffer();
        this.samples = {
            granular: createSsnnFallbackSample(ctx, 'granular'),
            tape: createSsnnFallbackSample(ctx, 'tape'),
        };
    }

    public updateState(newState: Partial<SSNNState>) {
        const previous = this.state;
        this.state = { ...this.state, ...newState };
        if (previous.tuningScale !== this.state.tuningScale) {
            this.updateScale();
        }
        if (this.captureActive && previous.buffLen !== this.state.buffLen) {
            this.initializeRecordBuffer();
        }
        if (previous.wetDry !== this.state.wetDry || previous.spectralShift !== this.state.spectralShift) {
            this.applyOutputCharacter();
        }
        if (previous.columns !== this.state.columns || previous.activeEngines !== this.state.activeEngines) {
            this.updateColumnGains();
        }
    }

    private setGain(param: AudioParam, value: number, immediate: boolean) {
        if (immediate) param.value = value;
        else param.setTargetAtTime(value, this.ctx.currentTime, 0.025);
    }

    private updateColumnGains(immediate = false) {
        this.columnBuses.forEach(({ gain }, index) => {
            const settings = this.state.columns[index];
            const level = settings && (settings.genePatch || this.state.activeEngines.includes(settings.activeEngine)) ? settings.gain : 0;
            this.setGain(gain.gain, level, immediate);
        });
    }

    private applyOutputCharacter(immediate = false) {
        const character = getSsnnOutputCharacter(this.state.wetDry);
        const tilt = (this.state.spectralShift - 5) / 5;
        this.setGain(this.presenceFilter.gain, character.presenceDb + tilt * 12, immediate);
        this.setGain(this.bodyFilter.gain, -tilt * 5, immediate);
        this.setGain(this.makeupGain.gain, character.makeupGain, immediate);
        this.setGain(this.dryGain.gain, 1 - 0.33 * this.state.wetDry, immediate);
        this.setGain(this.wetGain.gain, 0.72 * this.state.wetDry, immediate);
    }

    private createRoomImpulse() {
        const { sampleRate } = this.ctx;
        const length = Math.round(sampleRate * 0.42);
        const impulse = this.ctx.createBuffer(2, length, sampleRate);
        let seed = 18317;
        for (let channel = 0; channel < 2; channel++) {
            const data = impulse.getChannelData(channel);
            const start = Math.round(sampleRate * (channel === 0 ? 0.018 : 0.023));
            for (let i = start; i < length; i++) {
                seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
                const noise = seed / 2147483648 - 1;
                data[i] = noise * ((length - i) / length) ** 4 * Math.min(1, (i - start) / (sampleRate * 0.02));
            }
        }
        return impulse;
    }

    private updateScale() {
        this.scaleFreqs = getScaleFrequencies(this.state.tuningScale);
    }

    public prepareSamples() {
        this.samplesPrepared ??= Promise.all((['granular', 'tape'] as const).map(async engine => {
            try {
                this.samples[engine] = await decodeSsnnFactorySample(this.ctx, engine);
            } catch {
                // The pitched fallback keeps the engine playable if a recording fails to load.
            }
        })).then(() => {});
        return this.samplesPrepared;
    }

    public setCaptureSource(activeMic: boolean) {
        if (this.captureActive === activeMic) return;
        this.captureActive = activeMic;
        this.hasCapture = false;
        if (activeMic) this.initializeRecordBuffer();
    }

    public getColumnPeaks() {
        this.columnBuses.forEach(({ analyser }, index) => {
            analyser.getFloatTimeDomainData(this.meterSamples);
            let peak = 0;
            for (const sample of this.meterSamples) peak = Math.max(peak, Math.abs(sample));
            this.columnPeaks[index] = peak;
        });
        return this.columnPeaks;
    }

    private initializeNoiseBuffer() {
        const sampleRate = this.ctx.sampleRate || 44100;
        const bufferSize = sampleRate * 2; // 2 seconds of noise
        try {
            this.noiseBuffer = this.ctx.createBuffer(1, bufferSize, sampleRate);
            const data = this.noiseBuffer.getChannelData(0);
            for (let i = 0; i < bufferSize; i++) {
                data[i] = Math.random() * 2.0 - 1.0;
            }
        } catch (e) {
            console.error('[SSNNSynthManager] Failed to create noiseBuffer:', e);
        }
    }

    private initializeRecordBuffer() {
        const previous = this.recordBuffer?.getChannelData(0);
        this.recordBuffer = this.ctx.createBuffer(1, Math.round(this.state.buffLen), this.ctx.sampleRate);
        if (this.hasCapture && previous) {
            const target = this.recordBuffer.getChannelData(0);
            const latest = previous.subarray(-target.length);
            target.set(latest, target.length - latest.length);
        }
    }

    /**
     * Write new incoming audio samples into the circular granular/tape record buffer.
     */
    public writeToRecordBuffer(samples: Float32Array) {
        if (!this.captureActive || !this.recordBuffer) return;
        const channelData = this.recordBuffer.getChannelData(0);
        if (!this.hasCapture) this.hasCapture = samples.some(sample => Math.abs(sample) > 0.003);
        
        // Circular buffer shift and write
        const incomingLen = samples.length;
        if (incomingLen >= channelData.length) {
            channelData.set(samples.subarray(incomingLen - channelData.length));
        } else {
            // Shift left and append at the end
            channelData.copyWithin(0, incomingLen);
            channelData.set(samples, channelData.length - incomingLen);
        }
    }

    /**
     * Returns the current record buffer for visualization
     */
    public getRecordBuffer(): AudioBuffer | null {
        return this.captureActive && this.hasCapture ? this.recordBuffer : this.samples.tape.buffer;
    }

    /**
     * Trigger a sound event when a neuron spikes
     * @param neuronIndex 0 to 959 (indicates which neuron spiked)
     * @param intensity Firing strength/membrane potential (0.0 to 1.0)
     * @param bpm The current BPM of the session for quantization calculations
     */
    public triggerSpike(neuronIndex: number, intensity = 1.0, bpm = 128, scheduledTime?: number, isNetworkSpike = true): boolean {
        const layer = Math.floor(neuronIndex / SSNN_NEURONS_PER_LAYER);
        const col = neuronIndex % SSNN_NEURONS_PER_LAYER;
        const column = layer % COLUMN_COUNT;
        const colSettings = this.state.columns[column];
        const bus = this.columnBuses[column];
        if (!colSettings || colSettings.gain <= 0.001
            || (!colSettings.genePatch && !this.state.activeEngines.includes(colSettings.activeEngine))) return false;
        const engine = colSettings.activeEngine;
        const now = this.ctx.currentTime;
        let triggerTime = Math.max(now, scheduledTime ?? now);
        const strength = Math.max(0, Math.min(1, intensity));

        const root = this.state.freqs[column] ?? DEFAULT_FREE_ROOTS[column];
        const baseFreq = this.state.tune
            ? this.scaleFreqs[col] ?? SCALE_ROOT_HZ
            : foldIntoRegister(root * 2 ** (col / (SSNN_NEURONS_PER_LAYER - 1) * 2.5));
        const bend = colSettings.pitchMod ? (strength - 0.5) * this.state.modDepth * 2 : 0;
        const freq = baseFreq * 2 ** (bend / 12);
        const velocity = colSettings.gainMod ? 0.28 + strength * 0.72 : 0.8;
        const pan = colSettings.pan;

        if (this.state.spikeQ && strength >= this.state.spikeQth) {
            const division = this.state.envStq || 16;
            const stepSec = 240 / (Math.max(1, bpm) * division);
            
            // Snap to the next quantized division
            let scheduled = Math.ceil(triggerTime / stepSec) * stepSec;

            // Apply metronome quantization randomness
            if (this.state.qntRnd > 0) {
                const jitter = (Math.random() - 0.5) * stepSec * (this.state.qntRnd / 100.0);
                scheduled += jitter;
            }
            triggerTime = Math.max(now, scheduled);
        }
        
        bus.voiceEnds = bus.voiceEnds.filter(end => end > triggerTime);
        if (bus.voiceEnds.length >= MAX_VOICES_PER_COLUMN) return false;
        const destination = bus.gain;
        if (colSettings.genePatch) {
            const patch = colSettings.genePatch;
            const tunedRoot = this.state.tune ? SCALE_ROOT_HZ : root;
            const ratio = freq / Math.max(20, tunedRoot);
            const geneFrequency = patch.kind === 'drum' ? patch.rootHz : foldIntoRegister(patch.rootHz * ratio, SSNN_GENE_ROOT_MAX);
            const duration = this.triggerGeneVoice(patch, geneFrequency, pan, velocity, isNetworkSpike ? strength : 0.5, triggerTime, destination);
            bus.voiceEnds.push(triggerTime + duration + 0.01);
            return true;
        }
        switch (engine) {
            case 'pulse':
                this.triggerPulseEngine(freq, pan, velocity, triggerTime, destination);
                break;
            case 'modal':
                this.triggerModalEngine(freq, pan, velocity, triggerTime, destination);
                break;
            case 'synaptic':
                this.triggerSynapticFMEngine(freq, pan, velocity, triggerTime, destination);
                break;
            case 'granular':
                this.triggerGranularEngine(freq, pan, velocity, layer, triggerTime, destination);
                break;
            case 'fm':
                this.triggerFMEngine(freq, pan, velocity, triggerTime, destination);
                break;
            case 'comb':
                this.triggerCombEngine(freq, pan, velocity, triggerTime, destination);
                break;
            case 'tape':
                this.triggerTapeEngine(freq, pan, velocity, layer, triggerTime, destination);
                break;
            case 'arpeg':
                this.triggerArpeggio(freq, pan, velocity, triggerTime, bpm, destination);
                break;
        }

        const releaseSeconds = engine === 'tape'
            ? this.tapeReleaseSeconds()
            : engine === 'arpeg'
                ? this.arpeggioStepSeconds(bpm) * 4
                : Math.max(0.12, this.state.decay * 0.55);
        bus.voiceEnds.push(triggerTime + releaseSeconds + 0.05);
        return true;
    }

    private triggerGeneVoice(patch: SsnnGenePatch, frequency: number, pan: number, velocity: number, strength: number, time: number, destination: AudioNode) {
        const pitch = Math.round(frequency * 100);
        // A small number of strength levels bounds the PCM cache during a burst.
        const spikeLevel = patch.genes.neural ? Math.round(strength * 4) : 2;
        const key = pitch * 5 + spikeLevel;
        let notes = this.geneNotes.get(patch);
        if (!notes) {
            notes = new Map();
            this.geneNotes.set(patch, notes);
        }
        let buffer = notes.get(key);
        if (!buffer) {
            const { sampleRate } = this.ctx;
            const samples = renderSsnnGene(patch, {
                sampleRate,
                duration: getSsnnGeneVoiceDuration(patch),
                frequency: pitch / 100,
                spike: spikeLevel / 4,
            });
            buffer = this.ctx.createBuffer(1, samples.length, sampleRate);
            buffer.getChannelData(0).set(samples);
            if (notes.size >= MAX_CACHED_NOTES_PER_PATCH) {
                const oldest = notes.keys().next();
                if (!oldest.done) notes.delete(oldest.value);
            }
            notes.set(key, buffer);
        }

        const source = this.ctx.createBufferSource();
        const level = this.ctx.createGain();
        const panner = this.createPanNode(pan, destination);
        source.buffer = buffer;
        level.gain.value = velocity / SSNN_GENE_PREVIEW_VELOCITY;
        source.connect(level);
        level.connect(panner ?? destination);
        source.onended = () => {
            source.disconnect();
            level.disconnect();
            panner?.disconnect();
        };
        source.start(time);
        return buffer.duration;
    }

    private arpeggioStepSeconds(bpm: number) {
        return Math.min(0.23, 15 / Math.max(1, bpm));
    }

    private triggerArpeggio(freq: number, pan: number, velocity: number, time: number, bpm: number, destination: AudioNode) {
        const patterns = { 'min-tri': [0, 3, 7, 12], octave: [0, 12, 24, 12], '5th': [0, 7, 0, 7] } as const;
        const shape = patterns[this.state.arpeggiatorPattern as keyof typeof patterns] ?? patterns['min-tri'];
        const step = this.arpeggioStepSeconds(bpm);
        shape.forEach((semitones, index) => {
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            const start = time + index * step;
            const end = start + step * 0.87;
            osc.type = 'triangle';
            osc.frequency.value = foldIntoRegister(freq * 2 ** (semitones / 12));
            gain.gain.setValueAtTime(0, start);
            gain.gain.linearRampToValueAtTime(velocity * (index ? 0.18 : 0.25), start + 0.004);
            gain.gain.exponentialRampToValueAtTime(0.0001, end);
            osc.connect(gain);
            const panner = this.createPanNode(pan, destination);
            gain.connect(panner ?? destination);
            osc.onended = () => { osc.disconnect(); gain.disconnect(); panner?.disconnect(); };
            osc.start(start);
            osc.stop(end + 0.004);
        });
    }

    /**
     * Create voice panning node
     */
    private createPanNode(panVal: number, destination: AudioNode): StereoPannerNode | null {
        if (this.ctx.createStereoPanner) {
            const panner = this.ctx.createStereoPanner();
            const { stereoWidth } = getSsnnOutputCharacter(this.state.wetDry);
            panner.pan.value = Math.max(-1.0, Math.min(1.0, panVal * stereoWidth));
            panner.connect(destination);
            return panner;
        }
        return null;
    }

    /**
     * Pulse Engine: Mimics capacitors discharging, relay click sounds, and noise ticks.
     */
    private triggerPulseEngine(freq: number, pan: number, intensity: number, time: number, destination: AudioNode) {
        const decayTime = Math.max(0.01, this.state.decay * 0.12);

        const osc = this.ctx.createOscillator();
        const gainNode = this.ctx.createGain();

        osc.type = 'square';
        osc.frequency.setValueAtTime(freq, time);
        
        osc.frequency.exponentialRampToValueAtTime(freq * 3.5, time + 0.005);
        osc.frequency.exponentialRampToValueAtTime(freq, time + 0.02);

        gainNode.gain.setValueAtTime(0.0, time);
        gainNode.gain.linearRampToValueAtTime(intensity * 0.31, time + 0.002);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, time + decayTime);

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(Math.min(14000, Math.max(1800, freq * 4.5)), time);
        filter.frequency.exponentialRampToValueAtTime(Math.max(220, freq * 0.75), time + decayTime);

        osc.connect(filter);
        filter.connect(gainNode);

        const panner = this.createPanNode(pan, destination);
        gainNode.connect(panner ?? destination);

        // Spark transient static discharge click
        let noiseSource: AudioBufferSourceNode | null = null;
        let noiseGain: GainNode | null = null;
        let noiseFilter: BiquadFilterNode | null = null;
        
        if (this.noiseBuffer) {
            noiseSource = this.ctx.createBufferSource();
            noiseSource.buffer = this.noiseBuffer;
            const offset = Math.random() * (this.noiseBuffer.duration - 0.015);
            
            noiseGain = this.ctx.createGain();
            noiseGain.gain.setValueAtTime(0.0, time);
            noiseGain.gain.linearRampToValueAtTime(intensity * 0.36, time + 0.001);
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.008);
            
            noiseFilter = this.ctx.createBiquadFilter();
            noiseFilter.type = 'highpass';
            noiseFilter.frequency.setValueAtTime(2600.0, time);
            
            noiseSource.connect(noiseFilter);
            noiseFilter.connect(noiseGain);
            
            noiseGain.connect(panner ?? destination);
            
            noiseSource.start(time, offset);
            noiseSource.stop(time + 0.015);
        }

        osc.start(time);
        osc.stop(time + decayTime + 0.05);

        osc.onended = () => {
            try {
                osc.disconnect();
                gainNode.disconnect();
                filter.disconnect();
                panner?.disconnect();
                if (noiseSource) noiseSource.disconnect();
                if (noiseGain) noiseGain.disconnect();
                if (noiseFilter) noiseFilter.disconnect();
            } catch {}
        };
    }

    /**
     * Modal Synthesis Engine: Mimics wood percussions and metal tines.
     */
    private triggerModalEngine(freq: number, pan: number, intensity: number, time: number, destination: AudioNode) {
        const ring = 0.3 + 0.7 * this.state.reson;
        const decayTime = Math.max(0.07, this.state.decay * 0.54 * ring);

        const osc = this.ctx.createOscillator();
        const gainNode = this.ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, time);

        const partialRatios = [2.76, 5.4, 8.93];
        
        gainNode.gain.setValueAtTime(0.0, time);
        gainNode.gain.linearRampToValueAtTime(intensity * 0.25, time + 0.003);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, time + decayTime);

        osc.connect(gainNode);

        const panner = this.createPanNode(pan, destination);
        const target = panner ?? destination;
        gainNode.connect(panner ?? destination);

        // Mallet excitation click tick
        let noiseSource: AudioBufferSourceNode | null = null;
        let noiseGain: GainNode | null = null;
        let noiseFilter: BiquadFilterNode | null = null;
        
        if (this.noiseBuffer) {
            noiseSource = this.ctx.createBufferSource();
            noiseSource.buffer = this.noiseBuffer;
            const offset = Math.random() * (this.noiseBuffer.duration - 0.01);
            
            noiseGain = this.ctx.createGain();
            noiseGain.gain.setValueAtTime(0.0, time);
            noiseGain.gain.linearRampToValueAtTime(intensity * 0.38, time + 0.001);
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.005);
            
            noiseFilter = this.ctx.createBiquadFilter();
            noiseFilter.type = 'bandpass';
            noiseFilter.frequency.setValueAtTime(2800.0, time);
            noiseFilter.Q.setValueAtTime(5.0, time);
            
            noiseSource.connect(noiseFilter);
            noiseFilter.connect(noiseGain);
            noiseGain.connect(target);
            
            noiseSource.start(time, offset);
            noiseSource.stop(time + 0.01);
        }

        osc.start(time);
        osc.stop(time + decayTime + 0.05);

        // Partial resonators
        const resonators: Array<{ pOsc: OscillatorNode; pGain: GainNode }> = [];
        partialRatios.forEach((ratio, i) => {
            const pOsc = this.ctx.createOscillator();
            const pGain = this.ctx.createGain();
            
            pOsc.type = 'sine';
            pOsc.frequency.setValueAtTime(freq * ratio, time);

            pGain.gain.setValueAtTime(0.0, time);
            pGain.gain.linearRampToValueAtTime(intensity * 0.08 * (1.0 / (i + 1)), time + 0.002);
            pGain.gain.exponentialRampToValueAtTime(0.0001, time + decayTime * (0.3 / (i + 1)));

            pOsc.connect(pGain);
            pGain.connect(target);

            pOsc.start(time);
            pOsc.stop(time + decayTime + 0.05);
            resonators.push({ pOsc, pGain });
        });

        osc.onended = () => {
            try {
                osc.disconnect();
                gainNode.disconnect();
                panner?.disconnect();
                if (noiseSource) noiseSource.disconnect();
                if (noiseGain) noiseGain.disconnect();
                if (noiseFilter) noiseFilter.disconnect();
                resonators.forEach(res => {
                    res.pOsc.disconnect();
                    res.pGain.disconnect();
                });
            } catch {}
        };
    }

    /**
     * SYNaptic FM Synthesis: FM synthesis driven directly by the spiking neuron activations.
     */
    private triggerSynapticFMEngine(freq: number, pan: number, intensity: number, time: number, destination: AudioNode) {
        const decayTime = Math.max(0.05, this.state.decay * 0.28);

        const carrier = this.ctx.createOscillator();
        const modulator = this.ctx.createOscillator();
        const modGain = this.ctx.createGain();
        const mainGain = this.ctx.createGain();

        carrier.type = 'sine';
        carrier.frequency.setValueAtTime(freq, time);

        modulator.type = 'sine';
        modulator.frequency.setValueAtTime(freq * 1.414, time);

        const modAmount = freq * this.state.modDepth * (0.6 + intensity * 4.2);
        modGain.gain.setValueAtTime(modAmount, time);
        modGain.gain.linearRampToValueAtTime(0, time + decayTime);

        mainGain.gain.setValueAtTime(0.0, time);
        mainGain.gain.linearRampToValueAtTime(intensity * 0.25, time + 0.004);
        mainGain.gain.exponentialRampToValueAtTime(0.0001, time + decayTime);

        modulator.connect(modGain);
        modGain.connect(carrier.frequency);
        carrier.connect(mainGain);

        const panner = this.createPanNode(pan, destination);
        mainGain.connect(panner ?? destination);

        carrier.start(time);
        modulator.start(time);
        carrier.stop(time + decayTime + 0.05);
        modulator.stop(time + decayTime + 0.05);
        carrier.onended = () => {
            carrier.disconnect();
            modulator.disconnect();
            modGain.disconnect();
            mainGain.disconnect();
            panner?.disconnect();
        };
    }

    private getSample(engine: SampleEngine) {
        return this.captureActive && this.hasCapture && this.recordBuffer
            ? { buffer: this.recordBuffer, sourceHz: null }
            : this.samples[engine];
    }

    /**
     * Three staggered slices make the plucked source into a granular cloud.
     * The grain window affects both its reading range and audible duration.
     */
    private triggerGranularEngine(freq: number, pan: number, intensity: number, layerIndex: number, time: number, destination: AudioNode) {
        const { buffer, sourceHz } = this.getSample('granular');
        const playbackRate = sourceHz ? freq / sourceHz : 1;
        const window = Math.min(buffer.duration, this.state.buffLen / this.ctx.sampleRate);
        const grainLength = Math.min(window / playbackRate * 0.8, 0.035 + this.state.decay * 0.065 + window * 0.09);
        const readSpan = Math.max(0, window - grainLength * playbackRate);
        const position = (layerIndex % 8) / 7;
        const origin = sourceHz ? 0 : buffer.duration - window;
        const grainCount = 3;

        for (let i = 0; i < grainCount; i++) {
            const start = time + i * grainLength * 0.28;
            const end = start + grainLength;
            const source = this.ctx.createBufferSource();
            const envelope = this.ctx.createGain();
            const panner = this.createPanNode(pan + (i - 1) * 0.27, destination);
            source.buffer = buffer;
            source.playbackRate.setValueAtTime(playbackRate, start);
            envelope.gain.setValueAtTime(0, start);
            envelope.gain.linearRampToValueAtTime(intensity * (0.32 - 0.045 * i), start + grainLength * 0.13);
            envelope.gain.linearRampToValueAtTime(0, end);
            source.connect(envelope).connect(panner ?? destination);
            const offset = origin + readSpan * (position * 0.24 + i * 0.09);
            source.onended = () => { source.disconnect(); envelope.disconnect(); panner?.disconnect(); };
            source.start(start, offset);
            source.stop(end);
        }
    }

    /**
     * Standard FM Synthesis Engine (Carrier + Modulator).
     */
    private triggerFMEngine(freq: number, pan: number, intensity: number, time: number, destination: AudioNode) {
        const decayTime = Math.max(0.065, this.state.decay * 0.36);

        const carrier = this.ctx.createOscillator();
        const modulator = this.ctx.createOscillator();
        const modGain = this.ctx.createGain();
        const mainGain = this.ctx.createGain();

        carrier.type = 'triangle';
        carrier.frequency.setValueAtTime(freq, time);

        modulator.type = 'sine';
        modulator.frequency.setValueAtTime(freq * 2.00, time);

        const index = freq * this.state.modDepth * 5.4;
        modGain.gain.setValueAtTime(index, time);
        modGain.gain.linearRampToValueAtTime(index * 0.65, time + decayTime * 0.58);
        modGain.gain.linearRampToValueAtTime(0, time + decayTime);

        mainGain.gain.setValueAtTime(0.0, time);
        mainGain.gain.linearRampToValueAtTime(intensity * 0.31, time + 0.005);
        mainGain.gain.exponentialRampToValueAtTime(0.0001, time + decayTime);

        modulator.connect(modGain);
        modGain.connect(carrier.frequency);
        carrier.connect(mainGain);

        const panner = this.createPanNode(pan, destination);
        mainGain.connect(panner ?? destination);

        carrier.start(time);
        modulator.start(time);
        carrier.stop(time + decayTime + 0.05);
        modulator.stop(time + decayTime + 0.05);
        carrier.onended = () => {
            carrier.disconnect();
            modulator.disconnect();
            modGain.disconnect();
            mainGain.disconnect();
            panner?.disconnect();
        };
    }

    /**
     * Pluck a fractional-length delay line offline per note. A feedback loop
     * built from browser AudioNodes is delayed by a whole render block.
     */
    private triggerCombEngine(freq: number, pan: number, intensity: number, time: number, destination: AudioNode) {
        const { sampleRate } = this.ctx;
        const decay = Math.max(0.085, this.state.decay * 0.6);
        const sampleCount = Math.ceil(decay * sampleRate);
        const delay = sampleRate / freq;
        const buffer = this.ctx.createBuffer(1, sampleCount, sampleRate);
        const data = buffer.getChannelData(0);
        const noise = this.noiseBuffer?.getChannelData(0);
        const damping = this.state.loPass ? 0.31 : 0.03;
        const feedback = Math.min(0.999, 0.9 + 0.09 * this.state.cfGain * this.state.reson);
        const excitationWidth = Math.ceil(delay) + 1;
        const noiseStart = noise ? Math.floor(Math.random() * (noise.length - excitationWidth)) : 0;

        for (let i = 0; i < sampleCount; i++) {
            if (i < excitationWidth) {
                data[i] = noise?.[noiseStart + i] ?? 0;
                continue;
            }
            const previous = i - delay + damping;
            const left = Math.floor(previous);
            const fraction = previous - left;
            const fractionalTap = data[left] * (1 - fraction) + data[left + 1] * fraction;
            data[i] = feedback * (fractionalTap * (1 - damping) + (data[left - 1] ?? 0) * damping);
        }

        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        const envelope = this.ctx.createGain();
        const panner = this.createPanNode(pan, destination);
        const attack = Math.min(0.004, 1.0 / freq);
        envelope.gain.setValueAtTime(0, time);
        envelope.gain.linearRampToValueAtTime(intensity * 0.28, time + attack);
        envelope.gain.exponentialRampToValueAtTime(0.0001, time + decay);
        source.connect(envelope).connect(panner ?? destination);
        source.onended = () => { source.disconnect(); envelope.disconnect(); panner?.disconnect(); };
        source.start(time);
    }

    private tapeReleaseSeconds() {
        return Math.max(0.12, this.state.decayFact * 1.5);
    }

    /** A slowed, filtered loop with separate, quieter tape echoes. */
    private triggerTapeEngine(freq: number, pan: number, intensity: number, layerIndex: number, time: number, destination: AudioNode) {
        const { buffer, sourceHz } = this.getSample('tape');
        const playable = Math.min(buffer.duration, this.state.buffLen / this.ctx.sampleRate);
        const offset = (buffer.duration - playable) * (sourceHz ? layerIndex / (SSNN_LAYERS - 1) * 0.24 : 1);
        const length = this.tapeReleaseSeconds();
        const rate = sourceHz ? freq / sourceHz : 1;
        const source = this.ctx.createBufferSource();
        const filter = this.ctx.createBiquadFilter();
        const envelope = this.ctx.createGain();
        const panner = this.createPanNode(pan, destination);
        const target = panner ?? destination;

        source.buffer = buffer;
        source.loop = true;
        source.loopStart = offset;
        source.loopEnd = offset + playable;
        source.playbackRate.setValueAtTime(rate, time);
        filter.type = 'lowpass';
        filter.frequency.value = Math.min(7800, 2000 + freq * 3.5);
        envelope.gain.setValueAtTime(0, time);
        envelope.gain.linearRampToValueAtTime(intensity * 0.5, time + 0.036);
        envelope.gain.exponentialRampToValueAtTime(0.0001, time + length);
        source.connect(filter).connect(envelope).connect(target);
        const echo = this.ctx.createDelay(0.35);
        echo.delayTime.value = 0.115 + layerIndex * 0.003;
        const echoGain = this.ctx.createGain();
        echoGain.gain.value = 0.32;
        envelope.connect(echo).connect(echoGain).connect(target);

        source.onended = () => {
            const finish = () => [source, filter, envelope, echo, echoGain, panner].forEach(node => node?.disconnect());
            setTimeout(finish, Math.round(echo.delayTime.value * 1000) + 25);
        };
        source.start(time, offset);
        source.stop(time + length);
    }
}

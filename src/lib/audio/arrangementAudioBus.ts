import type { ArrangementState, AutomationParameter, Lane, LaneAutomation } from '@/types/sonic';
import { routeArrangementOrbit } from 'superdough';
import { sampleMeterTaps } from './studioMixerLevels';
import {
    getMeterChannels,
    getOutputAnalyser,
    getStudioMasterOutput,
    STUDIO_ORBITS,
} from './studioMeter';

export const SPECTRUM_BAND_FREQUENCIES = [
    32, 50, 63, 95, 125, 180, 250, 360, 500, 720, 1000, 1450, 2000, 4000, 8000, 16000,
] as const;

export interface ArrangementLaneOrbitInfo {
    orbit: number;
    laneId: string;
}

export interface ImportedAudioAsset {
    id: string;
    name: string;
    buffer: AudioBuffer;
    durationSec: number;
    peaks: number[];
}

const audioAssetRegistry = new Map<string, ImportedAudioAsset>();

export function registerImportedAudioAsset(name: string, buffer: AudioBuffer, bucketCount = 128): ImportedAudioAsset {
    const id = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const peaks = extractWaveformPeaks(buffer, bucketCount);
    const asset: ImportedAudioAsset = {
        id,
        name,
        buffer,
        durationSec: buffer.duration,
        peaks,
    };
    audioAssetRegistry.set(id, asset);
    return asset;
}

export function getImportedAudioAsset(id: string | undefined): ImportedAudioAsset | null {
    if (!id) return null;
    return audioAssetRegistry.get(id) ?? null;
}

/** Compute normalized peak envelope (0..1) directly from an AudioBuffer without spawning Workers. */
export function extractWaveformPeaks(buffer: AudioBuffer, buckets = 128): number[] {
    const count = Math.max(8, Math.min(512, Math.round(buckets)));
    const channel = buffer.getChannelData(0);
    const second = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
    const len = channel.length;
    if (len === 0) return Array.from({ length: count }, () => 0);

    const step = Math.max(1, Math.floor(len / count));
    const raw: number[] = new Array(count).fill(0);
    let maxPeak = 0.0001;
    for (let i = 0; i < count; i++) {
        const start = i * step;
        const end = Math.min(len, start + step);
        let peak = 0;
        const stride = Math.max(1, Math.floor((end - start) / 64));
        for (let j = start; j < end; j += stride) {
            const sample = second
                ? Math.max(Math.abs(channel[j]), Math.abs(second[j]))
                : Math.abs(channel[j]);
            if (sample > peak) peak = sample;
        }
        raw[i] = peak;
        if (peak > maxPeak) maxPeak = peak;
    }
    return raw.map((v) => Math.round((v / maxPeak) * 1000) / 1000);
}

/** Deterministic Superdough orbit mapping for Arrangement lanes (canonical 11..15, custom 20..63). */
export function getArrangementLaneOrbit(lane: Pick<Lane, 'id' | 'type'>, laneIndex: number): number {
    if (lane.id === 'lane-drums') return STUDIO_ORBITS.drums;
    if (lane.id === 'lane-bass') return STUDIO_ORBITS.bass;
    if (lane.id === 'lane-melody') return STUDIO_ORBITS.melody;
    if (lane.id === 'lane-vocals') return STUDIO_ORBITS.voice;
    if (lane.id === 'lane-fx') return STUDIO_ORBITS.fx;
    if (lane.type === 'drums' || lane.type === 'bass' || lane.type === 'melody' || lane.type === 'voice' || lane.type === 'fx') {
        if (laneIndex < 5) return STUDIO_ORBITS[lane.type];
    }
    return Math.min(63, 20 + Math.max(0, laneIndex));
}

export function getLiveArrangementOrbit(laneIndex: number): number {
    return 128 + laneIndex;
}

export function isAutomationSend(lane: Lane): boolean {
    return lane.type === 'fx' && !lane.clips.length && !!lane.automation;
}

export function dbToGain(db: number): number {
    if (!Number.isFinite(db) || db <= -59.5) return 0;
    return Math.pow(10, Math.max(-60, Math.min(12, db)) / 20);
}

export function gainToDb(gain: number): number {
    if (!Number.isFinite(gain) || gain <= 0.0008) return -Infinity;
    return 20 * Math.log10(gain);
}

export function formatDbReadout(gain: number): string {
    const db = gainToDb(gain);
    if (!Number.isFinite(db) || db <= -59.5) return '-∞ dB';
    const rounded = Math.round(db * 10) / 10;
    return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} dB`;
}

/** Smoothly sample a lane's automation curve (0..1) at any bar position using cosine/linear interpolation. */
export function sampleLaneAutomation(automation: LaneAutomation | undefined, bar: number): number | null {
    if (!automation || !automation.enabled || automation.points.length === 0) return null;
    const pts = automation.points;
    if (bar <= pts[0].bar) return pts[0].value;
    const last = pts[pts.length - 1];
    if (bar >= last.bar) return last.value;

    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (bar >= a.bar && bar <= b.bar) {
            const span = Math.max(1e-6, b.bar - a.bar);
            const t = Math.max(0, Math.min(1, (bar - a.bar) / span));
            const eased = a.curve === 'linear' ? t : 0.5 - 0.5 * Math.cos(t * Math.PI);
            return Math.max(0, Math.min(1, a.value + (b.value - a.value) * eased));
        }
    }
    return last.value;
}

/** Convert normalized 0..1 automation value to Strudel parameter value. */
export function mapAutomationToParameterValue(parameter: AutomationParameter, norm: number): number {
    const clamped = Math.max(0, Math.min(1, norm));
    switch (parameter) {
        case 'volume':
            return Math.round(clamped * 1.15 * 1000) / 1000;
        case 'pan':
            return Math.round(clamped * 1000) / 1000; // Strudel .pan() uses 0 (L) .. 0.5 (C) .. 1 (R)
        case 'reverb':
            return Math.round(clamped * 0.92 * 1000) / 1000;
        case 'delay':
            return Math.round(clamped * 0.72 * 1000) / 1000;
        case 'filterCutoff':
            // Logarithmic sweep 140 Hz .. 14,000 Hz
            return Math.round(140 * Math.pow(100, clamped));
    }
}

/** Compile a lane automation curve into a bar-indexed Strudel angle-bracket pattern expression. */
export function compileAutomationPattern(automation: LaneAutomation | undefined, totalBars: number): { method: string; expr: string } | null {
    if (!automation || !automation.enabled || automation.points.length < 2) return null;
    const bars = Math.max(1, Math.min(64, Math.round(totalBars)));
    const values: string[] = [];
    for (let bar = 0; bar < bars; bar++) {
        const sampled = sampleLaneAutomation(automation, bar + 0.5) ?? 0.5;
        const mapped = mapAutomationToParameterValue(automation.parameter, sampled);
        values.push(automation.parameter === 'filterCutoff' ? String(mapped) : mapped.toFixed(2));
    }
    const methodMap: Record<AutomationParameter, string> = {
        volume: 'postgain',
        pan: 'pan',
        reverb: 'room',
        delay: 'delay',
        filterCutoff: 'lpf',
    };
    return {
        method: methodMap[automation.parameter],
        expr: `m("<${values.join(' ')}>")`,
    };
}

/** Live Master & Per-Orbit Console State (no AudioContext created until user starts playback). */
export interface MasterConsoleSettings {
    gainDb: number;    // -60 .. +6 dB (0 dB default)
    trimDb: number;    // -12 .. +12 dB (0 dB default)
    pan: number;       // -1 .. +1 (0 default)
    muted: boolean;
    mono: boolean;
}

let masterState: Readonly<MasterConsoleSettings> = {
    gainDb: 0,
    trimDb: 0,
    pan: 0,
    muted: false,
    mono: false,
};

let fftScratch: Float32Array<ArrayBuffer> | null = null;
let timeScratch: Float32Array<ArrayBuffer> | null = null;

const masterListeners = new Set<() => void>();

export function getMasterConsoleSettings(): Readonly<MasterConsoleSettings> {
    return masterState;
}

export function subscribeMasterConsoleSettings(listener: () => void) {
    masterListeners.add(listener);
    return () => { masterListeners.delete(listener); };
}

export function updateMasterConsoleSettings(partial: Partial<MasterConsoleSettings>) {
    masterState = { ...masterState, ...partial };
    applyLiveMasterGain();
    for (const listener of masterListeners) listener();
    return masterState;
}

interface ConsoleChannel {
    pan: StereoPannerNode;
    output: GainNode;
}

interface ConsoleBus extends ConsoleChannel {
    studio: GainNode;
    sum: GainNode;
    lanes: Map<number, ConsoleChannel>;
}

let consoleBus: ConsoleBus | null = null;

function makeChannel(destination: AudioNode): ConsoleChannel {
    const context = destination.context;
    const pan = context.createStereoPanner();
    // Explicit stereo also upmixes the mono monitor sum to identical L/R at center.
    pan.channelCountMode = 'explicit';
    const output = context.createGain();
    pan.connect(output);
    output.connect(destination);
    return { pan, output };
}

function smooth(param: AudioParam, value: number, now: number) {
    param.setTargetAtTime(value, now, 0.012);
}

function applyLiveMasterGain(): void {
    if (!consoleBus || consoleBus.studio.context.state === 'closed') return;
    const { sum, pan, output } = consoleBus;
    const now = sum.context.currentTime;
    sum.channelCount = masterState.mono ? 1 : 2;
    smooth(pan.pan, masterState.pan, now);
    smooth(output.gain, masterState.muted ? 0 : dbToGain(masterState.gainDb) * dbToGain(masterState.trimDb), now);
}

/** Called by the unlocked SONG transport, including when its mixer is hidden. */
export function syncLiveArrangementMix(arrangement: ArrangementState): void {
    const studio = getStudioMasterOutput();
    if (!studio || studio.context.state === 'closed') return;
    if (!consoleBus || consoleBus.studio !== studio) {
        const master = makeChannel(studio);
        const sum = studio.context.createGain();
        sum.channelCountMode = 'explicit';
        sum.connect(master.pan);
        consoleBus = { ...master, studio, sum, lanes: new Map() };
    }
    const bus = consoleBus;
    const now = studio.context.currentTime;
    const allLanes = arrangement.groups.flatMap(group => group.lanes.map(lane => ({ lane, group })));
    const soloGroup = arrangement.groups.some(group => group.solo);
    const soloLane = allLanes.some(({ lane }) => lane.solo && !isAutomationSend(lane));
    const used = new Set<number>();
    allLanes.forEach(({ lane, group }, index) => {
        if (!lane.clips.length) return;
        const orbit = getLiveArrangementOrbit(index);
        used.add(orbit);
        let channel = bus.lanes.get(orbit);
        if (!channel) {
            channel = makeChannel(bus.sum);
            bus.lanes.set(orbit, channel);
        }
        routeArrangementOrbit(orbit, channel.pan);
        const silenced = lane.muted || group.muted || (soloGroup && !group.solo) || (soloLane && !lane.solo && !group.solo);
        smooth(channel.pan.pan, lane.pan, now);
        smooth(channel.output.gain, silenced ? 0 : lane.volume * group.volume * dbToGain(lane.trimDb ?? 0), now);
    });
    for (const [orbit, channel] of bus.lanes) {
        if (!used.has(orbit)) smooth(channel.output.gain, 0, now);
    }
    applyLiveMasterGain();
}

export interface LiveLaneMeterReading {
    rms: number;      // 0..1 normalized meter height
    peak: number;     // 0..1 normalized peak
    rmsDbfs: number;
    peakDbfs: number;
}

function dbfsToMeterNorm(dbfs: number): number {
    if (!Number.isFinite(dbfs) || dbfs <= -60) return 0;
    return Math.max(0, Math.min(1, (dbfs + 60) / 60));
}

/** Real post-effects orbit meter for a SONG lane. Returns null when audio is idle or orbit is uninitialized. */
export function readArrangementLaneLevel(_lane: Pick<Lane, 'id' | 'type'>, laneIndex: number): LiveLaneMeterReading | null {
    const channel = consoleBus?.lanes.get(getLiveArrangementOrbit(laneIndex));
    if (!channel || channel.output.context.state !== 'running') return null;
    const sample = sampleMeterTaps(getMeterChannels(getOutputAnalyser(channel.output)));
    if (!sample) return null;
    return {
        rms: dbfsToMeterNorm(sample.rmsDbfs),
        peak: dbfsToMeterNorm(sample.peakDbfs),
        rmsDbfs: sample.rmsDbfs,
        peakDbfs: sample.peakDbfs,
    };
}

export interface LiveMasterTelemetry {
    leftNorm: number;
    rightNorm: number;
    peakNorm: number;
    peakDbfs: number;
    bands: number[]; // 16 bands normalized 0..1
}

function readChannelDbfs(analyser: AnalyserNode): { rmsDbfs: number; peakDbfs: number } {
    if (!timeScratch || timeScratch.length !== analyser.fftSize) {
        timeScratch = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    }
    analyser.getFloatTimeDomainData(timeScratch);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < timeScratch.length; i++) {
        const v = Math.abs(timeScratch[i]);
        sumSq += v * v;
        if (v > peak) peak = v;
    }
    const rms = Math.sqrt(sumSq / timeScratch.length);
    return {
        rmsDbfs: rms > 1e-6 ? 20 * Math.log10(rms) : -100,
        peakDbfs: peak > 1e-6 ? 20 * Math.log10(peak) : -100,
    };
}

/** Read real stereo L/R levels and 16-band logarithmic FFT spectrum from the master bus analyser. */
export function readArrangementMasterTelemetry(): LiveMasterTelemetry | null {
    if (!consoleBus || consoleBus.output.context.state !== 'running') return null;
    const master = getOutputAnalyser(consoleBus.output);

    const channels = getMeterChannels(master);
    const left = readChannelDbfs(channels[0] ?? master);
    const right = readChannelDbfs(channels[1] ?? channels[0] ?? master);

    if (!fftScratch || fftScratch.length !== master.frequencyBinCount) {
        fftScratch = new Float32Array(new ArrayBuffer(master.frequencyBinCount * 4));
    }
    master.getFloatFrequencyData(fftScratch);
    const nyquist = master.context.sampleRate / 2;
    const binHz = nyquist / master.frequencyBinCount;

    const bands = SPECTRUM_BAND_FREQUENCIES.map((freq, idx) => {
        const lowFreq = idx === 0 ? 20 : Math.sqrt(SPECTRUM_BAND_FREQUENCIES[idx - 1] * freq);
        const highFreq = idx === SPECTRUM_BAND_FREQUENCIES.length - 1
            ? Math.min(nyquist, 20000)
            : Math.sqrt(freq * SPECTRUM_BAND_FREQUENCIES[idx + 1]);
        const startBin = Math.max(0, Math.floor(lowFreq / binHz));
        const endBin = Math.min(fftScratch!.length - 1, Math.max(startBin, Math.ceil(highFreq / binHz)));
        let maxDb = -90;
        for (let b = startBin; b <= endBin; b++) {
            const db = fftScratch![b];
            if (db > maxDb) maxDb = db;
        }
        return Math.max(0, Math.min(1, (maxDb + 84) / 76));
    });

    const peakDbfs = Math.max(left.peakDbfs, right.peakDbfs);
    return {
        leftNorm: dbfsToMeterNorm(left.rmsDbfs),
        rightNorm: dbfsToMeterNorm(right.rmsDbfs),
        peakNorm: dbfsToMeterNorm(peakDbfs),
        peakDbfs,
        bands,
    };
}

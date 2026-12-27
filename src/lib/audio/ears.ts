import type { InstrumentType } from '@/types/sonic';
import { earGain, gatedLoudness, toReading, type SoundReading } from './loudness';

/** How a stem comes through. `clear` is the share of its playing time, in percent, in which the rest of the mix doesn't cover it. */
export type HeardStem = SoundReading & {
    clear: number;
    /** 95th-to-10th percentile ~21 ms envelope swing in dB during active moments (e.g. 4–9 dB for sidechained bass). */
    pumpingDb?: number;
    /** Peak minus RMS crest factor in dB. */
    crestFactorDb?: number;
};
export type Hearing = {
    seconds: number;
    mix: SoundReading & { crestFactorDb?: number };
    stems: Partial<Record<InstrumentType, HeardStem>>;
    notes: string[];
    /** True when drums and bass simultaneously saturate 40–140 Hz sub-lows without sidechain ducking or EQ separation. */
    lowEndClash?: boolean;
    /** Actionable FOH sound-engineering diagnostics (sidechain pocket, sub-bass mud, crest compression). */
    fohHints?: string[];
};
/** What one source did in a tenth of a second: its highest sample, the power of its lows, mids and highs, and of each octave as the ear weighs it. */
export type Moment = { peak: number; areas: number[]; octaves: number[]; subEnvelopes?: number[]; rmsPower?: number };
type Stems<T> = Partial<Record<InstrumentType, T>>;

export const TICK = .1, SPECTRUM = 4096;
const OCTAVES = 10, WINDOW = 80, FEWEST = 10;
/** The power a Blackman window leaves of a sound. */
const BLACKMAN = .3046;
/** In a rest, a stem falls this far below its loudest moment. */
const REST = 10 ** -3;
/**
 * A sound 3 dB softer than the rest in every octave is covered, and 20 dB below the whole mix nobody notices it even alone.
 * Tuned on the 43 genre mixes: as they are, no part of them falls below a clear share of 25%. With the bass turned down
 * by 18 dB nearly all of them do.
 */
const COVERED_BY = 10 ** -.3, TOO_SOFT = 10 ** -2, HARD_TO_HEAR = 25;

const total = (list: readonly number[]) => list.reduce((sum, value) => sum + value, 0);
const places = new Map<number, { octave: Uint8Array; area: Uint8Array; ear: Float64Array }>();
/** Where each step of a spectrum belongs. */
function placesOf(rate: number) {
    let found = places.get(rate);
    if (!found) {
        const size = SPECTRUM / 2, hz = (i: number) => i * rate / SPECTRUM;
        found = {
            octave: Uint8Array.from({ length: size }, (_, i) => Math.min(OCTAVES - 1, Math.max(0, Math.round(Math.log2(Math.max(1, hz(i)) / 31.25))))),
            area: Uint8Array.from({ length: size }, (_, i) => hz(i) < 200 ? 0 : hz(i) <= 4000 ? 1 : 2),
            ear: Float64Array.from({ length: size }, (_, i) => earGain(rate, hz(i))),
        };
        places.set(rate, found);
    }
    return found;
}

/** Reads the spectra (dB, as an AnalyserNode gives them) and the samples of each side of a sound. */
export function momentOf(sides: readonly { spectrum: Float32Array; samples: Float32Array }[], rate: number, gain = 1): Moment {
    const { octave, area, ear } = placesOf(rate), octaves = new Array<number>(OCTAVES).fill(0), areas = [0, 0, 0], scale = 2 * gain * gain / BLACKMAN;
    let peak = 0;
    const subWindows = 4;
    const subSums = new Array<number>(subWindows).fill(0);
    const subCounts = new Array<number>(subWindows).fill(0);
    let totalSq = 0;
    let totalSamples = 0;
    for (const { spectrum, samples } of sides) {
        for (let i = 1; i < spectrum.length; i++) {
            if (!(spectrum[i] > -120)) continue;
            const power = scale * Math.exp(spectrum[i] * .230258509299);
            areas[area[i]] += power / sides.length;
            octaves[octave[i]] += power * ear[i];
        }
        const winLen = Math.max(1, Math.floor(samples.length / subWindows));
        for (let i = 0; i < samples.length; i++) {
            const v = samples[i] * gain;
            const size = v < 0 ? -v : v;
            if (size > peak) peak = size;
            const sq = v * v;
            totalSq += sq;
            totalSamples++;
            const wIdx = Math.min(subWindows - 1, Math.floor(i / winLen));
            subSums[wIdx] += sq;
            subCounts[wIdx]++;
        }
    }
    const subEnvelopes = subSums.map((s, idx) => Math.sqrt(s / Math.max(1, subCounts[idx])));
    const rmsPower = totalSamples > 0 ? totalSq / totalSamples : 0;
    return { peak, areas, octaves, subEnvelopes, rmsPower };
}

function computeCrestFactorDb(list: readonly Moment[], maxPeak: number): number | undefined {
    if (!(maxPeak > 1e-6) || list.length === 0) return undefined;
    const meanPower = list.reduce((s, m) => s + (m.rmsPower ?? 0), 0) / list.length;
    if (!(meanPower > 1e-12)) return undefined;
    const rms = Math.sqrt(meanPower);
    return Math.round(Math.max(0, 20 * Math.log10(maxPeak / rms)) * 10) / 10;
}

function computePumpingDb(envelopes: readonly number[]): number | undefined {
    const active = envelopes.filter((v) => v > 1e-5).sort((a, b) => a - b);
    if (active.length < 8) return undefined;
    const p95 = active[Math.min(active.length - 1, Math.floor(active.length * 0.95))];
    const p10 = active[Math.max(0, Math.floor(active.length * 0.1))];
    if (!(p95 > 1e-5)) return undefined;
    return Math.round(Math.max(0, 20 * Math.log10(p95 / Math.max(p10, p95 * 1e-2))) * 10) / 10;
}

/** Listens to the last seconds of a mix, stem by stem. */
export class Ears {
    private moments: { mix: Moment; stems: Stems<Moment> }[] = [];
    /** Call it every tenth of a second. */
    add(mix: Moment, stems: Stems<Moment>) {
        this.moments.push({ mix, stems });
        if (this.moments.length > WINDOW) this.moments.shift();
    }
    clear() { this.moments = []; }

    read(): Hearing | null {
        const { moments } = this;
        if (moments.length < FEWEST) return null;
        const reading = (list: Moment[]): SoundReading => toReading(
            gatedLoudness(list.map(({ octaves }) => total(octaves))), Math.max(...list.map(({ peak }) => peak)),
            [0, 1, 2].map(i => total(list.map(({ areas }) => areas[i])) / list.length),
        );
        const names = [...new Set(moments.flatMap(({ stems }) => Object.keys(stems)))] as InstrumentType[];
        const stems: Hearing['stems'] = {}, notes: string[] = [], nothing: Moment = { peak: 0, areas: [0, 0, 0], octaves: new Array<number>(OCTAVES).fill(0) };
        const whole = moments.map(({ stems }) => total(Object.values(stems).map(({ octaves }) => total(octaves)))), typical = total(whole) / whole.length;
        for (const name of names) {
            const own = moments.map(({ stems }) => stems[name] ?? nothing), power = own.map(({ octaves }) => total(octaves)), loudest = Math.max(...power);
            const heard = reading(own);
            if (heard.loudness <= -70) continue;
            const cover: Stems<number> = {};
            let plays = 0, clear = 0;
            const activeMoments: Moment[] = [];
            const activeSubEnvelopes: number[] = [];
            moments.forEach(({ stems }, at) => {
                if (power[at] <= loudest * REST) return;
                plays++;
                activeMoments.push(own[at]);
                if (own[at].subEnvelopes) activeSubEnvelopes.push(...own[at].subEnvelopes!);
                const { octaves } = own[at], others = names.filter(other => other !== name && stems[other]);
                const free = octaves.some((value, i) => value >= typical * TOO_SOFT && value >= COVERED_BY * total(others.map(other => stems[other]!.octaves[i])));
                if (free) { clear++; return; }
                const strongest = octaves.indexOf(Math.max(...octaves));
                for (const other of others) cover[other] = (cover[other] ?? 0) + stems[other]!.octaves[strongest];
            });
            const stemMaxPeak = Math.max(0, ...activeMoments.map((m) => m.peak));
            const pumpingDb = computePumpingDb(activeSubEnvelopes);
            const crestFactorDb = computeCrestFactorDb(activeMoments, stemMaxPeak);
            stems[name] = {
                ...heard,
                clear: Math.round(100 * clear / plays),
                ...(pumpingDb !== undefined ? { pumpingDb } : {}),
                ...(crestFactorDb !== undefined ? { crestFactorDb } : {}),
            };
            // Effects and textures are meant to stay behind the rest.
            if (name !== 'fx' && stems[name].clear < HARD_TO_HEAR && names.length > 1) {
                const [by] = (Object.entries(cover) as [InstrumentType, number][]).sort((a, b) => b[1] - a[1])[0] ?? [];
                notes.push(`${name} is hard to hear: ${100 - stems[name].clear}% of the time it is covered${by ? `, mostly by ${by}` : ''}.`);
            }
        }

        const fohHints: string[] = [];
        let lowEndClash = false;
        if (stems.drums && stems.bass) {
            let kickTicks = 0;
            let clashTicks = 0;
            for (const { stems: s } of moments) {
                const dLow = s.drums?.areas[0] ?? 0;
                const bLow = s.bass?.areas[0] ?? 0;
                if (dLow > 1e-4) {
                    kickTicks++;
                    // Both drums and bass push strong <200 Hz energy in the exact same 100 ms window
                    if (bLow > dLow * 0.45) clashTicks++;
                }
            }
            const bassPumping = stems.bass.pumpingDb ?? 0;
            if (kickTicks >= 4 && clashTicks / kickTicks >= 0.6 && bassPumping < 2.5) {
                lowEndClash = true;
                fohHints.push('drums and bass clash in the sub lows (40-140 Hz); add .duck("bass") on the kick or trim bass low EQ.');
            }
        }

        const mixMoments = moments.map(({ mix }) => mix);
        const mixReading = reading(mixMoments);
        const mixMaxPeak = Math.max(0, ...mixMoments.map((m) => m.peak));
        const mixCrest = computeCrestFactorDb(mixMoments, mixMaxPeak);
        if (mixCrest !== undefined && mixCrest < 4.5 && mixReading.loudness > -14) {
            fohHints.push(`Master dynamics are heavily compressed (crest factor ${mixCrest} dB); lower dense stem gains for cleaner punch.`);
        }

        return {
            seconds: Math.round(moments.length * TICK),
            mix: { ...mixReading, ...(mixCrest !== undefined ? { crestFactorDb: mixCrest } : {}) },
            stems,
            notes,
            lowEndClash,
            ...(fohHints.length > 0 ? { fohHints } : {}),
        };
    }
}

type Tap = { node: AudioNode; input: GainNode; sides: { analyser: AnalyserNode; spectrum: Float32Array<ArrayBuffer>; samples: Float32Array<ArrayBuffer> }[] };
/** Where to listen. The mix is taken before the limiter, and `master` is the master fader, which the stems haven't passed yet. */
export type EarSources = { mix: AudioNode | null; stems: Stems<AudioNode | null>; master: number };

/** Listens to the studio for as long as somebody asks what it hears. It never opens an audio context. */
export class StudioEars {
    private readonly ears = new Ears();
    private taps = new Map<string, Tap>();
    private timer: ReturnType<typeof setInterval> | undefined;
    private asked = 0;
    constructor(private readonly sources: () => EarSources) {}

    /** What the last seconds sounded like, or null while there is too little to tell. */
    read(): Hearing | null {
        this.asked = performance.now();
        this.timer ??= setInterval(() => this.listen(), TICK * 1000);
        return this.ears.read();
    }
    stop() {
        clearInterval(this.timer);
        this.timer = undefined;
        for (const tap of this.taps.values()) this.release(tap);
        this.taps.clear();
        this.ears.clear();
    }
    private release({ node, input }: Tap) {
        try { node.disconnect(input); } catch { /* The node is gone already. */ }
        input.disconnect();
    }
    private listen() {
        if (performance.now() - this.asked > 15_000) return this.stop();
        const { mix, stems, master } = this.sources();
        if (!mix || mix.context.state !== 'running') return this.ears.clear();
        const heard: Stems<Moment> = {};
        for (const [name, node] of Object.entries(stems) as [InstrumentType, AudioNode | null][]) if (node) heard[name] = this.moment(name, node, master);
        const whole = this.moment('mix', mix, 1);
        // Silence between two pieces says nothing about either of them.
        if (whole.peak > 1e-4) this.ears.add(whole, heard);
        else this.ears.clear();
    }
    private moment(name: string, node: AudioNode, gain: number): Moment {
        let tap = this.taps.get(name);
        if (tap?.node !== node) {
            if (tap) this.release(tap);
            const { context } = node, input = context.createGain(), splitter = context.createChannelSplitter(2);
            input.channelCount = 2;
            input.channelCountMode = 'explicit';
            node.connect(input).connect(splitter);
            tap = { node, input, sides: [0, 1].map(side => {
                const analyser = context.createAnalyser();
                analyser.fftSize = SPECTRUM;
                analyser.smoothingTimeConstant = 0;
                splitter.connect(analyser, side);
                return { analyser, spectrum: new Float32Array(SPECTRUM / 2), samples: new Float32Array(SPECTRUM) };
            }) };
            this.taps.set(name, tap);
        }
        for (const { analyser, spectrum, samples } of tap.sides) { analyser.getFloatFrequencyData(spectrum); analyser.getFloatTimeDomainData(samples); }
        return momentOf(tap.sides, node.context.sampleRate, gain);
    }
}

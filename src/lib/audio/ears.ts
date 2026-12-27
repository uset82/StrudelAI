import type { InstrumentType } from '@/types/sonic';
import type {
    BeforeAfterCueDelta,
    FohBandsV3,
    FohTapPoint,
    HearingMetadataV3,
    HearingV3Summary,
    SpeakerHealthReport,
} from '@/lib/dj/dj4Contracts';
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
/** CH3.01/CH3.06: a labeled reading with measurement point, window, age, coverage and the 4-band split. */
export type LabeledHearing = Hearing & { bands: FohBandsV3; meta: HearingMetadataV3 };

/**
 * What one source did in a tenth of a second: its highest sample, the power of its lows, mids and highs, and of each
 * octave as the ear weighs it. `foh` is the DJ4 FOH split: sub (<60 Hz), lowMid (60-200), mid (200-4000), high (>4000).
 */
export type Moment = { peak: number; areas: number[]; octaves: number[]; subEnvelopes?: number[]; rmsPower?: number; foh?: number[] };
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

/** DJ4 FOH v3 thresholds. */
const DEFAULT_WINDOW_SEC = WINDOW * TICK;
const RECENT_TICKS = 10; // last 1 s of the window
const SUB_COLLAPSE_DB = -30; // <60 Hz band at or below this while the bass plays is a collapse
const SUB_DROP_DB = 20; // sudden <60 Hz drop vs earlier in the window while bass stayed active
const BASS_ACTIVE_DB = -45; // bass stem loudness above this counts as playing
const MIX_PLAYING_DB = -45; // whole mix quieter than this is a breakdown, not a collapse
const SILENT_STEM_DB = -70;

const total = (list: readonly number[]) => list.reduce((sum, value) => sum + value, 0);
const places = new Map<number, { octave: Uint8Array; area: Uint8Array; foh: Uint8Array; ear: Float64Array }>();
/** Where each step of a spectrum belongs. */
function placesOf(rate: number) {
    let found = places.get(rate);
    if (!found) {
        const size = SPECTRUM / 2, hz = (i: number) => i * rate / SPECTRUM;
        found = {
            octave: Uint8Array.from({ length: size }, (_, i) => Math.min(OCTAVES - 1, Math.max(0, Math.round(Math.log2(Math.max(1, hz(i)) / 31.25))))),
            area: Uint8Array.from({ length: size }, (_, i) => hz(i) < 200 ? 0 : hz(i) <= 4000 ? 1 : 2),
            foh: Uint8Array.from({ length: size }, (_, i) => hz(i) < 60 ? 0 : hz(i) < 200 ? 1 : hz(i) <= 4000 ? 2 : 3),
            ear: Float64Array.from({ length: size }, (_, i) => earGain(rate, hz(i))),
        };
        places.set(rate, found);
    }
    return found;
}

/** Reads the spectra (dB, as an AnalyserNode gives them) and the samples of each side of a sound. */
export function momentOf(sides: readonly { spectrum: Float32Array; samples: Float32Array }[], rate: number, gain = 1): Moment {
    const { octave, area, foh, ear } = placesOf(rate), octaves = new Array<number>(OCTAVES).fill(0), areas = [0, 0, 0], fohBands = [0, 0, 0, 0], scale = 2 * gain * gain / BLACKMAN;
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
            fohBands[foh[i]] += power / sides.length;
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
    return { peak, areas, octaves, subEnvelopes, rmsPower, foh: fohBands };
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

const NOTHING: Moment = { peak: 0, areas: [0, 0, 0], octaves: new Array<number>(OCTAVES).fill(0), foh: [0, 0, 0, 0] };

const bandDb = (power: number) => Math.round(Math.max(-70, 10 * Math.log10(power + 1e-12)) * 10) / 10;

/** 4-band FOH power breakdown for a list of moments (sub <60, lowMid 60-200, mid 200-4000, high >4000). */
export function fohBandsOf(list: readonly Moment[]): FohBandsV3 {
    const sums = [0, 0, 0, 0];
    for (const moment of list) {
        const foh = moment.foh ?? [0, moment.areas[0] ?? 0, moment.areas[1] ?? 0, moment.areas[2] ?? 0];
        for (let i = 0; i < 4; i++) sums[i] += foh[i] ?? 0;
    }
    const avg = sums.map((sum) => sum / Math.max(1, list.length));
    return { sub: bandDb(avg[0]), lowMid: bandDb(avg[1]), mid: bandDb(avg[2]), high: bandDb(avg[3]) };
}

/** CH3.10: before/after feedback enriched with the reading's coverage and sample age, without altering the frozen contract. */
export function describeBeforeAfterDelta(summary: HearingV3Summary): (BeforeAfterCueDelta & { coverageRatio: number; sampleAgeMs: number }) | null {
    const delta = summary.beforeAfterDelta;
    if (!delta) return null;
    return { ...delta, coverageRatio: summary.meta.coverageRatio, sampleAgeMs: summary.meta.ageMs };
}

/** What a cue changed: which part, at which bar, and how much the mix moved before vs after. */
export interface CueMarker {
    requestId?: string;
    affectedPart: InstrumentType | 'deck_a' | 'deck_b' | 'master';
    actualBar: number;
    /** Bar length in milliseconds at the cue's tempo; the before/after windows are two bars each. */
    barMs: number;
    staleDuringReconnect?: boolean;
}

export interface EarsV3Options {
    tapPoint?: FohTapPoint;
    windowSec?: number;
    maxMissingSamples?: number;
}

function clockNow(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Listens to the last seconds of a mix, stem by stem. */
export class Ears {
    private moments: { mix: Moment; stems: Stems<Moment> }[] = [];
    private totalTicks = 0;
    private lastAddedAtMs: number | null = null;
    private tapPoint: FohTapPoint;
    private readonly windowSec: number;
    private readonly maxMissingSamples: number;
    private missingSamples: string[] = [];
    private stale = false;
    private speakerHealth: SpeakerHealthReport | null = null;
    private cues: Array<CueMarker & { atTick: number }> = [];

    constructor(options: EarsV3Options = {}) {
        this.tapPoint = options.tapPoint ?? 'pre_limiter';
        this.windowSec = Math.max(TICK, options.windowSec ?? DEFAULT_WINDOW_SEC);
        this.maxMissingSamples = Math.max(1, Math.trunc(options.maxMissingSamples ?? 64));
    }

    /** Call it every tenth of a second. */
    add(mix: Moment, stems: Stems<Moment>) {
        this.moments.push({ mix, stems });
        if (this.moments.length > WINDOW) this.moments.shift();
        this.totalTicks += 1;
        this.lastAddedAtMs = clockNow();
    }
    clear() { this.moments = []; }

    setTapPoint(tapPoint: FohTapPoint) { this.tapPoint = tapPoint; }
    setStaleDuringReconnect(stale: boolean) { this.stale = stale; }
    setSpeakerHealth(report: SpeakerHealthReport | null) { this.speakerHealth = report; }

    /** Sample tokens that failed to download/decode; never conflated with silent channels. */
    setMissingSamples(tokens: readonly string[]) {
        const unique: string[] = [];
        for (const token of tokens) {
            if (typeof token === 'string' && token.length > 0 && !unique.includes(token)) unique.push(token);
        }
        this.missingSamples = unique.slice(0, this.maxMissingSamples);
    }
    noteMissingSample(token: string) { this.setMissingSamples([...this.missingSamples, token]); }

    /** CH3.01: metadata for the current window, available even when too few ticks exist for a reading. */
    metadata(): HearingMetadataV3 {
        const { moments } = this;
        const now = clockNow();
        const names = [...new Set(moments.flatMap(({ stems }) => Object.keys(stems)))] as InstrumentType[];
        const silentStems = names.filter((name) => {
            const own = moments.map(({ stems }) => stems[name] ?? NOTHING);
            return this.reading(own).loudness <= SILENT_STEM_DB;
        });
        return {
            tapPoint: this.tapPoint,
            windowSec: this.windowSec,
            ageMs: Math.max(0, Math.round(now - (this.lastAddedAtMs ?? now))),
            coverageRatio: Math.round(Math.min(1, moments.length / Math.max(1, Math.round(this.windowSec / TICK))) * 1000) / 1000,
            missingSamples: [...this.missingSamples],
            silentStems,
            ...(this.stale ? { staleDuringReconnect: true } : {}),
        };
    }

    /** Mark a cue that just landed so the next `readV3()` reports its 2-bar before/after delta. */
    markCue(marker: CueMarker) {
        this.cues.push({ ...marker, atTick: this.totalTicks });
        if (this.cues.length > 8) this.cues.shift();
    }
    clearCues() { this.cues = []; }

    private reading(list: Moment[]): SoundReading {
        return toReading(
            gatedLoudness(list.map(({ octaves }) => total(octaves))), Math.max(0, ...list.map(({ peak }) => peak)),
            [0, 1, 2].map(i => total(list.map(({ areas }) => areas[i])) / Math.max(1, list.length)),
        );
    }

    read(): Hearing | null {
        const { moments } = this;
        if (moments.length < FEWEST) return null;
        const reading = (list: Moment[]) => this.reading(list);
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

    /** CH3.01/CH3.06: v1 reading plus labeled metadata and the 4-band split (v1 shape stays untouched). */
    readLabeled(): LabeledHearing | null {
        const hearing = this.read();
        return hearing ? {
            ...hearing,
            bands: fohBandsOf(this.moments.map(({ mix }) => mix)),
            meta: this.metadata(),
        } : null;
    }

    /**
     * DJ4.13–15: the v3 FOH reading. `Hearing` / `SoundReading` above stay untouched for v1.3 wire
     * compatibility; this parallel summary adds the 4-band split, metadata, 2-bar before/after
     * delta and the sub-bass collapse warning.
     */
    readV3(): HearingV3Summary | null {
        const { moments } = this;
        if (moments.length < FEWEST) return null;
        const mixMoments = moments.map(({ mix }) => mix);
        const mixReading = this.reading(mixMoments);
        const mixCrest = computeCrestFactorDb(mixMoments, Math.max(0, ...mixMoments.map((m) => m.peak)));
        const meta = this.metadata();
        const beforeAfterDelta = this.computeBeforeAfterDelta();
        const subBassCollapseWarning = detectSubBassCollapse(moments, (list) => this.reading(list));
        return {
            mix: {
                ...mixReading,
                ...(mixCrest !== undefined ? { crestFactorDb: mixCrest } : {}),
                bands: fohBandsOf(mixMoments),
            },
            meta,
            ...(this.speakerHealth ? { speakerHealth: this.speakerHealth } : {}),
            ...(beforeAfterDelta ? { beforeAfterDelta } : {}),
            subBassCollapseWarning,
        };
    }

    /** Describe a reading with the v3 4-band metadata. Without an argument it equals `readV3()`. */
    describeReading(reading?: SoundReading | null): HearingV3Summary | null {
        const summary = this.readV3();
        if (!summary) return null;
        if (!reading) return summary;
        return {
            ...summary,
            mix: {
                ...summary.mix,
                loudness: reading.loudness,
                peak: reading.peak,
                low: reading.low,
                mid: reading.mid,
                high: reading.high,
            },
        };
    }

    private computeBeforeAfterDelta(): BeforeAfterCueDelta | undefined {
        const marker = this.cues[this.cues.length - 1];
        if (!marker) return undefined;
        const { moments } = this;
        const baseTick = this.totalTicks - moments.length;
        const barTicks = Math.max(1, Math.round(marker.barMs / (TICK * 1000)));
        const span = 2 * barTicks;
        const cueIdx = marker.atTick - baseTick;
        const beforeStart = Math.max(0, cueIdx - span);
        const beforeEnd = Math.min(moments.length, Math.max(0, cueIdx));
        const afterStart = Math.max(0, cueIdx);
        const afterEnd = Math.min(moments.length, cueIdx + span);
        const before = moments.slice(beforeStart, beforeEnd);
        const after = moments.slice(afterStart, afterEnd);
        if (before.length < 4 || after.length < 4) return undefined;
        const part = marker.affectedPart;
        const isMixPart = part === 'master' || part === 'deck_a' || part === 'deck_b';
        const pick = (list: { mix: Moment; stems: Stems<Moment> }[]): Moment[] =>
            isMixPart ? list.map((m) => m.mix) : list.map((m) => m.stems[part] ?? NOTHING);
        const beforeLufs = this.reading(pick(before)).loudness;
        const afterLufs = this.reading(pick(after)).loudness;
        const beforeSub = fohBandsOf(pick(before)).sub;
        const afterSub = fohBandsOf(pick(after)).sub;
        const full = before.length >= span && after.length >= span;
        const half = before.length >= barTicks && after.length >= barTicks;
        const uncertainty: BeforeAfterCueDelta['uncertainty'] = isMixPart && part !== 'master'
            ? 'high' // deck audio cannot be isolated from the Ears mix tap
            : full ? 'low' : half ? 'medium' : 'high';
        return {
            ...(marker.requestId !== undefined ? { requestId: marker.requestId } : {}),
            affectedPart: part,
            actualBar: marker.actualBar,
            deltaLufs: Math.round((afterLufs - beforeLufs) * 10) / 10,
            deltaSubDb: Math.round((afterSub - beforeSub) * 10) / 10,
            uncertainty,
            ...((marker.staleDuringReconnect ?? this.stale) ? { staleDuringReconnect: true } : {}),
        };
    }
}

/**
 * DJ4.15: a sub-bass collapse is a <60 Hz mix band that fell away while the bass stem is still
 * playing (e.g. Midnight drop at -39.1 dB vs -5.9 dB). A breakdown — where the bass rests or the
 * whole mix is quiet — is not a collapse and never raises the warning.
 */
function detectSubBassCollapse(
    moments: readonly { mix: Moment; stems: Stems<Moment> }[],
    reading: (list: Moment[]) => SoundReading,
): boolean {
    if (moments.length < FEWEST) return false;
    const recent = moments.slice(-RECENT_TICKS);
    const bassMoments = recent.map((m) => m.stems.bass);
    if (!bassMoments.some(Boolean)) return false;
    const bassActiveTicks = bassMoments.filter((m) => m !== undefined && total(m.octaves) > 1e-6).length;
    if (bassActiveTicks / recent.length < 0.5) return false;
    const bassLoudness = reading(bassMoments.map((m) => m ?? NOTHING)).loudness;
    if (!(bassLoudness > BASS_ACTIVE_DB)) return false;
    const mixRecent = recent.map((m) => m.mix);
    const mixLoudness = reading(mixRecent).loudness;
    if (!(mixLoudness > MIX_PLAYING_DB)) return false; // breakdown: the whole mix is quiet
    const recentSub = fohBandsOf(mixRecent).sub;
    if (recentSub <= SUB_COLLAPSE_DB) return true;
    const earlier = moments.slice(0, Math.max(0, moments.length - RECENT_TICKS));
    if (earlier.length >= FEWEST) {
        const earlierSub = fohBandsOf(earlier.map((m) => m.mix)).sub;
        if (earlierSub - recentSub >= SUB_DROP_DB && earlierSub > SUB_COLLAPSE_DB) return true;
    }
    return false;
}

type Tap = { node: AudioNode; input: GainNode; sides: { analyser: AnalyserNode; spectrum: Float32Array<ArrayBuffer>; samples: Float32Array<ArrayBuffer> }[] };
/** Where to listen. The mix is taken before the limiter, and `master` is the master fader, which the stems haven't passed yet. */
export type EarSources = { mix: AudioNode | null; stems: Stems<AudioNode | null>; master: number; postLimiter?: AudioNode | null };

/** Listens to the studio for as long as somebody asks what it hears. It never opens an audio context. */
export class StudioEars {
    private readonly ears = new Ears();
    private readonly postLimiterEars = new Ears({ tapPoint: 'post_limiter_master' });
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

    /** CH3.01/CH3.06: labeled v1 reading with the 4-band split. */
    readLabeled(): LabeledHearing | null {
        this.asked = performance.now();
        this.timer ??= setInterval(() => this.listen(), TICK * 1000);
        return this.ears.readLabeled();
    }

    /** DJ4.13–15: the v3 FOH reading (4 bands, metadata, before/after delta, sub-collapse warning). */
    readV3(): HearingV3Summary | null {
        this.asked = performance.now();
        this.timer ??= setInterval(() => this.listen(), TICK * 1000);
        const base = this.ears.readV3();
        if (!base) return null;
        const post = this.postLimiterEars.readV3();
        return post ? { ...base, postLimiter: post.mix } : base;
    }

    /** Describe a reading with the v3 4-band metadata. Without an argument it equals `readV3()`. */
    describeReading(reading?: SoundReading | null): HearingV3Summary | null {
        this.asked = performance.now();
        this.timer ??= setInterval(() => this.listen(), TICK * 1000);
        const base = this.ears.describeReading(reading);
        if (!base) return null;
        const post = this.postLimiterEars.readV3();
        return post ? { ...base, postLimiter: post.mix } : base;
    }

    setTapPoint(tapPoint: FohTapPoint) { this.ears.setTapPoint(tapPoint); }
    setStaleDuringReconnect(stale: boolean) { this.ears.setStaleDuringReconnect(stale); }
    setSpeakerHealth(report: SpeakerHealthReport | null) { this.ears.setSpeakerHealth(report); }
    setMissingSamples(tokens: readonly string[]) { this.ears.setMissingSamples(tokens); }
    noteMissingSample(token: string) { this.ears.noteMissingSample(token); }
    markCue(marker: CueMarker) { this.ears.markCue(marker); }
    clearCues() { this.ears.clearCues(); }

    stop() {
        clearInterval(this.timer);
        this.timer = undefined;
        for (const tap of this.taps.values()) this.release(tap);
        this.taps.clear();
        this.ears.clear();
        this.postLimiterEars.clear();
    }
    private release({ node, input }: Tap) {
        try { node.disconnect(input); } catch { /* The node is gone already. */ }
        input.disconnect();
    }
    private listen() {
        if (performance.now() - this.asked > 15_000) return this.stop();
        const { mix, stems, master, postLimiter } = this.sources();
        if (!mix || mix.context.state !== 'running') {
            this.ears.clear();
            this.postLimiterEars.clear();
            return;
        }
        const heard: Stems<Moment> = {};
        for (const [name, node] of Object.entries(stems) as [InstrumentType, AudioNode | null][]) if (node) heard[name] = this.moment(name, node, master);
        const whole = this.moment('mix', mix, 1);
        // Silence between two pieces says nothing about either of them.
        if (whole.peak > 1e-4) {
            this.ears.add(whole, heard);
            if (postLimiter) {
                const after = this.moment('postLimiter', postLimiter, 1);
                if (after.peak > 1e-4) this.postLimiterEars.add(after, {});
                else this.postLimiterEars.clear();
            }
        } else {
            this.ears.clear();
            this.postLimiterEars.clear();
        }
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

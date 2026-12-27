import type { InstrumentType } from '@/types/sonic';
import { readSound, type SoundReading } from '../audio/loudness';
import type { MissingSounds } from '../audio/studioSampleLoader';
import type { RenderedScore } from '../strudel/rehearsal';
import { CODE_STEMS } from './codeMixerRouting';
import { SONG_KEYS, SongKeyListener } from './songKey';
import { noSoundCalled } from './soundNames';

/** How loud each stem plays through the mixer: 0 is silent or muted, 1 is the full fader. */
export type StemGains = Record<InstrumentType, number>;
export type Levels = { stems: Partial<Record<InstrumentType, SoundReading>>; mix: SoundReading };
export type RehearsalProblem = { kind: 'error' | 'sound' | 'level'; text: string; trackId?: InstrumentType };
export type Rehearsal = Levels & {
    bars: number;
    /** The key of these bars, or null when they have too few notes to tell. */
    key: string | null;
    /** What the crowd should not hear. A score with a problem is held back. */
    problems: RehearsalProblem[];
    /** Worth knowing, but no reason to hold a score back. */
    notes: string[];
};

/** This many dB more than anything played so far is a jump. */
const JUMP = 6;
/** The limiter starts at -1 dBFS. Up to here it only rounds off the hits. */
const LIMITER_PEAK = 5;
/** Below this, a stem isn't heard at all. */
const INAUDIBLE = -55;
/** A stem this far below the mix was hardly heard, so making it audible is no jump. */
const BURIED = 20;
export const REHEARSED_BARS = 4;

const amount = (value: number) => String(Math.round(Math.abs(value) * 10) / 10);
const names = (list: readonly string[]) => list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '';

type Strip = { volume: number; muted: boolean; solo: boolean };
/** What the faders, mutes and solos leave of each stem. */
export function stemGains(mix: Record<InstrumentType | 'master', Strip>): StemGains {
    const solo = CODE_STEMS.some(stem => mix[stem].solo);
    return Object.fromEntries(CODE_STEMS.map(stem => {
        const { muted, solo: alone, volume } = mix[stem];
        return [stem, muted || mix.master.muted || (solo && !alone) ? 0 : volume * mix.master.volume];
    })) as StemGains;
}

/** The readings of rendered bars, as they will leave the mixer. */
export async function readRehearsal(rendered: RenderedScore, gains: StemGains, pause?: () => Promise<void>): Promise<Levels & { key: string | null }> {
    const parts = (Object.entries(rendered.stems) as [InstrumentType, [Float32Array, Float32Array]][])
        .map(([stem, channels]) => ({ stem, channels, gain: gains[stem] }));
    const stems: Levels['stems'] = {};
    for (const { stem, ...part } of parts) stems[stem] = await readSound([part], rendered.rate, pause);
    const listener = new SongKeyListener();
    for (const { event, bar } of rendered.notes) listener.add(event, bar);
    listener.read();
    return { stems, mix: await readSound(parts, rendered.rate, pause), key: listener.read() };
}

/** The loudest reading of each stem and of the mix, over two scores. */
export function loudestOf(a: Levels, b: Levels | null): Levels {
    if (!b) return { stems: a.stems, mix: a.mix };
    const louder = (x: SoundReading, y?: SoundReading) => y && y.loudness > x.loudness ? y : x;
    const stems = { ...b.stems };
    for (const [stem, reading] of Object.entries(a.stems) as [InstrumentType, SoundReading][]) stems[stem] = louder(reading, b.stems[stem]);
    return { stems, mix: louder(a.mix, b.mix) };
}

/** Steps between two keys on the circle of fifths, 0 to 6. A minor key counts as its relative major. */
function keyDistance(a: string, b: string) {
    const place = (key: string) => { const i = SONG_KEYS.indexOf(key), root = (i >> 1) + (i % 2 ? 3 : 0); return root * 7 % 12; };
    const steps = Math.abs(place(a) - place(b));
    return Math.min(steps, 12 - steps);
}

/** Says what is wrong with a score before anyone hears it. `heard` is the loudest that has played so far. */
export function judgeRehearsal(
    next: Levels & { key: string | null }, heard: (Levels & { key?: string | null }) | null,
    { errors = [], missing = { silent: [], standIn: [] }, known = () => false }: { errors?: readonly string[]; missing?: MissingSounds; known?: (name: string) => boolean } = {},
): Pick<Rehearsal, 'problems' | 'notes'> {
    const problems: RehearsalProblem[] = [], notes: string[] = [];
    for (const name of missing.silent) problems.push({ kind: 'sound', text: known(name) ? `The recording of ${name} could not be loaded.` : noSoundCalled(name) });
    // superdough reports a missing sound once more in its own words.
    for (const text of errors) if (!missing.silent.some(name => text.startsWith(`sound ${name} not found`))) problems.push({ kind: 'error', text });
    if (missing.standIn.length) notes.push(`A synth plays ${names(missing.standIn)}: the recording could not be loaded.`);
    const readings = Object.entries(next.stems) as [InstrumentType, SoundReading][];
    if (heard && heard.mix.loudness > INAUDIBLE) {
        const change = next.mix.loudness - heard.mix.loudness;
        const jumps = readings.filter(([stem, now]) => {
            const before = heard.stems[stem]?.loudness ?? -Infinity;
            return now.loudness > next.mix.loudness - 12 && before > heard.mix.loudness - BURIED && now.loudness - before >= JUMP;
        });
        const loudest = jumps.map(([stem, now]) => `${stem} ${amount(now.loudness - heard.stems[stem]!.loudness)} dB`);
        if (change >= JUMP) problems.push({ kind: 'level', text: `${amount(change)} dB louder than anything so far (${next.mix.loudness} LUFS)${loudest.length ? `: ${names(loudest)}` : ''}.` });
        else if (jumps.length) problems.push({ kind: 'level', trackId: jumps[0][0], text: `Louder than anything so far: ${names(loudest)}.` });
        else if (change <= -9) notes.push(`${amount(change)} dB quieter than the loudest part so far.`);
        else notes.push(Math.abs(change) < 1 ? 'As loud as the loudest part so far.' : `${amount(change)} dB ${change > 0 ? 'louder' : 'quieter'} than the loudest part so far.`);
    }
    if (next.mix.peak >= LIMITER_PEAK) problems.push({ kind: 'level', text: `Peaks ${amount(next.mix.peak + 1)} dB above the limiter, which will squash the hits. Lower the gains.` });
    const silent = readings.filter(([, { loudness }]) => loudness <= INAUDIBLE).map(([stem]) => stem);
    if (silent.length) notes.push(`${names(silent)} can't be heard in these bars.`);
    if (next.key && heard?.key && keyDistance(next.key, heard.key) > 2) notes.push(`The key moves from ${heard.key} to ${next.key}, which share few notes.`);
    return { problems, notes };
}

/** One line for the panel and for the log. */
export function rehearsalSummary({ stems, mix, key, problems, notes }: Rehearsal) {
    if (problems.length) return problems.map(({ text }) => text).join(' ');
    const levels = (Object.entries(stems) as [InstrumentType, SoundReading][]).map(([stem, { loudness }]) => `${stem} ${Math.round(loudness)}`);
    return [`No problems. ${Math.round(mix.loudness)} LUFS (${levels.join(', ')})${key ? `, ${key}` : ''}.`, ...notes].join(' ');
}

export type SetRehearsalSection = {
    bar: number;
    label: string;
    loudness: number;
    peak: number;
    deltaLufs: number | null;
    key: string | null;
    stemLufs: Partial<Record<InstrumentType, number>>;
    problems: string[];
    notes: string[];
};

export function buildSetRehearsalSection(
    bar: number,
    label: string,
    report: Rehearsal,
    previousLoudness: number | null,
): SetRehearsalSection {
    const loudness = Math.round(report.mix.loudness * 10) / 10;
    const peak = Math.round(report.mix.peak * 10) / 10;
    const deltaLufs = previousLoudness === null || !Number.isFinite(previousLoudness) || !Number.isFinite(loudness)
        ? null
        : Math.round((loudness - previousLoudness) * 10) / 10;
    const stemLufs: Partial<Record<InstrumentType, number>> = {};
    for (const [stem, reading] of Object.entries(report.stems) as [InstrumentType, SoundReading][]) {
        if (reading && Number.isFinite(reading.loudness) && reading.loudness > INAUDIBLE) {
            stemLufs[stem] = Math.round(reading.loudness * 10) / 10;
        }
    }
    return {
        bar,
        label,
        loudness,
        peak,
        deltaLufs,
        key: report.key,
        stemLufs,
        problems: report.problems.map((p) => p.text),
        notes: [...report.notes],
    };
}

export type RenderedCheck = RenderedScore & { missing: MissingSounds };
type Place = { code: string; from: number; secondsPerBar: number };
type Options = {
    render: (place: Place & { bars: number }) => Promise<RenderedCheck>;
    gains: () => StemGains;
    known?: (name: string) => boolean;
    pause?: () => Promise<void>;
};

/** Rehearses scores one after the other and remembers how loud the music has been. */
export class Rehearsals {
    private heard: (Levels & { key: string | null }) | null = null;
    private readonly read = new Map<string, Levels & { key: string | null }>();
    private queue: Promise<unknown> = Promise.resolve();
    constructor(private readonly options: Options) {}

    /** A new take, or a stop: what comes next is compared with nothing. */
    reset() { this.heard = null; this.read.clear(); }
    /** The crowd hears this score now, so the next one is compared with it. */
    played(code: string) {
        const levels = this.read.get(code);
        if (levels) this.heard = { ...loudestOf(levels, this.heard), key: levels.key };
    }
    /** Render the first bars of a score from `from`, and compare them with what has played. `playing` is the score that sounds now. */
    check(next: Place, playing?: Place | null): Promise<Rehearsal> {
        const run = this.queue.then(async () => {
            if (playing && playing.code !== next.code && !this.read.has(playing.code)) {
                try { await this.measure(playing); this.played(playing.code); } catch { /* The next score is then judged alone. */ }
            }
            const { rendered, levels } = await this.measure(next);
            const same = playing?.code === next.code;
            return {
                ...levels, bars: REHEARSED_BARS,
                ...judgeRehearsal(levels, same ? null : this.heard, { errors: rendered.errors, missing: rendered.missing, known: this.options.known }),
            };
        });
        this.queue = run.catch(() => {});
        return run;
    }
    private async measure(place: Place) {
        const rendered = await this.options.render({ ...place, bars: REHEARSED_BARS });
        const levels = await readRehearsal(rendered, this.options.gains(), this.options.pause);
        this.read.set(place.code, levels);
        if (this.read.size > 40) this.read.delete(this.read.keys().next().value!);
        return { rendered, levels };
    }
}

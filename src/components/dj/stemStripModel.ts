/**
 * Deck strip model (DJ4.33–DJ4.35).
 *
 * The decisions behind the stem strips, the key-lock badge and the hybrid master bar, kept pure
 * so they can be tested without an engine. Everything here reads the frozen deck snapshots of
 * `dj4Contracts.ts`. A stem's `gain` is linear: 1 is unity.
 */

import { DJ_STEM_IDS } from '@/lib/dj/dj4Contracts';
import type { DeckPlaybackMode, DeckStemControlState, DjStemId, HybridDeckSnapshot, HybridMasterSnapshot } from '@/lib/dj/dj4Contracts';

export const STEM_LABELS: Record<DjStemId, string> = { drums: 'DRUMS', bass: 'BASS', vocals: 'VOCALS', other: 'OTHER' };
export const STEM_ORDER: readonly DjStemId[] = DJ_STEM_IDS;

export const DEFAULT_STEM_STATE: Readonly<DeckStemControlState> = Object.freeze({ muted: false, solo: false, gain: 1 });

/** Gain trim range, in dB. */
export const STEM_TRIM_MIN_DB = -24;
export const STEM_TRIM_MAX_DB = 12;
export const STEM_TRIM_STEP_DB = 0.5;

/** The master limiter's ceiling. Every source is summed once before it. */
export const MASTER_CEILING_DBFS = -1;

const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/** Linear gain to dB. Silence is null, which the strip shows as -inf rather than as a made-up number. */
export function gainToDb(gain: number | null | undefined): number | null {
    if (!finite(gain) || gain <= 0) return null;
    return 20 * Math.log10(gain);
}

export function dbToGain(db: number): number {
    return Math.pow(10, db / 20);
}

export function formatGainDb(gain: number | null | undefined): string {
    const db = gainToDb(gain);
    return db === null ? '-inf dB' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/**
 * Where the trim slider sits for a gain: the nearest step of its range, so the cap is never shown
 * between two steps. Silence sits at the bottom.
 */
export function gainToTrimDb(gain: number | null | undefined): number {
    const db = gainToDb(gain) ?? STEM_TRIM_MIN_DB;
    const stepped = Math.round(db / STEM_TRIM_STEP_DB) * STEM_TRIM_STEP_DB;
    return Math.min(STEM_TRIM_MAX_DB, Math.max(STEM_TRIM_MIN_DB, stepped));
}

/** A stem that is on, on its own, off, or on but held back by another stem's solo. */
export type StemAudibility = 'solo' | 'audible' | 'muted' | 'held';

export function stemAudibility(stems: Record<DjStemId, DeckStemControlState>, stem: DjStemId): StemAudibility {
    const own = stems[stem];
    if (!own) return 'muted';
    if (own.muted) return 'muted';
    if (own.solo) return 'solo';
    return STEM_ORDER.some((other) => other !== stem && stems[other]?.solo) ? 'held' : 'audible';
}

/** True while this stem can be heard: on, and no other stem is soloed. */
export function stemIsAudible(stems: Record<DjStemId, DeckStemControlState>, stem: DjStemId): boolean {
    const state = stemAudibility(stems, stem);
    return state === 'solo' || state === 'audible';
}

export function isDefaultStemState(state: DeckStemControlState | undefined): boolean {
    return state !== undefined && !state.muted && !state.solo && state.gain === 1;
}

/** Restore all has nothing to do while every stem is back at unity. */
export function allStemsDefault(stems: Record<DjStemId, DeckStemControlState> | undefined): boolean {
    return stems !== undefined && STEM_ORDER.every((stem) => isDefaultStemState(stems[stem]));
}

export interface DeckControlLock {
    locked: boolean;
    reason?: string;
}

/**
 * A deck that is on air cannot change its audio source while a recording runs: a swap from stereo
 * to stems (or back) mid-take would double-layer or drop audio in the recording. Mixing the
 * stems that are already playing stays allowed.
 */
export function deckSourceLock(deck: Pick<HybridDeckSnapshot, 'onAir'> | null, recordingActive: boolean, label: string): DeckControlLock {
    if (!deck) return { locked: true, reason: `Load a track on Deck ${label} first` };
    if (recordingActive && deck.onAir) return { locked: true, reason: `Deck ${label} is live on air while recording. Stop the deck to change its source.` };
    return { locked: false };
}

export const MODE_LABELS: Record<DeckPlaybackMode, string> = { stereo: 'STEREO', stems: '4-STEM' };

/** Pitch in cents between a track's own tempo and the tempo it plays at. Key lock holds it at zero. */
export function keyLockPitchCents(bpm: number | null, effectiveBpm: number | null, keyLock: boolean): number | null {
    if (keyLock) return 0;
    if (!finite(bpm) || !finite(effectiveBpm) || bpm <= 0 || effectiveBpm <= 0) return null;
    return Math.round(1200 * Math.log2(effectiveBpm / bpm));
}

export function formatCents(cents: number | null): string {
    if (cents === null) return 'pitch unknown';
    if (cents === 0) return '0 cents';
    return `${cents > 0 ? '+' : ''}${cents} cents`;
}

function deckPlays(deck: HybridDeckSnapshot | null | undefined): boolean {
    return Boolean(deck && deck.trackId !== null && deck.playing);
}

/** Which sources reach the master, as one line. A deck that is only loaded or cued is not in it. */
export function masterSources(master: Pick<HybridMasterSnapshot, 'deckA' | 'deckB' | 'codeStemsActive'>): string[] {
    const sources: string[] = [];
    if (deckPlays(master.deckA)) sources.push('Deck A');
    if (deckPlays(master.deckB)) sources.push('Deck B');
    const stems = master.codeStemsActive.length;
    if (stems > 0) sources.push(`${stems} Code Stem${stems === 1 ? '' : 's'}`);
    return sources;
}

export function masterSummary(master: Pick<HybridMasterSnapshot, 'deckA' | 'deckB' | 'codeStemsActive'>): string {
    const sources = masterSources(master);
    const ceiling = `${MASTER_CEILING_DBFS.toFixed(1)} dBFS`;
    return sources.length ? `${sources.join(' + ')} → ${ceiling} Master` : `Nothing playing · ${ceiling} ceiling`;
}

export interface CueIsolation {
    label: string;
    tone: 'ok' | 'warn' | 'none';
}

/**
 * Whether the headphone cue stays out of the audience mix. Only the engine's `cueIsolated`
 * says it does. Without it, a deck that has a cue set could send cue audio to the room, which
 * is a warning; with no cue set anywhere there is nothing to isolate.
 */
export function cueIsolation(master: Pick<HybridMasterSnapshot, 'deckA' | 'deckB' | 'cueIsolated'>): CueIsolation {
    if (master.cueIsolated) return { label: 'Cue isolated · headphones only', tone: 'ok' };
    const cued = [master.deckA, master.deckB].some((deck) => deck && deck.cueSec !== null);
    return cued ? { label: 'Cue not isolated', tone: 'warn' } : { label: 'No private cue set', tone: 'none' };
}

/** How long a transition has been running, as m:ss. */
export function formatClock(seconds: number | null | undefined): string {
    if (!finite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Crate browser model (DJ4.34).
 *
 * How a crate track is matched to the deck that is playing, and which deck may take it. Pure
 * functions over the frozen `CrateTrackEntry` and `HybridDeckSnapshot`. Crate text is untrusted:
 * it is displayed and never interpreted.
 */

import type { CrateTrackEntry, DjDeckId, HybridDeckSnapshot } from '@/lib/dj/dj4Contracts';

/** Past this tempo shift a track leaves the pitch-lock range, so the row says how far off it is. */
export const PITCH_LOCK_MAX_SHIFT_PERCENT = 6;

export interface CamelotKey {
    number: number;
    letter: 'A' | 'B';
}

/** "8B" and "11a" read; anything else is no key. */
export function parseCamelot(key: string | null | undefined): CamelotKey | null {
    if (typeof key !== 'string') return null;
    const match = /^(\d{1,2})\s*([AB])$/i.exec(key.trim());
    if (!match) return null;
    const number = Number(match[1]);
    return number >= 1 && number <= 12 ? { number, letter: match[2].toUpperCase() as 'A' | 'B' } : null;
}

export type KeyMatch = 'same' | 'compatible' | 'none';

/** The Camelot wheel: the same number in either letter, or one step either way in the same letter. */
export function camelotMatch(a: string | null | undefined, b: string | null | undefined): KeyMatch {
    const left = parseCamelot(a);
    const right = parseCamelot(b);
    if (!left || !right) return 'none';
    if (left.number === right.number) return left.letter === right.letter ? 'same' : 'compatible';
    const step = Math.abs(left.number - right.number);
    return left.letter === right.letter && (step === 1 || step === 11) ? 'compatible' : 'none';
}

/** How far a track has to move, in percent, to sit on the deck that is playing. */
export function bpmShiftPercent(trackBpm: number | null, targetBpm: number | null): number | null {
    if (typeof trackBpm !== 'number' || typeof targetBpm !== 'number' || !Number.isFinite(trackBpm) || !Number.isFinite(targetBpm) || trackBpm <= 0 || targetBpm <= 0) return null;
    return Math.round(((targetBpm - trackBpm) / trackBpm) * 1000) / 10;
}

export function shiftLabel(shift: number | null): string {
    if (shift === null) return '';
    if (shift === 0) return 'in time';
    const magnitude = Math.abs(shift);
    return `${shift > 0 ? '+' : ''}${shift.toFixed(1)}%${magnitude > PITCH_LOCK_MAX_SHIFT_PERCENT ? ', outside key lock' : ''}`;
}

/** A downbeat counts as verified once the crate has checked the tempo and placed the downbeat inside the file. */
export function downbeatVerified(track: Pick<CrateTrackEntry, 'downbeatSec' | 'durationSec' | 'bpmVerified'>): boolean {
    return track.bpmVerified && Number.isFinite(track.downbeatSec) && track.downbeatSec >= 0 && Number.isFinite(track.durationSec) && track.downbeatSec < track.durationSec;
}

export function hasStemSet(track: Pick<CrateTrackEntry, 'stems'>): boolean {
    return Boolean(track.stems && Object.values(track.stems).some(Boolean));
}

/** The deck a new track would be mixed into: the one that is playing. */
export function referenceDeck(decks: Record<DjDeckId, HybridDeckSnapshot | null>): { deck: DjDeckId; snapshot: HybridDeckSnapshot } | null {
    for (const id of ['A', 'B'] as const) {
        const snapshot = decks[id];
        if (snapshot?.playing && snapshot.trackId !== null) return { deck: id, snapshot };
    }
    return null;
}

export interface LoadTarget {
    deck: DjDeckId | null;
    reason: string;
}

/**
 * The one deck a track may be loaded on. A deck that is playing is busy, a deck that already
 * holds the track would only reload it, and a deck that is live on air is locked while a
 * recording runs: swapping its source mid-take would change the recording.
 */
export function pickLoadDeck(
    track: Pick<CrateTrackEntry, 'trackId'>,
    decks: Record<DjDeckId, HybridDeckSnapshot | null>,
    recordingActive: boolean,
): LoadTarget {
    const busy: string[] = [];
    const live: string[] = [];
    const holds: string[] = [];
    let chosen: DjDeckId | null = null;
    for (const id of ['A', 'B'] as const) {
        const deck = decks[id];
        if (deck && deck.trackId !== null && deck.trackId === track.trackId) { holds.push(id); continue; }
        if (deck?.playing) { busy.push(id); continue; }
        if (recordingActive && deck?.onAir) { live.push(id); continue; }
        chosen ??= id;
    }
    if (chosen) return { deck: chosen, reason: `Load on Deck ${chosen}` };
    if (busy.length === 2) return { deck: null, reason: 'No idle deck: both decks are playing' };
    const blocked = [
        ...busy.map((id) => `Deck ${id} is playing`),
        ...live.map((id) => `Deck ${id} is live on air while recording`),
        ...holds.map((id) => `the track is already on Deck ${id}`),
    ];
    return { deck: null, reason: blocked.length ? `No idle deck: ${blocked.join(', ')}` : 'No idle deck' };
}

/** Crate text is cut before it is shown, so a hostile manifest cannot flood the list. */
export function clip(text: string | null | undefined, max = 120): string {
    return typeof text === 'string' ? text.trim().slice(0, max) : '';
}

/** A licence link is followed only over http(s). Anything else (`javascript:` and the like) is shown as plain text. */
export function safeLicenseUrl(url: string | null | undefined): string | null {
    if (typeof url !== 'string') return null;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
    } catch {
        return null;
    }
}

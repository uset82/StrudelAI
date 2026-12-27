/**
 * FOH ears HUD model (DJ4.32).
 *
 * What the front-of-house bar shows for a `HearingV3Summary`: how much of each meter lights, what
 * the tap and speaker badges say, and when a reading is too old to trust. Pure functions, so the
 * bar can be tested without audio or a browser.
 */

import type { BeforeAfterCueDelta, FohTapPoint, HearingMetadataV3, HearingV3Summary, SpeakerHealthReport } from '@/lib/dj/dj4Contracts';

/** The master limiter's ceiling. The post-limiter tap is read against it. */
export const MASTER_CEILING_DBFS = -1;
/** A reading is allowed this much over the ceiling before it is called out (the limiter rounds to 0.1 dB). */
const CEILING_TOLERANCE_DB = 0.1;

/** Meter floor: this level reads empty, 0 dBFS reads full. */
export const FOH_METER_FLOOR_DB = -60;
/** Where the scale turns amber: the last sixth, from -10 dBFS up. */
const AMBER_FROM = 5 / 6;
/** Older than this, a reading is shown dimmed and called stale. */
export const FOH_STALE_AFTER_MS = 1500;

export type FohHudState = 'live' | 'stale' | 'waiting' | 'unwired';

const finite = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

export function clamp01(value: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Fraction of the meter a level lights. Silence and unknown levels read empty. */
export function dbToScale(db: number | undefined, floor = FOH_METER_FLOOR_DB): number {
    return finite(db) ? clamp01((db - floor) / -floor) : 0;
}

/** How far the level reaches into the amber end of the meter. Zero until it gets there. */
export function amberScale(scale: number): number {
    return clamp01((scale - AMBER_FROM) / (1 - AMBER_FROM));
}

/** "-18.4 dB" with one decimal. No reading is two dashes, never a made-up zero. */
export function formatDb(db: number | undefined, unit = 'dB'): string {
    return finite(db) ? `${db > 0 ? '+' : ''}${db.toFixed(1)} ${unit}` : `-- ${unit}`;
}

export function fohHudState(summary: HearingV3Summary | null, wired = true): FohHudState {
    if (!wired) return 'unwired';
    if (!summary) return 'waiting';
    return summary.meta.staleDuringReconnect || summary.meta.ageMs > FOH_STALE_AFTER_MS ? 'stale' : 'live';
}

/** Why the meters are empty or dim, for the line under the badges and for `title`. */
export function fohHudNote(state: FohHudState): string {
    switch (state) {
        case 'live': return '';
        case 'stale': return 'Stale reading, shown dimmed';
        case 'waiting': return 'No reading yet. The ears need about a second of sound';
        default: return 'FOH ears are not connected in this view';
    }
}

export function tapLabel(tap: FohTapPoint): string {
    switch (tap) {
        case 'pre_limiter': return 'Pre-limiter';
        case 'post_limiter_master': return 'Post-limiter master';
        case 'speaker_clock': return 'Speaker clock';
        default: return 'Decoded capture';
    }
}

/** True when the post-limiter peak is over the ceiling, which would mean the limiter is not in the path. */
export function overCeiling(peak: number | undefined): boolean {
    return finite(peak) && peak > MASTER_CEILING_DBFS + CEILING_TOLERANCE_DB;
}

export function speakerHealthTone(report: SpeakerHealthReport | undefined): 'ok' | 'warn' | 'fault' | 'none' {
    if (!report) return 'none';
    return report.status === 'stalled' ? 'fault' : report.status === 'degraded' ? 'warn' : 'ok';
}

/** Underruns are hardware dropouts. Musical rests are counted apart and never added to them. */
export function speakerHealthLabel(report: SpeakerHealthReport | undefined): string {
    if (!report) return 'Speaker health: not measured';
    const underruns = `${report.underrunCount} underrun${report.underrunCount === 1 ? '' : 's'}`;
    if (report.status === 'stalled') return `${underruns} · stalled`;
    const rests = report.intentionalRestCount > 0 ? ` · ${report.intentionalRestCount} rest${report.intentionalRestCount === 1 ? '' : 's'} not counted` : '';
    return `${underruns} · ${report.status}${rests}`;
}

export function missingSamplesLabel(samples: readonly string[]): string {
    return samples.length === 1 ? '1 sample missing' : `${samples.length} samples missing`;
}

/** The names behind the missing-sample pill, so a musician can name what did not load. */
export function missingSamplesTitle(samples: readonly string[], shown = 8): string {
    return samples.slice(0, shown).join(', ') + (samples.length > shown ? ` +${samples.length - shown} more` : '');
}

export function affectedPartLabel(part: BeforeAfterCueDelta['affectedPart']): string {
    if (part === 'deck_a') return 'Deck A';
    if (part === 'deck_b') return 'Deck B';
    return part;
}

const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}`;

/** The two bars around a cue, in one line. */
export function beforeAfterLabel(delta: BeforeAfterCueDelta): string {
    const certainty = delta.uncertainty === 'low' ? 'certain' : `${delta.uncertainty} certainty`;
    return `2-bar change at bar ${delta.actualBar}, ${affectedPartLabel(delta.affectedPart)}: ${signed(delta.deltaLufs)} LUFS, ${signed(delta.deltaSubDb)} dB sub-bass · ${certainty}`;
}

export function windowLabel(meta: HearingMetadataV3): string {
    const coverage = Math.round(meta.coverageRatio * 100);
    return `${meta.windowSec} s window · ${(meta.ageMs / 1000).toFixed(1)} s old · ${coverage}% coverage`;
}

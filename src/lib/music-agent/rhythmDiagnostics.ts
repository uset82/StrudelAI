import type { InstrumentType } from '@/types/sonic';
import type { GenreKey, TrackMap } from '@/lib/music/genreTemplates';
import type {
    ArrangeLaneFilter, ArrangementAgentPatch, ArrangeClipBeatPatch, ArrangeLaneMixPatch,
    RhythmIssueKind, RhythmReport,
} from '@/lib/studio/arrangeChatPlan';
import { GENRE_STYLE_TRAITS } from './styleTraits';

/**
 * Deterministic rhythm/tempo diagnostics for Arrange and PAT.
 *
 * This module is deliberately model-free: the same tracks, prompt and live
 * context always produce the same report. The wire types come from the shared
 * `src/lib/studio/arrangeChatPlan.ts` contract owned by Antigravity.
 */

export type {
    ArrangeLaneFilter, ArrangementAgentPatch, ArrangeClipBeatPatch, ArrangeLaneMixPatch,
    RhythmIssueKind, RhythmReport,
};

/** Internal normalized context; the wire context is `StudioArrangementContext`. */
export type ArrangementContext = {
    activeView?: 'arrange' | 'song' | 'pat' | 'garden' | 'voice' | 'dj' | 'hub';
    transportMode?: 'PAT' | 'SONG';
    arrangementBpm: number;
    sessionBpm?: number;
    timeSignature?: '4/4' | '3/4';
    totalBars?: number;
    loopStart?: number;
    loopEnd?: number;
    lanes?: Partial<Record<InstrumentType, { volumeDb?: number; filter?: ArrangeLaneFilter }>>;
};

export type ArrangementContextInput = {
    arrangementBpm?: number;
    sessionBpm?: number;
    timeSignature?: string | { beats?: number; noteValue?: number };
    totalBars?: number;
    loopStart?: number;
    loopEnd?: number;
    activeView?: string;
    transportMode?: string;
    lanes?: unknown;
};

export type FrequencySnapshot = {
    rmsDbfs?: number;
    peakDbfs?: number;
    lowEnergy?: number;
    midEnergy?: number;
    highEnergy?: number;
};

export type RhythmAnalysisInput = {
    tracks: TrackMap;
    prompt?: string;
    genre?: GenreKey | null;
    arrangement?: ArrangementContext | null;
    frequency?: FrequencySnapshot | null;
    clipLengthBars?: number;
    explicitTempoChange?: boolean;
};

export type RhythmRepairResult = {
    tracks: TrackMap;
    report: RhythmReport;
};

const TRACK_IDS: InstrumentType[] = ['drums', 'bass', 'melody', 'voice', 'fx'];
// Three and six are triplets.
const GRID_STEPS_4_4 = new Set([1, 2, 3, 4, 6, 8, 12, 16, 24, 32]);
const GRID_STEPS_3_4 = new Set([3, 6, 12, 24]);
const CLEAN_SLOW_FAST = new Set([0.5, 1, 2, 4, 8, 16]);

function clampBpm(value: number) {
    return Math.max(40, Math.min(240, Math.round(value)));
}

function track(tracks: TrackMap, id: InstrumentType) {
    const value = tracks[id];
    return typeof value === 'string' && value.trim() && value !== 'silence' ? value : null;
}

/** Remove quoted mini-notation groups from a pattern so top-level steps can be counted. */
function miniBodies(code: string) {
    const bodies: Array<{ start: number; end: number; body: string }> = [];
    const pattern = /\b(?:s|note|sound|n)\(\s*(['"])(.*?)\1\s*\)/g;
    for (const match of code.matchAll(pattern)) {
        const start = (match.index ?? 0) + match[0].indexOf(match[1]) + 1;
        bodies.push({ start, end: start + match[2].length, body: match[2] });
    }
    return bodies;
}

/** Steps at the top level, as Strudel plays them: a group such as [bd bd] or <~ bd> is one step, x@3 and x!3 are three. */
function countLayerSteps(body: string) {
    const steps = /^\s*\{[^]*\}%(\d+)\s*$/.exec(body);
    if (steps) return Number(steps[1]);
    let depth = 0, token = '', count = 0;
    for (const ch of `${body} `) {
        if ('[<({'.includes(ch)) depth++;
        else if (']>)}'.includes(ch)) depth = Math.max(0, depth - 1);
        if (depth > 0 || !/\s/.test(ch)) { token += ch; continue; }
        if (token) count += Number(/[@!](\d+(?:\.\d+)?)$/.exec(token)?.[1] ?? 1);
        token = '';
    }
    return count;
}

/** "bd ~ sd ~, hh*8" plays two rows at once, each with its own steps. */
function hasRows(body: string) {
    let depth = 0;
    return [...body].some(ch => { if ('[<({'.includes(ch)) depth++; else if (']>)}'.includes(ch)) depth--; return ch === ',' && depth === 0; });
}

function layerForBody(body: string): 'kick' | 'snare' | 'hat' | 'other' {
    if (/(?:^|[^a-z0-9])(?:bd|kick|aether_rock_kick)(?:[^a-z0-9]|$)/i.test(body)) return 'kick';
    if (/(?:^|[^a-z0-9])(?:sd|snare|cp|clap|aether_rock_snare)(?:[^a-z0-9]|$)/i.test(body)) return 'snare';
    if (/(?:^|[^a-z0-9])(?:hh|oh|hat|hi-?hat|aether_rock_hat)(?:[^a-z0-9]|$)/i.test(body)) return 'hat';
    return 'other';
}

function primaryDrumBody(drums: string) {
    const bodies = miniBodies(drums);
    return bodies.find((body) => layerForBody(body.body) === 'kick')?.body ?? '';
}

function noteBody(code: string) {
    const match = code.match(/\bnote\(\s*(?:m\(\s*)?(['"])(.*?)\1/);
    return match ? match[2] : '';
}

function allowedSteps(timeSignature: ArrangementContext['timeSignature']) {
    return timeSignature === '3/4' ? GRID_STEPS_3_4 : GRID_STEPS_4_4;
}

function nearestGrid(count: number, allowed: Set<number>) {
    const sorted = [...allowed].sort((a, b) => a - b);
    return sorted.find((value) => value >= count && value % Math.min(...sorted) === 0) ?? sorted[sorted.length - 1];
}

function padBody(body: string, target: number) {
    const current = countLayerSteps(body);
    if (current >= target) return body;
    return `${body}${' ~'.repeat(target - current)}`.trim();
}

function replaceMiniBodies(code: string, replacer: (body: string, index: number) => string) {
    const bodies = miniBodies(code);
    let next = code;
    for (let i = bodies.length - 1; i >= 0; i--) {
        const body = bodies[i];
        next = next.slice(0, body.start) + replacer(body.body, i) + next.slice(body.end);
    }
    return next;
}

function repairDrumGrid(drums: string, timeSignature: ArrangementContext['timeSignature']) {
    const allowed = allowedSteps(timeSignature);
    let changed = false;
    const repaired = replaceMiniBodies(drums, (body) => {
        if (layerForBody(body) === 'other' || hasRows(body)) return body;
        const count = countLayerSteps(body);
        if (allowed.has(count)) return body;
        changed = true;
        return padBody(body, nearestGrid(count, allowed));
    });
    return changed ? repaired : null;
}

/** A pattern that lasts a whole number of bars drifts only when it has to fit a clip of a fixed length. */
function repairCycleDrift(tracks: TrackMap, clipLengthBars: number, fixedLength: boolean) {
    let changed = false;
    const repairTrack = (code: string | null) => {
        if (!code) return code;
        const match = code.match(/\.(slow|fast)\(\s*(\d+(?:\.\d+)?)\s*\)/i);
        if (!match) return code;
        const factor = Number(match[2]);
        if (!Number.isFinite(factor) || factor <= 0 || CLEAN_SLOW_FAST.has(factor)) return code;
        if (Number.isInteger(factor) && factor <= 32 && (!fixedLength || match[1].toLowerCase() === 'fast')) return code;
        if (clipLengthBars % factor === 0) return code;
        changed = true;
        const target = factor >= 4 ? 4 : 2;
        return code.replace(new RegExp(`\\.${match[1]}\\(\\s*${match[2]}\\s*\\)`, 'i'), `.${match[1]}(${target})`);
    };
    const next = { ...tracks };
    next.drums = repairTrack(next.drums);
    next.bass = repairTrack(next.bass);
    return changed ? next : null;
}

function repairKickBassClash(drums: string, bass: string) {
    // Keep the authored bass timbre and avoid guessing onset times for nested
    // mini-notation or patterns whose playback rate or phase has been shifted.
    if (/\.lpf\(/i.test(bass) || /\.(?:fast|slow|early|late|off)\(/i.test(drums + bass)) return null;
    const kicks = primaryDrumBody(drums).trim().split(/\s+/);
    const notes = noteBody(bass).trim().split(/\s+/);
    if (kicks.length < 4 || kicks.length !== notes.length
        || !kicks.every(token => /^(?:~|\w+(?::\d+)?)$/.test(token))
        || !notes.every(token => /^(?:~|[a-g][#b]?-?\d)$/i.test(token))) return null;
    const kickSteps = kicks.flatMap((token, step) => layerForBody(token) === 'kick' ? [step] : []);
    const denseBass = notes.filter(token => token !== '~').length > notes.length / 2;
    if (!denseBass || kickSteps.length < 2 || !kickSteps.every(step => notes[step] !== '~')) return null;
    return `${bass}.lpf(220)`;
}

function repairHeadroom(tracks: TrackMap, peakDbfs: number | undefined) {
    if (peakDbfs === undefined || peakDbfs <= -1) return null;
    const trim = (code: string | null) => {
        if (!code) return code;
        const match = code.match(/\.gain\(\s*(\d*\.?\d+)\s*\)/);
        if (match) {
            const next = Math.max(0.05, Number(match[1]) * 0.8);
            return code.replace(match[0], `.gain(${next.toFixed(3)})`);
        }
        return `${code}.gain(0.7)`;
    };
    const next = { ...tracks };
    for (const id of ['drums', 'bass', 'melody'] as const) next[id] = trim(next[id]);
    return next;
}

function tempoRangeFor(genre: GenreKey | null | undefined) {
    if (!genre) return null;
    return GENRE_STYLE_TRAITS[genre]?.bpmRange ?? null;
}

function explicitTempoLanguage(prompt: string | undefined) {
    if (!prompt) return false;
    return /\b(?:fix|match|set|change|apply|lock)\b.{0,30}\b(?:tempo|bpm|clock)\b/i.test(prompt)
        || /\b(?:tempo|bpm)\b.{0,20}\b(?:to|at)\s*\d{2,3}\b/i.test(prompt)
        || /\b(?:at|to)\s*\d{2,3}\s*bpm\b/i.test(prompt);
}

export function normalizeArrangementContext(raw: ArrangementContextInput | null | undefined): ArrangementContext | null {
    if (!raw || typeof raw !== 'object') return null;
    const arrangementBpm = Number(raw.arrangementBpm);
    if (!Number.isFinite(arrangementBpm) || arrangementBpm < 40 || arrangementBpm > 240) return null;
    const sessionBpm = Number(raw.sessionBpm);
    const totalBars = Number(raw.totalBars);
    const loopStart = Number(raw.loopStart);
    const loopEnd = Number(raw.loopEnd);
    const signature = typeof raw.timeSignature === 'object' && raw.timeSignature
        ? Number(raw.timeSignature.beats) === 3 ? '3/4' as const : '4/4' as const
        : raw.timeSignature === '3/4' ? '3/4' as const : '4/4' as const;
    return {
        arrangementBpm: clampBpm(arrangementBpm),
        ...(Number.isFinite(sessionBpm) && sessionBpm >= 40 && sessionBpm <= 240 ? { sessionBpm: clampBpm(sessionBpm) } : {}),
        timeSignature: signature,
        ...(Number.isFinite(totalBars) && totalBars > 0 ? { totalBars: Math.min(999, Math.round(totalBars)) } : {}),
        ...(Number.isFinite(loopStart) && loopStart >= 0 ? { loopStart: Math.round(loopStart) } : {}),
        ...(Number.isFinite(loopEnd) && loopEnd > 0 ? { loopEnd: Math.round(loopEnd) } : {}),
        ...(raw.activeView === 'arrange' || raw.activeView === 'song' || raw.activeView === 'pat'
            || raw.activeView === 'garden' || raw.activeView === 'voice' || raw.activeView === 'dj' || raw.activeView === 'hub'
            ? { activeView: raw.activeView } : {}),
        ...(raw.transportMode === 'PAT' || raw.transportMode === 'SONG'
            ? { transportMode: raw.transportMode } : {}),
    };
}

export function analyzeRhythm(input: RhythmAnalysisInput): RhythmReport {
    const drums = track(input.tracks, 'drums');
    const bass = track(input.tracks, 'bass');
    const clipLengthBars = Math.max(1, Math.round(input.clipLengthBars ?? input.arrangement?.loopEnd ?? 8));
    const issues: RhythmIssueKind[] = [];
    const repairs: string[] = [];

    if (drums) {
        const drumBodies = miniBodies(drums).filter((body) => layerForBody(body.body) !== 'other');
        const offGridBody = drumBodies.find((body) => {
            const count = countLayerSteps(body.body);
            return count > 1 && !allowedSteps(input.arrangement?.timeSignature).has(count);
        });
        if (offGridBody) {
            const count = countLayerSteps(offGridBody.body);
            issues.push('off_grid_subdivision');
            repairs.push(`aligned the drum cycle from ${count} to ${nearestGrid(count, allowedSteps(input.arrangement?.timeSignature))} steps`);
        }
        const drift = repairCycleDrift(input.tracks, clipLengthBars, Boolean(input.clipLengthBars || input.arrangement));
        if (drift) {
            issues.push('cycle_bar_drift');
            repairs.push('matched the slow/fast factor to the clip length');
        }
        const alignedDrums = offGridBody ? repairDrumGrid(drums, input.arrangement?.timeSignature) ?? drums : drums;
        if (bass && repairKickBassClash(alignedDrums, bass)) {
            issues.push('kick_bass_clash');
            repairs.push('moved the bass low-pass down to 220 Hz');
        }
    }

    const peakDbfs = input.frequency?.peakDbfs;
    if (peakDbfs !== undefined && peakDbfs > -1) {
        issues.push('headroom_clipping_risk');
        repairs.push('trimmed the generated layers below the peak ceiling');
    }

    const arrangement = input.arrangement;
    const range = tempoRangeFor(input.genre);
    const arrangementBpm = arrangement?.arrangementBpm ?? clampBpm(Number(input.tracks ? 120 : 120));
    let recommendedBpm: number | null = null;
    let tempoReason: string | null = null;
    if (arrangement) {
        if (arrangement.sessionBpm !== undefined && arrangement.sessionBpm !== arrangement.arrangementBpm) {
            issues.push('session_playlist_bpm_desync');
            recommendedBpm = range
                ? clampBpm(Math.max(range[0], Math.min(range[1], arrangement.sessionBpm)))
                : arrangement.sessionBpm;
            tempoReason = `The session is ${arrangement.sessionBpm} BPM while the Playlist is ${arrangement.arrangementBpm} BPM.`;
        }
        if (range && (arrangement.arrangementBpm < range[0] || arrangement.arrangementBpm > range[1])) {
            issues.push('genre_tempo_mismatch');
            const candidate = clampBpm(Math.max(range[0], Math.min(range[1], arrangement.arrangementBpm)));
            if (recommendedBpm === null) recommendedBpm = candidate;
            tempoReason = tempoReason
                ? `${tempoReason} The groove fits ${range[0]}–${range[1]} BPM.`
                : `This genre fits ${range[0]}–${range[1]} BPM, not ${arrangement.arrangementBpm} BPM.`;
        }
    }

    const autoApplyTempo = explicitTempoLanguage(input.prompt) || input.explicitTempoChange === true;
    const repaired = repairs.length > 0;
    const recommended = recommendedBpm !== null && recommendedBpm !== arrangementBpm;
    const status: RhythmReport['status'] = repaired && recommended
        ? 'repaired_and_tempo_recommended'
        : repaired
            ? 'repaired'
            : recommended
                ? 'tempo_recommended'
                : 'locked';

    return {
        status,
        issues,
        repairedSummary: repairs.length ? `${repairs.join('; ')}.` : null,
        currentBpm: arrangementBpm,
        recommendedBpm: recommended ? recommendedBpm : null,
        tempoReason: recommended ? tempoReason : null,
        autoApplyTempo,
        ...(peakDbfs !== undefined ? { estimatedPeakDbfs: peakDbfs } : {}),
    };
}

/**
 * Repair the deterministic issues and return the report. Tempo is never applied
 * here; the browser owns the transport and applies a recommendation explicitly.
 */
export function repairRhythm(input: RhythmAnalysisInput): RhythmRepairResult {
    const before = analyzeRhythm(input);
    let tracks: TrackMap = { ...input.tracks };
    const drums = track(tracks, 'drums');
    const clipLengthBars = Math.max(1, Math.round(input.clipLengthBars ?? input.arrangement?.loopEnd ?? 8));

    if (drums) {
        const repairedDrums = repairDrumGrid(drums, input.arrangement?.timeSignature);
        if (repairedDrums) tracks.drums = repairedDrums;
    }
    const drift = repairCycleDrift(tracks, clipLengthBars, Boolean(input.clipLengthBars || input.arrangement));
    if (drift) tracks = drift;
    const currentDrums = track(tracks, 'drums');
    const currentBass = track(tracks, 'bass');
    if (currentDrums && currentBass) {
        const repairedBass = repairKickBassClash(currentDrums, currentBass);
        if (repairedBass) tracks.bass = repairedBass;
    }
    const headroom = repairHeadroom(tracks, input.frequency?.peakDbfs);
    if (headroom) tracks = headroom;

    // The report describes what was repaired; re-analyzing the repaired tracks
    // would hide the original issue and make the status look locked.
    return { tracks, report: before };
}

export function rhythmReportSummary(report: RhythmReport) {
    if (report.status === 'locked') return 'Rhythm is locked to the current grid.';
    const parts = [];
    if (report.repairedSummary) parts.push(report.repairedSummary);
    if (report.recommendedBpm !== null && report.tempoReason) {
        parts.push(`${report.tempoReason} Apply ${report.recommendedBpm} BPM to lock the feel.`);
    }
    return parts.join(' ');
}

export function uniqueRhythmIssues(issues: RhythmIssueKind[]) {
    return [...new Set(issues)];
}

export { TRACK_IDS as RHYTHM_TRACK_IDS };

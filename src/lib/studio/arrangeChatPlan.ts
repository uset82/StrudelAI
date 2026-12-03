import { z } from 'zod';
import type { ArrangementState, InstrumentType, SonicSessionState } from '@/types/sonic';

export const ARRANGE_TRACK_IDS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
export const arrangeTrackIdSchema = z.enum(ARRANGE_TRACK_IDS);

export const laneFilterSchema = z.strictObject({
    type: z.enum(['lpf', 'hpf', 'bpf']),
    cutoffHz: z.number().int().min(20).max(18000),
    q: z.number().min(0.1).max(24).optional(),
});
export type ArrangeLaneFilter = z.infer<typeof laneFilterSchema>;

export const ARRANGE_QUICK_SUGGESTIONS = [
    {
        id: 'riser-drop',
        label: 'Add a riser into the drop',
        prompt: 'Add a sweeping riser and filter build into the drop at bar 11 with rising reverb automation.',
    },
    {
        id: 'widen-guitars',
        label: 'Widen the guitars',
        prompt: 'Widen the guitars with lush stereo chords, balanced pan spread, and warm room reverb.',
    },
    {
        id: 'chorus-bar-16',
        label: 'Add a chorus after bar 16',
        prompt: 'Extend the arrangement and add a high-energy chorus after bar 16 with full drums, deeper bass, and bright melody.',
    },
    {
        id: 'sparse-verse',
        label: 'Make the verse sparser',
        prompt: 'Make the verse sparser with minimal drums and deeper ambient space before the bass build.',
    },
] as const;

export const arrangeLaneMixPatchSchema = z.strictObject({
    trackId: arrangeTrackIdSchema,
    laneName: z.string().max(60).optional(),
    targetDb: z.number().min(-48).max(3).optional(),
    trimDb: z.number().min(-24).max(12).optional(),
    pan: z.number().min(-1).max(1).optional(),
    reverb: z.number().min(0).max(1).optional(),
    delay: z.number().min(0).max(1).optional(),
    muted: z.boolean().optional(),
    solo: z.boolean().optional(),
    filter: laneFilterSchema.optional(),
});
export type ArrangeLaneMixPatch = z.infer<typeof arrangeLaneMixPatchSchema>;

export const arrangeLaneAddPatchSchema = z.strictObject({
    laneId: z.string().min(1).max(80).optional(),
    laneType: z.enum(['synth', 'drums', 'bass', 'melody', 'fx', 'voice', 'audio']),
    name: z.string().min(1).max(60),
});
export type ArrangeLaneAddPatch = z.infer<typeof arrangeLaneAddPatchSchema>;

export const arrangeMarkerPatchSchema = z.strictObject({
    id: z.string().max(80).optional(),
    name: z.string().min(1).max(60),
    bar: z.number().int().min(0).max(255),
    color: z.string().max(24).optional(),
});
export type ArrangeMarkerPatch = z.infer<typeof arrangeMarkerPatchSchema>;

export const arrangeAutomationPatchSchema = z.strictObject({
    trackId: arrangeTrackIdSchema,
    laneName: z.string().max(60).optional(),
    parameter: z.enum(['volume', 'pan', 'reverb', 'delay', 'filterCutoff']),
    points: z.array(z.strictObject({
        bar: z.number().min(0).max(256),
        value: z.number().min(0).max(1),
    })).min(2).max(32),
});
export type ArrangeAutomationPatch = z.infer<typeof arrangeAutomationPatchSchema>;

export const arrangeChangeBulletSchema = z.strictObject({
    label: z.string().min(1).max(40),
    detail: z.string().min(1).max(140),
});
export type ArrangeChangeBullet = z.infer<typeof arrangeChangeBulletSchema>;

export const arrangeClipBeatPatchSchema = z.strictObject({
    mode: z.enum(['replace_lane_loop', 'update_existing_clips', 'add_section_clip', 'insert_fill_bar']),
    trackId: arrangeTrackIdSchema,
    clipName: z.string().min(1).max(80),
    startBar: z.number().int().min(0).max(255).optional(),
    lengthBars: z.number().int().min(1).max(64).optional(),
    pattern: z.string().min(1).max(4096),
    instrumentIds: z.array(z.string().max(64)).max(12),
    subdivisionSteps: z.number().int().min(1).max(64),
});
export type ArrangeClipBeatPatch = z.infer<typeof arrangeClipBeatPatchSchema>;

export const rhythmIssueKindSchema = z.enum([
    'off_grid_subdivision',
    'cycle_bar_drift',
    'kick_bass_clash',
    'session_playlist_bpm_desync',
    'genre_tempo_mismatch',
    'headroom_clipping_risk',
]);
export type RhythmIssueKind = z.infer<typeof rhythmIssueKindSchema>;

export const rhythmReportSchema = z.strictObject({
    status: z.enum(['locked', 'repaired', 'tempo_recommended', 'repaired_and_tempo_recommended']),
    issues: z.array(rhythmIssueKindSchema).max(12),
    repairedSummary: z.string().max(280).nullable(),
    currentBpm: z.number().int().min(40).max(240),
    recommendedBpm: z.number().int().min(40).max(240).nullable(),
    tempoReason: z.string().max(240).nullable(),
    autoApplyTempo: z.boolean(),
    estimatedPeakDbfs: z.number().min(-120).max(6).optional(),
});
export type RhythmReport = z.infer<typeof rhythmReportSchema>;

export const arrangementAgentPatchSchema = z.strictObject({
    version: z.union([z.literal(1), z.literal(2)]),
    scope: z.enum(['targeted_lanes', 'full_arrangement', 'tempo_and_mix_only']),
    clips: z.array(arrangeClipBeatPatchSchema).max(24),
    laneMix: z.array(arrangeLaneMixPatchSchema).max(12),
    lanesToAdd: z.array(arrangeLaneAddPatchSchema).max(6).optional(),
    markers: z.array(arrangeMarkerPatchSchema).max(16).optional(),
    automation: z.array(arrangeAutomationPatchSchema).max(8).optional(),
    totalBars: z.number().int().min(4).max(256).optional(),
    changes: z.array(arrangeChangeBulletSchema).max(8).optional(),
    energyCurve: z.array(z.number().min(0).max(1)).min(4).max(32).optional(),
    directApply: z.boolean().optional(),
    loopBars: z.strictObject({
        startBar: z.number().int().min(0).max(255),
        endBar: z.number().int().min(1).max(256),
    }).optional(),
    summary: z.string().max(240),
});
export type ArrangementAgentPatch = z.infer<typeof arrangementAgentPatchSchema>;

export const arrangementContextLaneSchema = z.strictObject({
    id: z.string().max(100),
    name: z.string().max(120),
    type: z.enum(['synth', 'drums', 'bass', 'melody', 'fx', 'voice', 'audio']),
    volumeDb: z.number().min(-120).max(6),
    clipCount: z.number().int().min(0).max(256),
    samplePatterns: z.array(z.string().max(512)).max(4).optional(),
});

export const arrangementContextSchema = z.strictObject({
    activeView: z.string().max(32),
    transportMode: z.enum(['PAT', 'SONG']),
    arrangementBpm: z.number().int().min(40).max(240),
    timeSignature: z.strictObject({
        beats: z.number().int().min(1).max(16),
        noteValue: z.number().int().min(1).max(16),
    }),
    totalBars: z.number().int().min(1).max(256),
    loopStart: z.number().int().min(0).max(255),
    loopEnd: z.number().int().min(1).max(256),
    lanes: z.array(arrangementContextLaneSchema).max(32),
});
export type StudioArrangementContext = z.infer<typeof arrangementContextSchema>;

/** Convert dB (-48..+3 dB) into linear lane volume [0..1] and optional clip gain [1..1.413]. */
export function dbToLinearGainSplit(targetDb: number): { laneVolume: number; clipGain: number } {
    if (!Number.isFinite(targetDb) || targetDb <= -48) {
        return { laneVolume: 0, clipGain: 1 };
    }
    const clampedDb = Math.max(-48, Math.min(3, targetDb));
    if (clampedDb <= 0) {
        return {
            laneVolume: Math.round(Math.pow(10, clampedDb / 20) * 1000) / 1000,
            clipGain: 1,
        };
    }
    return {
        laneVolume: 1,
        clipGain: Math.round(Math.min(1.5, Math.pow(10, clampedDb / 20)) * 1000) / 1000,
    };
}

export function dbToLinearVolume(targetDb: number): number {
    return dbToLinearGainSplit(targetDb).laneVolume;
}

export function linearVolumeToDb(volume: number): number {
    if (!Number.isFinite(volume) || volume <= 0.0001) return -120;
    return Math.round(200 * Math.log10(volume)) / 10;
}

export function buildArrangementContextSnapshot(
    arrangement: ArrangementState,
    activeView: string,
    transportMode: 'PAT' | 'SONG',
): StudioArrangementContext {
    const lanes = arrangement.groups.flatMap((group) =>
        group.lanes.slice(0, 32).map((lane) => ({
            id: lane.id.slice(0, 100),
            name: lane.name.slice(0, 120),
            type: lane.type,
            volumeDb: linearVolumeToDb(lane.volume),
            clipCount: lane.clips.length,
            samplePatterns: lane.clips.slice(0, 2).map((clip) => clip.pattern.slice(0, 512)),
        })),
    );
    return {
        activeView: activeView.slice(0, 32),
        transportMode,
        arrangementBpm: Math.max(40, Math.min(240, Math.round(arrangement.bpm))),
        timeSignature: {
            beats: Math.max(1, Math.min(16, Math.round(arrangement.timeSignature.beats))),
            noteValue: Math.max(1, Math.min(16, Math.round(arrangement.timeSignature.noteValue))),
        },
        totalBars: Math.max(1, Math.min(256, Math.round(arrangement.totalBars))),
        loopStart: Math.max(0, Math.min(255, Math.round(arrangement.loopStart))),
        loopEnd: Math.max(1, Math.min(256, Math.round(arrangement.loopEnd))),
        lanes,
    };
}

export function extractInstrumentIdsFromPattern(pattern: string): string[] {
    const found = new Set<string>();
    const rockMatches = pattern.match(/\baether_rock_[a-z0-9_]+\b/gi) ?? [];
    for (const token of rockMatches) found.add(token.toLowerCase());

    const rolandMatches = pattern.match(/\bRolandTR(?:808|909)_[a-z0-9_]+\b/g) ?? [];
    for (const token of rolandMatches) found.add(token);

    const sLiterals = pattern.matchAll(/\bs\(\s*(?:m\(\s*)?(['"])([^'"]+)\1/g);
    for (const match of sLiterals) {
        const words = match[2].match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];
        for (const word of words) {
            if (word !== 'm') found.add(word);
            if (found.size >= 12) break;
        }
    }
    return [...found].slice(0, 12);
}

/** Estimate the effective rhythmic subdivision steps per bar and detect odd off-grid counts. */
export function inspectSubdivisionGrid(pattern: string, beatsPerBar = 4): {
    subdivisionSteps: number;
    rawTopSteps: number[];
    offGrid: boolean;
} {
    const cleaned = pattern.replace(/^expr:\s*/i, '').trim();
    if (!cleaned || cleaned === 'silence') {
        return { subdivisionSteps: beatsPerBar, rawTopSteps: [], offGrid: false };
    }

    let maxMult = 0;
    for (const m of cleaned.matchAll(/\*(\d{1,2})\b/g)) {
        maxMult = Math.max(maxMult, Number(m[1]));
    }

    const rawTopSteps: number[] = [];
    const literals = [
        ...cleaned.matchAll(/\b(?:s|note)\(\s*(?:m\(\s*)?(['"])([^'"]+)\1/g),
    ];
    for (const match of literals) {
        const inner = match[2].trim();
        if (!inner) continue;
        // Count top-level space-separated tokens (collapsing [...] and <...> groups as single steps)
        let depth = 0;
        let tokens = 0;
        let inToken = false;
        for (const ch of inner) {
            if (ch === '[' || ch === '<') {
                if (depth === 0 && !inToken) {
                    tokens++;
                    inToken = true;
                }
                depth++;
            } else if (ch === ']' || ch === '>') {
                depth = Math.max(0, depth - 1);
            } else if (/\s/.test(ch) && depth === 0) {
                inToken = false;
            } else if (depth === 0 && !inToken) {
                tokens++;
                inToken = true;
            }
        }
        if (tokens > 0) rawTopSteps.push(tokens);
    }

    const validFourFour = new Set([1, 2, 4, 8, 12, 16, 24, 32, 64]);
    const validThreeFour = new Set([1, 3, 6, 9, 12, 18, 24]);
    const allowed = beatsPerBar === 3 ? validThreeFour : validFourFour;
    const offGrid = rawTopSteps.some((count) => count > 1 && !allowed.has(count));
    const maxLiteral = rawTopSteps.length ? Math.max(...rawTopSteps) : beatsPerBar;
    const subdivisionSteps = Math.max(1, Math.min(64, Math.max(maxMult, maxLiteral)));

    return { subdivisionSteps, rawTopSteps, offGrid };
}

/** True when a drum/beat prompt is an additive or corrective edit rather than an explicit solo drum request. */
export function isContextualDrumEditPrompt(prompt: string): boolean {
    const p = prompt.toLowerCase().trim();
    const explicitSolo = /\b(?:pure|only|just|solo)\s+(?:drums?|percussion|beat|beats)\b/.test(p)
        || /\bclear\s+(?:tonal|bass|melody|everything\s+else)\b/.test(p);
    if (explicitSolo) return false;

    const mentionsDrumsOrBeat = /\b(drums?|percussion|kicks?|snares?|hats?|hi-?hats?|claps?|cymbals?|beats?|fills?)\b/.test(p);
    const editVerb = /\b(add|more|extra|busier|denser|faster\s+hats?|fill|turnaround|boost|louder|punchier|tighter|crisper|change|vary|edit|fix|align|off-?beat|rhythm)\b/.test(p);
    return mentionsDrumsOrBeat && editVerb;
}

/** Decide whether a chat prompt should update ArrangementState directly. */
export function shouldSyncChatToArrangement(params: {
    prompt: string;
    activeView?: string;
    transportMode?: 'PAT' | 'SONG';
}): boolean {
    if (params.activeView === 'arrange' || params.activeView === 'arrangement' || params.transportMode === 'SONG') {
        return true;
    }
    return /\b(arrange(?:ment)?|playlist|timeline|bars?\s+\d+|fill\s+(?:in|at)\s+bar|intro|drop|chorus|section)\b/i.test(params.prompt);
}

function isUsableTrackPattern(pattern: string | null | undefined): pattern is string {
    if (typeof pattern !== 'string') return false;
    const trimmed = pattern.replace(/^expr:\s*/i, '').trim();
    return Boolean(trimmed) && trimmed !== 'silence' && trimmed !== 's("~")' && !trimmed.startsWith('//');
}

/**
 * Repair top-level odd step counts (e.g. 5 or 7 steps in 4/4) by padding rests (`~`) up to the next valid grid multiple,
 * and repair `.slow(N)` modifiers that drift across a clip's `lengthBars`.
 */
export function repairPatternRhythmGrid(
    pattern: string,
    options: { beatsPerBar?: number; clipLengthBars?: number } = {},
): { pattern: string; issues: RhythmIssueKind[]; summaries: string[] } {
    const beatsPerBar = options.beatsPerBar ?? 4;
    const clipLengthBars = options.clipLengthBars ?? 8;
    const issues: RhythmIssueKind[] = [];
    const summaries: string[] = [];

    let nextPattern = pattern;
    const targets = beatsPerBar === 3 ? [3, 6, 12, 24] : [4, 8, 16, 32];

    nextPattern = nextPattern.replace(
        /\b(s|note)\(\s*(m\(\s*)?(['"])([^'"]+)\3(\s*\))?/g,
        (full, fn: string, mWrap: string | undefined, quote: string, body: string, closeParen: string | undefined) => {
            // Only pad simple top-level space-delimited step strings without brackets/alternations
            if (/[[\]<>|,*]/.test(body.trim())) return full;
            const parts = body.trim().split(/\s+/).filter(Boolean);
            if (parts.length <= 1) return full;
            const target = targets.find((t) => t >= parts.length);
            if (!target || target === parts.length) return full;
            // Avoid touching intentional 12-step triplets in 4/4
            if (beatsPerBar === 4 && parts.length === 12) return full;
            if (!issues.includes('off_grid_subdivision')) {
                issues.push('off_grid_subdivision');
                summaries.push(`quantized ${parts.length}-step bar to ${target}-step ${beatsPerBar}/4 grid`);
            }
            const padded = [...parts, ...Array.from({ length: target - parts.length }, () => '~')].join(' ');
            return `${fn}(${mWrap ?? ''}${quote}${padded}${quote}${closeParen ?? ''}`;
        },
    );

    nextPattern = nextPattern.replace(/\.slow\(\s*(\d+(?:\.\d+)?)\s*\)/g, (full, rawVal: string) => {
        const val = Number(rawVal);
        if (!Number.isFinite(val) || val <= 0) return full;
        if (Number.isInteger(val) && clipLengthBars % val === 0) return full;
        const cleanDivisors = [1, 2, 4, 8, 16].filter((d) => clipLengthBars % d === 0);
        const nearest = cleanDivisors.reduce((best, cur) =>
            Math.abs(cur - val) <= Math.abs(best - val) ? cur : best, 1);
        if (!issues.includes('cycle_bar_drift')) {
            issues.push('cycle_bar_drift');
            summaries.push(`aligned .slow(${rawVal}) to ${nearest}-bar phrase boundary`);
        }
        return nearest === 1 ? '' : `.slow(${nearest})`;
    });

    return { pattern: nextPattern, issues, summaries };
}

/** True when the user explicitly requests pushing changes straight onto the main board without staging. */
export function wantsDirectArrangementApply(prompt: string): boolean {
    return /\b(?:push\s+direct(?:ly)?|apply\s+(?:direct(?:ly)?|immediately|now)|direct(?:ly)?\s+to\s+(?:the\s+)?(?:board|arrangement|timeline)|commit\s+now|auto[- ]?apply)\b/i.test(prompt);
}

/** Build a deterministic 16-point normalized energy curve (0..1) representing arrangement intensity across sections. */
export function buildEnergyCurveFromPatch(
    patch: Pick<ArrangementAgentPatch, 'clips' | 'automation' | 'totalBars'>,
    arrangement?: Pick<ArrangementState, 'totalBars'>,
): number[] {
    const bars = Math.max(8, patch.totalBars ?? arrangement?.totalBars ?? 16);
    const points = 16;
    const curve: number[] = [];
    for (let i = 0; i < points; i++) {
        const bar = (i / (points - 1)) * (bars - 1);
        let energy = 0.24;
        for (const clip of patch.clips) {
            const start = clip.startBar ?? 0;
            const len = clip.lengthBars ?? Math.max(4, Math.min(8, bars));
            if (bar >= start && bar <= start + len) {
                const roleWeight = clip.trackId === 'drums'
                    ? 0.24 + Math.min(0.14, clip.subdivisionSteps / 128)
                    : clip.trackId === 'bass'
                        ? 0.22
                        : clip.trackId === 'melody'
                            ? 0.16
                            : clip.trackId === 'fx'
                                ? 0.14
                                : 0.12;
                energy += roleWeight;
            }
        }
        if (patch.automation?.length) {
            const auto = patch.automation[0];
            const pts = auto.points;
            if (pts.length >= 2) {
                let sample = pts[0].value;
                for (let k = 0; k < pts.length - 1; k++) {
                    if (bar >= pts[k].bar && bar <= pts[k + 1].bar) {
                        const span = Math.max(0.01, pts[k + 1].bar - pts[k].bar);
                        const t = (bar - pts[k].bar) / span;
                        sample = pts[k].value + (pts[k + 1].value - pts[k].value) * t;
                        break;
                    }
                }
                if (bar > pts[pts.length - 1].bar) sample = pts[pts.length - 1].value;
                energy = energy * 0.72 + sample * 0.36;
            }
        }
        curve.push(Number(Math.min(0.96, Math.max(0.14, energy)).toFixed(3)));
    }
    return curve;
}

/** Build structured checkmark bullets for the Arrangement Update chat card when not explicitly supplied. */
export function buildChangesSummaryFromPatch(patch: ArrangementAgentPatch): ArrangeChangeBullet[] {
    if (patch.changes && patch.changes.length > 0) return patch.changes.slice(0, 6);
    const bullets: ArrangeChangeBullet[] = [];
    const roleLabel: Record<InstrumentType, string> = {
        drums: 'Drums',
        bass: 'Bass',
        melody: 'Guitar',
        voice: 'Vocals',
        fx: 'Transition',
    };
    for (const clip of patch.clips.slice(0, 4)) {
        const start = (clip.startBar ?? 0) + 1;
        const end = start + Math.max(1, clip.lengthBars ?? 4) - 1;
        const range = start === end ? `bar ${start}` : `bars ${start}–${end}`;
        bullets.push({
            label: roleLabel[clip.trackId] ?? clip.clipName,
            detail: `${clip.clipName} (${range})`,
        });
    }
    if (patch.automation?.length) {
        const auto = patch.automation[0];
        const firstBar = Math.round(auto.points[0]?.bar ?? 0) + 1;
        const lastBar = Math.round(auto.points[auto.points.length - 1]?.bar ?? 15) + 1;
        bullets.push({
            label: auto.parameter === 'reverb' ? 'Transition' : 'Automation',
            detail: `Smooth ${auto.parameter} curve (bars ${firstBar}–${lastBar})`,
        });
    }
    if (patch.laneMix.some(m => typeof m.pan === 'number' || typeof m.reverb === 'number' || m.filter)) {
        const mixNames = patch.laneMix
            .filter(m => typeof m.pan === 'number' || typeof m.reverb === 'number' || m.filter)
            .map(m => m.laneName ?? roleLabel[m.trackId])
            .slice(0, 2)
            .join(', ');
        if (mixNames && bullets.length < 5) {
            bullets.push({ label: 'Mix & FX', detail: `Shaped ${mixNames} stereo/tone balance` });
        }
    }
    return bullets.slice(0, 5);
}

/**
 * Deterministic client-side fallback when `/api/agent` omits `arrangementPatch` or `rhythmReport`
 * (or if an unpatched route cleared tonal tracks on an additive drum prompt).
 */
export function deriveFallbackArrangeExecution(params: {
    prompt: string;
    previousState: SonicSessionState | null;
    nextState: SonicSessionState;
    rawTracks?: Partial<Record<InstrumentType, string | null>> | null;
    arrangement: ArrangementState;
    frequencyData?: { peakDbfs?: number; rmsDbfs?: number; lowEnergy?: number } | null;
}): {
    guardedState: SonicSessionState;
    arrangementPatch: ArrangementAgentPatch;
    rhythmReport: RhythmReport;
} {
    const { prompt, previousState, arrangement, frequencyData } = params;
    let guardedState = params.nextState;
    const contextualDrumEdit = isContextualDrumEditPrompt(prompt);

    // Defense-in-depth: if the user asked "add more beats to the drums" and had Bass/Guitar active,
    // never let a stale drum-only template wipe non-drum tracks!
    if (contextualDrumEdit && previousState) {
        let restoredTracks: SonicSessionState['tracks'] | null = null;
        for (const id of ['bass', 'melody', 'voice', 'fx'] as const) {
            const prevPat = previousState.tracks[id]?.pattern;
            const nextPat = guardedState.tracks[id]?.pattern;
            if (isUsableTrackPattern(prevPat) && !isUsableTrackPattern(nextPat)) {
                restoredTracks ??= { ...guardedState.tracks };
                restoredTracks[id] = { ...previousState.tracks[id] };
            }
        }
        // Also upgrade drum pattern to match recorded rock kit if previous drums/melody used `aether_rock_*`!
        const prevUsesRockKit = [
            previousState.tracks.drums?.pattern ?? '',
            previousState.tracks.bass?.pattern ?? '',
            previousState.tracks.melody?.pattern ?? '',
        ].some((code) => /\baether_rock_/.test(code));
        const nextDrums = guardedState.tracks.drums?.pattern ?? '';
        if (prevUsesRockKit && !/\baether_rock_/.test(nextDrums)) {
            restoredTracks ??= { ...guardedState.tracks };
            restoredTracks.drums = {
                ...guardedState.tracks.drums,
                pattern: 'stack(s("aether_rock_kick:2 ~ aether_rock_kick:1 aether_rock_kick:0 aether_rock_kick:2 aether_rock_kick:0 ~ aether_rock_kick:1").gain(0.76), s("~ aether_rock_snare:2 ~ aether_rock_snare:3 ~ aether_rock_snare:2 aether_rock_snare:1 aether_rock_snare:3").gain(0.58).hpf(460), s("aether_rock_hat:0 aether_rock_hat:2 aether_rock_hat:1 aether_rock_hat:3 aether_rock_hat:0 aether_rock_hat:2 aether_rock_hat:1 aether_rock_hat:3").fast(2).gain(0.3).hpf(6400))',
                muted: false,
            };
        }
        if (restoredTracks) {
            guardedState = {
                ...guardedState,
                bpm: previousState.bpm,
                scale: previousState.scale || guardedState.scale,
                tracks: restoredTracks,
            };
        }
    }

    const loopSpan = Math.max(1, Math.min(arrangement.totalBars, arrangement.loopEnd) - Math.max(0, arrangement.loopStart));
    const issues: RhythmIssueKind[] = [];
    const repairSummaries: string[] = [];

    // Inspect and repair rhythmic grid across active updated tracks
    let repairedTracks: SonicSessionState['tracks'] | null = null;
    for (const trackId of ARRANGE_TRACK_IDS) {
        const pat = guardedState.tracks[trackId]?.pattern;
        if (!isUsableTrackPattern(pat)) continue;
        const repaired = repairPatternRhythmGrid(pat, {
            beatsPerBar: arrangement.timeSignature.beats,
            clipLengthBars: loopSpan,
        });
        if (repaired.pattern !== pat) {
            repairedTracks ??= { ...guardedState.tracks };
            repairedTracks[trackId] = { ...guardedState.tracks[trackId], pattern: repaired.pattern };
        }
        for (const issue of repaired.issues) {
            if (!issues.includes(issue)) issues.push(issue);
        }
        repairSummaries.push(...repaired.summaries);
    }
    if (repairedTracks) {
        guardedState = { ...guardedState, tracks: repairedTracks };
    }

    // Check headroom / low-end mud
    const peakDbfs = frequencyData?.peakDbfs;
    const headroomRisk = typeof peakDbfs === 'number' && peakDbfs > -1.0;
    if (headroomRisk && !issues.includes('headroom_clipping_risk')) {
        issues.push('headroom_clipping_risk');
        repairSummaries.push('trimmed lane gain below -1.0 dBFS headroom ceiling');
    }

    // Determine scope: targeted vs full_arrangement
    const barFillMatch = prompt.match(/\b(?:fill|turnaround)\b.*?\bbar\s+(\d{1,2})\b/i);
    const targetedTracks: InstrumentType[] = contextualDrumEdit
        ? ['drums']
        : ARRANGE_TRACK_IDS.filter((id) => {
            if (!params.rawTracks) return isUsableTrackPattern(guardedState.tracks[id]?.pattern);
            const rawVal = params.rawTracks[id];
            return typeof rawVal === 'string' && isUsableTrackPattern(rawVal);
        });

    const isTargeted = contextualDrumEdit || (
        previousState !== null &&
        targetedTracks.length > 0 &&
        targetedTracks.length <= 2 &&
        !/\b(full\s+song|new\s+song|make\s+something|from\s+scratch|create\s+a\s+\w+\s+(?:beat|song|track))\b/i.test(prompt)
    );

    const roleDefaultDb: Record<InstrumentType, number> = {
        drums: headroomRisk ? -2.0 : -0.5,
        bass: headroomRisk ? -3.0 : -1.4,
        melody: -2.8,
        voice: -1.8,
        fx: -5.2,
    };
    const roleDefaultFilter: Partial<Record<InstrumentType, ArrangeLaneFilter>> = {
        bass: { type: 'lpf', cutoffHz: 680 },
        fx: { type: 'hpf', cutoffHz: 1400 },
    };

    const clips: ArrangeClipBeatPatch[] = [];
    const laneMix: ArrangeLaneMixPatch[] = [];
    const markers: ArrangeMarkerPatch[] = [];
    const automation: ArrangeAutomationPatch[] = [];
    const changes: ArrangeChangeBullet[] = [];
    let nextTotalBars: number | undefined;

    const pLower = prompt.toLowerCase();
    const wantsTransition = /\b(transition|riser|build(?:\s*up)?|sweep|into\s+the\s+drop)\b/.test(pLower);
    const wantsSubAfterBar = pLower.match(/\b(?:bass(?:line)?|sub)\b.*?\b(?:after|at|from)\s+bar\s+(\d{1,2})\b/)
        ?? pLower.match(/\b(?:after|at|from)\s+bar\s+(\d{1,2})\b.*?\b(?:bass(?:line)?|sub)\b/);
    const wantsChorusAfter = pLower.match(/\bchorus\b.*?\b(?:after|at|from)\s+bar\s+(\d{1,2})\b/);
    const wantsWidenGuitar = /\b(widen|wider|stereo)\b.*\b(guitar|keys|melody|chords?)\b|\b(guitar|keys|melody)\b.*\b(widen|wider|stereo)\b/.test(pLower);
    const wantsSparseVerse = /\b(sparse(?:r)?|strip(?:ped)?|minimal|thin(?:\s+out)?)\b.*\bverse\b|\bverse\b.*\b(sparse(?:r)?|strip|minimal)\b/.test(pLower);
    const wantsEnergeticDrums = /\b(energetic|stronger|punchier|driving|harder|more\s+energy)\b.*\b(drums?|beat|groove)\b|\b(drums?|beat|groove)\b.*\b(energetic|stronger|punchier|driving|more\s+energy)\b/.test(pLower);
    const wantsDropImpact = /\b(drop|more\s+impact)\b/.test(pLower);

    const hasRichArrangementIntent = wantsTransition || Boolean(wantsSubAfterBar) || Boolean(wantsChorusAfter) || wantsWidenGuitar || wantsSparseVerse;

    if (hasRichArrangementIntent) {
        const fullBars = Math.max(16, arrangement.totalBars);

        if (wantsEnergeticDrums || wantsTransition || wantsDropImpact) {
            const drumPat = guardedState.tracks.drums?.pattern && isUsableTrackPattern(guardedState.tracks.drums.pattern)
                ? guardedState.tracks.drums.pattern
                : 'stack(s("RolandTR909_bd ~ [~ RolandTR909_bd] ~ RolandTR909_bd ~ RolandTR909_bd ~").gain(0.88).lpf(210), s("~ ~ RolandTR909_sd ~ ~ ~ RolandTR909_sd [~ RolandTR909_sd]").gain(0.68).hpf(440), s("RolandTR909_hh*16").gain(0.22).hpf(6200))';
            clips.push({
                mode: 'replace_lane_loop',
                trackId: 'drums',
                clipName: 'Beat',
                startBar: 0,
                lengthBars: fullBars,
                pattern: drumPat,
                instrumentIds: extractInstrumentIdsFromPattern(drumPat),
                subdivisionSteps: 16,
            });
            laneMix.push({ trackId: 'drums', laneName: 'Drums', targetDb: headroomRisk ? -2.0 : -0.6 });
            changes.push({ label: 'Drums', detail: `Added energy (bars 1–${fullBars})` });
        }

        if (wantsSubAfterBar) {
            const startAfter = Math.max(1, Math.min(48, Number(wantsSubAfterBar[1])));
            const subStart = startAfter; // "after bar 8" -> bar index 8 (1-based bar 9)
            const subLen = Math.max(4, fullBars - subStart);
            if (subStart + subLen > fullBars) nextTotalBars = subStart + subLen;
            const bassPat = 'note("c1 ~ c1 ~ eb1 ~ g1 [~ bb0]").s("sawtooth").lpf(240).gain(0.74)';
            clips.push({
                mode: 'add_section_clip',
                trackId: 'bass',
                clipName: 'Sub',
                startBar: subStart,
                lengthBars: subLen,
                pattern: bassPat,
                instrumentIds: ['sawtooth'],
                subdivisionSteps: 8,
            });
            laneMix.push({ trackId: 'bass', laneName: 'Bass', targetDb: -1.4, filter: { type: 'lpf', cutoffHz: 420 } });
            changes.push({ label: 'Bass', detail: `Deeper subline (bars ${subStart + 1}–${subStart + subLen})` });
            markers.push({ name: 'Bass build', bar: subStart, color: '#e6a652' });
        }

        if (wantsTransition) {
            const dropBar = Math.min(fullBars - 2, 10);
            const riserStart = Math.max(0, dropBar - 3);
            const riserPat = 's("pink").hpf(sine.range(320, 7400).slow(4)).room(0.7).gain(0.18)';
            clips.push({
                mode: 'add_section_clip',
                trackId: 'fx',
                clipName: 'Riser',
                startBar: riserStart,
                lengthBars: Math.max(2, dropBar - riserStart + 1),
                pattern: riserPat,
                instrumentIds: ['pink'],
                subdivisionSteps: 8,
            });
            automation.push({
                trackId: 'fx',
                laneName: 'Reverb',
                parameter: 'reverb',
                points: [
                    { bar: 0, value: 0.16 },
                    { bar: Math.max(2, riserStart - 1), value: 0.34 },
                    { bar: dropBar, value: 0.88 },
                    { bar: Math.min(fullBars, dropBar + 1), value: 0.28 },
                    { bar: fullBars, value: 0.44 },
                ],
            });
            laneMix.push({ trackId: 'fx', laneName: 'Reverb', reverb: 0.58, targetDb: -4.2 });
            changes.push({ label: 'Transition', detail: `Smooth build (bars ${riserStart + 1}–${dropBar + 1})` });
            if (wantsDropImpact) {
                markers.push({ name: 'Drop', bar: dropBar, color: '#d97706' });
                changes.push({ label: 'Drop', detail: `More impact (bars ${dropBar + 1}–${fullBars})` });
            }
        }

        if (wantsWidenGuitar) {
            const widePat = 'note("<[c4,eb4,g4,bb4] [ab3,c4,eb4,g4] [f3,ab3,c4,eb4] [g3,b3,d4,f4]>").s("triangle").room(0.46).delay(0.22).gain(0.42)';
            clips.push({
                mode: 'update_existing_clips',
                trackId: 'melody',
                clipName: 'Wide Keys',
                startBar: 4,
                lengthBars: Math.min(8, fullBars - 4),
                pattern: widePat,
                instrumentIds: ['triangle'],
                subdivisionSteps: 4,
            });
            laneMix.push({ trackId: 'melody', laneName: 'Guitar', pan: 0.28, reverb: 0.46, delay: 0.22, targetDb: -2.4 });
            changes.push({ label: 'Guitar', detail: 'Widened stereo chords & shimmer reverb' });
        }

        if (wantsSparseVerse) {
            const sparseDrums = 'stack(s("RolandTR909_bd ~ ~ ~ RolandTR909_bd ~ ~ ~").gain(0.66).lpf(180), s("~ ~ ~ ~ RolandTR909_rim ~ ~ ~").gain(0.36).hpf(900))';
            clips.push({
                mode: 'replace_lane_loop',
                trackId: 'drums',
                clipName: 'Sparse Verse',
                startBar: 0,
                lengthBars: Math.min(8, fullBars),
                pattern: sparseDrums,
                instrumentIds: ['RolandTR909_bd', 'RolandTR909_rim'],
                subdivisionSteps: 8,
            });
            laneMix.push({ trackId: 'drums', laneName: 'Drums', targetDb: -3.2 });
            changes.push({ label: 'Verse', detail: 'Stripped back drums for breathing room (bars 1–8)' });
        }

        if (wantsChorusAfter) {
            const afterBar = Math.max(4, Math.min(48, Number(wantsChorusAfter[1])));
            const chorusLen = 8;
            nextTotalBars = Math.max(arrangement.totalBars, afterBar + chorusLen);
            clips.push(
                {
                    mode: 'add_section_clip',
                    trackId: 'drums',
                    clipName: 'Chorus Beat',
                    startBar: afterBar,
                    lengthBars: chorusLen,
                    pattern: 'stack(s("RolandTR909_bd*4").gain(0.92).lpf(220), s("~ RolandTR909_sd ~ [RolandTR909_sd RolandTR909_cp]").gain(0.72), s("RolandTR909_hh*16").gain(0.24).hpf(6400))',
                    instrumentIds: ['RolandTR909_bd', 'RolandTR909_sd', 'RolandTR909_hh'],
                    subdivisionSteps: 16,
                },
                {
                    mode: 'add_section_clip',
                    trackId: 'bass',
                    clipName: 'Chorus Sub',
                    startBar: afterBar,
                    lengthBars: chorusLen,
                    pattern: 'note("c2 c2 eb2 g1 ab1 ab1 g1 bb1").s("sawtooth").lpf(360).gain(0.72)',
                    instrumentIds: ['sawtooth'],
                    subdivisionSteps: 8,
                },
                {
                    mode: 'add_section_clip',
                    trackId: 'melody',
                    clipName: 'Chorus Lead',
                    startBar: afterBar,
                    lengthBars: chorusLen,
                    pattern: 'note("c5 ~ eb5 g5 f5 eb5 d5 c5").s("triangle").room(0.42).delay(0.25).gain(0.48)',
                    instrumentIds: ['triangle'],
                    subdivisionSteps: 8,
                },
            );
            markers.push({ name: 'Chorus', bar: afterBar, color: '#7ee058' });
            changes.push(
                { label: 'Chorus', detail: `Added 8-bar full chorus (bars ${afterBar + 1}–${afterBar + chorusLen})` },
                { label: 'Timeline', detail: `Expanded arrangement to ${nextTotalBars} bars` },
            );
        }
    } else {
        const tracksToEmit = isTargeted ? (targetedTracks.length ? targetedTracks : ['drums' as const]) : ARRANGE_TRACK_IDS;

        for (const trackId of tracksToEmit) {
            const pat = guardedState.tracks[trackId]?.pattern;
            if (!isUsableTrackPattern(pat)) continue;
            const instruments = extractInstrumentIdsFromPattern(pat);
            const grid = inspectSubdivisionGrid(pat, arrangement.timeSignature.beats);
            const fillBarOneBased = barFillMatch ? Number(barFillMatch[1]) : null;
            if (trackId === 'drums' && fillBarOneBased && fillBarOneBased >= 1 && fillBarOneBased <= arrangement.totalBars) {
                clips.push({
                    mode: 'insert_fill_bar',
                    trackId: 'drums',
                    clipName: `Drums fill · bar ${fillBarOneBased}`,
                    startBar: fillBarOneBased - 1,
                    lengthBars: 1,
                    pattern: pat,
                    instrumentIds: instruments,
                    subdivisionSteps: grid.subdivisionSteps,
                });
            } else {
                clips.push({
                    mode: isTargeted ? 'update_existing_clips' : 'replace_lane_loop',
                    trackId,
                    clipName: trackId === 'drums' ? 'Drums' : trackId === 'bass' ? 'Bass' : trackId === 'melody' ? 'Guitar' : trackId === 'voice' ? 'Vocals' : 'Reverb',
                    startBar: arrangement.loopStart,
                    lengthBars: loopSpan,
                    pattern: pat,
                    instrumentIds: instruments,
                    subdivisionSteps: grid.subdivisionSteps,
                });
            }
            laneMix.push({
                trackId,
                targetDb: roleDefaultDb[trackId],
                ...(roleDefaultFilter[trackId] ? { filter: roleDefaultFilter[trackId] } : {}),
            });
        }
    }

    // Check tempo alignment between nextState.bpm and arrangement.bpm
    const explicitTempoEdit = /\b(?:fix\s+(?:the\s+)?(?:tempo|rhythm|timing)|match\s+(?:the\s+)?(?:tempo|bpm)|adjust\s+(?:the\s+)?tempo|\d{2,3}\s*bpm)\b/i.test(prompt);
    const targetBpm = Math.max(40, Math.min(240, Math.round(guardedState.bpm)));
    const arrangeBpm = Math.max(40, Math.min(240, Math.round(arrangement.bpm)));
    let recommendedBpm: number | null = null;
    let tempoReason: string | null = null;
    let autoApplyTempo = false;

    if (!isTargeted || explicitTempoEdit) {
        autoApplyTempo = targetBpm !== arrangeBpm;
        if (targetBpm !== arrangeBpm) {
            recommendedBpm = targetBpm;
            tempoReason = `Synced Playlist tempo to ${targetBpm} BPM to match the generated groove.`;
        }
    } else if (targetBpm !== arrangeBpm) {
        issues.push('session_playlist_bpm_desync');
        recommendedBpm = targetBpm;
        tempoReason = `Session groove was built at ${targetBpm} BPM while Playlist is at ${arrangeBpm} BPM. Apply ${targetBpm} BPM so the beats lock cleanly.`;
    } else if (/\b(?:off|off-?beat|doesn'?t\s+match|not\s+match(?:ing)?|out\s+of\s+time|rhythm)\b/i.test(prompt)) {
        const denseSixteenths = clips.some((c) => c.subdivisionSteps >= 16);
        if (denseSixteenths && arrangeBpm > 148) {
            issues.push('genre_tempo_mismatch');
            recommendedBpm = 128;
            tempoReason = `16th-note drum subdivisions feel rushed at ${arrangeBpm} BPM; 128 BPM gives the groove cleaner pocket.`;
        } else if (arrangeBpm === 120 && clips.some((c) => c.instrumentIds.some((id) => id.startsWith('aether_rock_')))) {
            issues.push('genre_tempo_mismatch');
            recommendedBpm = 132;
            tempoReason = `Recorded rock drums and guitar riff lock tighter at 132 BPM (currently ${arrangeBpm} BPM).`;
        }
    }

    const hasRepairs = repairSummaries.length > 0;
    const hasTempoRec = recommendedBpm !== null && !autoApplyTempo;
    const status: RhythmReport['status'] = hasRepairs && hasTempoRec
        ? 'repaired_and_tempo_recommended'
        : hasRepairs
            ? 'repaired'
            : hasTempoRec
                ? 'tempo_recommended'
                : 'locked';

    const rhythmReport: RhythmReport = {
        status,
        issues,
        repairedSummary: hasRepairs ? `Auto-fixed rhythm: ${repairSummaries.join('; ')}.` : null,
        currentBpm: arrangeBpm,
        recommendedBpm,
        tempoReason,
        autoApplyTempo,
        ...(typeof peakDbfs === 'number' ? { estimatedPeakDbfs: peakDbfs } : {}),
    };

    const scope: ArrangementAgentPatch['scope'] = (isTargeted || hasRichArrangementIntent) ? 'targeted_lanes' : 'full_arrangement';
    const updatedNames = clips.map((c) => `${c.clipName} (${c.subdivisionSteps}-step)`).join(', ');
    const draftPatch: ArrangementAgentPatch = {
        version: hasRichArrangementIntent ? 2 : 1,
        scope,
        clips,
        laneMix,
        ...(markers.length ? { markers } : {}),
        ...(automation.length ? { automation } : {}),
        ...(nextTotalBars ? { totalBars: nextTotalBars } : {}),
        ...(changes.length ? { changes } : {}),
        ...(wantsDirectArrangementApply(prompt) ? { directApply: true } : {}),
        summary: updatedNames
            ? `Updated Arrange: ${updatedNames}`
            : 'Updated Arrange mixer and tempo settings',
    };
    const arrangementPatch: ArrangementAgentPatch = {
        ...draftPatch,
        energyCurve: buildEnergyCurveFromPatch(draftPatch, arrangement),
        changes: buildChangesSummaryFromPatch(draftPatch),
    };

    return { guardedState, arrangementPatch, rhythmReport };
}

/** Canonical golden fixtures shared by Antigravity, DeepSeek, and ZCode tests. */
export const ARRANGE_CHAT_GOLDEN_FIXTURES: {
    chatobeatsRockDrumDensify: {
        prompt: string;
        arrangementPatch: ArrangementAgentPatch;
        rhythmReport: RhythmReport;
    };
    barEightDrumFill: {
        prompt: string;
        arrangementPatch: ArrangementAgentPatch;
    };
    offGridSevenStepRepair: {
        rawPattern: string;
        expectedStepCount: number;
    };
} = {
    chatobeatsRockDrumDensify: {
        prompt: 'add more beats to the drums',
        arrangementPatch: {
            version: 1,
            scope: 'targeted_lanes',
            clips: [{
                mode: 'update_existing_clips',
                trackId: 'drums',
                clipName: 'Drums',
                startBar: 0,
                lengthBars: 8,
                pattern: 'stack(s("aether_rock_kick:2 ~ aether_rock_kick:1 aether_rock_kick:0 aether_rock_kick:2 aether_rock_kick:0 ~ aether_rock_kick:1").gain(0.76), s("~ aether_rock_snare:2 ~ aether_rock_snare:3 ~ aether_rock_snare:2 aether_rock_snare:1 aether_rock_snare:3").gain(0.58).hpf(460), s("aether_rock_hat:0 aether_rock_hat:2 aether_rock_hat:1 aether_rock_hat:3").fast(4).gain(0.3).hpf(6400))',
                instrumentIds: ['aether_rock_kick', 'aether_rock_snare', 'aether_rock_hat'],
                subdivisionSteps: 16,
            }],
            laneMix: [{
                trackId: 'drums',
                laneName: 'Drums',
                targetDb: -0.5,
            }],
            summary: 'Updated Arrange: Drums (bars 1–8 · 16-step recorded rock kit · -0.5 dB)',
        },
        rhythmReport: {
            status: 'tempo_recommended',
            issues: ['session_playlist_bpm_desync'],
            repairedSummary: null,
            currentBpm: 120,
            recommendedBpm: 132,
            tempoReason: 'Session groove was built at 132 BPM while Playlist is at 120 BPM. Apply 132 BPM so the beats lock cleanly.',
            autoApplyTempo: false,
            estimatedPeakDbfs: -3.2,
        },
    },
    barEightDrumFill: {
        prompt: 'add a drum fill in bar 8',
        arrangementPatch: {
            version: 1,
            scope: 'targeted_lanes',
            clips: [{
                mode: 'insert_fill_bar',
                trackId: 'drums',
                clipName: 'Drums fill · bar 8',
                startBar: 7,
                lengthBars: 1,
                pattern: 'stack(s("aether_rock_kick:2 ~ aether_rock_kick:1 aether_rock_kick:3").gain(0.78), s("aether_rock_snare:1 aether_rock_snare:2 [aether_rock_snare:1 aether_rock_snare:3] [aether_rock_snare:2 aether_rock_snare:3 aether_rock_snare:1 aether_rock_snare:3]").gain(0.62).hpf(450))',
                instrumentIds: ['aether_rock_kick', 'aether_rock_snare'],
                subdivisionSteps: 16,
            }],
            laneMix: [{ trackId: 'drums', targetDb: -0.5 }],
            summary: 'Inserted 1-bar drum turnaround fill at bar 8',
        },
    },
    offGridSevenStepRepair: {
        rawPattern: 's("RolandTR909_bd ~ RolandTR909_sd ~ RolandTR909_bd ~ RolandTR909_sd").slow(3)',
        expectedStepCount: 8,
    },
};

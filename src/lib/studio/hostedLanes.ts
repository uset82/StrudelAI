import { z } from 'zod';
import { arrangementPlanSchema, arrangementSnapshotSchema } from './arrangementPlan';
import { STUDIO_TRACKS } from './commands';
import { DJ_MACRO_IDS } from './djMacros';
import { djSetPlanSchema } from './djSetPlan';
import {
    hostedAckSchema,
    hostedCommandRequestSchema,
    hostedDraftStatusSchema,
    hostedRequestIdSchema,
    hostedRevisionSchema,
    hostedSnapshotSchema,
    hostedSyncSchema,
    hostedTransportCommandSchema,
} from './hosted/types';
import { liveBeatSchema, liveCommandSchema, liveDurationSchema, liveHoldSchema, liveRampSchema, liveTakeSnapshotSchema, liveTimingSchema } from './performanceProtocol';
import { editorSnapshotSchema } from './editorBridge';
import { channelToneSchema, mixerPlanSchema, mixerSnapshotSchema } from './mixerPlan';
import { CODE_CHANNELS, isMixValue, MIX_CONTROLS, mixValueHint } from './stripControls';
import { ssnnPresetPlanSchema, ssnnSnapshotSchema } from './ssnnPlan';
import type { StudioDraftDiagnostic } from './strudelDraft';
import { voicePresetPlanSchema, voiceSnapshotSchema } from './voicePlan';
import { DJ_GRID_MAX_BPM, DJ_GRID_MIN_BPM } from '../dj/beatgrid';

/**
 * Hosted pairing contract v1.2: lane parity with the local relay plus a remote DJ lane.
 *
 * Additive to v1 (track drafts) and v1.1 (perform scope, transport commands). This module is
 * the single source of truth for the hosted server (src/lib/studio/hosted/**) and for the
 * browser relay client, so both halves validate the same shapes. Import the schemas; do not copy them.
 *
 * Scopes: lane snapshots travel in GET /sessions/{id}/project [read]; lane drafts are [draft];
 * every command is [perform]. The server mirrors StudioPairingBroker in ./pairing.ts:
 * - a lane draft needs the browser to share that lane, or 409 with HOSTED_LANE_UNAVAILABLE_CODES[lane];
 * - plan.baseRevision must equal the shared lane revision, or 409 `revision_conflict`;
 * - one pending request per session across every kind, or 409 `draft_pending`;
 * - an identical retry returns the same receipt; the same requestId with another kind or plan is
 *   409 `request_conflict`;
 * - a pending lane plan whose lane revision moved before delivery is rejected at sync.
 * DJ plans carry no baseRevision: they name whole decks, and the browser verifies and decodes
 * both tracks when the musician approves.
 */
export const HOSTED_CONTRACT_V12 = '1.2' as const;

export const HOSTED_LANES = ['arrangement', 'ssnn', 'voice', 'mixer', 'dj'] as const;
export const HOSTED_CUE_KINDS = ['score', 'ramp', 'mixer', 'gate', 'slot', 'tempo'] as const;
export type HostedLane = typeof HOSTED_LANES[number];

/** Path segment under /sessions/{sessionId}/. The first four are the local relay's own routes. */
export const HOSTED_LANE_ROUTES = {
    arrangement: 'arrange-drafts',
    ssnn: 'ssnn-drafts',
    voice: 'voice-drafts',
    mixer: 'mixer-drafts',
    dj: 'dj-drafts',
} as const satisfies Record<HostedLane, string>;

/** Error code (HTTP 409) when the browser is not sharing the lane, as in the local relay. */
export const HOSTED_LANE_UNAVAILABLE_CODES = {
    arrangement: 'arrangement_unavailable',
    ssnn: 'ssnn_unavailable',
    voice: 'voice_unavailable',
    mixer: 'mixer_unavailable',
    dj: 'dj_unavailable',
} as const satisfies { [Lane in HostedLane]: `${Lane}_unavailable` };

/** Whether stale-plan checks compare plan.baseRevision with the shared lane revision. */
export const HOSTED_LANE_HAS_BASE_REVISION = {
    arrangement: true,
    ssnn: true,
    voice: true,
    mixer: true,
    dj: false,
} as const satisfies Record<HostedLane, boolean>;

export function hostedLaneFromRoute(segment: string): HostedLane | undefined {
    return HOSTED_LANES.find((lane) => HOSTED_LANE_ROUTES[lane] === segment);
}

// ---------------------------------------------------------------------------------------------
// DJ snapshot. Shared only when the musician ticks "Compartir el DJ con el IDE" (off by default).

/** v1.2 exposes bundled demo IDs only. Keep in step with src/lib/dj/demo-tracks.json. */
export const hostedDjAssetIdSchema = z.enum(['dj-demo-extended', 'dj-demo-drama']);
export const hostedDjDeckSchema = z.enum(['A', 'B']);

/**
 * assetId is null for an empty deck and for a local import or manual download: their title,
 * file name and path never leave the browser. Matches DjDeckView in ./browser-dj-session.ts.
 */
export const hostedDjDeckSnapshotSchema = z.strictObject({
    assetId: hostedDjAssetIdSchema.nullable(),
    playing: z.boolean(),
    bpm: z.number().min(DJ_GRID_MIN_BPM).max(DJ_GRID_MAX_BPM).nullable(),
    bpmSource: z.enum(['declared', 'measured', 'user']).nullable(),
});

export const hostedDjSnapshotSchema = z.strictObject({
    /** Monotonic, like every lane revision; read it through hostedLaneSnapshotRevision. */
    djRevision: hostedRevisionSchema,
    decks: z.strictObject({ A: hostedDjDeckSnapshotSchema, B: hostedDjDeckSnapshotSchema }),
    /** 0 is all deck A and 1 is all deck B, the scale of DjTransitionPlan fractions. */
    crossfader: z.number().min(0).max(1),
    automation: z.strictObject({
        state: z.enum(['idle', 'scheduled', 'running']),
        /** The perform_transition command that owns the automation; null when it started locally. */
        requestId: hostedRequestIdSchema.nullable(),
    }),
});
export type HostedDjSnapshot = z.infer<typeof hostedDjSnapshotSchema>;

// ---------------------------------------------------------------------------------------------
// Lane plans, requests and the pending item delivered to the browser in sync.

export const hostedLanePlanSchemas = {
    arrangement: arrangementPlanSchema,
    ssnn: ssnnPresetPlanSchema,
    voice: voicePresetPlanSchema,
    mixer: mixerPlanSchema,
    dj: djSetPlanSchema,
} as const satisfies Record<HostedLane, z.ZodType>;

/** Request bodies: identical to the local relay's arrange/ssnn/voice/mixer draft bodies. */
export const hostedLaneRequestSchemas = {
    arrangement: z.strictObject({ requestId: hostedRequestIdSchema, plan: arrangementPlanSchema }),
    ssnn: z.strictObject({ requestId: hostedRequestIdSchema, plan: ssnnPresetPlanSchema }),
    voice: z.strictObject({ requestId: hostedRequestIdSchema, plan: voicePresetPlanSchema }),
    mixer: z.strictObject({ requestId: hostedRequestIdSchema, plan: mixerPlanSchema }),
    dj: z.strictObject({ requestId: hostedRequestIdSchema, plan: djSetPlanSchema }),
} as const satisfies Record<HostedLane, z.ZodType>;
export type HostedLaneRequest<Lane extends HostedLane = HostedLane> = z.infer<typeof hostedLaneRequestSchemas[Lane]>;

export type HostedLaneParse<Lane extends HostedLane> =
    | { ok: true; lane: Lane; value: HostedLaneRequest<Lane> }
    | { ok: false; lane: Lane; issues: string[] };

export function parseHostedLaneRequest<Lane extends HostedLane>(lane: Lane, raw: unknown): HostedLaneParse<Lane> {
    const schema: z.ZodType = hostedLaneRequestSchemas[lane];
    const result = schema.safeParse(raw);
    if (result.success) return { ok: true, lane, value: result.data as HostedLaneRequest<Lane> };
    return { ok: false, lane, issues: result.error.issues.map((issue) => `${issue.path.join('.') || '(body)'}: ${issue.message}`) };
}

const expiresAt = z.number().int().nonnegative();
/** Same shape as the local relay's pending plans (StudioPairingPending with a kind). */
export const hostedPendingLaneItemSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('arrangement'), requestId: hostedRequestIdSchema, plan: arrangementPlanSchema, expiresAt }),
    z.strictObject({ kind: z.literal('ssnn'), requestId: hostedRequestIdSchema, plan: ssnnPresetPlanSchema, expiresAt }),
    z.strictObject({ kind: z.literal('voice'), requestId: hostedRequestIdSchema, plan: voicePresetPlanSchema, expiresAt }),
    z.strictObject({ kind: z.literal('mixer'), requestId: hostedRequestIdSchema, plan: mixerPlanSchema, performance: liveCommandSchema.optional(), expiresAt }),
    z.strictObject({ kind: z.literal('dj'), requestId: hostedRequestIdSchema, plan: djSetPlanSchema, expiresAt }),
]);
export type HostedPendingLaneItem = z.infer<typeof hostedPendingLaneItemSchema>;

// ---------------------------------------------------------------------------------------------
// Snapshots and sync. Lanes are optional: present only while the musician shares them.

export const hostedLaneSnapshotSchemas = {
    arrangement: arrangementSnapshotSchema,
    ssnn: ssnnSnapshotSchema,
    voice: voiceSnapshotSchema,
    mixer: mixerSnapshotSchema,
    dj: hostedDjSnapshotSchema,
} as const satisfies Record<HostedLane, z.ZodType>;

/** The revision that stale-snapshot checks compare: `djRevision` for the DJ lane, `revision` elsewhere. */
export function hostedLaneSnapshotRevision(lane: HostedLane, snapshot: { revision: number } | { djRevision: number }): number {
    return lane === 'dj' && 'djRevision' in snapshot ? snapshot.djRevision : (snapshot as { revision: number }).revision;
}

const scoreStateSchema = z.enum(['blank', 'labelled', 'unmapped']);
export type StudioScoreState = z.infer<typeof scoreStateSchema>;

const decibels = z.number().min(-120).max(60);
/** Loudness in LUFS and the highest peak in dBFS, then the level of the lows (below 200 Hz), the mids and the highs (above 4 kHz). */
export const soundReadingSchema = z.strictObject({ loudness: decibels, peak: decibels, low: decibels, mid: decibels, high: decibels });
export const hostedTakeStatusSchema = z.strictObject({
    takeId: z.string().max(80),
    state: z.enum(['idle', 'running', 'tail', 'ended']),
    bar: z.number().int().nonnegative(),
    endBar: z.number().int().nonnegative(),
    bpm: z.number().min(40).max(240),
    phrase: z.number().int().positive(),
    beatInBar: z.number().int().min(1).max(8),
    /** 4/4 when it is left out. */
    meter: z.string().regex(/^\d{1,2}\/(4|8|16)$/).optional(),
    section: z.string().max(160),
    recording: z.boolean(),
    elapsedSeconds: z.number().nonnegative(),
    pageVisible: z.boolean().optional(),
    workerClockActive: z.boolean().optional(),
    lateQueriesLastSec: z.number().int().nonnegative().optional(),
    timingRisk: z.boolean().optional(),
    startBlockedReason: z.string().max(240).nullable().optional(),
    sections: z.array(z.strictObject({
        bar: z.number().int().min(1).max(4096),
        name: z.string().min(1).max(160),
    })).max(64).optional(),
    mix: z.strictObject({
        master: z.number().min(0).max(1.5),
        stems: z.strictObject({
            drums: z.number().min(0).max(1),
            bass: z.number().min(0).max(1),
            melody: z.number().min(0).max(1),
            voice: z.number().min(0).max(1),
            fx: z.number().min(0).max(1),
        }),
        muted: z.array(z.enum(STUDIO_TRACKS)).max(5),
        soloed: z.array(z.enum(STUDIO_TRACKS)).max(5),
        tone: channelToneSchema.optional(),
    }).optional(),
    /** What the last seconds really sound like, after the faders and the tone controls and before the limiter. */
    hearing: z.strictObject({
        seconds: z.number().min(0).max(60),
        key: z.string().max(16).nullable(),
        mix: soundReadingSchema.extend({
            crestFactorDb: z.number().min(0).max(120).optional(),
        }),
        /** `clear`: in how much of its playing time the rest of the mix doesn't cover the stem, in percent. */
        stems: z.partialRecord(
            z.enum(STUDIO_TRACKS),
            soundReadingSchema.extend({
                clear: z.number().int().min(0).max(100),
                pumpingDb: z.number().min(0).max(120).optional(),
                crestFactorDb: z.number().min(0).max(120).optional(),
            }),
        ),
        /** Breaks in the speakers' sound since the AI began to listen, or null when the browser doesn't count them. */
        dropouts: z.number().int().nonnegative().nullable(),
        notes: z.array(z.string().max(200)).max(12),
        lowEndClash: z.boolean().optional(),
        fohHints: z.array(z.string().max(240)).max(12).optional(),
    }).nullable().optional(),
    /** What the last scores sounded like before anyone heard them, newest first. */
    rehearsals: z.array(z.strictObject({
        requestId: hostedRequestIdSchema,
        bar: z.number().int().min(1).max(4096).optional(),
        problems: z.array(z.string().max(200)).max(24),
        notes: z.array(z.string().max(200)).max(12),
        key: z.string().max(16).nullable(),
        mix: soundReadingSchema,
        stems: z.partialRecord(z.enum(STUDIO_TRACKS), soundReadingSchema),
        sections: z.array(z.strictObject({
            bar: z.number().int().min(1).max(4096),
            label: z.string().max(160),
            loudness: decibels,
            peak: decibels,
            deltaLufs: z.number().min(-120).max(120).nullable(),
            key: z.string().max(16).nullable(),
            stemLufs: z.partialRecord(z.enum(STUDIO_TRACKS), decibels),
            problems: z.array(z.string().max(200)).max(24),
            notes: z.array(z.string().max(200)).max(12),
        })).max(32).optional(),
    })).max(4).optional(),
    /** Live mid-set crowd request or curveball injected during Live DJ Arena runs. */
    crowdRequest: z.strictObject({
        id: hostedRequestIdSchema,
        injectedAtBar: z.number().int().min(1).max(4096),
        landByBar: z.number().int().min(1).max(4096),
        prompt: z.string().min(1).max(400),
        constraints: z.strictObject({
            key: z.string().min(1).max(16).optional(),
            scale: z.string().min(1).max(40).optional(),
            maxGain: z.number().min(0.05).max(1).optional(),
            sounds: z.array(z.string().min(1).max(60)).min(1).max(16).optional(),
            maxEventsPerBar: z.number().int().min(1).max(64).optional(),
        }).optional(),
    }).nullable().optional(),
    /** The musician's own recordings, playable by name. `bars` is null for a sound that plays once. */
    ownSounds: z.array(z.strictObject({ name: z.string().max(40), bars: z.number().int().min(1).max(16).nullable(), seconds: z.number().min(0).max(300) })).max(64).optional(),
    /** The loop that go_back returns to. */
    safeLoop: z.strictObject({ from: z.string().max(80) }).nullable().optional(),
    pendingDraft: z.strictObject({
        requestId: hostedRequestIdSchema,
        status: z.string().max(40),
        armableBars: z.array(z.number().int().min(1).max(4096)).max(16),
    }).nullable().optional(),
    setlist: z.strictObject({
        requestId: hostedRequestIdSchema,
        cues: z.array(z.strictObject({
            id: hostedRequestIdSchema,
            bar: z.number().int().min(1).max(4096),
            status: z.string().max(40),
        })).max(32),
    }).nullable().optional(),
    performer: z.strictObject({
        active: z.boolean(),
        clientLabel: z.string().max(80).optional(),
        controlExpiresAt: z.number().int().nonnegative().nullable().optional(),
    }).nullable().optional(),
    nextCues: z.array(z.strictObject({
        requestId: hostedRequestIdSchema,
        label: z.string().max(160),
        targetBar: z.number().int().nonnegative(),
        beat: liveBeatSchema.optional(),
        kind: z.enum(HOSTED_CUE_KINDS).optional(),
        leadBars: z.number().int().nonnegative().optional(),
    })).max(32),
    ledgerTail: z.array(z.strictObject({
        requestId: hostedRequestIdSchema,
        label: z.string().max(160),
        plannedBar: z.number().int().nonnegative().optional(),
        bar: z.number().int().nonnegative(),
        beat: liveBeatSchema.optional(),
        lateMs: z.number().int().nonnegative().optional(),
        seconds: z.number().nonnegative(),
        status: z.enum(['applied', 'expired', 'cancelled']).optional(),
    })).max(16),
    levels: z.strictObject({
        peakDbfs: z.number().min(-120).max(24),
        rmsDbfs: z.number().min(-120).max(24),
        tracks: z.record(z.string(), z.strictObject({
            peakDbfs: z.number().min(-120).max(24),
            rmsDbfs: z.number().min(-120).max(24),
        })).optional(),
    }).nullable(),
});
export type HostedTakeStatus = z.infer<typeof hostedTakeStatusSchema>;

export const hostedSnapshotSchemaV12 = hostedSnapshotSchema.extend({
    scoreState: scoreStateSchema.optional(),
    performance: liveTakeSnapshotSchema.optional(),
    takeStatus: hostedTakeStatusSchema.optional(),
    editor: editorSnapshotSchema.optional(),
    arrangement: arrangementSnapshotSchema.optional(),
    ssnn: ssnnSnapshotSchema.optional(),
    voice: voiceSnapshotSchema.optional(),
    mixer: mixerSnapshotSchema.optional(),
    dj: hostedDjSnapshotSchema.optional(),
});
export type HostedSnapshotV12 = z.infer<typeof hostedSnapshotSchemaV12>;

// ---------------------------------------------------------------------------------------------
// Draft diagnostics: why the browser rejected a track draft, in the shape of StudioDraftDiagnostic.

export const HOSTED_MAX_DIAGNOSTICS = 10;
export const HOSTED_DIAGNOSTIC_MESSAGE_MAX = 200;

/** Line and column are 1-based, as validateStrudelDraft reports them. A multi-track rejection names the track. */
export const hostedDiagnosticSchema = z.strictObject({
    line: z.number().int().min(1),
    column: z.number().int().min(1),
    message: z.string().min(1).max(HOSTED_DIAGNOSTIC_MESSAGE_MAX),
    trackId: z.enum(STUDIO_TRACKS).optional(),
});
export type HostedDiagnostic = z.infer<typeof hostedDiagnosticSchema>;
const diagnostics = z.array(hostedDiagnosticSchema).min(1).max(HOSTED_MAX_DIAGNOSTICS);

/** Every v1 ack stays valid. Only a rejected ack can add diagnostics. */
export const hostedAckSchemaV12 = hostedAckSchema.extend({ diagnostics: diagnostics.optional() })
    .refine((ack) => ack.diagnostics === undefined || ack.status === 'rejected', {
        message: 'Only a rejected ack can carry diagnostics.',
        path: ['diagnostics'],
    });

/**
 * Clamp browser diagnostics to the wire limits before acknowledging a rejected draft. For a
 * multi-track draft, pass each track's diagnostics as { trackId, diagnostics }; the total stays ≤ 10.
 */
type HostedTrackDiagnostics = { trackId?: typeof STUDIO_TRACKS[number]; diagnostics: readonly StudioDraftDiagnostic[] };
type TaggedDiagnostic = StudioDraftDiagnostic & { trackId?: typeof STUDIO_TRACKS[number] };
export function toHostedDiagnostics(found: readonly (StudioDraftDiagnostic | HostedTrackDiagnostics)[]): HostedDiagnostic[] {
    const tagged = found.flatMap<TaggedDiagnostic>((item) => 'diagnostics' in item
        ? item.diagnostics.map((diagnostic) => ({ ...diagnostic, trackId: item.trackId }))
        : [item]);
    return tagged.slice(0, HOSTED_MAX_DIAGNOSTICS).map(({ line, column, message, trackId }) => ({
        line: Number.isFinite(line) ? Math.max(1, Math.trunc(line)) : 1,
        column: Number.isFinite(column) ? Math.max(1, Math.trunc(column)) : 1,
        message: (message.trim() || 'The Strudel draft did not pass validation.').slice(0, HOSTED_DIAGNOSTIC_MESSAGE_MAX),
        ...(trackId ? { trackId } : {}),
    }));
}

// ---------------------------------------------------------------------------------------------
// Multi-track drafts (code.selection_patch), adopted from Codex's C1 proposal. Two to five
// distinct whole-track replacements at one base revision: the browser reviews them, applies them
// as a single revision and undoes them as one batch. Same server rules as v1 track drafts:
// validate every source (422 `invalid_draft`), baseRevision equal to the tracks revision
// (409 `revision_conflict`), one pending request per session across every kind (409 `draft_pending`),
// an identical retry returns the same receipt, and the same requestId with other content is
// 409 `request_conflict`. A rejection changes nothing; its diagnostics name the track.

export const HOSTED_MULTI_TRACK_ROUTE = 'multi-track-drafts' as const;
export const HOSTED_MULTI_TRACK_MIN = 2;
export const HOSTED_MULTI_TRACK_MAX = STUDIO_TRACKS.length;

/** Mirrors code_patch_multi in ./commands.ts, so local and hosted accept the same batches. */
export const hostedMultiTrackEditsSchema = z.array(z.strictObject({ trackId: z.enum(STUDIO_TRACKS), source: z.string().max(4096) }))
    .min(HOSTED_MULTI_TRACK_MIN)
    .max(HOSTED_MULTI_TRACK_MAX)
    .refine((edits) => new Set(edits.map(({ trackId }) => trackId)).size === edits.length, 'Each track must occur exactly once.');

export const hostedMultiTrackDraftRequestSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    baseRevision: hostedRevisionSchema,
    edits: hostedMultiTrackEditsSchema,
});
export type HostedMultiTrackDraftRequest = z.infer<typeof hostedMultiTrackDraftRequestSchema>;

/** Delivered to the browser in sync, next to the other pending kinds. */
export const hostedPendingMultiTrackDraftSchema = hostedMultiTrackDraftRequestSchema.extend({
    kind: z.literal('multi_track'),
    performance: liveCommandSchema.optional(),
    expiresAt,
});
export type HostedPendingMultiTrackDraft = z.infer<typeof hostedPendingMultiTrackDraftSchema>;

// ---------------------------------------------------------------------------------------------
// Range drafts (code.range_patch), adopted from Codex's C4 proposal: the hosted form of the local
// code_patch_range. One track and one [start, end) range of UTF-16 offsets into the exact source
// the IDE read; `expected` must equal that slice. The splice becomes a whole-track draft that the
// browser reviews, applies as one revision and undoes in one step. Server rules, in this order:
// - a body outside the fields and bounds below: 400 `invalid_input`, as for every v1.2 body;
// - baseRevision equal to the tracks revision, or 409 `revision_conflict`;
// - the range must match the server's copy of the track (spliceHostedRange), or 409 `range_conflict`;
// - the spliced track must pass the v1 draft validation and fit 4096 characters, or
//   422 `invalid_draft`, with diagnostics when the validator gave any;
// - one pending request per session across every kind (409 `draft_pending`); an identical retry
//   returns the same receipt; the same requestId with other content is 409 `request_conflict`.
// The browser runs spliceHostedRange again on its own track before staging. Staging never applies,
// a rejection changes nothing, and nothing here plays audio or runs code remotely.

export const HOSTED_RANGE_ROUTE = 'range-drafts' as const;
export const HOSTED_RANGE_OFFSET_MAX = 32_768;
export const HOSTED_RANGE_TEXT_MAX = 4096;
/** A spliced track must still fit a v1 track draft. */
export const HOSTED_RANGE_RESULT_MAX = 4096;

const rangeOffset = z.number().int().min(0).max(HOSTED_RANGE_OFFSET_MAX);
const rangeText = z.string().max(HOSTED_RANGE_TEXT_MAX);

/** Field for field the input of code_patch_range in ./commands.ts, so local and hosted accept the same ranges. */
export const hostedRangeDraftRequestSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    trackId: z.enum(STUDIO_TRACKS),
    baseRevision: hostedRevisionSchema,
    start: rangeOffset,
    end: rangeOffset,
    expected: rangeText,
    replacement: rangeText,
});
export type HostedRangeDraftRequest = z.infer<typeof hostedRangeDraftRequestSchema>;

/** Delivered to the browser in sync, next to the other pending kinds. */
export const hostedPendingRangeDraftSchema = hostedRangeDraftRequestSchema.extend({
    kind: z.literal('range'),
    expiresAt,
});
export type HostedPendingRangeDraft = z.infer<typeof hostedPendingRangeDraftSchema>;

export type HostedRangeSplice = { ok: true; source: string } | { ok: false; code: 'range_conflict' | 'invalid_draft' };

/**
 * The one range check for the server and the browser, with code_patch_range's semantics: splice
 * `replacement` over [start, end) only when that slice of `source` is exactly `expected`. An empty
 * range inserts and an empty replacement deletes. Run the usual draft validation on the result.
 */
export function spliceHostedRange(
    source: string,
    { start, end, expected, replacement }: Pick<HostedRangeDraftRequest, 'start' | 'end' | 'expected' | 'replacement'>,
): HostedRangeSplice {
    if (start > end || end > source.length || source.slice(start, end) !== expected) return { ok: false, code: 'range_conflict' };
    const spliced = source.slice(0, start) + replacement + source.slice(end);
    return spliced.length > HOSTED_RANGE_RESULT_MAX ? { ok: false, code: 'invalid_draft' } : { ok: true, source: spliced };
}

export const hostedDraftReceiptSchemaV12 = z.strictObject({
    requestId: hostedRequestIdSchema,
    status: hostedDraftStatusSchema,
    actualBar: hostedRevisionSchema.optional(),
    targetBar: hostedRevisionSchema.optional(),
    expiresAt,
    reason: z.string().max(120).optional(),
    diagnostics: diagnostics.optional(),
});

// ---------------------------------------------------------------------------------------------
// Phase 4: Setlist drafts (draft scope) and timed live cues (perform scope).

export const HOSTED_SETLIST_ROUTE = 'setlist-drafts' as const;

export const hostedCueMixerOpSchema = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('set_gain'), trackId: z.enum(STUDIO_TRACKS), gain: z.number().min(0).max(1) }),
    z.strictObject({ type: z.literal('set_mute'), trackId: z.enum(STUDIO_TRACKS), muted: z.boolean() }),
    z.strictObject({ type: z.literal('set_solo'), trackId: z.enum(STUDIO_TRACKS), solo: z.boolean() }),
    z.strictObject({
        type: z.literal('set_strip'), trackId: z.enum(CODE_CHANNELS), control: z.enum(MIX_CONTROLS), value: z.number(),
        from: z.number().optional(), durationBars: liveDurationSchema.optional(),
    }).superRefine((op, context) => {
        for (const key of ['value', 'from'] as const) {
            if (op[key] !== undefined && !isMixValue(op.control, op[key])) context.addIssue({ code: 'custom', message: mixValueHint(op.control), path: [key] });
        }
        if (op.control === 'stutter' && op.durationBars !== undefined) {
            context.addIssue({ code: 'custom', message: 'A stutter starts at once. Use forBeats for its length.', path: ['durationBars'] });
        }
    }),
]);
export type HostedCueMixerOp = z.infer<typeof hostedCueMixerOpSchema>;

export const hostedSetlistSlotConstraintsSchema = z.strictObject({
    key: z.string().min(1).max(16).optional(),
    scale: z.string().min(1).max(40).optional(),
    maxGain: z.number().min(0.05).max(1).optional(),
    sounds: z.array(z.string().min(1).max(60)).min(1).max(16).optional(),
    maxEventsPerBar: z.number().int().min(1).max(64).optional(),
});
export type HostedSetlistSlotConstraints = z.infer<typeof hostedSetlistSlotConstraintsSchema>;

export const hostedSetlistCueSchema = z.strictObject({
    id: hostedRequestIdSchema,
    bar: z.number().int().min(1).max(4096),
    beat: liveBeatSchema.optional(),
    forBeats: liveHoldSchema.optional(),
    label: z.string().min(1).max(160),
    kind: z.enum(HOSTED_CUE_KINDS),
    source: z.string().min(1).max(32_768).optional(),
    edits: z.array(z.strictObject({ trackId: z.enum(STUDIO_TRACKS), source: z.string().min(1).max(4096) })).min(1).max(5).optional(),
    trackId: z.enum(STUDIO_TRACKS).optional(),
    from: z.number().min(0).max(1).optional(),
    to: z.number().min(0).max(1).optional(),
    durationBars: liveDurationSchema.optional(),
    operations: z.array(hostedCueMixerOpSchema).min(1).max(5).optional(),
    ramps: z.array(liveRampSchema).min(1).max(5).optional(),
    gate: z.enum(['stop']).optional(),
    bpm: z.number().int().min(40).max(240).optional(),
    fillBy: z.number().int().min(1).max(4096).optional(),
    constraints: hostedSetlistSlotConstraintsSchema.optional(),
}).refine(cue => cue.forBeats === undefined || cue.kind === 'ramp' || cue.kind === 'mixer', {
    message: 'forBeats puts a mixer or ramp cue back. A score stays until the next score.', path: ['forBeats'],
}).refine(cue => (cue.bpm !== undefined) === (cue.kind === 'tempo'), {
    message: 'A tempo cue takes bpm, and only a tempo cue does. durationBars lets the tempo glide.', path: ['bpm'],
});
export type HostedSetlistCue = z.infer<typeof hostedSetlistCueSchema>;

export const hostedSetlistStartMixSchema = z.strictObject({
    drums: z.number().min(0).max(1).optional(),
    bass: z.number().min(0).max(1).optional(),
    melody: z.number().min(0).max(1).optional(),
    voice: z.number().min(0).max(1).optional(),
    fx: z.number().min(0).max(1).optional(),
});

export const hostedSetlistPlanSchema = z.strictObject({
    version: z.literal(1),
    name: z.string().min(1).max(120),
    bpm: z.number().int().min(40).max(240).optional(),
    endBar: z.number().int().min(1).max(4096).optional(),
    startMix: hostedSetlistStartMixSchema.optional(),
    replacesRequestId: hostedRequestIdSchema.optional(),
    cues: z.array(hostedSetlistCueSchema).min(1).max(32)
        .refine((cues) => new Set(cues.map((c) => c.id)).size === cues.length, 'Each setlist cue ID must be unique.'),
});
export type HostedSetlistPlan = z.infer<typeof hostedSetlistPlanSchema>;

export const hostedSetlistDraftRequestSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    plan: hostedSetlistPlanSchema,
});
export type HostedSetlistDraftRequest = z.infer<typeof hostedSetlistDraftRequestSchema>;

export const hostedPendingSetlistDraftSchema = hostedSetlistDraftRequestSchema.extend({
    kind: z.literal('setlist'),
    expiresAt,
});
export type HostedPendingSetlistDraft = z.infer<typeof hostedPendingSetlistDraftSchema>;

// ---------------------------------------------------------------------------------------------
// Commands [perform]. v1.1 transport commands stay valid unchanged.

/**
 * perform_transition schedules the approved plan's single equal-power fade on the audio clock at
 * the next phrase. It is never one command per bar. play and stop act at once.
 */
export const hostedDjCommandSchema = z.discriminatedUnion('action', [
    z.strictObject({ type: z.literal('dj'), action: z.literal('play'), deck: hostedDjDeckSchema }),
    z.strictObject({ type: z.literal('dj'), action: z.literal('perform_transition'), planRequestId: hostedRequestIdSchema }),
    z.strictObject({ type: z.literal('dj'), action: z.literal('stop') }),
]);
export type HostedDjCommand = z.infer<typeof hostedDjCommandSchema>;

/**
 * Phase 4 timed live cues (`perform` scope, never `control`).
 * Every `arm` command carries `timing` (`liveTimingSchema`) + optional `ramps` / mixer `operations`,
 * and MUST reference an approved `setlistRequestId` or a reviewed `draftRequestId`.
 */
export const hostedCueArmCommandSchema = z.strictObject({
    type: z.literal('cue'),
    action: z.literal('arm'),
    timing: liveTimingSchema,
    ramps: z.array(liveRampSchema).min(1).max(5).optional(),
    operations: z.array(hostedCueMixerOpSchema).min(1).max(5).optional(),
    setlistRequestId: hostedRequestIdSchema.optional(),
    cueId: hostedRequestIdSchema.optional(),
    draftRequestId: hostedRequestIdSchema.optional(),
    label: z.string().min(1).max(160).optional(),
}).refine(
    (cmd) => cmd.setlistRequestId !== undefined || cmd.draftRequestId !== undefined,
    { message: 'A timed cue must reference an approved setlistRequestId or reviewed draftRequestId.' },
);

export const hostedCueCancelCommandSchema = z.strictObject({
    type: z.literal('cue'),
    action: z.literal('cancel'),
    cueId: hostedRequestIdSchema,
});

export const hostedCueCommandSchema = z.union([hostedCueArmCommandSchema, hostedCueCancelCommandSchema]);
export type HostedCueCommand = z.infer<typeof hostedCueCommandSchema>;

/** Live DJ v2 Phase 4: Fill a pre-approved co-pilot slot from an approved setlist (perform scope). */
export const hostedSlotFillCommandSchema = z.strictObject({
    type: z.literal('slot_fill'),
    setlistRequestId: hostedRequestIdSchema,
    slotId: hostedRequestIdSchema,
    source: z.string().min(1).max(4096),
});
export type HostedSlotFillCommand = z.infer<typeof hostedSlotFillCommandSchema>;

/** Single timed move item inside a batched `hosted_perform` `moves[]` array. */
export const hostedPerformMoveSchema = z.strictObject({
    label: z.string().min(1).max(160).optional(),
    timing: liveTimingSchema.optional(),
    targetBar: z.number().int().min(1).max(4096).optional(),
    beat: liveBeatSchema.optional(),
    forBeats: liveHoldSchema.optional(),
    source: z.string().min(1).max(32_768).optional(),
    edits: z.array(z.strictObject({ trackId: z.enum(STUDIO_TRACKS), source: z.string().min(1).max(4096) })).min(1).max(5).optional(),
    operations: z.array(hostedCueMixerOpSchema).min(1).max(8).optional(),
    ramps: z.array(liveRampSchema).min(1).max(5).optional(),
    macro: z.enum(DJ_MACRO_IDS).optional(),
    bpm: z.number().int().min(40).max(240).optional(),
    bpmBars: liveDurationSchema.optional(),
    anyway: z.literal(true).optional(),
}).refine(
    (m) => m.targetBar !== undefined || m.timing !== undefined,
    { message: 'Each batched move in moves[] requires targetBar or timing.', path: ['targetBar'] },
).refine(
    (m) => m.source !== undefined || m.edits !== undefined || m.operations !== undefined || m.ramps !== undefined || m.macro !== undefined || m.bpm !== undefined,
    { message: 'Each move needs at least one of source, edits, operations, ramps, macro, or bpm.' },
).refine(
    (m) => m.targetBar !== undefined || (m.beat === undefined && m.forBeats === undefined),
    { message: 'beat and forBeats belong to targetBar. With timing, put them inside timing.', path: ['targetBar'] },
).refine(
    (m) => (m.source === undefined && m.edits === undefined) || (m.forBeats ?? m.timing?.forBeats) === undefined,
    { message: 'forBeats puts mixer moves back. A score stays until the next score.', path: ['forBeats'] },
).refine(
    (m) => m.bpmBars === undefined || m.bpm !== undefined,
    { message: 'bpmBars lets the tempo glide to bpm, so it needs bpm.', path: ['bpmBars'] },
).refine(
    (m) => !m.anyway || m.source !== undefined || m.edits !== undefined,
    { message: 'anyway belongs to a score. Add source or edits.', path: ['source'] },
);
export type HostedPerformMove = z.infer<typeof hostedPerformMoveSchema>;

/** Live DJ v2 Phase 5 + v1.3: Performer mode direct timed edit, DJ macro, or batched moves[] (opt-in control scope only). */
export const hostedPerformCommandSchema = z.strictObject({
    type: z.literal('perform'),
    label: z.string().min(1).max(160).optional(),
    timing: liveTimingSchema.optional(),
    targetBar: z.number().int().min(1).max(4096).optional(),
    beat: liveBeatSchema.optional(),
    forBeats: liveHoldSchema.optional(),
    source: z.string().min(1).max(32_768).optional(),
    edits: z.array(z.strictObject({ trackId: z.enum(STUDIO_TRACKS), source: z.string().min(1).max(4096) })).min(1).max(5).optional(),
    operations: z.array(hostedCueMixerOpSchema).min(1).max(8).optional(),
    ramps: z.array(liveRampSchema).min(1).max(5).optional(),
    macro: z.enum(DJ_MACRO_IDS).optional(),
    moves: z.array(hostedPerformMoveSchema).min(1).max(16).optional(),
    bpm: z.number().int().min(40).max(240).optional(),
    bpmBars: liveDurationSchema.optional(),
    /** Only play the score into memory and report what it sounds like. Nothing is armed. */
    rehearse: z.literal(true).optional(),
    /** Arm the score even if its rehearsal finds a problem. */
    anyway: z.literal(true).optional(),
}).refine(
    (cmd) => {
        const hasSingleAction = cmd.source !== undefined || cmd.edits !== undefined || cmd.operations !== undefined || cmd.ramps !== undefined || cmd.macro !== undefined || cmd.bpm !== undefined;
        if (cmd.moves !== undefined) {
            return !hasSingleAction && cmd.rehearse === undefined && cmd.anyway === undefined && cmd.targetBar === undefined && cmd.timing === undefined && cmd.beat === undefined && cmd.forBeats === undefined;
        }
        return hasSingleAction;
    },
    { message: 'A perform command needs moves[] (with no top-level single-move fields) or at least one of source, edits, operations, ramps, macro, or bpm.' },
).refine(
    (cmd) => cmd.targetBar !== undefined || (cmd.beat === undefined && cmd.forBeats === undefined),
    { message: 'beat and forBeats belong to targetBar. With timing, put them inside timing.', path: ['targetBar'] },
).refine(
    (cmd) => (cmd.source === undefined && cmd.edits === undefined) || (cmd.forBeats ?? cmd.timing?.forBeats) === undefined,
    { message: 'forBeats puts mixer moves back. A score stays until the next score.', path: ['forBeats'] },
).refine(
    (cmd) => cmd.bpmBars === undefined || cmd.bpm !== undefined,
    { message: 'bpmBars lets the tempo glide to bpm, so it needs bpm.', path: ['bpmBars'] },
).refine(
    (cmd) => !(cmd.rehearse || cmd.anyway) || cmd.source !== undefined || cmd.edits !== undefined,
    { message: 'rehearse and anyway belong to a score. Add source or edits.', path: ['source'] },
);
export type HostedPerformCommand = z.infer<typeof hostedPerformCommandSchema>;

/** Pre-take or live silent in-memory score/setlist rehearsal (`read` or `draft` scope; makes zero speaker sound). */
export const hostedRehearseSectionSchema = z.strictObject({
    bar: z.number().int().min(1).max(4096),
    label: z.string().min(1).max(160).optional(),
    source: z.string().min(1).max(32_768),
});
export const hostedRehearseCommandSchema = z.strictObject({
    type: z.literal('rehearse'),
    bar: z.number().int().min(1).max(4096).optional(),
    bpm: z.number().int().min(40).max(240).optional(),
    source: z.string().min(1).max(32_768).optional(),
    edits: z.array(z.strictObject({ trackId: z.enum(STUDIO_TRACKS), source: z.string().min(1).max(4096) })).min(1).max(5).optional(),
    sections: z.array(hostedRehearseSectionSchema).min(1).max(16).optional(),
}).refine(
    (cmd) => [cmd.source !== undefined, cmd.edits !== undefined, cmd.sections !== undefined].filter(Boolean).length === 1,
    { message: 'Provide exactly one of source, edits, or sections to rehearse.' },
);
export type HostedRehearseCommand = z.infer<typeof hostedRehearseCommandSchema>;

/** Live DJ v2 Phase 5: start or stop a take, or keep a safe loop and go back to it (opt-in control scope only). */
export const TAKE_CONTROLS = ['start', 'stop', 'save_loop', 'go_back'] as const;
export const hostedTakeControlCommandSchema = z.strictObject({
    type: z.literal('take_control'),
    action: z.enum(TAKE_CONTROLS),
    bars: z.number().int().min(1).max(4096).optional(),
    tailSeconds: z.number().min(0).max(60).optional(),
    bpm: z.number().int().min(40).max(240).optional(),
    checkTake: z.boolean().optional(),
    sections: z.array(z.strictObject({
        bar: z.number().int().min(1).max(4096),
        name: z.string().min(1).max(160),
    })).max(32).optional(),
});
export type HostedTakeControlCommand = z.infer<typeof hostedTakeControlCommandSchema>;

export const hostedCommandSchemaV12 = z.union([
    hostedTransportCommandSchema,
    hostedDjCommandSchema,
    hostedCueCommandSchema,
    hostedSlotFillCommandSchema,
    hostedPerformCommandSchema,
    hostedTakeControlCommandSchema,
    hostedRehearseCommandSchema,
]);
export type HostedCommandV12 = z.infer<typeof hostedCommandSchemaV12>;
export const hostedCommandRequestSchemaV12 = hostedCommandRequestSchema.extend({ command: hostedCommandSchemaV12 });

/** The v1.1 statuses plus completed/cancelled (DJ) and armed/applied (Phase 4 timed cues). */
export const hostedCommandStatusSchemaV12 = z.enum(['pending', 'scheduled', 'armed', 'applied', 'rejected', 'expired', 'completed', 'cancelled']);
export type HostedCommandStatusV12 = z.infer<typeof hostedCommandStatusSchemaV12>;

/** user_action_required and late are the v1.1 reasons; the rest belong to DJ, timed cues, slots and Performer mode. */
export const HOSTED_COMMAND_REJECT_REASONS = [
    'user_action_required',
    'late',
    'plan_not_ready',
    'deck_not_playing',
    'not_shared',
    'setlist_not_approved',
    'draft_not_approved',
    'cue_already_fired',
    'no_active_take',
    'slot_not_found',
    'slot_deadline_passed',
    'constraint_violation',
    'control_expired',
    'rate_cap_exceeded',
    'invalid_draft',
] as const;
export type HostedCommandRejectReason = typeof HOSTED_COMMAND_REJECT_REASONS[number];
export const HOSTED_COMMAND_CANCEL_REASONS = ['manual_override', 'stopped', 'revoked'] as const;
export type HostedCommandCancelReason = typeof HOSTED_COMMAND_CANCEL_REASONS[number];

/** The v1.1/v1.2 ack, extended with `armed` + `targetBar` for Phase 4 timed cues. */
export const hostedCommandAckSchemaV12 = z.strictObject({
    requestId: hostedRequestIdSchema,
    status: z.enum(['scheduled', 'armed', 'rejected']),
    targetBar: hostedRevisionSchema.optional(),
    reason: z.string().max(120).optional(),
}).refine(
    (ack) => {
        if (ack.status === 'scheduled') return ack.reason === undefined && ack.targetBar === undefined;
        if (ack.status === 'armed') return ack.reason === undefined && ack.targetBar !== undefined;
        return ack.targetBar === undefined && (HOSTED_COMMAND_REJECT_REASONS as readonly string[]).includes(ack.reason ?? '');
    },
    { message: 'A rejection needs a known reason; armed requires targetBar; scheduling takes neither.', path: ['reason'] },
);
export type HostedCommandAckV12 = z.infer<typeof hostedCommandAckSchemaV12>;

/** Sent by the browser in a later sync when a scheduled perform_transition or armed cue ends. */
export const hostedCommandUpdateSchema = z.discriminatedUnion('status', [
    z.strictObject({ requestId: hostedRequestIdSchema, status: z.literal('completed') }),
    z.strictObject({ requestId: hostedRequestIdSchema, status: z.literal('cancelled'), reason: z.enum(HOSTED_COMMAND_CANCEL_REASONS) }),
    z.strictObject({
        requestId: hostedRequestIdSchema,
        status: z.literal('applied'),
        actualBar: hostedRevisionSchema,
        lateMs: z.number().int().nonnegative().optional(),
    }),
    z.strictObject({ requestId: hostedRequestIdSchema, status: z.literal('expired'), reason: z.string().max(120).optional() }),
]);
export type HostedCommandUpdate = z.infer<typeof hostedCommandUpdateSchema>;

export const hostedCommandReceiptSchemaV12 = z.strictObject({
    requestId: hostedRequestIdSchema,
    status: hostedCommandStatusSchemaV12,
    targetBar: hostedRevisionSchema.optional(),
    actualBar: hostedRevisionSchema.optional(),
    lateMs: z.number().int().nonnegative().optional(),
    expiresAt,
    reason: z.string().max(120).optional(),
});

export function expectsCommandUpdate(command: HostedCommandV12) {
    return (command.type === 'dj' && command.action === 'perform_transition')
        || (command.type === 'cue' && command.action === 'arm')
        || (command.type === 'take_control' && command.action === 'go_back')
        || command.type === 'slot_fill'
        || command.type === 'perform'
        || command.type === 'rehearse';
}

export const hostedSyncSchemaV12 = hostedSyncSchema.extend({
    snapshot: hostedSnapshotSchemaV12,
    ack: hostedAckSchemaV12.optional(),
    commandAck: hostedCommandAckSchemaV12.optional(),
    commandAcks: z.array(hostedCommandAckSchemaV12).min(1).max(8).optional(),
    commandUpdate: hostedCommandUpdateSchema.optional(),
    commandUpdates: z.array(hostedCommandUpdateSchema).min(1).max(16).optional(),
    maxCommands: z.number().int().min(1).max(8).optional(),
});
export type HostedSyncInputV12 = z.infer<typeof hostedSyncSchemaV12>;

// ---------------------------------------------------------------------------------------------
// Shared examples for the server, browser and client tests. Valid ones are type-checked here.

const djSnapshotExample = {
    djRevision: 4,
    decks: {
        A: { assetId: 'dj-demo-extended', playing: true, bpm: 120, bpmSource: 'declared' },
        B: { assetId: 'dj-demo-drama', playing: false, bpm: 130, bpmSource: 'measured' },
    },
    crossfader: 0,
    automation: { state: 'idle', requestId: null },
} as const satisfies z.input<typeof hostedDjSnapshotSchema>;

const laneRequestExamples = {
    arrangement: { requestId: 'arrange-1', plan: { version: 1, baseRevision: 3, command: { type: 'set_loop', startBar: 0, endBar: 8, enabled: true } } },
    ssnn: { requestId: 'ssnn-1', plan: { version: 1, presetId: 2, baseRevision: 1 } },
    voice: { requestId: 'voice-1', plan: { version: 1, presetId: 'deep_cinematic', baseRevision: 0, overrides: { reverb: 0.4 } } },
    mixer: { requestId: 'mixer-1', plan: { version: 1, baseRevision: 5, operations: [{ type: 'set_gain', trackId: 'bass', gain: 0.6 }] } },
    dj: { requestId: 'dj-set-1', plan: { version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 } } },
} satisfies { [Lane in HostedLane]: z.input<typeof hostedLaneRequestSchemas[Lane]> };

type Example = { name: string; schema: z.ZodType; value: unknown };

const multiTrackExample = {
    requestId: 'multi-1',
    baseRevision: 0,
    edits: [
        { trackId: 'bass', source: 'note("e2 g2").s("triangle")' },
        { trackId: 'drums', source: 's("bd*4")' },
    ],
} satisfies z.input<typeof hostedMultiTrackDraftRequestSchema>;

/** The bass track a range example applies to: tests create their session with this source. */
const rangeTrackSource = 'note("e2 e2 e2 e2").s("triangle")';
/** Change only the last note: [15, 17) is the last "e2" of rangeTrackSource. */
const rangeExample = {
    requestId: 'range-1',
    trackId: 'bass',
    baseRevision: 0,
    start: 15,
    end: 17,
    expected: 'e2',
    replacement: 'b1',
} satisfies z.input<typeof hostedRangeDraftRequestSchema>;
const rangeResultExample = 'note("e2 e2 e2 b1").s("triangle")';

export const HOSTED_V12_EXAMPLES = {
    laneRequests: laneRequestExamples,
    djSnapshot: djSnapshotExample,
    multiTrackRequest: multiTrackExample,
    rangeTrackSource,
    rangeRequest: rangeExample,
    /** rangeTrackSource after rangeRequest. */
    rangeResult: rangeResultExample,
    valid: [
        ...HOSTED_LANES.map((lane) => ({ name: `${lane} draft request`, schema: hostedLaneRequestSchemas[lane], value: laneRequestExamples[lane] })),
        { name: 'shared DJ snapshot', schema: hostedDjSnapshotSchema, value: djSnapshotExample },
        {
            name: 'DJ snapshot with a local file playing on deck B',
            schema: hostedDjSnapshotSchema,
            value: { ...djSnapshotExample, decks: { ...djSnapshotExample.decks, B: { assetId: null, playing: true, bpm: null, bpmSource: null } } },
        },
        { name: 'v1.1 transport start', schema: hostedCommandRequestSchemaV12, value: { requestId: 'go-1', command: { type: 'transport', action: 'start' } } },
        { name: 'play deck A', schema: hostedCommandRequestSchemaV12, value: { requestId: 'dj-play-1', command: { type: 'dj', action: 'play', deck: 'A' } } },
        {
            name: 'perform the approved transition',
            schema: hostedCommandRequestSchemaV12,
            value: { requestId: 'dj-fade-1', command: { type: 'dj', action: 'perform_transition', planRequestId: 'dj-set-1' } },
        },
        { name: 'stop the DJ', schema: hostedCommandRequestSchemaV12, value: { requestId: 'dj-stop-1', command: { type: 'dj', action: 'stop' } } },
        { name: 'transition completed', schema: hostedCommandUpdateSchema, value: { requestId: 'dj-fade-1', status: 'completed' } },
        { name: 'transition cancelled by hand', schema: hostedCommandUpdateSchema, value: { requestId: 'dj-fade-1', status: 'cancelled', reason: 'manual_override' } },
        { name: 'command scheduled', schema: hostedCommandAckSchemaV12, value: { requestId: 'dj-fade-1', status: 'scheduled' } },
        { name: 'command rejected: plan not ready', schema: hostedCommandAckSchemaV12, value: { requestId: 'dj-fade-1', status: 'rejected', reason: 'plan_not_ready' } },
        { name: 'v1 staged ack', schema: hostedAckSchemaV12, value: { requestId: 'bass-1', status: 'staged' } },
        {
            name: 'rejected ack with diagnostics',
            schema: hostedAckSchemaV12,
            value: { requestId: 'bass-2', status: 'rejected', reason: 'invalid_draft', diagnostics: [{ line: 1, column: 7, message: 'Unknown function fetch.' }] },
        },
        { name: 'multi-track draft for bass and drums', schema: hostedMultiTrackDraftRequestSchema, value: multiTrackExample },
        {
            name: 'pending multi-track draft',
            schema: hostedPendingMultiTrackDraftSchema,
            value: { ...multiTrackExample, kind: 'multi_track', expiresAt: 1_800_000_000_000 },
        },
        {
            name: 'rejected multi-track ack naming the track',
            schema: hostedAckSchemaV12,
            value: { requestId: 'multi-1', status: 'rejected', reason: 'invalid_draft', diagnostics: [{ trackId: 'bass', line: 1, column: 7, message: 'Unknown function fetch.' }] },
        },
        { name: 'range draft changing the last bass note', schema: hostedRangeDraftRequestSchema, value: rangeExample },
        { name: 'pending range draft', schema: hostedPendingRangeDraftSchema, value: { ...rangeExample, kind: 'range', expiresAt: 1_800_000_000_000 } },
        { name: 'an empty range inserts', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, requestId: 'range-2', start: 17, end: 17, expected: '', replacement: ' b1' } },
        { name: 'an empty replacement deletes', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, requestId: 'range-3', start: 14, end: 17, expected: ' e2', replacement: '' } },
    ] satisfies Example[],
    invalid: [
        { name: 'DJ snapshot leaking a file name', schema: hostedDjSnapshotSchema, value: { ...djSnapshotExample, fileName: 'my-mix.mp3' } },
        {
            name: 'DJ deck naming a local path',
            schema: hostedDjSnapshotSchema,
            value: { ...djSnapshotExample, decks: { ...djSnapshotExample.decks, A: { ...djSnapshotExample.decks.A, assetId: 'C:/Users/me/song.mp3' } } },
        },
        { name: 'DJ snapshot with the generic revision name', schema: hostedDjSnapshotSchema, value: { ...djSnapshotExample, djRevision: undefined, revision: 4 } },
        { name: 'deck carrying a file name', schema: hostedDjSnapshotSchema, value: { ...djSnapshotExample, decks: { ...djSnapshotExample.decks, B: { ...djSnapshotExample.decks.B, title: 'my-mix.mp3' } } } },
        { name: 'crossfader beyond deck B', schema: hostedDjSnapshotSchema, value: { ...djSnapshotExample, crossfader: 1.5 } },
        { name: 'DJ plan with a non-bundled track', schema: hostedLaneRequestSchemas.dj, value: { requestId: 'dj-set-2', plan: { ...laneRequestExamples.dj.plan, decks: { A: 'user-upload-1', B: 'dj-demo-drama' } } } },
        { name: 'lane request with an extra field', schema: hostedLaneRequestSchemas.mixer, value: { ...laneRequestExamples.mixer, isPlaying: true } },
        { name: 'seek is not a v1.2 command', schema: hostedCommandRequestSchemaV12, value: { requestId: 'dj-seek-1', command: { type: 'dj', action: 'seek', deck: 'A' } } },
        { name: 'perform_transition without a plan', schema: hostedCommandRequestSchemaV12, value: { requestId: 'dj-fade-2', command: { type: 'dj', action: 'perform_transition' } } },
        { name: 'play on a third deck', schema: hostedCommandRequestSchemaV12, value: { requestId: 'dj-play-2', command: { type: 'dj', action: 'play', deck: 'C' } } },
        { name: 'cancelled without a reason', schema: hostedCommandUpdateSchema, value: { requestId: 'dj-fade-1', status: 'cancelled' } },
        { name: 'completed with a reason', schema: hostedCommandUpdateSchema, value: { requestId: 'dj-fade-1', status: 'completed', reason: 'stopped' } },
        { name: 'update with a v1.1 status', schema: hostedCommandUpdateSchema, value: { requestId: 'dj-fade-1', status: 'scheduled' } },
        { name: 'rejection with an unknown reason', schema: hostedCommandAckSchemaV12, value: { requestId: 'dj-fade-1', status: 'rejected', reason: 'because' } },
        { name: 'rejection without a reason', schema: hostedCommandAckSchemaV12, value: { requestId: 'dj-fade-1', status: 'rejected' } },
        { name: 'staged ack with diagnostics', schema: hostedAckSchemaV12, value: { requestId: 'bass-1', status: 'staged', diagnostics: [{ line: 1, column: 1, message: 'x' }] } },
        {
            name: 'eleven diagnostics',
            schema: hostedAckSchemaV12,
            value: { requestId: 'bass-2', status: 'rejected', diagnostics: Array.from({ length: 11 }, () => ({ line: 1, column: 1, message: 'x' })) },
        },
        {
            name: 'diagnostic message over 200 characters',
            schema: hostedAckSchemaV12,
            value: { requestId: 'bass-2', status: 'rejected', diagnostics: [{ line: 1, column: 1, message: 'x'.repeat(201) }] },
        },
        { name: 'zero-based diagnostic line', schema: hostedAckSchemaV12, value: { requestId: 'bass-2', status: 'rejected', diagnostics: [{ line: 0, column: 1, message: 'x' }] } },
        { name: 'multi-track draft with one track', schema: hostedMultiTrackDraftRequestSchema, value: { ...multiTrackExample, edits: [multiTrackExample.edits[0]] } },
        { name: 'the same track twice', schema: hostedMultiTrackDraftRequestSchema, value: { ...multiTrackExample, edits: [multiTrackExample.edits[0], multiTrackExample.edits[0]] } },
        {
            name: 'an unknown track',
            schema: hostedMultiTrackDraftRequestSchema,
            value: { ...multiTrackExample, edits: [multiTrackExample.edits[0], { trackId: 'guitar', source: 's("bd")' }] },
        },
        {
            name: 'a source over 4096 characters',
            schema: hostedMultiTrackDraftRequestSchema,
            value: { ...multiTrackExample, edits: [multiTrackExample.edits[0], { trackId: 'drums', source: 'x'.repeat(4097) }] },
        },
        { name: 'a multi-track draft without a base revision', schema: hostedMultiTrackDraftRequestSchema, value: { requestId: 'multi-2', edits: multiTrackExample.edits } },
        {
            name: 'a diagnostic naming an unknown track',
            schema: hostedAckSchemaV12,
            value: { requestId: 'multi-1', status: 'rejected', diagnostics: [{ trackId: 'guitar', line: 1, column: 1, message: 'x' }] },
        },
        { name: 'a range draft without a base revision', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, baseRevision: undefined } },
        { name: 'a range draft without expected text', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, expected: undefined } },
        { name: 'a range on an unknown track', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, trackId: 'guitar' } },
        { name: 'a range offset past 32768', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, end: 32_769 } },
        { name: 'a negative range offset', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, start: -1 } },
        { name: 'a fractional range offset', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, start: 15.5 } },
        { name: 'a replacement over 4096 characters', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, replacement: 'x'.repeat(4097) } },
        { name: 'a range draft that also carries a source', schema: hostedRangeDraftRequestSchema, value: { ...rangeExample, source: rangeResultExample } },
        { name: 'a pending range draft without its kind', schema: hostedPendingRangeDraftSchema, value: { ...rangeExample, expiresAt: 1_800_000_000_000 } },
    ] satisfies Example[],
};

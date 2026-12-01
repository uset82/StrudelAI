import { z } from 'zod';
import {
    gardenTargetSchema, gardenTimbreSchema, gardenVariationRequestSchema as sharedGardenVariationRequestSchema,
    type GardenComparisonSnapshot, type GardenCandidate, type GardenCandidates,
    type GardenVariationReceipt, type GardenVariationRequest,
} from './gardenComparison';
import type { StudioTrack } from './commands';

/**
 * Paired-wire adapter for the shared Grow contract in gardenComparison.ts.
 * The browser owns the live instrument; this file only validates the data the
 * broker and the IDE client exchange. It never selects, auditions, applies,
 * captures or starts transport.
 */

export const GARDEN_BRANCH_LABELS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
export const GARDEN_BRANCH_COUNT = GARDEN_BRANCH_LABELS.length;
export const GARDEN_VARIATION_SLOTS = ['A', 'B', 'C'] as const;
export const GARDEN_CHANGE_KINDS = ['more_bite', 'brighter', 'darker', 'warmer', 'growl', 'clean', 'custom'] as const;
export type GardenChangeKind = (typeof GARDEN_CHANGE_KINDS)[number];

const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const candidateId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const target = gardenTargetSchema;
const candidate = z.strictObject({ id: candidateId, timbre: gardenTimbreSchema });
const candidates = z.strictObject({ A: candidate, B: candidate, C: candidate });

/** Exact JSON-safe copy of GardenComparisonSnapshot from the browser. */
export const gardenComparisonSnapshotSchema = z.strictObject({
    version: z.literal(1),
    roomId: z.string().trim().min(1).max(128),
    projectRevision: revision,
    plantRevision: revision,
    seed: z.string().trim().min(1).max(128),
    depth: z.enum(['gentle', 'wild', 'chaos']),
    sounding: z.boolean(),
    target,
    selectedBranch: z.number().int().min(0).max(GARDEN_BRANCH_COUNT - 1),
    growth: z.array(z.number().min(0).max(1)).length(GARDEN_BRANCH_COUNT),
    selectedSlot: z.enum(['Original', ...GARDEN_VARIATION_SLOTS]),
    candidates: candidates.nullable(),
});
export type GardenLiveSnapshot = GardenComparisonSnapshot;

export const gardenVariationRequestSchema = sharedGardenVariationRequestSchema;
export type { GardenVariationRequest, GardenVariationReceipt, GardenCandidate, GardenCandidates };

const receiptReasons = ['invalid_request', 'wrong_room', 'stale', 'wrong_target', 'unavailable', 'id_conflict'] as const;
const receiptCandidateIds = z.strictObject({
    A: candidateId,
    B: candidateId,
    C: candidateId,
}).refine((ids) => new Set(Object.values(ids)).size === 3, 'The three candidate IDs must be distinct.');

/** The browser acknowledgement. A ready receipt is the only carrier of A/B/C IDs. */
export const gardenVariationReceiptSchema = z.discriminatedUnion('status', [
    z.strictObject({
        status: z.literal('ready'),
        requestId,
        roomId: z.string().trim().min(1).max(128),
        projectRevision: revision,
        plantRevision: revision,
        candidateIds: receiptCandidateIds,
    }),
    z.strictObject({
        status: z.literal('rejected'),
        requestId,
        reason: z.enum(receiptReasons),
    }),
]);

/** Pending shape the broker delivers to the browser; candidates arrive only in its receipt. */
export type StudioPairedGardenVariation = {
    kind: 'garden';
    requestId: string;
    request: GardenVariationRequest;
    expiresAt: number;
};

const TRACK_PATTERNS: ReadonlyArray<[StudioTrack, RegExp]> = [
    ['bass', /\b(bass|bassline|bajo)\b/i],
    ['drums', /\b(drums?|drumkit|bater[ií]a|kick|snare|hi-?hat|hats?|clap|toms?)\b/i],
    ['melody', /\b(melody|lead|keys?|piano|chords?|arp(?:eggio)?|melod[ií]a)\b/i],
    ['voice', /\b(voice|vocal|vox|voz)\b/i],
    ['fx', /\b(fx|effects?|texture|ambience|atmosphere|noise)\b/i],
];
const CHANGE_PATTERNS: ReadonlyArray<[GardenChangeKind, RegExp]> = [
    ['more_bite', /\b(bite|biting|edg(?:e|y)|aggress(?:ive|ion)?|snarl(?:y)?|grit(?:ty)?|sharp(?:er)?|attack)\b/i],
    ['brighter', /\b(bright(?:er)?|open(?:er)?|air(?:y)?|shimmer(?:ing)?|shine|sparkle)\b/i],
    ['darker', /\b(dark(?:er)?|mood(?:y|ier)|smok(?:y|ier)|dull(?:er)?|deep(?:er)?)\b/i],
    ['warmer', /\b(warm(?:er)?|round(?:er)?|soft(?:er)?|wool(?:y)?)\b/i],
    ['growl', /\b(growl(?:ing|y)?|snarl(?:ing)?|grit(?:ty)?|distort(?:ed)?|fuzz(?:y)?)\b/i],
    ['clean', /\b(clean(?:er)?|clear(?:er)?|tight(?:er)?|reduce|tame|polish(?:ed)?)\b/i],
];

export function gardenChangeKind(prompt: string): GardenChangeKind {
    for (const [kind, pattern] of CHANGE_PATTERNS) if (pattern.test(prompt)) return kind;
    return 'custom';
}

export function gardenTracksInPrompt(prompt: string): StudioTrack[] {
    return [...new Set(TRACK_PATTERNS.filter(([, pattern]) => pattern.test(prompt)).map(([id]) => id))];
}

export function gardenDrumVoiceInPrompt(prompt: string): string | undefined {
    const match = prompt.match(/\b(kick|snare|hi-?hat|hats?|clap|toms?)\b/i);
    return match ? match[1].toLowerCase().replace(/^hi-?hat$/, 'hat').replace(/^hats$/, 'hat').replace(/^toms$/, 'tom') : undefined;
}

export type GardenVariationRequestBuild =
    | { ok: true; request: GardenVariationRequest }
    | { ok: false; code: 'invalid_garden_prompt' | 'ambiguous_target' | 'target_mismatch' | 'revision_conflict' | 'garden_unavailable'; message: string };

/**
 * Deterministic user text -> the shared versioned request. The same prompt and
 * live snapshot always produce the same request; no model, playback or Apply.
 */
export function buildGardenVariationRequest(input: {
    prompt: string;
    snapshot: GardenLiveSnapshot;
    requestId?: string;
    projectRevision?: number;
    plantRevision?: number;
    trackId?: StudioTrack;
    drumVoice?: string;
}): GardenVariationRequestBuild {
    const prompt = input.prompt.trim();
    if (!prompt) return { ok: false, code: 'invalid_garden_prompt', message: 'Describe the change you want to hear.' };
    if (input.projectRevision !== undefined && input.projectRevision !== input.snapshot.projectRevision) {
        return { ok: false, code: 'revision_conflict', message: `The Studio project is at revision ${input.snapshot.projectRevision}; read it again before growing.` };
    }
    if (input.plantRevision !== undefined && input.plantRevision !== input.snapshot.plantRevision) {
        return { ok: false, code: 'revision_conflict', message: `The Grow plant is at revision ${input.snapshot.plantRevision}; read it again before growing.` };
    }
    const tracks = gardenTracksInPrompt(prompt);
    if (tracks.length > 1) return { ok: false, code: 'ambiguous_target', message: `The request names more than one track (${tracks.join(', ')}). Name one target track or drum voice.` };
    const requestedTrack = input.trackId ?? tracks[0];
    if (requestedTrack && requestedTrack !== input.snapshot.target.trackId) {
        return { ok: false, code: 'target_mismatch', message: `The paired plant targets ${input.snapshot.target.trackId}; inspect or select that target before growing ${requestedTrack}.` };
    }
    const requestedVoice = input.drumVoice ?? gardenDrumVoiceInPrompt(prompt);
    if (requestedVoice && input.snapshot.target.trackId !== 'drums') {
        return { ok: false, code: 'target_mismatch', message: 'A drum voice can only be paired with the drum track.' };
    }
    if (requestedVoice && input.snapshot.target.drumVoice && requestedVoice !== input.snapshot.target.drumVoice) {
        return { ok: false, code: 'target_mismatch', message: `The paired drum voice is ${input.snapshot.target.drumVoice}, not ${requestedVoice}.` };
    }
    return {
        ok: true,
        request: {
            version: 1,
            roomId: input.snapshot.roomId,
            requestId: input.requestId ?? globalThis.crypto.randomUUID(),
            projectRevision: input.snapshot.projectRevision,
            plantRevision: input.snapshot.plantRevision,
            target: { ...input.snapshot.target, ...(requestedVoice ? { drumVoice: requestedVoice } : {}) },
            intent: prompt,
        },
    };
}

export type GardenPairingViewState = 'pending' | 'ready' | 'duplicate' | 'stale' | 'disconnected' | 'idle';

/** Suggested plain-language status/action copy. WorkBuddy owns final labels and placement. */
export const GARDEN_PAIRING_COPY: Record<GardenPairingViewState, { status: string; action: string; signal: 'none' | 'selection' | 'playback' }> = {
    pending: {
        status: 'Growing three variations…',
        action: 'Keep the current plant visible. Nothing is selected or playing until you choose.',
        signal: 'none',
    },
    ready: {
        status: 'Three variations ready',
        action: 'Compare Original, A, B and C. Selecting a slot does not start sound.',
        signal: 'selection',
    },
    duplicate: {
        status: 'Same family of three',
        action: 'The request ID already returned this family; the selected slot stays put.',
        signal: 'selection',
    },
    stale: {
        status: 'Track changed. Grow again.',
        action: 'Request a fresh family from the current seed. Your current sound stays as it is.',
        signal: 'none',
    },
    disconnected: {
        status: 'IDE disconnected',
        action: 'Reconnect to keep comparing. Local auditions remain available.',
        signal: 'none',
    },
    idle: {
        status: 'Grow ready',
        action: 'Ask for three variations or play a branch. The plant stays silent until you play.',
        signal: 'none',
    },
};

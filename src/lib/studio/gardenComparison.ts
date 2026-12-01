import { z } from 'zod';
import type { InstrumentType } from '@/types/sonic';

/** Wire version 1 of live Grow. A legacy garden_plan_patch recipe is a different object. */
export const GARDEN_COMPARE_SLOTS = ['Original', 'A', 'B', 'C'] as const;
export type GardenSlot = typeof GARDEN_COMPARE_SLOTS[number];
export const gardenTargetSchema = z.strictObject({
    trackId: z.enum(['drums', 'bass', 'melody', 'voice', 'fx']),
    drumVoice: z.string().regex(/^[a-zA-Z0-9_-]+$/).max(96).optional(),
}).refine(target => !target.drumVoice || target.trackId === 'drums', 'A sample target belongs to the drum track.');
export type GardenTarget = z.infer<typeof gardenTargetSchema>;

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const identity = z.string().min(1).max(128);
export const gardenPatchControlsSchema = z.strictObject({
    tuningCents: z.number().min(-600).max(600).optional(),
    atonality: z.number().min(0).max(1).optional(),
    effect: z.number().min(0).max(1).optional(),
    releaseSeconds: z.number().min(0.02).max(4).optional(),
    volumeDb: z.number().min(-60).max(6).optional(),
});
export const gardenControlPointSchema = z.strictObject({
    seed: identity, branch: z.number().int().min(0).max(11), growth: z.number().min(0).max(1),
});
export const gardenOriginalControlsSchema = z.strictObject({
    roomId: identity, projectRevision: revision, plantRevision: revision, target: gardenTargetSchema,
    controls: gardenPatchControlsSchema, controlPoint: gardenControlPointSchema,
});
export type GardenOriginalControlsRequest = z.infer<typeof gardenOriginalControlsSchema>;
export const gardenTimbreSchema = z.strictObject({
    synth: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
    cutoffHz: z.number().min(20).max(20000),
    resonance: z.number().min(0).max(32),
    attack: z.number().min(0).max(10),
    decay: z.number().min(0).max(10),
    controls: gardenPatchControlsSchema.optional(),
    controlPoint: gardenControlPointSchema.optional(),
});
export type GardenTimbre = z.infer<typeof gardenTimbreSchema>;

export const gardenVariationRequestSchema = z.strictObject({
    version: z.literal(1), roomId: identity, requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    projectRevision: revision, plantRevision: revision, target: gardenTargetSchema,
    intent: z.string().trim().min(1).max(512),
});
export type GardenVariationRequest = z.infer<typeof gardenVariationRequestSchema>;
export interface GardenCandidate {
    id: string;
    timbre: GardenTimbre;
}
export type GardenCandidates = Record<Exclude<GardenSlot, 'Original'>, GardenCandidate>;

export interface GardenPlantSnapshot {
    seed: string;
    depth: 'gentle' | 'wild' | 'chaos';
    sounding: boolean;
    plantRevision: number;
    target: GardenTarget;
    /** C = 0, C# = 1, ... B = 11. Each stored growth is in [0, 1]. */
    selectedBranch: number;
    growth: readonly number[];
    selectedSlot: GardenSlot;
    candidates: GardenCandidates | null;
}
export type GardenComparisonSnapshot = GardenPlantSnapshot & {version: 1; roomId: string; projectRevision: number};
export type GardenVariationReceipt =
    | {status: 'ready'; requestId: string; roomId: string; projectRevision: number; plantRevision: number;
        candidateIds: Record<'A' | 'B' | 'C', string>}
    | {status: 'rejected'; requestId: string; reason: 'invalid_request' | 'wrong_room' | 'stale' | 'wrong_target' | 'unavailable' | 'id_conflict'};

export interface GardenPhraseEvent {
    /** Strudel cycles from the beginning of the frozen take, with silent gaps preserved. */
    onset: number;
    duration: number;
    note?: string | number;
    sound?: string;
    sampleIndex?: number;
    gain: number;
    velocity: number;
    /** Local, resolved audio controls for this particular onset. Never carries code or device routing. */
    controls?: Readonly<Record<string, number | string>>;
}
export interface GardenPhrase {
    source: 'track' | 'capture';
    trackId: InstrumentType;
    bpm: number;
    cycles: number;
    events: readonly GardenPhraseEvent[];
}
export type GardenAuditionSource =
    | {kind: 'phrase'; phrase: GardenPhrase}
    | {kind: 'reference'; note: string}
    | {kind: 'reference'; hit: string};

export type GardenApplyRequest = Pick<GardenVariationRequest, 'roomId' | 'projectRevision' | 'plantRevision' | 'target'>
    & { slot: Exclude<GardenSlot, 'Original'>; candidateId: string };
export type GardenApplyResult =
    | {status: 'applied'; projectRevision: number}
    | {status: 'review'; reason: string; draft?: {originalSource: string; referenceSource: string}}
    | {status: 'stale' | 'unavailable'; reason: string};

/** Registered by the mounted instrument. Both actions are synchronous, local and silent. */
export interface GardenInstrumentPort {
    inspect(): GardenPlantSnapshot;
    grow(request: GardenVariationRequest): GardenCandidates;
}

/** Shell-owned context consumed by Garden and the paired browser adapter. */
export interface GardenComparisonPort {
    registerInstrument(instrument: GardenInstrumentPort): () => void;
    inspect(): GardenComparisonSnapshot | null;
    requestVariations(request: unknown): GardenVariationReceipt;
    auditionSource(target: GardenTarget): GardenAuditionSource;
    capture(target: GardenTarget, signal: AbortSignal): Promise<GardenPhrase | null>;
    apply(request: GardenApplyRequest): GardenApplyResult;
    applyOriginalControls?(request: GardenOriginalControlsRequest): GardenApplyResult;
}

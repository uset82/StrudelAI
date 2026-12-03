import { z } from 'zod';
import { getFactoryPresets } from '../ssnn/presets';
import { ssnnGeneEditSchema, ssnnGenePatchSchema } from './ssnnGeneContract';
import { ssnnMatchIdSchema, ssnnMatchOptionsSchema, ssnnMatchSnapshotSchema, type StudioSsnnMatchSnapshot } from './ssnnMatchBridge';
import type { SSNNPreset, SSNNState } from '../../types/ssnn';

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const factoryId = z.literal([1, 2, 3]);
const unit = z.number().min(0).max(1);
const gain = z.number().min(0).max(1.5);
const engine = z.enum(['pulse', 'modal', 'synaptic', 'granular', 'fm', 'comb', 'tape', 'arpeg']);
const column = z.strictObject({
    activeEngine: engine, gain, pan: z.number().min(-1).max(1), gainMod: z.boolean(), pitchMod: z.boolean(),
});
const columns = z.array(column).length(4);
const parameters = { morph: unit, bernoulli: unit, decay: unit, wetDry: unit, mgain: gain };
// Only sound-shaping controls: neither a preset edit nor its preview can
// select devices, turn on spectrum listening, or allocate an audio engine.
const engineParameters = {
    tau: z.number().min(0.5).max(10), spectralShift: z.number().int().min(0).max(10),
    qntRnd: z.number().int().min(0).max(100), reson: z.number().min(0.01).max(1),
    modDepth: unit, cfGain: z.number().min(0).max(2), decayFact: z.number().min(0.01).max(1),
};

export const ssnnPresetInputSchema = z.strictObject({
    presetId: factoryId,
    baseRevision: revision,
    overrides: z.strictObject({ ...parameters, ...engineParameters, columns }).partial().optional(),
});
const factoryPresetPlanSchema = ssnnPresetInputSchema.extend({ version: z.literal(1) });
const columnNumber = z.number().int().min(1).max(4);
const ssnnMatchOperation = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('match-start'), referenceId: ssnnMatchIdSchema, options: ssnnMatchOptionsSchema.optional() }),
    z.strictObject({ kind: z.literal('match-cancel'), referenceId: ssnnMatchIdSchema }),
]);
export const ssnnGeneInputSchema = z.strictObject({
    baseRevision: revision,
    operation: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('set-genes'), column: columnNumber, patch: ssnnGenePatchSchema }),
        z.strictObject({ kind: z.literal('edit-genes'), column: columnNumber, changes: ssnnGeneEditSchema }),
        z.strictObject({ kind: z.literal('use-candidate'), column: columnNumber, referenceId: ssnnMatchIdSchema, candidateId: ssnnMatchIdSchema }),
        ssnnMatchOperation,
    ]),
});
const ssnnGenePlanSchema = ssnnGeneInputSchema.extend({ version: z.literal(2) });
export const ssnnPresetPlanSchema = z.discriminatedUnion('version', [factoryPresetPlanSchema, ssnnGenePlanSchema]);
export type StudioSsnnPresetPlan = z.infer<typeof ssnnPresetPlanSchema>;
type StudioSsnnMatchPlan = { version: 2; baseRevision: number; operation: z.infer<typeof ssnnMatchOperation> };

/** Only preset settings, never runtime enablement, FFT listening or device state. */
export const ssnnSnapshotSchema = z.strictObject({
    revision,
    presetId: z.number().int().min(1).max(12),
    name: z.string().max(120),
    engines: z.array(engine).max(8),
    columns: z.array(column.extend({ genePatch: ssnnGenePatchSchema.optional() })).length(4),
    match: ssnnMatchSnapshotSchema.optional(),
    ...parameters,
});
export type StudioSsnnSnapshot = z.infer<typeof ssnnSnapshotSchema>;

export function getSsnnSnapshot(state: SSNNState, revision: number): StudioSsnnSnapshot | undefined {
    const result = ssnnSnapshotSchema.safeParse({
        revision, presetId: state.activePreset, name: state.presetName,
        engines: state.activeEngines, columns: state.columns,
        morph: state.morph, bernoulli: state.bernoulli, decay: state.decay, wetDry: state.wetDry, mgain: state.mgain,
    });
    return result.success ? result.data : undefined;
}

export function listStudioSsnnPresets() {
    return getFactoryPresets().filter(({ id }) => factoryId.safeParse(id).success)
        .map(({ id, name }) => ({ id, name }));
}

type Failure = { ok: false; message: string };
type PresetResult = { ok: true; plan: z.infer<typeof factoryPresetPlanSchema>; preset: SSNNPreset } | Failure;
export type StudioSsnnReview = { kind: 'preset'; plan: StudioSsnnPresetPlan; preset: SSNNPreset }
    | { kind: 'match'; plan: StudioSsnnMatchPlan };

/** Builds an independent copy for a browser review. Does not invoke SSNN or read saved presets. */
export function buildStudioSsnnPreset(raw: unknown): PresetResult {
    const result = factoryPresetPlanSchema.safeParse(raw);
    if (!result.success) return { ok: false, message: 'Use a version 1 SSNN preset plan with a factory preset ID, a revision, and bounded sound parameters.' };
    const plan = result.data;
    const factory = getFactoryPresets().find(({ id }) => id === plan.presetId);
    if (!factory) return { ok: false, message: 'That SSNN factory preset is unavailable.' };
    const state = { ...structuredClone(factory.state), ...structuredClone(plan.overrides ?? {}) };
    if (plan.overrides?.columns) {
        // An explicit column route needs an enabled engine to make sound.
        state.activeEngines = [...new Set([...state.activeEngines, ...state.columns.map(({ activeEngine }) => activeEngine)])];
    }
    return {
        ok: true, plan,
        preset: { id: factory.id, name: factory.name, state: {
            ...state,
            // These browser-local consent flags are never taken from a plan or factory snapshot.
            isEnabled: false, specListen: false,
        } },
    };
}

/** Resolve a v2 proposal against the current synth and browser-selected clip, without changing either. */
export function buildStudioSsnnReview(raw: unknown, current: SSNNState, match?: StudioSsnnMatchSnapshot):
    (StudioSsnnReview & { ok: true }) | Failure {
    const result = ssnnPresetPlanSchema.safeParse(raw);
    if (!result.success) return { ok: false, message: 'Supply a valid SSNN factory preset or version 2 gene plan.' };
    const plan = result.data;
    if (plan.version === 1) {
        const built = buildStudioSsnnPreset(plan);
        return built.ok ? { ...built, kind: 'preset' } : built;
    }
    const operation = plan.operation;
    if ('referenceId' in operation && match?.referenceId !== operation.referenceId) {
        return { ok: false, message: 'The reference changed. Select a sound in SSNN and read the shared settings again.' };
    }
    if (operation.kind === 'match-start' || operation.kind === 'match-cancel') {
        if ((operation.kind === 'match-start') === (match?.status === 'running')) {
            return { ok: false, message: 'The SSNN match status changed. Read the current status again.' };
        }
        return { ok: true, kind: 'match', plan: { ...plan, operation } };
    }
    const { activePreset, presetName, ...state } = structuredClone(current);
    const target = state.columns[operation.column - 1];
    if (!target) return { ok: false, message: 'Choose an available SSNN column.' };
    if (operation.kind === 'set-genes') {
        target.genePatch = operation.patch;
    } else if (operation.kind === 'edit-genes') {
        if (!target.genePatch) return { ok: false, message: 'Place a gene patch on this column before editing its genes.' };
        target.genePatch = { ...target.genePatch, genes: { ...target.genePatch.genes, ...operation.changes } };
    } else {
        const candidate = match?.candidates?.find(({ id }) => id === operation.candidateId);
        if (!candidate) return { ok: false, message: 'That match candidate is unavailable. Read the current candidates and try again.' };
        target.genePatch = candidate.patch;
    }
    return {
        ok: true, kind: 'preset', plan,
        preset: { id: activePreset, name: presetName, state: { ...state, isEnabled: false, specListen: false } },
    };
}

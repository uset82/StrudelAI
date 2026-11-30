import { z } from 'zod';
import { getFactoryPresets } from '../ssnn/presets';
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
export const ssnnPresetPlanSchema = ssnnPresetInputSchema.extend({ version: z.literal(1) });
export type StudioSsnnPresetPlan = z.infer<typeof ssnnPresetPlanSchema>;

/** Only preset settings, never runtime enablement, FFT listening or device state. */
export const ssnnSnapshotSchema = z.strictObject({
    revision,
    presetId: z.number().int().min(1).max(12),
    name: z.string().max(120),
    engines: z.array(engine).max(8),
    columns,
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

type PresetResult = { ok: true; plan: StudioSsnnPresetPlan; preset: SSNNPreset } | { ok: false; message: string };

/** Builds an independent copy for a browser review. Does not invoke SSNN or read saved presets. */
export function buildStudioSsnnPreset(raw: unknown): PresetResult {
    const result = ssnnPresetPlanSchema.safeParse(raw);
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

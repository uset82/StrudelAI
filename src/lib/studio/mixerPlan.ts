import { z } from 'zod';
import type { InstrumentType, SonicSessionState, TrackState } from '../../types/sonic';

const trackId = z.enum(['drums', 'bass', 'melody', 'voice', 'fx']);
const effect = z.enum(['lpf', 'reverb', 'delay', 'distortion', 'speed', 'pitch']);
const unit = z.number().min(0).max(1);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const bpm = z.number().min(40).max(240);
const operationSchema = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('set_tempo'), bpm: bpm.int() }),
    z.strictObject({ type: z.literal('set_gain'), trackId, gain: unit }),
    z.strictObject({ type: z.literal('set_mute'), trackId, muted: z.boolean() }),
    z.strictObject({ type: z.literal('set_solo'), trackId, solo: z.boolean() }),
    z.strictObject({ type: z.literal('set_fx'), trackId, effect, value: unit }),
]);
export type StudioMixerOperation = z.infer<typeof operationSchema>;
export const mixerPlanInputSchema = z.strictObject({
    baseRevision: revision,
    operations: z.array(operationSchema).min(1).max(12),
});
export const mixerPlanSchema = mixerPlanInputSchema.extend({ version: z.literal(1) });
export type StudioMixerPlan = z.infer<typeof mixerPlanSchema>;

const fxSchema = z.strictObject({ lpf: unit, reverb: unit, delay: unit, distortion: unit, speed: unit, pitch: unit });
const trackSnapshot = z.strictObject({
    // Legacy projects can carry gain up to 1.5. Report it rather than hiding a
    // live setting; plans can only propose a gain between 0 and 1.
    gain: z.number().min(0).max(1.5), muted: z.boolean(), solo: z.boolean(), fx: fxSchema,
});
export const mixerSnapshotSchema = z.strictObject({
    revision, bpm,
    tracks: z.strictObject({ drums: trackSnapshot, bass: trackSnapshot, melody: trackSnapshot, voice: trackSnapshot, fx: trackSnapshot }),
});
export type StudioMixerSnapshot = z.infer<typeof mixerSnapshotSchema>;

const bypass = { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } as const;

export function getMixerSnapshot(state: SonicSessionState, revision: number): StudioMixerSnapshot | undefined {
    const projectTrack = ({ volume, muted, solo, fx }: TrackState) => ({
        gain: volume, muted, solo: solo ?? false,
        fx: {
            lpf: fx?.lpf ?? bypass.lpf, reverb: fx?.reverb ?? bypass.reverb, delay: fx?.delay ?? bypass.delay,
            distortion: fx?.distortion ?? bypass.distortion, speed: fx?.speed ?? bypass.speed, pitch: fx?.pitch ?? bypass.pitch,
        },
    });
    const { drums, bass, melody, voice, fx } = state.tracks;
    const checked = mixerSnapshotSchema.safeParse({
        revision, bpm: state.bpm,
        tracks: { drums: projectTrack(drums), bass: projectTrack(bass), melody: projectTrack(melody), voice: projectTrack(voice), fx: projectTrack(fx) },
    });
    return checked.success ? checked.data : undefined;
}

/** Apply already-validated settings only. Does not start transport or change patterns. */
export function applyStudioMixerOperations(state: SonicSessionState, operations: readonly StudioMixerOperation[]): SonicSessionState {
    let bpm = state.bpm;
    let nextTracks: SonicSessionState['tracks'] | undefined;
    const update = (id: InstrumentType, track: TrackState) => {
        nextTracks ??= { ...state.tracks };
        nextTracks[id] = track;
    };
    for (const operation of operations) {
        if (operation.type === 'set_tempo') {
            bpm = operation.bpm;
            continue;
        }
        const id = operation.trackId;
        const track = (nextTracks ?? state.tracks)[id];
        switch (operation.type) {
            case 'set_gain':
                if (track.volume !== operation.gain) update(id, { ...track, volume: operation.gain });
                break;
            case 'set_mute':
                if (track.muted !== operation.muted) update(id, { ...track, muted: operation.muted });
                break;
            case 'set_solo':
                if ((track.solo ?? false) !== operation.solo) update(id, { ...track, solo: operation.solo });
                break;
            case 'set_fx': {
                const knob = operation.effect;
                if ((track.fx?.[knob] ?? bypass[knob]) !== operation.value) {
                    update(id, { ...track, fx: { ...track.fx, [knob]: operation.value } });
                }
                break;
            }
        }
    }
    if (!nextTracks && bpm === state.bpm) return state;
    return { ...state, bpm, tracks: nextTracks ?? state.tracks };
}

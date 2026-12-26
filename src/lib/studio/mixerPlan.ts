import { z } from 'zod';
import type { InstrumentType, SonicSessionState, TrackState } from '../../types/sonic';
import { CODE_CHANNELS, isMixValue, MIX_CONTROLS } from './stripControls';

const trackId = z.enum(['drums', 'bass', 'melody', 'voice', 'fx']);
const effect = z.enum(['lpf', 'reverb', 'delay', 'distortion', 'speed', 'pitch']);
const unit = z.number().min(0).max(1);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const bpm = z.number().min(40).max(240);
const scaleModes = ['major', 'minor', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'locrian',
    'ionian', 'aeolian', 'major pentatonic', 'minor pentatonic', 'harmonic minor', 'melodic minor', 'chromatic', 'blues', 'whole tone'] as const;
// Case-insensitive spelling without regex flags, so the same bounds appear in MCP/JSON Schema.
const modePattern = scaleModes.map(mode => mode.replace(/[a-z]/g, char => `[${char}${char.toUpperCase()}]`)).join('|');
const scalePattern = new RegExp(`^([A-Ga-g])([#bB♯♭]?)(?: |:)(${modePattern})$(?![\\s\\S])`);
const studioScaleSchema = z.string().max(32).regex(scalePattern);
const operationSchema = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('set_tempo'), bpm: bpm.int() }),
    z.strictObject({ type: z.literal('set_scale'), scale: studioScaleSchema }),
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
const dbfs = z.number().min(-120); // post-effects float PCM can legitimately exceed 0 dBFS
const level = z.strictObject({ peakDbfs: dbfs, rmsDbfs: dbfs });
const mixerLevelsSchema = z.strictObject({
    master: level,
    tracks: z.strictObject({ drums: level.optional(), bass: level.optional(), melody: level.optional(), voice: level.optional(), fx: level.optional() }).optional(),
});
const effectiveStrip = z.strictObject({gain: unit, muted: z.boolean(), solo: z.boolean()});
/** The Code mixer's channel strips: every control that was moved away from rest. */
export const channelToneSchema = z.partialRecord(z.enum(CODE_CHANNELS), z.partialRecord(z.enum(MIX_CONTROLS), z.number())
    .refine(strip => MIX_CONTROLS.every(control => strip[control] === undefined || isMixValue(control, strip[control])), 'This control has no such value.'));

export const mixerSnapshotSchema = z.strictObject({
    revision, bpm,
    // Only the paired Code editor knows which of the five strips have routed audio.
    routedTrackIds: z.array(trackId).max(trackId.options.length)
        .refine(ids => new Set(ids).size === ids.length, 'Routed tracks must be unique.').optional(),
    // Older local clients did not send scale; a legacy atonal project may use N/A.
    scale: z.union([studioScaleSchema, z.literal('N/A')]).optional(),
    tracks: z.strictObject({ drums: trackSnapshot, bass: trackSnapshot, melody: trackSnapshot, voice: trackSnapshot, fx: trackSnapshot }),
    // During quantized automation, tracks contains the revisioned settings and effective follows the audio clock.
    effective: z.partialRecord(trackId, effectiveStrip).optional(),
    levels: mixerLevelsSchema.optional(),
    tone: channelToneSchema.optional(),
});
export type StudioMixerSnapshot = z.infer<typeof mixerSnapshotSchema>;

const bypass = { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } as const;

export function normalizeStudioScale(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || raw.length > 32) return;
    const parts = scalePattern.exec(raw.trim());
    if (!parts) return;
    const [, root, accidental, mode] = parts;
    return `${root.toUpperCase()}${accidental.replace('♯', '#').replace(/♭|B/, 'b')} ${mode.toLowerCase()}`;
}

/** Only explicit metadata edits use the draft lane; genre prompts with a key still generate normally. */
export function parseStudioScaleRequest(prompt: string): string | null {
    const match = /^(?:\/scale(?:\s+|$)|(?:please\s+)?(?:set|change)\s+(?:the\s+)?(?:session\s+|global\s+)?(?:scale|key)\s+to\s+|(?:cambia|ajusta|pon)\s+(?:la\s+)?(?:escala|tonalidad)\s+(?:a|en)\s+)([^\r\n]*)$/i.exec(prompt.trim());
    return match ? match[1].replace(/[.!]$/, '').trim() : null;
}

export function getMixerSnapshot(state: SonicSessionState, revision: number): StudioMixerSnapshot | undefined {
    const projectTrack = ({ volume, muted, solo, fx }: TrackState) => ({
        gain: volume, muted, solo: solo ?? false,
        fx: {
            lpf: fx?.lpf ?? bypass.lpf, reverb: fx?.reverb ?? bypass.reverb, delay: fx?.delay ?? bypass.delay,
            distortion: fx?.distortion ?? bypass.distortion, speed: fx?.speed ?? bypass.speed, pitch: fx?.pitch ?? bypass.pitch,
        },
    });
    const { drums, bass, melody, voice, fx } = state.tracks;
    const scale = state.scale === 'N/A' ? state.scale : normalizeStudioScale(state.scale);
    const checked = mixerSnapshotSchema.safeParse({
        revision, bpm: state.bpm, ...(scale ? { scale } : {}),
        tracks: { drums: projectTrack(drums), bass: projectTrack(bass), melody: projectTrack(melody), voice: projectTrack(voice), fx: projectTrack(fx) },
    });
    return checked.success ? checked.data : undefined;
}

/** Apply already-validated settings only. Does not start transport or change patterns. */
export function applyStudioMixerOperations(state: SonicSessionState, operations: readonly StudioMixerOperation[]): SonicSessionState {
    let bpm = state.bpm;
    let scale = state.scale;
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
        if (operation.type === 'set_scale') {
            scale = normalizeStudioScale(operation.scale) ?? scale;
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
    if (!nextTracks && bpm === state.bpm && scale === state.scale) return state;
    return { ...state, bpm, scale, tracks: nextTracks ?? state.tracks };
}

/** Undo settings without rolling back new patterns, transport or arrangement state. */
export function restoreStudioMixerSettings(current: SonicSessionState, previous: SonicSessionState): SonicSessionState {
    let tracks: SonicSessionState['tracks'] | undefined;
    for (const id of trackId.options) {
        const { volume, muted, solo, fx } = previous.tracks[id];
        const now = current.tracks[id];
        if (now.volume === volume && now.muted === muted && now.solo === solo && now.fx === fx) continue;
        tracks ??= { ...current.tracks };
        tracks[id] = { ...now, volume, muted, solo, fx };
    }
    return { ...current, bpm: previous.bpm, scale: previous.scale, tracks: tracks ?? current.tracks };
}

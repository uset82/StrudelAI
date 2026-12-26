import { z } from 'zod';

const frame = z.number().int().nonnegative().max(115_200_000);
const sampleId = z.uuid();
const envelope = z.object({
    from: frame, to: frame, kind: z.enum(['gain', 'fade-in', 'fade-out']),
    gain: z.number().min(0).max(1000),
}).refine(v => v.to > v.from);

export const takeSchema = z.object({
    id: sampleId, sourceId: sampleId, name: z.string().min(1).max(160),
    source: z.enum(['recorded', 'generated', 'imported']), createdAt: z.number().finite(),
    sampleRate: z.number().int().min(8000).max(192000), channels: z.number().int().min(1).max(2),
    frames: frame.positive(), from: frame, to: frame, envelopes: z.array(envelope).max(256),
    revision: z.number().int().nonnegative(),
    speech: z.object({ text: z.string().max(8192), voice: z.string().max(80), speed: z.number().positive().max(4) }).optional(),
}).refine(t => t.to > t.from && t.to <= t.frames && t.frames / t.sampleRate <= 600.01 && t.envelopes.every(e => e.to <= t.frames));
export type VoiceTake = z.infer<typeof takeSchema>;
export type SpeechProvenance = NonNullable<VoiceTake['speech']>;
export type TakeSelection = [number, number] | null;
export type TakeOperation = 'trim' | 'split' | 'fade-in' | 'fade-out' | 'normalize';
export const catalogSchema = z.object({ takes: z.array(takeSchema).max(12), selected: sampleId.nullable() })
    .refine(c => (!c.selected || c.takes.some(t => t.id === c.selected)) && new Set(c.takes.map(t => t.id)).size === c.takes.length);
export type VoiceCatalog = z.infer<typeof catalogSchema>;
export const emptyCatalog = (): VoiceCatalog => ({ takes: [], selected: null });
export const takeDuration = (take: VoiceTake) => (take.to - take.from) / take.sampleRate;

export function editVoiceTake(catalog: VoiceCatalog, op: TakeOperation, selection: TakeSelection, cursor: number, boost = 1): VoiceCatalog {
    const take = catalog.takes.find(t => t.id === catalog.selected);
    if (!take) throw Error('Select a take first.');
    const toFrame = (seconds: number) => Math.min(take.to, Math.max(take.from, take.from + Math.round(seconds * take.sampleRate)));
    const from = selection ? toFrame(selection[0]) : take.from;
    const to = selection ? toFrame(selection[1]) : take.to;
    if (!Number.isFinite(from + to) || to <= from) throw Error('Select an audio range.');
    const revision = take.revision + 1;
    let revised: VoiceTake[] = [];
    if (op === 'split') {
        if (catalog.takes.length >= 12) throw Error('A split needs one free take slot.');
        const at = toFrame(cursor);
        if (!Number.isFinite(at) || at <= take.from || at >= take.to) throw Error('Put the cursor inside the take to split it.');
        revised = [{ ...take, revision, to: at }, { ...take, id: crypto.randomUUID(), name: (take.name.slice(0, 148) + ' (split)'), revision, from: at }];
    } else if (op === 'trim') {
        if (!selection || (from === take.from && to === take.to)) throw Error('Select a shorter range to keep.');
        revised = [{ ...take, revision, from, to }];
    } else {
        if (take.envelopes.length >= 256) throw Error('This take has reached its edit limit.');
        const kind = op === 'normalize' ? 'gain' : op;
        revised = [{ ...take, revision, envelopes: [...take.envelopes, { from, to, kind, gain: Math.min(1000, boost) }] }];
    }
    return { selected: take.id, takes: catalog.takes.flatMap(t => t.id === take.id ? revised : t) };
}

/** Source frame positions survive later trims and splits; neither operation restarts an earlier fade. */
export function renderTakeChannel(source: Float32Array, take: Pick<VoiceTake, 'from' | 'to' | 'envelopes'>) {
    const out = source.slice(take.from, take.to);
    for (const edit of take.envelopes) {
        const start = Math.max(edit.from, take.from);
        const end = Math.min(edit.to, take.to);
        for (let frame = start; frame < end; frame++) {
            const t = (frame - edit.from) / Math.max(1, edit.to - edit.from - 1);
            const gain = edit.kind === 'gain' ? edit.gain : edit.kind === 'fade-in' ? t : 1 - t;
            out[frame - take.from] *= gain;
        }
    }
    return out;
}

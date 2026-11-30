import { z } from 'zod';
import { DJ_GRID_MIN_BPM, DJ_GRID_MAX_BPM } from '../dj/beatgrid';

const deck = z.enum(['A', 'B']);
const seconds = z.number().nonnegative();
const grid = z.strictObject({
    type: z.literal('set_grid'), deck, bpm: z.number().min(DJ_GRID_MIN_BPM).max(DJ_GRID_MAX_BPM).optional(),
    downbeatSec: seconds.optional(),
});
const cue = z.strictObject({ type: z.literal('set_cue'), deck, slot: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), positionSec: seconds.nullable() });
export const djDeckEditInputSchema = z.strictObject({
    edits: z.array(z.discriminatedUnion('type', [grid, cue])).min(1).max(10),
});
const schema = djDeckEditInputSchema.extend({ version: z.literal(1) });
export type DjDeckEditPlan = z.infer<typeof schema>;
type Deck = 'A' | 'B';
export type DjDeckEditState = Record<Deck, {
    assetKey: string | null; durationSec: number; bpm: number | null; downbeatSec: number | null; cues: (number | null)[];
}>;
type Rejected = { ok: false; message: string };
const reject = (message: string): Rejected => ({ ok: false, message });

/** A portable intent contains no media reference, device path or playback command. */
export function buildDjDeckEditPlan(raw: unknown): { ok: true; plan: DjDeckEditPlan } | Rejected {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return reject('Use one to ten grid or hotcue edits, decks A/B, and hotcue slots 1–4.');
    const seen = new Set<string>();
    for (const edit of parsed.data.edits) {
        if (edit.type === 'set_grid' && edit.bpm === undefined && edit.downbeatSec === undefined) return reject('Set a BPM or a first downbeat.');
        const target = edit.deck + (edit.type === 'set_grid' ? ':grid' : ':cue:' + edit.slot);
        if (seen.has(target)) return reject('Each grid or hotcue slot may appear only once per plan.');
        seen.add(target);
    }
    return { ok: true, plan: parsed.data };
}

/** Resolve against local media only, without touching audio or the provided deck state. */
export function previewDjDeckEdits(raw: unknown, state: DjDeckEditState): { ok: true; after: DjDeckEditState; changed: Deck[] } | Rejected {
    const result = buildDjDeckEditPlan(raw);
    if (!result.ok) return result;
    const next = { A: { ...state.A, cues: [...state.A.cues] }, B: { ...state.B, cues: [...state.B.cues] } };
    const changed = new Set<Deck>();
    for (const edit of result.plan.edits) {
        const current = next[edit.deck];
        if (!current.assetKey || !Number.isFinite(current.durationSec) || current.durationSec <= 0 || current.cues.length !== 4)
            return reject(`Load a recording on deck ${edit.deck} before reviewing this edit.`);
        const pos = edit.type === 'set_grid' ? edit.downbeatSec : edit.positionSec;
        if (pos != null && pos >= current.durationSec) return reject(`Position is outside the recording on deck ${edit.deck}.`);
        if (edit.type === 'set_grid') {
            if (current.assetKey === next[edit.deck === 'A' ? 'B' : 'A'].assetKey) return reject('These decks share one recording grid. Load distinct recordings before editing a shared grid.');
            if ((edit.bpm !== undefined && edit.bpm !== current.bpm) || (edit.downbeatSec !== undefined && edit.downbeatSec !== current.downbeatSec)) changed.add(edit.deck);
            current.bpm = edit.bpm ?? current.bpm; current.downbeatSec = edit.downbeatSec ?? current.downbeatSec;
        } else {
            if (current.cues[edit.slot - 1] !== edit.positionSec) changed.add(edit.deck);
            current.cues[edit.slot - 1] = edit.positionSec;
        }
    }
    return { ok: true, after: next, changed: [...changed] };
}

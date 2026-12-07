import { z } from 'zod';

const unit = z.number().min(0).max(1);
const deck = z.enum(['A', 'B']);
const bar = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const controls = { low: unit, mid: unit, high: unit, filter: unit, echo: unit, fader: unit };
const deckState = z.strictObject({
    playing: z.boolean(), bpm: z.number().positive().nullable(), bar: bar.nullable(), ...controls,
});
export const deckSnapshotSchema = z.strictObject({
    decks: z.strictObject({ A: deckState, B: deckState }), crossfader: unit,
    bpm: z.number().positive().nullable(), bar: bar.nullable(), audioUnlocked: z.boolean(),
    recording: z.boolean(), section: z.string().max(64),
    nextArmed: z.strictObject({ requestId: id.nullable(), targetBar: bar }).nullable(),
});
export const deckCommandSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('play'), deck }),
    z.strictObject({ action: z.literal('pause'), deck }),
    z.strictObject({ action: z.literal('crossfader'), value: unit }),
    z.strictObject({ action: z.literal('mix'), deck,
        low: unit.optional(), mid: unit.optional(), high: unit.optional(), filter: unit.optional(),
        echo: unit.optional(), fader: unit.optional() }).refine(
        value => Object.keys(controls).some(key => Object.hasOwn(value, key)), 'Select a deck control.'),
    z.strictObject({ action: z.literal('transition'), from: deck, bars: z.union([z.literal(4), z.literal(8), z.literal(16)]),
        style: z.enum(['smooth_blend', 'bass_swap', 'filter_sweep', 'echo_out']) }),
]);
export const deckReceiptSchema = z.strictObject({
    requestId: id, status: z.enum(['armed', 'applied', 'expired', 'rejected']),
    targetBar: bar.optional(), actualBar: bar.optional(), reason: z.string().max(250).optional(),
});
export type DeckReceipt = z.infer<typeof deckReceiptSchema>;
export type DeckCommand = z.infer<typeof deckCommandSchema>;
export type DeckDelivery = { requestId: string; command: DeckCommand; expiresAt: number };
export type DeckRequestReceipt = Omit<DeckReceipt, 'status'> & { status: DeckReceipt['status'] | 'pending' };
export type StoredDeckRequest = DeckDelivery & { delivered: boolean; receipt: DeckRequestReceipt };
export const storedDeckRequestSchema = z.strictObject({
    requestId: id, command: deckCommandSchema, expiresAt: z.number().int().nonnegative(), delivered: z.boolean(),
    receipt: deckReceiptSchema.extend({ status: z.enum(['pending', 'armed', 'applied', 'expired', 'rejected']) }),
});

export function deckStatus(entry: StoredDeckRequest, now: number): DeckRequestReceipt {
    return entry.receipt.status === 'pending' && now >= entry.expiresAt
        ? { requestId: entry.requestId, status: 'expired' } : entry.receipt;
}

/** A confirmed audio-clock move can finish after the delivery deadline. */
export function syncDeckRequests(entries: Record<string, StoredDeckRequest>, ack: DeckReceipt | undefined, now: number): DeckDelivery | undefined {
    if (ack && Object.hasOwn(entries, ack.requestId)) {
        const entry = entries[ack.requestId];
        if (entry.delivered && (entry.receipt.status === 'pending' || entry.receipt.status === 'armed')) entry.receipt = ack;
    }
    const next = Object.values(entries).find(entry => deckStatus(entry, now).status === 'pending');
    if (next) {
        next.delivered = true;
        return { requestId: next.requestId, command: next.command, expiresAt: next.expiresAt };
    }
}

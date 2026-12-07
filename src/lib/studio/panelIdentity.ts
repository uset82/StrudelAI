import { z } from 'zod';
import { studioViewSchema } from './viewLink';

export const studioPanelSchema = z.strictObject({
    id: z.string().regex(/^[A-F0-9]{10}$/),
    room: z.string().max(160),
    draft: z.string().max(160),
    view: studioViewSchema,
    audioUnlocked: z.boolean(),
});
export type StudioPanel = z.infer<typeof studioPanelSchema>;

/** A display label only. A new tab (including a duplicated tab) starts a fresh pairing. */
export function newStudioPanelId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(5)), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

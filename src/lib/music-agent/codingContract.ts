import { z } from 'zod';
import type { TrackMap } from '../music/genreTemplates';
import { TrackIdSchema } from './types';

export const codingDocumentSchema = z.object({
    documentId: z.string().min(1).max(240),
    revision: z.number().int().nonnegative().safe(),
    sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
    source: z.string().max(32768),
    selection: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).optional(),
}).refine(doc => !doc.selection || (doc.selection.start <= doc.selection.end && doc.selection.end <= doc.source.length),
    'The selection must refer to the supplied source.');

export const codingContextSchema = z.object({
    document: codingDocumentSchema.optional(),
    selectedStem: TrackIdSchema.optional(),
    lastPlaybackError: z.string().max(500).optional(),
    lastRequestError: z.string().max(500).optional(),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(2048) })).max(12),
    pendingDraft: z.object({ source: z.string().max(32768), bpm: z.number().int().min(40).max(240).optional() }).optional(),
    action: z.literal('builtin').optional(),
});

export type CodingDocument = z.infer<typeof codingDocumentSchema>;
export type CodingContext = z.infer<typeof codingContextSchema>;
export type CodingDisposition = 'draft' | 'play';
export const CODING_PROVIDER_TIMEOUT_MS = 12_000;
export type CodingFailureCode = 'timeout' | 'quota' | 'invalid_response' | 'unavailable' | 'not_configured';
export type CodingProposal = {
    type: 'code_proposal'; source: string; thought: string; bpm?: number; author: 'openrouter';
    disposition: CodingDisposition; documentId?: string; baseRevision?: number; sourceHash?: string;
};
export type CodingResponse = CodingProposal
    | { type: 'chat'; message: string; author: 'openrouter' | 'studio'; retry?: true; builtInAvailable?: true; failureCode?: CodingFailureCode }
    | { type: 'update_tracks'; thought: string; bpm: number; tracks: TrackMap;
        author: 'openrouter' | 'builtin'; disposition: CodingDisposition };

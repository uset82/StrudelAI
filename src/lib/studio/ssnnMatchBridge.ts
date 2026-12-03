import { z } from 'zod';
import { ssnnGenePatchSchema, ssnnGeneRootSchema } from './ssnnGeneContract';

export const ssnnMatchIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const ssnnMatchOptionsSchema = z.strictObject({
    mode: z.enum(['auto', 'pitched', 'drum']).optional(),
    rootHz: ssnnGeneRootSchema.optional(),
});

export const ssnnMatchSnapshotSchema = z.strictObject({
    referenceId: ssnnMatchIdSchema,
    status: z.enum(['ready', 'running', 'complete', 'cancelled', 'error']),
    evaluated: z.number().int().min(0).max(1_000_000).optional(),
    candidates: z.array(z.strictObject({
        id: ssnnMatchIdSchema,
        score: z.number().min(0).max(1),
        patch: ssnnGenePatchSchema,
    })).max(8).optional(),
});

export type StudioSsnnMatchSnapshot = z.infer<typeof ssnnMatchSnapshotSchema>;
export type StudioSsnnMatchOptions = z.infer<typeof ssnnMatchOptionsSchema>;

export interface StudioSsnnMatchBrowserPort {
    read(): StudioSsnnMatchSnapshot | undefined;
    start(options: StudioSsnnMatchOptions): boolean;
    cancel(): boolean;
}

let currentPort: StudioSsnnMatchBrowserPort | undefined;

/** The mounted SSNN lab owns the audio. Only these structured controls can cross the bridge. */
export function registerSsnnMatchBrowserPort(port: StudioSsnnMatchBrowserPort): () => void {
    currentPort = port;
    return () => {
        if (currentPort === port) currentPort = undefined;
    };
}

export function readSsnnMatchBrowserSnapshot(): StudioSsnnMatchSnapshot | undefined {
    if (!currentPort) return undefined;
    const checked = ssnnMatchSnapshotSchema.safeParse(currentPort.read());
    return checked.success ? checked.data : undefined;
}

/** The reference may have changed while the request was in the review panel. */
export function runReviewedSsnnMatch(referenceId: string, options: StudioSsnnMatchOptions | null): boolean {
    const current = readSsnnMatchBrowserSnapshot();
    if (!currentPort || current?.referenceId !== referenceId) return false;
    if (options === null) return current.status === 'running' && currentPort.cancel();
    return current.status !== 'running' && currentPort.start(options);
}

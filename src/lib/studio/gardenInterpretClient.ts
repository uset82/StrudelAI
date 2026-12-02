import {
    gardenInterpretationSchema,
    type GardenInterpretRequest, type GardenInterpretation,
} from '@/lib/music-agent/garden/gardenInterpretation';
import { interpretGardenLocally } from '@/lib/music-agent/garden/localGardenInterpreter';

/**
 * Browser client. It calls the server interpreter and falls back to the exact
 * same deterministic local interpretation on network/HTTP/parse failure.
 */
export async function interpretGardenRequest(
    request: GardenInterpretRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<GardenInterpretation> {
    const timeoutMs = Math.max(1, Math.min(30_000, options.timeoutMs ?? 10_000));
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    try {
        const response = await fetch('/api/garden/interpret', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify(request),
        });
        if (!response.ok) return interpretGardenLocally(request, 'http_error');
        const parsed = gardenInterpretationSchema.safeParse(await response.json());
        if (!parsed.success) return interpretGardenLocally(request, 'invalid_output');
        return parsed.data;
    } catch {
        return interpretGardenLocally(request, 'http_error');
    }
}

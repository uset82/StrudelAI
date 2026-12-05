import { z } from 'zod';
import { readJsonBody } from '../hosted/http';
import { parseHostedPairingOriginsEnv, withHostedPairingService } from '../hosted/nextRoute';
import { HostedPairingError, hostedBearerSchema, hostedSessionIdSchema } from '../hosted/types';
import { openConnectionRequest } from './tools';

const approval = z.strictObject({
    connectionRequest: z.string().min(40).max(240).regex(/^[A-Za-z0-9_-]+$/),
    sessionId: hostedSessionIdSchema, ownerToken: hostedBearerSchema,
});

export async function approveStudioRequest(request: Request, env: NodeJS.ProcessEnv = process.env, withService = withHostedPairingService) {
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
    const failure = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers });
    const origin = request.headers.get('Origin');
    const fetchSite = request.headers.get('Sec-Fetch-Site');
    if (!origin || !parseHostedPairingOriginsEnv(env).includes(origin) || (fetchSite && fetchSite !== 'same-origin')) {
        return failure(403, 'invalid_origin', 'Approve this connection in your own studio.');
    }
    try {
        const input = approval.safeParse(await readJsonBody(request, 2048));
        if (!input.success) return failure(400, 'invalid_input', 'Invalid studio approval request.');
        const { connectionRequest, sessionId, ownerToken } = input.data;
        const id = openConnectionRequest(connectionRequest, env);
        return await withService(request, async service => {
            await service.approvePluginPairing(id, origin, { sessionId, ownerToken });
            return Response.json({ approved: true }, { headers });
        });
    } catch (err) {
        if (err instanceof HostedPairingError) return failure(err.status, err.code, err.message);
        return failure(503, 'unavailable', 'Studio approval is currently unavailable.');
    }
}

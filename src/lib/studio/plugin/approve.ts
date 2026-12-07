import { z } from 'zod';
import { readJsonBody } from '../hosted/http';
import { parseHostedPairingOriginsEnv, withHostedPairingService } from '../hosted/nextRoute';
import { HostedPairingError, hostedBearerSchema, hostedSessionIdSchema } from '../hosted/types';
import { openConnectionRequest } from './tools';
import { pairingFeedback } from './pairingFeedback';

const approval = z.strictObject({
    connectionRequest: z.string().min(40).max(240).regex(/^[A-Za-z0-9_-]+$/),
    sessionId: hostedSessionIdSchema, ownerToken: hostedBearerSchema,
    allowDecks: z.boolean().optional(),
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
        const response = await withService(request, async service => {
            await service.approvePluginPairing(id, origin, { sessionId, ownerToken, allowDecks: input.data.allowDecks });
            return Response.json({ approved: true }, { headers });
        });
        return response.status >= 500 ? failure(503, 'unavailable', pairingFeedback.unavailable) : response;
    } catch (err) {
        if (err instanceof HostedPairingError && err.status < 500) {
            if (['unauthorized', 'not_paired', 'already_paired', 'mcp_session_not_found'].includes(err.code)) {
                return failure(err.status, 'request_unusable', pairingFeedback.unusable);
            }
            return failure(err.status, err.code, err.message);
        }
        return failure(503, 'unavailable', pairingFeedback.unavailable);
    }
}

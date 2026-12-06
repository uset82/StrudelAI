import { z } from 'zod';
import type { JWTVerifyGetKey } from 'jose';
import { readJsonBody } from '../hosted/http';
import { withHostedPairingService } from '../hosted/nextRoute';
import { HostedPairingError, HOSTED_PAIRING_DEFAULTS } from '../hosted/types';
import { authenticatePlugin, CONTROL_SCOPE, METADATA_PATH, PluginAccessError, pluginOrigin, sitePrincipal } from './auth';
import { callPluginTool, pluginTools } from './tools';
import { pairingFeedback } from './pairingFeedback';

const rpc = z.object({
    jsonrpc: z.literal('2.0'), method: z.string(), id: z.union([z.string(), z.number().int()]).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
});
const versions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
const about = {
    serverInfo: { name: 'strudelai', version: '1.0.0' }, capabilities: { tools: {} },
    instructions: 'Start with pair_studio. Show the link with its local approval deadline from expiresAt. Ask the musician to authorize it in the Code tab containing their intended draft, then read its current revision before editing. Check edit_status for the browser acknowledgement. Audio plays in the studio. Use Run mix when stopped.',
};
const cache = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Authorization, Origin' };
function json(body: unknown, status = 200, extra?: Record<string, string>) {
    return Response.json(body, { status, headers: { ...cache, ...extra } });
}
function failure(id: unknown, code: number, message: string, status = 200) {
    return json({ jsonrpc: '2.0', id, error: { code, message } }, status);
}

function toolErrorMessage(error: HostedPairingError) {
    if (error.code === 'not_paired') return error.status === 401 ? pairingFeedback.pending : pairingFeedback.unusable;
    if (error.code === 'mcp_session_not_found' || error.code === 'unauthorized') return pairingFeedback.unusable;
    return error.status >= 500 ? pairingFeedback.unavailable : error.message;
}

interface Options {
    env?: NodeJS.ProcessEnv;
    service?: typeof withHostedPairingService;
    verifyKey?: JWTVerifyGetKey;
}

export async function handlePluginRequest(request: Request, surface: 'directory' | 'sites', options: Options = {}): Promise<Response> {
    const env = options.env ?? process.env;
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...cache, Allow: 'POST' } });
    let id: string | number | null = null;
    try {
        if (request.headers.has('Origin') && request.headers.get('Origin') !== pluginOrigin(env)) {
            return failure(null, -32000, 'Origin is not allowed.', 403);
        }
        // The directory transport uses OAuth. The Site route relies on its authenticated dispatch.
        const principal = surface === 'directory'
            ? await authenticatePlugin(request, env, options.verifyKey)
            : sitePrincipal(request, env);
        const parsed = rpc.safeParse(await readJsonBody(request, HOSTED_PAIRING_DEFAULTS.agentBodyLimitBytes));
        if (!parsed.success) return failure(null, -32600, 'Invalid JSON-RPC request.', 400);
        const message = parsed.data;
        id = message.id ?? null;
        if (id === null) {
            if (message.method.startsWith('notifications/')) return new Response(null, { status: 202, headers: cache });
            return failure(null, -32600, 'A request ID is required.', 400);
        }
        const result = (value: unknown) => json({ jsonrpc: '2.0', id, result: value });
        switch (message.method) {
            case 'server/discover': return result({ ...about, supportedVersions: versions });
            case 'initialize': {
                const offered = message.params?.protocolVersion;
                return result({ ...about, protocolVersion: typeof offered === 'string' && versions.includes(offered) ? offered : versions[0] });
            }
            case 'ping': return result({});
            case 'tools/list': return result({ tools: pluginTools });
            case 'tools/call': {
                const name = message.params?.name;
                if (typeof name !== 'string' || !pluginTools.some(tool => tool.name === name)) {
                    return failure(id, -32602, 'Unknown tool.');
                }
                const response = await (options.service ?? withHostedPairingService)(request, async service => {
                    try {
                        const value = await callPluginTool(service, env, principal, name, message.params?.arguments ?? {});
                        return result({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: false });
                    } catch (error) {
                        if (!(error instanceof z.ZodError) && !(error instanceof HostedPairingError)) throw error;
                        const detail = error instanceof z.ZodError
                            ? { code: 'invalid_input', message: 'Check the tool arguments against its schema.' }
                            : { code: error.code, message: toolErrorMessage(error),
                                ...(error.diagnostics ? { diagnostics: error.diagnostics } : {}) };
                        return result({ content: [{ type: 'text', text: JSON.stringify(detail) }], structuredContent: detail, isError: true });
                    }
                });
                return response.status >= 500 ? failure(id, -32603, pairingFeedback.unavailable, response.status) : response;
            }
            default: return failure(id, -32601, 'Method not found.');
        }
    } catch (error) {
        if (error instanceof PluginAccessError) {
            const extra: Record<string, string> = {};
            if (surface === 'directory' && error.status !== 503) {
                extra['WWW-Authenticate'] = 'Bearer resource_metadata="' + pluginOrigin(env) + METADATA_PATH + '", scope="' + CONTROL_SCOPE + '"' +
                    (error.status === 403 ? ', error="insufficient_scope"' : '');
            }
            return json({ error: error.message }, error.status, extra);
        }
        if (error instanceof HostedPairingError) return failure(id, -32700, error.message, error.status);
        return failure(id, -32603, pairingFeedback.unavailable, 503);
    }
}

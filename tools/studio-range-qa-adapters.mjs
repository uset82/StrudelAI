import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resolve } from 'node:path';

// HTTP and hosted MCP exercise the server directly. Stdio instead exercises
// the IDE client as shipped, including its process-local derivation of applied.
const allowedCodes = new Set([
    'range_conflict', 'invalid_draft', 'revision_conflict', 'request_conflict', 'draft_pending',
    'invalid_input', 'invalid_pair_code', 'unauthorized', 'not_paired', 'insufficient_scope',
    'not_found', 'session_limit', 'rate_limited', 'invalid_reply', 'transport_error',
]);
function failure(candidate, httpStatus) {
    const code = allowedCodes.has(candidate) ? candidate : 'invalid_reply';
    return Object.assign(new Error(`Range QA: ${code}`), { code, httpStatus });
}

function publicPairing(payload, mode) {
    // Never use deepEqual(payload, ...) here: a malformed pairing response can contain credentials.
    if (!payload || Object.keys(payload).sort().join(',') !== (mode === 'http' ? 'expiresAt,scopes,sessionId,token' : 'expiresAt,scopes,sessionId') ||
        typeof payload.sessionId !== 'string' || !payload.sessionId || !Number.isFinite(payload.expiresAt) ||
        !Array.isArray(payload.scopes) || [...payload.scopes].sort().join(',') !== 'draft,read' ||
        (mode === 'http' && (typeof payload.token !== 'string' || !payload.token))) throw failure('invalid_reply');
    return { sessionId: payload.sessionId, scopes: [...payload.scopes], expiresAt: payload.expiresAt };
}

export async function createRangeIde(mode, origin) {
    if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
        new URL(origin).origin !== origin) throw new Error('Range QA requires an exact loopback origin.');
    const prefix = origin + '/api/studio/v1';
    if (mode === 'http') {
        let session, token;
        const path = tail => `/sessions/${encodeURIComponent(session)}${tail}`;
        async function request(route, body) {
            let response;
            try {
                response = await fetch(prefix + route, {
                    method: body === undefined ? 'GET' : 'POST', redirect: 'error',
                    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
                });
            } catch { throw failure('transport_error'); }
            const payload = await response.json().catch(() => null);
            if (!response.ok || payload?.ok !== true || !payload.result) throw failure(payload?.error?.code, response.status);
            return payload.result;
        }
        return {
            async redeem(code) {
                const payload = await request('/pair/redeem', { code });
                const metadata = publicPairing(payload, mode);
                session = metadata.sessionId;
                token = payload.token;
                return metadata;
            },
            project: () => request(path('/project')),
            propose: body => request(path('/range-drafts'), body),
            status: id => request(path('/requests/' + encodeURIComponent(id))),
            close: async () => { session = token = undefined; },
        };
    }
    if (!['hosted-mcp', 'stdio-mcp'].includes(mode)) throw new Error('Unsupported range QA transport.');
    const mcpUrl = prefix + '/mcp';
    const client = new Client({ name: 'studio-range-qa', version: '1.0.0' });
    const transport = mode === 'stdio-mcp' ? new StdioClientTransport({
        command: process.execPath,
        args: [resolve(process.env.AETHER_QA_JOINED_CLIENTS_CHECKOUT || '.', 'tools/studio-hosted/mcp-server.mjs'), '--base-url', origin],
        env: {}, stderr: 'ignore',
    }) : new StreamableHTTPClientTransport(new URL(mcpUrl), {
        fetch: (input, init) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url !== mcpUrl) throw failure('transport_error');
            return fetch(input, { ...init, redirect: 'error' });
        },
    });
    try { await client.connect(transport, { signal: AbortSignal.timeout(15_000) }); }
    catch { await client.close().catch(() => {}); throw failure('transport_error'); }
    if (mode === 'stdio-mcp') {
        // Older client checkouts can pair but cannot propose ranges. Fail before pairing.
        try {
            const list = await client.listTools({}, { signal: AbortSignal.timeout(10_000) });
            if (!list.tools.some(tool => tool.name === 'hosted_range_draft_propose')) throw new Error();
        } catch {
            await client.close().catch(() => {});
            throw new Error('Stdio range tool unavailable. Point AETHER_QA_JOINED_CLIENTS_CHECKOUT to a D9 client checkout.');
        }
    }
    async function call(name, args = {}) {
        let reply;
        try { reply = await client.callTool({ name, arguments: args }, undefined, { signal: AbortSignal.timeout(10_000) }); }
        catch (err) { throw failure(err?.code === 404 ? 'not_found' : 'transport_error'); }
        if (reply.isError || !reply.structuredContent) throw failure(reply.structuredContent?.error?.code);
        return reply.structuredContent;
    }
    return {
        redeem: async code => publicPairing(await call('hosted_pair_redeem', { code }), mode),
        project: () => call('hosted_project_read'),
        propose: body => call('hosted_range_draft_propose', body),
        status: requestId => call('hosted_request_status', { requestId }),
        close: () => client.close(),
    };
}

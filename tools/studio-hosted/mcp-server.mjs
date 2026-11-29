#!/usr/bin/env node
// MCP stdio server exposing the hosted Studio API (/api/studio/v1) to IDEs such as
// VS Code and Cursor. Zero runtime dependencies: it implements the MCP stdio
// framing (newline-delimited JSON-RPC 2.0) directly, so
// `node tools/studio-hosted/mcp-server.mjs` is all an IDE needs.
//
// Config: --base-url / --session / --token flags, or STUDIO_HOSTED_BASE_URL,
// STUDIO_HOSTED_SESSION and STUDIO_HOSTED_TOKEN environment variables.

import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { StudioHostedError, StudioHostedHttpClient } from './http-client.mjs';
import { MAX_SOURCE_CHARS, TRACK_IDS } from './contract.mjs';

const SERVER_INFO = { name: 'strudel-studio-hosted', version: '0.1.0' };
const INSTRUCTIONS =
    'Read the hosted Studio project or propose single-track drafts for review. ' +
    'Proposing only stages a draft; there is no applied status on the server. ' +
    'Check application by reading the project revision against the draft baseRevision: ' +
    'pending and staged never mean applied on their own, and rejected and expired never apply.';

const INPUT_SCHEMAS = {
    hosted_project_read: { type: 'object', properties: {}, additionalProperties: false },
    hosted_bass_read: { type: 'object', properties: {}, additionalProperties: false },
    hosted_draft_propose: {
        type: 'object',
        properties: {
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Idempotency key. Retrying the same requestId with the same payload is safe.' },
            trackId: { type: 'string', enum: [...TRACK_IDS] },
            baseRevision: { type: 'integer', minimum: 0, description: 'Project revision the draft was written against. A stale value is rejected with revision_conflict.' },
            source: { type: 'string', maxLength: MAX_SOURCE_CHARS, description: 'Strudel source for the track.' },
        },
        required: ['requestId', 'trackId', 'baseRevision', 'source'],
        additionalProperties: false,
    },
    hosted_request_status: {
        type: 'object',
        properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
        required: ['requestId'],
        additionalProperties: false,
    },
};

const TOOLS = [
    {
        name: 'hosted_project_read',
        title: 'Read the hosted project',
        description: 'Read the hosted session project: revision and the drums, bass, melody, voice and fx track sources. Read-only.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_bass_read',
        title: 'Read the bass track',
        description: 'Read the hosted project revision and the bass track source. Read-only.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_draft_propose',
        title: 'Propose a track draft',
        description: 'Stage a single-track draft for review with requestId, trackId, baseRevision and source. ' +
            'Staging never applies the draft and never starts playback: pending and staged never mean applied on their own. ' +
            'Check application with hosted_request_status or by reading the project revision.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_request_status',
        title: 'Read a draft request status',
        description: 'Read a draft request status and whether it has been applied. The server has no applied status: ' +
            'applied is derived by reading the current project revision against the draft baseRevision. ' +
            'pending and staged never mean applied on their own; rejected and expired never apply.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
];

function toolPayload(error) {
    if (error instanceof StudioHostedError) {
        const { code, message, details } = error;
        return { ok: false, error: { code, message, ...details } };
    }
    return { ok: false, error: { code: 'internal_error', message: error?.message ?? 'Unexpected failure.' } };
}

async function main() {
    const { values } = parseArgs({
        options: {
            'base-url': { type: 'string' },
            session: { type: 'string' },
            token: { type: 'string' },
        },
        strict: false,
    });
    const baseUrl = values['base-url'] || process.env.STUDIO_HOSTED_BASE_URL || undefined;
    const session = values.session || process.env.STUDIO_HOSTED_SESSION || undefined;
    const token = values.token || process.env.STUDIO_HOSTED_TOKEN || undefined;
    const missing = [
        baseUrl ? null : 'STUDIO_HOSTED_BASE_URL (or --base-url)',
        session ? null : 'STUDIO_HOSTED_SESSION (or --session)',
        token ? null : 'STUDIO_HOSTED_TOKEN (or --token)',
    ].filter(Boolean);
    if (missing.length > 0) {
        process.stderr.write(`strudel-studio-hosted MCP is missing required config: ${missing.join(', ')}\n`);
        process.exit(2);
    }

    const client = new StudioHostedHttpClient({ baseUrl, session, token });
    const handlers = {
        hosted_project_read: () => client.getProject(),
        hosted_bass_read: () => client.getBass(),
        hosted_draft_propose: (args) => client.proposeDraft(args ?? {}),
        hosted_request_status: (args) => client.isApplied(args?.requestId),
    };

    const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
    const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
    const replyError = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

    createInterface({ input: process.stdin, terminal: false }).on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch {
            return replyError(null, -32700, 'Invalid JSON.');
        }
        if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
            return message?.id != null ? replyError(message.id, -32600, 'Invalid request.') : undefined;
        }
        // Notifications carry no id and never get a reply.
        if (message.id == null) return undefined;
        switch (message.method) {
            case 'initialize':
                return reply(message.id, {
                    protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
                    capabilities: { tools: {} },
                    serverInfo: SERVER_INFO,
                    instructions: INSTRUCTIONS,
                });
            case 'ping':
                return reply(message.id, {});
            case 'tools/list':
                return reply(message.id, { tools: TOOLS.map(({ name, title, description, annotations }) => ({ name, title, description, inputSchema: INPUT_SCHEMAS[name], annotations })) });
            case 'tools/call': {
                const { name, arguments: args } = message.params ?? {};
                const handler = handlers[name];
                if (!handler) return replyError(message.id, -32602, `Unknown tool: ${name}`);
                void (async () => {
                    try {
                        const result = await handler(args);
                        reply(message.id, {
                            content: [{ type: 'text', text: JSON.stringify(result) }],
                            structuredContent: result,
                            isError: false,
                        });
                    } catch (error) {
                        const payload = toolPayload(error);
                        reply(message.id, {
                            content: [{ type: 'text', text: JSON.stringify(payload) }],
                            structuredContent: payload,
                            isError: true,
                        });
                    }
                })();
                return undefined;
            }
            default:
                return replyError(message.id, -32601, `Method not found: ${message.method}`);
        }
    }).on('close', () => process.exit(0));
}

main().catch((error) => {
    process.stderr.write(`${error?.message ?? 'strudel-studio-hosted MCP failed to start.'}\n`);
    process.exit(2);
});

// Simulated hosted Studio API (/api/studio/v1) for the clients in tools/studio-hosted/.
// This is a development fixture, NOT the real server: it implements the contract
// in memory so HTTP and MCP clients can be tested before the real backend (or its
// Antigravity runtime) is available. The /_mock/control route is a test-only fixture
// and is not part of the contract.
//
// Contract alignment:
// - tracks values are plain text: tracks.bass is a string.
// - statuses: pending, staged, rejected, expired — no applied status. The apply
//   control bumps the project revision; superseded open drafts become expired.
// - errors: unauthorized (401), insufficient_scope (403), request_conflict (409),
//   revision_conflict (409, carries currentRevision).

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
    API_PREFIX,
    DRAFT_STATUSES,
    MAX_SOURCE_CHARS,
    OPEN_STATUSES,
    REQUEST_ID_PATTERN,
    TRACK_IDS,
} from './contract.mjs';

export const DEMO_TOKEN = 'hosted-demo-token';
export const DEMO_READONLY_TOKEN = 'hosted-demo-readonly';
export const DEMO_SESSION = 'demo-session';

const MAX_BODY_BYTES = 1024 * 1024;

const PROJECT_ROUTE = /^\/api\/studio\/v1\/sessions\/([^/]+)\/project$/;
const DRAFTS_ROUTE = /^\/api\/studio\/v1\/sessions\/([^/]+)\/drafts$/;
const REQUEST_ROUTE = /^\/api\/studio\/v1\/sessions\/([^/]+)\/requests\/([^/]+)$/;

export function fixtureTracks() {
    return {
        drums: 's("bd sd")',
        bass: 'note("e2 e2 e2 e2").s("triangle")',
        melody: 'note("g4").s("sine")',
        voice: 'note("c3").s("sawtooth")',
        fx: 's("noise").lpf(800)',
    };
}

function viewRequest(request, revision) {
    return {
        requestId: request.requestId,
        trackId: request.trackId,
        baseRevision: request.baseRevision,
        source: request.source,
        status: request.status,
        revision,
        // Only present when the force_status control injects it; clients must ignore
        // any stray applied field and derive application from the revision instead.
        ...(request.strayApplied !== undefined ? { applied: request.strayApplied } : {}),
        ...(request.replay ? { replay: true } : {}),
    };
}

export function createMockStudioServer({ token = DEMO_TOKEN, readOnlyToken = DEMO_READONLY_TOKEN, session = DEMO_SESSION, revision = 3 } = {}) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(session)) {
        throw new Error('mock session id must match ^[A-Za-z0-9_-]{1,80}$');
    }
    const sessions = new Map();
    const sockets = new Set();
    const ensureSession = (id) => {
        if (!sessions.has(id)) {
            sessions.set(id, {
                revision,
                tracks: fixtureTracks(),
                requests: new Map(),
                updatedAt: new Date().toISOString(),
                pauseUntil: 0,
            });
        }
        return sessions.get(id);
    };
    ensureSession(session);

    const scopesFor = (authHeader) => {
        const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
        if (bearer === token) return { read: true, write: true };
        if (bearer === readOnlyToken) return { read: true, write: false };
        return null;
    };

    const sendJson = (res, status, payload) => {
        const body = JSON.stringify(payload);
        try {
            res.writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': Buffer.byteLength(body),
                'cache-control': 'no-store',
            });
            res.end(body);
        } catch {
            // Socket already destroyed (client timeout or disconnect); nothing to send.
        }
    };
    const fail = (res, status, code, message, extra = {}) => sendJson(res, status, { ok: false, error: { code, message, ...extra } });

    const readBody = (req) => new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(Object.assign(new Error('payload_too_large'), { statusCode: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });

    // Delays traffic-route responses (control routes are never paused) so tests can
    // hold a client request open before disconnecting or timing out.
    const honorPause = async (state) => {
        const wait = state.pauseUntil - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    };

    // Once the revision moves past a draft's baseRevision, open drafts that were not
    // the applied one are expired (the applied one stays open; the server knows it
    // applied it even though the status vocabulary has no applied state).
    const expireSuperseded = (state, keepRequestId) => {
        for (const request of state.requests.values()) {
            if (request.requestId === keepRequestId || request.appliedOnce) continue;
            if (OPEN_STATUSES.includes(request.status) && request.baseRevision < state.revision) {
                request.status = 'expired';
            }
        }
    };

    async function handle(req, res) {
        res.on('error', () => {});
        req.socket.__mockTag ??= 'traffic';
        const url = new URL(req.url, 'http://mock.local');
        const path = url.pathname;

        if (path === '/_mock/control' && req.method === 'POST') {
            req.socket.__mockTag = 'control';
            const raw = await readBody(req);
            let body;
            try {
                body = JSON.parse(raw || '{}');
            } catch {
                return fail(res, 400, 'invalid_json', 'Control body must be JSON.');
            }
            const state = ensureSession(typeof body.session === 'string' ? body.session : session);
            switch (body.action) {
                case 'advance': {
                    const request = state.requests.get(body.requestId);
                    if (!request) return fail(res, 404, 'not_found', 'Unknown requestId.');
                    if (!DRAFT_STATUSES.includes(body.to)) return fail(res, 400, 'invalid_status', `to must be one of: ${DRAFT_STATUSES.join(', ')}.`);
                    request.status = body.to;
                    return sendJson(res, 200, { ok: true, result: viewRequest(request, state.revision) });
                }
                case 'apply': {
                    // Simulates the reviewer applying the draft: the revision moves and
                    // the status stays open because there is no applied status.
                    const request = state.requests.get(body.requestId);
                    if (!request) return fail(res, 404, 'not_found', 'Unknown requestId.');
                    request.appliedOnce = true;
                    state.revision = request.baseRevision + 1;
                    state.updatedAt = new Date().toISOString();
                    expireSuperseded(state, request.requestId);
                    return sendJson(res, 200, { ok: true, result: viewRequest(request, state.revision) });
                }
                case 'force_status': {
                    const request = state.requests.get(body.requestId);
                    if (!request) return fail(res, 404, 'not_found', 'Unknown requestId.');
                    if (body.status !== undefined && !DRAFT_STATUSES.includes(body.status)) {
                        return fail(res, 400, 'invalid_status', `status must be one of: ${DRAFT_STATUSES.join(', ')}.`);
                    }
                    if (body.status !== undefined) request.status = body.status;
                    if (body.applied !== undefined) request.strayApplied = body.applied === true;
                    return sendJson(res, 200, { ok: true, result: viewRequest(request, state.revision) });
                }
                case 'set_revision':
                    if (!Number.isInteger(body.revision) || body.revision < 0) return fail(res, 400, 'invalid_revision', 'revision must be a non-negative integer.');
                    state.revision = body.revision;
                    expireSuperseded(state, null);
                    return sendJson(res, 200, { ok: true, result: { revision: state.revision } });
                case 'pause':
                    if (!Number.isInteger(body.ms) || body.ms < 0) return fail(res, 400, 'invalid_pause', 'ms must be a non-negative integer.');
                    state.pauseUntil = Date.now() + body.ms;
                    return sendJson(res, 200, { ok: true, result: { pausedUntil: state.pauseUntil } });
                case 'disconnect': {
                    sendJson(res, 200, { ok: true, result: { disconnected: true } });
                    res.once('finish', () => {
                        for (const socket of sockets) {
                            if (socket !== req.socket) socket.destroy();
                        }
                    });
                    return;
                }
                case 'hang':
                    // Never responds; use with a short client timeout to test timeouts.
                    return;
                case 'reset':
                    sessions.clear();
                    ensureSession(session);
                    return sendJson(res, 200, { ok: true, result: { reset: true } });
                default:
                    return fail(res, 400, 'invalid_action', 'Unknown control action.');
            }
        }

        if (!path.startsWith(`${API_PREFIX}/`)) {
            return fail(res, 404, 'not_found', `Contract routes live under ${API_PREFIX}.`);
        }
        const scopes = scopesFor(req.headers.authorization);
        if (!scopes) {
            return fail(res, 401, 'unauthorized', 'Missing or invalid bearer token.');
        }

        const projectMatch = path.match(PROJECT_ROUTE);
        const draftsMatch = path.match(DRAFTS_ROUTE);
        const requestMatch = path.match(REQUEST_ROUTE);

        if (projectMatch || draftsMatch || requestMatch) {
            if (draftsMatch && req.method === 'POST' && !scopes.write) {
                return fail(res, 403, 'insufficient_scope', 'The token lacks the draft write scope.');
            }
            if (!scopes.read) {
                return fail(res, 403, 'insufficient_scope', 'The token lacks the read scope.');
            }
            const sessionId = decodeURIComponent((projectMatch ?? draftsMatch ?? requestMatch)[1]);
            const state = sessions.get(sessionId);
            if (!state) return fail(res, 403, 'insufficient_scope', 'The token has no access to this session.');
            await honorPause(state);

            if (projectMatch && req.method === 'GET') {
                return sendJson(res, 200, {
                    ok: true,
                    result: { revision: state.revision, tracks: state.tracks, updatedAt: state.updatedAt },
                });
            }
            if (draftsMatch && req.method === 'POST') {
                const raw = await readBody(req);
                let body;
                try {
                    body = JSON.parse(raw || 'null');
                } catch {
                    return fail(res, 400, 'invalid_json', 'Draft body must be JSON.');
                }
                if (!body || typeof body !== 'object' || Array.isArray(body)) {
                    return fail(res, 400, 'invalid_request', 'Draft body must be an object.');
                }
                const known = ['requestId', 'trackId', 'baseRevision', 'source'];
                const unknownKeys = Object.keys(body).filter((key) => !known.includes(key));
                if (unknownKeys.length > 0) {
                    return fail(res, 400, 'invalid_request', `Unknown draft fields: ${unknownKeys.join(', ')}.`);
                }
                const { requestId, trackId, baseRevision, source } = body;
                if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
                    return fail(res, 400, 'invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
                }
                if (!TRACK_IDS.includes(trackId)) {
                    return fail(res, 400, 'invalid_track', `trackId must be one of: ${TRACK_IDS.join(', ')}.`);
                }
                if (!Number.isInteger(baseRevision) || baseRevision < 0) {
                    return fail(res, 400, 'invalid_base_revision', 'baseRevision must be a non-negative integer.');
                }
                if (typeof source !== 'string' || source.length === 0 || source.length > MAX_SOURCE_CHARS) {
                    return fail(res, 400, 'invalid_source', `source must be 1..${MAX_SOURCE_CHARS} characters.`);
                }
                const existing = state.requests.get(requestId);
                const payloadKey = JSON.stringify([trackId, baseRevision, source]);
                if (existing) {
                    const existingKey = JSON.stringify([existing.trackId, existing.baseRevision, existing.source]);
                    if (existingKey !== payloadKey) {
                        return fail(res, 409, 'request_conflict', 'requestId was already used with a different draft payload.');
                    }
                    // Idempotent retry of the exact same draft: replay the current state
                    // without a revision check, so clients can retry safely.
                    return sendJson(res, 200, { ok: true, result: viewRequest({ ...existing, replay: true }, state.revision) });
                }
                if (baseRevision !== state.revision) {
                    return fail(res, 409, 'revision_conflict', 'baseRevision does not match the current project revision.', { currentRevision: state.revision });
                }
                const request = { requestId, trackId, baseRevision, source, status: 'pending' };
                state.requests.set(requestId, request);
                return sendJson(res, 201, { ok: true, result: viewRequest(request, state.revision) });
            }
            if (requestMatch && req.method === 'GET') {
                const requestId = decodeURIComponent(requestMatch[2]);
                const request = state.requests.get(requestId);
                if (!request) return fail(res, 404, 'not_found', 'Unknown requestId.');
                return sendJson(res, 200, { ok: true, result: viewRequest(request, state.revision) });
            }
            return fail(res, 405, 'method_not_allowed', 'Unsupported method for this route.');
        }
        return fail(res, 404, 'not_found', 'Unknown contract route.');
    }

    const server = createServer((req, res) => {
        handle(req, res).catch((error) => {
            if (res.writableEnded || res.destroyed) return;
            fail(res, error.statusCode ?? 500, 'internal_error', 'Simulated server failure.');
        });
    });
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    return server;
}

export async function startMockStudioServer({ port = 0, host = '127.0.0.1', ...options } = {}) {
    const server = createMockStudioServer(options);
    await new Promise((resolve) => server.listen(port, host, resolve));
    const { port: boundPort } = server.address();
    return {
        server,
        port: boundPort,
        url: `http://127.0.0.1:${boundPort}`,
        control: async (action) => {
            const response = await fetch(`${urlTo(server)}/_mock/control`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(action),
            });
            return response.json();
        },
        stop: async () => {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        },
    };
}

function urlTo(server) {
    const { address, port } = server.address();
    return `http://${address === '::' ? '127.0.0.1' : address}:${port}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const args = process.argv.slice(2);
    const flag = (name) => {
        const index = args.indexOf(`--${name}`);
        return index >= 0 ? args[index + 1] : undefined;
    };
    const port = Number(flag('port') ?? 0);
    const token = flag('token') ?? DEMO_TOKEN;
    const readOnlyToken = flag('read-only-token') ?? DEMO_READONLY_TOKEN;
    const session = flag('session') ?? DEMO_SESSION;
    const { server, url } = await startMockStudioServer({ port, token, readOnlyToken, session });
    process.stdout.write(
        `Simulated hosted Studio API listening on ${url}\n` +
        `  session:        ${session}\n` +
        `  token (write):  ${token}\n` +
        `  token (read):   ${readOnlyToken}\n` +
        `  contract: GET  ${url}${API_PREFIX}/sessions/{id}/project\n` +
        `            POST ${url}${API_PREFIX}/sessions/{id}/drafts\n` +
        `            GET  ${url}${API_PREFIX}/sessions/{id}/requests/{requestId}\n` +
        `  test-only control: POST ${url}/_mock/control\n` +
        'This is a simulator for client development, not the real hosted server.\n',
    );
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

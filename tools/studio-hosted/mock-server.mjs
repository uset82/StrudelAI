// Simulated hosted Studio API (/api/studio/v1) for the clients in tools/studio-hosted/.
// Development fixture, NOT the real server: it mirrors the committed server contract
// (src/lib/studio/hosted) so HTTP and MCP clients can be tested without the real
// backend. The /_mock/control route is a test-only fixture, not part of the contract.
//
// Faithful behaviors: receipts {requestId, status, expiresAt, reason?} without
// baseRevision or applied; single-use pair codes; exact-Origin browser routes that
// reject agent Origin headers; owner-token browser routes; read/draft scopes;
// pending -> rejected when the browser moved before the ack (auto-reject);
// pending -> expired by time; staged stays staged; snapshot monotonicity;
// one pending draft at a time (draft_pending); session/browser-lease expiry.
// v1.1 perform commands mirror the real server: POST /sessions/{id}/commands queues a
// short-lived pending command, the browser sync delivers one at a time, commandAck
// moves it to scheduled or rejected, and time moves pending -> expired. Commands never
// mutate tracks or revision.
// v1.2 adds lane parity (POST /sessions/{id}/<arrange|ssnn|voice|mixer|dj>-drafts plus
// multi-track-drafts), the shared DJ snapshot in /project, DJ commands on the same
// /commands route, and commandUpdate completed/cancelled for a scheduled transition.
// Known divergence: the real server validates Strudel syntax (invalid_draft 422);
// the simulator only enforces non-empty sources. Lane plans are stored opaquely: the
// simulator validates the request envelope and baseRevision, not each plan's internals.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
    API_PREFIX,
    COMMAND_CANCEL_REASONS,
    COMMAND_REJECT_REASONS,
    DIAGNOSTIC_MESSAGE_MAX,
    LANE_HAS_BASE_REVISION,
    LANE_ROUTES,
    LANE_UNAVAILABLE_CODES,
    LANES,
    MAX_DIAGNOSTICS,
    MAX_SOURCE_CHARS,
    MULTI_TRACK_ROUTE,
    PAIR_CODE_PATTERN,
    RANGE_ROUTE,
    REQUEST_ID_PATTERN,
    SCOPES,
    SETLIST_ROUTE,
    TRACK_IDS,
    isHostedDjSnapshot,
    spliceRange,
    validateCommand,
    validateLaneRequest,
    validateMultiTrackRequest,
    validateRangeRequest,
    validateSetlistRequest,
} from './contract.mjs';

export const DEMO_ORIGIN = 'http://localhost:3000';

const SESSION_TTL_MS = 20 * 60_000;
const PAIR_TTL_MS = 2 * 60_000;
const COMMAND_TTL_MS = 30_000;
const PERFORM_COMMAND_TTL_MS = 10_000;
const BROWSER_LEASE_MS = 30_000;
const MAX_REQUESTS_PER_SESSION = 40;
const MAX_COMMANDS_PER_SESSION = 80;
const AUTO_REJECT_REASON = 'The browser project changed before the draft was acknowledged.';
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LANE_BY_TARGET = Object.fromEntries(LANES.map((lane) => [`/${LANE_ROUTES[lane]}`, lane]));

function hashSecret(secret) {
    return createHash('sha256').update(secret, 'utf8').digest('hex');
}

function mintToken() {
    return randomBytes(32).toString('base64url'); // 43 chars, matches ^[A-Za-z0-9_-]{43}$
}

function mintCode() {
    return randomBytes(18).toString('base64url'); // 24 chars, matches ^[A-Za-z0-9_-]{24}$
}

export function fixtureSnapshot() {
    return {
        revision: 3,
        tracks: {
            drums: 's("bd sd")',
            bass: 'note("e2 e2 e2 e2").s("triangle")',
            melody: 'note("g4").s("sine")',
            voice: 'note("c3").s("sawtooth")',
            fx: 's("noise").lpf(800)',
        },
    };
}

function cloneJson(value) {
    return structuredClone(value);
}

function laneSnapshotRevision(lane, snapshot) {
    return lane === 'dj' ? snapshot.djRevision : snapshot.revision;
}

function laneRevision(session, lane) {
    return session.snapshot[lane] ? laneSnapshotRevision(lane, session.snapshot[lane]) : null;
}

function receipt(request, now) {
    const status = request.status === 'pending' && request.draft.expiresAt <= now ? 'expired' : request.status;
    return {
        requestId: request.draft.requestId,
        status,
        expiresAt: request.draft.expiresAt,
        ...(request.reason ? { reason: request.reason } : {}),
        ...(request.diagnostics ? { diagnostics: request.diagnostics } : {}),
        ...(request.strayApplied !== undefined ? { applied: request.strayApplied } : {}),
    };
}

// The pending item the browser receives in a sync, tagged with the kind v1.2 defines.
function pendingItem(request) {
    if (request.kind === 'track') return { ...request.draft, trackId: request.draft.trackId };
    if (request.kind === 'multi_track') return { kind: 'multi_track', ...request.draft };
    if (request.kind === 'range') return { kind: 'range', ...request.draft };
    return { kind: request.kind, requestId: request.draft.requestId, plan: request.draft.plan, expiresAt: request.draft.expiresAt };
}

function sweepRequestExpiries(session, now) {
    let changed = false;
    for (const request of session.requests.values()) {
        if (request.status === 'pending' && request.draft.expiresAt <= now) {
            request.status = 'expired';
            changed = true;
        }
    }
    return changed;
}

function commandReceipt(command, now) {
    const status = command.status === 'pending' && command.expiresAt <= now ? 'expired' : command.status;
    return {
        requestId: command.requestId,
        status,
        ...(command.targetBar !== undefined ? { targetBar: command.targetBar } : {}),
        ...(command.actualBar !== undefined ? { actualBar: command.actualBar } : {}),
        expiresAt: command.expiresAt,
        ...(command.reason ? { reason: command.reason } : {}),
    };
}

function sweepCommandExpiries(session, now) {
    let changed = false;
    for (const command of session.commands.values()) {
        if (command.status === 'pending' && command.expiresAt <= now) {
            command.status = 'expired';
            changed = true;
        }
    }
    return changed;
}

function validDiagnostics(diagnostics) {
    return Array.isArray(diagnostics)
        && diagnostics.length >= 1
        && diagnostics.length <= MAX_DIAGNOSTICS
        && diagnostics.every((diagnostic) => diagnostic
            && typeof diagnostic === 'object'
            && !Array.isArray(diagnostic)
            && Object.keys(diagnostic).every((key) => ['line', 'column', 'message', 'trackId'].includes(key))
            && Number.isInteger(diagnostic.line) && diagnostic.line >= 1
            && Number.isInteger(diagnostic.column) && diagnostic.column >= 1
            && typeof diagnostic.message === 'string' && diagnostic.message.length >= 1 && diagnostic.message.length <= DIAGNOSTIC_MESSAGE_MAX
            && (diagnostic.trackId === undefined || TRACK_IDS.includes(diagnostic.trackId)));
}

function validAck(ack) {
    if (typeof ack !== 'object' || ack === null || Array.isArray(ack)) return false;
    if (typeof ack.requestId !== 'string' || !REQUEST_ID_PATTERN.test(ack.requestId)) return false;
    if (!['staged', 'armed', 'applied', 'expired', 'rejected'].includes(ack.status)) return false;
    if (ack.reason !== undefined && (typeof ack.reason !== 'string' || ack.reason.length > 120)) return false;
    if (ack.diagnostics !== undefined && (ack.status !== 'rejected' || !validDiagnostics(ack.diagnostics))) return false;
    return Object.keys(ack).every((key) => ['requestId', 'status', 'targetBar', 'actualBar', 'reason', 'diagnostics'].includes(key));
}

function validCommandAckV12(ack) {
    if (typeof ack !== 'object' || ack === null || Array.isArray(ack)) return false;
    if (typeof ack.requestId !== 'string' || !REQUEST_ID_PATTERN.test(ack.requestId)) return false;
    if (ack.status === 'scheduled') return ack.reason === undefined && ack.diagnostics === undefined;
    if (ack.status === 'armed') return ack.reason === undefined && Number.isInteger(ack.targetBar) && ack.targetBar >= 0;
    if (ack.status !== 'rejected') return false;
    return typeof ack.reason === 'string' && COMMAND_REJECT_REASONS.includes(ack.reason);
}

function validCommandUpdate(update) {
    if (typeof update !== 'object' || update === null || Array.isArray(update)) return false;
    if (typeof update.requestId !== 'string' || !REQUEST_ID_PATTERN.test(update.requestId)) return false;
    if (update.status === 'completed') return update.reason === undefined && Object.keys(update).length === 2;
    if (update.status === 'applied') return Number.isInteger(update.actualBar) && update.actualBar >= 0;
    if (update.status === 'expired') return update.reason === undefined || typeof update.reason === 'string';
    if (update.status === 'cancelled') {
        return typeof update.reason === 'string'
            && COMMAND_CANCEL_REASONS.includes(update.reason)
            && Object.keys(update).length === 3;
    }
    return false;
}

function sameJson(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function validSnapshot(input) {
    if (!input || typeof input !== 'object' || !Number.isInteger(input.revision) || input.revision < 0) return false;
    if (!input.tracks || typeof input.tracks !== 'object') return false;
    if (Object.keys(input).some((key) => !['revision', 'tracks', 'performance', 'takeStatus', 'editor', ...LANES].includes(key))) return false;
    if (!TRACK_IDS.every((id) => typeof input.tracks[id] === 'string' && input.tracks[id].length <= 32_768)) return false;
    for (const lane of LANES) {
        const shared = input[lane];
        if (shared === undefined) continue;
        if (!shared || typeof shared !== 'object' || Array.isArray(shared)) return false;
        if (!Number.isInteger(laneSnapshotRevision(lane, shared)) || laneSnapshotRevision(lane, shared) < 0) return false;
        if (lane === 'dj' && !isHostedDjSnapshot(shared)) return false;
    }
    return true;
}

export function createMockStudioServer({
    origins = [DEMO_ORIGIN, 'http://127.0.0.1:3000'],
    sessionTtlMs = SESSION_TTL_MS,
    pairTtlMs = PAIR_TTL_MS,
    commandTtlMs = COMMAND_TTL_MS,
    performCommandTtlMs = PERFORM_COMMAND_TTL_MS,
    browserLeaseMs = BROWSER_LEASE_MS,
    maxRequestsPerSession = MAX_REQUESTS_PER_SESSION,
    maxCommandsPerSession = MAX_COMMANDS_PER_SESSION,
} = {}) {
    if (origins.length === 0) throw new Error('The simulator requires at least one allowed browser origin.');
    const sessions = new Map();
    const pairRequests = new Map();
    const sockets = new Set();
    let clockOffset = 0;
    const now = () => Date.now() + clockOffset;

    const sendJson = (res, status, payload) => {
        const body = JSON.stringify(payload);
        try {
            res.writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': Buffer.byteLength(body),
                'cache-control': 'no-store',
                ...(res.__corsOrigin ? { 'access-control-allow-origin': res.__corsOrigin, vary: 'Origin' } : {}),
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
            if (size > 1024 * 1024) {
                reject(Object.assign(new Error('payload_too_large'), { statusCode: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });

    const bearer = (req) => {
        const header = req.headers.authorization;
        return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    };
    const originOf = (req) => (typeof req.headers.origin === 'string' && req.headers.origin.length > 0 ? req.headers.origin : null);

    const parseBody = async (req, res) => {
        const raw = await readBody(req);
        try {
            return JSON.parse(raw || 'null');
        } catch {
            fail(res, 400, 'invalid_input', 'Body must be JSON.');
            return undefined;
        }
    };

    // The browser lease dies without heartbeats: a session past its expiry, or one
    // whose browser has not synced within browserLeaseMs, is gone for good.
    const isSessionDead = (session) => now() > session.expiresAt || now() - session.lastBrowserSyncAt > browserLeaseMs;
    const liveSession = (sessionId) => {
        const session = sessions.get(sessionId);
        if (!session) return null;
        if (isSessionDead(session)) {
            sessions.delete(sessionId);
            return null;
        }
        return session;
    };
    const authedClientSession = (sessionId, token) => {
        if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId) || !TOKEN_PATTERN.test(token ?? '')) return null;
        const session = liveSession(sessionId);
        if (!session || session.clientTokenHash !== hashSecret(token)) return null;
        return session;
    };
    const authedOwnerSession = (sessionId, token) => {
        if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId) || !TOKEN_PATTERN.test(token ?? '')) return null;
        const session = liveSession(sessionId);
        if (!session || session.ownerTokenHash !== hashSecret(token)) return null;
        return session;
    };

    async function handle(req, res) {
        res.on('error', () => {});
        req.socket.__mockTag ??= 'traffic';
        const url = new URL(req.url, 'http://mock.local');
        const path = url.pathname;

        if (path === '/_mock/control' && req.method === 'POST') {
            req.socket.__mockTag = 'control';
            const body = await parseBody(req, res);
            if (body === undefined) return;
            switch (body.action) {
                case 'advance_clock':
                    if (!Number.isInteger(body.ms) || body.ms < 0) return fail(res, 400, 'invalid_input', 'ms must be a non-negative integer.');
                    clockOffset += body.ms;
                    return sendJson(res, 200, { ok: true, result: { clockOffset } });
                case 'pause':
                    if (!Number.isInteger(body.ms) || body.ms < 0) return fail(res, 400, 'invalid_input', 'ms must be a non-negative integer.');
                    {
                        const session = sessions.get(body.sessionId);
                        if (!session) return fail(res, 404, 'not_found', 'Unknown sessionId.');
                        session.pauseUntil = now() + body.ms;
                    }
                    return sendJson(res, 200, { ok: true, result: { paused: true } });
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
                    return;
                case 'force_status': {
                    const session = sessions.get(body.sessionId);
                    const request = session?.requests.get(body.requestId);
                    if (!request) return fail(res, 404, 'not_found', 'Unknown requestId.');
                    if (body.status !== undefined && !['pending', 'staged', 'rejected', 'expired'].includes(body.status)) {
                        return fail(res, 400, 'invalid_input', 'Invalid status.');
                    }
                    if (body.status !== undefined) request.status = body.status;
                    if (body.applied !== undefined) request.strayApplied = body.applied === true;
                    return sendJson(res, 200, { ok: true, result: receipt(request, now()) });
                }
                case 'reset':
                    sessions.clear();
                    clockOffset = 0;
                    return sendJson(res, 200, { ok: true, result: { reset: true } });
                default:
                    return fail(res, 400, 'invalid_input', 'Unknown control action.');
            }
        }

        if (!path.startsWith(`${API_PREFIX}/`)) {
            return fail(res, 404, 'not_found', `Contract routes live under ${API_PREFIX}.`);
        }
        const subpath = path.slice(API_PREFIX.length);
        const origin = originOf(req);
        const ownerRoute = subpath === '/pair/start' || subpath.startsWith('/owner/');
        if (ownerRoute) {
            // Browser routes demand the exact allowed origin.
            if (!origin || !origins.includes(origin)) {
                return fail(res, 403, 'invalid_origin', 'This origin is not authorized for this pairing operation.');
            }
            res.__corsOrigin = origin;
            if (req.method === 'OPTIONS') {
                if ((req.headers['access-control-request-method'] ?? '').toUpperCase() !== 'POST') {
                    return fail(res, 405, 'method_not_allowed', 'The requested preflight method must be POST.');
                }
                res.writeHead(204, {
                    'access-control-allow-origin': origin,
                    'access-control-allow-methods': 'POST',
                    'access-control-allow-headers': 'Authorization, Content-Type',
                    vary: 'Origin',
                });
                res.end();
                return;
            }
        } else if (origin) {
            // IDE routes are never browser contexts: any Origin header is rejected.
            return fail(res, 403, 'invalid_origin', 'This origin is not authorized for this pairing operation.');
        }
        if (req.method !== 'POST' && !(req.method === 'GET' && (subpath === '/sessions' || subpath.startsWith('/sessions/')))) {
            return fail(res, 405, 'method_not_allowed', 'Method not allowed for this pairing endpoint.');
        }

        if (subpath === '/pair/start' && req.method === 'POST') {
            const body = await parseBody(req, res);
            if (body === undefined) return;
            const { scopes, snapshot, projectId } = body ?? {};
            if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 3 || !scopes.every((scope) => SCOPES.includes(scope)) || new Set(scopes).size !== scopes.length) {
                return fail(res, 400, 'invalid_input', 'scopes must be one to three unique values of read/draft/perform.');
            }
            if (!validSnapshot(snapshot)) {
                return fail(res, 400, 'invalid_input', 'snapshot must include a revision and all five text tracks.');
            }
            const expiresAt = now() + sessionTtlMs;
            const session = {
                sessionId: randomUUID(),
                ownerToken: mintToken(),
                ownerTokenHash: null,
                pairCodeHash: null,
                pairCode: null,
                pairExpiresAt: Math.min(now() + pairTtlMs, expiresAt),
                clientTokenHash: undefined,
                scopes: [...scopes],
                ownerOrigin: origin,
                snapshot: cloneJson(snapshot),
                requests: new Map(),
                commands: new Map(),
                createdAt: now(),
                expiresAt,
                lastBrowserSyncAt: now(),
                ...(typeof projectId === 'string' && projectId.length > 0 ? { projectId } : {}),
            };
            session.ownerTokenHash = hashSecret(session.ownerToken);
            session.pairCode = mintCode();
            session.pairCodeHash = hashSecret(session.pairCode);
            sessions.set(session.sessionId, session);
            return sendJson(res, 200, {
                ok: true,
                result: { sessionId: session.sessionId, ownerToken: session.ownerToken, code: session.pairCode, expiresAt, pairExpiresAt: session.pairExpiresAt },
            });
        }

        if (subpath === '/pair/redeem' && req.method === 'POST') {
            const body = await parseBody(req, res);
            if (body === undefined) return;
            const { code } = body ?? {};
            if (typeof code !== 'string' || !PAIR_CODE_PATTERN.test(code)) {
                return fail(res, 400, 'invalid_input', 'code must match ^[A-Za-z0-9_-]{24}$.');
            }
            const codeHash = hashSecret(code);
            for (const [sessionId, session] of sessions) {
                if (session.pairCodeHash === codeHash) {
                    if (isSessionDead(session) || session.pairExpiresAt <= now()) {
                        sessions.delete(sessionId);
                        break;
                    }
                    const token = mintToken();
                    session.clientTokenHash = hashSecret(token);
                    session.pairCode = null;
                    session.pairCodeHash = undefined;
                    return sendJson(res, 200, {
                        ok: true,
                        result: { sessionId, token, scopes: [...session.scopes], expiresAt: session.expiresAt },
                    });
                }
            }
            return fail(res, 401, 'invalid_pair_code', 'The pairing code is invalid, expired or already redeemed.');
        }

        if (subpath === '/pair/request' && req.method === 'POST') {
            const body = await parseBody(req, res);
            if (body === undefined) return;
            const scopes = body?.scopes ?? ['read', 'draft', 'perform'];
            const allowedPairScopes = [...SCOPES, 'control'];
            if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 4 || !scopes.every((s) => allowedPairScopes.includes(s))) {
                return fail(res, 400, 'invalid_input', 'scopes must be a subset of read, draft, perform, control.');
            }
            const requestId = typeof body?.requestId === 'string' && REQUEST_ID_PATTERN.test(body.requestId) ? body.requestId : randomUUID();
            const claimToken = mintToken();
            const phrase = 'amber-cedar-pulse';
            const expiresAt = now() + pairTtlMs;
            pairRequests.set(requestId, {
                requestId,
                phrase,
                scopes: [...scopes],
                claimHash: hashSecret(claimToken),
                status: 'pending',
                expiresAt,
                sessionId: null,
            });
            return sendJson(res, 200, { ok: true, result: { requestId, phrase, scopes, expiresAt, status: 'pending', claimToken } });
        }

        const pairClaimMatch = subpath.match(/^\/pair\/request\/([^/]+)\/claim$/);
        if (pairClaimMatch && req.method === 'POST') {
            const requestId = decodeURIComponent(pairClaimMatch[1]);
            const entry = pairRequests.get(requestId);
            const claimToken = bearer(req);
            if (!entry || !claimToken || entry.claimHash !== hashSecret(claimToken)) {
                return fail(res, 401, 'unauthorized', 'Invalid pairing request claim.');
            }
            if (entry.status === 'denied') {
                pairRequests.delete(requestId);
                return sendJson(res, 200, { ok: true, result: { requestId, phrase: entry.phrase, status: 'denied' } });
            }
            if (entry.status === 'pending' || !entry.sessionId) {
                return sendJson(res, 200, { ok: true, result: { requestId, phrase: entry.phrase, status: 'pending', expiresAt: entry.expiresAt } });
            }
            const session = liveSession(entry.sessionId);
            pairRequests.delete(requestId);
            if (!session) return fail(res, 401, 'unauthorized', 'Session expired.');
            const token = mintToken();
            session.clientTokenHash = hashSecret(token);
            session.pairCodeHash = undefined;
            return sendJson(res, 200, {
                ok: true,
                result: { requestId, phrase: entry.phrase, status: 'approved', sessionId: session.sessionId, token, scopes: [...session.scopes], expiresAt: session.expiresAt },
            });
        }

        if (subpath === '/owner/pair-requests' && req.method === 'POST') {
            const requests = [...pairRequests.values()]
                .filter((e) => e.status === 'pending' && e.expiresAt > now())
                .map((e) => ({ requestId: e.requestId, phrase: e.phrase, scopes: [...e.scopes], expiresAt: e.expiresAt }));
            return sendJson(res, 200, { ok: true, result: { requests } });
        }

        const ownerDecideMatch = subpath.match(/^\/owner\/pair-requests\/([^/]+)\/decide$/);
        if (ownerDecideMatch && req.method === 'POST') {
            const requestId = decodeURIComponent(ownerDecideMatch[1]);
            const entry = pairRequests.get(requestId);
            if (!entry || entry.status !== 'pending' || entry.expiresAt <= now()) {
                return fail(res, 404, 'request_not_found', 'No pending pairing request with that ID.');
            }
            const body = await parseBody(req, res);
            if (body === undefined) return;
            if (body?.decision === 'deny') {
                entry.status = 'denied';
                return sendJson(res, 200, { ok: true, result: { requestId, decision: 'deny' } });
            }
            const session = authedOwnerSession(body?.sessionId, body?.ownerToken);
            if (!session) return fail(res, 401, 'unauthorized', 'Invalid owner session.');
            entry.status = 'approved';
            entry.sessionId = session.sessionId;
            return sendJson(res, 200, {
                ok: true,
                result: { requestId, decision: 'approve', sessionId: session.sessionId, scopes: [...session.scopes], expiresAt: session.expiresAt },
            });
        }

        const sessionMatch = subpath.match(/^\/sessions\/([^/]+)(\/project|\/take-status|\/take-wait|\/drafts|\/setlist-drafts|\/requests\/[^/]+|\/commands|\/commands\/[^/]+|\/multi-track-drafts|\/range-drafts|\/arrange-drafts|\/ssnn-drafts|\/voice-drafts|\/mixer-drafts|\/dj-drafts)?$/);
        if (sessionMatch) {
            const sessionId = decodeURIComponent(sessionMatch[1]);
            const target = sessionMatch[2] ?? '';
            const token = bearer(req);
            if (target === '/project' && req.method === 'GET') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('read')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit read operations.');
                await honorPause(session);
                return sendJson(res, 200, { ok: true, result: cloneJson(session.snapshot) });
            }
            if (target === '/take-status' && req.method === 'GET') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('read')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit read operations.');
                await honorPause(session);
                const status = session.snapshot.takeStatus ?? {
                    takeId: '',
                    state: 'idle',
                    bar: 0,
                    endBar: 0,
                    bpm: 120,
                    phrase: 1,
                    beatInBar: 1,
                    section: 'Idle',
                    recording: false,
                    elapsedSeconds: 0,
                    nextCues: [],
                    ledgerTail: [],
                    levels: null,
                };
                return sendJson(res, 200, { ok: true, result: cloneJson(status) });
            }
            if (target === '/take-wait' && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('read')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit read operations.');
                const body = await parseBody(req, res);
                if (body === undefined) return;
                const status = session.snapshot.takeStatus ?? {
                    takeId: '',
                    state: 'idle',
                    bar: 0,
                    endBar: 0,
                    bpm: 120,
                    phrase: 1,
                    beatInBar: 1,
                    section: 'Idle',
                    recording: false,
                    elapsedSeconds: 0,
                    nextCues: [],
                    ledgerTail: [],
                    levels: null,
                };
                const satisfied = body?.untilBar !== undefined ? (status.bar >= body.untilBar || status.state === 'ended') : true;
                return sendJson(res, 200, { ok: true, result: { ...cloneJson(status), satisfied, pollAfterMs: 1000 } });
            }
            if (target === `/${SETLIST_ROUTE}` && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('draft')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit draft operations.');
                await honorPause(session);
                const body = await parseBody(req, res);
                if (body === undefined) return;
                if (!validateSetlistRequest(body).ok) {
                    return fail(res, 400, 'invalid_input', 'This setlist draft request has invalid fields.');
                }
                sweepRequestExpiries(session, now());
                const existing = session.requests.get(body.requestId);
                if (existing) {
                    if (existing.kind !== 'setlist' || !sameJson(existing.draft.plan, body.plan)) {
                        return fail(res, 409, 'request_conflict', 'The request ID was already used for a different request.');
                    }
                    return sendJson(res, 200, { ok: true, result: receipt(existing, now()) });
                }
                for (const request of session.requests.values()) {
                    if (request.status === 'pending') {
                        return fail(res, 409, 'draft_pending', 'Wait for the browser to acknowledge the pending draft.');
                    }
                }
                if (session.requests.size >= maxRequestsPerSession) {
                    return fail(res, 429, 'session_limit', `This pairing reached its ${maxRequestsPerSession}-request limit.`);
                }
                const record = {
                    kind: 'setlist',
                    draft: { requestId: body.requestId, plan: cloneJson(body.plan), expiresAt: Math.min(now() + commandTtlMs, session.expiresAt) },
                    delivered: false,
                    status: 'pending',
                    createdAt: now(),
                };
                session.requests.set(record.draft.requestId, record);
                return sendJson(res, 200, { ok: true, result: receipt(record, now()) });
            }
            if (target === '/drafts' && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('draft')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit draft operations.');
                await honorPause(session);
                const body = await parseBody(req, res);
                if (body === undefined) return;
                const { requestId, trackId, baseRevision, source } = body ?? {};
                if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId) || !TRACK_IDS.includes(trackId) || !Number.isInteger(baseRevision) || baseRevision < 0 || typeof source !== 'string' || source.length > MAX_SOURCE_CHARS) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                sweepRequestExpiries(session, now());
                const existing = session.requests.get(requestId);
                if (existing) {
                    const prior = existing.draft;
                    if (prior.trackId !== trackId || prior.source !== source || prior.baseRevision !== baseRevision) {
                        return fail(res, 409, 'request_conflict', 'The request ID was already used for a different draft.');
                    }
                    return sendJson(res, 200, { ok: true, result: receipt(existing, now()) });
                }
                if (baseRevision !== session.snapshot.revision) {
                    return fail(res, 409, 'revision_conflict', 'The browser project changed; read a fresh revision before submitting.');
                }
                // The real server runs its Strudel draft validator here (422 invalid_draft);
                // the simulator approximates it with the non-empty check.
                if (source.length === 0 || !source.trim()) {
                    return fail(res, 422, 'invalid_draft', 'Draft source did not pass Studio syntax and limits.');
                }
                let hasPending = false;
                for (const request of session.requests.values()) {
                    if (request.status === 'pending') hasPending = true;
                }
                if (hasPending) {
                    return fail(res, 409, 'draft_pending', 'Wait for the browser to acknowledge the pending draft.');
                }
                if (session.requests.size >= maxRequestsPerSession) {
                    return fail(res, 429, 'session_limit', `This pairing reached its ${maxRequestsPerSession}-request limit.`);
                }
                const request = {
                    kind: 'track',
                    draft: { requestId, trackId, source, baseRevision, expiresAt: Math.min(now() + commandTtlMs, session.expiresAt) },
                    delivered: false,
                    status: 'pending',
                    createdAt: now(),
                };
                session.requests.set(requestId, request);
                return sendJson(res, 200, { ok: true, result: receipt(request, now()) });
            }
            const lane = LANE_BY_TARGET[target];
            if (lane && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('draft')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit draft operations.');
                await honorPause(session);
                const body = await parseBody(req, res);
                if (body === undefined) return;
                if (!validateLaneRequest(lane, body).ok) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                if (!session.snapshot[lane]) {
                    return fail(res, 409, LANE_UNAVAILABLE_CODES[lane], 'The browser is not sharing this lane.');
                }
                if (LANE_HAS_BASE_REVISION[lane] && body.plan.baseRevision !== laneRevision(session, lane)) {
                    return fail(res, 409, 'revision_conflict', 'The shared lane changed; read a fresh revision before submitting.');
                }
                sweepRequestExpiries(session, now());
                const existing = session.requests.get(body.requestId);
                if (existing) {
                    if (existing.kind !== lane || !sameJson(existing.draft.plan, body.plan)) {
                        return fail(res, 409, 'request_conflict', 'The request ID was already used for a different request.');
                    }
                    return sendJson(res, 200, { ok: true, result: receipt(existing, now()) });
                }
                for (const request of session.requests.values()) {
                    if (request.status === 'pending') {
                        return fail(res, 409, 'draft_pending', 'Wait for the browser to acknowledge the pending draft.');
                    }
                }
                if (session.requests.size >= maxRequestsPerSession) {
                    return fail(res, 429, 'session_limit', `This pairing reached its ${maxRequestsPerSession}-request limit.`);
                }
                const record = {
                    kind: lane,
                    draft: { requestId: body.requestId, plan: cloneJson(body.plan), expiresAt: Math.min(now() + commandTtlMs, session.expiresAt) },
                    delivered: false,
                    status: 'pending',
                    createdAt: now(),
                };
                session.requests.set(record.draft.requestId, record);
                return sendJson(res, 200, { ok: true, result: receipt(record, now()) });
            }
            if (target === `/${MULTI_TRACK_ROUTE}` && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('draft')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit draft operations.');
                await honorPause(session);
                const body = await parseBody(req, res);
                if (body === undefined) return;
                if (!validateMultiTrackRequest(body).ok) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                sweepRequestExpiries(session, now());
                const existing = session.requests.get(body.requestId);
                if (existing) {
                    if (existing.kind !== 'multi_track' || !sameJson(existing.draft.edits, body.edits)) {
                        return fail(res, 409, 'request_conflict', 'The request ID was already used for a different request.');
                    }
                    return sendJson(res, 200, { ok: true, result: receipt(existing, now()) });
                }
                if (body.baseRevision !== session.snapshot.revision) {
                    return fail(res, 409, 'revision_conflict', 'The browser project changed; read a fresh revision before submitting.');
                }
                // The real server validates every source; the simulator only rejects blank ones.
                if (body.edits.some((edit) => !edit.source.trim())) {
                    return fail(res, 422, 'invalid_draft', 'Draft source did not pass Studio syntax and limits.');
                }
                for (const request of session.requests.values()) {
                    if (request.status === 'pending') {
                        return fail(res, 409, 'draft_pending', 'Wait for the browser to acknowledge the pending draft.');
                    }
                }
                if (session.requests.size >= maxRequestsPerSession) {
                    return fail(res, 429, 'session_limit', `This pairing reached its ${maxRequestsPerSession}-request limit.`);
                }
                const record = {
                    kind: 'multi_track',
                    draft: { requestId: body.requestId, baseRevision: body.baseRevision, edits: cloneJson(body.edits), expiresAt: Math.min(now() + commandTtlMs, session.expiresAt) },
                    delivered: false,
                    status: 'pending',
                    createdAt: now(),
                };
                session.requests.set(record.draft.requestId, record);
                return sendJson(res, 200, { ok: true, result: receipt(record, now()) });
            }
            if (target === `/${RANGE_ROUTE}` && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('draft')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit draft operations.');
                await honorPause(session);
                const body = await parseBody(req, res);
                if (body === undefined) return;
                if (!validateRangeRequest(body).ok) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                sweepRequestExpiries(session, now());
                const existing = session.requests.get(body.requestId);
                if (existing) {
                    const prior = existing.draft;
                    if (
                        existing.kind !== 'range'
                        || prior.trackId !== body.trackId
                        || prior.baseRevision !== body.baseRevision
                        || prior.start !== body.start
                        || prior.end !== body.end
                        || prior.expected !== body.expected
                        || prior.replacement !== body.replacement
                    ) {
                        return fail(res, 409, 'request_conflict', 'The request ID was already used for a different request.');
                    }
                    return sendJson(res, 200, { ok: true, result: receipt(existing, now()) });
                }
                if (body.baseRevision !== session.snapshot.revision) {
                    return fail(res, 409, 'revision_conflict', 'The browser project changed; read a fresh revision before submitting.');
                }
                const spliced = spliceRange(session.snapshot.tracks[body.trackId], body);
                if (!spliced.ok) {
                    return spliced.code === 'range_conflict'
                        ? fail(res, 409, 'range_conflict', 'Read the track again: the selected text or offsets do not match.')
                        : fail(res, 422, 'invalid_draft', 'Draft source did not pass Studio syntax and limits.');
                }
                // The real server validates Strudel syntax; the simulator only rejects blank spliced tracks.
                if (!spliced.source.trim()) {
                    return fail(res, 422, 'invalid_draft', 'Draft source did not pass Studio syntax and limits.');
                }
                for (const request of session.requests.values()) {
                    if (request.status === 'pending') {
                        return fail(res, 409, 'draft_pending', 'Wait for the browser to acknowledge the pending draft.');
                    }
                }
                if (session.requests.size >= maxRequestsPerSession) {
                    return fail(res, 429, 'session_limit', `This pairing reached its ${maxRequestsPerSession}-request limit.`);
                }
                const record = {
                    kind: 'range',
                    draft: {
                        requestId: body.requestId,
                        trackId: body.trackId,
                        baseRevision: body.baseRevision,
                        start: body.start,
                        end: body.end,
                        expected: body.expected,
                        replacement: body.replacement,
                        expiresAt: Math.min(now() + commandTtlMs, session.expiresAt),
                    },
                    delivered: false,
                    status: 'pending',
                    createdAt: now(),
                };
                session.requests.set(record.draft.requestId, record);
                return sendJson(res, 200, { ok: true, result: receipt(record, now()) });
            }
            if (target === '/commands' && req.method === 'POST') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('perform')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit perform operations.');
                const body = await parseBody(req, res);
                if (body === undefined) return;
                const { requestId, command } = body ?? {};
                const unknownKeys = body && typeof body === 'object' && !Array.isArray(body)
                    ? Object.keys(body).filter((key) => key !== 'requestId' && key !== 'command')
                    : ['body'];
                const validCommand = validateCommand(command).ok;
                if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId) || unknownKeys.length > 0 || !validCommand) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                sweepCommandExpiries(session, now());
                const existing = session.commands.get(requestId);
                if (existing) {
                    if (!sameJson(existing.command, command)) {
                        return fail(res, 409, 'request_conflict', 'The request ID was already used for a different command.');
                    }
                    return sendJson(res, 200, { ok: true, result: commandReceipt(existing, now()) });
                }
                if (session.commands.size >= maxCommandsPerSession) {
                    return fail(res, 429, 'session_limit', `This pairing reached its ${maxCommandsPerSession}-command limit.`);
                }
                const record = {
                    requestId,
                    command: cloneJson(command),
                    delivered: false,
                    status: 'pending',
                    expiresAt: Math.min(now() + performCommandTtlMs, session.expiresAt),
                    createdAt: now(),
                };
                session.commands.set(requestId, record);
                return sendJson(res, 200, { ok: true, result: commandReceipt(record, now()) });
            }
            const commandMatch = target.match(/^\/commands\/([^/]+)$/);
            if (commandMatch && req.method === 'GET') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('perform')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit perform operations.');
                await honorPause(session);
                const requestId = decodeURIComponent(commandMatch[1]);
                if (!REQUEST_ID_PATTERN.test(requestId)) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                sweepCommandExpiries(session, now());
                const command = session.commands.get(requestId);
                if (!command) return fail(res, 404, 'request_not_found', 'There is no perform command with that ID in this session.');
                return sendJson(res, 200, { ok: true, result: commandReceipt(command, now()) });
            }
            const requestMatch = target.match(/^\/requests\/([^/]+)$/);
            if (requestMatch && req.method === 'GET') {
                const session = authedClientSession(sessionId, token);
                if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
                if (!session.scopes.includes('draft')) return fail(res, 403, 'insufficient_scope', 'This pairing does not permit draft operations.');
                await honorPause(session);
                const requestId = decodeURIComponent(requestMatch[1]);
                if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
                    return fail(res, 400, 'invalid_input', 'This studio pairing request has invalid fields.');
                }
                const request = session.requests.get(requestId);
                if (!request) return fail(res, 404, 'request_not_found', 'There is no draft request with that ID in this session.');
                return sendJson(res, 200, { ok: true, result: receipt(request, now()) });
            }
            return fail(res, 405, 'method_not_allowed', 'Method not allowed for this pairing endpoint.');
        }

        const ownerMatch = subpath.match(/^\/owner\/([^/]+)\/(sync|revoke)$/);
        if (ownerMatch && req.method === 'POST') {
            const sessionId = decodeURIComponent(ownerMatch[1]);
            const session = authedOwnerSession(sessionId, bearer(req));
            if (!session) return fail(res, 401, 'unauthorized', 'This studio pairing is invalid, expired or revoked.');
            const body = await parseBody(req, res);
            if (body === undefined) return;

            if (ownerMatch[2] === 'revoke') {
                sessions.delete(sessionId);
                return sendJson(res, 200, { ok: true, result: { revoked: true } });
            }

            const { snapshot, ack, commandAck, commandUpdate } = body ?? {};
            if (!validSnapshot(snapshot)) {
                return fail(res, 400, 'invalid_input', 'snapshot must include a revision, all five text tracks and well-formed shared lanes.');
            }
            if (ack !== undefined && !validAck(ack)) {
                return fail(res, 400, 'invalid_input', 'ack must be {requestId, status: staged|rejected, reason?, diagnostics?}.');
            }
            if (commandAck !== undefined && !validCommandAckV12(commandAck)) {
                return fail(res, 400, 'invalid_input', 'commandAck must be {requestId, status: scheduled|rejected, reason?}.');
            }
            if (commandUpdate !== undefined && !validCommandUpdate(commandUpdate)) {
                return fail(res, 400, 'invalid_input', 'commandUpdate must be {requestId, status: completed|cancelled, reason?}.');
            }
            sweepRequestExpiries(session, now());
            sweepCommandExpiries(session, now());
            if (
                snapshot.revision < session.snapshot.revision ||
                (snapshot.revision === session.snapshot.revision && TRACK_IDS.some((id) => snapshot.tracks[id] !== session.snapshot.tracks[id]))
            ) {
                return fail(res, 409, 'revision_conflict', 'This browser snapshot no longer matches the latest session revision.');
            }
            for (const lane of LANES) {
                const previous = session.snapshot[lane];
                const next = snapshot[lane];
                if (previous && next && laneSnapshotRevision(lane, next) < laneSnapshotRevision(lane, previous)) {
                    return fail(res, 409, 'revision_conflict', 'This browser snapshot no longer matches the latest session revision.');
                }
            }
            if (ack) {
                const targetRequest = session.requests.get(ack.requestId);
                const completingReview = targetRequest?.status === 'staged' && ['applied', 'armed', 'rejected'].includes(ack.status);
                if (!targetRequest || !targetRequest.delivered || (!completingReview && !['pending', 'expired', ack.status].includes(targetRequest.status))) {
                    return fail(res, 409, 'invalid_ack', 'The browser cannot acknowledge this draft status.');
                }
                if (targetRequest.status === 'pending' || completingReview) {
                    targetRequest.status = ack.status;
                    targetRequest.reason = ack.reason;
                    targetRequest.diagnostics = ack.diagnostics;
                }
            }
            let commandAckResult;
            if (commandAck) {
                const targetCommand = session.commands.get(commandAck.requestId);
                const accepted = session.scopes.includes('perform')
                    && Boolean(targetCommand)
                    && targetCommand.delivered
                    && targetCommand.status === 'pending'
                    && targetCommand.expiresAt > now();
                if (accepted) {
                    targetCommand.status = commandAck.status;
                    if (commandAck.status === 'armed') targetCommand.targetBar = commandAck.targetBar;
                    targetCommand.reason = commandAck.reason;
                }
                commandAckResult = { requestId: commandAck.requestId, accepted };
            }
            if (commandUpdate) {
                const targetCommand = session.commands.get(commandUpdate.requestId);
                if (
                    targetCommand
                    && targetCommand.delivered
                    && ((targetCommand.command.type === 'dj' && targetCommand.command.action === 'perform_transition' && targetCommand.status === 'scheduled')
                        || (targetCommand.command.type === 'cue' && targetCommand.command.action === 'arm' && targetCommand.status === 'armed'))
                ) {
                    targetCommand.status = commandUpdate.status;
                    if (commandUpdate.status === 'applied') targetCommand.actualBar = commandUpdate.actualBar;
                    targetCommand.reason = commandUpdate.reason;
                }
            }
            session.snapshot = cloneJson(snapshot);
            session.lastBrowserSyncAt = now();

            let pending = null;
            for (const request of session.requests.values()) {
                if (request.status === 'pending' && !pending) pending = request;
            }
            if (pending) {
                let stale;
                if (pending.kind === 'track' || pending.kind === 'multi_track') {
                    stale = pending.draft.baseRevision !== snapshot.revision;
                } else if (pending.kind === 'range') {
                    stale = pending.draft.baseRevision !== snapshot.revision
                        || !spliceRange(snapshot.tracks[pending.draft.trackId], pending.draft).ok;
                } else if (pending.kind === 'setlist' || pending.kind === 'dj') {
                    stale = false;
                } else {
                    const sharedRevision = laneRevision(session, pending.kind);
                    stale = sharedRevision === null || pending.draft.plan.baseRevision !== sharedRevision;
                }
                if (stale) {
                    pending.status = 'rejected';
                    pending.reason = AUTO_REJECT_REASON;
                    pending = null;
                } else {
                    pending.delivered = true;
                }
            }

            let deliveredCommand = null;
            if (session.scopes.includes('perform')) {
                const nextCommand = [...session.commands.values()]
                    .filter((entry) => entry.status === 'pending' && entry.expiresAt > now())
                    .sort((a, b) => a.createdAt - b.createdAt)[0];
                if (nextCommand) {
                    nextCommand.delivered = true;
                    deliveredCommand = {
                        requestId: nextCommand.requestId,
                        command: cloneJson(nextCommand.command),
                        ttlMs: Math.max(0, nextCommand.expiresAt - now()),
                    };
                }
            }
            const includeCommandField = session.scopes.includes('perform') || commandAckResult !== undefined;
            return sendJson(res, 200, {
                ok: true,
                result: {
                    paired: session.clientTokenHash !== undefined,
                    pending: pending ? pendingItem(pending) : null,
                    ...(includeCommandField ? { command: deliveredCommand } : {}),
                    ...(commandAckResult ? { commandAckResult } : {}),
                },
            });
        }

        return fail(res, 404, 'not_found', 'Unknown contract route.');

        async function honorPause(session) {
            const wait = (session.pauseUntil ?? 0) - now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        }
    }

    const server = createServer((req, res) => {
        handle(req, res).catch((error) => {
            process.stderr.write(`mock-server internal error: ${error?.stack ?? error}\n`);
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
    const { server, url } = await startMockStudioServer({ port });
    process.stdout.write(
        `Simulated hosted Studio API listening on ${url}${API_PREFIX}\n` +
        `  allowed browser origins: ${[DEMO_ORIGIN, 'http://127.0.0.1:3000'].join(', ')}\n` +
        '  IDE routes:   POST /pair/redeem | GET /sessions/{id}/project | POST /sessions/{id}/drafts | GET /sessions/{id}/requests/{requestId}\n' +
        '                POST /sessions/{id}/commands | GET /sessions/{id}/commands/{requestId} (perform scope)\n' +
        '                POST /sessions/{id}/<arrange|ssnn|voice|mixer|dj>-drafts | POST /sessions/{id}/multi-track-drafts | POST /sessions/{id}/range-drafts (draft scope)\n' +
        '  Owner routes: POST /pair/start  | POST /owner/{id}/sync      | POST /owner/{id}/revoke\n' +
        '  Pair from the browser page, redeem the one-use code with the client, then propose drafts.\n' +
        '  test-only control: POST /_mock/control\n' +
        'This is a simulator for client development, not the real hosted server.\n',
    );
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

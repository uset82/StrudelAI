import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StudioPairingBroker, StudioPairingError } from './pairing';

const BODY_LIMIT = 1_600_000; // Tracks, editor and acknowledgement source with JSON escaping.
const UUID = '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}';
const OWNER_PATH = new RegExp(`^/v1/owner/(${UUID})/(sync|revoke)$`);
const AGENT_PATH = new RegExp(`^/v1/sessions/(${UUID})/(project|drafts|arrange-drafts|ssnn-drafts|voice-drafts|mixer-drafts|garden-variations|editor-commands|disconnect|requests/([A-Za-z0-9_-]{1,80}))$`);

function isLoopbackOrigin(origin: string) {
    try {
        const url = new URL(origin);
        return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin === origin;
    } catch {
        return false;
    }
}

function readBearer(request: IncomingMessage): string | undefined {
    const match = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
    return match?.[1];
}

async function readJson(req: IncomingMessage) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        throw new StudioPairingError('invalid_content_type', 'Studio pairing requires application/json.', 415);
    }
    if (Number(req.headers['content-length']) > BODY_LIMIT) {
        throw new StudioPairingError('body_limit', 'Studio pairing body is too large.', 413);
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > BODY_LIMIT) throw new StudioPairingError('body_limit', 'Studio pairing body is too large.', 413);
        chunks.push(buffer);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch {
        throw new StudioPairingError('invalid_json', 'Studio pairing request is not valid JSON.', 400);
    }
}

function send(response: ServerResponse, status: number, body?: object) {
    response.statusCode = status;
    if (body !== undefined) {
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.end(JSON.stringify(body));
    } else {
        response.end();
    }
}

/** Caller must bind to 127.0.0.1. Runtime guards reject other Host and remote-address values. */
export function createStudioPairingHttpServer(origins: string | readonly string[], broker = new StudioPairingBroker()) {
    const browserOrigins = new Set(typeof origins === 'string' ? [origins] : origins);
    if (!browserOrigins.size || [...browserOrigins].some((origin) => !isLoopbackOrigin(origin))) {
        throw new Error('Expected exact loopback HTTP browser origins.');
    }

    const server = createServer({ requestTimeout: 8_000, headersTimeout: 5_000, keepAliveTimeout: 3_000 }, async (request, response) => {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.setHeader('Vary', 'Origin');
        try {
            const address = server.address();
            const host = address && typeof address !== 'string' ? `127.0.0.1:${address.port}` : undefined;
            if (request.socket.remoteAddress !== '127.0.0.1' || !host || request.headers.host !== host ||
                ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((header) => header in request.headers)) {
                throw new StudioPairingError('invalid_host', 'Only direct IPv4 loopback requests are served.', 403);
            }
            const path = request.url ?? '';
            const method = request.method;
            const owner = path.match(OWNER_PATH);
            const browser = Boolean(owner || path === '/v1/pair/start');
            const origin = request.headers.origin;
            if (browser && origin && browserOrigins.has(origin)) {
                response.setHeader('Access-Control-Allow-Origin', origin);
                if (method === 'OPTIONS') {
                    // The owner browser preflights its JSON POST and bearer header.
                    // Never emit this CORS grant on the terminal/agent routes.
                    if (request.headers['access-control-request-method'] !== 'POST') {
                        throw new StudioPairingError('invalid_method', 'This browser endpoint requires POST.', 405);
                    }
                    response.setHeader('Access-Control-Allow-Methods', 'POST');
                    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
                    if (request.headers['access-control-request-private-network'] === 'true') {
                        response.setHeader('Access-Control-Allow-Private-Network', 'true');
                    }
                    return send(response, 204);
                }
            } else if (browser || request.headers.origin !== undefined) {
                // Browser contexts must always use the consent channel; never grant CORS for agent tokens.
                throw new StudioPairingError('invalid_origin', 'This origin is not authorized for this pairing operation.', 403);
            }
            const token = readBearer(request);
            let result;
            if (method === 'POST' && path === '/v1/pair/start') {
                result = broker.consent(await readJson(request), origin);
            } else if (method === 'POST' && path === '/v1/pair/redeem') {
                result = broker.redeem(await readJson(request));
            } else if (method === 'POST' && owner?.[2] === 'sync') {
                result = broker.sync(owner[1], token, await readJson(request), origin);
            } else if (method === 'POST' && owner?.[2] === 'revoke') {
                request.resume();
                result = broker.revoke(owner[1], token, origin);
            } else {
                const agent = path.match(AGENT_PATH);
                if (method === 'GET' && agent?.[2] === 'project') result = broker.inspect(agent[1], token);
                else if (method === 'POST' && agent?.[2] === 'drafts') result = broker.submitDraft(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'arrange-drafts') result = broker.submitArrangementDraft(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'ssnn-drafts') result = broker.submitSsnnDraft(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'voice-drafts') result = broker.submitVoiceDraft(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'mixer-drafts') result = broker.submitMixerDraft(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'garden-variations') result = broker.submitGardenVariation(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'editor-commands') result = broker.submitEditorCommand(agent[1], token, await readJson(request));
                else if (method === 'POST' && agent?.[2] === 'disconnect') {
                    request.resume();
                    result = broker.disconnect(agent[1], token);
                } else if (method === 'GET' && agent?.[3]) result = broker.status(agent[1], token, agent[3]);
                else throw new StudioPairingError('not_found', 'This studio pairing endpoint is unavailable.', 404);
            }
            return send(response, 200, { ok: true, result });
        } catch (error) {
            const failure = error instanceof StudioPairingError ? error : new StudioPairingError('internal_error', 'The local pairing broker could not fulfill this request.', 500);
            if (!request.complete) {
                response.setHeader('Connection', 'close');
                request.resume();
            }
            return send(response, failure.status, { ok: false, error: { code: failure.code, message: failure.message, ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}) } });
        }
    });
    server.setTimeout(8_000, (socket) => socket.destroy());
    server.maxConnections = 48;
    return server;
}

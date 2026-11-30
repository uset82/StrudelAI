import { STUDIO_TRACKS } from './commands';
import { STUDIO_HOSTED_API_PREFIX } from './hosted/types';

export const STUDIO_HOSTED_CONTRACT = {
    basePath: STUDIO_HOSTED_API_PREFIX,
    versions: ['1', '1.1'],
    extensions: { perform: { since: '1.1', requiredScope: 'perform' } },
} as const;

type Schema = Readonly<Record<string, unknown>>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const strict = <T extends Record<string, Schema>>(properties: T, required: readonly (keyof T)[] = Object.keys(properties)) =>
    ({ type: 'object', additionalProperties: false, required, properties }) as const;
const text = { type: 'string' } as const;
const sessionId = { ...text, format: 'uuid' } as const;
const requestId = { ...text, pattern: '^[A-Za-z0-9_-]{1,80}$' } as const;
const pairCode = { ...text, pattern: '^[A-Za-z0-9_-]{24}$', description: 'Short-lived single-use code. Keep it out of URLs and logs.' } as const;
const credential = { ...text, pattern: '^[A-Za-z0-9_-]{43}$', description: 'Opaque credential. Keep it out of URLs and logs.' } as const;
const revision = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const expiresAt = { type: 'integer', minimum: 0, description: 'Expiry in Unix epoch milliseconds.' } as const;
const source = { ...text, maxLength: 4096 } as const;
const trackId = { ...text, enum: STUDIO_TRACKS } as const;
const trackSource = { ...text, maxLength: 32_768 } as const;
const absent = { type: 'null' } as const;
const nullable = (name: string) => ({ anyOf: [ref(name), absent] });
const either = (...names: string[]) => ({ oneOf: names.map(ref) });

const v1Scopes = { type: 'array', minItems: 1, maxItems: 2, uniqueItems: true, items: { ...text, enum: ['read', 'draft'] } } as const;
const performScopes = {
    type: 'array', minItems: 1, maxItems: 3, uniqueItems: true,
    items: { ...text, enum: ['read', 'draft', 'perform'] },
    contains: { const: 'perform' },
    description: 'The owner explicitly opts into perform in the browser; it is not implied by read or draft.',
} as const;
const pairStart = { scopes: v1Scopes, snapshot: ref('HostedSnapshot'), projectId: requestId };
const redeemed = { sessionId, token: credential, scopes: v1Scopes, expiresAt };
const draft = { requestId, trackId, source, baseRevision: revision };
const sync = { snapshot: ref('HostedSnapshot'), ack: ref('HostedDraftAck') };
const syncResult = { paired: { type: 'boolean' }, pending: nullable('HostedPendingDraft') };
const commandReason = { ...text, maxLength: 120, description: 'Optional rejection reason, including user_action_required (audio locked) or late (not enough time remains).' };

export const STUDIO_HOSTED_SCHEMAS = {
    HostedError: strict({ ok: { const: false }, error: strict({ code: text, message: text }) }),
    HostedSnapshot: strict({
        revision,
        tracks: strict(Object.fromEntries(STUDIO_TRACKS.map((id) => [id, trackSource])), STUDIO_TRACKS),
    }),
    HostedPairStart: strict(pairStart, ['scopes', 'snapshot']),
    HostedPairStartWithPerform: strict({ ...pairStart, scopes: performScopes }, ['scopes', 'snapshot']),
    HostedPairStarted: strict({ sessionId, ownerToken: credential, code: pairCode, expiresAt, pairExpiresAt: expiresAt }),
    HostedRedeem: strict({ code: pairCode }),
    HostedRedeemed: strict(redeemed),
    HostedRedeemedWithPerform: strict({ ...redeemed, scopes: performScopes }),
    HostedDraft: strict(draft),
    HostedDraftReceipt: strict({
        requestId, status: { ...text, enum: ['pending', 'staged', 'rejected', 'expired'] }, expiresAt,
        reason: { ...text, maxLength: 120 },
    }, ['requestId', 'status', 'expiresAt']),
    HostedPendingDraft: strict({ ...draft, expiresAt }),
    HostedDraftAck: strict({
        requestId, status: { ...text, enum: ['staged', 'rejected'] }, reason: { ...text, maxLength: 120 },
    }, ['requestId', 'status']),
    HostedSync: strict(sync, ['snapshot']),
    HostedSyncWithCommandAck: strict({ ...sync, commandAck: ref('HostedCommandAck') }, ['snapshot', 'commandAck']),
    HostedSynced: strict(syncResult),
    HostedSyncedWithPerform: strict({
        ...syncResult, command: nullable('HostedCommandDelivery'), commandAckResult: ref('HostedCommandAckResult'),
    }, ['paired', 'pending', 'command']),
    HostedRevoked: strict({ revoked: { const: true } }),
    HostedTransportCommand: strict({ type: { const: 'transport' }, action: { ...text, enum: ['start', 'stop'] } }),
    HostedCommand: strict({ requestId, command: ref('HostedTransportCommand') }),
    HostedCommandReceipt: strict({
        requestId, status: { ...text, enum: ['pending', 'scheduled', 'rejected', 'expired'] }, expiresAt, reason: commandReason,
    }, ['requestId', 'status', 'expiresAt']),
    HostedCommandDelivery: strict({
        requestId,
        command: ref('HostedTransportCommand'),
        ttlMs: { type: 'integer', minimum: 0, description: 'Remaining lifetime in milliseconds, not a fresh TTL.' },
    }),
    HostedCommandAck: strict({
        requestId, status: { ...text, enum: ['scheduled', 'rejected'] }, reason: commandReason,
    }, ['requestId', 'status']),
    HostedCommandAckResult: strict({ requestId, accepted: { type: 'boolean' } }),
} as const;

export const STUDIO_HOSTED_SECURITY = {
    HostedOwnerBearer: {
        type: 'http', scheme: 'bearer', description: 'Browser owner token from pair/start, valid only for its session and the exact paired Origin.',
    },
    HostedClientBearer: {
        type: 'http', scheme: 'bearer', description: 'External client token from pair/redeem. Do not send an Origin header.',
    },
} as const;

const content = <T extends Schema>(schema: T) => ({ 'application/json': { schema } });
const requestBody = (schema: Schema) => ({ required: true, content: content(schema) });
const origin = {
    in: 'header', name: 'Origin', required: true, schema: text,
    description: 'The browser supplies its exact configured origin. Owner sync/revoke require the original pairing origin.',
} as const;
const sessionPath = { in: 'path', name: 'id', required: true, schema: sessionId } as const;
const requestPath = { in: 'path', name: 'requestId', required: true, schema: requestId } as const;
const noAuth = [] as const;
const ownerAuth = [{ HostedOwnerBearer: [] }] as const;
const clientAuth = [{ HostedClientBearer: [] }] as const;
const v1 = { 'x-studio-contract-version': '1' } as const;
const v11 = { 'x-studio-contract-version': '1.1' } as const;
const compatibleExtension = { ...v1, 'x-studio-additive-extension': '1.1' } as const;

const responseHeaders = {
    'Cache-Control': { schema: { const: 'no-store' } },
    'X-Content-Type-Options': { schema: { const: 'nosniff' } },
    'Referrer-Policy': { schema: { const: 'no-referrer' } },
} as const;
const bodyErrors = {
    '413': 'body_limit: Request body exceeded the configured limit.',
    '415': 'invalid_content_type: A JSON request body is required.',
} as const;
const authError = 'unauthorized: Missing, invalid, expired, or revoked session credentials.';
const ownerForbidden = 'invalid_origin or insecure_transport: Use an exact configured browser origin and secure transport.';
const clientForbidden = 'insufficient_scope, invalid_origin, or insecure_transport: Use the required scope and secure transport; external clients must not send Origin.';

const responses = <T extends Schema>(success: T, errors: Readonly<Record<string, string>> = {}) => ({
    '200': { description: 'Successful result.', headers: responseHeaders, content: content(strict({ ok: { const: true }, result: success })) },
    ...Object.fromEntries(Object.entries({
        '400': 'invalid_input: Invalid data or a forbidden URL query.',
        '404': 'not_found: Endpoint unavailable, including when pairing is disabled.',
        '429': 'rate_limited: Too many pairing requests.',
        '500': 'An internal error prevented the operation.',
        '503': 'Storage is unavailable or the hosted service is not configured.',
        ...errors,
    }).map(([status, description]) => [status, { description, headers: responseHeaders, content: content(ref('HostedError')) }])),
});

const preflight = (operationId: string) => ({
    ...v1, operationId, summary: 'Check a browser owner POST from the configured origin', security: noAuth,
    parameters: [origin, { in: 'header', name: 'Access-Control-Request-Method', required: true, schema: { const: 'POST' } }],
    responses: {
        '204': {
            description: 'Origin allowed for POST with Authorization and Content-Type.',
            headers: {
                'Access-Control-Allow-Origin': { schema: text },
                'Access-Control-Allow-Methods': { schema: { const: 'POST' } },
                'Access-Control-Allow-Headers': { schema: { const: 'Authorization, Content-Type' } },
            },
        },
        '403': { description: ownerForbidden, content: content(ref('HostedError')) },
        '404': { description: 'Pairing is disabled or the endpoint is unavailable.', content: content(ref('HostedError')) },
        '405': { description: 'The requested preflight method must be POST.', content: content(ref('HostedError')) },
        '503': { description: 'Storage is unavailable or the hosted service is not configured.', content: content(ref('HostedError')) },
    },
});

const base = STUDIO_HOSTED_CONTRACT.basePath;

export const STUDIO_HOSTED_PATHS = {
    [`${base}/pair/start` as const]: {
        post: {
            ...compatibleExtension, operationId: 'startHostedStudioPairing',
            summary: 'Start a pairing from the Studio browser', security: noAuth, parameters: [origin],
            requestBody: requestBody(either('HostedPairStart', 'HostedPairStartWithPerform')),
            responses: responses(ref('HostedPairStarted'), {
                ...bodyErrors, '403': ownerForbidden, '429': 'capacity or rate_limited: No pairing capacity or too many requests.',
            }),
        },
        options: preflight('checkHostedStudioPairStartOrigin'),
    },
    [`${base}/pair/redeem` as const]: {
        post: {
            ...compatibleExtension, operationId: 'redeemHostedStudioPairing',
            summary: 'Redeem a code once from an external client without an Origin header', security: noAuth,
            requestBody: requestBody(ref('HostedRedeem')),
            responses: responses(either('HostedRedeemed', 'HostedRedeemedWithPerform'), {
                ...bodyErrors, '401': 'invalid_pair_code: Code was invalid, expired, or previously redeemed.',
                '403': 'invalid_origin or insecure_transport: No Origin header is accepted; use secure transport.',
            }),
        },
    },
    [`${base}/owner/{id}/sync` as const]: {
        parameters: [sessionPath],
        post: {
            ...compatibleExtension, operationId: 'syncHostedStudioOwner',
            summary: 'Publish a browser snapshot and exchange pending work and acknowledgements',
            description: 'The v1 draft acknowledgement only stages work for review. With perform (v1.1), the browser receives at most one command and executes it only if the matching scheduled acknowledgement was accepted while the pairing is still valid, audio is already unlocked, and time remains.',
            security: ownerAuth, parameters: [origin],
            requestBody: requestBody(either('HostedSync', 'HostedSyncWithCommandAck')),
            responses: responses(either('HostedSynced', 'HostedSyncedWithPerform'), {
                ...bodyErrors, '401': authError, '403': ownerForbidden,
                '409': 'invalid_ack or revision_conflict: The draft acknowledgement or snapshot is stale or invalid.',
            }),
        },
        options: preflight('checkHostedStudioOwnerSyncOrigin'),
    },
    [`${base}/owner/{id}/revoke` as const]: {
        parameters: [sessionPath],
        post: {
            ...v1, operationId: 'revokeHostedStudioPairing',
            summary: 'Revoke a pairing immediately, invalidating credentials and pending work', security: ownerAuth, parameters: [origin],
            responses: responses(ref('HostedRevoked'), { '401': authError, '403': ownerForbidden }),
        },
        options: preflight('checkHostedStudioOwnerRevokeOrigin'),
    },
    [`${base}/sessions/{id}/project` as const]: {
        parameters: [sessionPath],
        get: {
            ...v1, operationId: 'getHostedStudioProject', 'x-studio-required-scope': 'read',
            summary: 'Read the authorised project revision and five track source strings', security: clientAuth,
            responses: responses(ref('HostedSnapshot'), { '401': authError, '403': clientForbidden }),
        },
    },
    [`${base}/sessions/{id}/drafts` as const]: {
        parameters: [sessionPath],
        post: {
            ...v1, operationId: 'queueHostedStudioDraft', 'x-studio-required-scope': 'draft',
            summary: 'Propose a draft for browser review without changing the project', security: clientAuth,
            requestBody: requestBody(ref('HostedDraft')),
            responses: responses(ref('HostedDraftReceipt'), {
                ...bodyErrors, '401': authError, '403': clientForbidden,
                '409': 'request_conflict, revision_conflict, or draft_pending: Different content reused a request ID, the revision is stale, or another draft is pending.',
                '422': 'invalid_draft: The source did not pass Studio syntax and limits.',
                '429': 'rate_limited or session_limit: Request rate or per-pairing request limit exceeded.',
            }),
        },
    },
    [`${base}/sessions/{id}/requests/{requestId}` as const]: {
        parameters: [sessionPath, requestPath],
        get: {
            ...v1, operationId: 'getHostedStudioDraftStatus', 'x-studio-required-scope': 'draft',
            summary: 'Read a draft receipt. Staged means awaiting review, not applied.', security: clientAuth,
            responses: responses(ref('HostedDraftReceipt'), {
                '401': authError, '403': clientForbidden, '404': 'not_found or request_not_found: Endpoint or draft unavailable.',
            }),
        },
    },
    [`${base}/sessions/{id}/commands` as const]: {
        parameters: [sessionPath],
        post: {
            ...v11, operationId: 'queueHostedStudioTransport', 'x-studio-required-scope': 'perform',
            summary: 'Queue a short-lived start or stop command without changing tracks or revision',
            description: 'A new command returns pending. An identical retry returns the current receipt without queueing it again. Reusing the same request ID with different content returns request_conflict. No receipt by itself proves playback.',
            security: clientAuth, requestBody: requestBody(ref('HostedCommand')),
            responses: responses(ref('HostedCommandReceipt'), {
                ...bodyErrors, '401': authError, '403': clientForbidden, '409': 'request_conflict: Request ID reused with different command content.',
                '429': 'rate_limited or session_limit: Request rate or per-pairing limit exceeded.',
            }),
        },
    },
    [`${base}/sessions/{id}/commands/{requestId}` as const]: {
        parameters: [sessionPath, requestPath],
        get: {
            ...v11, operationId: 'getHostedStudioTransportStatus', 'x-studio-required-scope': 'perform',
            summary: 'Read the command receipt; scheduled is an acknowledgement, not a playback measurement',
            security: clientAuth, responses: responses(ref('HostedCommandReceipt'), {
                '401': authError, '403': clientForbidden, '404': 'Endpoint or command unavailable.',
            }),
        },
    },
} as const;

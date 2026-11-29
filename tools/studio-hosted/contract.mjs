// Shared contract for the hosted Studio clients (HTTP + MCP) and the simulated server.
// Single source of truth for routes, field rules and the applied-status invariant:
// pending and staged NEVER mean applied; only status "applied" does.

export const API_PREFIX = '/api/studio/v1';

export const TRACK_IDS = Object.freeze(['drums', 'bass', 'melody', 'voice', 'fx']);

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export const MAX_SOURCE_CHARS = 4096;

export const DRAFT_STATUSES = Object.freeze(['pending', 'staged', 'applied', 'rejected']);

// The client derives `applied` from `status` alone and ignores any server-sent
// boolean, so a broken or hostile reply can never make pending look applied.
export function appliedFromStatus(status) {
    return status === 'applied';
}

// Copy of a raw request view with the normalized `applied` flag.
export function normalizeRequestView(view) {
    return { ...view, applied: appliedFromStatus(view?.status) };
}

export function validateDraftInput(draft) {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
        return { ok: false, code: 'invalid_request', message: 'Draft must be an object.' };
    }
    const required = ['requestId', 'trackId', 'baseRevision', 'source'];
    const unknownKeys = Object.keys(draft).filter((key) => !required.includes(key));
    if (unknownKeys.length > 0) {
        return { ok: false, code: 'invalid_request', message: `Unknown draft fields: ${unknownKeys.join(', ')}.` };
    }
    if (typeof draft.requestId !== 'string' || !REQUEST_ID_PATTERN.test(draft.requestId)) {
        return { ok: false, code: 'invalid_request_id', message: 'requestId must match ^[A-Za-z0-9_-]{1,80}$.' };
    }
    if (!TRACK_IDS.includes(draft.trackId)) {
        return { ok: false, code: 'invalid_track', message: `trackId must be one of: ${TRACK_IDS.join(', ')}.` };
    }
    if (!Number.isInteger(draft.baseRevision) || draft.baseRevision < 0) {
        return { ok: false, code: 'invalid_base_revision', message: 'baseRevision must be a non-negative integer.' };
    }
    if (typeof draft.source !== 'string' || draft.source.length === 0 || draft.source.length > MAX_SOURCE_CHARS) {
        return { ok: false, code: 'invalid_source', message: `source must be 1..${MAX_SOURCE_CHARS} characters.` };
    }
    return { ok: true };
}

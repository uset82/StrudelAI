// Shared contract for the hosted Studio clients (HTTP + MCP) and the simulated server.
// Single source of truth for routes, field rules, status semantics and error codes.
//
// Server contract:
// - tracks values are plain Strudel source text: tracks.bass is a string, not an object.
// - draft statuses are pending, staged, rejected and expired. There is NO applied
//   status: application is checked by reading the project revision against the
//   draft's baseRevision.
// - error codes: unauthorized, insufficient_scope, request_conflict, revision_conflict.

export const API_PREFIX = '/api/studio/v1';

export const TRACK_IDS = Object.freeze(['drums', 'bass', 'melody', 'voice', 'fx']);

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export const MAX_SOURCE_CHARS = 4096;

export const DRAFT_STATUSES = Object.freeze(['pending', 'staged', 'rejected', 'expired']);

// Open statuses are the live ones: they can still become applied. rejected and
// expired are terminal and never apply.
export const OPEN_STATUSES = Object.freeze(['pending', 'staged']);

// Application is derived from the NEW revision, never from a status field: an open
// draft whose baseRevision is behind the current project revision has been applied.
export function deriveApplied(request, revision) {
    if (!request || !OPEN_STATUSES.includes(request.status)) return false;
    return Number.isInteger(revision) && Number.isInteger(request.baseRevision) && revision > request.baseRevision;
}

// Server views carry no applied field; strip any stray one so a broken server
// cannot smuggle application state into client views.
export function normalizeRequestView(view) {
    if (!view || typeof view !== 'object') return view;
    const rest = { ...view };
    delete rest.applied;
    return rest;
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

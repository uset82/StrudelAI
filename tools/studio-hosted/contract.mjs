// Shared contract for the hosted Studio clients (HTTP + MCP) and the simulated server.
//
// Contract v1 (frozen; mirrors src/lib/studio/hosted on the server branch):
// - responses: {ok:true,result} / {ok:false,error:{code,message}}.
// - IDE routes (no Origin header; Authorization: Bearer <client token>):
//     POST /pair/redeem {code} -> {sessionId, token, scopes, expiresAt} (single-use code)
//     GET  /sessions/{id}/project [read] -> {revision, tracks:{drums,bass,melody,voice,fx}} (text)
//     POST /sessions/{id}/drafts [draft] {requestId,trackId,baseRevision,source} -> receipt
//     GET  /sessions/{id}/requests/{requestId} [draft] -> receipt (unknown -> request_not_found)
// - v1.1 addition (perform scope; mirrors the real server): short-lived transport commands
//     POST /sessions/{id}/commands [perform] {requestId, command:{type:'transport',action}} -> receipt
//     GET  /sessions/{id}/commands/{requestId} [perform] -> receipt (unknown -> request_not_found)
//     Browser sync gains {commandAck?: {requestId, status:'scheduled'|'rejected', reason?}}
//     and returns command/commandAckResult; commands never mutate tracks or revision.
// - Browser routes (exact Origin + owner token returned by pair/start):
//     POST /pair/start, POST /owner/{id}/sync {snapshot, ack?, commandAck?}, POST /owner/{id}/revoke
// - Receipts: {requestId, status, expiresAt, reason?} — no baseRevision, no applied.
// - Draft statuses: pending | staged | rejected | expired. "staged" is NOT applied.
// - Command statuses: pending | scheduled | rejected | expired. Never applied to tracks.

export const API_PREFIX = '/api/studio/v1';

export const TRACK_IDS = Object.freeze(['drums', 'bass', 'melody', 'voice', 'fx']);

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export const PAIR_CODE_PATTERN = /^[A-Za-z0-9_-]{24}$/;

export const MAX_SOURCE_CHARS = 4096;

export const DRAFT_STATUSES = Object.freeze(['pending', 'staged', 'rejected', 'expired']);

// Open statuses are the live ones. rejected and expired are terminal.
export const OPEN_STATUSES = Object.freeze(['pending', 'staged']);

export const SCOPES = Object.freeze(['read', 'draft', 'perform']);

export const TRANSPORT_ACTIONS = Object.freeze(['start', 'stop']);

export const COMMAND_STATUSES = Object.freeze(['pending', 'scheduled', 'rejected', 'expired']);

// Canonical form of a Studio track source for applied-detection comparisons.
// The browser never stores proposals verbatim: it keeps "expr:" + the source
// normalized by the draft validator (single quotes become double quotes, numbers
// are re-printed, mini-notation is wrapped as m("...") inside note(...)). This
// function maps any of those spellings to one comparable form and NEVER throws.
//
// Rules, in order:
//   1. trim, strip a leading "expr:" and trailing ";" (repeatedly, with re-trims);
//   2. drop whitespace outside quotes — whitespace inside quotes is preserved;
//   3. re-emit every single/double-quoted text as JSON.stringify(value), and every
//      number outside quotes as String(Number(n)) — so 'e2  g2' and "e2  g2" and
//      0.70 and .5 converge;
//   4. unwrap m("...") (identifier m, one quoted text, closing paren) to "..." —
//      the JSON-quoted text stays, so note(m("e2 g2")) becomes note("e2 g2").
export function canonicalStudioSource(input) {
    let text = typeof input === 'string' ? input : String(input ?? '');
    text = text.trim();
    while (/^expr:/i.test(text)) text = text.slice('expr:'.length).trim();
    while (text.endsWith(';')) text = text.slice(0, -1).trim();

    let out = '';
    let index = 0;
    while (index < text.length) {
        const ch = text[index];
        if (ch === '"' || ch === "'") {
            const quote = ch;
            let value = '';
            index += 1;
            while (index < text.length) {
                if (text[index] === '\\' && index + 1 < text.length) {
                    value += text[index] + text[index + 1];
                    index += 2;
                    continue;
                }
                if (text[index] === quote) {
                    index += 1;
                    break;
                }
                value += text[index];
                index += 1;
            }
            out += JSON.stringify(value);
            continue;
        }
        if (/\s/.test(ch)) {
            index += 1;
            continue;
        }
        const rest = text.slice(index);
        const number = rest.match(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/);
        if (number && !/[A-Za-z0-9_$.]/.test(text[index - 1] ?? '')) {
            out += String(Number(number[0]));
            index += number[0].length;
            continue;
        }
        out += ch;
        index += 1;
    }

    const unwrapped = out.replace(/(^|[^A-Za-z0-9_$.])m\("((?:[^"\\]|\\.)*)"\)/g, (all, prefix, value) => `${prefix}"${value}"`);
    // The validator rewrites the bare pattern `silence` to s("~") at the grammar
    // level — a pure textual normalizer cannot produce that mapping, so it is
    // aliased here (the only grammar-level rewrite seen in the reference pairs).
    return unwrapped === 'silence' ? 's("~")' : unwrapped;
}

// Three-valued application detection: true / false / null (unknown).
//
// `sent` is {trackId, baseRevision, source} recorded in THIS process when it
// proposed the draft. Without that memory the only safe answer is null: never
// guess. applied:true requires ALL of:
//   - the receipt status is still open (pending or staged),
//   - the published revision moved past the proposed baseRevision,
//   - the published track matches the proposed source in canonical form — the
//     browser stores its own normalization ("expr:" + validator output), so a
//     literal comparison would never match.
// A revision bump caused by an edit in another track does NOT count, because the
// published track would not match the proposed source.
export function deriveApplied(sent, receipt, snapshot) {
    if (!sent) return null;
    if (!receipt || !OPEN_STATUSES.includes(receipt.status)) return false;
    if (!snapshot || !Number.isInteger(snapshot.revision) || !snapshot.tracks) return false;
    if (!(snapshot.revision > sent.baseRevision)) return false;
    const published = snapshot.tracks[sent.trackId];
    return canonicalStudioSource(published) === canonicalStudioSource(sent.source);
}

// Server views carry no applied field; strip any stray one so a broken server
// cannot smuggle application state into client views.
export function normalizeRequestView(view) {
    if (!view || typeof view !== 'object') return view;
    const rest = { ...view };
    delete rest.applied;
    return rest;
}

// The client talks to https:// anywhere, or plain http:// on loopback only
// (127.0.0.1, localhost, [::1]) — credentials never travel to other http hosts.
export function validateBaseUrl(baseUrl) {
    if (typeof baseUrl !== 'string' || baseUrl.length === 0) {
        return { ok: false, reason: 'baseUrl is required.' };
    }
    let url;
    try {
        url = new URL(baseUrl);
    } catch {
        return { ok: false, reason: 'baseUrl must be a valid URL.' };
    }
    if (url.protocol === 'https:') return { ok: true };
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
        return { ok: true };
    }
    return { ok: false, reason: 'baseUrl must use https:// or loopback http:// (127.0.0.1, localhost, [::1]).' };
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

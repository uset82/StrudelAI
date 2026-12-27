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

export const DRAFT_STATUSES = Object.freeze(['pending', 'armed', 'staged', 'applied', 'rejected', 'expired']);

// Open statuses are the live ones. rejected and expired are terminal.
export const OPEN_STATUSES = Object.freeze(['pending', 'staged', 'armed', 'applied']);

export const SCOPES = Object.freeze(['read', 'draft', 'perform']);

export const TRANSPORT_ACTIONS = Object.freeze(['start', 'stop']);
export const TAKE_CONTROLS = Object.freeze(['start', 'stop', 'save_loop', 'go_back']);

/**
 * v1.2 + Phase 4 command statuses.
 */
export const COMMAND_STATUSES = Object.freeze(['pending', 'scheduled', 'armed', 'applied', 'rejected', 'expired', 'completed', 'cancelled']);

export const SETLIST_ROUTE = 'setlist-drafts';
export const CUE_ACTIONS = Object.freeze(['arm', 'cancel']);

// ---------------------------------------------------------------------------------------------
// v1.2 lane parity (mirrors src/lib/studio/hostedLanes.ts; shapes are copied here because
// the clients are zero-dependency .mjs and must not import the TypeScript server module).

export const LANES = Object.freeze(['arrangement', 'ssnn', 'voice', 'mixer', 'dj']);

/** Path segment under /sessions/{id}/ for each lane's draft route. */
export const LANE_ROUTES = Object.freeze({
    arrangement: 'arrange-drafts',
    ssnn: 'ssnn-drafts',
    voice: 'voice-drafts',
    mixer: 'mixer-drafts',
    dj: 'dj-drafts',
});

/** Error code (HTTP 409) when the browser is not sharing that lane. */
export const LANE_UNAVAILABLE_CODES = Object.freeze({
    arrangement: 'arrangement_unavailable',
    ssnn: 'ssnn_unavailable',
    voice: 'voice_unavailable',
    mixer: 'mixer_unavailable',
    dj: 'dj_unavailable',
});

/** Stale-plan checks compare plan.baseRevision with the lane revision; DJ plans name decks instead. */
export const LANE_HAS_BASE_REVISION = Object.freeze({
    arrangement: true,
    ssnn: true,
    voice: true,
    mixer: true,
    dj: false,
});

export const MULTI_TRACK_ROUTE = 'multi-track-drafts';

export const MULTI_TRACK_MIN = 2;

export const MULTI_TRACK_MAX = TRACK_IDS.length;

export const RANGE_ROUTE = 'range-drafts';

export const RANGE_OFFSET_MAX = 32_768;

export const RANGE_TEXT_MAX = 4096;

export const RANGE_RESULT_MAX = 4096;

export const MAX_DIAGNOSTICS = 10;

export const DIAGNOSTIC_MESSAGE_MAX = 200;

export const DJ_DECKS = Object.freeze(['A', 'B']);

export const DJ_ACTIONS = Object.freeze(['play', 'perform_transition', 'stop']);

/** Reasons a browser may reject a perform command with (v1.2 ack refinement). */
export const COMMAND_REJECT_REASONS = Object.freeze([
    'user_action_required',
    'late',
    'plan_not_ready',
    'deck_not_playing',
    'not_shared',
    'setlist_not_approved',
    'draft_not_approved',
    'cue_already_fired',
    'no_active_take',
    'slot_not_found',
    'slot_deadline_passed',
    'constraint_violation',
    'control_expired',
    'rate_cap_exceeded',
    'invalid_draft',
]);

/** Reasons a browser may cancel a scheduled perform_transition with. */
export const COMMAND_CANCEL_REASONS = Object.freeze(['manual_override', 'stopped', 'revoked']);

export const LANE_UNAVAILABLE = Object.freeze(
    Object.fromEntries(LANES.map((lane) => [LANE_UNAVAILABLE_CODES[lane], lane])),
);

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** GET /project also carries the shared lane snapshots; the DJ one is what hosted_dj_read reads. */
export function isHostedDjSnapshot(value) {
    return isPlainObject(value)
        && Number.isInteger(value.djRevision) && value.djRevision >= 0
        && isPlainObject(value.decks)
        && DJ_DECKS.every((deck) => isPlainObject(value.decks[deck])
            && (value.decks[deck].assetId === null || ['dj-demo-extended', 'dj-demo-drama'].includes(value.decks[deck].assetId))
            && typeof value.decks[deck].playing === 'boolean')
        && typeof value.crossfader === 'number' && value.crossfader >= 0 && value.crossfader <= 1
        && isPlainObject(value.automation)
        && ['idle', 'scheduled', 'running'].includes(value.automation.state);
}

/**
 * Request envelope for POST /sessions/{id}/<lane>-drafts: {requestId, plan}. The plan's
 * internals are validated by the real server; the clients only enforce its version and
 * the baseRevision the route compares, so a bad plan still surfaces as invalid_input.
 */
export function validateLaneRequest(lane, request) {
    if (!LANES.includes(lane)) {
        return { ok: false, code: 'invalid_lane', message: `lane must be one of: ${LANES.join(', ')}.` };
    }
    if (!isPlainObject(request)) {
        return { ok: false, code: 'invalid_request', message: 'Lane request must be an object.' };
    }
    const unknownKeys = Object.keys(request).filter((key) => key !== 'requestId' && key !== 'plan');
    if (unknownKeys.length > 0) {
        return { ok: false, code: 'invalid_request', message: `Unknown lane request fields: ${unknownKeys.join(', ')}.` };
    }
    if (typeof request.requestId !== 'string' || !REQUEST_ID_PATTERN.test(request.requestId)) {
        return { ok: false, code: 'invalid_request_id', message: 'requestId must match ^[A-Za-z0-9_-]{1,80}$.' };
    }
    if (!isPlainObject(request.plan) || request.plan.version !== 1) {
        return { ok: false, code: 'invalid_plan', message: 'plan must be a version 1 object.' };
    }
    if (LANE_HAS_BASE_REVISION[lane] && (!Number.isInteger(request.plan.baseRevision) || request.plan.baseRevision < 0)) {
        return { ok: false, code: 'invalid_plan', message: 'plan.baseRevision must be a non-negative integer.' };
    }
    return { ok: true };
}

/** Request body for POST /sessions/{id}/multi-track-drafts. */
export function validateMultiTrackRequest(request) {
    if (!isPlainObject(request)) {
        return { ok: false, code: 'invalid_request', message: 'Multi-track request must be an object.' };
    }
    const unknownKeys = Object.keys(request).filter((key) => key !== 'requestId' && key !== 'baseRevision' && key !== 'edits');
    if (unknownKeys.length > 0) {
        return { ok: false, code: 'invalid_request', message: `Unknown multi-track request fields: ${unknownKeys.join(', ')}.` };
    }
    if (typeof request.requestId !== 'string' || !REQUEST_ID_PATTERN.test(request.requestId)) {
        return { ok: false, code: 'invalid_request_id', message: 'requestId must match ^[A-Za-z0-9_-]{1,80}$.' };
    }
    if (!Number.isInteger(request.baseRevision) || request.baseRevision < 0) {
        return { ok: false, code: 'invalid_base_revision', message: 'baseRevision must be a non-negative integer.' };
    }
    if (!Array.isArray(request.edits) || request.edits.length < MULTI_TRACK_MIN || request.edits.length > MULTI_TRACK_MAX) {
        return { ok: false, code: 'invalid_edits', message: `edits must contain ${MULTI_TRACK_MIN} to ${MULTI_TRACK_MAX} tracks.` };
    }
    const seen = new Set();
    for (const edit of request.edits) {
        if (!isPlainObject(edit) || Object.keys(edit).some((key) => key !== 'trackId' && key !== 'source')) {
            return { ok: false, code: 'invalid_edits', message: 'Each edit must be a {trackId, source} object.' };
        }
        if (!TRACK_IDS.includes(edit.trackId) || seen.has(edit.trackId)) {
            return { ok: false, code: 'invalid_edits', message: `Each track must occur exactly once: ${TRACK_IDS.join(', ')}.` };
        }
        if (typeof edit.source !== 'string' || edit.source.length > MAX_SOURCE_CHARS) {
            return { ok: false, code: 'invalid_edits', message: `source must be a string of at most ${MAX_SOURCE_CHARS} characters.` };
        }
        seen.add(edit.trackId);
    }
    return { ok: true };
}

/** Request body for POST /sessions/{id}/range-drafts (mirrors hostedRangeDraftRequestSchema). */
export function validateRangeRequest(request) {
    if (!isPlainObject(request)) {
        return { ok: false, code: 'invalid_request', message: 'Range request must be an object.' };
    }
    const allowed = ['requestId', 'trackId', 'baseRevision', 'start', 'end', 'expected', 'replacement'];
    const unknownKeys = Object.keys(request).filter((key) => !allowed.includes(key));
    if (unknownKeys.length > 0) {
        return { ok: false, code: 'invalid_request', message: `Unknown range request fields: ${unknownKeys.join(', ')}.` };
    }
    if (typeof request.requestId !== 'string' || !REQUEST_ID_PATTERN.test(request.requestId)) {
        return { ok: false, code: 'invalid_request_id', message: 'requestId must match ^[A-Za-z0-9_-]{1,80}$.' };
    }
    if (!TRACK_IDS.includes(request.trackId)) {
        return { ok: false, code: 'invalid_track', message: `trackId must be one of: ${TRACK_IDS.join(', ')}.` };
    }
    if (!Number.isSafeInteger(request.baseRevision) || request.baseRevision < 0) {
        return { ok: false, code: 'invalid_base_revision', message: 'baseRevision must be a non-negative integer.' };
    }
    if (!Number.isSafeInteger(request.start) || request.start < 0 || request.start > RANGE_OFFSET_MAX) {
        return { ok: false, code: 'invalid_range', message: `start must be an integer in 0..${RANGE_OFFSET_MAX}.` };
    }
    if (!Number.isSafeInteger(request.end) || request.end < 0 || request.end > RANGE_OFFSET_MAX) {
        return { ok: false, code: 'invalid_range', message: `end must be an integer in 0..${RANGE_OFFSET_MAX}.` };
    }
    if (typeof request.expected !== 'string' || request.expected.length > RANGE_TEXT_MAX) {
        return { ok: false, code: 'invalid_range', message: `expected must be a string of at most ${RANGE_TEXT_MAX} characters.` };
    }
    if (typeof request.replacement !== 'string' || request.replacement.length > RANGE_TEXT_MAX) {
        return { ok: false, code: 'invalid_range', message: `replacement must be a string of at most ${RANGE_TEXT_MAX} characters.` };
    }
    return { ok: true };
}

/** Mirrors spliceHostedRange in src/lib/studio/hostedLanes.ts. */
export function spliceRange(source, { start, end, expected, replacement }) {
    if (typeof source !== 'string' || start > end || end > source.length || source.slice(start, end) !== expected) {
        return { ok: false, code: 'range_conflict' };
    }
    const spliced = source.slice(0, start) + replacement + source.slice(end);
    return spliced.length > RANGE_RESULT_MAX ? { ok: false, code: 'invalid_draft' } : { ok: true, source: spliced };
}

/** A validation failure here is local (isError) and mirrors a 400 invalid_input / 422 on the server. */
export function validateDjCommand(command) {
    if (!isPlainObject(command) || command.type !== 'dj') {
        return { ok: false, code: 'invalid_command', message: "command must be {type:'dj', ...}." };
    }
    if (!DJ_ACTIONS.includes(command.action)) {
        return { ok: false, code: 'invalid_dj_action', message: `action must be one of: ${DJ_ACTIONS.join(', ')}.` };
    }
    const keys = Object.keys(command);
    if (command.action === 'play') {
        if (keys.length !== 3 || !DJ_DECKS.includes(command.deck)) {
            return { ok: false, code: 'invalid_deck', message: "play takes exactly {type:'dj', action:'play', deck:'A'|'B'}." };
        }
    } else if (command.action === 'perform_transition') {
        if (keys.length !== 3 || typeof command.planRequestId !== 'string' || !REQUEST_ID_PATTERN.test(command.planRequestId)) {
            return { ok: false, code: 'invalid_plan_request_id', message: "perform_transition takes exactly {type:'dj', action:'perform_transition', planRequestId}." };
        }
    } else if (keys.length !== 2) {
        return { ok: false, code: 'invalid_command', message: "stop takes exactly {type:'dj', action:'stop'}." };
    }
    return { ok: true };
}

export function validateSetlistRequest(request) {
    if (!isPlainObject(request)) {
        return { ok: false, code: 'invalid_request', message: 'Setlist request must be an object.' };
    }
    const unknownKeys = Object.keys(request).filter((key) => key !== 'requestId' && key !== 'plan');
    if (unknownKeys.length > 0) {
        return { ok: false, code: 'invalid_request', message: `Unknown setlist request fields: ${unknownKeys.join(', ')}.` };
    }
    if (typeof request.requestId !== 'string' || !REQUEST_ID_PATTERN.test(request.requestId)) {
        return { ok: false, code: 'invalid_request_id', message: 'requestId must match ^[A-Za-z0-9_-]{1,80}$.' };
    }
    if (!isPlainObject(request.plan) || request.plan.version !== 1 || typeof request.plan.name !== 'string' || !request.plan.name.trim()) {
        return { ok: false, code: 'invalid_plan', message: 'plan must be a version 1 setlist object with a non-empty name.' };
    }
    if (!Array.isArray(request.plan.cues) || request.plan.cues.length === 0 || request.plan.cues.length > 32) {
        return { ok: false, code: 'invalid_plan', message: 'plan.cues must contain 1 to 32 cues.' };
    }
    return { ok: true };
}

/** Beats and lengths move in quarter steps. Leaving them out is fine. */
function isStep(value, min, max) {
    return value === undefined || (typeof value === 'number' && Number.isInteger(value * 4) && value >= min && value <= max);
}

export function validateCueCommand(command) {
    if (!isPlainObject(command) || command.type !== 'cue') {
        return { ok: false, code: 'invalid_command', message: "command must be {type:'cue', ...}." };
    }
    if (!CUE_ACTIONS.includes(command.action)) {
        return { ok: false, code: 'invalid_command', message: "cue action must be 'arm' or 'cancel'." };
    }
    if (command.action === 'cancel') {
        if (typeof command.cueId !== 'string' || !REQUEST_ID_PATTERN.test(command.cueId)) {
            return { ok: false, code: 'invalid_command', message: 'cancel cue requires cueId.' };
        }
        return { ok: true };
    }
    if (!isPlainObject(command.timing) || typeof command.timing.takeId !== 'string' || !REQUEST_ID_PATTERN.test(command.timing.takeId)
        || !Number.isInteger(command.timing.afterBar) || command.timing.afterBar < 0
        || !['next_beat', 'next_bar', 'next_phrase'].includes(command.timing.quantize)
        || !isStep(command.timing.beat, 1, 8.75) || !isStep(command.timing.forBeats, 0.25, 64)) {
        return { ok: false, code: 'invalid_command', message: 'arm cue requires timing {takeId, afterBar, quantize, beat?, forBeats?}.' };
    }
    if (command.setlistRequestId === undefined && command.draftRequestId === undefined) {
        return { ok: false, code: 'invalid_command', message: 'arm cue requires setlistRequestId or draftRequestId.' };
    }
    return { ok: true };
}

/** v1.1 transport, v1.2 DJ, and Phase 4 timed cue commands share the same /commands route. */
export function validateCommand(command) {
    if (!isPlainObject(command)) {
        return { ok: false, code: 'invalid_command', message: 'command must be an object.' };
    }
    if (command.type === 'transport') {
        if (Object.keys(command).length !== 2 || !TRANSPORT_ACTIONS.includes(command.action)) {
            return { ok: false, code: 'invalid_transport_action', message: "command must be {type:'transport', action:'start'|'stop'}." };
        }
        return { ok: true };
    }
    if (command.type === 'cue') {
        return validateCueCommand(command);
    }
    if (command.type === 'slot_fill') {
        if (typeof command.setlistRequestId !== 'string' || !REQUEST_ID_PATTERN.test(command.setlistRequestId)
            || typeof command.slotId !== 'string' || !REQUEST_ID_PATTERN.test(command.slotId)
            || typeof command.source !== 'string' || !command.source.trim() || command.source.length > MAX_SOURCE_CHARS) {
            return { ok: false, code: 'invalid_command', message: 'slot_fill requires setlistRequestId, slotId, and source.' };
        }
        return { ok: true };
    }
    if (command.type === 'perform') {
        if (command.source === undefined && command.edits === undefined && command.operations === undefined && command.ramps === undefined && command.bpm === undefined) {
            return { ok: false, code: 'invalid_command', message: 'perform requires source, edits, operations, ramps, or bpm.' };
        }
        if (command.bpmBars !== undefined && command.bpm === undefined) {
            return { ok: false, code: 'invalid_command', message: 'bpmBars lets the tempo glide to bpm, so it needs bpm.' };
        }
        if ((command.rehearse || command.anyway) && command.source === undefined && command.edits === undefined) {
            return { ok: false, code: 'invalid_command', message: 'rehearse and anyway belong to a score. Add source or edits.' };
        }
        return { ok: true };
    }
    if (command.type === 'take_control') {
        if (!TAKE_CONTROLS.includes(command.action)) {
            return { ok: false, code: 'invalid_command', message: `take_control requires one of these actions: ${TAKE_CONTROLS.join(', ')}.` };
        }
        return { ok: true };
    }
    return validateDjCommand(command);
}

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
    if (receipt?.status === 'applied') return true;
    if (!sent || sent.kind === 'lane' || (sent.kind === 'range' && typeof sent.source !== 'string')) return null;
    if (!receipt || !OPEN_STATUSES.includes(receipt.status)) return false;
    if (!snapshot || !Number.isInteger(snapshot.revision) || !snapshot.tracks) return false;
    if (!(snapshot.revision > sent.baseRevision)) return false;
    if (sent.kind === 'multi_track') {
        return Array.isArray(sent.edits)
            && sent.edits.length > 0
            && sent.edits.every((edit) => canonicalStudioSource(snapshot.tracks[edit.trackId]) === canonicalStudioSource(edit.source));
    }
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

// =============================================================================================
// CH2.08 — Versioned client contract (v1.4)
// ---------------------------------------------------------------------------------------------
// One version constant + client-side validation for the MCP v1.4 additions. The authoritative
// server schemas live in src/lib/studio/hostedLanes.ts (`hosted*ArgsSchema`); the contract test
// `test_dj4_deepseek_w2.ts` checks every `V14_CONTRACT_EXAMPLES` argument object against those
// zod schemas and against the live 32-tool catalog. Full prose: docs/STUDIO_CLIENT_CONTRACT.md.

/** The client contract version this module implements. Bump on any breaking change. */
export const CLIENT_CONTRACT_VERSION = '1.4';
export const CLIENT_CONTRACT_MIN_SUPPORTED = '1.0';
export const CLIENT_CONTRACT_DOC = 'docs/STUDIO_CLIENT_CONTRACT.md';
/** `hosted_studio_hud.protocolVersion`, and the version reported by the MCP server. */
export const CLIENT_CONTRACT_VERSION_FIELD = 'protocolVersion';

/** Tools added in contract v1.4 (the seven newest MCP tools), with scope and read-only flag. */
export const V14_CLIENT_TOOLS = Object.freeze([
    Object.freeze({ name: 'hosted_studio_hud', scopes: Object.freeze(['read']), readOnly: true, since: '1.4' }),
    Object.freeze({ name: 'hosted_crate_browse', scopes: Object.freeze(['read']), readOnly: true, since: '1.4' }),
    Object.freeze({ name: 'hosted_cue_preview', scopes: Object.freeze(['read']), readOnly: true, since: '1.4' }),
    Object.freeze({ name: 'hosted_deck_perform', scopes: Object.freeze(['control']), readOnly: false, since: '1.4' }),
    Object.freeze({ name: 'hosted_bundle_schedule', scopes: Object.freeze(['control']), readOnly: false, since: '1.4' }),
    Object.freeze({ name: 'hosted_cue_replace', scopes: Object.freeze(['perform']), readOnly: false, since: '1.4' }),
    Object.freeze({ name: 'hosted_cue_cancel', scopes: Object.freeze(['perform']), readOnly: false, since: '1.4' }),
]);
export const V14_TOOL_NAMES = Object.freeze(V14_CLIENT_TOOLS.map((tool) => tool.name));

export const V14_TRANSITION_BARS = Object.freeze([4, 8, 16, 32]);
export const V14_TRANSITION_STYLES = Object.freeze(['eq_bass_swap', 'filter_blend', 'dub_echo_out', 'hard_cut', 'loop_roll_build', 'spinback']);
export const V14_DECK_ACTIONS = Object.freeze(['load', 'play', 'pause', 'cue', 'loop', 'eq', 'filter', 'fader', 'key_lock', 'mode', 'beatmatch', 'stop']);
export const V14_STEM_IDS = Object.freeze(['drums', 'bass', 'vocals', 'other']);
export const V14_STEM_ACTIONS = Object.freeze(['mute', 'solo', 'gain', 'restore']);
export const V14_IDS = Object.freeze({ decks: ['A', 'B'], bands: ['low', 'mid', 'high'], beat: { min: 1, max: 8.75 } });

/** Argument limits for the v1.4 tools (mirrors hostedLanes.ts zod schemas). */
export const V14_MAX = Object.freeze({
    requestIdChars: 80,
    deckOps: 16,
    stemOps: 16,
    codeEdits: 5,
    mixerOps: 8,
    sourceChars: 4096,
    cueControlSourceChars: 32768,
    targetBarMax: 4096,
    positionSecMax: 7200,
    previewDurationMsMin: 50,
    previewDurationMsMax: 8000,
    previewGainMax: 1.5,
    crateLimitMax: 32,
    beatPhaseMin: 0,
    beatPhaseMax: 1,
});

/** Cue replace/cancel are refused when the target bar boundary is within this window. */
export const CUE_SCHEDULING_CUTOFF_MS = 50;

/** Frozen fields of dj4Contracts.SegmentedLatencyBreakdown (`live-cli timeline`). */
export const SEGMENTED_LATENCY_FIELDS = Object.freeze(['modelThinkMs', 'ideTransportMs', 'engineScheduleDelayMs', 'audibleVerifyMs', 'unmeasuredMs']);

/** Stable v1.4 error codes clients must handle (server `error.code`). */
export const V14_ERROR_CODES = Object.freeze({
    not_paired: 'Pair first (hosted_pair_redeem or owner approval); the MCP session is not bound to a pairing.',
    insufficient_scope: 'The pairing lacks the scope this tool requires (read / draft / perform / control).',
    invalid_input: 'Arguments failed validation; nothing was stored or scheduled.',
    crate_not_shared: 'The musician has not explicitly shared a crate in this session.',
    grant_revoked: 'The musician revoked access to the shared crate.',
    grant_expired: 'The crate share grant expired.',
    grant_not_found: 'The requested grantId is not the grant shared in this session.',
    track_not_shared: 'The track is not in the musician-shared crate.',
    cue_not_found: 'No queued cue has that requestId (it fired, was cancelled or never existed).',
    cue_locked: 'The target bar is within the 50 ms scheduling cutoff; the original cue was left untouched.',
    request_conflict: 'The requestId/idempotencyKey was already used for a different payload.',
    request_not_found: 'No command with that requestId exists in this session.',
    session_limit: 'The pairing reached its command limit; create a new pairing.',
    not_found: 'Tool or route not found.',
});

/**
 * Copy-pasteable valid arguments for each v1.4 tool. Checked against the server zod schemas and
 * the live 32-tool catalog by the contract test; also used for docs and IDE examples.
 */
export const V14_CONTRACT_EXAMPLES = Object.freeze({
    hosted_studio_hud: Object.freeze({
        scopes: ['read'],
        args: { intendedMoveNote: 'build the drop', postponedReason: 'wait for the bar', beatPhase: 0.25 },
        responseFields: ['protocolVersion', 'bar', 'beat', 'meter', 'bpm', 'nextSafeBar', 'leadTimeMs', 'leadTimeBars', 'decks', 'codeTracks', 'queuedMoves', 'controller', 'audioHealth', 'ears', 'stems', 'controllerHealth', 'leadTimeCutoffMs'],
    }),
    hosted_crate_browse: Object.freeze({
        scopes: ['read'],
        args: { limit: 2 },
        responseFields: ['ok', 'crateId', 'grantId', 'contentTrust', 'noLocalPaths', 'tracks', 'totalTracks'],
    }),
    hosted_cue_preview: Object.freeze({
        scopes: ['read'],
        args: { deck: 'A', trackId: 'trk_fd53f75d4739174d', action: 'play', positionSec: 0.5, durationMs: 1200, stem: 'vocals', gain: 0.7 },
        responseFields: ['previewId', 'deck', 'trackId', 'action', 'positionSec', 'durationMs', 'stem', 'gain', 'isolated', 'bus', 'masterBleed', 'audibleInMaster', 'status'],
    }),
    hosted_deck_perform: Object.freeze({
        scopes: ['control'],
        args: { idempotencyKey: 'deck-transition-1', deck: 'A', action: 'transition', bars: 8, style: 'eq_bass_swap', targetBar: 12, label: 'Parity transition' },
        responseFields: ['requestId', 'status', 'targetBar', 'expiresAt', 'idempotencyKey', 'action', 'deck'],
    }),
    hosted_bundle_schedule: Object.freeze({
        scopes: ['control'],
        args: {
            idempotencyKey: 'bundle-1',
            targetBar: 13,
            label: 'Drop bundle',
            deckOps: [{ deck: 'B', action: 'load', value: 'trk_89ad371dbc743c05' }],
            stemOps: [{ deck: 'B', stem: 'vocals', action: 'solo' }],
            transition: { from: 'B', bars: 4, style: 'hard_cut' },
            codeEdits: [{ trackId: 'melody', source: 'note("d4 f4 a4 d5").s("sine").gain(0.32)' }],
            mixerOps: [{ trackId: 'master', control: 'volume', value: 0.9 }],
        },
        responseFields: ['requestId', 'status', 'targetBar', 'expiresAt', 'idempotencyKey', 'bundle'],
    }),
    hosted_cue_replace: Object.freeze({
        scopes: ['perform'],
        args: { requestId: 'cue-live', idempotencyKey: 'replace-1', targetBar: 6, label: 'Replacement drop', source: 's("bd*4, ~ cp ~ cp")', beatPhase: 0.94 },
        responseFields: ['requestId', 'status', 'targetBar', 'expiresAt', 'idempotencyKey', 'replacedRequestId', 'leadTimeMs'],
    }),
    hosted_cue_cancel: Object.freeze({
        scopes: ['perform'],
        args: { requestId: 'cue-cancel-me', idempotencyKey: 'cancel-1', beatPhase: 0.94 },
        responseFields: ['requestId', 'status', 'expiresAt', 'idempotencyKey', 'cancelledRequestId', 'targetBar', 'leadTimeMs'],
    }),
});

/** Allowed argument keys per v1.4 tool (strict objects server-side; this mirrors the zod keys). */
export const V14_TOOL_ARG_KEYS = Object.freeze({
    hosted_studio_hud: Object.freeze(['intendedMoveNote', 'postponedReason', 'beatPhase', 'intent']),
    hosted_crate_browse: Object.freeze(['grantId', 'limit']),
    hosted_cue_preview: Object.freeze(['deck', 'trackId', 'action', 'positionSec', 'durationMs', 'stem', 'gain']),
    hosted_deck_perform: Object.freeze(['requestId', 'idempotencyKey', 'action', 'deck', 'trackId', 'positionSec', 'band', 'value', 'stem', 'stemAction', 'bars', 'style', 'targetBar', 'beat', 'label', 'beatPhase']),
    hosted_bundle_schedule: Object.freeze(['idempotencyKey', 'targetBar', 'beat', 'label', 'deckOps', 'stemOps', 'transition', 'codeEdits', 'mixerOps']),
    hosted_cue_replace: Object.freeze(['requestId', 'idempotencyKey', 'targetBar', 'beat', 'label', 'source', 'edits', 'operations', 'ramps', 'macro', 'beatPhase']),
    hosted_cue_cancel: Object.freeze(['requestId', 'idempotencyKey', 'beatPhase']),
});

/** Validate a client's reported contract version. Unknown/newer versions are refused, not guessed. */
export function validateClientContractVersion(value) {
    if (value === CLIENT_CONTRACT_VERSION) return { ok: true, version: value };
    return {
        ok: false,
        code: 'unsupported_contract_version',
        message: `Client contract version ${JSON.stringify(value)} is not supported; this client implements ${CLIENT_CONTRACT_VERSION}.`,
    };
}

const V14_REQUEST_ID_PATTERN = REQUEST_ID_PATTERN;
const v14Fail = (code, message) => ({ ok: false, code, message });
const v14Ok = () => ({ ok: true });
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const isReqId = (value) => typeof value === 'string' && V14_REQUEST_ID_PATTERN.test(value);

/**
 * Client-side structural validation for the v1.4 tools. This is a fast pre-flight mirror of the
 * server zod schemas; the server remains authoritative (strict objects, value ranges, cross-field
 * rules). Returns `{ok:true}` or `{ok:false, code:'invalid_input'|'unknown_contract_tool', message}`.
 */
export function validateV14ToolArgs(tool, rawArgs = {}) {
    const toolContract = V14_CLIENT_TOOLS.find((entry) => entry.name === tool);
    if (!toolContract) return v14Fail('unknown_contract_tool', `No v1.4 contract for tool ${JSON.stringify(tool)}.`);
    if (!isPlain(rawArgs)) return v14Fail('invalid_input', 'Tool arguments must be a JSON object.');
    const allowed = V14_TOOL_ARG_KEYS[tool];
    for (const key of Object.keys(rawArgs)) {
        if (!allowed.includes(key)) return v14Fail('invalid_input', `Unexpected argument "${key}" for ${tool}.`);
    }
    const args = rawArgs;
    const checkBeatPhase = () => {
        if (args.beatPhase !== undefined && (!isNum(args.beatPhase) || args.beatPhase < 0 || args.beatPhase > 1)) return v14Fail('invalid_input', 'beatPhase must be a number in 0..1.');
        return null;
    };
    const checkTargetBar = (required = false) => {
        if (args.targetBar === undefined) return required ? v14Fail('invalid_input', 'targetBar is required.') : null;
        if (!Number.isInteger(args.targetBar) || args.targetBar < 1 || args.targetBar > V14_MAX.targetBarMax) return v14Fail('invalid_input', `targetBar must be an integer in 1..${V14_MAX.targetBarMax}.`);
        return null;
    };
    switch (tool) {
        case 'hosted_studio_hud': {
            if (args.intendedMoveNote !== undefined && (typeof args.intendedMoveNote !== 'string' || args.intendedMoveNote.length > 200)) return v14Fail('invalid_input', 'intendedMoveNote must be a string of at most 200 characters.');
            if (args.postponedReason !== undefined && (typeof args.postponedReason !== 'string' || args.postponedReason.length > 200)) return v14Fail('invalid_input', 'postponedReason must be a string of at most 200 characters.');
            return checkBeatPhase() ?? v14Ok();
        }
        case 'hosted_crate_browse': {
            if (args.grantId !== undefined && (typeof args.grantId !== 'string' || args.grantId.length < 1 || args.grantId.length > 80)) return v14Fail('invalid_input', 'grantId must be 1..80 characters.');
            if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > V14_MAX.crateLimitMax)) return v14Fail('invalid_input', `limit must be an integer in 1..${V14_MAX.crateLimitMax}.`);
            return v14Ok();
        }
        case 'hosted_cue_preview': {
            if (!V14_IDS.decks.includes(args.deck)) return v14Fail('invalid_input', 'deck must be "A" or "B".');
            if (!['load', 'play', 'cue', 'stop'].includes(args.action)) return v14Fail('invalid_input', 'action must be load, play, cue or stop.');
            if (args.durationMs !== undefined && (!Number.isInteger(args.durationMs) || args.durationMs < V14_MAX.previewDurationMsMin || args.durationMs > V14_MAX.previewDurationMsMax)) return v14Fail('invalid_input', `durationMs must be ${V14_MAX.previewDurationMsMin}..${V14_MAX.previewDurationMsMax}.`);
            if (args.gain !== undefined && (!isNum(args.gain) || args.gain < 0 || args.gain > V14_MAX.previewGainMax)) return v14Fail('invalid_input', `gain must be 0..${V14_MAX.previewGainMax}.`);
            return v14Ok();
        }
        case 'hosted_deck_perform': {
            if (!V14_DECK_ACTIONS.includes(args.action) && !['stem', 'transition'].includes(args.action)) return v14Fail('invalid_input', `Unknown deck action ${JSON.stringify(args.action)}.`);
            if (args.bars !== undefined && !V14_TRANSITION_BARS.includes(args.bars)) return v14Fail('invalid_input', 'bars must be one of 4, 8, 16, 32.');
            if (args.style !== undefined && !V14_TRANSITION_STYLES.includes(args.style)) return v14Fail('invalid_input', 'style is not a v1.4 transition style.');
            if (args.idempotencyKey !== undefined && !isReqId(args.idempotencyKey)) return v14Fail('invalid_input', 'idempotencyKey must match ^[A-Za-z0-9_-]{1,80}$.');
            return checkBeatPhase() ?? checkTargetBar(false) ?? v14Ok();
        }
        case 'hosted_bundle_schedule': {
            if (!isReqId(args.idempotencyKey)) return v14Fail('invalid_input', 'idempotencyKey is required and must match ^[A-Za-z0-9_-]{1,80}$.');
            const targetError = checkTargetBar(true);
            if (targetError) return targetError;
            const hasItems = ['deckOps', 'stemOps', 'transition', 'codeEdits', 'mixerOps'].some((key) => args[key] !== undefined);
            if (!hasItems) return v14Fail('invalid_input', 'A bundle needs at least one of deckOps, stemOps, transition, codeEdits or mixerOps.');
            for (const [key, max] of [['deckOps', V14_MAX.deckOps], ['stemOps', V14_MAX.stemOps], ['codeEdits', V14_MAX.codeEdits], ['mixerOps', V14_MAX.mixerOps]]) {
                if (args[key] !== undefined && (!Array.isArray(args[key]) || args[key].length < 1 || args[key].length > max)) return v14Fail('invalid_input', `${key} must be an array of 1..${max} items.`);
            }
            return v14Ok();
        }
        case 'hosted_cue_replace': {
            if (!isReqId(args.requestId)) return v14Fail('invalid_input', 'requestId (the queued cue) is required.');
            if (args.idempotencyKey !== undefined && !isReqId(args.idempotencyKey)) return v14Fail('invalid_input', 'idempotencyKey must match ^[A-Za-z0-9_-]{1,80}$.');
            if (!['source', 'edits', 'operations', 'ramps', 'macro'].some((key) => args[key] !== undefined)) return v14Fail('invalid_input', 'A cue replace needs a replacement move: source, edits, operations, ramps or macro.');
            if (args.source !== undefined && (typeof args.source !== 'string' || args.source.length < 1 || args.source.length > V14_MAX.cueControlSourceChars)) return v14Fail('invalid_input', `source must be 1..${V14_MAX.cueControlSourceChars} characters.`);
            return checkBeatPhase() ?? checkTargetBar(false) ?? v14Ok();
        }
        case 'hosted_cue_cancel': {
            if (!isReqId(args.requestId)) return v14Fail('invalid_input', 'requestId (the queued cue) is required.');
            if (args.idempotencyKey !== undefined && !isReqId(args.idempotencyKey)) return v14Fail('invalid_input', 'idempotencyKey must match ^[A-Za-z0-9_-]{1,80}$.');
            return checkBeatPhase() ?? v14Ok();
        }
        default:
            return v14Fail('unknown_contract_tool', `No v1.4 contract for tool ${JSON.stringify(tool)}.`);
    }
}

/** Compact machine-readable contract summary (version, tools, limits, cutoff, latency buckets). */
export function clientContractSummary() {
    return {
        contractVersion: CLIENT_CONTRACT_VERSION,
        minSupported: CLIENT_CONTRACT_MIN_SUPPORTED,
        spec: CLIENT_CONTRACT_DOC,
        v14Tools: V14_CLIENT_TOOLS.map((tool) => ({ ...tool })),
        max: { ...V14_MAX },
        cueSchedulingCutoffMs: CUE_SCHEDULING_CUTOFF_MS,
        segmentedLatencyFields: [...SEGMENTED_LATENCY_FIELDS],
        errorCodes: Object.keys(V14_ERROR_CODES),
    };
}

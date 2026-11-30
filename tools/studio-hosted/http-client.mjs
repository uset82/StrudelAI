// HTTP client for the hosted Studio API (/api/studio/v1).
// Zero dependencies: works on Node >= 18 (built-in fetch) and in browsers.
//
// Pairing: construct with baseUrl only and call redeem(code) with the one-use code
// from the browser studio. The client token lives in this process' memory, is never
// returned by any method, and never follows redirects. For tests the token can be
// injected via constructor {token, session} (environment variables).
//
// Application detection: the client records every draft it proposes in process
// memory (requestId -> {trackId, baseRevision, source}) and isApplied() derives
// applied from that memory plus the published revision and track. There is no
// applied status on the server; requestIds this process never proposed yield
// applied:null (unknown) instead of a guess.

import {
    API_PREFIX,
    LANE_ROUTES,
    PAIR_CODE_PATTERN,
    RANGE_ROUTE,
    REQUEST_ID_PATTERN,
    TRANSPORT_ACTIONS,
    deriveApplied,
    normalizeRequestView,
    spliceRange,
    validateBaseUrl,
    validateCommand,
    validateDraftInput,
    validateLaneRequest,
    validateMultiTrackRequest,
    validateRangeRequest,
} from './contract.mjs';

export class StudioHostedError extends Error {
    constructor(code, message, details = {}) {
        super(message);
        this.name = 'StudioHostedError';
        this.code = code;
        this.details = details;
    }
}

export class StudioHostedHttpClient {
    #baseUrl;
    #session = null;
    #token = null;
    #scopes = null;
    #pairingExpiresAt = null;
    #sentDrafts = new Map();
    #lastProject = null;
    #timeoutMs;
    #fetchImpl;

    constructor({ baseUrl, session, token, timeoutMs = 5000, fetch: fetchImpl = globalThis.fetch } = {}) {
        const baseCheck = validateBaseUrl(baseUrl);
        if (!baseCheck.ok) throw new StudioHostedError('config_invalid', baseCheck.reason);
        this.#baseUrl = baseUrl.replace(/\/+$/, '');
        if (token !== undefined && (typeof token !== 'string' || token.length === 0)) {
            throw new StudioHostedError('config_invalid', 'token must be a non-empty string when provided.');
        }
        if (session !== undefined && (typeof session !== 'string' || session.length === 0)) {
            throw new StudioHostedError('config_invalid', 'session must be a non-empty string when provided.');
        }
        this.#token = token ?? null;
        this.#session = session ?? null;
        this.#timeoutMs = timeoutMs;
        this.#fetchImpl = fetchImpl;
    }

    get #paired() {
        return this.#token !== null && this.#session !== null;
    }

    #requirePaired() {
        if (!this.#paired) {
            throw new StudioHostedError('not_paired', 'Pair first with redeem(code), or supply both token and session.');
        }
    }

    // {sessionId, scopes, expiresAt} when paired, null before redeem. Never includes
    // the token: it lives only in process memory.
    getPairing() {
        if (!this.#paired) return null;
        return {
            sessionId: this.#session,
            scopes: this.#scopes ? [...this.#scopes] : null,
            expiresAt: this.#pairingExpiresAt,
        };
    }

    // Redeems a single-use pairing code. The server reply carries the client token;
    // it is stored here in memory and is NOT part of the returned value.
    async redeem(code) {
        if (typeof code !== 'string' || !PAIR_CODE_PATTERN.test(code)) {
            throw new StudioHostedError('invalid_pair_code', 'code must match ^[A-Za-z0-9_-]{24}$.');
        }
        const result = await this.#send('/pair/redeem', { method: 'POST', body: { code }, auth: false });
        const { sessionId, token, scopes, expiresAt } = result ?? {};
        if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof token !== 'string' || token.length === 0) {
            throw new StudioHostedError('invalid_reply', 'The pairing reply did not include a usable session.');
        }
        this.#session = sessionId;
        this.#token = token;
        this.#scopes = Array.isArray(scopes) ? [...scopes] : null;
        this.#pairingExpiresAt = Number.isInteger(expiresAt) ? expiresAt : null;
        this.#sentDrafts.clear();
        this.#lastProject = null;
        return { sessionId, scopes: this.#scopes ? [...this.#scopes] : null, expiresAt: this.#pairingExpiresAt };
    }

    // GET /sessions/{id}/project — track values are plain text.
    async getProject() {
        this.#requirePaired();
        const project = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/project`);
        if (project && typeof project === 'object' && Number.isInteger(project.revision) && project.tracks) {
            this.#lastProject = structuredClone(project);
        }
        return project;
    }

    // The bass track is derived client-side from the project snapshot.
    async getBass() {
        const project = await this.getProject();
        const source = project?.tracks?.bass;
        if (typeof source !== 'string' || source.length === 0) {
            throw new StudioHostedError('track_missing', 'The hosted project has no bass track.');
        }
        return { revision: project.revision, trackId: 'bass', source };
    }

    // POST /sessions/{id}/drafts — { requestId, trackId, baseRevision, source }.
    // Staging a draft never applies it; the reply is a receipt with status 'pending'.
    async proposeDraft(draft) {
        const check = validateDraftInput(draft);
        if (!check.ok) throw new StudioHostedError(check.code, check.message);
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/drafts`, { method: 'POST', body: draft });
        this.#sentDrafts.set(draft.requestId, { trackId: draft.trackId, baseRevision: draft.baseRevision, source: draft.source });
        return normalizeRequestView(receipt);
    }

    // GET /sessions/{id}/requests/{requestId} — receipt {requestId, status,
    // expiresAt, reason?}. Any stray server-sent applied field is stripped.
    async getRequest(requestId) {
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/requests/${encodeURIComponent(requestId)}`);
        return normalizeRequestView(receipt);
    }

    // Three-valued application check (true / false / null).
    //   null  — this process never proposed that requestId: unknown, never guessed.
    //   false — terminal status (rejected/expired), or the published revision has not
    //           moved past baseRevision, or the published track does not match the
    //           proposed source (e.g. a revision bump from another track's edit).
    //   true  — receipt still open AND revision past baseRevision AND the published
    //           track equals the proposed source.
    async isApplied(requestId) {
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        this.#requirePaired();
        const sent = this.#sentDrafts.get(requestId);
        if (!sent) return { requestId, status: null, applied: null };
        const receipt = await this.getRequest(requestId);
        if (sent.kind === 'lane') {
            return {
                ...receipt,
                kind: sent.lane,
                applied: null,
            };
        }
        const snapshot = await this.getProject();
        if (sent.kind === 'multi_track') {
            return {
                ...receipt,
                kind: 'multi_track',
                baseRevision: sent.baseRevision,
                edits: sent.edits.map((edit) => ({ ...edit })),
                revision: snapshot.revision,
                applied: deriveApplied(sent, receipt, snapshot),
            };
        }
        if (sent.kind === 'range') {
            if (typeof sent.source !== 'string') {
                return {
                    ...receipt,
                    kind: 'range',
                    trackId: sent.trackId,
                    baseRevision: sent.baseRevision,
                    revision: snapshot.revision,
                    applied: null,
                };
            }
            return {
                ...receipt,
                kind: 'range',
                trackId: sent.trackId,
                baseRevision: sent.baseRevision,
                source: sent.source,
                revision: snapshot.revision,
                applied: deriveApplied(sent, receipt, snapshot),
            };
        }
        return {
            ...receipt,
            trackId: sent.trackId,
            baseRevision: sent.baseRevision,
            source: sent.source,
            revision: snapshot.revision,
            applied: deriveApplied(sent, receipt, snapshot),
        };
    }

    // POST /sessions/{id}/commands [perform] — {requestId,
    // command:{type:'transport', action:'start'|'stop'}}. Queues a short-lived command;
    // it never mutates tracks or revision and only runs after the browser acknowledges
    // it. The reply is a receipt {requestId, status:'pending', expiresAt}. Identical
    // retries replay the receipt; different content with the same requestId conflicts.
    async requestTransport({ action, requestId } = {}) {
        if (!TRANSPORT_ACTIONS.includes(action)) {
            throw new StudioHostedError('invalid_transport_action', "action must be 'start' or 'stop'.");
        }
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/commands`, {
            method: 'POST',
            body: { requestId, command: { type: 'transport', action } },
        });
        return normalizeRequestView(receipt);
    }

    // GET /sessions/{id}/commands/{requestId} [perform] — receipt {requestId, status,
    // expiresAt, reason?} with status pending | scheduled | rejected | expired |
    // completed | cancelled (v1.2). A scheduled command was accepted by the browser.
    async getCommandStatus(requestId) {
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/commands/${encodeURIComponent(requestId)}`);
        return normalizeRequestView(receipt);
    }

    // POST /sessions/{id}/<lane>-drafts [draft] — v1.2 lane parity (arrangement, ssnn,
    // voice, mixer, dj). The browser must be sharing that lane or the server replies 409
    // <lane>_unavailable; a stale plan.baseRevision is 409 revision_conflict. Staging
    // never applies or plays the plan. Receipt: {requestId, status, expiresAt, reason?, diagnostics?}.
    async proposeLane({ lane, plan, requestId } = {}) {
        const check = validateLaneRequest(lane, { requestId, plan });
        if (!check.ok) throw new StudioHostedError(check.code, check.message);
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/${LANE_ROUTES[lane]}`, {
            method: 'POST',
            body: { requestId, plan },
        });
        this.#sentDrafts.set(requestId, { kind: 'lane', lane });
        return normalizeRequestView(receipt);
    }

    // GET /sessions/{id}/project — the shared DJ lane (`project.dj`). The project omits
    // the lane entirely while the musician has not shared it.
    async getDj() {
        this.#requirePaired();
        const project = await this.getProject();
        if (!project || typeof project !== 'object' || !project.dj) {
            throw new StudioHostedError('dj_not_shared', 'The browser has not shared the DJ lane.');
        }
        return project.dj;
    }

    // POST /sessions/{id}/commands [perform] — v1.2 DJ commands:
    // {type:'dj', action:'play', deck:'A'|'B'} | {type:'dj', action:'perform_transition',
    // planRequestId} | {type:'dj', action:'stop'}. Same short-lived receipt as transport;
    // perform_transition is the only one that later reaches completed or cancelled.
    async performDj({ action, deck, planRequestId, requestId } = {}) {
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        const command = action === 'play'
            ? { type: 'dj', action, deck }
            : action === 'perform_transition'
                ? { type: 'dj', action, planRequestId }
                : { type: 'dj', action };
        const check = validateCommand(command);
        if (!check.ok) throw new StudioHostedError(check.code, check.message);
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/commands`, {
            method: 'POST',
            body: { requestId, command },
        });
        return normalizeRequestView(receipt);
    }

    // POST /sessions/{id}/multi-track-drafts [draft] — {requestId, baseRevision, edits:[{
    // trackId, source}]}: two to five distinct whole-track replacements at one revision.
    // The browser reviews them together; a rejection names the failing track in diagnostics.
    async proposeMultiDraft({ requestId, baseRevision, edits } = {}) {
        const check = validateMultiTrackRequest({ requestId, baseRevision, edits });
        if (!check.ok) throw new StudioHostedError(check.code, check.message);
        this.#requirePaired();
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/multi-track-drafts`, {
            method: 'POST',
            body: { requestId, baseRevision, edits },
        });
        this.#sentDrafts.set(requestId, {
            kind: 'multi_track',
            baseRevision,
            edits: edits.map(({ trackId, source }) => ({ trackId, source })),
        });
        return normalizeRequestView(receipt);
    }

    // POST /sessions/{id}/range-drafts [draft] — {requestId, trackId, baseRevision,
    // start, end, expected, replacement}: exact UTF-16 character range replacement on one track.
    // The splice is computed from the project this client read BEFORE the POST: a concurrent
    // getProject() can replace the cached snapshot while the request is in flight. That source
    // lets isApplied() derive applied: false -> true -> false without guessing.
    async proposeRangeDraft({ requestId, trackId, baseRevision, start, end, expected, replacement } = {}) {
        const body = { requestId, trackId, baseRevision, start, end, expected, replacement };
        const check = validateRangeRequest(body);
        if (!check.ok) throw new StudioHostedError(check.code, check.message);
        this.#requirePaired();
        const baseProject = this.#lastProject;
        let expectedSource;
        if (baseProject && baseProject.revision === baseRevision && typeof baseProject.tracks?.[trackId] === 'string') {
            const spliced = spliceRange(baseProject.tracks[trackId], { start, end, expected, replacement });
            if (spliced.ok) expectedSource = spliced.source;
        }
        const receipt = await this.#send(`/sessions/${encodeURIComponent(this.#session)}/${RANGE_ROUTE}`, {
            method: 'POST',
            body,
        });
        const existing = this.#sentDrafts.get(requestId);
        this.#sentDrafts.set(requestId, {
            kind: 'range',
            trackId,
            baseRevision,
            start,
            end,
            expected,
            replacement,
            ...(expectedSource !== undefined
                ? { source: expectedSource }
                : existing?.kind === 'range' && typeof existing.source === 'string'
                    ? { source: existing.source }
                    : {}),
        });
        return normalizeRequestView(receipt);
    }

    async #send(path, { method = 'GET', body, auth = true } = {}) {
        let response;
        try {
            response = await this.#fetchImpl(`${this.#baseUrl}${API_PREFIX}${path}`, {
                method,
                headers: {
                    ...(auth && this.#token ? { authorization: `Bearer ${this.#token}` } : {}),
                    ...(body ? { 'content-type': 'application/json' } : {}),
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
                signal: AbortSignal.timeout(this.#timeoutMs),
                redirect: 'error',
                cache: 'no-store',
            });
        } catch (cause) {
            const reason = cause?.name === 'TimeoutError' ? 'timeout' : String(cause?.cause?.code ?? cause?.message ?? 'network_error');
            throw new StudioHostedError('unavailable', 'The hosted Studio API is unreachable or took too long.', { reason });
        }
        let envelope = null;
        try {
            envelope = JSON.parse(await response.text());
        } catch {
            // Handled by #errorFrom as invalid_reply.
        }
        if (envelope && envelope.ok === true && response.ok && envelope.result && typeof envelope.result === 'object') {
            return envelope.result;
        }
        throw this.#errorFrom(response, envelope);
    }

    #errorFrom(response, envelope) {
        const serverError = envelope && envelope.ok === false && envelope.error && typeof envelope.error.code === 'string'
            ? envelope.error
            : null;
        if (serverError) {
            const { code, message, ...rest } = serverError;
            return new StudioHostedError(code, message ?? 'Request rejected by the hosted Studio API.', { status: response.status, ...rest });
        }
        const details = { status: response.status };
        if (response.status === 401) return new StudioHostedError('unauthorized', 'The hosted Studio API rejected the credentials.', details);
        if (response.status === 403) return new StudioHostedError('insufficient_scope', 'The token lacks the required scope for this operation.', details);
        if (response.status === 404) return new StudioHostedError('not_found', 'The hosted session or request was not found.', details);
        if (response.status === 409) return new StudioHostedError('conflict', 'The request conflicts with the hosted session state.', details);
        if (response.status === 422) return new StudioHostedError('invalid_draft', 'The hosted Studio API rejected the draft source.', details);
        if (response.status === 429) return new StudioHostedError('rate_limited', 'The hosted Studio API is rate limiting this client.', details);
        if (response.status >= 500) return new StudioHostedError('unavailable', 'The hosted Studio API failed server-side.', details);
        return new StudioHostedError('invalid_reply', 'The hosted Studio API returned an unexpected reply.', details);
    }
}

// Re-exported so MCP and tests share the same application-derivation helper.
export { deriveApplied };

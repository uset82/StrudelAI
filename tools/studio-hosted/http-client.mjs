// HTTP client for the hosted Studio API (/api/studio/v1).
// Zero dependencies: works on Node >= 18 (built-in fetch) and in browsers.
// Errors are typed StudioHostedError values with a stable `code`.
//
// Contract: statuses are pending, staged, rejected and expired — there is NO applied
// status. Application is derived by reading the project revision (see isApplied).

import {
    API_PREFIX,
    REQUEST_ID_PATTERN,
    deriveApplied,
    normalizeRequestView,
    validateDraftInput,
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
    #session;
    #token;
    #timeoutMs;
    #fetchImpl;

    constructor({ baseUrl, session, token, timeoutMs = 5000, fetch: fetchImpl = globalThis.fetch } = {}) {
        if (typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl)) {
            throw new StudioHostedError('config_invalid', 'baseUrl must be an http(s) URL.');
        }
        if (typeof session !== 'string' || session.length === 0) {
            throw new StudioHostedError('config_invalid', 'session is required.');
        }
        if (typeof token !== 'string' || token.length === 0) {
            throw new StudioHostedError('config_invalid', 'token is required.');
        }
        this.#baseUrl = baseUrl.replace(/\/+$/, '');
        this.#session = session;
        this.#token = token;
        this.#timeoutMs = timeoutMs;
        this.#fetchImpl = fetchImpl;
    }

    // GET /sessions/{id}/project — tracks are plain text: tracks.bass is a string.
    async getProject() {
        return this.#send('/project');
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
    // Staging a draft never applies it; the reply status is 'pending'.
    async proposeDraft(draft) {
        const check = validateDraftInput(draft);
        if (!check.ok) throw new StudioHostedError(check.code, check.message);
        const result = await this.#send('/drafts', { method: 'POST', body: draft });
        return normalizeRequestView(result);
    }

    // GET /sessions/{id}/requests/{requestId} — status is pending, staged, rejected
    // or expired. Any stray server-sent applied field is stripped.
    async getRequest(requestId) {
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        const result = await this.#send(`/requests/${encodeURIComponent(requestId)}`);
        return normalizeRequestView(result);
    }

    // There is no applied status on the server: application is checked by reading the
    // NEW revision against the draft's baseRevision. Open drafts (pending/staged)
    // whose baseRevision is behind the current revision have been applied; rejected
    // and expired drafts never apply. pending and staged never mean applied on
    // their own.
    async isApplied(requestId) {
        if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
            throw new StudioHostedError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.');
        }
        const request = await this.getRequest(requestId);
        const project = await this.getProject();
        return { ...request, revision: project.revision, applied: deriveApplied(request, project.revision) };
    }

    async #send(path, { method = 'GET', body } = {}) {
        let response;
        try {
            response = await this.#fetchImpl(`${this.#baseUrl}${API_PREFIX}/sessions/${encodeURIComponent(this.#session)}${path}`, {
                method,
                headers: {
                    authorization: `Bearer ${this.#token}`,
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
        if (response.status >= 500) return new StudioHostedError('unavailable', 'The hosted Studio API failed server-side.', details);
        return new StudioHostedError('invalid_reply', 'The hosted Studio API returned an unexpected reply.', details);
    }
}

// Re-exported so MCP and tests share the same application-derivation helper.
export { deriveApplied };

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { JoinedBassClient, JoinedBassDraft } from './test-studio-joined-bass';

/** The already configured Zocde HTTP client, not a second HTTP implementation. */
export interface JoinedBassHttpTransport {
    getProject(options?: { signal: AbortSignal }): Promise<unknown>;
    proposeDraft(draft: JoinedBassDraft, options?: { signal: AbortSignal }): Promise<unknown>;
    getRequest(requestId: string, options?: { signal: AbortSignal }): Promise<unknown>;
}

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const knownRejections = new Set([
    'unauthorized', 'insufficient_scope', 'request_conflict', 'revision_conflict',
    'invalid_draft', 'invalid_input', 'request_not_found', 'draft_pending',
]);

function rejected(code: unknown) {
    return {
        ok: false as const,
        error: {
            code: typeof code === 'string' && knownRejections.has(code) ? code : 'transport_rejected',
            message: 'The hosted Studio client rejected the acceptance operation.',
        },
    };
}

function success(content: unknown) {
    // Deliberately do not normalize track sources, request IDs, revisions or
    // statuses. Contract mismatches need to fail the joined acceptance check.
    return record(content) ? { ok: true as const, result: content } : null;
}

/** Add the runner's envelope around HTTP methods that return unwrapped results. */
export function adaptJoinedBassHttp(transport: JoinedBassHttpTransport): JoinedBassClient {
    const call = async (signal: AbortSignal, action: () => Promise<unknown>) => {
        signal.throwIfAborted();
        try {
            const content = await action();
            signal.throwIfAborted();
            return success(content);
        } catch (error) {
            signal.throwIfAborted();
            if (record(error) && typeof error.code === 'string' && knownRejections.has(error.code)) {
                return rejected(error.code);
            }
            // d794322 has its own HTTP timeout and ignores an extra options
            // argument. A newer transport can honor the same forwarded signal.
            throw new Error('The hosted Studio HTTP operation failed.');
        }
    };
    return {
        readProject: signal => call(signal, () => transport.getProject({ signal })),
        proposeDraft: (draft, signal) => call(signal, () => transport.proposeDraft(draft, { signal })),
        readDraftStatus: (requestId, signal) => call(signal, () => transport.getRequest(requestId, { signal })),
    };
}

type HostedTool = 'hosted_project_read' | 'hosted_draft_propose' | 'hosted_request_status';

/** Use the already connected SDK client and declared hosted tools. */
export function adaptJoinedBassMcp(client: Pick<Client, 'callTool'>): JoinedBassClient {
    const call = async (name: HostedTool, args: Record<string, unknown>, signal: AbortSignal) => {
        signal.throwIfAborted();
        let response;
        try {
            response = await client.callTool({ name, arguments: args }, undefined, { signal });
        } catch {
            signal.throwIfAborted();
            throw new Error('The hosted Studio MCP operation failed.');
        }
        signal.throwIfAborted();
        const { structuredContent, isError } = response;
        if (isError === true) {
            const payload = record(structuredContent) && structuredContent.ok === false ? structuredContent.error : null;
            return rejected(record(payload) ? payload.code : undefined);
        }
        // Don't parse prose or text-only tool responses as authoritative state.
        return success(structuredContent);
    };
    return {
        readProject: signal => call('hosted_project_read', {}, signal),
        proposeDraft: (draft, signal) => call('hosted_draft_propose', { ...draft }, signal),
        readDraftStatus: (requestId, signal) => call('hosted_request_status', { requestId }, signal),
    };
}

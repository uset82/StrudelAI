import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { adaptJoinedBassHttp, adaptJoinedBassMcp } from './tools/studio-joined-client-adapters';
import { runJoinedBassAcceptance, type JoinedBassBrowser, type JoinedBassDraft } from './tools/test-studio-joined-bass';

const draft: JoinedBassDraft = { requestId: 'test-1', trackId: 'bass', baseRevision: 3, source: 'note("e2").s("triangle")' };
const snapshot = { revision: 3, tracks: { drums: '', bass: 'note("a1")', melody: '', voice: '', fx: '' } };
const pending = { requestId: draft.requestId, status: 'pending' };
const staged = { requestId: draft.requestId, status: 'staged' };
const controller = new AbortController();

test('adapts unwrapped HTTP snapshot and draft status using the existing methods', async () => {
    const calls: unknown[][] = [];
    const http = adaptJoinedBassHttp({
        async getProject(options) { calls.push(['project', options?.signal]); return snapshot; },
        async proposeDraft(input, options) { calls.push(['propose', input, options?.signal]); return pending; },
        async getRequest(id, options) { calls.push(['status', id, options?.signal]); return staged; },
    });
    const { signal } = controller;
    assert.deepEqual(await http.readProject(signal), { ok: true, result: snapshot });
    assert.deepEqual(await http.proposeDraft(draft, signal), { ok: true, result: pending });
    assert.deepEqual(await http.readDraftStatus(draft.requestId, signal), { ok: true, result: staged });
    assert.deepEqual(calls, [['project', signal], ['propose', draft, signal], ['status', draft.requestId, signal]]);
});

test('uses the full-project MCP tool for the five-track comparison', async () => {
    const calls: unknown[][] = [];
    const sdk: Pick<Client, 'callTool'> = {
        async callTool(params, _schema, options) {
            calls.push([params.name, params.arguments, options?.signal]);
            const structuredContent = params.name === 'hosted_project_read' ? snapshot
                : params.name === 'hosted_draft_propose' ? pending : staged;
            return { content: [], structuredContent, isError: false };
        },
    };
    const mcp = adaptJoinedBassMcp(sdk);
    const { signal } = controller;
    assert.deepEqual(await mcp.readProject(signal), { ok: true, result: snapshot });
    assert.deepEqual(await mcp.proposeDraft(draft, signal), { ok: true, result: pending });
    assert.deepEqual(await mcp.readDraftStatus(draft.requestId, signal), { ok: true, result: staged });
    assert.deepEqual(calls, [
        ['hosted_project_read', {}, signal], ['hosted_draft_propose', draft, signal],
        ['hosted_request_status', { requestId: draft.requestId }, signal],
    ]);
});

test('rejects the old simulator track shape in the acceptance run instead of translating it', async () => {
    let browserCalls = 0;
    const browser: JoinedBassBrowser = {
        async readProject() { browserCalls += 1; return snapshot; },
        async readReviewedDraft() { throw new Error('should not review'); },
        async approveReviewedDraft() { throw new Error('should not apply'); },
        async undoBassEdit() { throw new Error('should not undo'); },
    };
    const http = adaptJoinedBassHttp({
        async getProject() { return { ...snapshot, tracks: { ...snapshot.tracks, bass: { source: snapshot.tracks.bass } } }; },
        async proposeDraft() { throw new Error('should not propose'); },
        async getRequest() { throw new Error('should not read request'); },
    });
    const report = await runJoinedBassAcceptance({ client: http, browser });
    assert.ok(!report.ok && report.code === 'invalid_response' && report.phase === 'read');
    assert.equal(browserCalls, 0);
});

test('does not treat text-only MCP results or tool error content as project data', async () => {
    const textOnly = adaptJoinedBassMcp({
        async callTool() { return { content: [{ type: 'text', text: JSON.stringify(snapshot) }], isError: false }; },
    });
    assert.equal(await textOnly.readProject(controller.signal), null);
    const error = adaptJoinedBassMcp({
        async callTool() {
            return {
                content: [], isError: true, structuredContent: {
                    ok: false, error: { code: 'insufficient_scope', message: 'private fixture health data' },
                },
            };
        },
    });
    const result = await error.readProject(controller.signal);
    assert.equal((result as { error: { code: string } }).error.code, 'insufficient_scope');
    assert.doesNotMatch(JSON.stringify(result), /private fixture health data/);
});

test('does not reinterpret an unsupported MCP applied status as a browser approval', async () => {
    let approved = false;
    const browser: JoinedBassBrowser = {
        async readProject() { return snapshot; },
        async readReviewedDraft() { throw new Error('should not review'); },
        async approveReviewedDraft() { approved = true; },
        async undoBassEdit() { throw new Error('should not undo'); },
    };
    const client = adaptJoinedBassMcp({
        async callTool({ name, arguments: args }) {
            const structuredContent = name === 'hosted_project_read' ? snapshot : {
                requestId: args?.requestId,
                status: name === 'hosted_draft_propose' ? 'pending' : 'applied',
            };
            return { content: [], structuredContent, isError: false };
        },
    });
    const report = await runJoinedBassAcceptance({ client, browser });
    assert.ok(!report.ok && report.code === 'invalid_response' && report.phase === 'review');
    assert.equal(approved, false);
});

test('does not start an operation after abort or use a result received after abort', async () => {
    const cancelled = new AbortController();
    let requests = 0;
    const http = adaptJoinedBassHttp({
        async getProject() { requests += 1; cancelled.abort(); return snapshot; },
        async proposeDraft() { requests += 1; return pending; },
        async getRequest() { requests += 1; return staged; },
    });
    await assert.rejects(http.readProject(cancelled.signal), { name: 'AbortError' });
    await assert.rejects(http.proposeDraft(draft, cancelled.signal), { name: 'AbortError' });
    assert.equal(requests, 1);
});

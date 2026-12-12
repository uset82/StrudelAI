import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
    checkEditorUndo, editorError, editorTargetError, type EditorCommand, type EditorCommandResult, type EditorSnapshot,
} from './src/lib/studio/editorBridge';
import { StudioPairingBroker, type PairingScope, type PairingSnapshot } from './src/lib/studio/pairing';
import { createStudioPairingHttpServer } from './src/lib/studio/pairing-http';
import type { StudioPairingReply } from './tools/studio-live-client';

const BEFORE = 'note("c2").s("sine").lpf(800)';
const AFTER = BEFORE.replace('800', '600');
const MANUAL = BEFORE.replace('800', '500');
const ROOM = 'mcp-fixture';
const TARGET = { documentId: 'workspace', expectedRevision: 4 };
const PREVIEW = { ...TARGET, newSource: AFTER };
const TOOL_LIMITS = { timeout: 25_000 };
const hash = (source: string) => createHash('sha256').update(source, 'utf8').digest('hex');

class RecordingBroker extends StudioPairingBroker {
    readonly clientTokens: string[] = [];

    override redeem(raw: unknown) {
        const pairing = super.redeem(raw);
        this.clientTokens.push(pairing.token);
        return pairing;
    }
}

type UndoEntry = { before: string; revision: number; sourceHash: string };

class FakeCodeTab {
    readonly owner;
    readonly actions: EditorCommand['action'][] = [];
    private readonly snapshot: PairingSnapshot;
    private readonly clock: NodeJS.Timeout;
    private undo: UndoEntry[] = [];
    fault: unknown;
    failNextRun = false;

    constructor(private readonly broker: StudioPairingBroker, scopes: PairingScope[], editor: EditorSnapshot | undefined) {
        this.snapshot = { revision: 0, tracks: { drums: '', bass: '', melody: '', voice: '', fx: '' }, editor };
        this.owner = broker.consent({ scopes, snapshot: this.snapshot });
        this.clock = setInterval(() => {
            try {
                this.sync();
            } catch (error) {
                this.fault = error;
                this.pause();
            }
        }, 25);
    }

    get editor() {
        const current = this.snapshot.editor;
        assert.ok(current, 'Expected a shared editor in the fake owner');
        return current;
    }

    update(editor: Partial<EditorSnapshot>) {
        this.snapshot.editor = { ...this.editor, ...editor };
        this.sync();
    }

    pause() {
        clearInterval(this.clock);
    }

    revoke() {
        this.pause();
        this.broker.revoke(this.owner.sessionId, this.owner.ownerToken);
    }

    private sync() {
        const { sessionId, ownerToken } = this.owner;
        const { pending } = this.broker.sync(sessionId, ownerToken, { snapshot: this.snapshot });
        if (!pending || !('kind' in pending) || pending.kind !== 'editor_command') return;
        const result = this.execute(pending.command);
        this.broker.sync(sessionId, ownerToken, {
            snapshot: this.snapshot,
            ack: { requestId: pending.requestId, status: result.ok ? 'done' : 'rejected', result },
        });
    }

    private write(source: string, status: 'applied' | 'undone') {
        const { room, documentId } = this.editor;
        const revision = this.editor.revision + 1;
        const sourceHash = hash(source);
        this.snapshot.editor = { ...this.editor, revision, source, sourceHash, undoDepth: this.undo.length };
        return { ok: true as const, status, room, documentId, revision, source, sourceHash };
    }

    private execute(command: EditorCommand): EditorCommandResult {
        this.actions.push(command.action);
        const editor = this.editor;
        const conflict = editorTargetError(editor, command);
        if (conflict) return conflict;
        switch (command.action) {
            case 'apply':
                this.undo.push({ before: editor.source, revision: editor.revision + 1, sourceHash: command.newSourceHash });
                return this.write(command.newSource, 'applied');
            case 'undo': {
                const last = this.undo.at(-1);
                const conflict = checkEditorUndo(editor, last);
                if (conflict) return conflict;
                assert.ok(last);
                this.undo.pop();
                return this.write(last.before, 'undone');
            }
            case 'run': {
                if (!editor.playback.audioUnlocked) return editorError('user_action_required');
                if (this.failNextRun) {
                    this.failNextRun = false;
                    return editorError('run_failed', 'Fixture engine rejected the run.');
                }
                const playback = { ...editor.playback, editor: 'playing' as const, runningRevision: editor.revision };
                this.snapshot.editor = { ...editor, playback };
                return { ok: true, status: 'running', playback, levels: { peakDbfs: -8, rmsDbfs: -17 }, heard: 'unknown' };
            }
            case 'stop': {
                const playback = { ...editor.playback, editor: 'idle' as const, runningRevision: null };
                this.snapshot.editor = { ...editor, playback };
                return { ok: true, status: 'stopped', playback };
            }
        }
    }
}

function workspaceEditor(): EditorSnapshot {
    return {
        room: ROOM, view: 'simple', visible: true, documentId: TARGET.documentId, label: 'Workspace draft',
        revision: TARGET.expectedRevision, source: BEFORE, sourceHash: hash(BEFORE), bpm: 120, key: 'C',
        playback: { editor: 'idle', transport: 'idle', runningRevision: null, audioUnlocked: false }, errors: [], undoDepth: 0,
    };
}

async function fixture(context: TestContext, realTime = false) {
    let now = Date.now();
    const broker = new RecordingBroker({ now: realTime ? Date.now : () => now });
    const server = createStudioPairingHttpServer('http://127.0.0.1:3171', broker);
    const tabs: FakeCodeTab[] = [];
    const client = new Client({ name: 'studio-editor-pairing-test', version: '1.0.0' });
    async function closeServer() {
        if (!server.listening) return;
        const closed = new Promise<void>((done) => server.close(() => done()));
        server.closeAllConnections();
        await closed;
    }
    context.after(async () => {
        for (const tab of tabs) tab.pause();
        await client.close();
        await closeServer();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', resolve('tools/studio-mcp.ts'), '--pairing', '--broker', 'http://127.0.0.1:' + address.port],
        stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-16_384); });
    await client.connect(transport);

    async function call(name: string, args: Record<string, unknown> = {}) {
        const response = await client.callTool({ name, arguments: args }, undefined, TOOL_LIMITS);
        const wire = JSON.stringify(response);
        const secrets = [...broker.clientTokens, ...tabs.flatMap(({ owner }) => [owner.ownerToken, owner.code])];
        assert.equal(secrets.some((value) => wire.includes(value) || stderr.includes(value)), false, 'A pairing secret reached MCP output.');
        for (const tab of tabs) assert.equal(tab.fault === undefined, true, 'The fake owner loop failed.');
        const result = response.structuredContent as StudioPairingReply | undefined;
        assert.ok(result && typeof result.ok === 'boolean', name + ' should return an MCP reply envelope');
        assert.equal(response.isError, !result.ok, name + ' error annotation');
        return result;
    }

    async function ok(name: string, args?: Record<string, unknown>) {
        const reply = await call(name, args);
        assert.ok(reply.ok, reply.ok ? undefined : name + ' failed with ' + reply.error.code);
        return reply.result;
    }

    async function fails(name: string, code: string, args?: Record<string, unknown>) {
        const reply = await call(name, args);
        assert.ok(!reply.ok, name + ' should fail with ' + code);
        assert.equal(reply.error.code, code, name);
        assert.ok(reply.error.message.length > 0);
        return reply.error;
    }

    async function pair(scopes: PairingScope[] = ['read', 'draft', 'edit', 'perform'], editor: EditorSnapshot | null = workspaceEditor()) {
        for (const tab of tabs) tab.pause();
        const tab = new FakeCodeTab(broker, scopes, editor ?? undefined);
        tabs.push(tab);
        const metadata = await ok('studio_pair', { code: tab.owner.code });
        assert.deepEqual(metadata, {
            sessionId: tab.owner.sessionId, scopes, expiresAt: tab.owner.expiresAt,
            room: editor?.room ?? null, documentLabel: editor?.label ?? null,
        });
        return tab;
    }

    function queueStop(tab: FakeCodeTab) {
        const auth = broker.clientTokens.at(-1);
        assert.ok(auth);
        broker.submitEditorCommand(tab.owner.sessionId, auth, { requestId: 'waiting-stop', command: { action: 'stop' } });
    }

    return { client, ok, fails, pair, queueStop, advanceClock: (ms: number) => { now += ms; }, closeServer };
}

function applyArgs(preview: Record<string, unknown>, revision = TARGET.expectedRevision) {
    return { approvalId: preview.approvalId, diff: preview.diff, expectedRevision: revision, summary: 'Lower the bass filter to 600 Hz.' };
}

test('stdio MCP advertises and executes the approved editor workflow', { timeout: 35_000 }, async (context) => {
    const { client, ok, fails, pair } = await fixture(context);
    const { tools } = await client.listTools();
    for (const name of ['get_project_state', 'validate_code', 'preview_edit', 'apply_code', 'run_code', 'stop_playback', 'undo_edit', 'studio_pair', 'studio_disconnect']) {
        const tool = tools.find((item) => item.name === name);
        assert.ok(tool, name);
        assert.equal(tool.annotations?.openWorldHint, false);
        assert.equal(tool.annotations?.readOnlyHint, ['get_project_state', 'validate_code', 'preview_edit'].includes(name));
    }
    assert.ok(tools.some((tool) => tool.name === 'code_patch'));
    assert.match(client.getInstructions() ?? '', /explicit yes in this chat/);
    await fails('get_project_state', 'not_paired');
    assert.deepEqual(await ok('validate_code', { source: BEFORE }), { valid: true, diagnostics: [] });
    const invalid = await fails('validate_code', 'invalid_code', { source: 'fetch("blocked")' });
    assert.ok(invalid.diagnostics?.length);

    const tab = await pair();
    await fails('preview_edit', 'revision_conflict', PREVIEW);
    assert.deepEqual(await ok('get_project_state'), { sessionId: tab.owner.sessionId, ...workspaceEditor() });
    const preview = await ok('preview_edit', PREVIEW);
    assert.match(String(preview.diff), /-.*lpf\(800\)\n/);
    assert.match(String(preview.diff), /\+.*lpf\(600\)\n/);
    const apply = applyArgs(preview);
    await fails('apply_code', 'approval_mismatch', { ...apply, diff: String(apply.diff) + ' ' });
    await fails('preview_edit', 'invalid_code', { ...PREVIEW, newSource: 'fetch("blocked")' });
    assert.equal(tab.editor.source, BEFORE);
    assert.deepEqual(tab.actions, []);

    const edited = await ok('apply_code', apply);
    assert.deepEqual(edited, {
        status: 'applied', room: ROOM, documentId: TARGET.documentId, revision: 5, source: AFTER, sourceHash: hash(AFTER),
    });
    assert.equal(tab.editor.playback.editor, 'idle');
    assert.deepEqual(await ok('apply_code', apply), edited);
    await fails('apply_code', 'request_conflict', { ...apply, summary: 'Different retry summary.' });
    assert.deepEqual(tab.actions, ['apply']);

    const editedTarget = { ...TARGET, expectedRevision: 5 };
    await fails('run_code', 'user_action_required', editedTarget);
    assert.equal(tab.editor.playback.editor, 'idle');
    tab.update({ playback: { ...tab.editor.playback, audioUnlocked: true } });
    tab.failNextRun = true;
    await fails('run_code', 'run_failed', editedTarget);
    const running = await ok('run_code', editedTarget);
    assert.deepEqual(running, {
        status: 'running', playback: { editor: 'playing', transport: 'idle', runningRevision: 5, audioUnlocked: true },
        levels: { peakDbfs: -8, rmsDbfs: -17 }, heard: 'unknown',
    });
    const stopped = await ok('stop_playback');
    assert.deepEqual(stopped, {
        status: 'stopped', playback: { editor: 'idle', transport: 'idle', runningRevision: null, audioUnlocked: true },
    });
    assert.deepEqual(await ok('undo_edit', editedTarget), {
        status: 'undone', room: ROOM, documentId: TARGET.documentId, revision: 6, source: BEFORE, sourceHash: hash(BEFORE),
    });
    await fails('undo_edit', 'nothing_to_undo', { ...TARGET, expectedRevision: 6 });

    tab.pause();
    assert.deepEqual(await ok('studio_disconnect'), { disconnected: true, revoked: true });
    await fails('get_project_state', 'not_paired');
});

test('stdio MCP binds approvals to the displayed document and refuses to undo typed changes', { timeout: 35_000 }, async (context) => {
    const { ok, fails, pair, queueStop } = await fixture(context);
    const tab = await pair();
    await ok('get_project_state');
    const first = applyArgs(await ok('preview_edit', PREVIEW));
    tab.update({ room: 'a-different-room' });
    await fails('apply_code', 'document_changed', first);
    await fails('run_code', 'document_changed', TARGET);
    await fails('stop_playback', 'document_changed');
    tab.update({ room: ROOM, visible: false });
    await fails('apply_code', 'editor_not_visible', first);
    tab.update({ visible: true, revision: 5, source: MANUAL, sourceHash: hash(MANUAL) });
    await fails('apply_code', 'revision_conflict', first);
    await fails('preview_edit', 'revision_conflict', { ...PREVIEW, expectedRevision: 5 });
    assert.equal(tab.editor.source, MANUAL);
    assert.deepEqual(tab.actions, []);

    await ok('get_project_state');
    const newTarget = { ...TARGET, expectedRevision: 5 };
    const second = applyArgs(await ok('preview_edit', { ...newTarget, newSource: AFTER }), 5);
    await ok('apply_code', second);
    tab.update({ revision: 7, source: BEFORE, sourceHash: hash(BEFORE) });
    await ok('get_project_state');
    await fails('undo_edit', 'undo_conflict', { ...TARGET, expectedRevision: 7 });
    assert.equal(tab.editor.source, BEFORE);

    tab.pause();
    queueStop(tab);
    await fails('run_code', 'draft_pending', { ...TARGET, expectedRevision: 7 });
});

test('stdio MCP requires editor sharing and the scope of each requested action', { timeout: 35_000 }, async (context) => {
    const { ok, fails, pair } = await fixture(context);
    await pair(['read', 'edit', 'perform'], null);
    await fails('get_project_state', 'editor_not_shared');
    await fails('stop_playback', 'editor_not_shared');
    const tab = await pair(['read']);
    await ok('get_project_state');
    const preview = await ok('preview_edit', PREVIEW);
    await fails('apply_code', 'insufficient_scope', applyArgs(preview));
    await fails('run_code', 'insufficient_scope', TARGET);
    await fails('stop_playback', 'insufficient_scope');
    await fails('undo_edit', 'insufficient_scope', TARGET);
    assert.deepEqual(tab.actions, []);
});

test('stdio MCP distinguishes revocation, a lost tab, an expired lease, and an offline broker', { timeout: 35_000 }, async (context) => {
    const { ok, fails, pair, advanceClock, closeServer } = await fixture(context);
    const revoked = await pair();
    revoked.revoke();
    await fails('get_project_state', 'pairing_revoked');

    const gone = await pair();
    gone.pause();
    advanceClock(30_000);
    await fails('get_project_state', 'tab_unreachable');

    const expired = await pair();
    expired.pause();
    advanceClock(20 * 60_000);
    await fails('get_project_state', 'pairing_expired');

    await closeServer();
    await fails('get_project_state', 'bridge_offline');
    assert.deepEqual(await ok('validate_code', { source: BEFORE }), { valid: true, diagnostics: [] });
});

test('stdio MCP times out only after an unresponsive owner can no longer receive the command', { timeout: 35_000 }, async (context) => {
    const { ok, fails, pair } = await fixture(context, true);
    const tab = await pair();
    tab.pause();
    await ok('get_project_state');
    await fails('run_code', 'browser_timeout', TARGET);
    tab.update({ visible: true });
    assert.deepEqual(tab.actions, []);
});

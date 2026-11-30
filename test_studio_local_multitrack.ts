import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createStudioProject, parseStudioProject } from './src/lib/studio/commands';

const tool = 'code_patch_multi';
const edits = [{ trackId: 'bass', source: 'note("e2 b2").s("triangle")' }, { trackId: 'drums', source: 's("bd sd")' }];
const stageArgs = { baseRevision: 0, edits, requestId: 'two-track-review' };

function cli(args: string[], data?: unknown) {
    const reply = spawnSync(process.execPath, ['--import', 'tsx', resolve('tools/studio-cli.ts'), ...args], {
        input: data === undefined ? undefined : JSON.stringify(data), encoding: 'utf8', windowsHide: true, timeout: 15_000,
    });
    assert.ifError(reply.error);
    assert.equal(reply.signal, null);
    return { exit: reply.status, value: JSON.parse(reply.stdout) };
}

async function mcp(args: string[]) {
    const client = new Client({ name: 'local-multi-track-test', version: '1' });
    await client.connect(new StdioClientTransport({
        command: process.execPath, args: ['--import', 'tsx', resolve('tools/studio-mcp.ts'), ...args], stderr: 'pipe',
    }));
    return client;
}

test('CLI discovers the multi-track write operation; read-only MCP does not expose it', { timeout: 30_000 }, async () => {
    const described = cli(['tools', 'describe', tool]);
    assert.equal(described.exit, 0);
    assert.equal(described.value.result.tool.mutates, true);
    const client = await mcp([]);
    try {
        assert.ok(!(await client.listTools()).tools.some(({ name }) => name === tool));
    } finally { await client.close(); }
});

test('CLI and writable MCP share one local multi-track review, revision and undo entry', { timeout: 45_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-multitrack-'));
    const file = join(dir, 'project.json');
    const initial = createStudioProject({ bass: 's("sine")', drums: 's("hh")', melody: 's("piano")' });
    writeFileSync(file, JSON.stringify(initial), { flag: 'wx' });
    const read = () => parseStudioProject(JSON.parse(readFileSync(file, 'utf8')));
    const call = (name: string, data: unknown) => cli(['call', name, '--file', file], data);
    try {
        const client = await mcp(['--file', file, '--write']);
        try {
            assert.ok((await client.listTools()).tools.some(t => t.name === tool && !t.annotations?.readOnlyHint));
            const staged = call(tool, stageArgs);
            assert.equal(staged.exit, 0);
            const draftId = staged.value.result.draftId;
            assert.equal(typeof draftId, 'string');
            const forReview = read();
            assert.deepEqual(forReview.tracks, initial.tracks);
            assert.equal(forReview.revision, 0);
            assert.equal(forReview.multiDraft?.id, draftId);
            assert.deepEqual(forReview.multiDraft?.edits, edits);
            const retry = await client.callTool({ name: tool, arguments: stageArgs });
            assert.equal(retry.isError, false);
            assert.deepEqual(retry.structuredContent, staged.value);
            assert.deepEqual(read(), forReview);
            assert.notEqual(call('code_apply', { baseRevision: 1, draftId }).exit, 0);
            assert.deepEqual(read(), forReview, 'stale Apply must not change either track or the staged proposal');
            const approved = await client.callTool({ name: 'code_apply', arguments: { baseRevision: 0, draftId } });
            assert.equal(approved.isError, false);
            const after = read();
            assert.equal(after.revision, 1);
            assert.equal(after.undo.length, 1);
            assert.deepEqual(after.tracks, { ...initial.tracks, bass: 'expr:note(m("e2 b2")).s("triangle")', drums: 'expr:s("bd sd")' });
            assert.equal(call('code_undo', { baseRevision: 1 }).exit, 0);
            assert.deepEqual(read().tracks, initial.tracks);
            assert.equal(read().revision, 2);
            const redone = await client.callTool({ name: 'code_redo', arguments: { baseRevision: 2 } });
            assert.equal(redone.isError, false);
            assert.deepEqual(read().tracks, after.tracks);
            assert.equal(read().revision, 3);
        } finally { await client.close(); }
    } finally { unlinkSync(file); rmdirSync(dir); }
});

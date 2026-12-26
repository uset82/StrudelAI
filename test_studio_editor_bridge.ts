import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createElement, createRef, useImperativeHandle } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useCodeEditorBridge, type CodeEditorBridge } from './src/hooks/useCodeEditorBridge';
import { codeDraftRevision, editRoomDraft, openHomeTake, readRoomDrafts } from './src/lib/studio/homeCodeDrafts';
import {
    approvalIdFor, checkAssistantEdit, checkEditorUndo, editorSourceHash, lineDiff, validateEditorCode,
} from './src/lib/studio/editorBridge';

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const before = 'stack(\n  s("bd*4"),\n  note("c2").s("sine").lpf(800)\n)';
const after = before.replace('800', '600');

const runCommand = {
    action: 'run', room: 'room', documentId: 'workspace', expectedRevision: 7, sourceHash: hash(before),
} as const;
const consent = {
    sessionId: 'session', shareEditor: true, allowEdit: true, allowPerform: true, stillAuthorized: () => true,
};

function mountedEditor(t: TestContext) {
    const dom = new JSDOM('<div id="mount"></div>');
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
    const root = createRoot(dom.window.document.getElementById('mount')!);
    t.after(async () => {
        root.unmount();
        // Flush the React scheduler's pending window tasks before removing the DOM.
        await new Promise<void>(resolve => setImmediate(resolve));
        dom.window.close();
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else Reflect.deleteProperty(globalThis, 'window');
    });
    type Options = Parameters<typeof useCodeEditorBridge>[0];
    let runs = 0;
    let stops = 0;
    const ref = createRef<CodeEditorBridge>();
    let options: Options = {
        room: 'room', documentId: 'workspace', revision: 7, source: before, label: 'Workspace', view: 'code',
        visible: true, bpm: 120, key: null, editorPlayback: 'idle', transport: 'idle',
        audioUnlocked: () => true,
        write: () => assert.fail('Unexpected write'),
        run: async (_source, authorized) => {
            if (authorized && !authorized()) return 'superseded';
            runs++;
            render({ editorPlayback: 'playing', transport: 'playing' });
            return 'playing';
        },
        stop: () => {
            stops++;
            render({ editorPlayback: 'idle', transport: 'idle' });
        },
        meter: () => ({ peakDbfs: -8, rmsDbfs: -20 }),
    };
    function Harness() {
        const bridge = useCodeEditorBridge(options);
        useImperativeHandle(ref, () => bridge, [bridge]);
        return null;
    }
    function render(patch: Partial<Options>) {
        options = { ...options, ...patch };
        flushSync(() => root.render(createElement(Harness)));
    }
    render({});
    return { bridge: ref.current!, render, counts: () => ({ runs, stops }) };
}

test('paired Run does not restart a playing take, and Stop always stops the sound', async (t) => {
    const { bridge, counts, render } = mountedEditor(t);
    await bridge.runFromEditor(before);
    const result = await bridge.execute(runCommand, consent);
    assert.ok(result.ok && result.status === 'running');
    assert.equal(result.playback.runningRevision, 7);
    assert.equal(result.heard, 'unknown');
    assert.deepEqual(result.levels, { peakDbfs: -8, rmsDbfs: -20 });
    render({ visible: false });
    const stop = { action: 'stop' } as const;
    assert.equal((await bridge.execute(stop, consent)).ok, true);
    render({ transport: 'playing' });
    const repeated = await bridge.execute(stop, consent);
    assert.ok(repeated.ok && repeated.status === 'stopped');
    assert.equal(repeated.playback.transport, 'idle');
    assert.deepEqual(counts(), { runs: 1, stops: 2 });
});

test('run invalidates late starts after expiry and does not report revoked playback', async (t) => {
    const { bridge, render } = mountedEditor(t);
    let allowed: (() => boolean) | undefined;
    render({ run: async (_source, authorized) => {
        allowed = authorized;
        return new Promise(() => {});
    } });
    const late = await bridge.execute(runCommand, { ...consent, expiresAt: Date.now() + 100 });
    assert.ok(!late.ok && late.error.code === 'browser_timeout');
    assert.equal(allowed?.(), false);
    let authorized = true;
    render({ run: async () => {
        authorized = false;
        return 'playing';
    } });
    const revoked = await bridge.execute(runCommand, { ...consent, stillAuthorized: () => authorized });
    assert.ok(!revoked.ok && revoked.error.code === 'pairing_revoked');
});

test('interrupted measurement, locked audio and engine failures never report a successful run', async (t) => {
    const { bridge, counts, render } = mountedEditor(t);
    render({ audioUnlocked: () => false });
    const locked = await bridge.execute(runCommand, consent);
    assert.ok(!locked.ok && locked.error.code === 'user_action_required');
    assert.equal(counts().runs, 0);
    render({ audioUnlocked: () => true, meter: () => {
        render({ editorPlayback: 'idle' });
        return undefined;
    } });
    const interrupted = await bridge.execute(runCommand, consent);
    assert.ok(!interrupted.ok && interrupted.error.code === 'run_failed');
    assert.equal((await bridge.snapshot())?.playback.runningRevision, null);
    render({ run: async () => { throw new Error('Sample failed at private-fixture-path'); } });
    const failure = await bridge.execute(runCommand, consent);
    assert.ok(!failure.ok && failure.error.code === 'run_failed');
    assert.doesNotMatch(JSON.stringify([failure, await bridge.snapshot()]), /private-fixture-path/);
    assert.match(bridge.lastError() ?? '', /private-fixture-path/, 'The person at the screen sees the full text.');
});

test('editor diff identifies replacements and preserves the exact line endings', () => {
    const value = lineDiff(before, after);
    assert.deepEqual(value.changedLines, {
        old: [{ line: 3, text: '  note("c2").s("sine").lpf(800)' }],
        new: [{ line: 3, text: '  note("c2").s("sine").lpf(600)' }],
    });
    assert.match(value.diff, /@@ -1,4 \+1,4 @@/);
    assert.match(value.diff, /- {2}note.*800.*\n\+ {2}note.*600/);
    assert.deepEqual(lineDiff(before, before), { diff: '', changedLines: { old: [], new: [] } });
    assert.match(lineDiff('s("bd")', 's("bd")\n').diff, /No newline at end of file/);
});

test('editor diff stays bounded for many fully changed lines', () => {
    const value = lineDiff('a\n'.repeat(16_384), 'b\n'.repeat(16_384));
    assert.equal(value.changedLines.old.length, 16_384);
    assert.equal(value.changedLines.new.length, 16_384);
    assert.ok(value.diff.length < 131_584);
});

test('UTF-8 hashing agrees between Node and Web Crypto', async () => {
    const text = '// Café ♫ 🌿\nnote("c3")\n';
    assert.equal(hash(text), '4600ef6e0597864c010efa6930bd495a68d6935f3452e2014d4e090ad70fed1b');
    assert.equal(await editorSourceHash(text), hash(text));
});

test('approval IDs bind the session, room, document, revision, and both hashes', async () => {
    const input = { sessionId: 'session', room: 'room', documentId: 'workspace', expectedRevision: 2, sourceHash: hash(before), newSourceHash: hash(after) };
    const expected = approvalIdFor(input, hash);
    assert.equal(await approvalIdFor(input, editorSourceHash), expected);
    for (const key of Object.keys(input) as (keyof typeof input)[]) {
        const changed = { ...input, [key]: key === 'expectedRevision' ? 3 : 'other-' + input[key] };
        assert.notEqual(approvalIdFor(changed, hash), expected, key);
    }
});

test('editor validation accepts a musical edit and ignores identifiers in comments and strings', () => {
    assert.deepEqual(checkAssistantEdit(before, after), { ok: true, diagnostics: [] });
    assert.equal(validateEditorCode('note("c2").lpf(sine.range(1e2, 8e2)) // window fetch =>').ok, true);
    assert.equal(validateEditorCode('s("window [x]")').ok, true);
    assert.equal(validateEditorCode('/* fetch ["sample"] */ note("c2")').ok, true);
    assert.equal(validateEditorCode('note("c2").off(0.5, x => x.add(note(12)).gain(.4)).every(4, (y) => y.rev())').ok, true);
    assert.equal(validateEditorCode('arrange([4, s("bd*4")], [8, s("bd*4, hh*8")])').ok, true);
    assert.equal(checkAssistantEdit('const pattern = s("bd");\nnote("c2").lpf(800)', 'const pattern = s("bd");\nnote("c2").lpf(600)').ok, true);
});

test('editor validation rejects invalid syntax and unsupported changed code', () => {
    const invalid = [
        'fetch("sample")', 'window.foo()', 'note["lpf"](800)',
        'note("c2").unknown(2)', 'note("c2".lpf(800)', 'note("c2");', 'note("c2").lpf(1).gain(x = 1)',
        'new note("c2")', 'this.note("c2")', 's(\x60bd\x60)', 's("bd")' + ' '.repeat(32_768),
    ];
    for (const source of invalid) {
        assert.equal(validateEditorCode(source).ok, false, source.slice(0, 80));
        assert.equal(checkAssistantEdit(before, source).ok, false, source.slice(0, 80));
    }
    assert.equal(checkAssistantEdit('/*\nunknown(9)\n*/\ns("bd")', 'unknown(9)\ns("bd")').ok, false);
});

test('undo matches both revision and hash and requires an assistant edit', () => {
    const current = { revision: 7, sourceHash: hash(after) };
    assert.equal(checkEditorUndo(current, current), null);
    assert.equal(checkEditorUndo(current)?.error.code, 'nothing_to_undo');
    assert.equal(checkEditorUndo({ ...current, revision: 8 }, current)?.error.code, 'undo_conflict');
    assert.equal(checkEditorUndo({ ...current, sourceHash: hash(before) }, current)?.error.code, 'undo_conflict');
});

test('room drafts start and increment independent editor revisions', () => {
    const live = readRoomDrafts('test-', () => null);
    assert.equal(codeDraftRevision(), 0);
    const workspace = editRoomDraft(live, before);
    assert.equal(workspace.active, 'workspace');
    assert.equal(workspace.items[0].revision, 1);
    const incoming = openHomeTake(workspace, before, after, 120);
    assert.equal(incoming.active, 'take-1');
    assert.deepEqual(incoming.items.map(codeDraftRevision), [1, 0]);
    const edited = editRoomDraft(incoming, before);
    assert.deepEqual(edited.items.map(codeDraftRevision), [1, 1]);
    const reopened = openHomeTake(edited, before, before, 120);
    assert.equal(reopened.active, incoming.active);
    assert.deepEqual(reopened.items.map(codeDraftRevision), [1, 1]);
});

test('older workspace and demo drafts are readable at revision zero', () => {
    const fromStorage = readRoomDrafts('test-', (key) => ({ 'test-demo': before, 'test-active': 'demo' })[key] ?? null);
    assert.equal(fromStorage.active, 'demo');
    assert.equal(codeDraftRevision(fromStorage.items[0]), 0);
    assert.equal(editRoomDraft(fromStorage, after).items[0].revision, 1);
    const workspace = editRoomDraft({ ...fromStorage, active: 'unavailable' }, after);
    assert.equal(workspace.active, 'workspace');
    assert.deepEqual(workspace.items.map(codeDraftRevision), [0, 1]);
});

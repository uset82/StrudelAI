import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodingEditorAdapter, type CodingEditorBinding } from './src/lib/studio/codingEditorAdapter';
import { writeHomeCodingSource } from './src/hooks/useCodingEditorBinding';
import { useWorkstationStore } from './src/store/useWorkstationStore';

function fixture() {
    let doc = { documentId: 'studio/room/draft-a', revision: 4, source: '// keep this comment\ns("bd")', bpm: 96 };
    let unlocked = false;
    let played = '';
    const editor = createCodingEditorAdapter((): CodingEditorBinding => ({
        read: () => ({ ...doc }),
        write(source, bpm) { doc = { ...doc, source, bpm: bpm ?? doc.bpm, revision: doc.revision + 1 }; },
        unlock: async gesture => unlocked || (unlocked = gesture),
        audition: async (source, _bpm, fresh) => { if (!fresh()) return false; played = source; return true; },
        stop: () => { played = ''; },
    }));
    return { editor, read: () => doc, played: () => played, change(id: string) { doc = { ...doc, documentId: id }; } };
}

test('writing, auditioning, applying and undoing preserve the exact open source', async () => {
    const f = fixture();
    const original = await f.editor.snapshot();
    const source = original.source.replace('bd', 'hh*8') + '\n';
    assert.equal(await f.editor.play(original, source, 102), false);
    assert.equal(f.played(), '');
    assert.equal(await f.editor.play(original, source, 102, true), true);
    assert.equal(f.played(), source);
    assert.equal(f.read().source, original.source);
    f.editor.stop();
    assert.equal(f.played(), '');
    const applied = await f.editor.apply(original, source, 102);
    assert.equal(applied.source, source);
    assert.equal(applied.bpm, 102);
    assert.ok(f.editor.isCurrent(applied));
    await f.editor.undo(applied);
    assert.equal(f.read().source, original.source);
    assert.equal(f.read().bpm, 96);
});

test('a different tab with identical source cannot receive the proposal', async () => {
    const f = fixture();
    const before = await f.editor.snapshot();
    f.change('studio/room/draft-b');
    await assert.rejects(() => f.editor.apply(before, 's("cp")'), /open code changed/i);
    await assert.rejects(() => f.editor.play(before, 's("cp")', 96, true), /open code changed/i);
    assert.equal(f.played(), '');
});

test('Home undo restores both unsaved OLED text and the previously applied score', () => {
    const store = useWorkstationStore;
    const original = store.getState();
    try {
        const draft = '// unfinished take\ns("hh*8")\n';
        store.getState().setCode(draft);
        const undo = writeHomeCodingSource('note("d2").s("triangle")', 96);
        assert.equal(store.getState().appliedCode, 'note("d2").s("triangle")');
        assert.equal(store.getState().bpm, 96);
        undo();
        assert.equal(store.getState().code, draft);
        assert.equal(store.getState().appliedCode, original.appliedCode);
        assert.equal(store.getState().tracks, original.tracks);
        assert.equal(store.getState().bpm, original.bpm);
    } finally {
        store.setState(original, true);
    }
});

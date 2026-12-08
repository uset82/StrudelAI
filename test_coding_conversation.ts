import assert from 'node:assert/strict';
import test from 'node:test';
import { CodingConversation } from './src/lib/studio/codingConversation';
import { createCodingEditorAdapter } from './src/lib/studio/codingEditorAdapter';
import type { CodingResponse } from './src/lib/music-agent/codingContract';
import { chatTransport } from './src/lib/agent/requestIntent';

const arrangement = {
    type: 'update_tracks', author: 'openrouter', thought: 'A short bass phrase.', disposition: 'draft', bpm: 96,
    tracks: { drums: null, bass: 'note("d2 a1").s("triangle")', melody: null, fx: null, voice: null },
} satisfies CodingResponse;

function session(applyInWorkspace = false) {
    let live = { documentId: 'one', revision: 0, source: '// Original\ns("hh")', bpm: 120, applyInWorkspace };
    let heard = '', unlocked = false;
    let cycle: (() => void) | undefined;
    const editor = createCodingEditorAdapter(() => ({
        read: () => live,
        write: (source, bpm) => { live = { ...live, revision: live.revision + 1, source, bpm: bpm ?? live.bpm }; },
        unlock: async gesture => unlocked || gesture && (unlocked = true),
        audition: async (source, _bpm, current) => { if (!current()) return false; heard = source; return true; },
        updatePlaying: async (source, _bpm, current) => {
            if (heard) cycle = () => { if (heard && current()) heard = source; };
        },
        stop: () => { heard = ''; },
    }));
    const conversation = new CodingConversation();
    const actions: Array<string | undefined> = [];
    const retry = async (action?: 'builtin') => { actions.push(action); };
    const receive = async (response: CodingResponse) => conversation.receive('write a bass line', response,
        await editor.snapshot(), editor, retry, () => {});
    return { conversation, receive, editor, retry, actions, live: () => live, heard: () => heard, cycle: () => cycle?.(),
        switchDocument: () => { live = { ...live, documentId: 'two' }; } };
}

test('the Code workspace applies valid code immediately with Undo, even when audio is locked', async () => {
    const s = session(true);
    const original = s.live();
    await s.receive({ ...arrangement, disposition: 'play' });
    const review = s.conversation.snapshot().review!;
    assert.equal(review.status, 'applied');
    assert.equal(review.workspace, true);
    assert.equal(s.live().source, review.source);
    assert.equal(s.heard(), '');
    assert.equal(s.conversation.context(await s.editor.snapshot()).pendingDraft, undefined);
    await s.conversation.undo();
    assert.equal(s.live().source, original.source);
    assert.equal(s.live().bpm, original.bpm);
});

test('live workspace applies and undoes at the next cycle, and Stop cancels a queued change', async () => {
    const s = session(true);
    const original = s.live().source;
    await s.editor.play(await s.editor.snapshot(), original, undefined, true);
    await s.receive(arrangement);
    const applied = s.live().source;
    assert.notEqual(applied, original);
    assert.equal(s.heard(), original);
    s.cycle();
    assert.equal(s.heard(), applied);
    await s.conversation.undo();
    assert.equal(s.heard(), applied);
    s.cycle();
    assert.equal(s.heard(), original);
    const pending = await s.editor.snapshot();
    s.editor.stop();
    await s.conversation.receive('write a bass line', arrangement, pending, s.editor, s.retry, () => {});
    s.cycle();
    assert.equal(s.live().source, applied);
    assert.equal(s.heard(), '');
});

test('a musical reply for an old document leaves the current editor untouched', async () => {
    const s = session(true);
    const old = await s.editor.snapshot();
    s.switchDocument();
    await s.conversation.receive('write a bass line', arrangement, old, s.editor, s.retry, () => {});
    assert.equal(s.live().source, old.source);
    assert.match(s.conversation.snapshot().failure!.message, /editor changed/i);
});

test('draft, preview, apply, playback and undo preserve source and tempo', async () => {
    const s = session();
    const original = s.live();
    await s.receive(arrangement);
    const draft = s.conversation.snapshot().review!;
    assert.equal(s.heard(), '');
    assert.equal(s.live(), original);
    assert.equal(s.conversation.context(await s.editor.snapshot()).pendingDraft?.source, draft.source);
    await s.conversation.preview();
    assert.equal(s.heard(), draft.source);
    assert.equal(s.live(), original);
    await s.conversation.apply();
    assert.equal(s.live().source, draft.source);
    assert.equal(s.live().bpm, 96);
    assert.equal(s.heard(), '');
    await s.conversation.play();
    assert.equal(s.heard(), draft.source);
    await s.conversation.undo();
    assert.equal(s.live().source, original.source);
    assert.equal(s.live().bpm, original.bpm);
});

test('an explicit play request waits for audio unlock; a switched tab cannot apply the draft', async () => {
    const s = session();
    await s.receive({ ...arrangement, disposition: 'play' });
    assert.equal(s.conversation.snapshot().review?.status, 'locked');
    assert.equal(s.live().revision, 0);
    s.switchDocument();
    assert.equal(s.conversation.context(await s.editor.snapshot()).pendingDraft, undefined);
    await s.conversation.play();
    assert.equal(s.conversation.snapshot().review?.status, 'stale');
    assert.equal(s.live().revision, 0);
    assert.equal(s.heard(), '');
    await s.conversation.retryRequest();
    assert.deepEqual(s.actions, [undefined]);
});

test('a provider failure leaves the current draft in place and dispatches built-in only on request', async () => {
    const s = session();
    await s.receive(arrangement);
    const draft = s.conversation.snapshot().review;
    await s.receive({ type: 'chat', author: 'studio', message: 'OpenRouter is unavailable.', retry: true, builtInAvailable: true });
    assert.equal(s.conversation.snapshot().review, draft);
    assert.deepEqual(s.actions, []);
    await s.conversation.tryBuiltIn();
    assert.deepEqual(s.actions, ['builtin']);
    assert.equal(s.heard(), '');
});

test('history contains only six completed exchanges and is local to the studio instance', async () => {
    const s = session();
    for (let i = 1; i <= 8; i++) s.conversation.remember('request ' + i, 'answer ' + i);
    const history = s.conversation.context(await s.editor.snapshot()).history;
    assert.equal(history.length, 12);
    assert.deepEqual(history[0], { role: 'user', content: 'request 3' });
    assert.equal(new CodingConversation().context(undefined).history.length, 0);
});

test('standalone transport stays local while composition requests reach the coding assistant', () => {
    assert.equal(chatTransport('please stop the music!'), 'stop');
    assert.equal(chatTransport('resume playback'), 'start');
    assert.equal(chatTransport('play salsa at 96 BPM with no kick'), undefined);
    assert.equal(chatTransport('write a pattern and stop it after four bars'), undefined);
});

test('chat and track replies omit the OpenRouter prefix while preserving built-in labels', async () => {
    const s = session();
    const logged: string[] = [];
    await s.conversation.receive(
        'dimelo perro',
        { type: 'chat', author: 'openrouter', message: '¡Dímelo, perro! ¿Qué armamos?' },
        await s.editor.snapshot(),
        s.editor,
        s.retry,
        msg => logged.push(msg),
    );
    await s.conversation.receive(
        'write a bass line',
        arrangement,
        await s.editor.snapshot(),
        s.editor,
        s.retry,
        msg => logged.push(msg),
    );
    await s.conversation.receive(
        'play a built-in beat',
        { ...arrangement, author: 'builtin' },
        await s.editor.snapshot(),
        s.editor,
        s.retry,
        msg => logged.push(msg),
    );
    assert.deepEqual(logged, [
        '¡Dímelo, perro! ¿Qué armamos?',
        'A short bass phrase.',
        'Built-in generator · A short bass phrase.',
    ]);

    // DJB-016: Retryable chat failure is surfaced only via state.failure (Retry card), not duplicated into the chat log.
    const beforeCount = logged.length;
    await s.conversation.receive(
        'haz algo',
        { type: 'chat', author: 'studio', message: 'No pude validar el patrón generado.', retry: true, builtInAvailable: true },
        await s.editor.snapshot(),
        s.editor,
        s.retry,
        msg => logged.push(msg),
    );
    assert.equal(logged.length, beforeCount);
    assert.equal(s.conversation.snapshot().failure?.message, 'No pude validar el patrón generado.');
});

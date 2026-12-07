import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPairedDeckRegistry, type PairedDeckControlPort, type PairedDjSnapshot } from './src/lib/dj/pairedDecks';

test('each tab owns its deck transport, reads manual changes and deduplicates delivery through a poll interruption', () => {
    const owner = createPairedDeckRegistry();
    const secondTab = createPairedDeckRegistry();
    const deck = { playing: true, bpm: 120, bar: 12, low: 0.5, mid: 0.5, high: 0.5, filter: 0.5, echo: 0, fader: 1 };
    const state: PairedDjSnapshot = { decks: { A: { ...deck }, B: { ...deck } }, crossfader: 0, bpm: 120, bar: 12,
        audioUnlocked: true, recording: true, nextArmed: null, section: 'Deck A' };
    let applied = false, executions = 0, cancellations = 0;
    const port: PairedDeckControlPort = {
        snapshot: () => state,
        execute(requestId) {
            executions++;
            return { read: () => applied ? { requestId, status: 'applied', actualBar: 13 } : { requestId, status: 'armed', targetBar: 13 },
                cancel() { cancellations++; } };
        },
    };
    const unbind = owner.bind(port);
    const command = { action: 'transition', from: 'A', bars: 8, style: 'bass_swap' } as const;
    assert.equal(secondTab.apply('cue', command).status, 'rejected');
    assert.equal(secondTab.snapshot(), null);
    assert.equal(owner.apply('cue', command).status, 'armed');
    state.decks.B.echo = 0.36;
    state.crossfader = 0.44;
    assert.equal(owner.snapshot()?.decks.B.echo, 0.36);
    assert.equal(owner.snapshot()?.crossfader, 0.44);
    applied = true;
    state.crossfader = 1;
    assert.deepEqual(owner.apply('cue', command), { requestId: 'cue', status: 'applied', actualBar: 13 });
    assert.equal(executions, 1);
    assert.equal(cancellations, 0);
    owner.revoke();
    assert.equal(cancellations, 1);
    assert.equal(owner.receipt('cue'), undefined);
    owner.apply('cue', command);
    assert.equal(executions, 2);
    unbind();
    assert.equal(owner.snapshot(), null);
    assert.equal(owner.receipt('cue'), undefined);
});

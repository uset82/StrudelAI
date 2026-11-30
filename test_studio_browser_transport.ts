import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchStudioTransport, setStudioTransportState } from './src/lib/studio/browser-transport';

test('the common transport never unlocks audio on behalf of a paired client', () => {
    let gestures = 0;
    const armed: boolean[] = [];
    const runtime = { audioUnlocked: () => false, requestLocalUnlock: () => gestures++, setArmed: (value: boolean) => armed.push(value) };
    assert.equal(dispatchStudioTransport('start', 'paired', runtime), false);
    assert.equal(dispatchStudioTransport('stop', 'paired', runtime), false);
    assert.deepEqual(armed, []);
    assert.equal(gestures, 0);
    assert.equal(dispatchStudioTransport('start', 'local', runtime), false);
    assert.equal(gestures, 1);
    assert.equal(dispatchStudioTransport('stop', 'local', runtime), true);
    assert.deepEqual(armed, [false]);
    assert.equal(gestures, 1);
});

test('local and paired commands set the same transport and keep all project data', () => {
    const tracks = { drums: '', bass: 'note("c2")', melody: '', voice: '', fx: '' };
    let state = { tracks, revision: 4, isPlaying: false };
    const runtime = {
        audioUnlocked: () => true,
        requestLocalUnlock: () => assert.fail('The active context must not be unlocked twice.'),
        setArmed: (armed: boolean) => { state = setStudioTransportState(state, armed); },
    };
    assert.equal(dispatchStudioTransport('start', 'local', runtime), true);
    const active = state;
    assert.equal(dispatchStudioTransport('start', 'paired', runtime), true);
    assert.equal(state, active);
    assert.equal(dispatchStudioTransport('stop', 'paired', runtime), true);
    assert.deepEqual(state, { tracks, revision: 4, isPlaying: false });
    assert.equal(state.tracks, tracks);
});

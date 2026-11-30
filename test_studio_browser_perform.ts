import assert from 'node:assert/strict';
import test from 'node:test';
import {
    BROWSER_PERFORM_ACK_SLACK_MS, createBrowserPerformSession,
    type BrowserPerformAck, type BrowserPerformAction, type BrowserPerformActivity,
} from './src/lib/studio/browser-perform';

const transport = (requestId: string, action: BrowserPerformAction, ttlMs = 10_000) => ({
    requestId, command: { type: 'transport', action }, ttlMs,
});

function fixture(allowed = true, initialUnlock = true) {
    let now = 0;
    let unlocked = initialUnlock;
    let paired = true;
    let playing = false;
    const actions: BrowserPerformAction[] = [];
    const deadlines: number[] = [];
    const activity: BrowserPerformActivity[] = [];
    const queue = new Map<string, ReturnType<typeof transport> & { expiresAt: number }>();
    const receipts = new Map<string, BrowserPerformAck>();
    const project = { revision: 9, tracks: { drums: "s('bd')", bass: "note('e2')", melody: '', voice: '', fx: '' } };
    const browser = createBrowserPerformSession({
        allowed, isAudioUnlocked: () => unlocked, now: () => now,
        execute(action, expiresAt) { actions.push(action); deadlines.push(expiresAt); playing = action === 'start'; return true; },
        onAction(event) { activity.push(event); },
    });
    const relay = (commandAck?: BrowserPerformAck) => {
        const target = commandAck && queue.get(commandAck.requestId);
        const accepted = paired && !!target && now < target.expiresAt && !receipts.has(target.requestId);
        if (accepted && commandAck) receipts.set(commandAck.requestId, commandAck);
        const next = paired && [...queue.values()].find(command => now < command.expiresAt && !receipts.has(command.requestId));
        return {
            paired, command: next ? { requestId: next.requestId, command: next.command, ttlMs: next.expiresAt - now } : null,
            ...(commandAck ? { commandAckResult: { requestId: commandAck.requestId, accepted } } : {}),
        };
    };
    const poll = () => {
        const attempt = browser.beginSync();
        browser.acceptSync(attempt, relay(attempt.commandAck));
        return attempt.commandAck;
    };
    return {
        browser, relay, poll, receipts, actions, activity, project, deadlines,
        isPlaying: () => playing,
        advance: (delta: number) => { now += delta; },
        setUnlock: (value: boolean) => { unlocked = value; },
        revoke: () => { paired = false; queue.clear(); },
        enqueue: (requestId: string, action: BrowserPerformAction, ttlMs = 10_000) => {
            queue.set(requestId, { ...transport(requestId, action, ttlMs), expiresAt: now + ttlMs });
        },
    };
}

test('simulated relay can start and stop through one accepted ack each without editing the project', () => {
    const f = fixture();
    const original = structuredClone(f.project);
    f.enqueue('start-1', 'start');
    f.enqueue('stop-1', 'stop');
    assert.equal(f.poll(), undefined);
    assert.equal(f.browser.hasPendingAck(), true);
    assert.equal(f.isPlaying(), false);
    const start = f.browser.beginSync();
    assert.deepEqual(start.commandAck, { requestId: 'start-1', status: 'scheduled' });
    const startReply = f.relay(start.commandAck);
    assert.equal(f.isPlaying(), false, 'an ack alone must not execute');
    f.browser.acceptSync(start, startReply);
    assert.equal(f.isPlaying(), true);
    f.browser.acceptSync(start, startReply);
    assert.deepEqual(f.actions, ['start']);
    assert.deepEqual(f.poll(), { requestId: 'stop-1', status: 'scheduled' });
    assert.equal(f.isPlaying(), false);
    assert.deepEqual(f.actions, ['start', 'stop']);
    assert.equal(f.browser.hasPendingAck(), false);
    assert.deepEqual(f.activity, [
        { requestId: 'start-1', action: 'start', status: 'executed' },
        { requestId: 'stop-1', action: 'stop', status: 'executed' },
    ]);
    assert.deepEqual(f.project, original);
});

test('dispatch receives the deadline measured from the delivery sync start, not the late reply', () => {
    const f = fixture();
    f.advance(100);
    f.enqueue('deadline', 'start', 1_000);
    const delivery = f.browser.beginSync();
    f.advance(200);
    const reply = f.relay();
    f.advance(100);
    f.browser.acceptSync(delivery, reply);
    f.poll();
    assert.deepEqual(f.actions, ['start']);
    assert.deepEqual(f.deadlines, [900]);
});

test('a pairing without granted perform ignores commands and sends no command ack', () => {
    const f = fixture(false);
    f.enqueue('not-granted', 'start');
    f.poll();
    assert.equal(f.browser.hasPendingAck(), false);
    assert.equal(f.poll(), undefined);
    assert.equal(f.receipts.size, 0);
    assert.deepEqual(f.actions, []);
});

test('locked arrival is rejected with user_action_required and can never execute after unlock', () => {
    const f = fixture(true, false);
    f.enqueue('locked', 'start');
    f.poll();
    f.setUnlock(true);
    assert.deepEqual(f.poll(), { requestId: 'locked', status: 'rejected', reason: 'user_action_required' });
    assert.equal(f.receipts.get('locked')?.status, 'rejected');
    f.browser.acceptSync(f.browser.beginSync(), { paired: true, command: transport('locked', 'start') });
    assert.equal(f.poll(), undefined);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.activity, [{ requestId: 'locked', action: 'start', status: 'rejected', reason: 'user_action_required' }]);
});

test('response transit and a delayed outgoing ack count against the time available', () => {
    const f = fixture();
    f.enqueue('slow-delivery', 'start', 700);
    const slow = f.browser.beginSync();
    const reply = f.relay();
    f.advance(700 - BROWSER_PERFORM_ACK_SLACK_MS);
    f.browser.acceptSync(slow, reply);
    assert.deepEqual(f.poll(), { requestId: 'slow-delivery', status: 'rejected', reason: 'late' });

    f.enqueue('slow-ack', 'start', 1_000);
    f.poll();
    f.advance(1_000 - BROWSER_PERFORM_ACK_SLACK_MS);
    assert.deepEqual(f.poll(), { requestId: 'slow-ack', status: 'rejected', reason: 'late' });
    assert.equal(f.activity.length, 2);
    assert.deepEqual(f.actions, []);
});

test('an accepted ack arriving after local expiry or after audio locked still cannot start playback', () => {
    for (const change of ['late', 'user_action_required'] as const) {
        const f = fixture();
        f.enqueue('accepted', 'start', 900);
        f.poll();
        const ack = f.browser.beginSync();
        assert.equal(ack.commandAck?.status, 'scheduled');
        const result = f.relay(ack.commandAck);
        assert.equal(result.commandAckResult?.accepted, true);
        if (change === 'late') f.advance(900);
        else f.setUnlock(false);
        f.browser.acceptSync(ack, result);
        f.setUnlock(true);
        f.poll();
        assert.deepEqual(f.actions, []);
        assert.deepEqual(f.activity, [{ requestId: 'accepted', action: 'start', status: 'rejected', reason: change }]);
    }
});

test('Disconnect invalidates the waiting ack before even a previously accepted ack result can arrive', () => {
    const f = fixture();
    f.enqueue('disconnect', 'start');
    f.poll();
    const ack = f.browser.beginSync();
    const result = f.relay(ack.commandAck);
    assert.equal(result.commandAckResult?.accepted, true);
    f.browser.close();
    f.revoke();
    f.browser.acceptSync(ack, result);
    assert.equal(f.poll(), undefined);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.activity, [{ requestId: 'disconnect', action: 'start', status: 'rejected', reason: 'disconnected' }]);
});

test('revoke in flight and expired offline queue are both fail-closed on reconnect', () => {
    const revoked = fixture();
    revoked.enqueue('revoke', 'start');
    revoked.poll();
    const ack = revoked.browser.beginSync();
    revoked.revoke();
    const result = revoked.relay(ack.commandAck);
    assert.equal(result.commandAckResult?.accepted, false);
    revoked.browser.acceptSync(ack, result);
    assert.equal(revoked.poll(), undefined);
    assert.deepEqual(revoked.actions, []);

    const offline = fixture();
    offline.enqueue('before-going-offline', 'start');
    offline.poll();
    offline.browser.failSync(offline.browser.beginSync());
    offline.enqueue('while-offline', 'start');
    offline.advance(10_001);
    assert.equal(offline.poll(), undefined);
    assert.equal(offline.poll(), undefined);
    assert.deepEqual(offline.actions, []);
});

test('a missing reply after possible server acceptance never replays that request ID', () => {
    const f = fixture();
    f.enqueue('ambiguous', 'start');
    f.poll();
    const lost = f.browser.beginSync();
    const result = f.relay(lost.commandAck);
    assert.equal(result.commandAckResult?.accepted, true);
    f.browser.failSync(lost);
    f.browser.acceptSync(lost, result);
    f.browser.acceptSync(f.browser.beginSync(), { paired: true, command: transport('ambiguous', 'start') });
    assert.equal(f.poll(), undefined);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.activity, [{ requestId: 'ambiguous', action: 'start', status: 'rejected', reason: 'unconfirmed' }]);
});

test('malformed commands, mismatched confirmations, and v1 replies do not start playback', () => {
    const f = fixture();
    for (const command of [
        { requestId: 'bad-type', ttlMs: 10_000, command: { type: 'mixer', action: 'start' } },
        { requestId: 'bad-action', ttlMs: 10_000, command: { type: 'transport', action: 'toggle' } },
        transport('not numeric', 'start'), transport('not-finite', 'start', Infinity),
        null, undefined,
    ]) {
        f.browser.acceptSync(f.browser.beginSync(), { paired: true, command });
        assert.equal(f.browser.hasPendingAck(), false);
    }
    f.browser.acceptSync(f.browser.beginSync(), { paired: true, pending: null });
    assert.equal(f.browser.hasPendingAck(), false);

    for (const [requestId, result] of [
        ['wrong-id', { requestId: 'other-id', accepted: true }],
        ['wrong-type', { requestId: 'wrong-type', accepted: 'true' }],
        ['false', { requestId: 'false', accepted: false }],
        ['missing', undefined],
    ] as const) {
        f.browser.acceptSync(f.browser.beginSync(), { paired: true, command: transport(requestId, 'start') });
        const ack = f.browser.beginSync();
        assert.equal(ack.commandAck?.requestId, requestId);
        f.browser.acceptSync(ack, { paired: true, commandAckResult: result });
    }
    assert.deepEqual(f.actions, []);
    assert.equal(f.activity.length, 4);
});

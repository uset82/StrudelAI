import test from 'node:test';
import assert from 'node:assert/strict';
import { createDjBrowserSession, isPairedDjDraft, type DjBrowserPort, type DjReview, type DjView } from './src/lib/studio/browser-dj-session';
import { createBrowserPerformSession, type BrowserDjCommand } from './src/lib/studio/browser-perform';
import { DEFAULT_DJ_SET as plan } from './src/lib/studio/djChat';

const draft = { requestId: 'review-1', plan, kind: 'dj' as const, expiresAt: 500 };
const transition: BrowserDjCommand = { type: 'dj', action: 'perform_transition', planRequestId: draft.requestId };
function rig(shared = true) {
    const view: DjView = { decks: {
        A: { assetId: null, bpm: null, bpmSource: null, playing: false },
        B: { assetId: null, bpm: null, bpmSource: null, playing: false },
    }, crossfader: 0, automation: 'idle' };
    let unlocked = false, now = 0, reviewed: DjReview | undefined, calls = 0, cancelled = 0;
    const port: DjBrowserPort = { view: () => structuredClone(view), ready: () => true, isAudioUnlocked: () => unlocked,
        play(deck, unlock) { assert.equal(unlock, false); view.decks[deck].playing = true; return true; },
        perform() { calls++; view.automation = 'scheduled'; return true; },
        stop() { view.decks.A.playing = view.decks.B.playing = false; session.end('stopped'); },
        cancelRemote() { cancelled++; },
    };
    const session = createDjBrowserSession(shared, () => port, review => { reviewed = review; }, () => now);
    return { session, view, unlock() { unlocked = true; }, time(n: number) { now = n; }, review: () => reviewed,
        load() { view.decks.A.assetId = plan.decks.A; view.decks.B.assetId = plan.decks.B; reviewed?.settle(true); },
        calls: () => calls, cancelled: () => cancelled };
}

test('DJ sharing is opt-in and publishes changes with a stable independent revision', () => {
    const off = rig(false);
    assert.equal(off.session.snapshot(), undefined);
    assert.equal(off.session.receive(draft, true)?.status, 'rejected');
    assert.equal(off.review(), undefined);
    assert.equal(off.session.check(transition), 'not_shared');
    const f = rig();
    assert.equal(f.session.snapshot()?.djRevision, 0);
    f.view.crossfader = 0.4;
    assert.equal(f.session.snapshot()?.djRevision, 1);
    assert.equal(f.session.snapshot()?.djRevision, 1);
    assert.equal(isPairedDjDraft({ ...draft, plan: { ...plan, url: 'local-file' } }), false);
    assert.equal(isPairedDjDraft(draft), true);
});

test('staged means reviewed and both decks loaded, never merely delivered or replayed', () => {
    const f = rig();
    assert.equal(f.session.receive(draft, false)?.status, 'rejected');
    assert.equal(f.session.receive(draft, true), undefined);
    const review = f.review();
    assert.ok(review);
    assert.equal(f.session.receipt(), undefined);
    f.session.receive(draft, true);
    assert.equal(f.review(), review);
    assert.equal(f.session.check(transition), 'user_action_required');
    f.unlock();
    assert.equal(f.session.check(transition), 'plan_not_ready');
    f.load();
    assert.equal(f.session.receive(draft, true)?.status, 'staged');
    assert.equal(f.session.check(transition), 'deck_not_playing');
    assert.equal(f.session.execute({ type: 'dj', action: 'play', deck: 'A' }, 'play-1'), true);
    assert.equal(f.session.check(transition), undefined);
    f.view.decks.B.assetId = null;
    assert.equal(f.session.check(transition), 'plan_not_ready');
});

test('expired, discarded and revoked reviews cannot stage later', () => {
    for (const reason of ['expired', 'discarded', 'revoked']) {
        const f = rig();
        f.session.receive(draft, true);
        if (reason === 'expired') { f.time(501); f.session.tick(); }
        if (reason === 'discarded') f.review()?.settle(false);
        if (reason === 'revoked') f.session.close();
        f.load(); f.unlock();
        assert.notEqual(f.session.receipt()?.status, 'staged');
        assert.ok(f.session.check(transition));
    }
});

test('simulated relay needs accepted command ack; one fade and retryable terminal update per request', () => {
    for (const reason of ['completed', 'manual_override', 'stopped', 'revoked'] as const) {
        const f = rig();
        const browser = createBrowserPerformSession({ allowed: true, isAudioUnlocked: () => false, execute: () => { throw Error('unexpected Hub execution'); }, dj: f.session, now: () => 0 });
        f.session.receive(draft, true); f.load(); f.unlock(); f.view.decks.A.playing = true;
        const command = { requestId: 'fade-1', command: transition, ttlMs: 1000 };
        browser.acceptSync(browser.beginSync(), { paired: true, command });
        const poll = browser.beginSync();
        assert.equal(poll.commandAck?.status, 'scheduled');
        assert.equal(f.calls(), 0);
        browser.acceptSync(poll, { paired: true, command, commandAckResult: { requestId: 'fade-1', accepted: true } });
        assert.equal(f.calls(), 1);
        assert.equal(f.session.snapshot()?.automation.requestId, 'fade-1');
        if (reason === 'revoked') { f.session.close(); assert.equal(f.cancelled(), 1); }
        else if (reason === 'stopped') f.session.execute({ type: 'dj', action: 'stop' }, 'stop-1');
        else f.session.end(reason);
        const update = f.session.update();
        assert.deepEqual(update, reason === 'completed' ? { requestId: 'fade-1', status: 'completed' } : { requestId: 'fade-1', status: 'cancelled', reason });
        assert.equal(f.session.update(), update);
        f.session.sent(update!); f.session.end('completed');
        assert.equal(f.session.update(), undefined);
    }
});

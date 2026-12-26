import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject } from './src/lib/studio/commands';
import { StudioPairingBroker, StudioPairingError } from './src/lib/studio/pairing';

const project = createStudioProject({
    drums: 's("bd")',
    bass: 'note("e2")',
    melody: 'note("g4")',
    voice: '',
    fx: '',
});

const snapshot = { revision: project.revision, tracks: project.tracks };

function codeOf(error: unknown) {
    return error instanceof StudioPairingError ? error.code : undefined;
}

test('pairing smoke keeps the owner/client boundary and reports explicit revocation', () => {
    const broker = new StudioPairingBroker({ sessionTtlMs: 60_000, pairTtlMs: 10_000, browserLeaseMs: 30_000 });
    const owner = broker.consent({ scopes: ['read'], snapshot });
    const client = broker.redeem({ code: owner.code });

    assert.deepEqual(broker.inspect(owner.sessionId, client.token), snapshot);
    assert.throws(() => broker.inspect(owner.sessionId, owner.ownerToken), error => codeOf(error) === 'unauthorized');
    assert.deepEqual(broker.revoke(owner.sessionId, owner.ownerToken), { revoked: true });
    assert.throws(() => broker.inspect(owner.sessionId, client.token), error => codeOf(error) === 'pairing_revoked');
});

test('pairing smoke rejects a second redemption and leaves no pending work after disconnect', () => {
    const broker = new StudioPairingBroker({ sessionTtlMs: 60_000, pairTtlMs: 10_000 });
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot });
    assert.deepEqual(broker.sync(owner.sessionId, owner.ownerToken, { snapshot }), { paired: false, pending: null });
    const client = broker.redeem({ code: owner.code });
    assert.equal(client.sessionId, owner.sessionId);
    assert.throws(() => broker.redeem({ code: owner.code }), error => codeOf(error) === 'invalid_pair_code');

    const draft = { requestId: 'offline-bass', baseRevision: snapshot.revision, trackId: 'bass', source: 'note("e3")' };
    assert.equal(broker.submitDraft(owner.sessionId, client.token, draft).status, 'pending');
    assert.deepEqual(broker.disconnect(owner.sessionId, client.token), { revoked: true });
    assert.throws(() => broker.status(owner.sessionId, client.token, draft.requestId), error => codeOf(error) === 'pairing_revoked');
    assert.throws(() => broker.sync(owner.sessionId, owner.ownerToken, { snapshot }), error => codeOf(error) === 'pairing_revoked');

    const fresh = broker.consent({ scopes: ['read'], snapshot });
    broker.redeem({ code: fresh.code });
    assert.deepEqual(broker.sync(fresh.sessionId, fresh.ownerToken, { snapshot }), { paired: true, pending: null });
});

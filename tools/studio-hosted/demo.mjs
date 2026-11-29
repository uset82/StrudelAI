// End-to-end walkthrough against the SIMULATED hosted server (no real backend).
// Run: node tools/studio-hosted/demo.mjs

import assert from 'node:assert/strict';
import { DEMO_READONLY_TOKEN, DEMO_SESSION, DEMO_TOKEN, startMockStudioServer } from './mock-server.mjs';
import { StudioHostedHttpClient } from './http-client.mjs';

const log = (title, value) => process.stdout.write(`${title}\n  ${JSON.stringify(value)}\n\n`);

const mock = await startMockStudioServer({ token: DEMO_TOKEN, readOnlyToken: DEMO_READONLY_TOKEN, session: DEMO_SESSION });
try {
    const client = new StudioHostedHttpClient({ baseUrl: mock.url, session: DEMO_SESSION, token: DEMO_TOKEN, timeoutMs: 1500 });

    log('1. Read the project — track values are plain text (simulated)', await client.getProject());
    const bass = await client.getBass();
    log('2. Read the bass track', bass);

    // Two drafts against the same revision; only the applied one stays open.
    const first = { requestId: 'demo-bass-1', trackId: 'bass', baseRevision: bass.revision, source: 'note("e2 e2 g2 b2").s("triangle")' };
    const second = { requestId: 'demo-bass-2', trackId: 'bass', baseRevision: bass.revision, source: 'note("e2 g2 b2 e2").s("triangle")' };
    log('3. Propose a draft (staged for review)', await client.proposeDraft(first));
    await client.proposeDraft(second);

    const pending = await client.isApplied(first.requestId);
    log('4. Status while awaiting review — pending never means applied', pending);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.applied, false);

    await mock.control({ action: 'advance', requestId: first.requestId, to: 'staged' });
    const staged = await client.isApplied(first.requestId);
    log('5. Status after staging — still not applied', staged);
    assert.equal(staged.status, 'staged');
    assert.equal(staged.applied, false);

    // The reviewer applies it: there is no applied status, the revision moves.
    await mock.control({ action: 'apply', requestId: first.requestId });
    const applied = await client.isApplied(first.requestId);
    log('6. Applied: read from the NEW revision (status stays open)', applied);
    assert.equal(applied.status, 'staged');
    assert.equal(applied.revision, bass.revision + 1);
    assert.equal(applied.applied, true);

    const superseded = await client.isApplied(second.requestId);
    log('7. The other draft was superseded and expired', superseded);
    assert.equal(superseded.status, 'expired');
    assert.equal(superseded.applied, false);

    try {
        await client.proposeDraft({ ...second, requestId: 'demo-bass-3', baseRevision: bass.revision });
        assert.fail('stale draft must be rejected');
    } catch (error) {
        log('8. Old baseRevision rejected', { code: error.code, details: error.details });
        assert.equal(error.code, 'revision_conflict');
        assert.equal(error.details.currentRevision, bass.revision + 1);
    }

    try {
        await new StudioHostedHttpClient({ baseUrl: mock.url, session: DEMO_SESSION, token: 'wrong-token' }).getProject();
        assert.fail('bad token must be rejected');
    } catch (error) {
        log('9. Unauthorized', { code: error.code });
        assert.equal(error.code, 'unauthorized');
    }

    try {
        await new StudioHostedHttpClient({ baseUrl: mock.url, session: DEMO_SESSION, token: DEMO_READONLY_TOKEN }).proposeDraft(first);
        assert.fail('read-only token must not write');
    } catch (error) {
        log('10. Read-only token lacks the draft write scope', { code: error.code });
        assert.equal(error.code, 'insufficient_scope');
    }

    process.stdout.write('Demo finished: all simulator checks passed.\n');
} finally {
    await mock.stop();
}

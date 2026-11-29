// End-to-end walkthrough against the SIMULATED hosted server (no real backend).
// Run: node tools/studio-hosted/demo.mjs

import assert from 'node:assert/strict';
import { DEMO_SESSION, DEMO_TOKEN, startMockStudioServer } from './mock-server.mjs';
import { StudioHostedHttpClient } from './http-client.mjs';

const log = (title, value) => process.stdout.write(`${title}\n  ${JSON.stringify(value)}\n\n`);

const mock = await startMockStudioServer({ token: DEMO_TOKEN, session: DEMO_SESSION });
try {
    const client = new StudioHostedHttpClient({ baseUrl: mock.url, session: DEMO_SESSION, token: DEMO_TOKEN, timeoutMs: 1500 });

    log('1. Read the project (simulated)', await client.getProject());
    const bass = await client.getBass();
    log('2. Read the bass track', bass);

    const draft = {
        requestId: 'demo-bass-1',
        trackId: 'bass',
        baseRevision: bass.revision,
        source: 'note("e2 e2 g2 b2").s("triangle")',
    };
    const proposed = await client.proposeDraft(draft);
    log('3. Propose the draft (staged for review)', proposed);
    assert.equal(proposed.status, 'pending');
    assert.equal(proposed.applied, false, 'pending never means applied');

    await mock.control({ action: 'advance', requestId: draft.requestId, to: 'staged' });
    const staged = await client.getRequest(draft.requestId);
    log('4. Status after staging', staged);
    assert.equal(staged.status, 'staged');
    assert.equal(staged.applied, false, 'staged never means applied');

    await mock.control({ action: 'advance', requestId: draft.requestId, to: 'applied' });
    const applied = await client.getRequest(draft.requestId);
    log('5. Status after review applies it', applied);
    assert.equal(applied.status, 'applied');
    assert.equal(applied.applied, true);

    try {
        await client.proposeDraft({ ...draft, requestId: 'demo-bass-2', baseRevision: bass.revision - 1 });
        assert.fail('stale draft must be rejected');
    } catch (error) {
        log('6. Stale baseRevision rejected', { code: error.code, details: error.details });
        assert.equal(error.code, 'stale_revision');
    }

    try {
        await new StudioHostedHttpClient({ baseUrl: mock.url, session: DEMO_SESSION, token: 'wrong-token' }).getProject();
        assert.fail('bad token must be rejected');
    } catch (error) {
        log('7. Access denied', { code: error.code });
        assert.equal(error.code, 'access_denied');
    }

    process.stdout.write('Demo finished: all simulator checks passed.\n');
} finally {
    await mock.stop();
}

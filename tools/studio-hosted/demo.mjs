// End-to-end walkthrough against the SIMULATED hosted server (no real backend).
// Browser role (exact Origin + owner token) and IDE role (redeem + drafts) share
// the flow a real pairing session would have. Run: node tools/studio-hosted/demo.mjs
// Import runDemo() from tests/demo.test.mjs to exercise the same walkthrough.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { makeBrowser, pairIde, withMock } from './tests/helpers.mjs';
import { StudioHostedError } from './http-client.mjs';

const { pairs } = JSON.parse(readFileSync(new URL('./tests/fixtures/canonical-pairs.json', import.meta.url), 'utf8'));
const BASS_PAIR = pairs.find((candidate) => candidate.input === 'note("e2 g2").s("triangle")');

const log = (title, value) => process.stdout.write(`${title}\n  ${JSON.stringify(value)}\n\n`);
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

export async function runDemo(mock) {
    const browser = makeBrowser(mock);

    log('1. Browser: pair/start with the exact Origin (mints a one-use code)', { origin: 'http://localhost:3000', scopes: ['read', 'draft'] });

    const ide = await pairIde(mock, browser);
    log('2. IDE: redeem(code) — token stays in memory, output has none', ide.pairing);
    assert.equal('token' in ide.pairing, false);

    const project = await ide.client.getProject();
    log('3. IDE: read the project — track values are plain text', project);

    const draft = { requestId: 'demo-bass-1', trackId: 'bass', baseRevision: project.revision, source: BASS_PAIR.input };
    log('4. IDE: propose the draft', await ide.client.proposeDraft(draft));

    let view = await ide.client.isApplied(draft.requestId);
    log('5. Status while pending — applied:false', { status: view.status, applied: view.applied });
    assert.equal(view.applied, false);

    const delivered = await browser.sync();
    log('6. Browser: sync delivers the draft for review', delivered.body.result.pending);
    assert.equal(delivered.body.result.pending.requestId, draft.requestId);

    await browser.sync({ ack: { requestId: draft.requestId, status: 'staged' } });
    view = await ide.client.isApplied(draft.requestId);
    log('7. Browser acks staged — still not applied', { status: view.status, applied: view.applied });
    assert.equal(view.status, 'staged');
    assert.equal(view.applied, false);

    // Apply simulation: the browser publishes its normalized stored form, not the literal.
    await browser.publish({ bass: BASS_PAIR.stored }, project.revision + 1);
    view = await ide.client.isApplied(draft.requestId);
    log('8. Applied: read from the NEW revision AND the published track', { status: view.status, revision: view.revision, applied: view.applied });
    assert.equal(view.status, 'staged');
    assert.equal(view.applied, true);

    try {
        await ide.client.proposeDraft({ ...draft, requestId: 'demo-bass-2', baseRevision: project.revision - 1 });
        assert.fail('stale draft must be rejected');
    } catch (error) {
        log('9. Old baseRevision rejected', { code: error.code });
        assert.equal(error.code, 'revision_conflict');
    }

    const drumsDraft = { requestId: 'demo-bass-3', trackId: 'bass', baseRevision: project.revision + 1, source: 'note("e2 g2 b2 e2").s("triangle")' };
    await ide.client.proposeDraft(drumsDraft);
    await browser.sync();
    await browser.sync({ ack: { requestId: drumsDraft.requestId, status: 'staged' } });
    await browser.publish({ drums: 's("bd hh bd sd")' }, project.revision + 2);
    view = await ide.client.isApplied(drumsDraft.requestId);
    log('10. Regression: staged bass + drums edit raises the revision but is NOT applied', { status: view.status, revision: view.revision, applied: view.applied });
    assert.equal(view.applied, false);

    const outsider = await pairIde(mock, makeBrowser(mock));
    const unknown = await outsider.client.isApplied(draft.requestId);
    log('11. A client that never proposed this requestId reports applied:null', unknown);
    assert.deepEqual(unknown, { requestId: draft.requestId, status: null, applied: null });

    await browser.revoke();
    await assert.rejects(ide.client.getProject(), expectCode('unauthorized'));
    log('12. Browser revokes the pairing — IDE access is unauthorized', { code: 'unauthorized' });

    process.stdout.write('Demo finished: all simulator checks passed.\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    await withMock(runDemo);
}

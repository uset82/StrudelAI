// D6: the README quickstart for a multi-track draft must work from any session
// revision, not just the fictional one shipped in examples/multi-track-draft.json.
// Uses the existing client, simulator and helper fixtures: no real server, Apply,
// perform, provider or audio.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { StudioHostedError } from '../http-client.mjs';
import { FIXTURE, makeBrowser, pairIde, withMock } from './helpers.mjs';

const EXAMPLE = JSON.parse(readFileSync(new URL('../examples/multi-track-draft.json', import.meta.url), 'utf8'));
const SESSION_REVISION = FIXTURE.revision + 1;
const SESSION_SNAPSHOT = { ...FIXTURE, revision: SESSION_REVISION };
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('README quickstart: reload the revision after revision_conflict, then stage a new multi-track draft', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: SESSION_SNAPSHOT });
        const { client } = await pairIde(mock, browser);
        assert.notEqual(EXAMPLE.baseRevision, SESSION_REVISION, 'the D5 example baseRevision is stale for this session');

        // 1. Copying the example as-is: stale base, no pending draft is left behind.
        await assert.rejects(
            client.proposeMultiDraft({ requestId: 'quickstart-stale', baseRevision: EXAMPLE.baseRevision, edits: EXAMPLE.edits }),
            expectCode('revision_conflict'),
        );
        const nothingPending = await browser.sync();
        assert.equal(nothingPending.body.result.pending, null, 'a rejected stale base leaves no pending draft');

        // 2. Read the revision explicitly (the README step with hosted_project_read).
        const project = await client.getProject();
        assert.equal(project.revision, SESSION_REVISION);

        // 3. New requestId + read revision + the example edits: pending, then staged on the browser ack.
        const receipt = await client.proposeMultiDraft({ requestId: 'quickstart-1', baseRevision: project.revision, edits: EXAMPLE.edits });
        assert.equal(receipt.status, 'pending');
        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'multi_track');
        assert.equal(delivered.body.result.pending.requestId, 'quickstart-1');
        const ack = await browser.sync({ ack: { requestId: 'quickstart-1', status: 'staged' } });
        assert.equal(ack.ok, true);
        assert.equal((await client.getRequest('quickstart-1')).status, 'staged');

        // 4. staged is not applied: no Apply, no perform, revision and all five tracks unchanged.
        const after = await client.getProject();
        assert.equal(after.revision, SESSION_REVISION);
        assert.deepEqual(after.tracks, FIXTURE.tracks);
    });
});

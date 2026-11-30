// D6: the README quickstart must be copy-pasteable. This test extracts the JSON
// block from the recipe, parses it (valid JSON), checks its edits match the shipped
// D5 example, and runs it offline against the existing client and simulator. No
// real server, Apply, perform, provider or audio.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { StudioHostedError } from '../http-client.mjs';
import { validateMultiTrackRequest } from '../contract.mjs';
import { FIXTURE, makeBrowser, pairIde, withMock } from './helpers.mjs';

const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const D5_EXAMPLE = JSON.parse(readFileSync(new URL('../examples/multi-track-draft.json', import.meta.url), 'utf8'));
const RECIPE_HEADING = '### Receta: propuesta multipista desde un IDE ya emparejado (v1.2)';
const headingAt = README.indexOf(RECIPE_HEADING);
const recipe = headingAt >= 0 ? README.slice(headingAt + RECIPE_HEADING.length).split('\n### ')[0] : '';
const jsonBlock = recipe.match(/```json\n([\s\S]*?)```/);
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('README quickstart JSON is copy-pasteable and works from the revision it prints', async () => {
    assert.ok(headingAt >= 0, 'the quickstart heading must exist');
    assert.ok(jsonBlock, 'the quickstart must contain a fenced json block');
    const copied = JSON.parse(jsonBlock[1]); // throws if the reader would copy invalid JSON
    assert.equal(validateMultiTrackRequest(copied).ok, true, 'the copied block must satisfy the v1.2 contract');
    assert.deepEqual(copied.edits, D5_EXAMPLE.edits, 'the edits shown must match examples/multi-track-draft.json');
    assert.equal(Number.isInteger(copied.baseRevision), true);
    assert.equal(typeof copied.requestId, 'string');

    await withMock(async (mock) => {
        // A session at the revision printed in the recipe: the copied block works as-is.
        const browser = makeBrowser(mock, { snapshot: { ...FIXTURE, revision: copied.baseRevision } });
        const { client } = await pairIde(mock, browser);
        const receipt = await client.proposeMultiDraft(copied);
        assert.equal(receipt.status, 'pending');
        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'multi_track');
        assert.equal(delivered.body.result.pending.requestId, copied.requestId);
        const ack = await browser.sync({ ack: { requestId: copied.requestId, status: 'staged' } });
        assert.equal(ack.ok, true);
        assert.equal((await client.getRequest(copied.requestId)).status, 'staged');

        // No Apply or perform: revision and all five tracks stay identical.
        const after = await client.getProject();
        assert.equal(after.revision, copied.baseRevision);
        assert.deepEqual(after.tracks, FIXTURE.tracks);

        // A session on another revision: the same copied block is stale and leaves no pending draft.
        const staleBrowser = makeBrowser(mock, { snapshot: { ...FIXTURE, revision: copied.baseRevision + 1 } });
        const staleClient = (await pairIde(mock, staleBrowser)).client;
        await assert.rejects(staleClient.proposeMultiDraft(copied), expectCode('revision_conflict'));
        assert.equal((await staleBrowser.sync()).body.result.pending, null);
    });
});

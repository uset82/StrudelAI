// D9: range-draft parity for the hosted clients. Mirrors the recovered A4 contract:
// exact UTF-16 [start, end) replacement on one track, the shipped example changes only
// the last bass note, and the simulator proves the error order and the staged flow
// without touching the other tracks or the revision.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { StudioHostedError, StudioHostedHttpClient } from '../http-client.mjs';
import { spliceRange, validateRangeRequest } from '../contract.mjs';
import { FIXTURE, makeBrowser, pairIde, withMock } from './helpers.mjs';

const RANGE = JSON.parse(readFileSync(new URL('../examples/range-draft.json', import.meta.url), 'utf8'));
const RANGE_SOURCE = 'note("e2 e2 e2 e2").s("triangle")';
const RANGE_RESULT = 'note("e2 e2 e2 b1").s("triangle")';
// The shared example targets baseRevision 0 and this source; other fixtures use revision 3.
const RANGE_FIXTURE = { revision: RANGE.baseRevision, tracks: { ...FIXTURE.tracks } };
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('the shared range example passes the contract and changes only the last bass note', () => {
    assert.deepEqual(validateRangeRequest(RANGE), { ok: true });
    const spliced = spliceRange(RANGE_SOURCE, RANGE);
    assert.equal(spliced.ok, true, spliced.code);
    assert.equal(spliced.source, RANGE_RESULT);
});

test('range draft: pending -> staged in the simulator without touching tracks or revision', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: RANGE_FIXTURE });
        const { client } = await pairIde(mock, browser);

        const receipt = await client.proposeRangeDraft(RANGE);
        assert.equal(receipt.status, 'pending');
        assert.equal(receipt.requestId, RANGE.requestId);

        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'range');
        assert.equal(delivered.body.result.pending.start, RANGE.start);
        assert.equal(delivered.body.result.pending.end, RANGE.end);
        const ack = await browser.sync({ ack: { requestId: RANGE.requestId, status: 'staged' } });
        assert.equal(ack.ok, true);
        assert.equal((await client.getRequest(RANGE.requestId)).status, 'staged');

        // Staging never applies: the bass is still the original source and revision 0.
        const after = await client.getProject();
        assert.equal(after.revision, RANGE_FIXTURE.revision);
        assert.deepEqual(after.tracks, FIXTURE.tracks);
    });
});

test('range draft: a stale expected slice is range_conflict and leaves no pending draft', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: RANGE_FIXTURE });
        const { client } = await pairIde(mock, browser);
        await assert.rejects(
            client.proposeRangeDraft({ ...RANGE, requestId: 'range-stale', expected: 'e3' }),
            expectCode('range_conflict'),
        );
        assert.equal((await browser.sync()).body.result.pending, null);
    });
});

test('range draft: a spliced track over 4096 characters is invalid_draft', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: RANGE_FIXTURE });
        const { client } = await pairIde(mock, browser);
        await assert.rejects(
            client.proposeRangeDraft({
                requestId: 'range-long',
                trackId: 'bass',
                baseRevision: RANGE.baseRevision,
                start: 0,
                end: 0,
                expected: '',
                replacement: 'x'.repeat(4096),
            }),
            expectCode('invalid_draft'),
        );
        assert.equal((await browser.sync()).body.result.pending, null);
    });
});

test('range draft: local validation rejects bad offsets before the network', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: 'x', token: 'y', timeoutMs: 1_000 });
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, end: 32_769 }), expectCode('invalid_range'));
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, start: 1.5 }), expectCode('invalid_range'));
});

test('proposeRangeDraft captures the base splice before awaiting the POST (injected fetch)', async () => {
    let projectReads = 0;
    let client;
    const reply = (result) => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result }) });
    const fetchImpl = async (url) => {
        if (url.endsWith('/range-drafts')) {
            // A concurrent read replaces the cached project while the POST is in flight.
            await client.getProject();
            return reply({ requestId: 'range-order', status: 'pending', expiresAt: 1 });
        }
        if (url.includes('/requests/range-order')) {
            return reply({ requestId: 'range-order', status: 'staged', expiresAt: 1 });
        }
        projectReads += 1;
        const project = projectReads === 1
            ? { revision: RANGE.baseRevision, tracks: { ...FIXTURE.tracks } }
            : { revision: RANGE.baseRevision + 1, tracks: { ...FIXTURE.tracks, bass: RANGE_RESULT } };
        return reply(project);
    };

    client = new StudioHostedHttpClient({
        baseUrl: 'http://127.0.0.1:54321',
        session: 'sess-range-order',
        token: 'test-token-not-secret',
        fetch: fetchImpl,
        timeoutMs: 1_000,
    });
    assert.equal((await client.getProject()).revision, RANGE.baseRevision);
    const receipt = await client.proposeRangeDraft({ ...RANGE, requestId: 'range-order' });
    assert.equal(receipt.status, 'pending');

    const view = await client.isApplied('range-order');
    assert.equal(view.kind, 'range');
    assert.equal(view.source, RANGE_RESULT, 'the splice of the pre-POST base must be recorded');
    assert.equal(view.status, 'staged');
    assert.equal(view.applied, true);
});


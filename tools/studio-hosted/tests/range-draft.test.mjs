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
// T06-U16: the emoji is a UTF-16 surrogate pair before the target note. Counting it as one
// code point (the natural mistake when a UI measures characters) shifts every later offset.
const EMOJI_SOURCE = 'note("e2 🎵 g2 b2").s("triangle")';
const EMOJI_RESULT = 'note("e2 🎵 c3 b2").s("triangle")';
const EMOJI_NOTE = 'g2';
const EMOJI_REPLACEMENT = 'c3';
const EMOJI_START = EMOJI_SOURCE.indexOf(EMOJI_NOTE);
const EMOJI_CODEPOINT_START = [...EMOJI_SOURCE.slice(0, EMOJI_START)].length;
const EMOJI_FIXTURE = { revision: 0, tracks: { ...FIXTURE.tracks, bass: EMOJI_SOURCE } };
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('UTF-16 offsets after an emoji splice only the target note and keep the rest exact', () => {
    assert.equal([...EMOJI_SOURCE].length, EMOJI_SOURCE.length - 1, 'the emoji must be a surrogate pair');
    assert.equal(EMOJI_CODEPOINT_START, EMOJI_START - 1, 'counting code points is one character short');

    const spliced = spliceRange(EMOJI_SOURCE, {
        start: EMOJI_START,
        end: EMOJI_START + EMOJI_NOTE.length,
        expected: EMOJI_NOTE,
        replacement: EMOJI_REPLACEMENT,
    });
    assert.equal(spliced.ok, true, spliced.code);
    assert.equal(spliced.source, EMOJI_RESULT);
    assert.equal(spliced.source.slice(0, EMOJI_START), EMOJI_SOURCE.slice(0, EMOJI_START), 'prefix with the emoji stays intact');
    assert.equal(spliced.source.slice(EMOJI_START + EMOJI_NOTE.length), EMOJI_SOURCE.slice(EMOJI_START + EMOJI_NOTE.length), 'the rest of the bass stays intact');
    assert.equal(spliced.source.indexOf('🎵'), EMOJI_SOURCE.indexOf('🎵'));
});

test('counting the emoji as one code point is range_conflict and leaves no pending draft', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: EMOJI_FIXTURE });
        const { client } = await pairIde(mock, browser);
        await assert.rejects(
            client.proposeRangeDraft({
                requestId: 'range-emoji-codepoints',
                trackId: 'bass',
                baseRevision: EMOJI_FIXTURE.revision,
                start: EMOJI_CODEPOINT_START,
                end: EMOJI_CODEPOINT_START + EMOJI_NOTE.length,
                expected: EMOJI_NOTE,
                replacement: EMOJI_REPLACEMENT,
            }),
            expectCode('range_conflict'),
        );
        // The rejected code-point range must not mutate the project either.
        const afterReject = await client.getProject();
        assert.equal(afterReject.revision, EMOJI_FIXTURE.revision);
        assert.deepEqual(afterReject.tracks, EMOJI_FIXTURE.tracks);
        assert.equal((await browser.sync()).body.result.pending, null, 'a rejected code-point range leaves no pending draft');
    });
});

test('correct UTF-16 offsets after an emoji reach staged without touching revision or any of the five tracks', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: EMOJI_FIXTURE });
        const { client } = await pairIde(mock, browser);
        const request = {
            requestId: 'range-emoji-utf16',
            trackId: 'bass',
            baseRevision: EMOJI_FIXTURE.revision,
            start: EMOJI_START,
            end: EMOJI_START + EMOJI_NOTE.length,
            expected: EMOJI_NOTE,
            replacement: EMOJI_REPLACEMENT,
        };

        const receipt = await client.proposeRangeDraft(request);
        assert.equal(receipt.status, 'pending');
        // The pending draft must not touch the revision or any track before the sync.
        const beforeSync = await client.getProject();
        assert.equal(beforeSync.revision, EMOJI_FIXTURE.revision);
        assert.deepEqual(beforeSync.tracks, EMOJI_FIXTURE.tracks);
        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'range');
        assert.equal(delivered.body.result.pending.start, EMOJI_START);
        assert.equal(delivered.body.result.pending.expected, EMOJI_NOTE);
        const ack = await browser.sync({ ack: { requestId: request.requestId, status: 'staged' } });
        assert.equal(ack.ok, true);
        assert.equal((await client.getRequest(request.requestId)).status, 'staged');

        // Staging never applies: revision and all five tracks are byte-for-byte unchanged.
        const after = await client.getProject();
        assert.equal(after.revision, EMOJI_FIXTURE.revision);
        assert.deepEqual(after.tracks, EMOJI_FIXTURE.tracks);
        assert.equal(after.tracks.bass, EMOJI_SOURCE);
    });
});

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

        // A pending draft must not mutate the project before the browser syncs.
        const beforeSync = await client.getProject();
        assert.equal(beforeSync.revision, RANGE_FIXTURE.revision);
        assert.deepEqual(beforeSync.tracks, FIXTURE.tracks);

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
        // A rejected range must not mutate the project either.
        const afterReject = await client.getProject();
        assert.equal(afterReject.revision, RANGE_FIXTURE.revision);
        assert.deepEqual(afterReject.tracks, FIXTURE.tracks);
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

test('range draft: local validation rejects bad tracks and boundaries before the network', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: 'x', token: 'y', timeoutMs: 1_000 });
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, trackId: 'guitar' }), expectCode('invalid_track'));
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, start: -1 }), expectCode('invalid_range'));
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, end: 32_769 }), expectCode('invalid_range'));
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, start: 1.5 }), expectCode('invalid_range'));
    await assert.rejects(client.proposeRangeDraft({ ...RANGE, replacement: 'x'.repeat(4097) }), expectCode('invalid_range'));
});

test('range draft: applied is false -> true -> false across Apply and Undo', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: RANGE_FIXTURE });
        const { client } = await pairIde(mock, browser);
        const project = await client.getProject();
        await client.proposeRangeDraft({ ...RANGE, requestId: 'range-lifecycle' });
        await browser.sync();
        await browser.sync({ ack: { requestId: 'range-lifecycle', status: 'staged' } });

        let view = await client.isApplied('range-lifecycle');
        assert.equal(view.status, 'staged');
        assert.equal(view.kind, 'range');
        assert.equal(view.applied, false);

        const splicedBass = `${project.tracks.bass.slice(0, RANGE.start)}${RANGE.replacement}${project.tracks.bass.slice(RANGE.end)}`;
        await browser.publish({ bass: splicedBass }, project.revision + 1);
        view = await client.isApplied('range-lifecycle');
        assert.equal(view.applied, true);
        assert.equal(view.revision, project.revision + 1);

        await browser.publish({ bass: project.tracks.bass }, project.revision + 2);
        view = await client.isApplied('range-lifecycle');
        assert.equal(view.applied, false);
        assert.equal(view.revision, project.revision + 2);
    });
});

test('range draft without a prior project read reports applied:null instead of guessing', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: RANGE_FIXTURE });
        const { client } = await pairIde(mock, browser);
        // Deliberately do not read the project before proposing: the client cannot
        // reconstruct the expected splice from an unknown base.
        await client.proposeRangeDraft({ ...RANGE, requestId: 'range-blind' });
        await browser.sync();
        await browser.sync({ ack: { requestId: 'range-blind', status: 'staged' } });
        const view = await client.isApplied('range-blind');
        assert.equal(view.status, 'staged');
        assert.equal(view.kind, 'range');
        assert.equal(view.applied, null);
    });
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


// Against a development Studio with same-origin hosted pairing enabled:
// node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3000 --hosted-range=http
// Repeat with --hosted-range=hosted-mcp (new browser profile and IDE session).
// With a D9 client checkout, --hosted-range=stdio-mcp checks its actual stdio process.
// Set AETHER_QA_JOINED_CLIENTS_CHECKOUT if that checkout is outside the Studio folder.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRangeIde } from './studio-range-qa-adapters.mjs';

export async function checkHostedRange({ transport, origin, evaluate, click, send, waitFor }) {
    const code = 'document.querySelector(\'[aria-label="Track drafts in Code"]\')';
    const panel = 'document.querySelector("[data-studio-pairing-panel]")';
    const button = (root, label) => `Array.from(${root}?.querySelectorAll('button') ?? []).find(el => !el.disabled && el.textContent.trim() === ${JSON.stringify(label)})`;
    const bassField = `${code}?.querySelector('textarea[aria-label="bass Strudel draft"]')`;
    await click(button(`document.querySelector('header nav[aria-label="Studio workspaces"]')`, 'Code'));
    await click(button(code, 'bass'));
    await click(bassField);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
    await send('Input.insertText', { text: 'note("e2 e2 e2 e2").s("triangle")' });
    await click(button(code, 'Apply draft'));
    await waitFor(() => evaluate(`!${bassField}`), 'saved local bass fixture');
    await click(`${panel}?.querySelector('summary')`);
    await waitFor(() => evaluate(`${panel}?.querySelector('summary')?.textContent === 'Connect an IDE to Studio'`), 'same-origin hosted pairing');
    const draftBox = `Array.from(${panel}.querySelectorAll('label')).find(el => el.textContent.includes('Allow the IDE to propose drafts')).querySelector('input')`;
    if (!await evaluate(`(${draftBox}).checked`)) await click(draftBox);
    const ide = await createRangeIde(transport, origin);
    let started = false;
    try {
        await click(button(panel, 'Create pairing code'));
        started = true;
        const challenge = await waitFor(async () => {
            const value = await evaluate(`${panel}?.querySelector('[aria-label="IDE pairing code"]')?.textContent?.trim()`);
            return /^[A-Za-z0-9_-]{24}$/.test(value ?? '') ? value : false;
        }, 'one-time code');
        const paired = await ide.redeem(challenge);
        assert.deepEqual([...paired.scopes].sort(), ['draft', 'read']);
        const before = await ide.project();
        assert.deepEqual(Object.keys(before.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
        const { revision, tracks } = before;
        const start = tracks.bass.lastIndexOf('e2');
        assert.ok(start >= 0 && tracks.bass.includes('e2 e2 e2 e2'), 'Use the actual applied bass source including any prefix.');
        const end = start + 2, expected = 'e2', replacement = 'b1';
        const bass = tracks.bass.slice(0, start) + replacement + tracks.bass.slice(end);
        const request = { requestId: randomUUID(), trackId: 'bass', baseRevision: revision, start, end, expected, replacement };
        const pending = await ide.propose(request);
        assert.equal(pending.requestId, request.requestId);
        assert.equal(pending.status, 'pending');
        assert.equal(Object.hasOwn(pending, 'applied'), false);

        const reportsApplied = transport !== 'http';
        const statusAt = async (phaseRevision, applied) => {
            const status = await waitFor(async () => {
                const value = await ide.status(request.requestId);
                return value.status === 'staged' && (!reportsApplied || value.revision === phaseRevision) && value;
            }, 'hosted status at revision ' + phaseRevision);
            assert.equal(status.requestId, request.requestId);
            if (reportsApplied) {
                assert.equal(status.kind, 'range');
                assert.equal(status.trackId, 'bass');
                assert.equal(status.applied, applied);
            } else {
                assert.equal(Object.hasOwn(status, 'applied'), false, 'Raw HTTP exposes a receipt, not an application verdict.');
            }
        };
        const projectAt = async (wanted, expectedTracks) => {
            const snapshot = await waitFor(async () => {
                const p = await ide.project();
                return p.revision === wanted && p;
            }, 'project revision ' + wanted);
            assert.deepEqual(snapshot.tracks, expectedTracks);
        };
        await statusAt(revision, false);
        assert.equal(await evaluate(`(${bassField})?.readOnly && (${bassField}).value`), bass);
        assert.ok(await evaluate(`${code}.textContent.includes(${JSON.stringify(`Replace characters [${start}, ${end})`)})`));
        await projectAt(revision, tracks);

        await click(button(code, 'Apply draft'));
        const appliedTracks = { ...tracks, bass };
        await projectAt(revision + 1, appliedTracks);
        await statusAt(revision + 1, true);
        if (transport === 'stdio-mcp') {
            // The IDE has already read R+1. Resending the original R proposal must
            // return the old receipt without losing its locally remembered splice.
            const replay = await ide.propose(request);
            assert.equal(replay.requestId, pending.requestId);
            assert.equal(replay.status, 'staged');
            assert.equal(replay.expiresAt, pending.expiresAt);
            await assert.rejects(() => ide.propose({ ...request, replacement: 'd2' }), err => err.code === 'request_conflict');
            await statusAt(revision + 1, true);
        }
        // Each negative uses a fresh ID and the current revision to isolate the intended error.
        const reject = (changes, error, httpStatus) => assert.rejects(
            () => ide.propose({ ...request, ...changes, requestId: randomUUID(), baseRevision: revision + 1 }),
            err => err.code === error && (reportsApplied || err.httpStatus === httpStatus),
        );
        await reject({}, 'range_conflict', 409); // The original e2 no longer matches b1.
        await reject({ start: 0, end: 0, expected: '', replacement: ' '.repeat(4096) }, 'invalid_draft', 422);
        await projectAt(revision + 1, appliedTracks);

        await click(button(code, 'Undo'));
        await projectAt(revision + 2, tracks);
        await statusAt(revision + 2, false);
        return { revisions: [revision, revision + 1, revision + 2], stagedUnchanged: 5, applyChanged: ['bass'],
            restored: 5, applied: reportsApplied ? [false, true, false] : 'not_in_http_receipt',
            ...(transport === 'stdio-mcp' ? { replayAfterApply: 'same_receipt', reusedIdWithDifferentEdit: 'request_conflict' } : {}),
            negatives: ['range_conflict', 'invalid_draft'] };
    } finally {
        try {
            if (started) {
                await click(button(panel, 'Disconnect IDE'));
                await waitFor(() => evaluate(`${panel}?.querySelector('[role="status"]')?.textContent === 'The IDE pairing was revoked.'`), 'owner revocation');
            }
        } finally { await ide.close(); }
    }
}

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import * as joinedDriver from './studio-joined-code-driver.ts';

/** Native chat, review and download controls in an isolated, initially stopped tab. */
export async function checkMultiPatch({ app, output, evaluate, click, send, waitFor }) {
    const signal = AbortSignal.timeout(70_000);
    const { createJoinedCodeHarness } = joinedDriver.default ?? joinedDriver;
    const harness = createJoinedCodeHarness({ isolatedFixture: true, origin: app.origin, driver: {
        read: evaluate, click, downloadTo: path => send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: path }),
    } });
    const snapshot = () => harness.exportSnapshot(signal);
    const code = 'document.querySelector(\'[aria-label="Track drafts in Code"]\')';
    const action = label => `Array.from(${code}.querySelectorAll('button')).find(e => e.textContent === ${JSON.stringify(label)})`;
    const chat = async (verb, payload) => {
        const input = 'document.querySelector(\'input[aria-label="Chat command input"]\')';
        await click(input, signal);
        await send('Input.insertText', { text: verb + ' ' + JSON.stringify(payload) });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await waitFor(() => evaluate(`${input}.value === ''`), 'local patch acknowledgment', 6000);
    };
    await click(`Array.from(document.querySelectorAll('nav[aria-label="Studio workspaces"] button')).find(e => e.getClientRects().length && e.textContent.trim() === 'Code')`, signal);
    await click(`Array.from(document.querySelectorAll('.wb-code .wb-segments button')).find(el => el.textContent.trim() === 'Channel rack')`, signal);
    const before = await snapshot();
    const edits = [{ trackId: 'drums', source: 's("bd hh bd sd")' }, { trackId: 'bass', source: 'note("e2 ~ g2 b2").s("triangle")' }];
    await chat('/patch', { edits, baseRevision: before.revision });
    await waitFor(() => evaluate(`${code}.querySelectorAll('section[aria-label$=" comparison"]').length === 2`), 'one review containing both sources');
    const staged = await snapshot();
    assert.equal(staged.revision, before.revision);
    assert.deepEqual(staged.tracks, before.tracks);
    assert.deepEqual(staged.multiDraft.edits, edits);
    await click(action('Apply all tracks'), signal);
    const applied = await snapshot();
    assert.equal(applied.revision, before.revision + 1);
    for (const track of Object.keys(before.tracks)) {
        assert.equal(before.tracks[track] !== applied.tracks[track], edits.some(edit => edit.trackId === track));
    }
    const bass = applied.tracks.bass, expected = 'g2 b2', replacement = 'a2 c3';
    const start = bass.indexOf(expected);
    assert.ok(start >= 0, 'range addresses the source returned by the browser, including its expr: prefix');
    await chat('/range', { trackId: 'bass', start, end: start + expected.length, expected, replacement, baseRevision: applied.revision });
    await waitFor(() => evaluate(`Boolean(${action('Apply draft')})`), 'range draft reviewed in Code');
    const rangeReview = await snapshot();
    assert.equal(rangeReview.revision, applied.revision);
    assert.deepEqual(rangeReview.tracks, applied.tracks);
    await click(action('Apply draft'), signal);
    const rangeApplied = await snapshot();
    assert.equal(rangeApplied.revision, applied.revision + 1);
    assert.deepEqual(rangeApplied.tracks, { ...applied.tracks, bass: bass.slice(0, start) + replacement + bass.slice(start + expected.length) });
    await click(action('Undo'), signal);
    const rangeUndo = await snapshot();
    assert.equal(rangeUndo.revision, rangeApplied.revision + 1);
    assert.deepEqual(rangeUndo.tracks, applied.tracks);
    await click(action('Undo'), signal);
    const undone = await snapshot();
    assert.equal(undone.revision, rangeUndo.revision + 1);
    assert.deepEqual(undone.tracks, before.tracks);
    // A real CLI rewrites a snapshot exported from this browser. Import stages it, never applies it.
    const path = join(output, 'multi-cli-project.json');
    await writeFile(path, JSON.stringify(undone), { flag: 'wx' });
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'tools/studio-cli.ts', 'call', 'code_patch_multi', '--file', path, '--input', '-'], {
        input: JSON.stringify({ baseRevision: undone.revision, edits }), encoding: 'utf8',
    });
    assert.ok(result.status === 0 && JSON.parse(result.stdout).ok, 'CLI should stage on the exported revision');
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[aria-label="Track drafts in Code"] input[type="file"]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [path] });
    await waitFor(() => evaluate(`${code}.querySelectorAll('section[aria-label$=" comparison"]').length === 2`), 'review imported CLI batch');
    const imported = await snapshot();
    assert.equal(imported.revision, undone.revision);
    assert.deepEqual(imported.tracks, before.tracks);
    assert.deepEqual(imported.multiDraft.edits, edits);
    await click(action('Discard all changes'), signal);
    assert.equal(await evaluate(`!!document.querySelector('[data-studio-main-transport="playing"]') || !!window.__strudelScheduler__?.started`), false);
    console.log('Chromium multi-track and range drafts: chat stages, Apply and Undo each advance one revision, only the selected bass text changes, CLI snapshot imports for review, transport stays stopped.');
}

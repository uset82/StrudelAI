// What a musician decides about an AI's setlist has to reach the AI: also when "Approve" is clicked the moment the card
// appears, when the network loses the answer to the approval, and when a long setlist arrives beside the open take panel
// of a running take. It needs a server with AETHER_HOSTED_PAIRING=1.
//   node tools/test-approvals-get-through-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { isHosted, pairPerformer } from './studio-ai-client.mjs';
import { runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
assert.ok(await isHosted(origin), 'This test needs a server with AETHER_HOSTED_PAIRING=1');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;

try {
    await page.goto(origin + '/?room=approvals-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await runScore(page, { drums: 's("bd*4")' }, 120);
    const { tool } = await pairPerformer(page, origin, 'Approvals test');
    const propose = name => tool('hosted_setlist_propose', { plan: { version: 1, name, bpm: 120, endBar: 8, cues: [
        { id: 'up', bar: 5, kind: 'tempo', label: 'Up', bpm: 140 },
    ] } });
    const heard = async requestId => {
        for (let i = 0; ; i++) {
            const { status } = await tool('hosted_request_status', { requestId });
            if (status === 'applied' || i > 20) return status;
            await page.waitForTimeout(300);
        }
    };
    const refused = [], rooms = [];
    page.on('response', reply => { if (reply.status() === 409) refused.push(reply.url().split('/').at(-1)); });

    // One click, in the same moment in which the card appears.
    await page.evaluate(() => new MutationObserver((_, watch) => {
        const approve = document.querySelector('[data-setlist-approve]');
        if (approve) { watch.disconnect(); approve.click(); }
    }).observe(document.body, { subtree: true, childList: true }));
    const quick = await heard((await propose('Quick')).requestId);
    console.log(`  approved at once: the AI reads "${quick}", ${refused.length} refusals`);

    // The approval reaches the server, but its answer is lost once.
    let lost = 0;
    await page.route('**/sync', async route => {
        if (lost || !/"ack":\{[^}]*"status":"applied"/.test(route.request().postData() ?? '')) return route.continue();
        lost++;
        await route.fetch();
        await route.abort('connectionreset');
    });
    const { requestId } = await propose('Lost');
    await page.locator(`[data-setlist-review="${requestId}"]`).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1000);
    await page.locator(`[data-setlist-review="${requestId}"] [data-setlist-approve]`).click();
    const after = await heard(requestId);
    await page.waitForTimeout(4000);
    // The studio still listens: another proposal arrives.
    const next = await propose('Next');
    const arrives = await page.locator(`[data-setlist-review="${next.requestId}"]`).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    console.log(`  answer lost ${lost} time: the AI reads "${after}", the next proposal ${arrives ? 'arrives' : 'never arrives'}, ${refused.length} refusals`);

    assert.equal(quick, 'applied');
    assert.deepEqual([lost, after, arrives], [1, 'applied', true]);
    assert.deepEqual(refused, [], 'The server refuses nothing');

    // A long setlist in a running take: the mouse reaches the buttons, and its wheel shows every cue.
    await page.locator('[data-setlist-discard]').click();
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 20_000 });
    const line = 'note("c2 e2 g2 b2 c3 e3 g3 b3").s("sawtooth").lpf(sine.range(300, 2400).slow(8)).room(0.3).gain(0.4)';
    const long = await tool('hosted_setlist_propose', { plan: { version: 1, name: 'Long', cues: [40, 48, 56, 64, 72].map(bar => (
        { id: `part-${bar}`, bar, kind: 'score', label: `Part ${bar}`, edits: ['bass', 'melody', 'fx'].map(trackId => ({ trackId, source: line })) })) } });
    const card = page.locator(`[data-setlist-review="${long.requestId}"]`);
    await card.waitFor({ timeout: 20_000 });
    /** Is the middle of an element what a mouse would hit there? */
    const reachable = selector => page.evaluate(what => {
        const element = document.querySelector(what), { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }, selector);
    for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 720], [1024, 768], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(400);
        const box = await card.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
        await page.mouse.wheel(0, -9000);
        await page.waitForTimeout(150);
        const seen = { approve: await reachable('[data-setlist-approve]'), discard: await reachable('[data-setlist-discard]') };
        if (width >= 1100) Object.assign(seen, { stop: await reachable('[data-live-stop]'), run: await reachable('[data-code-run-mix]') });
        await page.mouse.wheel(0, 9000);
        await page.waitForTimeout(150);
        Object.assign(seen, { toTheEnd: await page.evaluate(() => {
            const code = [...document.querySelectorAll('[data-setlist-cue-diff="part-72"] pre')].at(-1), { x, bottom } = code.getBoundingClientRect();
            return code.contains(document.elementFromPoint(x + 20, bottom - 8));
        }), approveThen: await reachable('[data-setlist-approve]'), inColumn: await card.evaluate(element => element.scrollWidth <= element.clientWidth) });
        console.log(`  ${width} x ${height}: card ${Math.round(box.width)} x ${Math.round(box.height)}, ${Object.entries(seen).map(([what, ok]) => `${what} ${ok ? 'yes' : 'NO'}`).join(', ')}`);
        rooms.push([width, seen]);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-setlist-approve]').click({ timeout: 5000 });
    const longHeard = await heard(long.requestId);
    console.log(`  approved beside the take panel: the AI reads "${longHeard}"`);
    for (const [width, seen] of rooms) assert.ok(Object.values(seen).every(Boolean), `${width} px wide: ${JSON.stringify(seen)}`);
    assert.equal(longHeard, 'applied');
    console.log('Approvals get through: pass');
} finally {
    await qa.close();
}

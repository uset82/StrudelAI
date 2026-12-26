// What a musician decides about an AI's setlist has to reach the AI: also when "Approve" is clicked the moment the card
// appears, and when the network loses the answer to the approval. It needs a server with AETHER_HOSTED_PAIRING=1.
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
    const refused = [];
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
    console.log('Approvals get through: pass');
} finally {
    await qa.close();
}

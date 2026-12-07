// Verify the actual DJ mixer graph while the Web Audio engine owns the timing.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle = await build({
    stdin: {
        contents: `import { createDjDeckFxChain } from './src/lib/dj/deckFxChain';
            import { djPatternTimeline, planDjTransition, scheduleDjTransition, cancelDjTransition } from './src/lib/dj/transition';
            window.djTest = { createDjDeckFxChain, djPatternTimeline, planDjTransition, scheduleDjTransition, cancelDjTransition };`,
        resolveDir: process.cwd(),
    },
    bundle: true, write: false, platform: 'browser',
});
const browser = await chromium.launch(process.env.AETHER_QA_BROWSER
    ? { executablePath: process.env.AETHER_QA_BROWSER }
    : { channel: 'msedge' });
try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const output = await page.evaluate(async () => {
        const { createDjDeckFxChain, djPatternTimeline, planDjTransition, scheduleDjTransition, cancelDjTransition } = window.djTest;
        const sampleRate = 48000;
        const intent = { version: 1, from: 'A', bars: 4 };
        const timeline = djPatternTimeline(0.6, 2, 1, true);
        const result = planDjTransition(intent, { now: 0, crossfadeFraction: 0, leader: timeline, follower: timeline });
        if (!result.ok) throw new Error(result.message);
        const { plan } = result;

        async function render(cancel) {
            const context = new OfflineAudioContext(1, sampleRate * 10, sampleRate);
            const channels = [
                { role: 'outgoing', notes: [80, 1000] },
                { role: 'incoming', notes: [120, 1700] },
            ].map(({ role, notes }) => {
                const fx = createDjDeckFxChain(context);
                const cross = context.createGain();
                cross.gain.value = role === 'incoming' ? 0 : 1;
                fx.output.connect(cross).connect(context.destination);
                for (const frequency of notes) {
                    const oscillator = context.createOscillator();
                    oscillator.frequency.value = frequency;
                    const inputGain = context.createGain();
                    inputGain.gain.value = 0.15;
                    oscillator.connect(inputGain).connect(fx.input);
                    oscillator.start();
                }
                fx.scheduleTransition('bass_swap', role, plan.when, plan.duration);
                return { fx, cross };
            });
            const [a, b] = channels;
            scheduleDjTransition(plan, a.cross.gain, b.cross.gain);
            // Moving a manual effect or EQ leaves the automation on its independent lane.
            b.fx.update({ mid: 0.55, low: 0.5 });
            if (cancel) {
                a.fx.cancelTransition();
                b.fx.cancelTransition();
                cancelDjTransition(plan, a.cross.gain, b.cross.gain, context.currentTime);
            }
            return (await context.startRendering()).getChannelData(0);
        }

        function amplitude(signal, hz, offset) {
            const start = Math.round(offset * sampleRate);
            const size = sampleRate / 5;
            let sin = 0;
            let cos = 0;
            for (let i = 0; i < size; i++) {
                const phase = 2 * Math.PI * hz * (start + i) / sampleRate;
                sin += signal[start + i] * Math.sin(phase);
                cos += signal[start + i] * Math.cos(phase);
            }
            return 2 * Math.hypot(sin, cos) / size;
        }

        const run = await render(false);
        const cancelled = await render(true);
        const measure = (samples, offset) => [80, 1000, 120, 1700].map(hz => amplitude(samples, hz, offset));
        const middle = plan.when + plan.duration / 2;
        return {
            plan,
            before: measure(run, plan.when - 0.3),
            leadBass: measure(run, middle - 0.7),
            followerBass: measure(run, middle + 0.6),
            after: measure(run, plan.end + 0.25),
            cancelled: measure(cancelled, middle + 0.6),
        };
    });
    assert.equal(output.plan.leaderBar, 2);
    assert.ok(Math.abs(output.plan.when - 0.8) < 1e-6);
    assert.equal(output.plan.duration, 8);
    assert.ok(output.before[0] > 0.1 && output.before[2] < 0.001);
    assert.ok(output.leadBass[0] > 0.1 && output.leadBass[2] < 0.02);
    assert.ok(output.followerBass[0] < 0.02 && output.followerBass[2] > 0.09);
    for (const overlap of [output.leadBass, output.followerBass]) {
        assert.ok(overlap[1] > 0.06 && overlap[3] > 0.06, 'Both mid/high bands survive the bass exchange: ' + overlap);
    }
    assert.ok(output.after[0] < 0.001 && output.after[2] > 0.13);
    assert.ok(output.cancelled[0] > 0.13 && output.cancelled[2] < 0.001);
    console.log(JSON.stringify(output, null, 2));
} finally {
    await browser.close();
}

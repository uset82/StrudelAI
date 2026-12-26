// What the channel strip does to sound, rendered in silence in Edge: node tools/test-channel-strip-audio.mjs
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle = await build({
    stdin: { contents: `import { ChannelStrip, createEcho } from './src/lib/audio/channelStrip'; Object.assign(window, { ChannelStrip, createEcho });`, resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'browser', alias: { '@': './src' },
});
const browser = await chromium.launch({
    ...(process.env.AETHER_QA_BROWSER ? { executablePath: process.env.AETHER_QA_BROWSER } : { channel: 'msedge' }),
    args: ['--disable-audio-output'],
});
try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const heard = await page.evaluate(async () => {
        const rate = 48000;
        /** Renders `seconds` of what comes out of a strip that `source` feeds. */
        const render = async (seconds, source, set, later = []) => {
            const context = new OfflineAudioContext(1, seconds * rate, rate), from = context.createGain(), to = context.createGain();
            from.connect(to).connect(context.destination);
            source(context, from);
            const strip = new window.ChannelStrip(context, from, to);
            set(strip);
            for (const [at, act] of later) void context.suspend(at).then(() => { act(strip); return context.resume(); });
            return (await context.startRendering()).getChannelData(0);
        };
        const sine = hz => (context, to) => { const node = context.createOscillator(); node.frequency.value = hz; node.connect(to); node.start(); };
        const clicks = (...at) => (context, to) => {
            const node = context.createBufferSource(), buffer = context.createBuffer(1, 4 * rate, rate);
            at.forEach(second => { buffer.getChannelData(0)[Math.round(second * rate)] = 1; });
            node.buffer = buffer; node.connect(to); node.start();
        };
        /** Level of one tone in decibels, against the full sine that went in. */
        const level = (data, from, to) => {
            let sum = 0;
            for (let i = Math.round(from * rate); i < to * rate; i++) sum += data[i] ** 2;
            return 10 * Math.log10(2 * sum / ((to - from) * rate) + 1e-12);
        };
        const tones = [30, 60, 120, 250, 500, 1000, 2500, 5000, 10000, 15000];
        const response = async set => Object.fromEntries(await Promise.all(tones.map(async hz => [hz, level(await render(1.2, sine(hz), set), .6, 1.1)])));
        const program = (control, value, moves = []) => strip => strip.program(control, value, moves);
        const jump = (at, from, to) => ({ start: at, end: at, from, to });

        const input = await render(1, sine(440), () => {});
        const direct = new OfflineAudioContext(1, rate, rate);
        sine(440)(direct, direct.destination);
        const same = (await direct.startRendering()).getChannelData(0);
        const untouched = input.every((sample, i) => sample === same[i]);
        // Every control used once and put back to rest.
        const rested = await response(strip => { strip.program('low', 1, [jump(.05, 1, 1)]); strip.program('filter', 0, [jump(.05, 0, 0)]); });
        const cuts = { low: await response(program('low', 0)), mid: await response(program('mid', 0)), high: await response(program('high', 0)) };
        const lift = await response(program('low', 2));
        const dark = await response(program('filter', -.5)), thin = await response(program('filter', .5));
        // A filter build: noise-free test tone at 4 kHz while the low-pass opens from shut to open over a second.
        const opening = await render(1.4, sine(4000), program('filter', -1, [{ start: .2, end: 1.2, from: -1, to: 0 }]));
        const build = [.25, .5, .8, 1.1, 1.3].map(at => level(opening, at - .02, at + .02));
        // The kill switches off just before its beat.
        const kill = await render(1, sine(60), program('low', 1, [jump(.5, 1, 0)]));
        // The largest step between two samples: a click shows as a jump that a 440 Hz sine never makes.
        const step = data => data.reduce((most, sample, i) => i ? Math.max(most, Math.abs(sample - data[i - 1])) : most, 0);
        const hand = await render(1, sine(440), () => {}, [[.3, program('mid', 0)], [.5, program('mid', 1)], [.7, program('filter', -.8)]]);

        const beat = .5;
        const onsets = data => [...data].flatMap((sample, i) => Math.abs(sample) > .3 ? [i] : []).filter((at, i, all) => !i || at > all[i - 1] + 8);
        const stutter = async (slice, start, end, ...at) => onsets(await render(3, clicks(...at), strip => strip.stutter(0, 0, [{ at: start, seconds: slice }, { at: end, seconds: 0 }])));
        // The clicks at 1.125 and 1.5 fall outside the slice that repeats, those at 2 and 2.5 after its end.
        const repeats = await stutter(.125, 1, 2, 1, 1.02, 1.125, 1.5, 2, 2.5);
        const long = await stutter(.0625, 1, 2, 1);
        const byHand = onsets(await render(3, clicks(1, 1.4, 2.5), () => {}, [[.9, strip => strip.stutter(.25, 1, [])], [2.1, strip => strip.stutter(0, 2.1, [])]]));
        const steady = await render(2, sine(440), strip => strip.stutter(0, 0, [{ at: .5, seconds: .125 }, { at: 1.5, seconds: 0 }]));
        const held = [.4, .8, 1.2, 1.45, 1.8].map(second => level(steady, second - .03, second + .03));

        const context = new OfflineAudioContext(1, 3 * rate, rate), echo = window.createEcho(context, context.destination);
        echo.follow([{ time: 0, seconds: beat * .75, glides: false }]);
        clicks(1)(context, echo.input);
        const tail = (await context.startRendering()).getChannelData(0);
        const peaks = [1, 2, 3, 4].map(n => {
            const middle = Math.round((1 + n * beat * .75) * rate);
            let most = 0, where = 0;
            for (let i = middle - 2400; i < middle + 2400; i++) if (Math.abs(tail[i]) > most) { most = Math.abs(tail[i]); where = i; }
            return [1000 * (where - middle) / rate, most];
        });
        return { untouched, rested, cuts, lift, dark, thin, build, kill: [level(kill, .4, .49), level(kill, .52, .6)], steps: [step(input), step(hand)], repeats, long, byHand, held, peaks };
    });
    const round = value => JSON.stringify(value, (_, v) => typeof v === 'number' ? Number(v.toFixed(2)) : v);
    for (const [name, value] of Object.entries(heard)) console.log(name, round(value));

    assert.ok(heard.untouched, 'until a control is used, every sample passes as it came');
    for (const [hz, db] of Object.entries(heard.rested)) assert.ok(Math.abs(db) < .2, `at rest ${hz} Hz is ${db.toFixed(2)} dB`);
    assert.ok(heard.cuts.low[60] < -45 && Math.abs(heard.cuts.low[1000]) < .3, 'the low cut takes the bass and leaves the rest');
    assert.ok(heard.cuts.mid[1000] < -20 && Math.abs(heard.cuts.mid[60]) < .3 && Math.abs(heard.cuts.mid[10000]) < .3, 'the mid cut leaves both ends');
    assert.ok(heard.cuts.high[10000] < -45 && Math.abs(heard.cuts.high[500]) < .3, 'the high cut leaves the mids');
    assert.ok(Math.abs(heard.lift[60] - 6) < .3 && Math.abs(heard.lift[1000]) < .3, 'full low is 6 dB up');
    assert.ok(heard.dark[10000] < -30 && Math.abs(heard.dark[120]) < 1, 'to the left the filter darkens');
    assert.ok(heard.thin[30] < -15 && Math.abs(heard.thin[5000]) < 1, 'to the right it thins out');
    assert.ok(heard.build.every((db, i) => !i || db > heard.build[i - 1] - .3) && heard.build[0] < -60 && heard.build[4] > -.5, 'the build opens steadily');
    assert.ok(Math.abs(heard.kill[0]) < .3 && heard.kill[1] < -35, 'the kill lands on its beat');
    assert.ok(heard.steps[1] < heard.steps[0] * 1.6, 'turning controls by hand does not click');
    const samples = (...seconds) => seconds.map(second => Math.round(second * 48000));
    assert.deepEqual(heard.repeats, samples(1, 1.02, ...[1, 2, 3, 4, 5, 6, 7].flatMap(n => [1 + n * .125, 1.02 + n * .125]), 2, 2.5), 'a slice repeats to the sample');
    assert.deepEqual(heard.long, samples(...Array.from({ length: 16 }, (_, n) => 1 + n * .0625)), 'sixteen repeats do not drift');
    assert.deepEqual(heard.byHand, samples(1, 1.25, 1.5, 1.75, 2, 2.5), 'a stutter by hand starts on its line and stops at once');
    assert.ok(heard.held.every(db => Math.abs(db) < .5), 'a held note keeps its level');
    assert.ok(heard.peaks.every(([off]) => Math.abs(off) < .6) && heard.peaks.every(([, peak], n) => !n || peak < heard.peaks[n - 1][1]), 'the echo repeats every three quarters of a beat and dies away');
    console.log('channel strip: every check passes');
} finally {
    await browser.close();
}

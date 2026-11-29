// Local end-to-end Web Audio QA. Start the app, then run this script using
// Node 22+ and a local Chromium browser (set AETHER_QA_BROWSER to override).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const app = new URL(process.argv[2] ?? 'http://localhost:3000');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(app.hostname), 'Run audio QA against a local app.');
app.searchParams.set('audioQA', '1');
app.searchParams.set('room', `audio-qa-${process.pid}`);

const browserExecutable = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(browserExecutable, 'Set AETHER_QA_BROWSER to a Chromium executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-browser-'));
const output = process.argv[3] ? resolve(process.argv[3]) : await mkdtemp(join(tmpdir(), 'aether-audio-'));
const bars = process.env.AETHER_QA_FAST === '1' ? 2 : 8;
await mkdir(output, { recursive: true });
const browser = spawn(browserExecutable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1365,1000', 'about:blank',
], { windowsHide: true, stdio: 'ignore' });

const baselineRock = {
    drums: "stack(s('RolandTR909_bd ~ RolandTR909_bd ~ ~ RolandTR909_bd ~ ~').gain(0.84), s('~ RolandTR909_sd ~ RolandTR909_sd').gain(0.66).hpf(470), s('RolandTR909_hh*8').gain(0.15).hpf(6700), s('~ ~ RolandTR909_oh ~').gain(0.09))",
    bass: "note(m('e1 ~ e1 g1 ~ a1 g1 ~')).s('sawtooth').att(0.008).decay(0.16).lpf(500).gain(0.6)",
    melody: "stack(note(m('e2 g2 ~ a2 ~ g2 e2 ~')).s('sawtooth').att(0.006).decay(0.13).hpf(150).lpf(2350).distort(0.13).gain(0.33), note(m('b2 d3 ~ e3 ~ d3 b2 ~')).s('square').att(0.006).decay(0.13).hpf(180).lpf(2300).distort(0.09).gain(0.23))",
};
const baselineElectronic = {
    drums: "stack(s('RolandTR909_bd ~ ~ RolandTR909_bd ~ RolandTR909_bd ~ ~').gain(1.05).lpf(260), s('~ ~ RolandTR909_sd ~ ~ ~ RolandTR909_sd ~').gain(0.72).hpf(520), s('RolandTR909_hh*8').gain(0.22).hpf(6500), s('~ ~ ~ RolandTR909_oh ~ ~ ~ ~').gain(0.14).hpf(5200))",
};

async function writeListeningPair(oldLabel, newLabel, previous, current) {
    const target = Math.min(-24, ...[previous, current].map(({ peakDbfs, rmsDbfs }) => rmsDbfs - peakDbfs - 1));
    for (const [label, { rmsDbfs }] of [[oldLabel, previous], [newLabel, current]]) {
        const wav = await readFile(join(output, `${label}-master.wav`));
        const gain = 10 ** ((target - rmsDbfs) / 20);
        for (let offset = 44; offset < wav.length; offset += 2) {
            wav.writeInt16LE(Math.round(wav.readInt16LE(offset) * gain), offset);
        }
        await writeFile(join(output, `listening-${label}.wav`), wav);
    }
    return target;
}

async function waitFor(check, label, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await delay(180);
    }
    throw new Error(`Timed out waiting for ${label}.`);
}

let socket;
try {
    const port = await waitFor(
        () => readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((value) => value.split('\n')[0]).catch(() => null),
        'Chromium DevTools',
    );
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((result) => result.json());
    socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((success, fail) => {
        socket.addEventListener('open', success, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let commandId = 0;
    const pending = new Map();
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (!message.id) return;
        const resume = pending.get(message.id);
        pending.delete(message.id);
        resume?.(message);
    });
    async function send(method, params = {}) {
        const id = ++commandId;
        const message = await new Promise((success) => {
            pending.set(id, success);
            socket.send(JSON.stringify({ id, method, params }));
        });
        if (message.error) throw new Error(message.error.message);
        return message.result;
    }
    async function evaluate(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    }
    async function click(locator) {
        const point = await waitFor(() => evaluate(`(() => {
            const button = (${locator});
            if (!button || !button.getClientRects().length) return null;
            button.scrollIntoView({ block: 'center' });
            const bounds = button.getBoundingClientRect();
            return { x: bounds.left + bounds.width/2, y: bounds.top + bounds.height/2 };
        })()`), 'button');
        await send('Input.dispatchMouseEvent', { ...point, button: 'left', clickCount: 1, type: 'mousePressed' });
        await send('Input.dispatchMouseEvent', { ...point, button: 'left', clickCount: 1, type: 'mouseReleased' });
    }
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
            window.qaTurns = [];
            const fetchOriginal = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (window.qaFailSample && /\\/studio-sounds\\/rock-v1\\/.*\\.wav/.test(url || '')) {
                    window.qaFailSample = false;
                    return new Response('Test transient failure', { status: 503 });
                }
                if (!(url || '').endsWith('/api/agent')) return fetchOriginal(input, init);
                const body = JSON.parse(init.body);
                if (body.generationMode === 'variation') {
                    await new Promise(resolve => setTimeout(resolve, 250));
                    const reply = body.prompt === 'rock'
                        ? { type: 'update_tracks', bpm: body.preview.bpm, tracks: { ...body.preview.tracks, melody: body.preview.tracks.melody + '.postgain(0.1)' } }
                        : { type: 'chat', message: 'Test provider unavailable' };
                    return new Response(JSON.stringify(reply), { headers: { 'Content-Type': 'application/json' } });
                }
                const result = await fetchOriginal(input, init);
                const response = await result.clone().json();
                window.qaTurns.push({ prompt: body.prompt, response });
                if (result.ok && ['rock', 'make a dark electronic beat'].includes(body.prompt) && response.type === 'update_tracks') {
                    return Response.json({ ...response, variationAvailable: true });
                }
                return result;
            };
        `,
    });
    await send('Page.navigate', { url: app.href });
    const input = 'document.querySelector(\'input[placeholder^="e.g."]\')';
    const button = (label) => `Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim().toUpperCase() === ${JSON.stringify(label.toUpperCase())})`;
    await waitFor(() => evaluate(`Boolean(${input})`), 'studio prompt', 90000);
    await click(button('initialize audio'));
    await waitFor(() => evaluate('Boolean(window.aetherAudioQA && window.__strudelScheduler__)'), 'audio graph', 45000);
    await evaluate(`(() => {
        const evaluate = window.__strudelEvaluate__;
        window.qaScheduled = [];
        window.__strudelEvaluate__ = (code, ...args) => {
            window.qaScheduled.push(code);
            return evaluate(code, ...args);
        };
    })()`);

    const calibration = await evaluate(`(async () => {
        const master = window.getStudioAudioOutput();
        const audio = master.context;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        gain.gain.value = 0.5;
        osc.frequency.value = 1000;
        osc.connect(gain).connect(master);
        osc.start();
        try { return (await window.aetherAudioQA.report(0.2, ['master'])).master; }
        finally { osc.stop(); osc.disconnect(); gain.disconnect(); }
    })()`);
    assert.ok(Math.abs(calibration.peakDbfs - (-6.02)) <= 0.2, JSON.stringify(calibration));
    assert.ok(Math.abs(calibration.rmsDbfs - (-9.03)) <= 0.2, JSON.stringify(calibration));
    assert.ok(Math.abs(calibration.peakFrequencyHz - 1000) <= calibration.sampleRate / 4096, JSON.stringify(calibration));
    console.log('Master calibration', calibration);

    async function submit(prompt) {
        await click(input);
        await send('Input.insertText', { text: prompt });
        await click(`${input}.form.querySelector('button[type="submit"]:enabled')`);
        const result = await waitFor(() => evaluate(`window.qaTurns.find(turn => turn.prompt === ${JSON.stringify(prompt)})?.response`), prompt);
        assert.equal(await evaluate(`window.qaTurns.filter(turn => turn.prompt === ${JSON.stringify(prompt)}).length`), 1);
        return result;
    }
    async function record(label, bpm, roles) {
        const seconds = bars * 4 * 60 / bpm;
        const orbitIds = roles.filter(role => role !== 'master').map(role => ({ drums: 11, bass: 12, melody: 13, voice: 14, fx: 15 })[role]);
        await waitFor(() => evaluate(`${JSON.stringify(orbitIds)}.every(id => Boolean(window.getStudioOrbitOutput(id)))`), `${label} stem outputs`, 10000);
        await delay(4 * 60_000 / bpm);
        // Base64 is chunked across the DevTools socket to keep each response bounded.
        const captures = await evaluate(`(async () => {
            window.qaCaptures = await window.aetherAudioQA.capture(${seconds}, ${JSON.stringify(roles)});
            window.qaWavs = Object.fromEntries(Object.entries(window.qaCaptures).filter(([, value]) => value)
                .map(([name, value]) => [name, new Uint8Array(window.aetherAudioQA.wav(value))]));
            return Object.fromEntries(Object.entries(window.qaWavs).map(([role, bytes]) => [role, bytes.length]));
        })()`);
        const metrics = {};
        for (const role of roles) {
            assert.ok(captures[role], `Expected captured ${label} ${role}.`);
            const buffers = [];
            for (let offset = 0; offset < captures[role]; offset += 48000) {
                const base64 = await evaluate(`btoa(String.fromCharCode(...window.qaWavs[${JSON.stringify(role)}].subarray(${offset}, ${offset + 48000})))`);
                buffers.push(Buffer.from(base64, 'base64'));
            }
            const wav = Buffer.concat(buffers);
            let peak = 0;
            let energy = 0;
            for (let offset = 44; offset < wav.length; offset += 2) {
                const sample = wav.readInt16LE(offset) / 32768;
                peak = Math.max(peak, Math.abs(sample));
                energy += sample * sample;
            }
            assert.ok(peak > 0.001, `Expected non-silent ${label} ${role}.`);
            if (!label.startsWith('baseline-')) assert.ok(peak < 0.999, `Clipping in ${label} ${role}.`);
            metrics[role] = { peakDbfs: 20 * Math.log10(peak), rmsDbfs: 10 * Math.log10(energy / ((wav.length - 44) / 2)) };
            await writeFile(join(output, `${label}-${role}.wav`), wav);
        }
        console.log(label, metrics);
        return metrics;
    }
    assert.equal((await submit('hi')).type, 'chat');
    if (process.env.AETHER_QA_FAST === '1') await evaluate('window.qaFailSample = true');
    const rock = await submit('rock');
    assert.equal(rock.type, 'update_tracks');
    assert.match(rock.tracks.drums, /aether_rock_/);
    assert.match(rock.tracks.bass, /aether_rock_bass/);
    assert.match(rock.tracks.melody, /aether_rock_guitar/);
    if (process.env.AETHER_QA_FAST === '1') {
        await waitFor(() => evaluate(`Array.from(document.querySelectorAll('[role="alert"]')).some(item => /samples could not load/.test(item.textContent))`), 'sample load error');
        await click(button('Retry audio'));
    }
    await waitFor(() => evaluate(`Boolean(window.qaScheduled.at(-1)?.includes('aether_rock_guitar'))`), 'rock scheduling');
    const rockMetrics = await record('rock', rock.bpm, ['master', 'drums', 'bass', 'melody']);
    const lastCodeContains = (expression) => evaluate(`Boolean(window.qaScheduled.at(-1)?.includes(${JSON.stringify(expression)}))`);
    await waitFor(() => evaluate(`Boolean(${button('Audition variation')})`), 'AI variation');
    assert.equal(await lastCodeContains('.postgain(0.1)'), false);
    await click(button('Audition variation'));
    await waitFor(() => lastCodeContains('.postgain(0.1)'), 'variation scheduling');
    await click(button('Revert'));
    await waitFor(async () => !await lastCodeContains('.postgain(0.1)'), 'preview scheduling');
    const edit = await submit('add a little distortion to the guitar');
    assert.equal(edit.type, 'update_tracks');
    assert.equal(edit.bpm, rock.bpm);
    assert.deepEqual(Object.values(edit.tracks), [null, null, null, null, null]);
    assert.deepEqual(Object.keys(edit.statePatch.tracks), ['melody']);
    assert.ok(edit.statePatch.tracks.melody.fx.distortion > 0);
    await waitFor(() => lastCodeContains('.distortvol('), 'guitar drive scheduling');
    const drivenMetrics = await record('rock-driven', rock.bpm, ['master', 'drums', 'bass', 'melody']);
    assert.ok(Math.abs(drivenMetrics.melody.rmsDbfs - rockMetrics.melody.rmsDbfs) > 0.5, 'guitar drive must change the measured guitar stem');
    for (const role of ['drums', 'bass']) {
        assert.ok(Math.abs(drivenMetrics[role].rmsDbfs - rockMetrics[role].rmsDbfs) < 0.6, `guitar drive should preserve ${role} level`);
    }
    const bypass = await submit('bypass distortion on guitar');
    assert.equal(bypass.statePatch.tracks.melody.fx.distortion, 0);
    try {
        await waitFor(async () => !await lastCodeContains('.distortvol('), 'guitar bypass');
    } catch (error) {
        console.error('Guitar bypass diagnostics', await evaluate(`({
            code: window.qaScheduled.at(-1),
            alerts: Array.from(document.querySelectorAll('[role="alert"]'), item => item.textContent),
            bpm: window.__strudelScheduler__?.cps * 240,
        })`));
        throw error;
    }
    const electronic = await submit('make a dark electronic beat');
    assert.equal(electronic.type, 'update_tracks');
    await waitFor(() => lastCodeContains('.penv('), 'electronic kick scheduling');
    const electronicMetrics = await record('electronic', electronic.bpm, ['master', 'drums', 'bass', 'fx']);
    const muted = await submit('mute fx');
    assert.equal(muted.statePatch.tracks.fx.muted, true);
    await waitFor(async () => !await lastCodeContains('.orbit(15)'), 'FX stem mute');
    await delay(2200);
    const mutedLevel = await evaluate(`window.aetherAudioQA.report(0.4, ['fx']).then(result => result.fx.peakDbfs)`);
    assert.ok(mutedLevel < -65, `Muted FX peak ${mutedLevel} dBFS`);

    const delayFixture = { fx: 'note(m("a4 ~ ~ ~")).s("sine").att(0.001).decay(0.015).sustain(0).rel(0.01).gain(0.5).delay(0.6).delaytime(0.25).delayfeedback(0.34)' };
    await evaluate(`window.aetherAudioQA.playFixture(120, ${JSON.stringify(delayFixture)})`);
    await delay(2300);
    const delayHits = await evaluate(`(async () => {
        const { fx } = await window.aetherAudioQA.capture(4.2, ['fx']);
        const pcm = fx.channels[0];
        const hits = [];
        for (let i = 0; i < pcm.length; i++) {
            const seconds = i / fx.sampleRate;
            if (Math.abs(pcm[i]) > 0.009 && (!hits.length || seconds - hits.at(-1) > 0.1)) hits.push(seconds);
        }
        return hits;
    })()`);
    assert.ok(delayHits.some((hit, index) => Math.abs(hit - delayHits[index - 1] - 0.25) < 0.012), `Expected eighth-note repeat in ${delayHits}`);
    await evaluate(`window.aetherAudioQA.playFixture(${rock.bpm}, ${JSON.stringify(baselineRock)})`);
    const baselineRockMetrics = await record('baseline-rock', rock.bpm, ['master', 'drums', 'bass', 'melody']);
    await evaluate(`window.aetherAudioQA.playFixture(${electronic.bpm}, ${JSON.stringify(baselineElectronic)})`);
    const baselineElectronicMetrics = await record('baseline-electronic', electronic.bpm, ['master', 'drums']);
    const listeningRmsDbfs = {
        rock: await writeListeningPair('baseline-rock', 'rock', baselineRockMetrics.master, rockMetrics.master),
        electronic: await writeListeningPair('baseline-electronic', 'electronic', baselineElectronicMetrics.master, electronicMetrics.master),
    };
    await writeFile(join(output, 'measurements.json'), JSON.stringify({
        calibration, rock, rockMetrics, edit, drivenMetrics, electronic, electronicMetrics, mutedLevel, delayHits,
        baselineRockMetrics, baselineElectronicMetrics, listeningRmsDbfs,
    }, null, 2));
    console.log(`${bars}-bar studio captures saved to ${output}`);
} finally {
    socket?.close();
    browser.kill();
}

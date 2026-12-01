// DS-1 listening artifacts: play the captured baseline tracks through the real
// Web Audio graph and save one WAV per role plus measured levels.
//
// Start the app first, then:
//   npx tsx tools/music-agent-baseline.ts          # writes docs/evidence/DS-1-baseline.json
//   node tools/ds1-audio-capture.mjs http://127.0.0.1:3100
//
// Requires Node 22+ and a local Chromium/Edge (AETHER_QA_BROWSER can override).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3100');
assert.ok(base.protocol === 'http:', 'Run against a local HTTP app.');
const baselinePath = resolve('docs/evidence/DS-1-baseline.json');
const outputDir = resolve('docs/evidence/DS-1-audio');
const baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
const cases = baseline.cases.filter((entry) => entry.response?.tracks && entry.response?.bpm);
assert.ok(cases.length >= 2, 'The baseline must contain musical responses.');

const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-ds1-audio-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0',
    '--window-size=1440,900', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });

let socket;
const waitFor = async (label, check, timeout = 45_000) => {
    const deadline = Date.now() + timeout;
    let cause;
    while (Date.now() < deadline) {
        try {
            const value = await check();
            if (value) return value;
        } catch (error) { cause = error; }
        await delay(120);
    }
    throw new Error(`Timed out waiting for ${label}`, { cause });
};

try {
    const port = await waitFor('Chromium DevTools port', async () =>
        (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    const page = pages.find((target) => target.type === 'page');
    assert.ok(page, 'Chromium must expose a page.');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let sequence = 0;
    const pending = new Map();
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        const task = pending.get(message.id);
        if (!task) return;
        pending.delete(message.id);
        clearTimeout(task.timeout);
        if (message.error) task.fail(new Error(message.error.message));
        else task.done(message.result);
    });
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++sequence;
        const timeout = setTimeout(() => {
            pending.delete(id);
            fail(new Error(`CDP ${method} timed out`));
        }, 60_000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression, userGesture = false) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
            expression, awaitPromise: true, returnByValue: true, userGesture,
        });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    const url = new URL(base.href);
    url.searchParams.set('audioQA', '1');
    url.searchParams.set('room', `ds1-audio-${process.pid}`);
    url.hash = '#studio=hub';
    await send('Page.navigate', { url: url.href });
    await waitFor('studio Initialize audio action', () => evaluate(`Boolean(Array.from(document.querySelectorAll('button')).find(button => /initialize audio/i.test(button.textContent || '')))`), 60_000);
    const clicked = await evaluate(`(() => {
        const target = Array.from(document.querySelectorAll('button')).find(button => /initialize audio/i.test(button.textContent || ''));
        if (!target) return 'missing';
        target.click();
        return 'clicked';
    })()`, true);
    assert.equal(clicked, 'clicked', 'The app needs an Initialize audio action.');
    await waitFor('audio QA graph', () => evaluate('Boolean(window.aetherAudioQA && window.__strudelScheduler__ && window.__strudelEvaluate__)'), 60_000);

    await mkdir(outputDir, { recursive: true });
    const measurements = {};
    const createTracks = cases.find((entry) => entry.id === 'create-boom-bap-96')?.response?.tracks;
    for (const entry of cases) {
        // The bass edit returns null for untouched tracks ("preserve"), so the
        // listening sample is the create fixture with the edited bass applied.
        const delta = Object.fromEntries(Object.entries(entry.response.tracks).filter(([, value]) => value !== null));
        const tracks = entry.id === 'edit-bass-bar-four' && createTracks
            ? { ...createTracks, ...delta }
            : entry.response.tracks;
        const bpm = entry.response.bpm;
        console.log('Capturing', entry.id);
        const played = await evaluate(`window.aetherAudioQA.playFixture(${Number(bpm)}, ${JSON.stringify(tracks)})
            .then(() => ({ ok: true })).catch(error => ({ ok: false, message: error && error.message }))`);
        assert.equal(played.ok, true, `${entry.id}: ${played.message}`);
        await delay(2_000);
        const roles = ['drums', 'bass', 'melody', 'voice', 'fx', 'master'];
        const report = await evaluate(`window.aetherAudioQA.report(3.5, ${JSON.stringify(roles)})`);
        const captured = await evaluate(`(async () => {
            const captures = await window.aetherAudioQA.capture(3.5, ${JSON.stringify(roles)});
            window.ds1Wavs = Object.fromEntries(Object.entries(captures).filter(([, value]) => value)
                .map(([name, value]) => [name, new Uint8Array(window.aetherAudioQA.wav(value))]));
            return Object.fromEntries(Object.entries(window.ds1Wavs).map(([role, bytes]) => [role, bytes.length]));
        })()`);
        measurements[entry.id] = { bpm, report };
        for (const [role, size] of Object.entries(captured)) {
            const chunks = [];
            for (let offset = 0; offset < size; offset += 48_000) {
                const base64 = await evaluate(`btoa(String.fromCharCode(...window.ds1Wavs[${JSON.stringify(role)}].subarray(${offset}, ${offset + 48_000})))`);
                chunks.push(Buffer.from(base64, 'base64'));
            }
            await writeFile(join(outputDir, `${entry.id}-${role}.wav`), Buffer.concat(chunks));
        }
    }
    await writeFile(join(outputDir, 'measurements.json'), `${JSON.stringify({
        generatedAt: new Date().toISOString(),
        command: 'node tools/ds1-audio-capture.mjs http://127.0.0.1:3100',
        note: 'Real Web Audio graph, local Chromium; no human listening claim.',
        measurements,
    }, null, 2)}\n`, 'utf8');
    console.log('DS-1 audio captures written to', outputDir);
    for (const [id, value] of Object.entries(measurements)) {
        console.log(id, JSON.stringify(value.report));
    }
} finally {
    try { socket?.close(); } catch { /* ignore */ }
    browser.kill('SIGKILL');
    await rm(profile, { recursive: true, force: true }).catch(() => {});
}

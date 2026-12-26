// Run against a fresh local Studio: node tools/test-studio-voice-browser.mjs http://127.0.0.1:3000
// Node 22+ and Chromium/Edge are required. AETHER_QA_BROWSER overrides the executable.
// AETHER_QA_PAIRING=1 also tests the loopback broker (configured for the exact browser origin).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Voice QA uses an isolated loopback Studio.');
const pairingEnabled = process.env.AETHER_QA_PAIRING === '1';
const broker = 'http://127.0.0.1:43761';
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium browser executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-voice-qa-'));
const assetName = 'voice-qa-640hz-fixture.wav';
const testWavPath = join(profile, assetName);
const invalidWavPath = join(profile, 'voice-qa-invalid.wav');
const browser = spawn(chrome, [
    '--headless=new', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0', '--use-fake-device-for-media-stream',
    '--window-size=1460,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', (error) => { startupError = error; });

async function waitFor(label, check, timeout = 18000) {
    const deadline = Date.now() + timeout;
    let cause;
    while (Date.now() < deadline) {
        if (startupError) throw startupError;
        try {
            const value = await check();
            if (value) return value;
        } catch (error) { cause = error; }
        await delay(100);
    }
    throw new Error(`Timed out: ${label}`, { cause });
}

function wavFixture() {
    const rate = 44100;
    const frames = rate * 2;
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) {
        const fade = Math.min(1, i / 450, (frames - i) / 450);
        wav.writeInt16LE(Math.round(32767 * 0.24 * fade * Math.sin(2 * Math.PI * 640 * i / rate)), 44 + i * 2);
    }
    return wav;
}

let socket;
try {
    await writeFile(testWavPath, wavFixture());
    await writeFile(invalidWavPath, Buffer.from('Not a wave file.'));
    const port = await waitFor('browser DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let sequence = 0;
    let modelRequests = 0;
    let imported = false;
    let audioUploads = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++sequence;
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 12000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params;
            const url = new URL(request.url);
            const model = url.pathname === '/api/agent' || url.pathname === '/api/complete';
            if (model) modelRequests++;
            // The Voice Lab's local workflow has no reason to send any write
            // to the web server. The consented loopback broker is checked
            // separately for its settings-only snapshot.
            // The page asks now and then whether an assistant wants to pair. That names the room and nothing else.
            const pairingQuestion = url.origin === base.origin && url.pathname === '/api/studio/v1/owner/pair-requests' && request.postData?.length < 200;
            const hasAudioUpload = imported && !pairingQuestion && url.origin !== broker && ['POST', 'PUT', 'PATCH'].includes(request.method);
            if (hasAudioUpload) audioUploads++;
            const permitted = (url.origin === base.origin || (pairingEnabled && url.origin === broker)) && !model && !hasAudioUpload;
            void send(permitted ? 'Fetch.continueRequest' : 'Fetch.failRequest', permitted
                ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        }
        const task = pending.get(message.id);
        if (!task) return;
        pending.delete(message.id);
        clearTimeout(task.timeout);
        if (message.error) task.fail(new Error(message.error.message));
        else task.done(message.result);
    });
    async function read(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    }
    const visible = (selector, condition = 'true') => `Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
        .find(el => el.getClientRects().length && (${condition}))`;
    const button = (label) => visible('button', `el.textContent.trim() === ${JSON.stringify(label)}`);
    const panel = visible('section[aria-labelledby="voice-drafts-title"]');
    const appliedName = () => read(`(${panel})?.querySelector('strong')?.textContent?.trim()`);
    const revision = () => read(`Number((${panel})?.innerText.match(/(?:Voice|Effects?) revision\\s+(\\d+)/i)?.[1] ?? NaN)`);
    const inspect = () => read('window.qaVoiceReport()');
    const presented = (locator) => read(`Boolean(${locator})`);
    async function click(locator, description) {
        const point = await waitFor(description, () => read(`(() => {
            const node = ${locator};
            if (!node || !node.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({ block: 'center', inline: 'center' });
            const rect = node.getBoundingClientRect();
            for (const fraction of [0.5, 0.25, 0.75]) {
                const x = rect.left + rect.width * fraction, y = rect.top + rect.height / 2;
                const hit = document.elementFromPoint(x, y);
                if (hit === node || node.contains(hit)) return { x, y };
            }
            // Desktop overflow can temporarily cover a header tab. The
            // keyboard is another native activation path for the same button.
            if (node instanceof HTMLButtonElement) {
                node.focus({preventScroll: true});
                if (document.activeElement === node) return { keyboard: true };
            }
            return null;
        })()`));
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            return;
        }
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }
    async function sendChat(text) {
        await click(visible('input[aria-label="Chat command input"]'), 'visible studio chat input');
        await send('Input.insertText', { text });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
    async function noActivation(label, baseline) {
        await delay(250);
        const report = await inspect();
        for (const metric of ['mic', 'tts', 'mediaPlay', 'resumes', 'oscillators', 'buffers', 'downloads']) {
            assert.equal(report[metric], baseline[metric], `${label}: ${metric} must not increase.`);
        }
    }
    function assertProcessedAudio(result, expectedSeconds) {
        assert.equal(result.riff, 'RIFF');
        assert.equal(result.format, 'WAVE');
        assert.ok(result.name.endsWith('.wav'));
        assert.equal(result.bits, 16);
        assert.ok([1, 2].includes(result.channels));
        assert.ok([44100, 48000].includes(result.rate));
        assert.ok(Math.abs(result.seconds - expectedSeconds) < 0.05, `Expected a ${expectedSeconds} second render, got ${result.seconds}.`);
        assert.ok(result.peak > 100 && result.peak < 32767, 'The actual WAV must be audible and not hard-clipped.');
        assert.ok(result.rms > 15, 'Rendered PCM must not be silence.');
    }

    await send('Page.enable');
    await send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied', origin: base.origin });
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const stats = { mic: 0, micDenied: 0, micGranted: 0, tts: 0, mediaPlay: 0, resumes: 0, oscillators: 0, buffers: 0, realtimeBuffers: 0, closes: 0, downloads: 0 };
        const contexts = new Set();
        for (const name of ['AudioContext', 'webkitAudioContext']) {
            if (!window[name]) continue;
            window[name] = new Proxy(window[name], { construct(target, args, ctor) {
                const context = Reflect.construct(target, args, ctor);
                contexts.add(context);
                return context;
            } });
        }
        window.qaVoiceReport = () => ({ ...stats, openContexts: [...contexts].filter(ctx => ctx.state !== 'closed').length,
            microphoneObserved: !!navigator.mediaDevices, speechObserved: !!window.speechSynthesis });
        const nativeMic = navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices && Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
            value: async (...args) => {
                stats.mic++;
                try { const stream = await nativeMic(...args); stats.micGranted++; return stream; }
                catch (error) { if (error.name === 'NotAllowedError') stats.micDenied++; throw error; }
            }, configurable: true,
        });
        if (window.speechSynthesis) Object.defineProperty(window.speechSynthesis, 'speak', {
            value: () => { stats.tts++; }, configurable: true,
        });
        const wrap = (prototype, key, counter) => {
            const original = prototype?.[key];
            if (typeof original !== 'function') return;
            prototype[key] = function(...args) {
                // Unrelated workspaces may construct suspended WebAudio nodes.
                // Count actual starts in running or offline graphs, not those
                // inert initializers when testing for audible side effects.
                if (key !== 'start' || this.context?.state !== 'suspended') stats[counter]++;
                if (key === 'start' && counter === 'buffers' && this.context instanceof AudioContext && this.context.state === 'running') {
                    stats.realtimeBuffers++;
                }
                return original.apply(this, args);
            };
        };
        wrap(HTMLMediaElement.prototype, 'play', 'mediaPlay');
        wrap(AudioContext.prototype, 'resume', 'resumes');
        wrap(AudioContext.prototype, 'close', 'closes');
        wrap(OscillatorNode.prototype, 'start', 'oscillators');
        wrap(AudioBufferSourceNode.prototype, 'start', 'buffers');
        const blobs = new Map();
        const create = URL.createObjectURL;
        const revoke = URL.revokeObjectURL;
        URL.createObjectURL = function(value) {
            const url = create.call(this, value);
            if (value instanceof Blob && /wav/i.test(value.type)) blobs.set(url, value);
            return url;
        };
        URL.revokeObjectURL = function(url) { blobs.delete(url); return revoke.call(this, url); };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function() {
            if (!this.download || !blobs.has(this.href)) return click.call(this);
            stats.downloads++;
            const name = this.download;
            const data = blobs.get(this.href);
            window.qaVoiceWav = data.arrayBuffer().then(raw => {
                const view = new DataView(raw);
                const text = (start, length) => String.fromCharCode(...new Uint8Array(raw, start, length));
                let peak = 0;
                let sum = 0;
                for (let offset = 44; offset + 1 < raw.byteLength; offset += 2) {
                    const sample = view.getInt16(offset, true);
                    peak = Math.max(peak, Math.abs(sample));
                    sum += sample * sample;
                }
                return { name, riff: text(0, 4), format: text(8, 4), bits: view.getUint16(34, true),
                    channels: view.getUint16(22, true), rate: view.getUint32(24, true),
                    seconds: (raw.byteLength - 44) / view.getUint32(28, true), peak,
                    rms: Math.sqrt(sum / ((raw.byteLength - 44) / 2)) };
            });
        };
    })()` });
    const page = new URL('/', base);
    page.searchParams.set('room', `voice-qa-${process.pid}`);
    const navigation = await send('Page.navigate', { url: page.href });
    assert.equal(navigation.errorText, undefined);
    await click(button('Code'), 'Code tab');
    // Let the existing studio graph settle before isolating Voice actions.
    await delay(700);
    const baseline = await inspect();
    assert.ok(baseline.microphoneObserved && baseline.speechObserved, 'Chromium must expose instrumented mic and speech APIs.');
    assert.equal(baseline.mic, 0);
    assert.equal(baseline.tts, 0);
    await sendChat('/voice {"presetId":"old_telephone"}');
    await waitFor('local voice draft response', () => read(`/Old Telephone.{0,100}(?:draft|review)|(?:draft|review).{0,100}Old Telephone/i.test(document.body.innerText)`));
    assert.equal(await presented(panel), false, 'The slash command doesn’t change the open workspace.');
    assert.equal(modelRequests, 0, 'A typed Voice preset plan does not call a provider.');
    await noActivation('staging a Voice preset in chat', baseline);

    const voiceTab = visible('nav[aria-label="Studio workspaces"] button[aria-pressed], header button[aria-pressed]', `el.textContent.trim() === 'Voice'`);
    await read(`window.qaVoiceLastControl = null; document.addEventListener('click', event => {
        const node = event.target.closest('button,[role="tab"]');
        if (node) window.qaVoiceLastControl = node.textContent.trim().slice(0, 30);
    }, true)`);
    await click(voiceTab, 'Voice tab');
    await waitFor('voice effect draft panel', async () => {
        if (await presented(panel)) return true;
        throw new Error(await read(`JSON.stringify({tab: (${voiceTab})?.getAttribute('aria-pressed'), lastControl: window.qaVoiceLastControl, panel: !!document.getElementById('voice-drafts-title'), lab: document.body.innerText.includes('Aether Voice Lab')})`));
    });
    const initialName = await appliedName();
    const initialRevision = await revision();
    assert.ok(initialName && initialName !== 'Old Telephone');
    assert.equal(initialRevision, 0);
    await noActivation('opening Voice', baseline);
    const apply = button('Apply voice preset');
    assert.ok(await presented(apply), 'Chat staged the draft for human review.');
    await click(button('Discard voice draft'), 'discard the review from chat');
    await waitFor('chat draft discarded', async () => !await presented(apply));
    const factory = visible('select', `el.getAttribute('aria-label') === 'Factory voice preset' ||
        Array.from(el.labels ?? []).some(label => label.textContent.trim().startsWith('Factory voice preset'))`);
    assert.ok(await read(`(() => {
        const select = ${factory};
        if (!select || !Array.from(select.options).some(option => option.value === 'old_telephone')) return false;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'old_telephone');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return select.value === 'old_telephone';
    })()`), 'The factory chooser offers Old Telephone.');
    await click(button('Preview voice preset'), 'stage the factory effect preset');
    await waitFor('effect preset is ready to review', () => presented(apply));
    assert.equal(await appliedName(), initialName);
    assert.equal(await revision(), initialRevision);
    await noActivation('previewing effects settings without a clip', baseline);
    await click(apply, 'apply Old Telephone settings');
    await waitFor('effect name and revision changed', async () => await appliedName() === 'Old Telephone' && await revision() === initialRevision + 1);
    await noActivation('applying Old Telephone effects while idle', baseline);
    await click(button('Undo voice preset'), 'undo Old Telephone settings');
    await waitFor('previous preset is restored', async () => await appliedName() === initialName && await revision() === initialRevision + 2);
    await noActivation('undoing Old Telephone effects while idle', baseline);
    await click(button('Preview voice preset'), 'prepare Old Telephone again');
    await click(apply, 'reapply Old Telephone before export');
    await waitFor('Old Telephone ready again', async () => await appliedName() === 'Old Telephone');

    const beforeMic = await inspect();
    assert.equal(await read(`navigator.permissions.query({name:'microphone'}).then(result => result.state)`), 'denied');
    await click(button('Record Voice'), 'explicitly request microphone permission');
    await waitFor('denied mic explains how to keep working', () => read(`document.body.innerText.includes('Microphone access denied or unavailable. You can still import a local audio file.')`));
    await noActivation('denied microphone cannot start capture or playback', { ...beforeMic, mic: beforeMic.mic + 1 });
    const denied = await inspect();
    assert.equal(denied.micDenied, beforeMic.micDenied + 1, 'the browser denied the native request');
    assert.equal(denied.micGranted, 0, 'no media stream was captured');
    assert.equal(denied.openContexts, beforeMic.openContexts, 'denying the microphone left no new realtime context open');
    const beforeImport = await inspect();
    const inputSelector = await read(`(() => {
        const input = Array.from(document.querySelectorAll('input[type="file"]')).find(el => {
            const label = el.closest('label');
            return label?.getClientRects().length && label.textContent.includes('Import Audio');
        });
        if (!input) return null;
        input.setAttribute('data-qa-source', 'voice-file');
        return '[data-qa-source="voice-file"]';
    })()`);
    assert.ok(inputSelector, 'The local audio selector remains usable after denied mic access.');
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { selector: inputSelector, nodeId: root.nodeId });
    assert.ok(nodeId);
    imported = true;
    await send('DOM.setFileInputFiles', { nodeId, files: [invalidWavPath] });
    await waitFor('the invalid WAV is rejected locally', () => read(`/could not decode|failed to decode|not a supported audio|invalid audio|unable to (?:decode|read|import)|select a (?:nonempty|mono)/i.test(document.body.innerText)`));
    assert.equal(await presented(button('Export WAV')), false, 'A corrupt asset cannot become an export source.');
    await send('DOM.setFileInputFiles', { nodeId, files: [testWavPath] });
    await waitFor('the local synthetic clip is imported', () => read(`/voice[-_]qa[-_]640hz[-_]fixture/i.test(document.body.innerText) && Boolean(${button('Export WAV')})`), 30000);
    const afterImport = await inspect();
    for (const key of ['mic', 'tts', 'mediaPlay', 'resumes', 'downloads']) {
        assert.equal(afterImport[key], beforeImport[key], 'Decoding local audio must not ask for permission or start output.');
    }
    await click(button('Export WAV'), 'explicitly process and export the test WAV');
    const exported = await waitFor('a real browser-produced WAV', () => read('window.qaVoiceWav ?? null'), 30000);
    assertProcessedAudio(exported, 3.55); // two seconds and the tail of the reverb

    const importPlan = visible('summary', `el.textContent.trim() === 'Import an IDE voice plan'`);
    await click(importPlan, 'open an imported Voice plan');
    const planTextarea = visible('textarea', `Array.from(el.labels ?? []).some(label => label.textContent.trim() === 'Voice plan JSON')`);
    await click(planTextarea, 'focus the portable Voice plan');
    await send('Input.insertText', { text: JSON.stringify({
        version: 1, baseRevision: await revision(), presetId: 'neutral',
        overrides: { speed: 1.25, reverb: 0, delay: 0, pitch: 0 },
    }) });
    await click(button('Preview imported voice preset'), 'preview local speed plan');
    await click(apply, 'apply reviewed speed plan');
    await waitFor('speed plan was applied', async () => await appliedName() !== 'Old Telephone');
    await read('window.qaVoiceWav = undefined');
    await click(button('Export WAV'), 'explicitly export the faster dry fixture');
    const faster = await waitFor('speed-adjusted non-silent WAV export', () => read('window.qaVoiceWav ?? null'), 30000);
    assertProcessedAudio(faster, 1.6);
    await click(button('Undo voice preset'), 'restore Old Telephone after exporting the speed plan');
    await waitFor('Old Telephone restored', async () => await appliedName() === 'Old Telephone');
    const beforePreview = await inspect();
    await click(button('Play Processed'), 'explicitly preview processed audio');
    await waitFor('processed preview starts a live buffer', async () => (await inspect()).realtimeBuffers > beforePreview.realtimeBuffers);
    assert.ok(await presented(button('Stop Processed')));
    await click(button('Code'), 'leave Voice during processed playback');
    await waitFor('Voice preview closes its realtime context', async () => (await inspect()).closes > beforePreview.closes);
    const afterPreview = await inspect();
    await click(voiceTab, 'return to Voice after the preview');
    await waitFor('fixture still available without resuming', () => presented(button('Play Processed')));
    await noActivation('returning to Voice must not replay the fixture', afterPreview);
    assert.equal(audioUploads, 0, 'No imported audio should be uploaded.');
    assert.equal(modelRequests, 0);
    assert.equal((await inspect()).tts, 0);
    if (pairingEnabled) {
        const expected = await revision();
        const qaTranscript = 'This private QA transcript is never shared.';
        await click(visible('textarea[placeholder="Type a voice transcript here..."]'), 'focus local transcript without speaking it');
        await send('Input.insertText', { text: qaTranscript });
        await click(button('Code'), 'Code tab for voice effect pairing');
        const disclosure = visible('summary', `el.textContent.trim() === 'Connect an IDE locally'`);
        await click(disclosure, 'local IDE disclosure');
        for (const label of ['Share voice effect settings (no clips or text)', 'Allow the IDE to propose drafts for my review']) {
            const item = visible('label', `el.textContent.trim() === ${JSON.stringify(label)}`);
            await click(`(${item})?.querySelector('input[type="checkbox"]')`, label);
        }
        await click(button('Create pairing code'), 'request local pairing');
        const code = await waitFor('loopback pairing challenge', () => read(`document.querySelector('[aria-label="IDE pairing code"]')?.textContent`));
        const redeem = await fetch(`${broker}/v1/pair/redeem`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        });
        assert.equal(redeem.status, 200);
        const { result: { sessionId, token } } = await redeem.json();
        const call = (suffix, body) => fetch(`${broker}/v1/sessions/${encodeURIComponent(sessionId)}/${suffix}`, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        try {
            const response = await call('project');
            assert.equal(response.status, 200);
            const { result } = await response.json();
            assert.deepEqual(Object.keys(result.voice).sort(), ['effects', 'presetId', 'revision']);
            assert.equal(result.voice.presetId, 'old_telephone');
            assert.equal(result.voice.revision, expected);
            assert.ok(!JSON.stringify(result).includes('640hz') && !JSON.stringify(result).includes(qaTranscript), 'The paired project must not include local audio names or transcript contents.');
            const requestId = 'voice-browser-review';
            await click(voiceTab, 'contrast paired proposal with the applied preset');
            const proposal = await call('voice-drafts', { requestId, plan: { version: 1, baseRevision: expected, presetId: 'neutral' } });
            assert.equal(proposal.status, 200);
            assert.equal((await proposal.json()).result.status, 'pending');
            await waitFor('browser received voice effect proposal', async () => {
                const response = await call(`requests/${requestId}`);
                return response.ok && (await response.json()).result.status === 'staged';
            });
            await waitFor('paired voice review is visible', () => presented(apply));
            assert.equal(await appliedName(), 'Old Telephone');
            assert.equal(await revision(), expected);
            const beforeApply = await inspect();
            await click(apply, 'approve paired voice plan in browser');
            await waitFor('approved preset reflects back to the IDE', async () => {
                const updated = await call('project');
                if (!updated.ok) return false;
                const { result: current } = await updated.json();
                return current.voice.revision === expected + 1 && current.voice.presetId === 'neutral';
            });
            await noActivation('applying paired voice settings', beforeApply);
        } finally {
            await click(button('Code'), 'return to Code for revocation');
            if (!await read(`(${disclosure})?.parentElement.open`)) await click(disclosure, 'reopen IDE disclosure');
            await click(button('Disconnect IDE'), 'revoke local IDE access');
            await waitFor('paired token denied after disconnect', async () => (await call('project')).status === 401);
        }
        console.log('Loopback Voice pairing passed: settings-only snapshot, staged acknowledgement, approved revision and revocation.');
    }
    const db = value => (20 * Math.log10(value / 32768)).toFixed(2);
    console.log(`Voice browser QA passed: local draft, review/undo, denied mic, on-device import/preview/teardown, and two non-silent WAV exports. Old Telephone: ${exported.seconds.toFixed(2)} s, peak ${db(exported.peak)} dBFS, RMS ${db(exported.rms)} dBFS; 1.25× dry: ${faster.seconds.toFixed(2)} s, peak ${db(faster.peak)} dBFS, RMS ${db(faster.rms)} dBFS.`);
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-voice-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}

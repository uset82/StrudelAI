// Local smoke: node tools/test-studio-dj-browser.mjs http://localhost:3000 [--save-listening]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { renderDjPhaseFixtures, renderDjTransitionFixture } from './dj-phase-browser-fixture.mjs';

const input = process.argv[2] ?? 'http://localhost:3000';
assert.ok(input === input.trim() && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[1-9][0-9]{0,4})?\/?$/.test(input), 'DJ QA requires an exact HTTP loopback origin');
const base = new URL(input);
const flags = process.argv.slice(3);
assert.ok(flags.length === 0 || (flags.length === 1 && flags[0] === '--save-listening'), 'Optional flag: --save-listening');
const saveListening = flags.includes('--save-listening');
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable');
const profile = await mkdtemp(join(tmpdir(), 'aether-dj-browser-'));
const browser = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--no-proxy-server', '--remote-debugging-port=0', '--window-size=1400,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });

const waitFor = async (description, check, timeout = 18000) => {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const result = await check();
            if (result) return result;
        } catch (error) { lastError = error; }
        await delay(120);
    }
    throw new Error(`Timed out: ${description}`, { cause: lastError });
};

try {
    const port = await waitFor('Chromium debugging port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(result => result.json());
    const { webSocketDebuggerUrl } = pages.find(page => page.type === 'page' && page.url === 'about:blank') ?? pages.find(page => page.type === 'page');
    const cdp = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { cdp.onopen = resolve; cdp.onerror = reject; });
    try {
        let seq = 0;
        let providerAttempts = 0;
        const pending = new Map();
        cdp.onmessage = ({ data }) => {
            const message = JSON.parse(data);
            if (message.method === 'Fetch.requestPaused') {
                const { requestId, request } = message.params;
                const url = new URL(request.url);
                const modelEndpoint = url.origin === base.origin && /^\/api\/(?:agent|complete)(?:\/|$)/.test(url.pathname);
                if (modelEndpoint) providerAttempts++;
                const blocked = url.origin !== base.origin || modelEndpoint;
                void send(blocked ? 'Fetch.failRequest' : 'Fetch.continueRequest', blocked
                    ? { requestId, errorReason: 'BlockedByClient' } : { requestId }).catch(() => {});
                return;
            }
            const task = pending.get(message.id);
            if (task) {
                pending.delete(message.id);
                clearTimeout(task.timer);
                if (message.error) task.reject(new Error(message.error.message));
                else task.resolve(message.result);
            }
        };
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++seq;
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP ${method} timed out`)); }, 15000);
            pending.set(id, { resolve, reject, timer });
            cdp.send(JSON.stringify({ id, method, params }));
        });
        const run = async expression => {
            const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
            return result.value;
        };
        async function loadDjTestModule(file) {
            const source = await readFile(new URL(file, import.meta.url), 'utf8');
            const compiled = ts.transpileModule(source, {
                compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
            }).outputText;
            return `((exports) => { ${compiled}; return exports; })({})`;
        }
        const byText = label => `Array.from(document.querySelectorAll('button')).find(b => b.getClientRects().length && b.textContent.trim() === ${JSON.stringify(label)})`;
        const click = async (element, description) => {
            const point = await waitFor(description, () => run(`(async () => {
                const node = ${element};
                if (!node || node.matches(':disabled,[aria-disabled=true]') || !node.getClientRects().length) return null;
                const style = getComputedStyle(node);
                if (style.visibility !== 'visible') return null;
                node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                if (!node.isConnected || node.matches(':disabled,[aria-disabled=true]') || !node.getClientRects().length) return null;
                const r = node.getBoundingClientRect();
                let target = null;
                for (const vertical of [0.5, 0.25, 0.75]) {
                    for (const horizontal of [0.5, 0.25, 0.75]) {
                        const x = r.x + r.width * horizontal, y = r.y + r.height * vertical;
                        const hit = document.elementFromPoint(x, y);
                        if (hit === node || node.contains(hit)) { target = { x, y }; break; }
                    }
                    if (target) break;
                }
                // An overlapping fixed panel can obscure a valid workspace button.
                // Use its native keyboard activation, never an untrusted .click().
                if (!target && node.matches('button,summary') &&
                    r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) {
                    node.focus({ preventScroll: true });
                    if (document.activeElement === node) target = { keyboard: true };
                }
                if (!target) return null;
                window.qaDjActivation?.controller.abort();
                const controller = new AbortController();
                const tracking = { controller, received: false, target: null };
                window.qaDjActivation = tracking;
                document.addEventListener('click', event => {
                    tracking.received ||= event.isTrusted && (event.target === node || node.contains(event.target));
                    tracking.target = event.target instanceof Element ? event.target.closest('button,summary,input')?.tagName ?? event.target.tagName : null;
                }, { capture: true, signal: controller.signal });
                return target;
            })()`));
            if (point.keyboard) {
                await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            } else {
                await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
                await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
            }
            const event = await run(`(() => {
                const activated = window.qaDjActivation;
                activated?.controller.abort();
                return activated && { received: activated.received, target: activated.target };
            })()`);
            assert.equal(event?.received, true, `${description} did not receive a native activation (hit ${event?.target ?? 'nothing'}).`);
        };
        const peak = () => run(`document.querySelector('[aria-label="DJ master peak"]')?.textContent`);
        const area = `document.querySelector('section[aria-label="DJ audio sources"]')`;
        const status = text => waitFor(text, () => run(`${area}?.textContent.includes(${JSON.stringify(text)})`));
        const drop = contents => run(`(() => {
            const transfer = new DataTransfer();
            ${contents}
            ${area}.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        })()`);

        await send('Page.enable');
        await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
        // Emulate the browser's device picker, not the audio graph. The actual
        // cue MediaStream is read as PCM below; no hardware is used by this test.
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
            if (!navigator.mediaDevices) return;
            const speakers = { kind: 'audiooutput', deviceId: 'default', groupId: 'qa-speakers' };
            const headphones = { kind: 'audiooutput', deviceId: 'qa-headphones', groupId: 'qa-headphones' };
            let available = true;
            const fixture = window.qaCueDevice = {
                picks: 0, streamSinks: [],
                plug(present) {
                    available = present;
                    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
                },
            };
            Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => available ? [speakers, headphones] : [speakers], configurable: true });
            Object.defineProperty(navigator.mediaDevices, 'selectAudioOutput', { value: async () => {
                fixture.picks++;
                if (!available) throw new DOMException('QA output removed', 'NotFoundError');
                return headphones;
            }, configurable: true });
            const mediaProto = HTMLMediaElement.prototype;
            const play = mediaProto.play;
            Object.defineProperty(mediaProto, 'sinkId', { get() { return this.qaSinkId ?? ''; }, configurable: true });
            Object.defineProperty(mediaProto, 'setSinkId', { value: async function(id) { this.qaSinkId = id; }, configurable: true });
            mediaProto.play = function() {
                if (this.srcObject instanceof MediaStream) {
                    this.muted = true;
                    fixture.streamSinks.push(this.sinkId);
                    if (this.sinkId === headphones.deviceId) window.qaCueStream = this.srcObject;
                }
                return play.call(this);
            };
        })()` });
        const navigation = await send('Page.navigate', { url: new URL('/dj', base).href });
        assert.equal(navigation.errorText, undefined, 'Chromium navigation failed');
        await waitFor('DJ sources', async () => {
            const state = await run(`({ ready: document.readyState, present: !!${area}, title: document.title })`);
            if (state.ready !== 'complete') return false;
            assert.ok(state.present, `DJ app did not render (${state.title})`);
            return state.present;
        });
        assert.equal(await peak(), '—', 'Pattern meter must not invent a PCM level');
        await drop(`transfer.setData('text/uri-list', 'https://youtu.be/example');`);
        await status('YouTube links are not mixable');
        await drop(`transfer.items.add(new File(['invalid'], 'test.wav', { type: 'audio/wav' }));`);
        await status('Confirm that you have permission');
        await click(`${area}.querySelector('input[type=checkbox]')`, 'rights checkbox');
        await drop(`transfer.items.add(new File(['invalid wav'], 'broken.wav', { type: 'audio/wav' }));`);
        await status('not recognized as audio');
        await click(byText('Load demo decks'), 'load demo button');
        await status('Extended on Deck A, Drama on Deck B');
        assert.equal(await run(`document.querySelectorAll('[aria-label="Decoded audio waveform"]').length`), 2);
        assert.equal(await peak(), 'Silent', 'Loading demo decks must not play');
        const cueTestOutput = join(profile, 'cue-control');
        await mkdir(cueTestOutput);
        await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: cueTestOutput });
        await click(byText('Choose headphones'), 'open separate output using emulated device picker');
        await waitFor('cue stream routed', () => run('!!window.qaCueStream'));
        const cueScope = 'document.querySelector(\'[aria-label="DJ headphone cue"]\')';
        await waitFor('cue output enabled', () => run(`!!${byText('Test cue')}`));
        assert.equal(await run(`${byText('Cue B')}.disabled`), true, 'real deck cue is disabled until listening verification');
        await click(byText('Start recording'), 'record file master');
        await waitFor('recorder ready', () => run(`!!${byText('Stop recording')}`));
        assert.equal(await run(`${byText('Load demo decks')}.disabled`), true, 'source changes are locked while recording');
        await click(`${cueScope}.querySelector('input[type="checkbox"]')`, 'simulate local cue confirmation for the emulated output');
        await click(byText('Cue B'), 'select deck B on the emulated headphones');
        assert.equal(await run(`${byText('Cue B')}.getAttribute('aria-pressed')`), 'true');
        await run(`(() => {
            const context = window.getStudioAudioOutput().context;
            const source = context.createMediaStreamSource(window.qaCueStream);
            const analyser = context.createAnalyser();
            analyser.fftSize = 1024;
            const silent = context.createGain();
            silent.gain.value = 0;
            source.connect(analyser).connect(silent).connect(context.destination);
            const pcm = new Float32Array(analyser.fftSize);
            window.qaCuePeak = 0;
            window.qaCueTimer = setInterval(() => {
                analyser.getFloatTimeDomainData(pcm);
                for (const sample of pcm) window.qaCuePeak = Math.max(window.qaCuePeak, Math.abs(sample));
                if (window.qaCuePeak > 0.005) {
                    clearInterval(window.qaCueTimer);
                    window.qaLostStream = window.qaCueStream;
                    window.qaCueDevice.plug(false);
                    source.disconnect();
                    analyser.disconnect();
                    silent.disconnect();
                }
            }, 8);
        })()`);
        // The recorder opens with 50ms audio-clock lookahead; capture before the tone starts.
        await delay(150);
        await click(byText('Test cue'), 'play tone only into the isolated cue stream');
        const cuePcmPeak = await waitFor('real PCM measured in cue stream', () => run('window.qaCuePeak > 0.005 && window.qaCuePeak'));
        assert.equal(await peak(), 'Silent', 'cue-only tone must not reach DJ master');
        const cueNotice = message => waitFor(message, () => run(`${cueScope}.querySelector('[role="status"]')?.textContent === ${JSON.stringify(message)}`));
        await cueNotice('The device changed. Cue audio is off; choose an output again.');
        assert.deepEqual(await run('window.qaLostStream.getAudioTracks().map(track => track.readyState)'), ['ended']);
        assert.equal(await run(`Boolean(${byText('Cue A')} || ${byText('Cue B')} || ${byText('Test cue')})`), false);
        assert.ok(await run(`Boolean(${byText('Stop recording')})`), 'loss of cue must not stop the master recorder');
        await click(byText('Choose headphones'), 'attempt cue selection with no headphones available');
        await cueNotice('The selected cue output is no longer available.');
        await run('window.qaCueDevice.plug(true)');
        assert.equal(await run('window.qaCueDevice.picks'), 2, 'plugging headphones back must not reopen the picker');
        assert.equal(await run(`Boolean(${byText('Test cue')})`), false);
        await click(byText('Choose headphones'), 'explicitly select the returned device');
        await waitFor('new cue stream after reselection', () => run('window.qaCueStream !== window.qaLostStream && window.qaCueStream.active'));
        await waitFor('fresh cue confirmation', () => run(`!!${cueScope}.querySelector('input[type="checkbox"]')`));
        assert.equal(await run(`${cueScope}.querySelector('input[type="checkbox"]').checked`), false);
        assert.ok(await run(`${byText('Cue A')}.disabled && ${byText('Cue B')}.disabled`), 'the old confirmation does not carry over');
        assert.deepEqual(await run('window.qaCueDevice.streamSinks'), ['qa-headphones', 'qa-headphones'], 'no stream played on default speakers');
        await click(byText('Turn cue off'), 'disconnect isolated cue');
        assert.equal(await peak(), 'Silent', 'the master remains silent through loss and recovery');
        await click(byText('Stop recording'), 'finish the cue-only control take');
        await click(byText('Download WAV'), 'export the cue-only master WAV');
        const cueControlWav = await waitFor('read cue-only WAV', () => readFile(join(cueTestOutput, 'strudel-dj-mix.wav')));
        assert.equal(cueControlWav.toString('ascii', 0, 4), 'RIFF');
        assert.equal(cueControlWav.readUInt16LE(22), 2);
        const cueControlFrames = cueControlWav.readUInt32LE(40) / 4;
        const cueControlRate = cueControlWav.readUInt32LE(24);
        assert.equal(cueControlWav.length, 44 + cueControlFrames * 4);
        assert.ok(cueControlFrames >= cueControlRate * 0.25, 'capture a separate cue-only control with both decks stopped');
        let cueControlPeak = 0;
        for (let i = 44; i < cueControlWav.length; i += 2) {
            cueControlPeak = Math.max(cueControlPeak, Math.abs(cueControlWav.readInt16LE(i)));
        }
        assert.ok(cueControlPeak <= 3, 'cue-only tone leaked to the stereo master WAV');
        await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
        await click(byText('Start recording'), 'arm a separate file deck take');
        await waitFor('file deck recorder ready', () => run(`!!${byText('Stop recording')}`));
        await click(byText('Play'), 'deck A play');
        const signal = await waitFor('measurable deck output', async () => {
            const value = parseFloat(await peak());
            return Number.isFinite(value) && value > -60 ? value : null;
        });
        await click(byText('Pause'), 'pause deck A');
        await waitFor('silence after pause', async () => (await peak()) === 'Silent');
        const crossfadeTo = async (key, expected) => {
            const crossfader = 'document.querySelector(\'[aria-label="crossfader"]\')';
            await run(`${crossfader}.focus()`);
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'Home' ? 36 : 35 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: key === 'Home' ? 36 : 35 });
            await waitFor(`crossfader ${key}`, () => run(`${crossfader}.getAttribute('aria-valuenow') === '${expected}'`));
        };
        await crossfadeTo('Home', -1);
        await click(`Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === 'Play')[1]`, 'deck B play');
        await waitFor('deck B moving while cut by crossfader', () => run(`!!${byText('Pause')}`));
        await delay(300);
        assert.equal(await peak(), 'Silent', 'An excluded deck must not appear in the file master');
        await crossfadeTo('End', 1);
        const signalB = await waitFor('measurable deck B output', async () => {
            const value = parseFloat(await peak());
            return Number.isFinite(value) && value > -60 ? value : null;
        });
        await click(byText('Pause'), 'pause deck B');
        await waitFor('silence after deck B pause', async () => (await peak()) === 'Silent');
        await click(byText('Stop recording'), 'finish capture');
        await click(byText('Download WAV'), 'export actual file master WAV');
        await click(byText('Download cue sheet'), 'export cue sheet');
        const [capturedMix, cueSheet] = await Promise.all([
            waitFor('download WAV', () => readFile(join(profile, 'strudel-dj-mix.wav'))),
            waitFor('download cue sheet', async () => JSON.parse(await readFile(join(profile, 'strudel-dj-cue-sheet.json'), 'utf8'))),
        ]);
        assert.equal(capturedMix.toString('ascii', 0, 4), 'RIFF');
        assert.equal(capturedMix.readUInt16LE(22), 2, 'capture has two channels');
        assert.equal(capturedMix.readUInt32LE(40), cueSheet.frames * 4);
        let capturedPeak = 0;
        for (let i = 44; i + 1 < capturedMix.length; i += 2) {
            capturedPeak = Math.max(capturedPeak, Math.abs(capturedMix.readInt16LE(i)));
        }
        assert.ok(capturedPeak > 30 && capturedPeak < 32767, 'browser WAV capture is neither silent nor clipping');
        assert.deepEqual(cueSheet.assets.map(({ title }) => title), ['Extended', 'Drama']);
        assert.ok(cueSheet.assets.every(({ license }) => license === 'CC0-1.0'));
        assert.ok(cueSheet.marks.some(({ type, deck }) => type === 'play' && deck === 'A'));
        assert.ok(cueSheet.marks.some(({ type, deck }) => type === 'play' && deck === 'B'));
        assert.ok(cueSheet.marks.some(({ type, value }) => type === 'crossfade' && value === 1));
        const selectDeckAReference = 'document.querySelector(\'[aria-label="Prefer Deck A as the Beat Match reference"]\')';
        await click(selectDeckAReference, 'select deck A reference');
        await click(byText('Beat Match'), 'tempo-only match without downbeats');
        await waitFor('grid requirement', () => run(`document.body.textContent.includes('Phase requires two file decks with downbeats set.')`));
        const setMarker = async () => {
            const summary = `Array.from(document.querySelectorAll('summary')).find(el => el.textContent.startsWith('Edit grid'))`;
            if (!await run(`${summary}.parentElement.open`)) await click(summary, 'edit beatgrid');
            await click('document.querySelector(\'input[name="downbeatSec"]\')', 'choose downbeat');
            await send('Input.insertText', { text: '0' });
            await click(byText('Save grid'), 'save synthetic test marker');
            await waitFor('marker saved', () => run(`${summary}.textContent.includes('User-supplied grid')`));
        };
        await setMarker();
        const browse = 'document.querySelector(\'[aria-label="Browse library"]\')';
        await run(`${browse}.focus()`);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
        await waitFor('browsed second demo', () => run(`${browse}.value === ${browse}.max && document.body.textContent.includes('Artist tempo, downbeat not set')`));
        await setMarker();
        // Zero markers exercise scheduling only; they are not published measurements of these recordings.
        const phraseOutput = join(profile, 'approved-phrase');
        await mkdir(phraseOutput);
        await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: phraseOutput });
        await crossfadeTo('Home', -1);
        await click(byText('Start recording'), 'arm a full phrase recording');
        await waitFor('phrase recorder ready', () => run(`!!${byText('Stop recording')}`));
        await click(byText('Play'), 'play reference deck');
        if (saveListening) await delay(1_800); // Leave a recognizable solo reference before the fade.
        await click(byText('Play'), 'play follower deck');
        await click(byText('Beat Match'), 'schedule phase alignment');
        await waitFor('audio-clock phase scheduled', () => run(`document.body.textContent.includes('Phase alignment scheduled at the next safe beat.')`));
        await delay(650);
        await click(byText('Preview transition'), 'review an eight-bar recording take');
        await click(byText('Confirm next bar'), 'approve the recorded eight-bar transition');
        await waitFor('phrase completes on deck B', () => run(`document.body.textContent.includes('Transition complete. Deck B is on the master.')`), 24000);
        await delay(saveListening ? 2_000 : 300);
        await click(byText('Stop recording'), 'finish the eight-bar WAV');
        await click(byText('Download WAV'), 'export completed phrase WAV');
        await click(byText('Download cue sheet'), 'export completed phrase cue sheet');
        const [phraseWav, phraseCue] = await Promise.all([
            waitFor('read phrase WAV', () => readFile(join(phraseOutput, 'strudel-dj-mix.wav'))),
            waitFor('read phrase cue sheet', async () => JSON.parse(await readFile(join(phraseOutput, 'strudel-dj-cue-sheet.json'), 'utf8'))),
        ]);
        assert.equal(phraseWav.toString('ascii', 0, 4), 'RIFF');
        assert.equal(phraseWav.readUInt16LE(22), 2, 'completed take is stereo');
        assert.equal(phraseWav.readUInt32LE(40), phraseCue.frames * 4);
        assert.equal(phraseWav.length, 44 + phraseCue.frames * 4);
        assert.deepEqual(phraseCue.assets.map(({ title }) => title), ['Extended', 'Drama']);
        assert.deepEqual(phraseCue.marks.filter(mark => mark.type === 'play').map(mark => mark.deck), ['A', 'B']);
        const fadeMarks = phraseCue.marks.filter(mark => mark.type === 'crossfade');
        // The cue sheet samples the UI fader, not every audio quantum. Fit the
        // duration from an observed early position instead of requiring a mark
        // in the first 1.2 seconds, which a throttled headless window can skip.
        const start = fadeMarks.find(mark => mark.value > -1 && mark.value < -0.35);
        assert.ok(start, `cue sheet contains an early fader mark (${fadeMarks.length} marks)`);
        const middle = fadeMarks.filter(mark => Math.abs(mark.value) < 0.3 && mark.offsetSeconds > start.offsetSeconds)
            .sort((a, b) => Math.abs(a.value) - Math.abs(b.value))[0];
        assert.ok(middle, `cue sheet contains a middle fader mark (${fadeMarks.length} marks)`);
        const end = fadeMarks.find(mark => mark.value === 1 && mark.offsetSeconds > middle.offsetSeconds);
        assert.ok(end, `cue sheet contains the final deck B fader mark (${fadeMarks.length} marks)`);
        const phraseFadeSeconds = 2 * (end.offsetSeconds - start.offsetSeconds) / (1 - start.value);
        assert.ok(Math.abs(phraseFadeSeconds - 16) < 0.6, `expected an eight-bar fade near 16s, got ${phraseFadeSeconds}s`);
        assert.ok(phraseCue.durationSeconds > end.offsetSeconds, 'recorded through the end of the fade');
        for (const offset of [start.offsetSeconds, middle.offsetSeconds, end.offsetSeconds]) {
            const first = Math.floor(offset * phraseCue.sampleRate) * 4 + 44;
            const stop = Math.min(phraseWav.length, first + Math.round(0.23 * phraseCue.sampleRate) * 4);
            let pcmPeak = 0;
            for (let i = first; i < stop; i += 2) pcmPeak = Math.max(pcmPeak, Math.abs(phraseWav.readInt16LE(i)));
            assert.ok(pcmPeak > 30 && pcmPeak < 32767, `expected non-silent, non-clipping master PCM at ${offset}s`);
        }
        await crossfadeTo('Home', -1);
        await click(byText('Preview transition'), 'preview the matched transition');
        await waitFor('ready for user confirmation', () => run(`!${byText('Confirm next bar')}.disabled`));
        assert.equal(await run(`!!${byText('Cancel transition')}`), false, 'preview did not schedule any audio');
        await crossfadeTo('End', 1);
        await click(byText('Confirm next bar'), 'try confirming a stale proposal');
        await waitFor('stale preview rejected', () => run(`document.body.textContent.includes('crossfader is already on the destination deck')`));
        await crossfadeTo('Home', -1);
        await click(byText('Preview transition'), 'review from the correct endpoint');
        await click(byText('Confirm next bar'), 'approve the eight-bar fade');
        await waitFor('fade scheduled', () => run(`!!${byText('Cancel transition')}`));
        await crossfadeTo('End', 1);
        await waitFor('manual takeover cancels automation', () => run(`document.body.textContent.includes('cancelled by the manual crossfader')`));
        await crossfadeTo('Home', -1);
        await click(byText('Preview transition'), 'review again');
        await click(byText('Confirm next bar'), 'approve the fade again');
        await waitFor('active crossfade', () => run(`document.body.textContent.includes('Transition running')`));
        await click(byText('Stop DJ decks'), 'stop the active transition and both decks');
        await waitFor('stop remains in control', () => run(`document.body.textContent.includes('DJ decks stopped') && !${byText('Pause')}`));
        await waitFor('silence after phase smoke', async () => (await peak()) === 'Silent');
        await drop(`const samples = 44100 * 13;
            const bytes = new ArrayBuffer(44 + samples * 2);
            const wav = new DataView(bytes);
            const text = (offset, chars) => [...chars].forEach((c, i) => wav.setUint8(offset + i, c.charCodeAt(0)));
            text(0, 'RIFF'); wav.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE');
            text(12, 'fmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
            wav.setUint32(24, 44100, true); wav.setUint32(28, 88200, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
            text(36, 'data'); wav.setUint32(40, samples * 2, true);
            for (let start = 0.24; start < 12; start += 60 / 124) {
                const renderStart = Math.round(start * 44100);
                for (let i = 0; i < 441; i++) wav.setInt16(44 + (renderStart + i) * 2, Math.round(23000 * Math.sin(i * 0.18) * Math.exp(-i / 76)), true);
            }
            transfer.items.add(new File([bytes], 'local fixture.wav', { type: 'audio/wav' }));`);
        await status('Recording added to the library');
        assert.equal(await run(`document.body.innerText.includes('BPM unknown')`), true);
        assert.equal(await run(`document.body.innerText.includes('Deck A: Extended · Deck B: Drama')`), true, 'Import must leave both decks unchanged');
        await click(byText('Load A'), 'load local audio for rights check');
        assert.equal(await run(`${byText('Start recording')}.disabled`), true, 'mix permission alone cannot start local-file capture');
        const recorder = 'document.querySelector(\'[aria-label="DJ mix recorder"]\')';
        await click(`${recorder}.querySelector('input[type=checkbox]')`, 'record/export permission');
        await click(byText('Start recording'), 'record authorized local file');
        await waitFor('local recorder ready', () => run(`!!${byText('Stop recording')}`));
        await click(byText('Cancel recording'), 'cancel and discard');
        assert.equal(await run(`!!${byText('Download WAV')}`), false, 'cancel must not leave an export');
        const gridEditor = `Array.from(document.querySelectorAll('summary')).find(el => el.textContent.startsWith('Edit grid'))`;
        if (!await run(`${gridEditor}.parentElement.open`)) await click(gridEditor, 'open the local beatgrid');
        await click(byText('Suggest beatgrid'), 'estimate local fixture beatgrid');
        const estimate = await waitFor('browser worker detected test pulse', () => run(`document.querySelector('[aria-label="DJ beat estimate"] [role="status"]')?.textContent.match(/Estimated ([\\d.]+) BPM/)?.[1]`));
        assert.ok(Math.abs(Number(estimate) - 124) < 1, `expected 124 BPM, got ${estimate}`);
        assert.equal(await run(`document.querySelector('input[name="bpm"]').value`), '', 'suggestion must not edit the current grid');
        await click(byText('Use estimate as grid'), 'use estimated grid');
        await waitFor('estimated grid saved', () => run(`Number(document.querySelector('input[name="bpm"]').value) > 123`));

        // Replace A with its built-in pattern. B remains a licensed file.
        await run(`${browse}.focus()`);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
        await click(byText('Load A'), 'load Strudel on A');
        await waitFor('pattern selected', () => run(`document.body.textContent.includes('Deck A: Techno Tool · Deck B: Drama')`));
        const mixedOutput = join(profile, 'mixed');
        await mkdir(mixedOutput);
        await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: mixedOutput });
        const studioTone = await run(`(() => {
            const master = window.getStudioAudioOutput?.();
            if (!master) return false;
            const tone = master.context.createOscillator();
            const gain = master.context.createGain();
            tone.frequency.value = 1537;
            gain.gain.value = 0.25;
            tone.connect(gain).connect(master);
            tone.start();
            window.djTestNonDjTone = { tone, gain };
            return true;
        })()`);
        assert.ok(studioTone, 'inject a tone into the separate regular Studio master');
        await crossfadeTo('Home', -1);
        await click(byText('Start recording'), 'record shared pattern/file master');
        await waitFor('mixed recorder ready', () => run(`!!${byText('Stop recording')}`));
        await delay(420);
        await click(byText('Play'), 'play pattern deck');
        const patternSignal = await waitFor('Strudel pattern reaches DJ master', async () => {
            const value = parseFloat(await peak());
            return Number.isFinite(value) && value > -55 ? value : null;
        });
        await delay(300);
        await click(byText('Pause'), 'pause only pattern deck');
        await waitFor('no pattern tail', async () => (await peak()) === 'Silent');
        await waitFor('studio output is still excluded', () => run(`${recorder}.textContent.includes('Recording the DJ master')`));
        await run(`window.djTestNonDjTone.tone.stop(); window.djTestNonDjTone.tone.disconnect(); window.djTestNonDjTone.gain.disconnect()`);
        await crossfadeTo('End', 1);
        await click(`Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === 'Play')[1]`, 'play decoded file during mixed take');
        await waitFor('decoded deck reaches same master', async () => parseFloat(await peak()) > -55);
        await click(byText('Stop recording'), 'finish mixed recording');
        await click(byText('Download WAV'), 'download mixed WAV');
        await click(byText('Download cue sheet'), 'download mixed cue sheet');
        const mixedWav = await waitFor('read mixed WAV', () => readFile(join(mixedOutput, 'strudel-dj-mix.wav')));
        const mixedCue = await waitFor('read mixed cue sheet', async () => JSON.parse(await readFile(join(mixedOutput, 'strudel-dj-cue-sheet.json'), 'utf8')));
        assert.deepEqual(mixedCue.assets.map(asset => asset.source), ['studio-pattern', 'cc0-demo']);
        assert.ok(mixedCue.marks.some(mark => mark.type === 'play' && mark.deck === 'A'));
        assert.ok(mixedCue.marks.some(mark => mark.type === 'play' && mark.deck === 'B'));
        const earlyBytes = Math.min(mixedWav.length, 44 + Math.floor(mixedCue.sampleRate * 0.25) * 4);
        for (let index = 44; index + 1 < earlyBytes; index += 2) {
            assert.ok(Math.abs(mixedWav.readInt16LE(index)) <= 3, 'regular Studio tone leaked into the DJ master');
        }

        // CL4: a mix-only local file may join the library during a take, but it must
        // not replace a deck source and must not reach the exported cue sheet. The
        // inverse control after stopping proves the file was loadable at all, so the
        // guard cannot pass merely because the import itself failed.
        if (await run(`!!${byText('Stop DJ decks')}`)) {
            await click(byText('Stop DJ decks'), 'stop the decks left playing by the mixed take');
            await waitFor('decks stopped before the guard take', () => run(`!!${byText('Load demo decks')} && !${byText('Stop DJ decks')}`));
        }
        const guardName = 'guard-fixture-3341.wav';
        const deckLabel = () => run(`document.body.innerText.match(/Deck A: ([^·\\n]+) · Deck B: ([^\\n]+)/)?.slice(1).map(s => s.trim())`);
        await click(byText('Load demo decks'), 'reload demos before the guard take');
        await status('Extended on Deck A, Drama on Deck B');
        const deckBefore = await deckLabel();
        assert.deepEqual(deckBefore, ['Extended', 'Drama'], 'the guard case starts from the two bundled demos');
        const guardOutput = join(profile, 'guard');
        await mkdir(guardOutput);
        await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: guardOutput });
        await click(byText('Start recording'), 'arm the guard take');
        await waitFor('guard recorder ready', () => run(`!!${byText('Stop recording')}`));
        const mixCheckbox = `${area}.querySelector('input[type=checkbox]')`;
        if (!await run(`${mixCheckbox}.checked`)) await click(mixCheckbox, 'mix-only rights checkbox during the take');
        const libraryState = () => run(`(() => {
            const slider = document.querySelector('[aria-label="Browse library"]');
            return [slider.max, slider.value, slider.parentElement.parentElement.innerText];
        })()`);
        const libraryBefore = await libraryState();
        async function rejectImport(name, contents, message) {
            await drop(contents);
            await status(message);
            assert.deepEqual(await libraryState(), libraryBefore, name + ' changed the library or its selection');
            assert.deepEqual(await deckLabel(), deckBefore, name + ' changed a deck');
            assert.ok(await run(`!!${byText('Stop recording')}`), name + ' interrupted the active take');
        }
        // Unlike the bad signature above, this file passes sniffing but has no audio chunks.
        await rejectImport('truncated WAV',
            `transfer.items.add(new File(['RIFF0000WAVE'], 'truncated.wav', { type: 'audio/wav' }));`,
            'Could not decode this recording');
        // Real File.size, exactly one byte over the limit. Reuse an immutable 1 MiB blob.
        await rejectImport('oversized WAV', `(() => {
            const chunk = new Blob([new Uint8Array(1024 * 1024)]);
            const file = new File([...Array(50).fill(chunk), 'x'], 'oversized.wav', { type: 'audio/wav' });
            if (file.size !== 50 * 1024 * 1024 + 1) throw new Error('Wrong QA file size');
            transfer.items.add(file);
        })()`, 'Choose an audio file up to 50 MiB.');
        // The valid import below and the final cue sheet also prove the UI recovered.
        await drop(`(() => {
            const samples = 44100;
            const bytes = new ArrayBuffer(44 + samples * 2);
            const wav = new DataView(bytes);
            const text = (offset, chars) => [...chars].forEach((c, i) => wav.setUint8(offset + i, c.charCodeAt(0)));
            text(0, 'RIFF'); wav.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE');
            text(12, 'fmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
            wav.setUint32(24, 44100, true); wav.setUint32(28, 88200, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
            text(36, 'data'); wav.setUint32(40, samples * 2, true);
            for (let i = 0; i < 441; i++) wav.setInt16(44 + i * 2, Math.round(12000 * Math.sin(i * 0.2)), true);
            transfer.items.add(new File([bytes], ${JSON.stringify(guardName)}, { type: 'audio/wav' }));
        })()`);
        await status('Recording added to the library');
        assert.equal(await run(`document.body.innerText.includes('guard-fixture-3341')`), true, 'the local file reached the library during the take');
        assert.deepEqual(await deckLabel(), deckBefore, 'importing a file must not replace a deck source mid-take');
        const loadADisabled = await run(`${byText('Load A')}.disabled`);
        if (loadADisabled) {
            // Read-only check: the disabled control is the guard. Do not force it.
            assert.ok(await run(`${byText('Load A')}.matches('[aria-disabled=true]') || ${byText('Load A')}.disabled`), 'Load A stays disabled while recording');
        } else {
            await click(byText('Load A'), 'attempt to load the rejected file on deck A while recording');
            await status('Stop or cancel the recording before replacing a deck source.');
        }
        assert.deepEqual(await deckLabel(), deckBefore, 'deck sources are unchanged after the rejected load');
        assert.equal(await run(`!!${byText('Stop recording')}`), true, 'the take is still recording after the rejected load');
        await delay(250);
        await click(byText('Stop recording'), 'finish the guard take');
        await click(byText('Download cue sheet'), 'download the guard cue sheet');
        const guardCue = await waitFor('read guard cue sheet', async () => JSON.parse(await readFile(join(guardOutput, 'strudel-dj-cue-sheet.json'), 'utf8')));
        assert.deepEqual(guardCue.assets.map(({ title }) => title), ['Extended', 'Drama'], 'the rejected file must not appear in the exported cue sheet');
        assert.equal(guardCue.assets.some(({ source }) => source === 'local'), false, 'no local asset is credited in the guarded take');
        // Inverse control: after the take stops, the same file loads for mixing, and
        // recording still needs the separate export permission.
        await waitFor('recorder idle before the inverse control', () => run(`!${byText('Stop recording')}`));
        await run(`${browse}.focus()`);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
        await waitFor('browse the imported guard file', () => run(`${browse}.value === ${browse}.max && document.body.innerText.includes('Local')`));
        await click(byText('Load A'), 'load the mix-only file on deck A after the take stopped');
        await waitFor('guard file loaded for mixing', () => run(`document.body.innerText.includes('Deck A: guard-fixture-3341 · Deck B: Drama')`));
        assert.equal(await run(`${byText('Start recording')}.disabled`), true, 'mix permission alone must not re-enable recording');
        assert.equal(await run(`document.querySelector('[aria-label="DJ mix recorder"]')?.textContent.includes('permission to record and export')`), true, 'the recorder explains the missing export permission');
        const guardReport = {
            importedDuringTake: guardName, deckBefore, loadAWasDisabled: loadADisabled,
            cueAssetsAfterRejectedLoad: guardCue.assets.map(({ title, source }) => [title, source]),
            loadedAfterStop: true, startRecordingDisabledAfterStop: true,
        };

        // CL5: removing a library entry mid-take must not disturb the decks or the
        // take's credits. A file loaded on a deck offers no Remove control; an
        // unused file is removable during the take; the exported cue sheet still
        // credits the loaded WAV on A and Drama on B, never the removed file.
        const removalOutput = join(profile, 'removal');
        await mkdir(removalOutput);
        await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: removalOutput });
        if (await run(`!!${byText('Stop DJ decks')}`)) {
            await click(byText('Stop DJ decks'), 'stop decks before the removal take');
            await waitFor('decks stopped before the removal take', () => run(`!${byText('Stop DJ decks')}`));
        }
        await click(byText('Load demo decks'), 'reset demos before the removal take');
        await status('Extended on Deck A, Drama on Deck B');
        const libraryMenu = 'document.querySelector(\'[aria-label="Browse library"]\')';
        // Scope to the selected library card: its enclosing mixer also displays both deck titles.
        const cardShows = title => run(`${libraryMenu}.parentElement.parentElement.innerText.split(/\\s*\\n\\s*/).includes(${JSON.stringify(title)})`);
        const libraryMax = () => run(`Number(${libraryMenu}.max)`);
        const mixRights = `${area}.querySelector('input[type=checkbox]')`;
        const armMixRights = async label => {
            if (!await run(`${mixRights}.checked`)) await click(mixRights, label);
            assert.equal(await run(`${mixRights}.checked`), true, 'local mix rights are confirmed before the import');
        };
        const importRemovalWav = async (name, tone) => {
            await armMixRights('confirm local mixing rights');
            await drop(`(() => {
                const samples = 44100;
                const bytes = new ArrayBuffer(44 + samples * 2);
                const wav = new DataView(bytes);
                const text = (offset, chars) => [...chars].forEach((c, i) => wav.setUint8(offset + i, c.charCodeAt(0)));
                text(0, 'RIFF'); wav.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE');
                text(12, 'fmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
                wav.setUint32(24, 44100, true); wav.setUint32(28, 88200, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
                text(36, 'data'); wav.setUint32(40, samples * 2, true);
                for (let i = 0; i < 441; i++) wav.setInt16(44 + i * 2, Math.round(12000 * Math.sin(i * ${tone})), true);
                transfer.items.add(new File([bytes], ${JSON.stringify(name + '.wav')}, { type: 'audio/wav' }));
            })()`);
            await waitFor('imported library title ' + name, () => cardShows(name));
        };
        await importRemovalWav('removal-deck-7201', 0.2);
        await click(byText('Load A'), 'load the first synthetic WAV on deck A');
        await waitFor('first WAV on deck A', () => run(`document.body.innerText.includes('Deck A: removal-deck-7201 · Deck B: Drama')`));
        await importRemovalWav('removal-library-7202', 0.31);
        const beforeRemoval = await libraryMax();
        const keyLibrary = async (key, expected) => {
            await run(`${libraryMenu}.focus()`);
            const code = { End: 35, ArrowLeft: 37 }[key];
            for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
            await waitFor('Browse library slot ' + expected, () => run(`Number(${libraryMenu}.value) === ${expected}`));
        };
        const recordRights = `${recorder}.querySelector('input[type=checkbox]')`;
        assert.equal(await run(`${recordRights}.checked`), false, 'mix permission alone cannot authorize exporting a recording');
        assert.equal(await run(`${byText('Start recording')}.disabled`), true);
        await click(recordRights, 'grant recording permission for this particular deck pair');
        await waitFor('recording authorized for the take', () => run(`${recordRights}.checked && !${byText('Start recording')}.disabled`));
        await click(byText('Start recording'), 'arm the removal take');
        await waitFor('removal recorder ready', () => run(`!!${byText('Stop recording')}`));
        assert.equal(await run(`${recordRights}.disabled && !${recordRights}.checked`), true, 'the single-use grant has been consumed');
        const deckSourcesDuringTake = await deckLabel();
        assert.deepEqual(deckSourcesDuringTake, ['removal-deck-7201', 'Drama'], 'the take starts from the loaded WAV and Drama');
        await keyLibrary('End', beforeRemoval);
        await keyLibrary('ArrowLeft', beforeRemoval - 1);
        await waitFor('deck WAV selected in the library', () => cardShows('removal-deck-7201'));
        assert.equal(await run(`!!${byText('Remove')}`), false, 'a file loaded on a deck must not offer Remove');
        await keyLibrary('End', beforeRemoval);
        await waitFor('unused WAV selected in the library', () => cardShows('removal-library-7202'));
        assert.equal(await run(`!!${byText('Remove')}`), true, 'an unused local file can be removed while recording');
        await click(byText('Remove'), 'remove the unused local file during the take');
        await status('Recording removed from this session.');
        assert.equal(await cardShows('removal-library-7202'), false, 'the removed file actually left the library');
        assert.equal(await libraryMax(), beforeRemoval - 1, 'removing the unused file shrank the library');
        await keyLibrary('End', beforeRemoval - 1);
        await waitFor('the loaded file remains in the library', () => cardShows('removal-deck-7201'));
        assert.deepEqual(await deckLabel(), deckSourcesDuringTake, 'removing an unused file must not change the deck sources');
        assert.equal(await run(`!!${byText('Stop recording')}`), true, 'the removal take is still recording');
        await delay(250);
        await click(byText('Stop recording'), 'finish the removal take');
        await click(byText('Download cue sheet'), 'download the removal cue sheet');
        const removalCue = await waitFor('read removal cue sheet', async () => JSON.parse(await readFile(join(removalOutput, 'strudel-dj-cue-sheet.json'), 'utf8')));
        assert.deepEqual(removalCue.assets.map(({ title, source, permission }) => [title, source, permission]), [
            ['removal-deck-7201', 'local', 'user-confirmed-record-export'], ['Drama', 'cc0-demo', undefined],
        ], 'the take preserved the deck credits and the explicit export permission');
        assert.ok(removalCue.frames > 0);
        assert.equal(removalCue.assets.some(({ title }) => title === 'removal-library-7202'), false, 'the removed file must not appear in the cue sheet');
        // Inverse control: once A is freed, the same file becomes removable.
        await waitFor('recorder idle before the removal inverse control', () => run(`!${byText('Stop recording')}`));
        await click(byText('Load demo decks'), 'free deck A by loading the demos');
        await waitFor('demos reloaded', () => run(`document.body.innerText.includes('Extended on Deck A, Drama on Deck B')`));
        await keyLibrary('End', beforeRemoval - 1);
        await waitFor('freed WAV selected', () => cardShows('removal-deck-7201'));
        assert.equal(await run(`!!${byText('Remove')}`), true, 'a WAV no longer loaded on a deck offers Remove again');
        await click(byText('Remove'), 'remove the freed WAV from the library');
        await status('Recording removed from this session.');
        assert.equal(await cardShows('removal-deck-7201'), false, 'the freed WAV left the library');
        assert.equal(await libraryMax(), beforeRemoval - 2, 'the freed deck file was actually removed');
        const removalReport = {
            deckWav: 'removal-deck-7201.wav', libraryWav: 'removal-library-7202.wav',
            removeOfferedWhileLoaded: false, unusedRemovableDuringTake: true,
            decksUnchangedAfterRemoval: true, cueAssetsAfterRemoval: removalCue.assets.map(({ title, source }) => [title, source]),
            freedWavRemovableAfterTake: true,
        };

        // Import real MP3 bytes through the native file input. A neutral filename
        // and loading B (formerly Drama) distinguish this path from "Load demo decks".
        const mp3Name = 'file-picker-8210';
        const mp3Path = join(profile, mp3Name + '.mp3');
        await copyFile(new URL('../public/dj-demo/extended.mp3', import.meta.url), mp3Path);
        const beforeMp3 = await libraryMax();
        const waveforms = () => run(`Array.from(document.querySelectorAll('[aria-label="Decoded audio waveform"]'),
            svg => svg.querySelector('path:last-child')?.getAttribute('d'))`);
        const demoWaves = await waveforms();
        assert.deepEqual(await deckLabel(), ['Extended', 'Drama']);
        assert.equal(demoWaves.length, 2);
        assert.ok(demoWaves.every(d => typeof d === 'string' && d.length > 10));
        assert.notEqual(demoWaves[0], demoWaves[1], 'the original demo waveforms must be distinguishable');
        await armMixRights('grant mixing rights for a local MP3');
        const { root } = await send('DOM.getDocument');
        const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type="file"][aria-label="Choose local DJ audio"]' });
        assert.ok(nodeId, 'local audio picker exists');
        await send('DOM.setFileInputFiles', { nodeId, files: [mp3Path] });
        await waitFor('file picker MP3 decoded to library', () => cardShows(mp3Name));
        assert.equal(await libraryMax(), beforeMp3 + 1, 'the local MP3 was added exactly once');
        assert.deepEqual(await deckLabel(), ['Extended', 'Drama'], 'selecting a file did not replace a deck');
        assert.equal(await run(`!!${byText('Stop DJ decks')}`), false, 'import did not start playback');
        await click(byText('Load B'), 'assign the local MP3 to deck B');
        await waitFor('local MP3 loaded on B', async () => (await deckLabel())?.[1] === mp3Name);
        assert.deepEqual(await deckLabel(), ['Extended', mp3Name]);
        assert.deepEqual(await waveforms(), [demoWaves[0], demoWaves[0]], 'B now displays the decoded waveform of the selected file');
        assert.equal(await run(`!!${byText('Stop DJ decks')}`), false, 'loading B did not start playback');
        assert.equal(await peak(), 'Silent');
        assert.equal(await run(`${recordRights}.checked`), false);
        assert.ok(await run(`${byText('Start recording')}.disabled && ${recorder}.textContent.includes('permission to record and export')`),
            'importing the same audio as a CC0 demo does not inherit its export rights');

        const [deckModule, beatgridModule, transitionModule] = await Promise.all([
            loadDjTestModule('../src/lib/dj/audio-deck.ts'),
            loadDjTestModule('../src/lib/dj/beatgrid.ts'),
            loadDjTestModule('../src/lib/dj/transition.ts'),
        ]);
        const measuredPhase = await run(`(${renderDjPhaseFixtures.toString()})(${deckModule}.AudioDeck, ${beatgridModule}.planDjPhaseAlignment)`);
        assert.equal(measuredPhase.length, 2);
        for (const report of measuredPhase) {
            assert.equal(report.beats, 128);
            assert.ok(report.maxDeviationMs <= 10, JSON.stringify(report));
        }
        const transitionPcm = await run(`(${renderDjTransitionFixture.toString()})(${transitionModule})`);
        assert.equal(transitionPcm.duration, 16, 'eight bars at 120 BPM');
        const tolerance = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.002, `received ${actual}, expected ${expected}`);
        for (const [actual, expected] of [
            [transitionPcm.finished.start, [0.5, 0]],
            [transitionPcm.finished.middle, [0.5 * Math.SQRT1_2, 0.5 * Math.SQRT1_2]],
            [transitionPcm.finished.after, [0, 0.5]],
            [transitionPcm.cancelled.after, [0.5 * Math.SQRT1_2, 0.5 * Math.SQRT1_2]],
        ]) actual.forEach((value, i) => tolerance(value, expected[i]));
        assert.equal(providerAttempts, 0, 'The DJ audio scenario must not request model routes.');
        const report = {
            ok: true, route: '/dj', waveformCount: 2, measuredDeckAPeakDbfs: signal, measuredDeckBPeakDbfs: signalB,
            thirdPartyRequestsBlocked: true, capturedFrames: cueSheet.frames, measuredPhase,
            recordedPhrase: {
                bars: 8, fadeSeconds: phraseFadeSeconds, capturedFrames: phraseCue.frames, sampleRate: phraseCue.sampleRate,
                estimatedFadeStartSeconds: end.offsetSeconds - phraseFadeSeconds,
                middleCueSeconds: middle.offsetSeconds, deckBOnlyCueSeconds: end.offsetSeconds,
            },
            cueControl: { frames: cueControlFrames, sampleRate: cueControlRate, peakPcm16: cueControlPeak, device: 'emulated' },
            cueDeviceLoss: { device: 'emulated', oldStream: 'ended', recorderContinued: true, reselectionAndConfirmationRequired: true },
            recordingSourceGuard: guardReport, libraryRemoval: removalReport,
            localMp3Picker: { loadedDeck: 'B', matchedDecodedWaveform: true, playbackStarted: false, recordPermissionGranted: false },
            rejectedImportsDuringTake: ['truncated WAV', '50 MiB + 1 byte'],
            physicalHeadphonesVerified: false, musicalDownbeatsVerified: false,
            estimatedFixtureBpm: Number(estimate), mixIncludesStrudelAndFile: true, patternSignal, nonDjOutputExcluded: true, cuePcmPeak, transitionPcm,
        };
        let listeningDirectory;
        if (saveListening) {
            const repo = await realpath(fileURLToPath(new URL('..', import.meta.url)));
            const scratch = join(repo, 'scratch');
            await mkdir(scratch, { recursive: true });
            assert.equal(await realpath(scratch), scratch, 'Listening artifacts require a local scratch directory');
            listeningDirectory = await mkdtemp(join(scratch, 'studio-dj-listening-'));
            await Promise.all([
                writeFile(join(listeningDirectory, 'demo-mix.wav'), phraseWav, { flag: 'wx' }),
                writeFile(join(listeningDirectory, 'demo-cue-sheet.json'), JSON.stringify(phraseCue, null, 2) + '\n', { flag: 'wx' }),
                writeFile(join(listeningDirectory, 'cue-only-master.wav'), cueControlWav, { flag: 'wx' }),
                writeFile(join(listeningDirectory, 'measurements.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }),
            ]);
        }
        process.stdout.write(JSON.stringify({ ...report, ...(listeningDirectory ? { listeningDirectory } : {}) }) + '\n');
    } finally {
        cdp.close();
    }
} finally {
    if (browser.exitCode === null) {
        const closed = new Promise(resolve => browser.once('exit', resolve));
        browser.kill();
        await Promise.race([closed, delay(2000)]);
    }
    if (dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith('aether-dj-browser-')) {
        await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
    }
}

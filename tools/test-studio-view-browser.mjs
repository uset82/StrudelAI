import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// Runs before hydration in a dedicated browser profile. Observe user-facing capabilities,
// not React internals; a navigation never needs a device, even during the initial mount.
export function observeViewActivity() {
    const calls = { contexts: 0, resumes: 0, bufferStarts: 0, mediaPlay: 0, mic: 0, neuralWorkers: 0 };
    window.qaViewActivity = calls;
    const observeConstructor = (Native, onCreate) => new Proxy(Native, {
        construct(target, args, newTarget) {
            onCreate(args);
            return Reflect.construct(target, args, newTarget);
        },
    });
    const NativeAudio = window.AudioContext;
    window.AudioContext = observeConstructor(NativeAudio, () => {
        calls.contexts++;
        window.qaFirstContext ??= location.hash;
    });
    if (window.webkitAudioContext === NativeAudio) window.webkitAudioContext = window.AudioContext;
    const resume = NativeAudio.prototype.resume;
    NativeAudio.prototype.resume = function (...args) { calls.resumes++; return resume.apply(this, args); };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.context instanceof NativeAudio) calls.bufferStarts++;
        return start.apply(this, args);
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) { calls.mediaPlay++; return play.apply(this, args); };
    const workers = new WeakSet();
    const NativeWorker = window.Worker;
    const post = NativeWorker.prototype.postMessage;
    window.Worker = observeConstructor(NativeWorker, args => {
        if (/ssnn[._-]worker/i.test(String(args[0]))) calls.neuralWorkers++;
    });
    NativeWorker.prototype.postMessage = function (message, ...args) {
        // Bundled worker filenames need not contain the module name.
        if (!workers.has(this) && message?.type === 'INIT' && typeof message.data?.state?.isEnabled === 'boolean') {
            workers.add(this);
            calls.neuralWorkers++;
        }
        return post.call(this, message, ...args);
    };
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: () => { calls.mic++; return Promise.reject(new DOMException('No device in navigation QA', 'NotAllowedError')); },
    });
}

export async function checkViewLinks({ app, evaluate, click, send, waitFor }) {
    const labels = { hub: 'Hub', code: 'Code', arrange: 'Arrange', garden: 'Garden', dj: 'DJ', ssnn: 'SSNN', voice: 'Voice' };
    const buttons = `Array.from(document.querySelectorAll('nav[aria-label="Studio workspaces"] button')).filter(el => el.getClientRects().length)`;
    const selected = `${buttons}.filter(el => el.getAttribute('aria-pressed') === 'true').map(el => el.textContent.trim()).join(',')`;
    const expectView = async (view, hash = '#studio=' + view) => {
        await waitFor(() => evaluate(`(${selected}) === ${JSON.stringify(labels[view])} && location.hash === ${JSON.stringify(hash)}`), 'selected ' + view + ' at ' + hash);
        assert.equal(await evaluate('location.origin + location.pathname + location.search'), app.origin + app.pathname + app.search);
    };
    const chat = `Array.from(document.querySelectorAll('input[aria-label="Chat command input"]')).find(el => el.getClientRects().length)`;
    const enter = async text => {
        await click(chat);
        await send('Input.insertText', { text });
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    const changeFragment = hash => evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await expectView('ssnn');
    await waitFor(() => evaluate('Boolean(document.querySelector(\'[aria-label="Run SSNN"]\')?.getClientRects().length)'), 'SSNN is available but stopped');
    const documentId = await evaluate('window.qaViewDocument = crypto.randomUUID()');
    for (const view of ['voice', 'garden', 'arrange', 'code', 'dj', 'hub']) {
        await changeFragment('#studio=' + view);
        await expectView(view);
    }
    await evaluate('history.back()');
    await expectView('dj');
    await evaluate('history.forward()');
    await expectView('hub');

    // A tab click keeps a subsequently copied URL in sync with the active workspace.
    await click(`${buttons}.find(el => el.textContent.trim() === 'Code')`);
    await expectView('code');
    await enter('/view dj');
    await expectView('dj');
    await enter('/view nowhere');
    await waitFor(() => evaluate(`document.body.innerText.includes('Choose a workspace: hub, code, arrange, garden, dj, ssnn, voice.')`), 'local guidance for unknown workspace');
    await expectView('dj');
    await changeFragment('#studio=voice&perform=play');
    await delay(250);
    await expectView('dj', '#studio=voice&perform=play');
    assert.equal(await evaluate('window.qaViewDocument'), documentId, 'Opening workspaces must preserve this Studio document.');
    assert.deepEqual(await evaluate('window.qaViewActivity'), { contexts: 0, resumes: 0, bufferStarts: 0, mediaPlay: 0, mic: 0, neuralWorkers: 0 },
        JSON.stringify(await evaluate('window.qaFirstContext ?? null')));
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-studio-main-transport="playing"]') || window.__strudelScheduler__?.started)`), false);

    // Positive control: owner-triggered Voice audition still works with the lazy runtime.
    await changeFragment('#studio=voice');
    await expectView('voice');
    const rain = "Array.from(document.querySelectorAll('button')).find(el => el.getClientRects().length && el.textContent.trim().endsWith('Rain'))";
    await click(rain);
    await waitFor(() => evaluate('window.qaViewActivity.bufferStarts > 0'), 'owner gesture starts real-time Voice ambience');
    await click(rain);
}

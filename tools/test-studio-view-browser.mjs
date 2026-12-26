import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Runs before hydration in a dedicated browser profile. Observe user-facing capabilities,
// not React internals; a navigation never needs a device, even during the initial mount.
export function observeViewActivity() {
    const calls = { contexts: 0, resumes: 0, bufferStarts: 0, mediaPlay: 0, mic: 0, workers: 0, neuralWorkers: 0 };
    window.qaViewActivity = calls;
    const observeConstructor = (Native, onCreate) => new Proxy(Native, {
        construct(target, args, newTarget) {
            onCreate(args);
            return Reflect.construct(target, args, newTarget);
        },
    });
    const NativeAudio = window.AudioContext;
    window.qaStudioToneStarts = 0;
    const toneStart = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
        if (this.context instanceof NativeAudio) window.qaStudioToneStarts++;
        return toneStart.apply(this, args);
    };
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
        calls.workers++;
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
    const selected = `document.querySelector('nav[data-ssnn-menus] > [aria-current="page"]')?.textContent.trim()
        || ${buttons}.filter(el => el.getAttribute('aria-pressed') === 'true').map(el => el.textContent.trim()).join(',')`;
    const expectView = async (view, hash = '#studio=' + view) => {
        await waitFor(() => evaluate(`(${selected}) === ${JSON.stringify(labels[view])} && location.hash === ${JSON.stringify(hash)}`), 'selected ' + view + ' at ' + hash);
        assert.equal(await evaluate('location.origin + location.pathname + location.search'), app.origin + app.pathname + app.search);
    };
    const chat = `Array.from(document.querySelectorAll('[aria-label="Chat command input"]')).find(el => el.getClientRects().length)`;
    const enter = async text => {
        await click(chat);
        await send('Input.insertText', { text });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    const changeFragment = hash => evaluate(`location.hash = ${JSON.stringify(hash)}`);
    const key = async (key, code, windowsVirtualKeyCode, text, modifiers = 0) => {
        const event = { key, code, windowsVirtualKeyCode, modifiers };
        await send('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text } : {}) });
        await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
    };
    const viewport = (width, height, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    const editor = 'document.getElementById("strudel-code-editor")';
    const codeTool = label => `[...document.querySelectorAll('.wb-code [aria-label="Code workspace views"] button')].find(el => el.textContent.trim() === ${JSON.stringify(label)} && el.getClientRects().length)`;
    const expectCodeEditor = async () => {
        await waitFor(() => evaluate(`(() => {
            const field = ${editor}, scroll = field?.closest('.studio-scrollbar');
            if (!field || field.disabled || field.readOnly || !scroll) return false;
            const rect = scroll.getBoundingClientRect();
            return rect.width > 100 && rect.height >= 96 && rect.left < innerWidth && rect.top < innerHeight &&
                field.value.split(String.fromCharCode(10)).some(line => !line.trimStart().startsWith('//') && /(?:note|sound|s|n)[(]/.test(line)) &&
                [(${codeTool('Code editor')}), (${codeTool('Living Code')})]
                    .some(button => button?.getAttribute('aria-pressed') === 'true');
        })()`), 'visible editable Strudel source containing a playable starting pattern');
    };
    const mode = () => evaluate('document.querySelector("header[data-transport-mode]")?.dataset.transportMode');
    const button = name => `Array.from(document.querySelectorAll('button')).find(el => el.getAttribute('aria-label') === ${JSON.stringify(name)} && el.getClientRects().length)`;
    const hint = () => evaluate('document.querySelector(".wb-hint")?.textContent.trim()');
    const idle = { contexts:0, resumes:0, bufferStarts:0, mediaPlay:0, mic:0, workers:0, neuralWorkers:0 };
    const intro = 'document.querySelector(\'[data-testid="studio-presentation"]\')';
    const readyAt = async (url, condition, description) => {
        // A fragment-only visit needs a reload to reset the cold-audio counters.
        // Keep the page on the app's origin so the request interceptor stays attached.
        const previousLoad = await evaluate('performance.timeOrigin');
        const navigation = await send('Page.navigate', { url });
        assert.equal(navigation.errorText, undefined, description);
        const atTargetUrl = `location.href === ${JSON.stringify(url)}`;
        if (!navigation.loaderId) {
            await waitFor(() => evaluate(atTargetUrl), 'the new fragment before reloading');
            await send('Page.reload');
        }
        await waitFor(() => evaluate(`performance.timeOrigin !== ${previousLoad}
            && ${atTargetUrl} && (${condition})`), description, 60000);
    };
    const checkHome = async () => {
        const root = new URL('/', app).href;
        const requestField = `${intro}?.querySelector('#home-music-request')`;
        const homeReady = `Boolean(${requestField}?.getClientRects().length)`;
        const action = name => `[...document.querySelectorAll('button')].find(el => {
            if (!el.getClientRects().length) return false;
            const copy = el.cloneNode(true);
            copy.querySelectorAll('[aria-hidden=true]').forEach(child => child.remove());
            return (el.getAttribute('aria-label') || copy.textContent.trim()) === ${JSON.stringify(name)};
        })`;
        const active = view => `(${selected}) === ${JSON.stringify(labels[view])} && !${intro}`;
        const write = async (locator, source) => {
            await evaluate(`(${locator}).focus(); (${locator}).select()`);
            if (locator === editor) {
                // Manual typing in the full editor legitimately schedules a completion.
                // Stub only this exact fixture so the cold-navigation provider guard still
                // observes every unsolicited request.
                await evaluate(`(() => {
                    const fetch = window.fetch.bind(window);
                    window.fetch = async (input, init) => {
                        const url = new URL(input instanceof Request ? input.url : input, location.href);
                        if (url.pathname === '/api/complete' && init?.body && JSON.parse(init.body).code === ${JSON.stringify(source)})
                            return Response.json({completion:''});
                        return fetch(input, init);
                    };
                })()`);
            }
            await send('Input.insertText', { text: source });
            await waitFor(() => evaluate(`(${locator}).value === ${JSON.stringify(source)}`), 'field preserves keyboard input');
        };
        const workspace = '// Workspace take  \nnote("e2*4")\n    .s("triangle")\n\n    .gain(0.12)\n';
        const incoming = '// Incoming take  \nnote("a3*4")\n\n    .s("sine").gain(0.15)  \n';
        const edit = '// Edited take  \nnote("c4 e4 g4")\n\n  .s("sine").gain(0.16)\n';
        const readDraft = async (label, value) => {
            await click(action(label));
            await waitFor(() => evaluate(`(${editor}).value === ${JSON.stringify(value)}`), label + ' preserves exact source');
        };
        const evidenceDir = process.env.STRUDEL_QA_EVIDENCE_DIR;
        const capture = async name => {
            if (!evidenceDir) return;
            await mkdir(evidenceDir, { recursive:true });
            const { data } = await send('Page.captureScreenshot', { format:'png' });
            await writeFile(join(evidenceDir, name + '.png'), Buffer.from(data,'base64'));
        };
        // The parent harness blocks every external model route. Simulate only the server's
        // public responses here so this check exercises the real submit, playback and handoff.
        const answer = async (prompt, reply) => {
            await evaluate(`(() => {
                const fetch = window.fetch.bind(window);
                window.qaHomeRequests = [];
                window.fetch = async (input, init) => {
                    const url = new URL(input instanceof Request ? input.url : input, location.href);
                    if (url.pathname !== '/api/agent') return fetch(input, init);
                    const body = init?.body ? JSON.parse(init.body) : await input.clone().json();
                    window.qaHomeRequests.push(body.prompt);
                    return Response.json(${JSON.stringify(reply)});
                };
            })()`);
            await write(requestField, prompt);
            const soundStarts = await evaluate('window.qaStudioToneStarts + window.qaViewActivity.bufferStarts');
            await click(action('Send'));
            await waitFor(() => evaluate(`Boolean((${action('See code')}) && !(${action('See code')}).disabled)`),
                'generated music has an enabled See code action');
            assert.deepEqual(await evaluate('window.qaHomeRequests'), [prompt], 'one user submission sends one request');
            await waitFor(() => evaluate(`window.qaStudioToneStarts + window.qaViewActivity.bufferStarts > ${soundStarts}`),
                'Generate Music starts the new Home take', 30000);
        };
        await viewport(1440, 900);
        for (const param of ['room', 'roomId']) {
            // Each deep-link case and the bare-root case must represent an actual first visit.
            await send('Storage.clearDataForOrigin', { origin: app.origin, storageTypes: 'local_storage' });
            const url = new URL(root);
            url.searchParams.set(param, 'qa-direct-' + param);
            await readyAt(url.href, active('arrange'), 'first-visit ' + param + ' link opens the studio directly');
            assert.deepEqual(await evaluate('window.qaViewActivity'), idle);
        }
        await send('Storage.clearDataForOrigin', { origin: app.origin, storageTypes: 'local_storage' });
        await readyAt(root, homeReady, 'first bare visit opens the music request field');
        assert.deepEqual(await evaluate('window.qaViewActivity'), idle, 'Home opens silently');
        await capture('home-desktop-empty');
        await click(action('Open Studio'));
        await waitFor(() => evaluate(active('arrange')), 'Open Studio opens the Playlist');
        await evaluate('history.back()');
        await waitFor(() => evaluate(homeReady), 'Back from Arrangement returns Home');
        await evaluate('history.forward()');
        await waitFor(() => evaluate(active('arrange')), 'Forward reopens Arrangement');
        const firstClip = 'document.querySelector("[data-clip-id]:not(.is-muted)")';
        const manualClip = await evaluate(firstClip + '.dataset.clipId');
        await click(firstClip + '.querySelector(".playlist-clip-options")');
        await click(action('Mute clip'));
        const manualEdit = `document.querySelector('[data-clip-id="${manualClip}"]')?.classList.contains('is-muted')`;
        await waitFor(() => evaluate(manualEdit), 'user muted a Playlist clip');
        await click(`${buttons}.find(el => el.textContent.trim() === 'Code')`);
        await expectCodeEditor();
        await write(editor, workspace);
        await click(action('Home'));
        await waitFor(() => evaluate(homeReady), 'visible Home action reopens the chat');
        await answer('Write a quiet arpeggio for my track', {type:'code', thought:'A quiet arpeggio.', code:incoming});
        assert.equal(await evaluate(`${intro}.querySelector('[aria-label="Music result"] pre')?.textContent`), incoming,
            'music result exposes exact generated source');
        await capture('home-desktop-result');
        await click(action('See code'));
        await waitFor(() => evaluate(`Boolean(document.querySelector('[data-testid="studio-presentation"] [data-testid="turntable-oled"] .cm-content'))`),
            'See code keeps the source editor on the Home deck');
        await click(action('Open in Studio'));
        await waitFor(() => evaluate(`(${active('code')}) && location.hash === '#studio=code' && ${editor}?.value === ${JSON.stringify(incoming)}`),
            'Open in Studio opens the exact incoming source in the full editor');
        await readDraft('Workspace draft', workspace);
        await readDraft('Incoming draft', incoming);
        await click(`${buttons}.find(el => el.textContent.trim() === 'Arrange')`);
        await waitFor(() => evaluate(`(${active('arrange')}) && ${manualEdit}`), 'manual clip edit survived Home generation and See code');
        await click(`${buttons}.find(el => el.textContent.trim() === 'Code')`);
        await waitFor(() => evaluate(`${editor}?.value === ${JSON.stringify(incoming)}`), 'Code retained its selected incoming draft');
        await write(editor, edit);
        await capture('code-two-drafts');
        await click(action('Run mix'));
        await waitFor(() => evaluate('window.qaStudioToneStarts + window.qaViewActivity.bufferStarts > 0'), 'running an edited mix produces audio', 30000);

        await readyAt(root, homeReady, 'returning directly to the bare site reopens Home');
        await viewport(390,844,true);
        await waitFor(() => evaluate('innerWidth === 390 && innerHeight === 844'), 'phone Home viewport');
        await capture('home-phone-empty');
        const prompt = 'Make a quiet 96 BPM boom-bap beat';
        await answer(prompt, {type:'update_tracks', thought:'Made with the built-in generator.', bpm:96, variationAvailable:false,
            tracks:{drums:'s("bd sd").gain(0.2)', bass:'note("c2").s("sine").gain(0.2)', melody:'', voice:'', fx:''}});
        await waitFor(() => evaluate(`${intro}.querySelector('[aria-label="Music result"]')?.innerText.includes("Made with the built-in generator.")`),
            'fallback notice beside the playable result');
        assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Home fits phone width');
        await capture('home-phone-local-result');
        await click(action('Stop'));
        await waitFor(() => evaluate(`(${action('Stop')})?.disabled === true`), 'Home playback stops');
        assert.deepEqual(await evaluate('window.qaHomeRequests'), [prompt], 'playback never requests another model generation');
        await readyAt(root + '#studio=code', active('code'), 'explicit Code link reopens the drafts');
        await readDraft('Workspace draft', workspace);
        await readDraft('Incoming draft', edit);
        const priorLoad = await evaluate('performance.timeOrigin');
        await send('Page.reload');
        await waitFor(() => evaluate(`performance.timeOrigin !== ${priorLoad} && (${active('code')}) && ${editor}?.value === ${JSON.stringify(edit)}`),
            'refresh restores the chosen Code draft');
        await readDraft('Workspace draft', workspace);
        assert.deepEqual(await evaluate('window.qaViewActivity'), idle, 'restoring both drafts never starts audio');
        await readyAt(root + '?room=qa-other-drafts#studio=code', active('code'), 'a different room opens in Code');
        await click(codeTool('Code editor'));
        await expectCodeEditor();
        assert.ok(await evaluate(`![${JSON.stringify(workspace)}, ${JSON.stringify(edit)}].includes((${editor}).value)`),
            'private drafts do not enter a different room');
        assert.equal(await evaluate(`Boolean((${action('Incoming draft')}))`), false, 'other room has no incoming draft tab');
        assert.deepEqual(await evaluate('window.qaViewActivity'), idle);
        await viewport(1440,900);
        const rackRoom = new URL(root);
        rackRoom.searchParams.set('room','qa-home-apply-' + process.pid);
        rackRoom.hash = '#studio=arrange';
        await readyAt(rackRoom.href, active('arrange'), 'new room opens its own Playlist');
        const initialClips = await evaluate(`[...document.querySelectorAll('[data-clip-id]')].map(el => el.dataset.clipId)`);
        await click(action('Add track'));
        await click(`[...document.querySelectorAll('[aria-label="Track type"] button')].find(el => el.textContent.trim() === 'Synth')`);
        await click(action('Add clip'));
        const manualId = await waitFor(() => evaluate(`[...document.querySelectorAll('[data-clip-id]')].map(el=>el.dataset.clipId).find(id=>!${JSON.stringify(initialClips)}.includes(id))`), 'manual Playlist clip added');
        await click(action('Home'));
        await waitFor(() => evaluate(`(${homeReady}) && location.hash === '#home' && location.search === ${JSON.stringify(rackRoom.search)}`), 'Home retains room identity');
        await answer('Make a round bass and kick at 96 BPM', {type:'update_tracks', bpm:96, thought:'Round bass and a kick.',
            tracks:{drums:'s("bd*4").gain(0.2)', bass:'note("c2 f2").s("sine").gain(0.25)', melody:'', voice:'', fx:''}});
        const resultSource = await evaluate(`${intro}.querySelector('[aria-label="Music result"] pre').textContent`);
        await click(action('Open in Studio'));
        await waitFor(() => evaluate(`(${active('code')}) && ${editor}?.value === ${JSON.stringify(resultSource)}`), 'the generated tracks open exactly in Code');
        await click(`document.querySelector('summary[aria-label="Studio IDE pairing and mixer drafts"]')`);
        await click(action('Review tracks in rack'));
        await waitFor(() => evaluate(`(${codeTool('Channel rack')})?.getAttribute('aria-pressed') === 'true' && Boolean((${action('Apply all tracks')}))`),
            'generated source becomes a rack draft for review');
        await capture('code-generated-rack-review');
        await click(action('Apply all tracks'));
        await waitFor(() => evaluate(`!(${action('Apply all tracks')})`), 'applying consumes the rack draft');
        await click(`${buttons}.find(el => el.textContent.trim() === 'Arrange')`);
        const manualRemains = `Boolean(document.querySelector('[data-clip-id="${manualId}"]'))`;
        await waitFor(() => evaluate(`(${active('arrange')}) && ${manualRemains}`), 'manual clip still present after generation, review and application');
        assert.deepEqual(await evaluate('window.qaViewActivity'), idle, 'preparing, reviewing and applying tracks stays silent');
        await click(action('Sync session to Playlist'));
        await waitFor(() => evaluate(`!${manualRemains} && Boolean(document.querySelector('[data-lane-row="lane-bass"] [data-clip-id]'))`), 'only explicit sync replaces manual clip with live tracks');
        await capture('arrange-explicit-sync');
        console.log('Chromium Home: fresh/return/history, silent generation, explicit playback, exact source and persistent room drafts, phone fallback UI, rack review/apply and explicit Playlist sync passed with fixture agent responses.');
    };
    const assertEditorOwnsKeys = async locator => {
        const swallowed = await evaluate(`(() => {
            const target = (${locator});
            const shortcuts = [[' ', 'Space'], ['l', 'KeyL'], ['F5','F5'], ['F6','F6'], ['F8','F8'], ['F9','F9'],
                ['z', 'KeyZ', {ctrlKey:true}], ['z', 'KeyZ', {metaKey:true}]];
            return shortcuts.filter(([key, code, mods]) => !target.dispatchEvent(new KeyboardEvent('keydown', {
                key, code, ...mods, bubbles:true, cancelable:true
            }))).map(([key]) => key);
        })()`);
        assert.deepEqual(swallowed, [], 'The shell must leave DAW shortcuts to the focused editor');
    };
    await checkHome();
    await viewport(1440,900);
    for (const entry of [...Object.keys(labels), '/dj']) {
        const url = new URL(app.href);
        url.searchParams.set('cold-entry', entry);
        url.hash = entry === '/dj' ? '' : '#studio=' + entry;
        if (entry === '/dj') url.pathname = '/dj';
        await send('Page.navigate', { url: url.href });
        const ready = entry === '/dj' ? 'document.querySelector(".dj-standalone")?.innerText.includes("Deck A")' :
            '(' + selected + ') === ' + JSON.stringify(labels[entry]);
        await waitFor(() => evaluate(`location.href === ${JSON.stringify(url.href)} && (${ready})`), 'cold ' + entry, 30000);
        if (entry === 'code') await expectCodeEditor();
        await delay(300);
        assert.deepEqual(await evaluate('window.qaViewActivity'), idle, 'cold start of ' + entry + ' stays quiet');
    }
    await send('Page.navigate', { url: app.href });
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
    await changeFragment('');
    await expectView('arrange', '');
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-clip-id]')).some(clip => clip.getClientRects().length)`), true,
        'A direct studio room link without a workspace opens a populated Playlist.');

    const checkDesktopHeader = async (width, height) => {
        await viewport(width, height);
        await waitFor(() => evaluate(`innerWidth === ${width} && innerHeight === ${height}`), 'desktop layout');
        const headerInfo = await evaluate(`(() => {
        const header = document.querySelector('header[data-transport-mode]');
        const visible = el => el.getClientRects().length && el.getBoundingClientRect().width > 0
            && getComputedStyle(el).clipPath !== 'inset(50%)';
        const controls = [...header.querySelectorAll('button,input,canvas,.wb-lcd,.wb-hint')].filter(visible);
        const tempo = [...document.querySelectorAll('input[type=number]')].filter(el => visible(el) && /tempo|bpm/i.test(el.getAttribute('aria-label') || ''));
        const clipped = controls.filter(el => {
            const box = el.getBoundingClientRect(), head = header.getBoundingClientRect();
            return box.left < -1 || box.right > innerWidth + 1 || box.top < head.top - 1 || box.bottom > head.bottom + 1;
        });
        const clickable = controls.filter(el => el.matches('button,input'));
        const obscured = clickable.filter(el => {
            const box = el.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width/2, box.top + box.height/2);
            return !hit || !(el === hit || el.contains(hit));
        });
        const boxes = [...header.children].filter(el => visible(el) && getComputedStyle(el).position !== 'absolute')
            .map(el => el.getBoundingClientRect()).filter(box => box.height > 0);
        const center = header.getBoundingClientRect().top + header.clientHeight/2;
        const meter = header.querySelector('[role="img"][aria-label="Master stereo level"]');
        const channels = [...(meter?.querySelectorAll('span[aria-hidden="true"]') ?? [])];
        const segments = channels.map(channel => [...channel.querySelectorAll('i')]);
        const idleMeter = segments.length === 2
            && segments.every(row => row.length === 12 && row.every(segment => segment.dataset.on !== 'true'));
        return { tempos: tempo.length, headerTempo: header.contains(tempo[0]), controls: controls.length,
            oneRow: boxes.every((box,i) => box.top < center && box.bottom > center && (!i || box.left >= boxes[i-1].right - 1)),
            meterVisible: Boolean(meter && visible(meter)), idleMeter,
            clipped: clipped.map(el => el.outerHTML.slice(0,100)), obscured: obscured.map(el => el.getAttribute('aria-label') || el.textContent) };
    })()`);
        assert.equal(headerInfo.tempos, 1);
        assert.ok(headerInfo.headerTempo && headerInfo.controls >= 7 && headerInfo.oneRow, 'Single toolbar row at ' + width);
        assert.deepEqual(headerInfo.clipped, []);
        assert.deepEqual(headerInfo.obscured, [], 'Each transport control receives pointer input at ' + width);
        assert.equal(headerInfo.meterVisible, width > 1299, 'The desktop stereo meter is shown when the header has room');
        assert.ok(headerInfo.idleMeter, 'The two stereo meter rows remain unlit while idle');
    };
    await checkDesktopHeader(1440,900);
    await checkDesktopHeader(1280,720);

    const play = 'document.querySelector("header button[data-shortcut=Space]")';
    const playHint = await evaluate(play + '.dataset.hint');
    assert.ok(playHint);
    const center = await evaluate(`(() => {const r = ${play}.getBoundingClientRect(); return { x:r.left+r.width/2, y:r.top+r.height/2 };})()`);
    await send('Input.dispatchMouseEvent', { type:'mouseMoved', ...center });
    await waitFor(async () => (await hint())?.includes(playHint) && (await hint()).includes('Space'), 'Play hover hint and keyboard shortcut');
    await send('Input.dispatchMouseEvent', { type:'mouseMoved', x:4, y:705 });
    const stop = button('Stop');
    const stopHint = await evaluate(stop + '.dataset.hint');
    assert.ok(stopHint && stopHint !== playHint);
    await evaluate(stop + '.focus()');
    await waitFor(async () => (await hint())?.includes(stopHint), 'Stop keyboard focus hint');

    const previousMode = await mode();
    assert.ok(['SONG','PAT'].includes(previousMode));
    const mixerTitle = () => evaluate(`Array.from(document.querySelectorAll('.playlist-mix-heading, .wb-mixer-mode-title')).find(el => el.getClientRects().length)?.textContent.trim()`);
    assert.equal(await mixerTitle(), previousMode === 'SONG' ? 'Playlist Mixer · SONG' : 'Channel Mixer · PAT');
    await key('L','KeyL',76,undefined,8);
    assert.notEqual(await mode(), previousMode, 'Uppercase L works with Shift.');
    assert.equal(await mixerTitle(), previousMode === 'SONG' ? 'Channel Mixer · PAT' : 'Playlist Mixer · SONG');
    await key('l','KeyL',76);
    assert.equal(await mode(), previousMode, 'Lowercase L toggles the mode back.');
    for (const modifier of [1,2,4]) {
        await key('l','KeyL',76,undefined,modifier);
        assert.equal(await mode(), previousMode, 'Alt, Control and Meta chords preserve the mode.');
    }
    await key('F6','F6',117);
    await expectView('code');
    await expectCodeEditor();
    const codeMode = await mode();
    const divider = 'document.querySelector(".wb-chat-divider")';
    const composerInChat = 'document.querySelector(".wb-assistant")?.contains(' + chat + ')';
    assert.equal(await evaluate(composerInChat), true, 'Code opens with its composer inside the transcript panel');
    // Exercise the real keyboard binding without requesting a physical microphone.
    await evaluate(`window.qaDictation = { starts:0, stops:0, original:Object.getOwnPropertyDescriptor(window,'SpeechRecognition') };
        Object.defineProperty(window, 'SpeechRecognition', { configurable:true, value:class {
            start() { window.qaDictation.starts++; this.onresult?.({results:[[{ transcript:'play a walking bass' }]]}); }
            stop() { window.qaDictation.stops++; this.onend?.(); }
            abort() { this.onend?.(); }
        }}); void 0`);
    await evaluate(button('Start voice input') + '.focus()');
    await key(' ','Space',32);
    assert.deepEqual(await evaluate('[window.qaDictation.starts,window.qaDictation.stops]'), [1,1], 'Space press and release controls dictation');
    assert.equal(await evaluate(chat + '.value'), 'play a walking bass', 'The dictated prompt remains editable');
    assert.equal(await evaluate('document.querySelector("header[data-studio-transport-armed]").dataset.studioTransportArmed'), 'false', 'Dictation never starts transport');
    assert.deepEqual(await evaluate('window.qaViewActivity'), idle, 'Keyboard dictation does not unlock audio');
    await evaluate('if(window.qaDictation.original) Object.defineProperty(window,"SpeechRecognition",window.qaDictation.original); else delete window.SpeechRecognition; void 0;');
    await evaluate(chat + '.focus();' + chat + '.select()');
    await key('Backspace','Backspace',8);
    const originalWidth = await evaluate('document.querySelector(".wb-assistant").getBoundingClientRect().width');
    await evaluate(divider + '.focus()');
    await key('ArrowLeft','ArrowLeft',37);
    assert.equal(await evaluate('document.querySelector(".wb-assistant").getBoundingClientRect().width'), Math.round(originalWidth + 24));
    await key('ArrowRight','ArrowRight',39);
    await click(codeTool('Channel rack'));
    const rackMute = button('Toggle Bass rack mute');
    const muted = () => evaluate(rackMute + '.getAttribute("aria-pressed")');
    const initialMute = await muted();
    await click(rackMute);
    await waitFor(async () => await muted() !== initialMute, 'rack mute edits live bass');
    await key('z','KeyZ',90,undefined,2);
    await waitFor(async () => await muted() === initialMute, 'undo rack mute through the shell');
    await click(codeTool('Code editor'));
    await expectCodeEditor();
    await evaluate(editor + '.focus()');
    await assertEditorOwnsKeys(editor);
    await key('l','KeyL',76);
    await key(' ','Space',32);
    await key('F8','F8',119);
    assert.equal(await mode(), codeMode);
    assert.ok(await evaluate('document.activeElement.id === "strudel-code-editor"'));
    await evaluate('document.activeElement.blur()');
    await key('F5','F5',116);
    await expectView('arrange');
    assert.equal(await mode(), codeMode, 'Changing workspaces preserves the selected transport.');
    const browser = button('Project browser');
    const previousBrowser = await evaluate(browser + '.getAttribute("aria-pressed")');
    await key('F8','F8',119);
    assert.notEqual(await evaluate(browser + '.getAttribute("aria-pressed")'), previousBrowser);
    await key('F8','F8',119);
    assert.equal(await evaluate(browser + '.getAttribute("aria-pressed")'), previousBrowser);
    const mixer = button('Mixer');
    const previousMixer = await evaluate(mixer + '.getAttribute("aria-pressed")');
    await key('F9','F9',120);
    assert.notEqual(await evaluate(mixer + '.getAttribute("aria-pressed")'), previousMixer);
    await key('F9','F9',120);
    assert.equal(await evaluate(mixer + '.getAttribute("aria-pressed")'), previousMixer);
    await click(chat);
    await assertEditorOwnsKeys(chat);
    await key('l','KeyL',76,'l');
    await key(' ','Space',32,' ');
    assert.equal(await evaluate(chat + '.value'), 'l ');
    assert.equal(await mode(), codeMode, 'Typing L in the prompt must preserve transport mode.');
    // The draft belongs to the musician and follows the composer between the strip and chat.
    const clearChat = async () => {
        try {
            await click(chat);
        } catch (error) {
            const field = await evaluate(`(() => {
                const el = ${chat}, r = el?.getBoundingClientRect();
                return r && { rect:r.toJSON(), hit:document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)?.outerHTML.slice(0,120),
                    parent:el.parentElement?.className, disabled:el.disabled };
            })()`);
            throw new Error('Chat composer is unreachable after closing the phone drawer: ' + JSON.stringify(field), {cause:error});
        }
        await evaluate(chat + '.select()');
        await key('Backspace','Backspace',8);
    };

    await viewport(390, 844, true);
    await waitFor(() => evaluate('innerWidth === 390 && innerHeight === 844 && !document.querySelector(".wb-browser")'), 'phone layout');
    for (const [name, dialogName] of [['Project browser','Project browser'], ['Mixer','Mixer'], ['Studio assistant','Studio assistant']]) {
        const trigger = button(name);
        const dialog = `document.querySelector('[role=dialog][aria-modal=true][aria-label="${dialogName}"]')`;
        const targetSize = await evaluate(`(() => {const b = (${trigger}).getBoundingClientRect(); return [b.width,b.height];})()`);
        assert.ok(targetSize.every(size => size >= 44), name + ' needs a 44px touch target');
        await click(trigger);
        await waitFor(() => evaluate(`Boolean(${dialog}?.contains(document.activeElement))`), dialogName + ' receives focus');
        if (name === 'Studio assistant') {
            assert.equal(await evaluate(chat + '.value'), 'l ', 'Opening chat retains unsent text');
            assert.ok(await evaluate(`(${dialog}).contains(${chat}) && (${dialog}).querySelector('[aria-label="Start voice input"]').getClientRects().length`));
        }
        await waitFor(() => evaluate(`(() => {
            const b = ${dialog}.getBoundingClientRect();
            return b.left >= -1 && b.right <= 391 && b.top >= -1 && b.bottom <= 845;
        })()`), dialogName + ' fits the phone after opening');
        const undersized = await evaluate(`(() => {
            const drawer = ${dialog};
            for (const detail of drawer.querySelectorAll('details')) detail.open = true;
            return [...drawer.querySelectorAll('button:not(:disabled), input:not(:disabled), select, summary, textarea')]
                .filter(el => el.getClientRects().length)
                .filter(el => { const r = el.getBoundingClientRect(); return r.width < 44 || r.height < 44; })
                .map(el => el.getAttribute('aria-label') || el.textContent.trim() || el.tagName);
        })()`);
        assert.deepEqual(undersized, [], dialogName + ' controls need 44px targets');
        await key('Escape','Escape',27);
        await waitFor(() => evaluate(`!${dialog} && document.activeElement === (${trigger})`), dialogName + ' Escape restores focus');
    }
    for (const [shortcut, code, name] of [['F8',119,'Project browser'], ['F9',120,'Mixer']]) {
        await evaluate('document.activeElement.blur()');
        await key(shortcut,shortcut,code);
        await waitFor(() => evaluate('Boolean(document.querySelector("[aria-modal=true]"))'), 'open ' + name + ' by shortcut');
        await key('Escape','Escape',27);
        await waitFor(() => evaluate(`document.activeElement === (${button(name)})`), 'restore ' + name + ' button after shortcut');
    }
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await click(`${buttons}.find(el => el.textContent.trim() === 'Code')`);
    await expectView('code');
    await click(codeTool('Code editor'));
    await expectCodeEditor();
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Source lines scroll inside the phone editor');
    await click(codeTool('Channel rack'));
    await click(`${buttons}.find(el => el.textContent.trim() === 'Arrange')`);
    await expectView('arrange');
    await viewport(1280, 720);
    await waitFor(() => evaluate('innerWidth === 1280'), 'desktop layout restored');

    assert.equal(await evaluate(chat + '.value'), 'l ', 'Closing the phone drawer retains the same draft');
    await clearChat();
    // A tab click keeps a subsequently copied URL in sync with the active workspace.
    await click(`${buttons}.find(el => el.textContent.trim() === 'Code')`);
    await expectView('code');
    await click(codeTool('Code editor'));
    await expectCodeEditor();
    await enter('/view dj');
    await expectView('dj');
    await enter('/view nowhere');
    await waitFor(() => evaluate(`document.body.innerText.includes('Choose a workspace: hub, code, arrange, garden, dj, ssnn, voice.')`), 'local guidance for unknown workspace');
    await expectView('dj');
    await changeFragment('#studio=voice&perform=play');
    await delay(250);
    await expectView('dj', '#studio=voice&perform=play');
    assert.equal(await evaluate('window.qaViewDocument'), documentId, 'Opening workspaces must preserve this Studio document.');
    assert.deepEqual(await evaluate('window.qaViewActivity'), idle,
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const harness = fileURLToPath(new URL('./test-studio-audio-browser.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [harness, process.argv[2] ?? 'http://127.0.0.1:3000', '--view-links'],
        { stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
}

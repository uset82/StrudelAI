// Native browser QA for the embedded and standalone DJ workspace.
// Node 22+: node tools/test-studio-dj-set-browser.mjs http://127.0.0.1:3000 [--perform]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { observeDjPerformance, runDjBrowserPerformance } from './dj-set-browser-performance.mjs';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'DJ set QA is loopback only.');
const flags = process.argv.slice(3);
assert.ok(flags.length <= 1 && (!flags.length || flags[0] === '--perform'), 'Optional flag: --perform');
const checkPerformance = flags.includes('--perform');
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium browser executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-dj-set-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0',
    '--window-size=1460,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', (error) => { startupError = error; });
async function waitFor(label, check, timeout = 18000) {
    const limit = Date.now() + timeout;
    let cause;
    while (Date.now() < limit) {
        if (startupError) throw startupError;
        try {
            const value = await check();
            if (value) return value;
        } catch (error) { cause = error; }
        await delay(100);
    }
    throw new Error(`Timed out: ${label}`, { cause });
}

let socket;
try {
    const port = await waitFor('browser DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let seq = 0;
    let modelCalls = 0;
    let denyDownload = 0;
    let denied = false;
    let demoRequests = [];
    const externalAudio = [];
    let catalogRequests = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++seq;
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 12000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request, resourceType } = message.params;
            const url = new URL(request.url);
            if (url.origin !== base.origin && /(^|\.)(barktunes\.jp|incompetech\.com|opengameart\.org)$/i.test(url.hostname)) catalogRequests++;
            const audio = /^\/dj-demo\/.+\.(mp3|wav)$/i.test(url.pathname);
            const model = url.pathname === '/api/agent' || url.pathname === '/api/complete';
            if (model) modelCalls++;
            if (url.origin !== base.origin && (audio || resourceType === 'Media' || /\.(mp3|wav|ogg|flac)(?:$|\?)/i.test(request.url))) {
                externalAudio.push(url.origin);
            }
            if (audio && url.origin === base.origin) {
                demoRequests.push(url.pathname);
                if (denyDownload === demoRequests.length) {
                    denied = true;
                    void send('Fetch.fulfillRequest', {
                        requestId, responseCode: 503, responseHeaders: [{ name: 'Content-Type', value: 'text/plain' }],
                        body: Buffer.from('QA deliberate demo download failure').toString('base64'),
                    }).catch(() => {});
                    return;
                }
            }
            const permit = url.origin === base.origin && !model;
            void send(permit ? 'Fetch.continueRequest' : 'Fetch.failRequest', permit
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
    const text = (selector, label) => visible(selector, `el.textContent.trim() === ${JSON.stringify(label)}`);
    const button = label => text('button', label);
    const panel = visible('section[aria-labelledby="dj-set-drafts"]');
    const sourceText = () => read(`(${text('h2', 'Performance Mixer')})?.nextElementSibling?.textContent?.trim()`);
    const peak = () => read(`(${visible('[aria-label="DJ master peak"]')})?.textContent?.trim()`);
    const phrase = () => read(`({ from: (${visible('[aria-label="Transition source deck"]')})?.value,
        bars: (${visible('[aria-label="Transition length in bars"]')})?.value })`);
    const audioStats = () => read('window.qaDjSetAudio()');
    const load = button('Load planned decks');
    async function click(locator, description) {
        const point = await waitFor(description, () => read(`(() => {
            const node = ${locator};
            if (!node || !node.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({block:'center',inline:'center'});
            const rect = node.getBoundingClientRect();
            for (const fraction of [0.5,0.25,0.75,0.1,0.9]) {
                const x = rect.left+rect.width*fraction, y = rect.top+rect.height/2;
                const hit = document.elementFromPoint(x,y);
                if (hit === node || node.contains(hit)) return {x,y};
            }
            if (node.matches('button,summary,input,textarea')) {
                node.focus({preventScroll:true});
                if (document.activeElement === node) return {keyboard:true, typing: node.matches('textarea,input')};
            }
            return null;
        })()`));
        if (point.keyboard) return point.typing ? undefined : pressEnter();
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }
    async function pressEnter() {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
    async function activateStandaloneButton(locator, description) {
        await waitFor(description, () => read(`(() => {
            const node = ${locator};
            if (!node || node.disabled) return false;
            node.click();
            return true;
        })()`));
    }
    async function replaceInput(locator, input, description) {
        await click(locator, description);
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2, commands: ['selectAll'] });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
        await send('Input.insertText', { text: input });
        assert.equal(await read(`(${locator})?.value`), input);
    }
    const plan = (from) => ({ decks: { A: 'dj-demo-drama', B: 'dj-demo-extended' }, transition: { from, bars: 8 } });
    const expectedSources = 'Deck A: Drama · Deck B: Extended';
    const demoPaths = ['/dj-demo/drama.mp3', '/dj-demo/extended.mp3'];
    async function assertIdle(baseline, description) {
        await delay(350);
        assert.deepEqual(await audioStats(), baseline, `${description}: no realtime deck/audio startup.`);
        assert.ok(['—', 'Silent'].includes(await peak()), `${description}: DJ master must remain silent.`);
        assert.equal(await read(`Boolean(${button('Cancel transition')})`), false, `${description}: must not schedule the transition.`);
    }
    async function checkLoaded(from) {
        await waitFor('planned deck mapping was committed', async () => await sourceText() === expectedSources, 40000);
        await waitFor('transition plan was copied to the phrase editor', async () => {
            const current = await phrase();
            return current.from === from && current.bars === '8';
        });
    }
    async function navigate(path) {
        const next = new URL(path, base);
        next.searchParams.set('room', `dj-set-qa-${process.pid}-${path === '/dj' ? 'standalone' : 'studio'}`);
        const navigation = await send('Page.navigate', { url: next.href });
        assert.equal(navigation.errorText, undefined);
    }

    await send('Page.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const observed = { resume: 0, realtimeBuffers: 0, mediaPlay: 0 };
        const resume = AudioContext.prototype.resume;
        AudioContext.prototype.resume = function(...args) { observed.resume++; return resume.apply(this,args); };
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function(...args) {
            if (this.context instanceof AudioContext && this.context.state === 'running') observed.realtimeBuffers++;
            return start.apply(this,args);
        };
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function(...args) { observed.mediaPlay++; return play.apply(this,args); };
        window.qaDjSetAudio = () => ({...observed});
        const blobs = new Map();
        const create = URL.createObjectURL;
        const remove = URL.revokeObjectURL;
        URL.createObjectURL = function(blob) {
            const url = create.call(this, blob);
            if (blob?.type === 'application/json') blobs.set(url, blob);
            return url;
        };
        URL.revokeObjectURL = function(url) {
            blobs.delete(url);
            return remove.call(this, url);
        };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function(...args) {
            const blob = blobs.get(this.href);
            if (this.download !== 'strudel-dj-set.json' || !blob) return click.apply(this, args);
            window.qaDjSetDownload = blob.text().then(JSON.parse);
        };
    })()` });
    if (checkPerformance) await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${observeDjPerformance.toString()})()` });
    await navigate('/');
    await click(text('nav[aria-label="Studio workspaces"] button', 'Code'), 'open desktop Code workspace');
    await delay(650);
    const quietStudio = await audioStats();
    const chat = visible('input[aria-label="Chat command input"]');
    await replaceInput(chat, `/dj ${JSON.stringify(plan('A'))}`, 'type a DJ set proposal in chat');
    await pressEnter();
    await waitFor('local chat describes a DJ set draft', () => read(`/DJ set.{0,100}(?:review|draft|staged)|(?:draft|review|prepared).{0,100}DJ set/i.test(document.body.innerText)`));
    assert.equal(demoRequests.length, 0, 'Chat must not fetch recordings.');
    assert.equal(await read(`Boolean(${panel})`), false, 'A staged set must not force the DJ workspace open.');
    assert.equal(modelCalls, 0, 'Typed DJ command is local.');
    await click(text('nav[aria-label="Studio workspaces"] button', 'DJ'), 'open embedded DJ workspace');
    await waitFor('embedded DJ set draft controls', () => read(`Boolean(${load})`));
    const original = await sourceText();
    assert.ok(original && original !== expectedSources);
    assert.equal(demoRequests.length, 0, 'Opening the DJ workspace cannot implicitly load the recordings.');
    await assertIdle(quietStudio, 'chat set and workspace navigation');

    denyDownload = 2;
    await click(load, 'explicitly load planned demo tracks');
    await waitFor('failed file leaves both decks unchanged', () => read(`Array.from(document.querySelectorAll('[role="alert"],[role="status"]')).some(el =>
        el.getClientRects().length && /unchanged|unavailable|unable to load|could not load/i.test(el.textContent))`), 35000);
    assert.ok(denied);
    assert.equal(demoRequests.length, 2);
    assert.deepEqual(new Set(demoRequests), new Set(demoPaths));
    assert.equal(await sourceText(), original, 'The first successful download must not commit an incomplete set.');
    await assertIdle(quietStudio, 'partial download failure');
    denyDownload = 0;
    await click(load, 'retry the same reviewed deck plan');
    await checkLoaded('A');
    assert.deepEqual(new Set(demoRequests.slice(2)), new Set(demoPaths));
    await assertIdle(quietStudio, 'explicitly load an entire set');
    console.log('Embedded DJ set passed: chat stages only, one failed asset leaves both decks unchanged, retry loads the exact pair silently.');

    const sourceLoopCommand = async plan => {
        await replaceInput(chat, '/dj deck ' + JSON.stringify(plan), 'type a source/loop plan in local chat');
        await pressEnter();
        await waitFor('local deck command consumed', () => read(`(${chat}).value === ''`));
    };
    const loops = () => read(`(${visible('[aria-label="DJ reviewed loops"]')})?.textContent`);
    const sourceLoopPlan = { version: 1, deck: 'A', sourceId: 'dj-demo-extended', loop: { startSec: 1, endSec: 2, enabled: true } };
    const applySource = button('Apply source and loop'), discardSource = button('Discard source and loop');
    const originalLoops = await loops(), requestsBeforeReview = demoRequests.length, catalogBefore = catalogRequests;
    assert.equal(typeof originalLoops, 'string', 'Loop readout must show the original deck settings.');
    await sourceLoopCommand(sourceLoopPlan);
    await waitFor('review source and loop together', () => read(`Boolean(${applySource}) && Boolean(${discardSource})`));
    assert.equal(await sourceText(), expectedSources);
    assert.equal(await loops(), originalLoops);
    await click(discardSource, 'discard both changes');
    await waitFor('dismiss the source/loop review', async () => !await read(`Boolean(${applySource})`));
    assert.equal(await sourceText(), expectedSources);
    assert.equal(await loops(), originalLoops);
    assert.equal(demoRequests.length, requestsBeforeReview, 'Review and discard must not fetch a source.');
    await sourceLoopCommand(sourceLoopPlan);
    await click(applySource, 'approve changing only Deck A and its loop');
    await waitFor('new source and exact loop on A', async () => (await sourceText()) === 'Deck A: Extended · Deck B: Extended' &&
        /A: 1–2 s \(on\)/.test(await loops()));
    await assertIdle(quietStudio, 'enabling an approved loop on a stopped deck');
    const appliedLoops = await loops();
    await sourceLoopCommand({ version: 1, deck: 'A', sourceId: 'barktunes-reboot-option-switch' });
    await waitFor('missing catalog import reported', () => read(`document.body.innerText.includes('Import the credited recording with permission before proposing this edit.')`));
    assert.equal(await read(`Boolean(${applySource})`), false, 'An unimported catalog item must not be eligible for approval.');
    assert.equal(await sourceText(), 'Deck A: Extended · Deck B: Extended');
    assert.equal(await loops(), appliedLoops);
    assert.equal(catalogRequests, catalogBefore, 'Selecting a catalog ID must not fetch its artist page or media.');
    await assertIdle(quietStudio, 'rejected catalog source');

    // Exercise the native import with a silent local QA file, not the artist's audio.
    // Catalog credit is a user selection in this throwaway profile, not an identity check.
    const catalogId = 'barktunes-reboot-option-switch';
    const localTake = fileURLToPath(new URL('../docs/fixtures/studio-dj-listening/cue-only-master.wav', import.meta.url));
    const beforeImport = { sources: await sourceText(), loops: await loops(), demos: demoRequests.length, model: modelCalls };
    const permission = `(${text('label', 'I have permission to mix the local recording.')})?.querySelector('input')`;
    assert.equal(await read(`(${button('Choose audio file')})?.disabled`), true, 'File selection must require mix permission.');
    await click(text('summary', 'Find downloadable music'), 'open the catalog credit selector');
    const credit = visible('select', `Array.from(el.options).some(o => o.value === ${JSON.stringify(catalogId)})`);
    await read(`(() => { const el = ${credit}; el.value = ${JSON.stringify(catalogId)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor('selected credit reflected in the catalog', () => read(`document.body.innerText.includes('Next file credit: Reboot Option Switch')`));
    await click(permission, 'confirm permission to mix the local fixture');
    assert.equal(await read(`(${button('Choose audio file')})?.disabled`), false);
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][aria-label="Choose local DJ audio"]' });
    assert.ok(nodeId, 'The local audio file input must exist.');
    await send('DOM.setFileInputFiles', { nodeId, files: [localTake] });
    await waitFor('local import decoded and credited', () => read(`document.body.innerText.includes('Recording added with credit to BarkTunes.')`));
    assert.equal(await read(`(${permission}).checked`), false, 'Mix permission resets for the next file.');
    assert.equal(await read(`(${credit}).value`), '', 'Catalog credit resets for the next file.');
    assert.equal(await sourceText(), beforeImport.sources);
    assert.equal(await loops(), beforeImport.loops);
    await assertIdle(quietStudio, 'importing into the library');

    const catalogPlan = { version: 1, deck: 'A', sourceId: catalogId, loop: { startSec: 0.125, endSec: 0.375, enabled: true } };
    // One second fits the catalog listing but not the 0.662 s fixture. Use decoded duration.
    await sourceLoopCommand({ ...catalogPlan, loop: { ...catalogPlan.loop, endSec: 1 } });
    await waitFor('loop rejected against the local buffer', () => read(`document.body.innerText.includes('Loop is outside the recording.')`));
    assert.equal(await read(`Boolean(${applySource})`), false);
    assert.equal(await sourceText(), beforeImport.sources);
    assert.equal(await loops(), beforeImport.loops);
    await sourceLoopCommand(catalogPlan);
    await waitFor('valid local source proposed for review', () => read(`Boolean(${applySource})`));
    assert.equal(await sourceText(), beforeImport.sources);
    assert.equal(await loops(), beforeImport.loops);
    await click(applySource, 'approve the imported recording on A');
    await waitFor('only A changed to the local source and loop', async () =>
        await sourceText() === 'Deck A: Reboot Option Switch · Deck B: Extended' &&
        await loops() === 'A: 0.125–0.375 s (on); B: off');
    await assertIdle(quietStudio, 'applying a credited local recording');
    assert.equal(demoRequests.length, beforeImport.demos, 'Using imported media must not reload a demo.');
    assert.equal(catalogRequests, catalogBefore, 'No artist or provider request on import, review or Apply.');
    assert.deepEqual(externalAudio, [], 'The QA recording must not require external media.');
    assert.equal(modelCalls, beforeImport.model);
    console.log('Local catalog import passed: permission, decoded loop bounds, review and Apply on A only; no playback or provider request.');

    await click(load, 'restore the reviewed A/B set for the next scenario');
    await checkLoaded('A');
    assert.equal(await loops(), originalLoops, 'Replacing the sources also clears their previous loops.');
    console.log('DJ source/loop passed: staged and discarded without writes, approved source and loop silently, unimported catalog ID refused.');

    if (checkPerformance) {
        const chatVerb = async (verb, reply) => {
            await replaceInput(chat, '/dj ' + verb, 'enter local DJ command');
            await pressEnter();
            await waitFor('chat confirms ' + verb, () => read(`document.body.innerText.includes(${JSON.stringify(reply)})`));
        };
        await chatVerb('list', 'Bundled CC0 recordings');
        await chatVerb('grids', 'downbeat not set');
        const shownGrid = () => read(`(${visible('[aria-label="DJ deck grids"]')})?.textContent`);
        const beforeGrid = await shownGrid();
        const edits = { version: 1, edits: [{ type: 'set_grid', deck: 'A', downbeatSec: 0 }, { type: 'set_cue', deck: 'B', slot: 1, positionSec: 0 }] };
        const proposalText = 'Deck edit draft ready for review';
        await chatVerb('edit ' + JSON.stringify(edits), proposalText);
        await waitFor('review shows both edits', () => read(`Array.from(document.querySelectorAll('section[aria-label="DJ deck edit draft"] li')).length === 2`));
        assert.equal(await shownGrid(), beforeGrid);
        await click(button('Discard deck edits'), 'discard without touching either deck');
        assert.equal(await shownGrid(), beforeGrid);
        await chatVerb('edit ' + JSON.stringify(edits), proposalText);
        await click(button('Apply deck edits'), 'approve the grid and cue together');
        await waitFor('only grid A changed', async () => /A: [\d.]+ BPM, downbeat 0 s; B: [\d.]+ BPM, downbeat not set/.test(await shownGrid()));
        await chatVerb('grid B 0', proposalText);
        await click(button('Apply deck edits'), 'approve the second grid');
        await assertIdle(quietStudio, 'stage, discard and approve deck edits');
        await chatVerb('cue B', 'Deck B prepared at cue 1');
        await chatVerb('play A', 'Play requested on Deck A');
        await waitFor('leading deck plays from the local gesture', async () => (await audioStats()).realtimeBuffers > quietStudio.realtimeBuffers);
        await chatVerb('preview', 'the next eight-bar phrase');
        await chatVerb('perform', 'Fade scheduled on the audio clock.');
        await chatVerb('stop', 'DJ decks stopped. No transition is armed.');
        await waitFor('cancellation reaches chat', () => read(`document.body.innerText.includes('Transition cancelled. DJ decks stopped.')`));
        await chatVerb('export', 'download the WAV, cue sheet and project');
        assert.equal(modelCalls, 0, 'DJ choreography must stay local.');
        console.log('Embedded chat passed: list, grids, cue B, play A, preview, perform, stop, cancellation notice and export handoff.');
    }

    demoRequests = [];
    await navigate('/dj');
    await waitFor('hydrated standalone DJ workspace', async () => {
        if (await read(`Boolean(${load})`)) return true;
        await click(button('Prepare demo set'), 'stage the built-in demo fixture');
        return false;
    }, 30000);
    await click(button('Discard set draft'), 'clear the built-in plan');
    await waitFor('discarded demo set', async () => !await read(`Boolean(${load})`));
    const disclosure = text('summary', 'Import an IDE DJ set plan');
    await waitFor('open standalone DJ set import', async () => {
        if (await read(`Boolean((${disclosure})?.parentElement.open)`)) return true;
        await click(disclosure, 'open standalone DJ set import');
        return false;
    });
    const editor = visible('section[aria-labelledby="dj-set-drafts"] textarea', `el.getAttribute('aria-label') === 'DJ set plan JSON' ||
        Array.from(el.labels ?? []).some(label => label.firstChild?.textContent.trim() === 'DJ set plan JSON')`);
    const quietStandalone = await audioStats();
    const standaloneDecks = await sourceText();
    const preview = button('Preview DJ set');
    const hostile = { version: 1, ...plan('B'), mediaUrl: 'https://example.org/unapproved.wav' };
    await replaceInput(editor, JSON.stringify(hostile), 'type an unsupported extra source field');
    await waitFor('portable preview button enabled', async () => {
        if (await read(`Boolean(${preview}) && !(${preview}).disabled`)) return true;
        throw new Error(await read(`JSON.stringify({ hasButton: Boolean(${preview}), text: (${editor})?.value?.length,
            panel: (${panel})?.innerText.slice(-100) })`));
    }, 4000);
    // This only parses a local JSON preview. Use the browser DOM click once
    // for the scrolling disclosure; the actual loading still uses CDP input.
    await read(`(${preview}).click()`);
    await waitFor('unapproved DJ plan refused', async () => {
        if (await read(`/(Invalid DJ set|valid version 1)/i.test((${panel})?.querySelector('[role="alert"]')?.textContent ?? '')`)) return true;
        throw new Error(await read(`(${panel})?.querySelector('[role="status"],[role="alert"]')?.outerHTML`));
    });
    assert.equal(demoRequests.length, 0);
    assert.equal(await sourceText(), standaloneDecks);
    assert.equal(await read(`Boolean(${load})`), false);

    await replaceInput(editor, JSON.stringify({ version: 1, ...plan('B') }), 'import a valid versioned local DJ set');
    await waitFor('portable preview button ready for valid input', () => read(`Boolean(${preview}) && !(${preview}).disabled`));
    await read(`(${preview}).click()`);
    await waitFor('standalone planned deck mapping is ready for review', () => read(`Boolean(${load})`));
    assert.equal(demoRequests.length, 0, 'A portable preview also performs no downloads.');
    await assertIdle(quietStandalone, 'standalone preview');
    await activateStandaloneButton(button('Download set plan'), 'download the reviewed portable plan');
    const downloaded = await waitFor('approved plan exported as portable JSON', () => read('window.qaDjSetDownload ?? null'));
    assert.deepEqual(downloaded, { version: 1, ...plan('B') }, 'The portable plan contains IDs and settings only, not media URLs.');
    await activateStandaloneButton(load, 'approve the standalone deck assignment');
    await checkLoaded('B');
    assert.deepEqual(new Set(demoRequests), new Set(demoPaths));
    assert.deepEqual(externalAudio, [], 'No external audio URLs should be attempted.');
    await assertIdle(quietStandalone, 'standalone explicit load');
    console.log('Standalone DJ set passed: strict portable plans, same-origin decode, explicit silent deck assignment and copied phrase settings.');
    if (checkPerformance) {
        const buildIdePlan = async ({ decks, transition }) => {
            const cli = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./studio-cli.ts', import.meta.url)),
                'call', 'dj_plan_set', '--input', '-'], { stdio: ['pipe', 'pipe', 'ignore'], signal: AbortSignal.timeout(12000), windowsHide: true });
            const done = once(cli, 'close');
            let stdout = '';
            cli.stdout.setEncoding('utf8');
            cli.stdout.on('data', chunk => { if (stdout.length <= 64000) stdout += chunk; });
            cli.stdin.end(JSON.stringify({ decks, transition }));
            const [code] = await done;
            assert.equal(code, 0, 'The local IDE CLI should build the approved set plan without playing it.');
            assert.ok(stdout.length <= 64000, 'Unexpected CLI plan response length.');
            return JSON.parse(stdout);
        };
        const importPlan = async value => {
            if (!await read(`Boolean((${disclosure})?.parentElement.open)`)) await click(disclosure, 'open portable DJ set import');
            await replaceInput(editor, JSON.stringify(value), 'paste saved versioned IDE plan');
            await activateStandaloneButton(preview, 'stage the saved local IDE plan');
        };
        const report = await runDjBrowserPerformance({ read, click, waitFor, button, visible, send, sourceText, audioStats, buildIdePlan, importPlan, load });
        assert.deepEqual(externalAudio, [], 'Full set acceptance must not contact third-party media.');
        assert.equal(modelCalls, 0, 'Full set acceptance must not call a model.');
        console.log(JSON.stringify({ performance: report }));
    }
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-dj-set-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}

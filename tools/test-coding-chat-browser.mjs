// Run with a local build: node --import tsx tools/test-coding-chat-browser.mjs http://127.0.0.1:43179
// Drive the real UI and POST handler. Only the model transport is replaced.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchGardenBrowser, pcmStats, saveWav } from './garden3d-browser.mjs';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:43179');
assert.ok(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname));
process.env.OPENROUTER_API_KEY = 'local-browser-test';
const require = createRequire(import.meta.url);
const { POST } = require('../src/app/api/agent/route.ts');
const { GENRE_TEMPLATES } = require('../src/lib/music/genreTemplates.ts');
const compose = 'Play salsa at 96 BPM with no kick and a piano montuno.';
const beat = 'Make a 90 BPM boom-bap beat.';
const write = 'Write an eight-bar bass line in D minor.';
const edit = 'Keep that groove, but change only the last bar of bass.';
const hiHats = 'Change only the hi-hats.';
const hatGain = 0.0313;
const hatSource = /\bs\((['"])[^'"\n]*?(?:_hh|\bhh\b)[^'"\n]*\1\)(?:\.gain\([\d.]+\))?/i;
const quietHat = expression => expression.replace(/(?:\.gain\([\d.]+\))?$/, '.gain(' + hatGain + ')');
const phrase = 'slowcat(' + ['d2', 'f2', 'a1', 'g1', 'd2', 'f2', 'a1', 'c2'].map(note => 'note("' + note + '")').join(', ') + ').s("triangle")';
const stems = { drums: null, bass: phrase, melody: null, voice: null, fx: null };
const completions = [];
const hatRepairs = [];
let offline = false;
globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions');
    const { model, messages } = JSON.parse(options.body);
    assert.equal(model, 'openrouter/free');
    const turn = JSON.parse(messages.findLast(m => m.role === 'user' && m.content.startsWith('{')).content);
    completions.push(turn.request);
    if (offline) return Response.json({ error: { message: 'fixture quota' } }, { status: 429 });
    let answer;
    if (turn.request === compose) answer = { type: 'update_tracks', thought: 'Clave with a piano montuno.', bpm: 96, tracks: GENRE_TEMPLATES.salsa.tracks };
    else if (turn.request === write) answer = { type: 'update_tracks', thought: 'An eight-bar D minor bass line.', bpm: 96, tracks: stems };
    else if (turn.request === edit) {
        assert.equal(turn.pendingDraft, false);
        assert.ok(messages.some(m => m.role === 'user' && m.content === write));
        answer = { type: 'edit', thought: 'Changed the ending to F.', before: 'note("c2")', after: 'note("f2 ~ d2")' };
    } else if (turn.request === hiHats) {
        if (messages.at(-1)?.content.startsWith('Studio validation failed')) hatRepairs.push(messages.at(-1).content);
        const before = turn.editableSource.match(hatSource)?.[0];
        assert.ok(before, 'the generated beat should provide a hi-hat pattern');
        answer = { type: 'edit', thought: 'Lowered the hi-hats.', before, after: quietHat(before) };
    } else answer = { type: 'chat', message: 'The rests leave space between the notes.' };
    return Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }] });
};

const qa = await launchGardenBrowser({ origin: origin.origin, disableWebGL: true });
try {
    const { page } = qa;
    await page.setViewportSize({ width: 1520, height: 920 });
    const results = [];
    const requests = [];
    const timings = [];
    let responseGate;
    await page.route('**/api/complete', route => route.fulfill({ json: { completion: '' } }));
    await page.route('**/api/agent', async route => {
        const body = route.request().postDataJSON();
        assert.ok(body.codingContext, 'Composer sends the current editor snapshot');
        requests.push(body);
        const response = await POST(new Request(origin.origin + '/api/agent', {
            method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
        }));
        const json = await response.json();
        if (responseGate) await responseGate;
        results.push(json);
        await route.fulfill({ status: response.status, json });
    });
    async function submit(field, prompt) {
        const count = results.length;
        await field.fill(prompt);
        const started = performance.now();
        await field.press('Enter');
        await until(() => results.length > count, 'API response to ' + prompt);
        timings.push({ prompt, responseMs: Math.round(performance.now() - started) });
        return results.at(-1);
    }
    async function until(read, label) {
        for (let i = 0; i < 150; ++i) {
            if (await read()) return;
            await page.waitForTimeout(100);
        }
        throw Error('Timed out waiting for ' + label);
    }
    async function capture(label) {
        await page.waitForFunction(() => window.__gardenQaPcm.recordingReady());
        await page.evaluate(() => window.__gardenQaPcm.start());
        await page.waitForTimeout(process.argv[3] ? 8500 : 1900);
        const audio = (await page.evaluate(() => window.__gardenQaPcm.stop())).find(pcm => pcm.chunks.length);
        const stats = audio && pcmStats(audio);
        assert.ok(stats?.rms > 0.001, `${label} must reach the real Web Audio output`);
        if (process.argv[3]) {
            await mkdir(process.argv[3], { recursive: true });
            await saveWav(join(process.argv[3], label + '.wav'), audio);
        }
        return stats;
    }
    const review = page.getByRole('region', { name: 'Coding assistant review' });
    const button = name => review.getByRole('button', { name, exact: true });
    const otherDraft = '// second document\ns("rim")';
    await page.addInitScript(other => {
        const key = 'strudelai:source:v1:coding-qa:drafts';
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
            active: 'workspace', items: [
                { id: 'workspace', label: 'Workspace draft', source: '' },
                { id: 'demo', label: 'Demo draft', source: other },
            ],
        }));
    }, otherDraft);
    await page.goto(new URL('?room=coding-qa#studio=code', origin).href, { waitUntil: 'domcontentloaded' });
    const editor = page.getByRole('textbox', { name: 'Strudel code editor' });
    await editor.waitFor();
    const original = "// musician's unsaved source\ns('~ hh')";
    await editor.fill(original);
    const chat = page.locator('input[aria-label="Chat command input"]:visible').first();
    const beforeGreetingCalls = completions.length;
    const conversation = page.getByRole('log', { name: 'Studio conversation' });
    for (const prompt of ['hi', 'como vas?', 'que paso`?']) {
        const reply = await submit(chat, prompt);
        assert.equal(reply.type, 'chat');
        assert.equal(reply.author, 'studio');
        await until(async () => (await conversation.innerText()).includes(reply.message), 'chat reply in the transcript');
        assert.equal(await editor.inputValue(), original);
    }
    assert.equal(completions.length, beforeGreetingCalls);
    const draft = await submit(chat, write);
    assert.equal(draft.type, 'update_tracks');
    assert.equal(draft.disposition, 'draft');
    await review.waitFor();
    await until(async () => (await editor.inputValue()).includes(phrase), 'generated bass inserted directly');
    const generated = await editor.inputValue();
    assert.equal(await review.locator('pre').count(), 0);
    assert.equal(await page.locator('[data-studio-main-transport="playing"]').count(), 0);
    const followup = await submit(chat, edit);
    assert.equal(followup.type, 'code_proposal', JSON.stringify(followup));
    const changed = phrase.replace('note("c2")', 'note("f2 ~ d2")');
    assert.ok(followup.source.includes(changed));
    await until(async () => (await editor.inputValue()) === followup.source, 'exact edited revision');
    await button('Undo').click();
    await until(async () => (await editor.inputValue()) === generated, 'exact previous revision');
    const why = await submit(chat, 'Why are there gaps between the notes?');
    assert.equal(why.type, 'chat');
    assert.equal(await editor.inputValue(), generated);
    const groove = await submit(chat, beat);
    assert.equal(groove.type, 'update_tracks', JSON.stringify(groove));
    await until(async () => /90 BPM/.test(await editor.inputValue()) && (await editor.inputValue()).includes('Drums'), 'generated boom-bap score');
    const boomBapSource = await editor.inputValue();
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await until(() => page.evaluate(() => Boolean(window.getStudioAudioOutput?.())), 'Code mix output');
    const boomBap = await capture('boom-bap');

    let release;
    responseGate = new Promise(resolve => { release = resolve; });
    const priorHatEdit = requests.length;
    const priorHatResult = results.length;
    await chat.fill(hiHats);
    await chat.press('Enter');
    let expectedCycle;
    try {
        await until(() => requests.length > priorHatEdit, 'active score received for hi-hat edit');
        await page.waitForFunction(() => {
            const cycle = window.__strudelScheduler__.lastEnd;
            return cycle % 1 > .34 && cycle % 1 < .5;
        });
        expectedCycle = await page.evaluate(() => Math.ceil(window.__strudelScheduler__.lastEnd));
    } finally {
        release();
        responseGate = undefined;
    }
    const hats = boomBapSource.match(hatSource)?.[0];
    assert.ok(hats);
    const expectedSource = boomBapSource.replace(hats, quietHat(hats));
    await until(() => results.length > priorHatResult, 'hi-hat edit response');
    const hatReply = results.at(-1);
    assert.equal(hatReply.type, 'code_proposal', JSON.stringify({ hatReply, hatRepairs }));
    assert.equal(hatReply.source, expectedSource);
    await until(async () => (await editor.inputValue()) === expectedSource, 'only the hi-hats changed in the editor');
    await page.waitForFunction(cycle => window.__strudelScheduler__.lastEnd >= cycle + .99, expectedCycle);
    const scheduled = await page.evaluate(cycle => window.__strudelScheduler__.pattern.queryArc(cycle - 1, cycle + 1)
        .filter(hap => hap.hasOnset() && hap.whole).map(hap => {
            const { s, orbit, gain } = hap.value;
            return { cycle: hap.whole.begin.valueOf(), s, orbit, gain };
        }), expectedCycle);
    // Offline sample fallback can synthesize the hats with pink noise. Their orbit and new gain identify the edited notes.
    const changedHat = scheduled.find(event => event.orbit === 96 && Math.abs(event.gain - hatGain) < .00001);
    assert.equal(Math.floor(changedHat?.cycle), expectedCycle, JSON.stringify({ expectedCycle, changedHat }));
    const bassOnsets = cycle => scheduled.filter(event => event.orbit === 97 && Math.floor(event.cycle) === cycle)
        .map(event => event.cycle - cycle);
    assert.ok(bassOnsets(expectedCycle - 1).length, 'the bass is audible before the edit');
    assert.deepEqual(bassOnsets(expectedCycle - 1), bassOnsets(expectedCycle), 'the bass stays in time across the edit');
    assert.ok(await page.locator('[data-studio-main-transport="playing"]').count());
    await button('Undo').click();
    await until(async () => (await editor.inputValue()) === boomBapSource, 'Undo restores the entire beat');

    responseGate = new Promise(resolve => { release = resolve; });
    const pending = requests.length;
    const staleReplies = conversation
        .getByText('The editor changed. Regenerate this draft against the current source.', { exact: true });
    const staleBeforeTyping = await staleReplies.count();
    try {
        await chat.fill(write);
        await chat.press('Enter');
        await until(() => requests.length > pending, 'generation request while running');
        await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
    } finally {
        release();
        responseGate = undefined;
    }
    await until(async () => (await editor.inputValue()).includes(phrase), 'code received after Stop');
    assert.equal(await page.locator('[data-studio-main-transport="playing"]').count(), 0);

    responseGate = new Promise(resolve => { release = resolve; });
    const beforeTyping = requests.length;
    try {
        await chat.fill(write);
        await chat.press('Enter');
        await until(() => requests.length > beforeTyping, 'generation request before typing');
        await editor.fill(original + '\n// changed while generating');
    } finally {
        release();
        responseGate = undefined;
    }
    await until(async () => (await staleReplies.count()) > staleBeforeTyping, 'stale reply after new typing');
    assert.equal(await editor.inputValue(), original + '\n// changed while generating');

    await editor.evaluate(el => {
        const offset = el.value.indexOf("s('~ hh')");
        el.setSelectionRange(offset, offset + "s('~ hh')".length);
    });
    responseGate = new Promise(resolve => { release = resolve; });
    const prior = requests.length;
    await chat.fill('Explain this selection.');
    const staleCount = await staleReplies.count();
    try {
        await chat.press('Enter');
        await until(() => requests.length > prior, 'captured selection');
        const doc = requests.at(-1).codingContext.document;
        assert.equal(doc.source.slice(doc.selection.start, doc.selection.end), "s('~ hh')");
        await page.getByRole('tab', { name: 'Demo draft', exact: true }).click();
        assert.equal(await editor.inputValue(), otherDraft);
    } finally {
        release();
        responseGate = undefined;
    }
    await until(async () => (await staleReplies.count()) > staleCount, 'stale reply after switching documents');
    assert.equal(await editor.inputValue(), otherDraft);

    const status = page.locator('[data-code-connection]');
    const cancel = page.getByRole('button', { name: 'Cancel request' });
    const cancelAt = requests.length;
    responseGate = new Promise(resolve => { release = resolve; });
    try {
        await chat.fill(write);
        await chat.press('Enter');
        await until(() => requests.length > cancelAt, 'Code request awaiting a reply');
        await cancel.waitFor();
        assert.match(await status.innerText(), /Requesting/);
        assert.ok(await page.getByText(/16 s limit/).isVisible());
        await cancel.click();
        await until(async () => (await status.innerText()).includes('Cancelled'), 'Code cancellation');
    } finally {
        release();
        responseGate = undefined;
    }
    await until(() => results.length === requests.length, 'cancelled Code reply drained');
    assert.equal(await editor.inputValue(), otherDraft);
    // Hold the entire HTTP reply beyond the client deadline, including any late valid result.
    const stalled = requests.length;
    responseGate = new Promise(resolve => { release = resolve; });
    try {
        await chat.fill(write);
        await chat.press('Enter');
        await until(() => requests.length > stalled, 'stalled request');
        await status.getByText('Timed out', { exact: true }).waitFor({ timeout: 20_000 });
        assert.equal(await cancel.count(), 0);
        assert.equal(await button('Retry').count(), 0);
    } finally {
        release();
        responseGate = undefined;
    }
    await until(() => results.length === requests.length, 'late reply drained');
    assert.equal(await editor.inputValue(), otherDraft);
    offline = true;
    const quota = await submit(chat, 'Make a driving techno beat at 138 BPM');
    assert.equal(quota.failureCode, 'quota');
    await button('Try built-in take').waitFor();
    assert.equal(await button('Retry').count(), 0);
    assert.equal(await editor.inputValue(), otherDraft);
    assert.match(await status.innerText(), /Unavailable/);
    const quotaCalls = completions.length;
    await button('Try built-in take').click();
    await until(async () => (await status.innerText()).includes('Built-in') && (await editor.inputValue()) !== otherDraft,
        'explicit built-in recovery');
    assert.equal(completions.length, quotaCalls);
    assert.equal(results.at(-1).bpm, 138);
    const house = await submit(chat, 'Make a short warm house groove with a clear bassline');
    assert.equal(house.author, 'builtin');
    assert.equal(house.bpm, 124);
    assert.equal(completions.length, quotaCalls);
    await until(async () => /124 BPM/.test(await editor.inputValue()) && (await editor.inputValue()).includes('Bass'), 'house score');
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.locator('[data-studio-main-transport="playing"]').waitFor();
    const warmHouse = await capture('warm-house');
    assert.ok(warmHouse.peak < 1, 'The built-in house mix must have headroom.');
    await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
    offline = false;
    await page.goto(origin.href, { waitUntil: 'domcontentloaded' });
    const home = page.getByRole('textbox', { name: 'Music request' });
    await home.waitFor();
    const played = await submit(home, compose);
    assert.equal(played.type, 'update_tracks', JSON.stringify(played));
    assert.equal(played.disposition, 'play');
    await review.waitFor();
    await until(async () => await button('Play').isVisible() || await button('Undo').isVisible(), 'unlock or applied state');
    if (await button('Play').isVisible()) await button('Play').click();
    await until(async () => await button('Undo').isVisible(), 'playing arrangement committed');
    const salsa = await capture('salsa');
    const beforeStop = requests.length;
    responseGate = new Promise(resolve => { release = resolve; });
    try {
        await home.fill('Explain the percussion in this score.');
        await home.press('Enter');
        await until(() => requests.length > beforeStop, 'pending request on Home');
        await home.fill('stop');
        await home.press('Enter');
        await until(async () => (await page.getByRole('log', { name: 'Conversation' }).innerText()).includes('Playback stopped.'), 'immediate transport stop');
        assert.equal(requests.length, beforeStop + 1, 'Stop works while the model is pending without a second request');
    } finally {
        release();
        responseGate = undefined;
    }
    await until(() => results.length === requests.length, 'cancelled provider reply drained');
    offline = true;
    const failure = await submit(home, 'Explain the fine timing of each hit in the current loop.');
    assert.equal(failure.retry, true);
    const failedDoc = requests.at(-1).codingContext.document;
    const failedAt = results.length;
    await button('Retry').click();
    await until(() => results.length > failedAt && results.at(-1)?.retry, 'provider retry');
    assert.equal(requests.at(-1).codingContext.document.sourceHash, failedDoc.sourceHash);
    const beforeLocal = completions.length;
    const local = await submit(home, compose);
    assert.equal(local.author, 'builtin');
    assert.equal(local.bpm, 96);
    assert.match(local.tracks.melody, /piano/);
    assert.match(local.tracks.bass, /note\(/);
    assert.doesNotMatch(local.tracks.drums, /\b(?:bd|kick)\b/i);
    assert.equal(completions.length, beforeLocal, 'the recognized composition never contacts OpenRouter');
    console.log(JSON.stringify({ result: 'Studio and Home coding chat passed with a mocked OpenRouter transport', timings, changedHat, boomBap, warmHouse, salsa }));
} finally {
    await qa.close();
}

// Run with a local build: node --import tsx tools/test-coding-chat-browser.mjs http://127.0.0.1:43179
// Drive the real UI and POST handler. Only the model transport is replaced.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:43179');
assert.ok(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname));
process.env.OPENROUTER_API_KEY = 'local-browser-test';
const require = createRequire(import.meta.url);
const { POST } = require('../src/app/api/agent/route.ts');
const { GENRE_TEMPLATES } = require('../src/lib/music/genreTemplates.ts');
const compose = 'Play salsa at 96 BPM with no kick and a piano montuno.';
const write = 'Write an eight-bar bass line in D minor.';
const edit = 'Keep that groove, but change only the last bar of bass.';
const phrase = 'slowcat(' + ['d2', 'f2', 'a1', 'g1', 'd2', 'f2', 'a1', 'c2'].map(note => 'note("' + note + '")').join(', ') + ').s("triangle")';
const stems = { drums: null, bass: phrase, melody: null, voice: null, fx: null };
const completions = [];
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
        assert.equal(turn.pendingDraft, true);
        assert.ok(messages.some(m => m.role === 'user' && m.content === write));
        answer = { type: 'edit', thought: 'Changed the ending to F.', before: 'note("c2")', after: 'note("f2 ~ d2")' };
    } else answer = { type: 'chat', message: 'The rests leave space between the notes.' };
    return Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }] });
};

const executablePath = process.env.AETHER_QA_BROWSER || (process.platform === 'win32' ?
    ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync) : undefined);
const browser = await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
    const page = await browser.newPage({ viewport: { width: 1520, height: 920 } });
    const results = [];
    const requests = [];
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
        await field.press('Enter');
        await page.waitForTimeout(20);
        await until(() => results.length > count, 'API response to ' + prompt);
        return results.at(-1);
    }
    async function until(read, label) {
        for (let i = 0; i < 150; ++i) {
            if (await read()) return;
            await page.waitForTimeout(100);
        }
        throw Error('Timed out waiting for ' + label);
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
    const draft = await submit(chat, write);
    assert.equal(draft.type, 'update_tracks');
    assert.equal(draft.disposition, 'draft');
    await review.waitFor();
    assert.equal(await editor.inputValue(), original);
    await button('Preview').click();
    await button('Stop preview').waitFor();
    assert.equal(await editor.inputValue(), original);
    await button('Stop preview').click();
    const followup = await submit(chat, edit);
    assert.equal(followup.type, 'code_proposal', JSON.stringify(followup));
    const changed = phrase.replace('note("c2")', 'note("f2 ~ d2")');
    assert.ok(followup.source.includes(changed));
    await button('Apply').click();
    await until(async () => (await editor.inputValue()) === followup.source, 'exact edited revision');
    await button('Undo').click();
    await until(async () => (await editor.inputValue()) === original, 'exact original draft');
    const why = await submit(chat, 'Why are there gaps between the notes?');
    assert.equal(why.type, 'chat');
    assert.equal(await editor.inputValue(), original);
    await submit(chat, write);
    await review.waitFor();
    await editor.fill(original + '\n// changed while reviewing');
    await button('Apply').click();
    await until(async () => (await page.locator('body').innerText()).includes('Regenerate'), 'stale revision guard');
    assert.equal(await editor.inputValue(), original + '\n// changed while reviewing');

    await editor.evaluate(el => {
        const offset = el.value.indexOf("s('~ hh')");
        el.setSelectionRange(offset, offset + "s('~ hh')".length);
    });
    let release;
    responseGate = new Promise(resolve => { release = resolve; });
    const prior = requests.length;
    await chat.fill('Explain this selection.');
    const staleReplies = page.getByRole('log', { name: 'Studio conversation' })
        .getByText('The editor changed. Regenerate this draft against the current source.', { exact: true });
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
    const peak = await page.evaluate(async () => {
        const output = window.getStudioAudioOutput();
        const analyser = output.context.createAnalyser();
        output.connect(analyser);
        try {
            const buffer = new Float32Array(analyser.fftSize);
            let peak = 0;
            for (let i = 0; i < 65; i++) {
                analyser.getFloatTimeDomainData(buffer);
                for (const sample of buffer) peak = Math.max(peak, Math.abs(sample));
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            return peak;
        } finally { output.disconnect(analyser); }
    });
    assert.ok(peak > 0.001, 'the authored arrangement must reach the real Web Audio output');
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
    const failure = await submit(home, compose);
    assert.equal(failure.retry, true);
    assert.equal(failure.builtInAvailable, true);
    const failedDoc = requests.at(-1).codingContext.document;
    const failedAt = results.length;
    await button('Retry').click();
    await until(() => results.length > failedAt && results.at(-1)?.retry, 'provider retry');
    assert.equal(requests.at(-1).codingContext.document.sourceHash, failedDoc.sourceHash);
    const beforeLocal = completions.length;
    await page.getByRole('button', { name: 'Try built-in take', exact: true }).click();
    await until(() => results.at(-1)?.author === 'builtin', 'explicit local choice');
    const local = results.at(-1);
    assert.equal(local.bpm, 96);
    assert.match(local.tracks.melody, /piano/);
    assert.match(local.tracks.bass, /note\(/);
    assert.doesNotMatch(local.tracks.drums, /\b(?:bd|kick)\b/i);
    assert.equal(completions.length, beforeLocal, 'choosing local never contacts OpenRouter');
    console.log('Studio and Home coding chat passed with a mocked OpenRouter transport. Measured master peak: ' + peak.toFixed(4));
} finally {
    await browser.close();
}

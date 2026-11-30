import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function checkChannelMixer({ evaluate, click, send, waitFor, evidenceDirectory }) {
    const find = selector => `document.querySelector(${JSON.stringify(selector)})`;
    const rack = 'section[aria-label="Track drafts in Code"]';
    const button = (label, scope = rack) => `Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(label)})`;
    const editor = find('#studio-draft-code');
    const source = `note(m("c2*4")).s("triangle").sustain(0.5).gain(0.4)`;
    const variation = `note(m("c3*4")).s("sine").sustain(0.5).gain(0.4)`;
    const applied = track => evaluate(find('[aria-label="Track sources"] [data-channel="' + track + '"] code') + '.textContent');
    const clickNamed = (name, scope = '') => click(find(scope + '[aria-label="' + name + '"]'));
    const draftSource = async (text) => {
        await click(editor);
        await evaluate(`${editor}.select()`);
        await send('Input.insertText', { text });
        assert.equal(await evaluate(editor + '.value'), text);
    };
    const editBass = () => click(button('Edit Bass source'));
    const codeTab = name => button(name, '.wb-code .wb-segments');
    const fullSource = find('#strudel-code-editor');
    const masterPlaying = `Boolean(document.querySelector('[data-studio-main-transport="playing"]'))`;
    const main = '[aria-label="Live session transport"] ';
    await clickNamed('Code', 'nav[aria-label="Studio workspaces"] ');
    await waitFor(() => evaluate(`Boolean(${fullSource}?.getClientRects().length && ${fullSource}.value.trim())`), 'source editor is available before audition');
    async function writeFullMix(code) {
        await evaluate(`${fullSource}.focus(); ${fullSource}.select()`);
        await send('Input.insertText', { text: code });
        assert.equal(await evaluate(fullSource + '.value'), code);
    }
    const firstMix = 'note("a4*4").s("sine").sustain(0.8).gain(0.25)';
    await writeFullMix(firstMix);
    await click(codeTab('Channel rack'));
    await click(codeTab('Code editor'));
    assert.equal(await evaluate(fullSource + '.value'), firstMix, 'An unsent Strudel edit survives switching to the rack and back');
    const masterMeter = () => evaluate(`(async () => window.aetherAudioQA ? (await window.aetherAudioQA.report(0.25, ['master'])).master : null)()`);
    const hear = hz => waitFor(async () => {
        const measured = await masterMeter();
        return measured && measured.peakDbfs > -60 && Math.abs(measured.peakFrequencyHz - hz) < 17 && measured.peakFrequencyHz;
    }, 'live-coded master at ' + hz + ' Hz', 45000);
    await click(button('Run mix', '.wb-source'));
    const firstPitch = await hear(440);
    await writeFullMix([
        'stack(',
        '  // Lead with a quiet octave underneath',
        '  note("c5*4").s("sine").sustain(0.8).gain(0.25),',
        '  note("c4*4").s("triangle").gain(0.02)',
        ')',
    ].join('\n'));
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', modifiers: 2, windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', modifiers: 2, windowsVirtualKeyCode: 13 });
    const secondPitch = await hear(523.25);
    await clickNamed('Stop', '.wb-transport ');
    await waitFor(async () => (await masterMeter()).peakDbfs < -70, 'manual code stopped at the audio output');
    console.log(`Live code passed. Run mix produced ${firstPitch.toFixed(1)} Hz, Ctrl+Enter applied the edit at ${secondPitch.toFixed(1)} Hz, and Stop silenced the master.`);
    await click(codeTab('Channel rack'));
    if (await evaluate(`document.querySelector('[aria-label="Transport mode"] [aria-pressed="true"]')?.textContent?.trim() !== 'PAT'`)) {
        await click(`Array.from(document.querySelectorAll('[aria-label="Transport mode"] button')).find(el => el.getClientRects().length && el.textContent.trim() === 'PAT')`);
    }
    await waitFor(() => evaluate(`${find('[aria-label="Track sources"]')}?.children.length === 5`), 'five source rows');
    const tracks = ['drums', 'bass', 'melody', 'voice', 'fx'];
    const before = Object.fromEntries(await Promise.all(tracks.map(async track => [track, await applied(track)])));
    await clickNamed('Select Bass source');
    await editBass();
    await draftSource(source);
    await click(button('Apply draft'));
    await waitFor(async () => (await applied('bass')) === source, 'bass expression committed');
    assert.equal(await evaluate(masterPlaying), false);
    await clickNamed('Play', main);
    await waitFor(() => evaluate(masterPlaying), 'native playback started', 45000);
    const mixer = '[aria-label="Live mixer"] ';
    const meter = find('[aria-label="Bass peak level"]');
    const peak = async () => Number.parseFloat(await evaluate(meter + '.textContent'));
    const peakDbfs = await waitFor(async () => {
        const value = await peak();
        return value > -65 && value;
    }, 'measured bass bus', 20000);
    await editBass();
    await draftSource(variation);
    await click(button('Audition next bar'));
    await waitFor(() => evaluate(`Boolean(${button('Return to original')})`), 'audition queued');
    assert.equal(await applied('bass'), source);
    // The note doubles in frequency. Measure the actual stem to verify the queued substitution is heard.
    const pitch = await waitFor(async () => {
        const hz = await evaluate(`(async () => (await window.aetherAudioQA.report(0.28, ['bass'])).bass.peakFrequencyHz)()`);
        return hz > 115 && hz < 145 && hz;
    }, 'audition sounding at C3', 15000);
    await click(button('Apply draft'));
    await waitFor(async () => (await applied('bass')) === variation, 'audition committed');
    const gain = find('[aria-label="Bass gain"]');
    await click(gain);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await waitFor(() => evaluate(gain + '.value === "0"'), 'bass fader muted');
    await waitFor(async () => (await peak()) < -70, 'bass stem became quiet', 15000);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await waitFor(async () => (await peak()) > -65, 'bass signal restored', 15000);
    await clickNamed('Solo Bass', mixer);
    assert.equal(await evaluate(find(mixer + '[aria-label="Solo Bass"]') + '.getAttribute("aria-pressed")'), 'true');
    await clickNamed('Solo Bass', mixer);
    await clickNamed('Mute Bass', mixer);
    assert.equal(await evaluate(find(mixer + '[aria-label="Mute Bass"]') + '.getAttribute("aria-pressed")'), 'true');
    await clickNamed('Mute Bass', mixer);
    await clickNamed('Inspect Bass effects');
    assert.ok(await evaluate(`Boolean(${find('[aria-label="Bass low-pass"]')})`));
    await waitFor(async () => (await peak()) > -65, 'unmuted bass measured');
    if (evidenceDirectory) {
        await mkdir(evidenceDirectory, { recursive: true });
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(evidenceDirectory, 'active-mixer.png'), Buffer.from(data, 'base64'));
    }
    await click(button('Undo'));
    await waitFor(async () => (await applied('bass')) === source, 'manual undo restored previous bass expression');
    for (const track of tracks.filter(track => track !== 'bass')) assert.equal(await applied(track), before[track]);
    await clickNamed('Stop', main);
    await waitFor(() => evaluate('!' + masterPlaying), 'stopped main transport');
    console.log(`Channel rack and live mixer passed. Five tracks, bass edit/apply, non-destructive audition measured at ${pitch.toFixed(1)} Hz, gain to silence and back, measured peak ${peakDbfs.toFixed(1)} dBFS, mute/solo, selected effects and exact undo.`);
}

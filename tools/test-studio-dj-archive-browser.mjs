import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] ?? 'http://127.0.0.1:3227');
const qa = await launchGardenBrowser({origin, disableWebGL: true});
const {page} = qa;
const url = origin + '/?room=dj-archive-' + Date.now() + '#studio=dj';
const recorder = page.getByRole('region', {name:'DJ mix recorder'});
const deck = page.getByRole('region', {name:'Deck A', exact:true});
const button = name => recorder.getByRole('button', {name, exact:true});
const list = recorder.getByLabel('Saved DJ take');
const download = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()]);
    return readFile(await file.path());
};
async function record(seconds) {
    await recorder.getByLabel('Recording duration (seconds)').fill(String(seconds));
    await button('Start recording').click();
    await button('Stop recording').waitFor();
    await button('Download WAV').waitFor();
    const id = await list.inputValue();
    const [wave, cues] = [await download('Download WAV'), await download('Download cue sheet')];
    const cueSheet = JSON.parse(cues);
    assert.equal(cueSheet.stopReason, 'limit');
    assert.ok(Math.abs(cueSheet.durationSeconds - seconds) < 1 / cueSheet.sampleRate);
    assert.equal(wave.length, 44 + 4 * cueSheet.frames);
    assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
    assert.ok(wave.subarray(44).some(byte => byte !== 0), 'DJ output was silent');
    return { id, wave, cues };
}
try {
    await page.goto(url, {waitUntil:'domcontentloaded'});
    await deck.getByRole('button', {name:'Play',exact:true}).click();
    const first = await record(2.25);
    const second = await record(2.75);
    assert.notEqual(first.id, second.id);
    await page.reload({waitUntil:'domcontentloaded'});
    for (const saved of [first, second]) {
        await list.selectOption(saved.id);
        assert.deepEqual(await download('Download WAV'), saved.wave);
        assert.deepEqual(await download('Download cue sheet'), saved.cues);
    }
    console.log(JSON.stringify({takes:2, independentIds:true, durationSeconds:[2.25,2.75], masterAndCuesMatchAfterReload:true}));
} finally {
    await qa.close();
}

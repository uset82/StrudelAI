import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3217');
const qa = await launchGardenBrowser({origin, disableWebGL:true});
const {page} = qa;
page.setDefaultTimeout(30000);
const room = origin + '/?room=take-archive-' + Date.now() + '#studio=code';
const saved = page.getByLabel('Saved take', {exact:true});
async function download(label) {
    console.log('Downloading with', label);
    const [file] = await Promise.all([
        page.waitForEvent('download', {timeout:40000}),
        page.getByRole('button',{name:label, exact:true}).click(),
    ]);
    return {name:file.suggestedFilename(), bytes:await readFile(await file.path())};
}
function verifyStereoWavBuffer(bytes) {
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF', 'WAV must start with RIFF');
    assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WAVE', 'WAV must declare WAVE format');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 12;
    let channels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataSize = 0;
    while (offset + 8 <= bytes.byteLength) {
        const chunkId = bytes.subarray(offset, offset + 4).toString('ascii');
        const chunkSize = view.getUint32(offset + 4, true);
        if (chunkId === 'fmt ') {
            const audioFormat = view.getUint16(offset + 8, true);
            assert.equal(audioFormat, 1, 'WAV must be uncompressed PCM (format 1)');
            channels = view.getUint16(offset + 10, true);
            sampleRate = view.getUint32(offset + 12, true);
            bitsPerSample = view.getUint16(offset + 22, true);
        } else if (chunkId === 'data') {
            dataOffset = offset + 8;
            dataSize = chunkSize;
            break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
    }
    assert.equal(channels, 2, 'WAV master must be stereo (2 channels)');
    assert.ok(sampleRate >= 44100, `WAV sampleRate (${sampleRate}) must be >= 44.1 kHz`);
    assert.equal(bitsPerSample, 16, 'WAV master must be 16-bit PCM');
    assert.ok(dataOffset > 0 && dataSize > 4096, 'WAV data chunk must contain captured audio frames');
    const sampleCount = Math.min(Math.floor(dataSize / 2), Math.floor((bytes.byteLength - dataOffset) / 2));
    let sumSq = 0;
    for (let i = 0; i < sampleCount; i++) {
        const s = view.getInt16(dataOffset + i * 2, true) / 32768;
        sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, sampleCount));
    assert.ok(rms > 0.001, `WAV PCM RMS (${rms}) must be non-silent (> 0.001)`);
    return { channels, sampleRate, bitsPerSample, rms };
}

async function record(note, { withVideo = false } = {}) {
    const source = 'stack(\n // bass\n note("' + note + '*8").s("sine").gain(.3).release(.04)\n)';
    await page.locator('#strudel-code-editor').fill(source);
    if (withVideo) {
        await page.locator('[data-live-record-video]').check();
    } else {
        await page.locator('[data-live-record-video]').uncheck();
    }
    const existingIds = await saved.locator('option').evaluateAll(options => options.map(o => o.value)).catch(() => []);
    let autoDownloaded = false;
    const onAuto = () => { autoDownloaded = true; };
    page.on('download', onAuto);
    await page.getByRole('button',{name:'Start recorded take', exact:true}).click();
    await page.locator('[data-live-take] summary').getByText('Ended', {exact:true}).waitFor({timeout:40000});
    await page.waitForFunction(prevCount => document.querySelectorAll('select[aria-label="Saved take"] option').length > prevCount, existingIds.length);
    assert.equal(autoDownloaded, false, 'F-013: takes stay in archive and must not auto-download by default');
    page.off('download', onAuto);
    const allIds = await saved.locator('option').evaluateAll(options => options.map(o => o.value));
    const id = allIds.find(opt => !existingIds.includes(opt)) ?? allIds[0];
    await saved.selectOption(id);
    const master = await download('Download master');
    assert.match(master.name,/\.webm$/);
    assert.equal(master.bytes.subarray(0,4).toString('hex'),'1a45dfa3');
    const wav = await download('Download WAV master');
    assert.match(wav.name, /\.wav$/);
    const wavInfo = verifyStereoWavBuffer(wav.bytes);
    let video = null;
    if (withVideo) {
        video = await download('Download video (with audio)');
        assert.match(video.name, /-showcase\.(mp4|webm)$/);
        assert.ok(video.bytes.length > 1024, 'Showcase video blob must be non-empty');
        const videoAudioRms = await page.evaluate(async bytes => {
            const context = new AudioContext();
            try {
                const buffer = await context.decodeAudioData(Uint8Array.from(bytes).buffer);
                return Math.sqrt(buffer.getChannelData(0).reduce((sum, x) => sum + x * x, 0) / buffer.length);
            } finally { await context.close(); }
        }, [...video.bytes]);
        assert.ok(videoAudioRms > 0.001, `Showcase video must contain non-silent audio track (RMS=${videoAudioRms})`);
        await page.locator('[data-live-record-video]').uncheck();
    }
    const logged = await download('Download take log');
    const log = JSON.parse(logged.bytes.toString());
    assert.equal(log.takeId,id);
    assert.equal(log.start.source,source);
    assert.equal(log.state,'ended');
    assert.equal(typeof log.start.startedAtMs, 'number', 'TakeStart must record startedAtMs wall-clock timestamp');
    assert.equal(typeof log.start.downbeatAtMs, 'number', 'TakeStart must record downbeatAtMs wall-clock timestamp');
    assert.equal(typeof log.start.endedAtMs, 'number', 'TakeStart must record endedAtMs wall-clock timestamp');
    assert.ok(log.start.endedAtMs >= log.start.downbeatAtMs, 'endedAtMs must be >= downbeatAtMs');
    return {master,wav,wavInfo,video,logged,id};
}
try {
    await page.goto(room,{waitUntil:'domcontentloaded'});
    await page.getByLabel('Live take controls').click();
    await page.getByLabel('Length (bars)').fill('2');
    await page.getByLabel('Echo tail (s)').fill('.2');
    const first = await record('c3');
    const second = await record('e4', { withVideo: true });
    assert.notEqual(first.id,second.id);

    // F-013: Check takes NEVER auto-download even when Auto-download masters is enabled.
    await page.locator('[data-live-auto-download]').check();
    await page.locator('[data-live-check-take]').check();
    let checkAutoDownloaded = false;
    const onCheckDl = () => { checkAutoDownloaded = true; };
    page.on('download', onCheckDl);
    await page.getByLabel('Length (bars)').fill('1');
    await page.getByRole('button', { name: 'Start recorded take', exact: true }).click();
    await page.locator('[data-live-take] summary').getByText('Ended', { exact: true }).waitFor({ timeout: 30000 });
    await page.waitForTimeout(300);
    page.off('download', onCheckDl);
    assert.equal(checkAutoDownloaded, false, 'F-013: check takes must never auto-download');
    await page.locator('[data-live-check-take]').uncheck();
    await page.locator('[data-live-auto-download]').uncheck();
    await page.getByLabel('Length (bars)').fill('2');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByLabel('Live take controls').click();
    for (const {id,master,wav,video,logged} of [first,second]) {
        await saved.selectOption(id);
        const restoredAudio = await download('Download master');
        const restoredWav = await download('Download WAV master');
        const restoredLog = await download('Download take log');
        assert.equal(restoredAudio.name, master.name);
        assert.deepEqual(restoredAudio.bytes, master.bytes);
        assert.equal(restoredWav.name, wav.name);
        assert.deepEqual(restoredWav.bytes, wav.bytes);
        assert.deepEqual(restoredLog.bytes, logged.bytes);
        if (video) {
            const restoredVideo = await download('Download video (with audio)');
            assert.equal(restoredVideo.name, video.name);
            assert.deepEqual(restoredVideo.bytes, video.bytes);
        }
        const rms = await page.evaluate(async bytes => {
            const context = new AudioContext();
            try {
                const buffer = await context.decodeAudioData(Uint8Array.from(bytes).buffer);
                return Math.sqrt(buffer.getChannelData(0).reduce((sum,x) => sum + x*x,0) / buffer.length);
            } finally { await context.close(); }
        }, [...restoredAudio.bytes]);
        assert.ok(rms > .001);
        console.log(JSON.stringify({id,bytes:restoredAudio.bytes.length,rms,exactAudioAndLogAfterReload:true}));
    }

    // Older versions kept only the last log and its opening score in localStorage.
    const legacyRoom = 'archive-legacy-' + Date.now();
    await page.evaluate(({room,log}) => {
        const key = 'strudelai:source:v1:' + room + ':confirmed-take';
        const {start,...snapshot} = log;
        delete snapshot.version;
        localStorage.setItem(key,JSON.stringify(snapshot));
        localStorage.setItem(key + ':start',JSON.stringify(start));
    },{room:legacyRoom, log:JSON.parse(first.logged.bytes)});
    await page.goto(origin + '/?room=' + legacyRoom + '#studio=code', {waitUntil:'domcontentloaded'});
    if (!await page.locator('[data-live-take]').evaluate(e => e.open)) await page.getByLabel('Live take controls').click();
    await saved.selectOption(first.id);
    assert.ok(await page.getByRole('button',{name:'Download master'}).isDisabled());
    assert.deepEqual(JSON.parse((await download('Download take log')).bytes),JSON.parse(first.logged.bytes));

    // Private browsing and exhausted storage must leave the recorder download and log accessible.
    await page.addInitScript(() => {
        const original = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function(name,...args) {
            if (name === 'strudelai-recorded-takes') throw new DOMException('Storage unavailable','QuotaExceededError');
            return original.call(this,name,...args);
        };
    });
    await page.goto(origin + '/?room=archive-temporary-' + Date.now() + '#studio=code', {waitUntil:'domcontentloaded'});
    if (!await page.locator('[data-live-take]').evaluate(e => e.open)) await page.getByLabel('Live take controls').click();
    await page.getByLabel('Length (bars)').fill('1');
    await page.getByLabel('Echo tail (s)').fill('.2');
    const temporary = await record('g3');
    await page.getByRole('status').filter({hasText:'Browser storage is unavailable'}).waitFor();
    assert.deepEqual((await download('Download master')).bytes,temporary.master.bytes);
    console.log('Earlier release log restored. Temporary master and log accessible with IndexedDB disabled.');
} catch (error) {
    console.error('Panel', await page.locator('[data-live-take]').innerText({timeout:3000}).catch(() => 'not available'));
    throw error;
} finally { await qa.close(); }

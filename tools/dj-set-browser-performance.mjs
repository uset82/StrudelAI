// Read-only browser instrumentation for the native DJ acceptance, not a replacement audio graph.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const CUES = 'strudel-dj-cue-sheet.json';
const PROJECT = 'strudel-dj-project.json';
const plan = { version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 } };

export function observeDjPerformance() {
    // Emulate output-device selection only. The production master recorder and headphone MediaStream still carry real PCM.
    if (navigator.mediaDevices) {
        const speakers = { kind: 'audiooutput', deviceId: 'default', groupId: 'qa-dj-speakers' };
        const headphones = { kind: 'audiooutput', deviceId: 'qa-dj-headphones', groupId: 'qa-dj-headphones' };
        Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [speakers, headphones], configurable: true });
        Object.defineProperty(navigator.mediaDevices, 'selectAudioOutput', { value: async () => headphones, configurable: true });
        const proto = HTMLMediaElement.prototype;
        const play = proto.play;
        Object.defineProperty(proto, 'sinkId', { get() { return this.qaDjSink ?? ''; }, configurable: true });
        Object.defineProperty(proto, 'setSinkId', { value: async function(id) { this.qaDjSink = id; }, configurable: true });
        proto.play = function() {
            if (this.qaDjSink === headphones.deviceId && this.srcObject instanceof MediaStream) {
                this.muted = true;
                window.qaDjSetCueStream = this.srcObject;
            }
            return play.call(this);
        };
    }
    const urls = new Map();
    const create = URL.createObjectURL;
    const remove = URL.revokeObjectURL;
    URL.createObjectURL = function(value) {
        const url = create.call(this, value);
        if (value instanceof Blob && ['audio/wav', 'application/json'].includes(value.type)) urls.set(url, value);
        return url;
    };
    URL.revokeObjectURL = function(url) { urls.delete(url); return remove.call(this, url); };
    const anchorClick = HTMLAnchorElement.prototype.click;
    window.qaDjSetExports = new Map();
    HTMLAnchorElement.prototype.click = function(...args) {
        const blob = urls.get(this.href);
        if (!blob || !/^strudel-dj-(?:mix\.wav|cue-sheet\.json|project\.json)$/.test(this.download)) return anchorClick.apply(this, args);
        window.qaDjSetExports.set(this.download, this.download.endsWith('.wav') ? blob : blob.text().then(JSON.parse));
    };
    window.qaDjSetWav = async (points = []) => {
        const blob = window.qaDjSetExports.get('strudel-dj-mix.wav');
        if (!blob) return null;
        const bytes = await blob.arrayBuffer();
        const data = new DataView(bytes);
        const four = at => String.fromCharCode(...new Uint8Array(bytes, at, 4));
        const channels = data.getUint16(22, true);
        const sampleRate = data.getUint32(24, true);
        const frames = data.getUint32(40, true) / (2 * channels);
        const peak = (from, to) => {
            let value = 0;
            for (let i = 44 + Math.floor(from * sampleRate) * channels * 2;
                i < Math.min(bytes.byteLength, 44 + Math.round(to * sampleRate) * channels * 2); i += 2) value = Math.max(value, Math.abs(data.getInt16(i, true)));
            return value;
        };
        return { riff: four(0), wave: four(8), channels, sampleRate, frames, bytes: bytes.byteLength,
            peak: peak(0, frames / sampleRate), peaks: points.map(at => peak(at, at + 0.25)) };
    };
}

export async function runDjBrowserPerformance({ read, click, waitFor, button, visible, send, sourceText, audioStats, buildIdePlan, importPlan, load }) {
    const transition = 'document.querySelector(\'section[aria-label="DJ phrase transition"]\')';
    const crossfader = 'document.querySelector(\'[aria-label="crossfader"]\')';
    const locatorFor = names => `Array.from((${transition}).querySelectorAll('button')).find(el => ${JSON.stringify(names)}.includes(el.textContent.trim()))`;
    const confirm = locatorFor(['Confirm next phrase', 'Confirm next bar']);
    const prepareB = locatorFor(['Prepare B at cue 1', 'Prepare Deck B at cue 1']);
    const sourceLabel = 'Deck A: Extended · Deck B: Drama';
    const metrics = () => read(`(() => {
        const level = text => text?.includes('Silent') ? -120 : Number.parseFloat(text?.replace('Channel peak: ', ''));
        const channel = name => Array.from(document.querySelectorAll('[title^="Channel peak:"]'))
            .find(el => el.parentElement.textContent.includes('CH ' + name));
        return { a: level(channel('A')?.title), b: level(channel('B')?.title),
            master: level(document.querySelector('[aria-label="DJ master peak"]')?.textContent),
            fader: Number((${crossfader})?.getAttribute('aria-valuenow')) };
    })()`);
    const audible = value => typeof value === 'number' && value > -55;
    const silent = value => typeof value === 'number' && value <= -75;
    const downloaded = name => waitFor(`browser exported ${name}`, () => read(`window.qaDjSetExports.get(${JSON.stringify(name)}) ?? null`));
    const exportedWav = async (points = []) => {
        const wav = await waitFor('scan stereo master WAV', () => read(`window.qaDjSetWav(${JSON.stringify(points)})`));
        assert.equal(wav.riff, 'RIFF');
        assert.equal(wav.wave, 'WAVE');
        assert.equal(wav.channels, 2);
        assert.equal(wav.bytes, 44 + wav.frames * 4);
        return wav;
    };
    const key = async (selector, name, code) => {
        assert.equal(await read(`(() => { const el = ${selector}; if (!el || el.disabled) return false; el.focus(); return document.activeElement === el; })()`), true);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
    };
    const setMarkers = async () => {
        const browse = 'document.querySelector(\'[aria-label="Browse library"]\')';
        const summary = visible('summary', `el.textContent.startsWith('Edit grid')`);
        // These zero markers are deliberate scheduling-fixture inputs, not measured musical downbeats.
        for (const [name, code, offset] of [['End', 35, 0], ['ArrowLeft', 37, 1]]) {
            await key(browse, name, code);
            await waitFor('select one of the two bundled recordings', () => read(`Number((${browse}).value) === Number((${browse}).max) - ${offset}`));
            if (!await read(`(${summary})?.parentElement.open`)) await click(summary, 'open beatgrid editor');
            const downbeat = visible('input[name="downbeatSec"]');
            await click(downbeat, 'focus synthetic downbeat marker');
            await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2, commands: ['selectAll'] });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
            await send('Input.insertText', { text: '0' });
            await click(button('Save grid'), 'save fixture marker');
            await waitFor('user marker retained', () => read(`(${summary})?.textContent.includes('User-supplied grid')`));
        }
    };
    const loadFixture = async portable => {
        if (portable) {
            const ide = await buildIdePlan(plan);
            assert.deepEqual(ide.result?.plan, plan);
            await importPlan(ide);
        } else await click(button('Prepare demo set'), 'prepare the same two built-in demos natively');
        await click(load, 'approve exact A/B assets');
        await waitFor('fixture order and load completion', async () => await sourceText() === sourceLabel &&
            await read(`document.querySelector('section[aria-labelledby="dj-set-drafts"]').textContent.includes('Both decks loaded and stopped')`), 40000);
        await setMarkers();
        await key(crossfader, 'Home', 36);
        await waitFor('fader on Deck A only', async () => (await metrics()).fader === -1);
    };
    const preview = async () => {
        await click(button('Preview transition'), 'review the eight-bar transition against the live grids');
        await waitFor('ready for prepared-B phrase', () => read(`Boolean((${confirm}) && !(${confirm}).disabled && /next eight-bar phrase.*deck B enters at cue 1/i.test((${transition}).textContent))`));
    };
    const ownerLaunch = async () => {
        await click(prepareB, 'prepare stopped Deck B at cue 1');
        await click(button('Play'), 'start only the leading Deck A');
        const a = await waitFor('A-only post-fader/master PCM', async () => {
            const levels = await metrics();
            return audible(levels.a) && silent(levels.b) && audible(levels.master) && levels.fader === -1 && levels;
        });
        await preview();
        assert.equal((await metrics()).fader, -1, 'review must not schedule the fader');
        assert.equal(await read(`Boolean(${button('Cancel transition')})`), false);
        await click(confirm, 'confirm one clock-scheduled eight-bar performance');
        await waitFor('one active transition', () => read(`Boolean(${button('Cancel transition')})`));
        return a;
    };
    const overlapPoint = () => waitFor('both file decks have simultaneous post-fader PCM near midpoint', async () => {
        const levels = await metrics();
        return Math.abs(levels.fader) < 0.29 && audible(levels.a) && audible(levels.b) && audible(levels.master) && levels;
    }, 40000);
    const stop = async () => {
        await click(button('Stop DJ decks'), 'stop all DJ playback and the active schedule');
        await waitFor('both decks stopped', async () => silent((await metrics()).master) &&
            !await read(`Boolean(${button('Pause')}) || Boolean(${button('Cancel transition')})`));
    };
    const cleanDownloads = () => read('window.qaDjSetExports.clear()');

    await loadFixture(false);
    await click(button('Choose headphones'), 'select emulated separate headphone output');
    await waitFor('actual headphone MediaStream', () => read('Boolean(window.qaDjSetCueStream)'));
    await read(`(() => {
        const ctx = window.getStudioAudioOutput().context;
        const source = ctx.createMediaStreamSource(window.qaDjSetCueStream);
        const meter = ctx.createAnalyser(), sink = ctx.createGain();
        meter.fftSize = 1024; sink.gain.value = 0;
        source.connect(meter).connect(sink).connect(ctx.destination);
        const buffer = new Float32Array(meter.fftSize);
        window.qaDjSetCuePeak = 0;
        const timer = setInterval(() => {
            meter.getFloatTimeDomainData(buffer);
            for (const value of buffer) window.qaDjSetCuePeak = Math.max(window.qaDjSetCuePeak, Math.abs(value));
        }, 12);
        window.qaDjSetStopCueProbe = () => { clearInterval(timer); source.disconnect(); meter.disconnect(); sink.disconnect(); };
    })()`);
    await click(button('Start recording'), 'arm a separate cue-only master control');
    await waitFor('cue-only recorder ready', () => read(`Boolean(${button('Stop recording')})`));
    await delay(170);
    await click(button('Test cue'), 'put the test tone on the real cue MediaStream only');
    const cuePeak = await waitFor('tone PCM measured on headphones', () => read('window.qaDjSetCuePeak > 0.005 && window.qaDjSetCuePeak'));
    await click(visible('[aria-label="DJ headphone cue"] input[type="checkbox"]'), 'verify the emulated cue output');
    await delay(420);
    await click(button('Turn cue off'), 'disconnect the separate headphone stream');
    await read('window.qaDjSetStopCueProbe()');
    await click(button('Stop recording'), 'finish the separate cue-only WAV');
    await click(button('Download WAV'), 'download the cue-only master WAV locally');
    const cueWav = await exportedWav();
    assert.ok(cueWav.frames >= cueWav.sampleRate / 4 && cueWav.peak <= 3, 'Headphone tone leaked into recorded master.');
    await cleanDownloads();

    await click(button('Start recording'), 'arm a full native performance recording');
    await waitFor('native performance recording ready', () => read(`Boolean(${button('Stop recording')})`));
    const aOnly = await ownerLaunch();
    const overlap = await overlapPoint();
    await waitFor('transition finishes on B', () => read(`(${transition}).textContent.includes('Transition complete. Deck B is on the master.')`), 25000);
    const bOnly = await waitFor('B-only post-fader/master PCM', async () => {
        const levels = await metrics();
        return silent(levels.a) && audible(levels.b) && audible(levels.master) && levels.fader === 1 && levels;
    });
    await delay(420);
    await stop();
    await click(button('Stop recording'), 'finish native set recording');
    await click(button('Download WAV'), 'export the actual master WAV');
    await click(button('Download cue sheet'), 'export the real cue sheet');
    await click(button('Download project JSON'), 'export the real reconstructible project');
    const [cues, project] = await Promise.all([downloaded(CUES), downloaded(PROJECT)]);
    assert.deepEqual(cues.assets.map(({ id, deck }) => [id, deck]), [[plan.decks.A, 'A'], [plan.decks.B, 'B']]);
    assert.deepEqual(cues.marks.filter(mark => mark.type === 'play').map(mark => mark.deck), ['A', 'B']);
    assert.equal(project.format, 'strudel-dj-project');
    assert.equal(project.version, 1);
    assert.deepEqual(project.plan, plan);
    assert.deepEqual(project.decks.map(({ deck, asset }) => [deck, asset.id]), [['A', plan.decks.A], ['B', plan.decks.B]]);
    assert.equal(project.transitions.length, 1);
    const [recordedFade] = project.transitions;
    assert.deepEqual(recordedFade.intent, { version: 1, ...plan.transition });
    assert.equal(recordedFade.curve, 'equal_power');
    assert.ok(Math.abs(recordedFade.durationSeconds - 16) < 0.1);
    assert.ok(recordedFade.startOffsetSeconds > 0 && recordedFade.startOffsetSeconds + recordedFade.durationSeconds < cues.durationSeconds);
    assert.doesNotMatch(JSON.stringify(project), /\/dj-demo\/|\.(?:mp3|wav)\b|(?:blob|data|file):|sourceFile|ownerToken|bearer/i);
    const wav = await exportedWav([recordedFade.startOffsetSeconds - 0.50, recordedFade.startOffsetSeconds + 8, recordedFade.startOffsetSeconds + 16]);
    assert.equal(wav.frames, cues.frames);
    assert.equal(wav.sampleRate, cues.sampleRate);
    assert.ok(wav.peak < 32767 && wav.peaks.every(value => value > 30), 'Recorder should contain signal before, during, and after the fade without clipping.');

    // Recreate the same plan with the IDE CLI and replay the result in the browser. Gestures still own all audio.
    await loadFixture(true);
    await ownerLaunch();
    const cancelledAt = await overlapPoint();
    await stop();
    const starts = (await audioStats()).realtimeBuffers;
    const deadline = Date.now() + 17_000; // beyond even the whole unattended fade, not just until the next render
    let tailSamples = 0;
    let tailPeakDbfs = -120;
    while (Date.now() < deadline) {
        const level = await metrics();
        assert.ok(silent(level.master) && silent(level.a) && silent(level.b), 'A discarded transition restarted or leaked deck audio after Stop.');
        assert.equal((await audioStats()).realtimeBuffers, starts, 'A discarded callback started a new audio buffer.');
        tailPeakDbfs = Math.max(tailPeakDbfs, level.master);
        tailSamples++;
        await delay(180);
    }
    assert.equal(await read(`Boolean(${button('Pause')}) || Boolean(${button('Cancel transition')})`), false);

    // A separate take keeps this exercise out of the measured transition and its cue sheet.
    const loop = { enabled: true, startSec: 1.25, endSec: 2.75 };
    const loopPanel = 'section[aria-label="DJ source and loop draft"]';
    const loopReadout = visible('[aria-label="DJ reviewed loops"]');
    await click(visible(loopPanel + ' summary'), 'open the local loop proposal');
    await click(visible(loopPanel + ' textarea'), 'enter a reviewed loop for the included A source');
    await send('Input.insertText', { text: JSON.stringify({ version: 1, deck: 'A', sourceId: plan.decks.A, loop }) });
    await click(button('Review source and loop'), 'review the loop without playing it');
    await waitFor('loop is staged but not applied', () => read(`Boolean(${button('Apply source and loop')}) && (${loopReadout}).textContent === 'A: off; B: off'`));
    await click(button('Apply source and loop'), 'approve the stopped A deck loop');
    await waitFor('only A has the selected loop', () => read(`(${loopReadout}).textContent === 'A: 1.25–2.75 s (on); B: off'`));
    await cleanDownloads();
    await click(button('Start recording'), 'record the loop configuration separately from the measured performance');
    await waitFor('loop project recorder ready', () => read(`Boolean(${button('Stop recording')})`));
    // The recorder arms before the first captured frame. Exercise the pad inside
    // the take, and hold it across audio-clock ticks as a musician would.
    await delay(250);
    const bMode = visible('button', `el.textContent.trim() === 'Loop' && el.parentElement.querySelector('[aria-label="B shift"]')`);
    await click(bMode, 'choose loop pads on Deck B');
    const bPad = visible('button[aria-label="B pad 1"]');
    const point = await waitFor('first B loop pad is reachable', () => read(`(() => {
        const pad = ${bPad};
        if (!pad) return null;
        pad.scrollIntoView({ block: 'center' });
        const r = pad.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        return pad.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`));
    await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
    let heldLoop;
    try {
        heldLoop = await waitFor('B loop active while its pad is held', async () => {
            const value = await read(`(${loopReadout}).textContent`);
            const match = /^A: 1\.25–2\.75 s \(on\); B: ([\d.]+)–([\d.]+) s \(on\)$/.exec(value);
            return match && { enabled: true, startSec: Number(match[1]), endSec: Number(match[2]) };
        });
        await delay(250);
    } finally {
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }
    await waitFor('releasing the B pad clears only B', () => read(`(${loopReadout}).textContent === 'A: 1.25–2.75 s (on); B: off'`));
    await click(button('Stop DJ decks'), 'stop Deck B before ending the take');
    await delay(150);
    await click(button('Stop recording'), 'finish the loop project recording');
    await click(button('Download project JSON'), 'download the project with the reviewed loop');
    const withLoop = await downloaded(PROJECT);
    assert.equal(withLoop.version, 1);
    assert.deepEqual(withLoop.decks.map(({ deck, asset, initial }) => [deck, asset.id, initial.loop]),
        [['A', plan.decks.A, loop], ['B', plan.decks.B, null]], 'Only the approved deck should export its exact loop.');
    assert.deepEqual(withLoop.edits.map(e => [e.deck, e.settings.loop]), [['B', heldLoop], ['B', null]]);
    const [held, cleared] = withLoop.edits;
    assert.ok(held.offsetSeconds >= 0 && held.offsetSeconds < cleared.offsetSeconds && cleared.offsetSeconds <= withLoop.durationSeconds,
        `Loop changes must be ordered within the WAV: hold=${held.offsetSeconds}, clear=${cleared.offsetSeconds}, duration=${withLoop.durationSeconds}.`);

    // The approved fictional file is audible media only inside this test tab. The browser export must not retain its name.
    const privateFixtureName = 'qa-private-unpublished-file.wav';
    const sourcePanel = 'document.querySelector(\'section[aria-label="DJ audio sources"]\')';
    await click(`${sourcePanel}.querySelector('input[type="checkbox"]')`, 'authorize local test media import');
    await read(`(() => {
        const samples = 16000, buffer = new ArrayBuffer(44 + samples * 2), data = new DataView(buffer);
        const text = (at, value) => { for (const ch of value) data.setUint8(at++, ch.charCodeAt(0)); };
        text(0, 'RIFF'); data.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
        data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, 16000, true);
        data.setUint32(28, 32000, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
        text(36, 'data'); data.setUint32(40, samples * 2, true);
        for (let i = 0; i < samples; i++) data.setInt16(44 + i * 2, 1000 * Math.sin(i * 2 * Math.PI * 440 / 16000), true);
        const transfer = new DataTransfer();
        transfer.items.add(new File([buffer], ${JSON.stringify(privateFixtureName)}, { type: 'audio/wav' }));
        (${sourcePanel}).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    })()`);
    await waitFor('local fixture appears in library after explicit import', () => read(`(${sourcePanel}).textContent.includes('Recording added to the library')`));
    await click(visible('[aria-label="Load deck A"]'), 'assign the fictional local WAV to Deck A');
    await waitFor('fictional filename visible in the live mixer only', async () => /qa-private-unpublished-file/.test(await sourceText()));
    await click(visible('section[aria-label="DJ mix recorder"] input[type="checkbox"]'), 'authorize local project/recording export');
    await cleanDownloads();
    await click(button('Start recording'), 'arm a short local-media project export');
    await waitFor('local fixture record ready', () => read(`Boolean(${button('Stop recording')})`));
    await delay(500);
    await click(button('Stop recording'), 'finish the local-media project fixture');
    await click(button('Download project JSON'), 'export actual project with a private recording reference');
    const relink = await downloaded(PROJECT);
    assert.equal(relink.plan, null, 'a replaced demo no longer matches the saved two-demo plan');
    assert.deepEqual(relink.decks[0].asset, { id: 'relink-A', source: 'local', relinkRequired: true });
    assert.equal(relink.decks[0].initial.loop, null, 'Replacing a source must not export the previous source’s loop.');
    assert.doesNotMatch(JSON.stringify(relink), /qa-private-unpublished-file|\/dj-demo\/|\.(?:mp3|wav)\b|(?:blob|data|file):|sourceFile/i);

    return { orderedSources: ['Extended', 'Drama'], seconds: recordedFade.durationSeconds, aOnly, overlap, bOnly,
        masterWav: { frames: wav.frames, sampleRate: wav.sampleRate, windowPeaks: wav.peaks }, cuePeak, cueOnlyMasterInt16Peak: cueWav.peak,
        projectJson: { version: project.version, plan: project.plan, transitions: project.transitions.length,
            reviewedLoop: withLoop.decks[0].initial.loop, privateFileRelink: true },
        earlyStop: { fader: cancelledAt.fader, tailSamples, tailPeakDbfs, restarted: false } };
}

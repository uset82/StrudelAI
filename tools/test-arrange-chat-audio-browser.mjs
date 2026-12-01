// Chromium Web Audio + EBU R128 QA harness for Arrange-Chat Beats & Tempo Alignment (AG-04).
// Run against a local Studio server:
//   node --import tsx tools/test-arrange-chat-audio-browser.mjs http://127.0.0.1:3000
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.match(origin.hostname, /^(127\.0\.0\.1|localhost)$/);
const outDir = resolve(process.argv[3] ?? 'docs/design/studio-ui/verification/arrange-chat/antigravity');
const listenDir = join(outDir, 'listening');
await mkdir(listenDir, { recursive: true });

const exe = process.env.AETHER_QA_BROWSER ?? [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
assert.ok(exe, 'Chromium or Edge executable is required');

const tmp = await mkdtemp(join(tmpdir(), 'arrange-chat-audio-qa-'));
const browser = spawn(exe, [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--no-proxy-server',
    '--remote-debugging-port=0', '--window-size=1440,900', '--user-data-dir=' + tmp, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });

let socket;
async function until(label, fn, timeout = 25000) {
    const start = Date.now();
    let cause;
    while (Date.now() - start < timeout) {
        try {
            const v = await fn();
            if (v) return v;
        } catch (err) {
            cause = err;
        }
        await delay(100);
    }
    throw new Error('Timed out waiting for ' + label + (cause ? ': ' + cause.message : ''));
}

function installAudioTap() {
    const original = AudioNode.prototype.connect;
    const tap = window.__arrangeAudioQa = { contexts: [], mic: 0, armed: false };
    AudioNode.prototype.connect = function (dest, ...rest) {
        const entry = tap.contexts.find(e => e.ctx === this.context);
        if (entry && dest === this.context.destination && this !== entry.proc) {
            original.call(this, entry.proc, rest[0] ?? 0, 0);
        }
        return original.call(this, dest, ...rest);
    };
    const Native = window.AudioContext;
    window.AudioContext = new Proxy(Native, {
        construct(target, args, ctor) {
            const ctx = Reflect.construct(target, args, ctor);
            const proc = ctx.createScriptProcessor(1024, 1, 1);
            const entry = { ctx, proc, chunks: [] };
            tap.contexts.push(entry);
            proc.onaudioprocess = ev => {
                if (tap.armed) entry.chunks.push(ev.inputBuffer.getChannelData(0).slice());
            };
            original.call(proc, ctx.destination);
            return ctx;
        },
    });
    if ('webkitAudioContext' in window) window.webkitAudioContext = window.AudioContext;
    if (navigator.mediaDevices) {
        const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = (...a) => { tap.mic++; return get(...a); };
    }
}

try {
    const port = await until('Chromium debug port', async () => (await readFile(join(tmp, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const page = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(p => p.type === 'page');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, 'open');
    const pending = new Map();
    let seq = 0;
    const send = (method, params = {}) => new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { res, rej });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.onmessage = ({ data }) => {
        const msg = JSON.parse(data);
        const hit = pending.get(msg.id);
        if (!hit) return;
        pending.delete(msg.id);
        if (msg.error) hit.rej(new Error(msg.error.message)); else hit.res(msg.result);
    };
    const evaluate = async (fn, ...args) => {
        const r = await send('Runtime.evaluate', {
            expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')',
            userGesture: true,
            returnByValue: true,
            awaitPromise: true,
        });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };

    const clickSelector = async (selector, label) => {
        const pt = await until(label, () => evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el || !el.getClientRects().length || el.disabled) return null;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, selector));
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    };

    const captureSongWindow = async (wavName, durationMs = 3200) => {
        await clickSelector('.wb-transport-controls .wb-play', 'Play SONG arrangement');
        await until('AudioContext running', () => evaluate(() =>
            window.__arrangeAudioQa.contexts.some(c => c.ctx.state === 'running')));
        await evaluate(() => {
            for (const c of window.__arrangeAudioQa.contexts) c.chunks = [];
            window.__arrangeAudioQa.armed = true;
        });
        await delay(durationMs);
        const captured = await evaluate(() => {
            window.__arrangeAudioQa.armed = false;
            document.querySelector('.wb-transport-controls button[aria-label="Stop"]')?.click();
            const active = [...window.__arrangeAudioQa.contexts].reverse().find(c => c.chunks.length > 0);
            if (!active) return null;
            const len = active.chunks.reduce((n, c) => n + c.length, 0);
            const pcm = new Float32Array(len);
            let pos = 0;
            for (const c of active.chunks) { pcm.set(c, pos); pos += c.length; }
            let sumSq = 0;
            let maxAbs = 0;
            for (let i = 0; i < len; i++) {
                const a = Math.abs(pcm[i]);
                if (a > maxAbs) maxAbs = a;
                sumSq += pcm[i] * pcm[i];
            }
            const s16 = new Int16Array(len);
            for (let i = 0; i < len; i++) s16[i] = Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767);
            const bytes = new Uint8Array(s16.buffer);
            let raw = '';
            for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
            return {
                data: btoa(raw),
                sampleRate: active.ctx.sampleRate,
                samples: len,
                rmsDbfs: sumSq > 0 ? 20 * Math.log10(Math.sqrt(sumSq / len)) : -120,
                samplePeakDbfs: maxAbs > 0 ? 20 * Math.log10(maxAbs) : -120,
            };
        });
        assert.ok(captured && captured.samples > 10000, `Expected captured SONG audio for ${wavName}`);
        const rawPath = join(tmp, `${wavName}.s16`);
        const wavPath = join(listenDir, `${wavName}.wav`);
        await writeFile(rawPath, Buffer.from(captured.data, 'base64'));
        spawnSync('ffmpeg', [
            '-y', '-hide_banner', '-loglevel', 'error',
            '-f', 's16le', '-ar', String(captured.sampleRate), '-ac', '1', '-i', rawPath,
            wavPath,
        ], { encoding: 'utf8' });
        const meter = spawnSync('ffmpeg', [
            '-hide_banner', '-loglevel', 'info',
            '-i', wavPath, '-af', 'ebur128=peak=true', '-f', 'null', '-',
        ], { encoding: 'utf8' });
        const tail = meter.stderr.slice(meter.stderr.lastIndexOf('Summary:'));
        const integratedLufs = Number(tail.match(/I:\s*(-?[\d.]+) LUFS/)?.[1]);
        const truePeakDbfs = Number(tail.match(/Peak:\s*(-?[\d.]+) dBFS/)?.[1]);
        return {
            wavFile: `listening/${wavName}.wav`,
            sampleRate: captured.sampleRate,
            samples: captured.samples,
            rmsDbfs: Number(captured.rmsDbfs.toFixed(2)),
            samplePeakDbfs: Number(captured.samplePeakDbfs.toFixed(2)),
            integratedLufs,
            truePeakDbfs,
        };
    };

    const sendChat = async (prompt) => {
        const pt = await until('visible chat input', () => evaluate(() => {
            const el = [...document.querySelectorAll('input[aria-label="Chat command input"]')].find(n => n.getClientRects().length);
            if (!el) return null;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }));
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
        await evaluate(() => {
            const inp = [...document.querySelectorAll('input[aria-label="Chat command input"]')].find(n => n.getClientRects().length);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await send('Input.insertText', { text: prompt });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    };

    const readArrangeSnapshot = () => evaluate(() => {
        const clips = [...document.querySelectorAll('[data-clip-id]')].map(el => ({
            id: el.getAttribute('data-clip-id'),
            aria: el.getAttribute('aria-label'),
            lane: el.closest('[data-lane-row]')?.getAttribute('data-lane-row'),
            events: Number(el.querySelector('.playlist-clip-events')?.getAttribute('data-event-count') ?? 0),
            voices: el.querySelector('.playlist-clip-events')?.getAttribute('data-voices') ?? null,
            svgPathHash: (el.querySelector('.playlist-clip-events path:not(.playlist-clip-row-guide)')?.getAttribute('d') ?? '').slice(0, 180),
        }));
        const songBpm = Number(document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value ?? 0);
        const driftPill = document.querySelector('.playlist-bpm-drift')?.textContent?.trim() ?? null;
        const strips = [...document.querySelectorAll('.playlist-strip')].map(s => ({
            name: s.querySelector('.playlist-strip-name')?.textContent?.trim(),
            db: s.querySelector('output')?.textContent?.trim(),
            filter: s.querySelector('.playlist-strip-filter')?.textContent?.trim() ?? null,
        }));
        const cardText = document.querySelector('[data-arrange-card]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
        return { clips, songBpm, driftPill, strips, cardText };
    });

    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installAudioTap.toString() + ')()' });
    await send('Page.navigate', { url: origin.origin + '/?room=arrange-chat-qa-' + Date.now() + '#studio=arrange' });
    await until('Arrange Playlist mounted', () => evaluate(() => Boolean(document.querySelector('.studio-playlist [data-clip-id]'))));

    // 1. Cold navigation check
    const cold = await evaluate(() => ({ contexts: window.__arrangeAudioQa.contexts.length, mic: window.__arrangeAudioQa.mic }));
    assert.deepEqual(cold, { contexts: 0, mic: 0 }, 'Cold Arrange navigation must create 0 AudioContexts and 0 mic requests');

    // 2. Establish 132 BPM rock arrangement via "play some rock at 132 bpm" (exact CHATOBEATS.png starter), then set SONG tempo to 120 BPM
    await sendChat('play some rock at 132 bpm');
    await until('rock arrangement synced at 132 BPM', () => evaluate(() => {
        const sendBusy = document.querySelector('button.wb-generate')?.disabled;
        const songBpm = Number(document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value ?? 0);
        const card = document.querySelector('[data-arrange-card]');
        return !sendBusy && (songBpm === 132 || Boolean(card));
    }), 35000);
    // Ensure Playlist clips reflect the 132 BPM rock session if not already synced
    await evaluate(() => {
        const btn = document.querySelector('button[aria-label="Sync session to Playlist"]');
        if (btn && !btn.disabled) btn.click();
    });
    await delay(300);

    // Set Playlist SONG tempo away from PAT (120 BPM when PAT != 120, reproducing CHATOBEATS.png)
    const syncedSongBpm = await evaluate(() =>
        Number(document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value ?? 132));
    const mismatchSongBpm = syncedSongBpm === 120 ? 108 : 120;
    await evaluate((val) => {
        const el = document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(val));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.focus();
    }, mismatchSongBpm);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await delay(250);

    const beforeSnap = await readArrangeSnapshot();
    assert.equal(beforeSnap.songBpm, mismatchSongBpm, `SONG tempo starts at ${mismatchSongBpm} BPM while PAT is ${syncedSongBpm} BPM`);
    assert.match(beforeSnap.driftPill ?? '', new RegExp(`PAT \\d+ · SONG ${mismatchSongBpm} BPM`), 'Drift pill shows PAT vs SONG BPM mismatch');

    // Capture SONG audio BEFORE "add more beats to the drums"
    const audioBefore = await captureSongWindow('song-before-drums', 3200);
    assert.ok(audioBefore.truePeakDbfs < -1.0, `Expected pre-edit truePeak < -1.0 dBFS, got ${audioBefore.truePeakDbfs}`);
    assert.ok(audioBefore.rmsDbfs > -55, `Expected audible SONG mix before edit, got ${audioBefore.rmsDbfs} dBFS`);

    // 3. Send "add more beats to the drums"
    await evaluate(() => {
        document.querySelector('[data-arrange-card] button[aria-label="Dismiss arrangement update"]')?.click();
    });
    await sendChat('add more beats to the drums');
    await until('ArrangeChatCard updated for drums edit', () => evaluate(() => {
        const card = document.querySelector('[data-arrange-card]');
        return card && /Apply \d+ BPM|Arrange updated/i.test(card.textContent ?? '');
    }), 30000);
    await delay(300);

    const afterSnap = await readArrangeSnapshot();
    const drumsBefore = beforeSnap.clips.find(c => /Drums/i.test(c.aria ?? ''));
    const drumsAfter = afterSnap.clips.find(c => /Drums/i.test(c.aria ?? ''));
    const bassBefore = beforeSnap.clips.find(c => /Bass/i.test(c.aria ?? ''));
    const bassAfter = afterSnap.clips.find(c => /Bass/i.test(c.aria ?? ''));
    const guitarBefore = beforeSnap.clips.find(c => /Guitar/i.test(c.aria ?? ''));
    const guitarAfter = afterSnap.clips.find(c => /Guitar/i.test(c.aria ?? ''));

    assert.ok(drumsBefore && drumsAfter, 'Drums clip exists before and after');
    assert.ok(drumsAfter.events > drumsBefore.events || drumsAfter.voices !== drumsBefore.voices,
        `Drums clip must densify or rewrite voices (${drumsBefore.events}/${drumsBefore.voices} -> ${drumsAfter.events}/${drumsAfter.voices})`);
    assert.ok(bassBefore && bassAfter && bassAfter.svgPathHash === bassBefore.svgPathHash, 'Arrange Bass clip stays byte-identical');
    assert.ok(guitarBefore && guitarAfter && guitarAfter.svgPathHash === guitarBefore.svgPathHash, 'Arrange Guitar clip stays byte-identical');

    // Verify PAT session code ALSO preserved Bass and Melody/Guitar (DS-01 + AG-03 end-to-end)
    await clickSelector('button[aria-label="Code"]', 'Open Code workspace');
    const sessionCode = await until('Code editor populated', () => evaluate(() =>
        document.querySelector('textarea[aria-label="Strudel code editor"]')?.value ?? ''));
    assert.match(sessionCode, /aether_rock_(kick|snare|hat)|RolandTR\d+_(bd|sd|hh)/, 'Session drums preserved real drum kit samples');
    assert.match(sessionCode, /\/\/\s*2\.\s*Bass[\s\S]*note\(/i, 'Session PAT Bass track survived "add more beats to the drums"');
    assert.match(sessionCode, /\/\/\s*3\.\s*Melody[\s\S]*note\(/i, 'Session PAT Guitar/Melody track survived "add more beats to the drums"');
    await clickSelector('button[aria-label="Arrange"]', 'Return to Arrange workspace');
    await delay(250);

    // Capture SONG audio AFTER "add more beats to the drums"
    const audioAfterBeats = await captureSongWindow('song-after-more-beats', 3200);
    assert.ok(audioAfterBeats.truePeakDbfs < -1.0, `Expected post-edit truePeak < -1.0 dBFS, got ${audioAfterBeats.truePeakDbfs}`);
    assert.ok(audioAfterBeats.rmsDbfs > -55, `Expected audible SONG mix after drum densification, got ${audioAfterBeats.rmsDbfs} dBFS`);

    // 4. Click "Apply <Recommended> BPM" on ArrangeChatCard and verify tempo lock + audio
    const applyLabel = await until('Apply recommended BPM button', () => evaluate(() =>
        document.querySelector('[data-arrange-card] button[aria-label^="Apply "]')?.getAttribute('aria-label') ?? null));
    const expectedLockedBpm = Number(applyLabel.match(/Apply (\d+) BPM/)?.[1]);
    assert.ok(expectedLockedBpm >= 40 && expectedLockedBpm <= 240, `Valid recommended BPM in ${applyLabel}`);
    await clickSelector('[data-arrange-card] button[aria-label^="Apply "]', applyLabel);
    await until(`SONG tempo locked to ${expectedLockedBpm} BPM`, () => evaluate((target) =>
        Number(document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value) === target, expectedLockedBpm));
    await delay(250);
    const lockedSnap = await readArrangeSnapshot();
    assert.equal(lockedSnap.songBpm, expectedLockedBpm, `SONG tempo locked to ${expectedLockedBpm} BPM`);
    assert.equal(lockedSnap.driftPill, null, 'PAT/SONG BPM drift pill cleared after locking tempo');

    const audioAfter132Bpm = await captureSongWindow('song-after-132bpm', 3200);
    assert.ok(audioAfter132Bpm.truePeakDbfs < -1.0, `Expected locked-BPM truePeak < -1.0 dBFS, got ${audioAfter132Bpm.truePeakDbfs}`);

    const summary = {
        timestamp: new Date().toISOString(),
        cold,
        drumsBefore: { events: drumsBefore.events, voices: drumsBefore.voices },
        drumsAfter: { events: drumsAfter.events, voices: drumsAfter.voices },
        arrangeBassPreserved: bassAfter.svgPathHash === bassBefore.svgPathHash,
        arrangeGuitarPreserved: guitarAfter.svgPathHash === guitarBefore.svgPathHash,
        sessionTonalTracksPreserved: true,
        sessionRockKitPreserved: true,
        driftBeforeApply: beforeSnap.driftPill,
        driftAfterApply: lockedSnap.driftPill,
        lockedBpm: lockedSnap.songBpm,
        stripsAfter: afterSnap.strips,
        cardText: afterSnap.cardText,
        audio: {
            beforeMoreBeats: audioBefore,
            afterMoreBeats: audioAfterBeats,
            afterApply132Bpm: audioAfter132Bpm,
        },
    };

    await writeFile(join(outDir, 'arrange-chat-audio-results.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log('ARRANGE_CHAT_AUDIO_BROWSER_QA_PASSED', JSON.stringify({
        drumsEvents: `${drumsBefore.events} -> ${drumsAfter.events}`,
        drumsVoices: `${drumsBefore.voices} -> ${drumsAfter.voices}`,
        beforePeakDbfs: audioBefore.truePeakDbfs,
        afterPeakDbfs: audioAfterBeats.truePeakDbfs,
        locked132PeakDbfs: audioAfter132Bpm.truePeakDbfs,
    }));
} finally {
    socket?.close();
    browser.kill();
    if (dirname(resolve(tmp)) === resolve(tmpdir())) {
        await rm(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 }).catch(() => {});
    }
}

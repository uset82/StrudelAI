#!/usr/bin/env node
/**
 * DJ4.51 — Standalone audio-DSP verification CLI for WorkBuddy Wave 2.
 *
 * Runs the exact shipping AudioWorklet source (extracted from audio-deck.ts) and
 * the shipping chunked recording worklet in deterministic Node VMs, then executes
 * the full `test_dj4_workbuddy_w2.ts` suite. No AudioContext, Worker, or browser
 * is needed; no cold audio device is ever opened.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

function dominantHz(samples, rate, loHz, hiHz) {
    let bestHz = 0;
    let bestPower = -1;
    const start = Math.floor(samples.length * 0.4);
    const count = samples.length - start;
    for (let hz = loHz; hz <= hiHz; hz += 0.1) {
        const w = 2 * Math.PI * hz / rate;
        let re = 0;
        let im = 0;
        for (let n = 0; n < count; n += 2) {
            re += samples[start + n] * Math.cos(w * n);
            im += samples[start + n] * Math.sin(w * n);
        }
        const power = re * re + im * im;
        if (power > bestPower) { bestPower = power; bestHz = hz; }
    }
    return bestHz;
}

function instantiateWorklet(source, name, processorOptions, extraSandbox = {}) {
    const sandbox = {
        currentFrame: 0,
        registerProcessor: (id, Factory) => {
            assert.equal(id, name);
            sandbox.processor = new Factory({ processorOptions });
        },
        AudioWorkletProcessor: class {
            port = {
                onmessage: null,
                postMessage: (msg) => { (sandbox.messages ??= []).push(msg); },
            };
        },
        ...extraSandbox,
    };
    runInNewContext(source, sandbox);
    return sandbox;
}

// 1. DJ4.45 pitch-lock: +/-6% BPM must stay within +/-5 cents of 220 Hz.
const deckSource = read('src/lib/dj/audio-deck.ts');
const marker = 'export const DJ_PITCH_LOCK_WORKLET_SOURCE = `';
const from = deckSource.indexOf(marker);
assert.ok(from >= 0, 'pitch-lock worklet source must be exported from audio-deck.ts');
const to = deckSource.indexOf('`;', from + marker.length);
const pitchLockSource = deckSource.slice(from + marker.length, to)
    .replace('${PITCH_LOCK_WORKLET_NAME}', 'aether-dj-pitch-lock');
const sampleRate = 48000;
const pitchResults = [];
for (const tempoRate of [0.94, 1.0, 1.06]) {
    const sandbox = instantiateWorklet(pitchLockSource, 'aether-dj-pitch-lock', { rate: tempoRate });
    const out = new Float32Array(8192);
    const zeros = new Float32Array(128);
    for (let frame = 0; frame < out.length; frame += 128) {
        const input = new Float32Array(128);
        for (let i = 0; i < 128; i++) {
            input[i] = Math.sin(2 * Math.PI * 220 * tempoRate * (frame + i) / sampleRate) * 0.4;
        }
        const slice = out.subarray(frame, frame + 128);
        sandbox.processor.process([[input, zeros]], [[slice, zeros]]);
    }
    const measured = dominantHz(out, sampleRate, 205, 235);
    const cents = Math.abs(1200 * Math.log2(measured / 220));
    assert.ok(cents <= 5, `pitch-lock at ${tempoRate} drifted ${cents.toFixed(2)} cents`);
    pitchResults.push({ tempoRate, measuredHz: Number(measured.toFixed(2)), centsError: Number(cents.toFixed(2)) });
}

// 2. DJ4.49 >15 min chunked recording: exact frame count, bounded worklet memory.
const recordingSource = read('public/worklets/dj-mix-recording.js');
const seconds = 960;
const limitFrames = seconds * sampleRate;
const sandbox = instantiateWorklet(recordingSource, 'aether-dj-mix-recording', {
    startFrame: 0,
    limitFrames,
});
const input = new Float32Array(128).fill(0.1);
const output = [new Float32Array(128)];
let alive = true;
while (sandbox.currentFrame < limitFrames && alive) {
    alive = sandbox.processor.process([[input, input]], [output]);
    sandbox.currentFrame += 128;
}
assert.equal(alive, false, 'the worklet must stop at the 16-minute limit');
assert.equal(sandbox.currentFrame, limitFrames);
const pcm = (sandbox.messages ?? []).filter((m) => m.type === 'pcm');
const capturedFrames = pcm.reduce((sum, m) => sum + m.frames, 0);
assert.equal(capturedFrames, limitFrames, 'every frame must be streamed exactly once');
assert.ok(pcm.every((m) => m.buffer.byteLength === m.frames * 4));

// 3. Full deterministic TS suite.
const run = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '--test', 'test_dj4_workbuddy_w2.ts'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 300_000,
});
const pass = Number(run.stdout.match(/^# pass (\d+)/m)?.[1] ?? 0);
const fail = Number(run.stdout.match(/^# fail (\d+)/m)?.[1] ?? 1);
assert.equal(run.status, 0, `test_dj4_workbuddy_w2.ts failed:\n${run.stdout}\n${run.stderr}`);
assert.equal(fail, 0);

console.log(JSON.stringify({
    ok: true,
    pitchLock: pitchResults,
    chunkedRecording: { seconds, sampleRate, frames: capturedFrames, chunks: pcm.length },
    tests: { pass, fail },
}, null, 2));

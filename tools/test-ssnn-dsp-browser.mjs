// Real Chromium Web Audio renders of the SSNN DSP, without a Studio server.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import ts from 'typescript';

const rate = 32000;
const renderLength = rate * 1.8;
const phrase = [
    { id: 0, time: 0.15, strength: 0.65 },
    { id: 3, time: 0.45, strength: 0.89 },
    { id: 7, time: 0.75, strength: 0.56 },
];
const engines = ['pulse', 'modal', 'synaptic', 'granular', 'fm', 'comb', 'tape', 'arpeg'];

const executablePath = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : undefined);
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage();
const servedRecordings = new Set();

try {
    await page.route('https://ssnn-test.local/**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') {
            await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>SSNN DSP fixture</title>' });
        } else if (path === '/audio/ssnn/kalimba-a4.wav' || path === '/audio/ssnn/vibraphone-a4.wav') {
            const file = await readFile(resolve('public', path.slice(1)));
            servedRecordings.add(path);
            await route.fulfill({ contentType: 'audio/wav', body: file });
        } else {
            await route.fulfill({ status: 404 });
        }
    });
    await page.goto('https://ssnn-test.local/');

    const modules = Object.fromEntries(await Promise.all(['engine', 'dsp', 'samples', 'genes', 'geneVoice'].map(async name => {
        const source = await readFile(resolve('src/lib/ssnn', name + '.ts'), 'utf8');
        const code = ts.transpileModule(source, {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
        }).outputText;
        return ['./' + name, code];
    })));
    await page.evaluate((compiled) => {
        const loaded = new Map();
        window.loadSsnnFixtureModule = function load(name) {
            if (loaded.has(name)) return loaded.get(name);
            const fixtureModule = { exports: {} };
            new Function('module', 'exports', 'require', compiled[name])(fixtureModule, fixtureModule.exports, load);
            loaded.set(name, fixtureModule.exports);
            return fixtureModule.exports;
        };
    }, modules);

    const render = (engine, options = {}) => page.evaluate(async ({ engine, options, rate, renderLength, phrase }) => {
        let seed = 92000;
        Math.random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
        const { createDefaultSSNNState } = window.loadSsnnFixtureModule('./engine');
        const { SSNNSynthManager } = window.loadSsnnFixtureModule('./dsp');
        const ctx = new OfflineAudioContext(2, renderLength, rate);
        const master = ctx.createGain();
        master.gain.value = 0.73;
        master.connect(ctx.destination);
        const state = { ...createDefaultSSNNState(), wetDry: 0, decay: 0.75, ...options.state };
        state.activeEngines = [engine, ...options.engines ?? []];
        state.columns[0] = { activeEngine: engine, gain: 0.9, pan: 0, gainMod: false, pitchMod: false, ...options.column };
        const synth = new SSNNSynthManager(ctx, master, state);
        await synth.prepareSamples();
        const accepted = [];
        for (const event of options.phrase ?? phrase) {
            accepted.push(synth.triggerSpike(event.id, event.strength, 120, event.time));
        }
        const signal = await ctx.startRendering();
        return { accepted, left: Array.from(signal.getChannelData(0)), right: Array.from(signal.getChannelData(1)) };
    }, { engine, options, rate, renderLength, phrase });

    const rendered = [];
    for (const engine of engines) {
        const clip = await render(engine);
        assert.deepEqual(clip.accepted, [true, true, true]);
        assert.ok(rms(clip.left) > 0.002, engine + ' must produce audible audio');
        assert.ok(clip.left.every(value => Number.isFinite(value) && Math.abs(value) <= 1), engine + ' should render without clipping');
        rendered.push({ engine, ...clip });
    }
    for (let i = 0; i < rendered.length; i++) {
        for (let j = i + 1; j < rendered.length; j++) {
            const a = rendered[i], b = rendered[j];
            assert.ok(Math.abs(correlation(a.left, b.left)) < 0.93, a.engine + ' and ' + b.engine + ' should sound distinct on the same phrase');
        }
    }
    console.log('All eight engines produce finite, distinct PCM on the same three events.');

    const dark = await render('fm', { state: { spectralShift: 0 } });
    const bright = await render('fm', { state: { spectralShift: 10 } });
    const metrics = phrase.map(({ id, time }) => {
        const onsets = [dark, bright].map(clip => onset(clip.left, time, time + 0.05));
        assert.ok(Math.abs(onsets[0] - onsets[1]) < 0.003, 'The detected attack time should stay within 3 ms.');
        // On tuned pentatonic, columns 0, 3 and 7 are C3, G3 and E4.
        const expectedPitch = ({ 0: 130.81, 3: 196.0, 7: 329.62 })[id];
        const fundamentals = [dark, bright].map(clip => peakNear(clip.left, time + 0.025, time + 0.20, expectedPitch));
        assert.ok(Math.abs(fundamentals[0] - fundamentals[1]) < 3, 'Pitch should stay stable under the tone sweep.');
        const edge = [dark, bright].map(clip => differenceRatio(clip.left, time, time + 0.2));
        assert.ok(edge[1] > edge[0] * 1.35, 'Bright must add spectral high-frequency energy.');
        return { onsets, fundamentals, brightnessRatios: edge };
    });
    console.log('Spectral Shift retains pitches and onsets while increasing high-frequency energy', JSON.stringify(metrics));

    const topologyStable = await page.evaluate(() => {
        const { SSNNEngine, createDefaultSSNNState } = window.loadSsnnFixtureModule('./engine');
        const engine = new SSNNEngine({ ...createDefaultSSNNState(), morph: 1 });
        const before = engine.weights.slice();
        engine.updateState({ spectralShift: 10 });
        return engine.weights.every((weight, i) => weight === before[i]);
    });
    assert.equal(topologyStable, true, 'Spectral Shift must not alter the network response.');

    const held = [{ id: 0, time: 0.19, strength: 0.82 }];
    const muted = await render('modal', { column: { gain: 0 }, phrase: held });
    assert.deepEqual(muted.accepted, [false]);
    assert.equal(rms(muted.left), 0);
    const strong = await render('modal', { phrase: held, column: { gainMod: true } });
    const weak = await render('modal', { phrase: [{ ...held[0], strength: 0.22 }], column: { gainMod: true } });
    assert.ok(rms(strong.left) > 1.4 * rms(weak.left));
    const tuned = await render('modal', { phrase: held });
    const free = await render('modal', { phrase: held, state: { tune: false } });
    assert.ok(peakNear(tuned.left, 0.215, 0.33, 130.81) < 135);
    assert.ok(peakNear(free.left, 0.215, 0.33, 220) > 217);
    const quantized = await render('pulse', {
        phrase: held,
        state: { spikeQ: true, spikeQth: 0.65, envStq: 8, qntRnd: 0 },
    });
    const bypassQuantize = await render('pulse', {
        phrase: held,
        state: { spikeQ: true, spikeQth: 0.9, envStq: 8, qntRnd: 0 },
    });
    assert.ok(onset(quantized.left, 0.18, 0.3) - onset(bypassQuantize.left, 0.18, 0.3) > 0.05);
    console.log('Column mute, Gain Mod, Tune and spike strength threshold affect the browser PCM.');

    for (const engine of ['granular', 'tape']) {
        const clip = await render(engine, { phrase: held, state: { tune: false } });
        const fundamental = peakNear(clip.left, 0.23, 0.35, 220);
        assert.ok(Math.abs(fundamental - 220) < 4, engine + ' should tune its measured source peak to 220 Hz');
        assert.ok(tonePower(clip.left, 0.23, 0.35, 220) > tonePower(clip.left, 0.23, 0.35, 440) * 8);
        console.log(engine + ' recording plays at ' + fundamental.toFixed(1) + ' Hz on the 220 Hz note.');
    }
    assert.equal(servedRecordings.size, 2, 'The fixture must fetch both bundled instrument recordings.');

    const geneParity = await page.evaluate(async () => {
        const { createDefaultSSNNState } = window.loadSsnnFixtureModule('./engine');
        const { createSsnnGenePatch } = window.loadSsnnFixtureModule('./genes');
        const { renderSsnnGene, getSsnnGeneVoiceDuration } = window.loadSsnnFixtureModule('./geneVoice');
        const { SSNNSynthManager } = window.loadSsnnFixtureModule('./dsp');
        return Promise.all([44100, 48000].map(async sampleRate => {
            const ctx = new OfflineAudioContext(2, sampleRate * 2, sampleRate);
            const root = ctx.createGain();
            root.connect(ctx.destination);
            const state = createDefaultSSNNState();
            const patch = createSsnnGenePatch('pitched', 220);
            patch.genes.neural = 0.8;
            state.activeEngines = [];
            state.columns[0] = { ...state.columns[0], genePatch: patch };
            const trigger = ctx.createBufferSource.bind(ctx);
            const buffers = [];
            ctx.createBufferSource = () => {
                const source = trigger();
                const start = source.start.bind(source);
                source.start = (...args) => {
                    buffers.push(source.buffer.getChannelData(0));
                    return start(...args);
                };
                return source;
            };
            const synth = new SSNNSynthManager(ctx, root, state);
            const accepted = synth.triggerSpike(0, 0.8, 120, 0.15, false) && synth.triggerSpike(0, 0.8, 120, 0.8);
            const options = { sampleRate, duration: getSsnnGeneVoiceDuration(patch), frequency: 220 };
            const neutral = renderSsnnGene(patch, options);
            const fired = renderSsnnGene(patch, { ...options, spike: 0.75 });
            const matches = (expected, actual) => actual?.length === expected.length && expected.every((value, index) => value === actual[index]);
            const sharesSource = matches(neutral, buffers[0]) && matches(fired, buffers[1]);
            const realSpikeChangesTone = !matches(neutral, buffers[1]);
            const output = await ctx.startRendering();
            const audible = output.getChannelData(0).some(value => Math.abs(value) > 0.001);
            return { sampleRate, accepted, sharesSource, realSpikeChangesTone, audible };
        }));
    });
    assert.deepEqual(geneParity, [44100, 48000].map(sampleRate => ({ sampleRate, accepted: true, sharesSource: true, realSpikeChangesTone: true, audible: true })));
    console.log('The matched column shares audition PCM at 44.1 and 48 kHz. Only real spikes modulate the patch.');

    const outDir = resolve(process.argv[2] ?? 'scratch/ssnn-dsp');
    await mkdir(outDir, { recursive: true });
    for (const capture of [...rendered, { engine: 'spectral-soft', ...dark }, { engine: 'spectral-bright', ...bright }]) {
        await writeFile(resolve(outDir, capture.engine + '.wav'), makeStereoWav(capture, rate));
    }
} finally {
    await browser.close();
}

function rms(values) {
    return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
}

function correlation(a, b) {
    const product = a.reduce((sum, value, i) => sum + value * b[i], 0) / a.length;
    return product / (rms(a) * rms(b));
}

function onset(values, from, until) {
    for (let i = Math.round(from * rate); i < Math.round(until * rate); i++) {
        if (Math.abs(values[i]) > 0.0003) return i / rate;
    }
    assert.fail('No onset in the expected time range.');
}

function tonePower(values, from, until, frequency) {
    let real = 0, imaginary = 0;
    const first = Math.round(from * rate), last = Math.round(until * rate);
    for (let i = first; i < last; i++) {
        const window = (1 - Math.cos(2 * Math.PI * (i - first) / (last - first))) * 0.5;
        const angle = 2 * Math.PI * frequency * i / rate;
        const sample = values[i] * window;
        real += sample * Math.cos(angle);
        imaginary += sample * Math.sin(angle);
    }
    return real * real + imaginary * imaginary;
}

function peakNear(values, from, until, target) {
    let best = 0, peak = 0;
    for (let hz = target - 35; hz <= target + 35; hz += 0.5) {
        const power = tonePower(values, from, until, hz);
        if (power > peak) {
            peak = power;
            best = hz;
        }
    }
    return best;
}

function differenceRatio(values, from, until) {
    let high = 0, energy = 0;
    for (let i = Math.round(from * rate); i < Math.round(until * rate); i++) {
        high += (values[i] - values[i - 1]) ** 2;
        energy += values[i] ** 2;
    }
    return Math.sqrt(high / energy);
}

function makeStereoWav({ left, right }, sampleRate) {
    const headerLength = 44, dataLength = left.length * 4;
    const data = Buffer.alloc(headerLength + dataLength);
    data.write('RIFF');
    data.writeUInt32LE(data.length - 8, 4);
    data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(2, 22);
    data.writeUInt32LE(sampleRate, 24);
    data.writeUInt32LE(sampleRate * 4, 28);
    data.writeUInt16LE(4, 32);
    data.writeUInt16LE(16, 34);
    data.write('data', 36);
    data.writeUInt32LE(dataLength, 40);
    for (let i = 0; i < left.length; i++) {
        data.writeInt16LE(Math.round(left[i] * 32767), headerLength + i * 4);
        data.writeInt16LE(Math.round(right[i] * 32767), headerLength + i * 4 + 2);
    }
    return data;
}

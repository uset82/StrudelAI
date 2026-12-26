// Measure how far each recorded instrument is out of tune, and how loud it plays, in a hidden browser.
//   node tools/measure-instruments.mjs > measured.json                 every General MIDI instrument
//   node tools/measure-instruments.mjs gm_oboe=0681_FluidR3_GM_sf2_file  one recording
//   node tools/measure-instruments.mjs piano=<sample map>.json           a sample map with a file per note
// src/lib/audio/instrumentCatalog.ts holds the results. Nothing is saved to disk, and nothing is played aloud.
import { chromium } from 'playwright-core';
import gm from '@strudel/soundfonts/gm.mjs';

const FONTS = 'https://felixroos.github.io/webaudiofontdata/sound/';
// The usual playing range of each instrument, as MIDI notes. Everything else is measured from C3 to C5.
const RANGES = {
    acoustic_bass: [28, 43], electric_bass_finger: [28, 43], electric_bass_pick: [28, 43], slap_bass_1: [28, 43], slap_bass_2: [28, 43],
    synth_bass_1: [28, 43], synth_bass_2: [28, 43], contrabass: [28, 48], tuba: [28, 48], timpani: [36, 48], baritone_sax: [36, 60],
    bassoon: [36, 58], trombone: [40, 67], cello: [36, 62], french_horn: [41, 70], tenor_sax: [44, 72], alto_sax: [49, 77], viola: [48, 74],
    violin: [55, 84], fiddle: [55, 84], trumpet: [55, 82], muted_trumpet: [55, 82], soprano_sax: [56, 82], oboe: [58, 84],
    english_horn: [52, 74], clarinet: [50, 77], flute: [60, 86], pan_flute: [60, 84], blown_bottle: [60, 84], shakuhachi: [60, 80],
    whistle: [67, 88], ocarina: [64, 84], recorder: [72, 89], piccolo: [74, 98], celesta: [60, 90], glockenspiel: [79, 103],
    music_box: [67, 91], vibraphone: [53, 84], marimba: [48, 84], xylophone: [65, 94], tubular_bells: [60, 77], kalimba: [60, 84],
    steel_drums: [60, 84], orchestral_harp: [45, 84], tinkle_bell: [72, 90],
};
const only = process.argv.slice(2).map(arg => arg.split('='));
const instruments = only.length ? only.map(([name, file]) => ({ name, file, range: RANGES[name.slice(3)] ?? [48, 72] })) : Object.entries(gm).map(([name, files]) => ({
    name, range: RANGES[name.slice(3)] ?? [48, 72],
    file: files.find(file => /^\d+_FluidR3_GM_sf2_file$/.test(file)) ?? files.find(file => /^\d+_GeneralUserGS_sf2_file$/.test(file)),
})).filter(({ file }) => file);

for (const instrument of instruments) {
    if (!instrument.file.endsWith('.json')) continue;
    const map = await (await fetch(instrument.file)).json(), notes = map[instrument.name];
    const semitone = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
    instrument.notes = Object.entries(notes).map(([note, files]) => {
        const [, letter, accidental, octave] = /^([a-g])([#sbf]?)(-?\d)$/i.exec(note);
        const pitch = semitone[letter.toLowerCase()] + (/[#s]/.test(accidental) ? 1 : accidental ? -1 : 0) + 12 * (Number(octave) + 1);
        return [pitch, new URL(encodeURI([files].flat()[0]).replaceAll('#', '%23'), map._base).href];
    });
}

async function measure({ instruments, fonts }) {
    const context = new OfflineAudioContext(1, 1, 48000);
    const hertz = midi => 440 * 2 ** ((midi - 69) / 12);
    const decode = async ({ file, url }) => context.decodeAudioData(url ? await (await fetch(url)).arrayBuffer() : Uint8Array.from(atob(file), c => c.charCodeAt(0)).buffer);
    const zonesOf = text => [...text.matchAll(/\{[^{}]*?file\s*:\s*'([^']*)'[^{}]*\}/g)].map(([zone, file]) => {
        const field = name => Number(zone.slice(0, 600).match(new RegExp(name + '\\s*:\\s*(-?[\\d.]+)'))?.[1] ?? 0);
        const rate = field('sampleRate');
        return { file, low: field('keyRangeLow'), high: field('keyRangeHigh'), rate, start: field('loopStart'), end: field('loopEnd'),
            pitch: field('originalPitch') - 100 * field('coarseTune') - field('fineTune') };
    });
    function spectrum(samples) {
        const size = 1 << 16, re = new Float64Array(size), im = new Float64Array(size);
        for (let i = 0; i < samples.length; i++) re[i] = samples[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length));
        for (let i = 1, j = 0; i < size; i++) { let bit = size >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) [re[i], re[j]] = [re[j], re[i]]; }
        for (let length = 2; length <= size; length <<= 1) for (let i = 0, angle = -2 * Math.PI / length; i < size; i += length) for (let k = 0; k < length / 2; k++) {
            const c = Math.cos(angle * k), s = Math.sin(angle * k), a = i + k, b = a + length / 2;
            const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
            re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
        }
        return Float64Array.from({ length: size / 2 }, (_, k) => Math.hypot(re[k], im[k]));
    }
    // How far the partials of this recording sit from the note it is meant to be, in cents.
    function tuning(samples, rate, expected) {
        const magnitude = spectrum(samples), size = magnitude.length * 2, loudest = Math.max(...magnitude.subarray(8, 24000 * size / rate | 0));
        const strongest = (low, high) => { let best = 0, at = 0; for (let k = Math.max(2, Math.floor(low * size / rate)); k <= Math.ceil(high * size / rate) && k < magnitude.length - 1; k++) if (magnitude[k] > best) { best = magnitude[k]; at = k; } return [best, at]; };
        let cents = 0, weight = 0, half = 0, odd = 0, even = 0;
        for (let h = 1; h <= 6; h++) {
            const wanted = expected * h, [level, k] = strongest(wanted * 2 ** (-70 / 1200), wanted * 2 ** (70 / 1200));
            if (h % 2) odd = Math.max(odd, level); else even = Math.max(even, level);
            half = Math.max(half, strongest(expected * (h - 0.5) * 0.985, expected * (h - 0.5) * 1.015)[0]);
            if (level < loudest * 0.03 || k < 3) continue;
            const [a, b, c] = [magnitude[k - 1], magnitude[k], magnitude[k + 1]].map(value => Math.log(value + 1e-12));
            const peak = (k + (a - c) / (2 * (a - 2 * b + c) || 1)) * rate / size;
            cents += 1200 * Math.log2(peak / wanted) * level; weight += level;
        }
        const db = value => Math.round(20 * Math.log10(value / loudest + 1e-6));
        return { cents: weight ? cents / weight : null, half: db(half), odd: db(odd), even: db(even) };
    }
    // The loudest 400 ms of a half-second note, weighted the way loudness meters do.
    async function loudness(connect) {
        const offline = new OfflineAudioContext(1, 48000 * 0.7, 48000), shelf = offline.createBiquadFilter(), low = offline.createBiquadFilter(), envelope = offline.createGain();
        shelf.type = 'highshelf'; shelf.frequency.value = 1500; shelf.gain.value = 4; low.type = 'highpass'; low.frequency.value = 38; low.Q.value = -6;
        envelope.gain.setValueAtTime(0.3, 0); envelope.gain.setValueAtTime(0.3, 0.5); envelope.gain.linearRampToValueAtTime(0, 0.51);
        connect(offline).connect(envelope); envelope.connect(shelf).connect(low).connect(offline.destination);
        const out = (await offline.startRendering()).getChannelData(0), window = 19200; let sum = 0, best = 0, top = 0;
        for (let i = 0; i < out.length; i++) { sum += out[i] ** 2 - (i >= window ? out[i - window] ** 2 : 0); best = Math.max(best, sum); top = Math.max(top, Math.abs(out[i])); }
        return { level: 10 * Math.log10(best / window + 1e-12) - 0.69, peak: 20 * Math.log10(top + 1e-6) };
    }
    const middle = values => values.sort((a, b) => a - b)[values.length >> 1];
    const reference = await loudness(offline => { const o = offline.createOscillator(); o.type = 'triangle'; o.frequency.value = 261.63; o.start(); return o; });
    const queue = [...instruments], results = [];
    await Promise.all(Array.from({ length: 8 }, async () => {
        for (let next; (next = queue.shift());) {
            const { name, file, range } = next;
            try {
                const zones = next.notes ? next.notes.map(([pitch, url]) => ({ url, pitch: pitch * 100, low: 1, high: 0 })) : zonesOf(await (await fetch(fonts + file + '.js')).text());
                const buffers = new Map(), notes = [];
                for (const at of [0, 0.25, 0.5, 0.75, 1]) {
                    const midi = Math.round(range[0] + (range[1] - range[0]) * at);
                    const zone = zones.find(z => z.low <= midi && z.high >= midi) ?? zones.toSorted((a, b) => Math.abs(a.pitch - midi * 100) - Math.abs(b.pitch - midi * 100))[0];
                    if (!buffers.has(zone)) buffers.set(zone, await decode(zone));
                    const buffer = buffers.get(zone), rate = 2 ** ((100 * midi - zone.pitch) / 1200), loops = zone.start > 1 && zone.start < zone.end;
                    const source = offline => { const s = offline.createBufferSource(); s.buffer = buffer; s.playbackRate.value = rate; if (loops) { s.loop = true; s.loopStart = zone.start / zone.rate; s.loopEnd = zone.end / zone.rate; } s.start(); return s; };
                    const steady = new OfflineAudioContext(1, 48000, 48000); source(steady).connect(steady.destination);
                    const heard = (await steady.startRendering()).getChannelData(0);
                    notes.push({ midi, ...tuning(heard.subarray(4800, 4800 + 40000), 48000, hertz(midi)), ...await loudness(source) });
                }
                results.push({ name, file, zones: zones.length, level: middle(notes.map(n => n.level)), peak: Math.max(...notes.map(n => n.peak)), notes });
            } catch (error) { results.push({ name, file, error: String(error).slice(0, 120) }); }
        }
    }));
    return { reference, results };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const page = await browser.newPage();
    const { reference, results } = await page.evaluate(measure, { instruments, fonts: FONTS });
    results.sort((a, b) => instruments.findIndex(i => i.name === a.name) - instruments.findIndex(i => i.name === b.name));
    console.log(JSON.stringify({ reference, results }));
} finally { await browser.close(); }

#!/usr/bin/env node
/**
 * Writes src/lib/audio/packTuning.ts: the note, loudness and start of every pitched recording in the VCSL orchestra
 * pack. The file names can't be trusted for that. Nearly all are an octave low, and the loudness differs by 75 dB.
 *
 *   node tools/measure-pack-instruments.mjs            measure all 73 instruments (about a minute)
 *   node tools/measure-pack-instruments.mjs kalimba    only print the instruments whose name matches
 *
 * It reads the first seconds of each file from where the studio gets them, and saves nothing else.
 */
import { writeFileSync } from 'node:fs';

const PACK = 'https://raw.githubusercontent.com/felixroos/dough-samples/main/vcsl.json';
const FIRST_BYTES = 650_000;
const SIZE = 1 << 17;
/** As loud as the studio's own instruments: a triangle wave at SuperDough's synth level. */
const TARGET = 20 * Math.log10(0.3 / Math.sqrt(3)) - 0.691;

/** Octaves from the file name to the partial to measure, and to the note people hear. Everything else is one and one. */
const OCTAVES = {
    harp: [0, 0], steinway: [0, 0], fmpiano: [0, 0], clavisynth: [2, 2],
    pipeorgan_loud_pedal: [0, 0], // sixteen-foot pipes
    organ_4inch: [2, 1], // a four-foot stop sounds an octave above the key
    tubularbells: [2, 1], tubularbells2: [1, 0], // the ear hears a tubular bell an octave below this partial
};
/** Struck and rubbed bodies: only the lowest partial belongs to the note. */
const BODY = /balafon|belltree|glockenspiel|handchimes|kalimba|marimba|tubularbells|vibraphone|wineglass|xylophone/;
/** Tubes and bells ring on partials a fifth and an octave above, often louder than the note's own. */
const BELL = /tubularbells/;
/** Pianos are tuned wider towards both ends, these strings bend, and a bell tree has no clear note. Correct only their octave. */
const AS_RECORDED = /^(steinway|kawai|dantranh_tremolo|dantranh_vibrato|belltree)$/;

const LETTERS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const midiOf = note => {
    const [, letter, sharp, octave] = /^([a-g])(#?)(-?\d)$/i.exec(note);
    return LETTERS[letter.toLowerCase()] + (sharp ? 1 : 0) + 12 * (Number(octave) + 1);
};
const hertz = midi => 440 * 2 ** ((midi - 69) / 12);
const decibels = ratio => 20 * Math.log10(ratio + 1e-9);

/** The start of a WAV file as one array per channel, and how many frames the whole file has. */
function readWav(bytes) {
    const view = new DataView(bytes);
    let format = 0, channels = 0, rate = 0, width = 0;
    for (let at = 12; at + 8 <= view.byteLength;) {
        const id = String.fromCharCode(...new Uint8Array(bytes, at, 4)), size = view.getUint32(at + 4, true);
        at += 8;
        if (id === 'fmt ') {
            format = view.getUint16(at, true);
            if (format === 0xfffe) format = view.getUint16(at + 24, true);
            [channels, rate, width] = [view.getUint16(at + 2, true), view.getUint32(at + 4, true), view.getUint16(at + 14, true) / 8];
        }
        if (id === 'data' && rate) {
            const frames = Math.floor(Math.min(size, view.byteLength - at) / width / channels);
            const read = format === 3 ? p => view.getFloat32(p, true) : width === 2 ? p => view.getInt16(p, true) / 2 ** 15
                : width === 3 ? p => (view.getInt16(p + 1, true) * 256 + view.getUint8(p)) / 2 ** 23 : p => view.getInt32(p, true) / 2 ** 31;
            const sound = Array.from({ length: channels }, (_, c) => Float64Array.from({ length: frames }, (_, i) => read(at + (i * channels + c) * width)));
            return { rate, sound, frames: size / width / channels };
        }
        at += size + (size & 1);
    }
    throw Error('no sound in the first part of the file');
}

function spectrum(samples) {
    const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
    samples.forEach((v, i) => { re[i] = v * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length)); });
    for (let i = 1, j = 0; i < SIZE; i++) {
        let bit = SIZE >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) [re[i], re[j]] = [re[j], re[i]];
    }
    for (let half = 1; half < SIZE; half *= 2) for (let k = 0; k < half; k++) {
        const c = Math.cos(Math.PI * k / half), s = -Math.sin(Math.PI * k / half);
        for (let a = k; a < SIZE; a += 2 * half) {
            const b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
            re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
        }
    }
    return Float64Array.from({ length: SIZE / 2 }, (_, k) => Math.hypot(re[k], im[k]));
}

/** The loudest 400 ms, weighted the way loudness meters do (ITU-R BS.1770), averaged over the channels. */
function loudness(channels, rate) {
    const k = Math.tan(Math.PI * 1681.974 / rate), q = 0.70718, high = 10 ** 0.2, band = high ** 0.49967, a = 1 + k / q + k * k;
    const l = Math.tan(Math.PI * 38.135 / rate), p = 0.50033, b = 1 + l / p + l * l;
    const filters = [
        [(high + band * k / q + k * k) / a, 2 * (k * k - high) / a, (high - band * k / q + k * k) / a, 2 * (k * k - 1) / a, (1 - k / q + k * k) / a],
        [1, -2, 1, 2 * (l * l - 1) / b, (1 - l / p + l * l) / b],
    ];
    const power = new Float64Array(channels[0].length);
    for (let channel of channels) {
        for (const [b0, b1, b2, a1, a2] of filters) {
            let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
            channel = channel.map(x => { const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; [x2, x1, y2, y1] = [x1, x, y1, y]; return y; });
        }
        channel.forEach((v, i) => { power[i] += v * v / channels.length; });
    }
    const window = Math.round(rate * 0.4);
    let sum = 0, best = 0;
    power.forEach((v, i) => { sum += v - (i >= window ? power[i - window] : 0); best = Math.max(best, sum); });
    return 10 * Math.log10(best / window + 1e-12) - 0.691;
}

/** What a recording plays: its note, the gain that makes it as loud as the others, and where its sound starts. */
function listen({ rate, sound, frames }, name, note) {
    const [partial, heard] = OCTAVES[name] ?? [1, 1];
    const energy = sound.map(channel => channel.reduce((sum, v) => sum + v * v, 0)), main = sound[energy.indexOf(Math.max(...energy))];
    const top = main.reduce((most, v) => Math.max(most, Math.abs(v)), 0), reaches = part => main.findIndex(v => Math.abs(v) > top * part);
    const start = Math.max(0, reaches(BODY.test(name) && !/bowed|wineglass/.test(name) ? 0.1 : 0.03) - rate * 0.005), skip = start > rate * 0.02 ? start : 0;

    const from = Math.min(reaches(0.1) + rate * 0.06, Math.max(0, main.length - rate * 0.25)) | 0;
    const levels = spectrum(main.subarray(from, from + rate * 0.85)), hz = rate / SIZE;
    const strongest = (low, high) => {
        let at = 0;
        for (let k = Math.max(2, Math.floor(low / hz)); k <= high / hz && k < levels.length - 1; k++) {
            if (levels[k] > (at && levels[at]) && levels[k] >= levels[k - 1] && levels[k] >= levels[k + 1]) at = k;
        }
        if (!at) return [0, 0];
        const [a, b, c] = [levels[at - 1], levels[at], levels[at + 1]].map(v => Math.log(v + 1e-15));
        return [levels[at], (at + (a - c) / (2 * (a - 2 * b + c) || 1)) * hz];
    };
    const [loudest] = strongest(25, 9000), wanted = hertz(midiOf(note) + 12 * partial);
    let own = 0, weight = 0, cents = 0;
    for (const harmonic of BELL.test(name) ? [1, 1.5, 2] : BODY.test(name) ? [1] : [1, 2, 3, 4, 5, 6]) {
        const [level, found] = strongest(wanted * harmonic * 2 ** (-1.3 / 12), wanted * harmonic * 2 ** (1.3 / 12));
        own = Math.max(own, level);
        if (level > loudest / 10 && !(BELL.test(name) && weight)) { cents += level * 1200 * Math.log2(found / wanted / harmonic); weight += level; }
    }
    const heardFrom = sound.map(channel => channel.subarray(skip, Math.max(skip + rate * 0.5, reaches(0.1) + rate * 0.5)));
    return {
        note, pitch: midiOf(note) + 12 * heard + (weight && !AS_RECORDED.test(name) ? cents / weight / 100 : 0),
        gain: Math.min(TARGET - loudness(heardFrom, rate), -decibels(top)), begin: skip / frames, milliseconds: 1000 * skip / rate,
        clear: decibels(own / loudest),
    };
}

const only = process.argv[2] && new RegExp(process.argv[2]);
const pack = await (await fetch(PACK)).json();
const instruments = new Map(Object.entries(pack)
    .filter(([name, bank]) => !name.startsWith('_') && typeof bank === 'object' && !Array.isArray(bank) && (!only || only.test(name)))
    .map(([name, bank]) => [name, Object.keys(bank).map(note => ({ note, url: pack._base + [bank[note]].flat()[0].replace(/[ #]/g, encodeURIComponent) }))]));
const queue = [...instruments].flatMap(([name, files]) => files.map(file => ({ name, file })));
await Promise.all(Array.from({ length: 24 }, async () => {
    for (let job; (job = queue.shift());) for (let turn = 1; ; turn++) try {
        const response = await fetch(job.file.url, { headers: { Range: `bytes=0-${FIRST_BYTES}` } });
        if (!response.ok) throw Error(`${job.file.url} answered ${response.status}`);
        Object.assign(job.file, listen(readWav(await response.arrayBuffer()), job.name, job.file.note));
        break;
    } catch (error) {
        if (turn === 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 1500 * turn));
    }
}));

const lines = [], left = [];
for (const [name, files] of instruments) {
    // Leave out recordings where something else is louder than the note. The next one covers for them.
    const good = files.filter(file => file.clear > -6 || name === 'belltree').sort((a, b) => a.pitch - b.pitch);
    for (const file of files) if (!good.includes(file)) left.push(`${name} ${file.note} (${Math.round(file.clear)} dB)`);
    lines.push(`${name} ${good.map(({ note, pitch, gain, begin }) => `${note}=${+pitch.toFixed(2)}/${Math.round(gain)}${begin ? '/' + +begin.toFixed(4) : ''}`).join(' ')}`);
    if (only) for (const file of good) console.log(name, file.note, file.pitch.toFixed(2), `${file.gain.toFixed(1)} dB`, `${file.milliseconds.toFixed(0)} ms`, `clear ${file.clear.toFixed(0)}`);
}
console.log(`${instruments.size} instruments, ${[...instruments.values()].flat().length} recordings. Left out: ${left.join(', ') || 'none'}.`);
if (!only) writeFileSync(new URL('../src/lib/audio/packTuning.ts', import.meta.url), `/**
 * What each pitched recording of the VCSL orchestra pack really plays, by the note in its file name:
 * its MIDI note, the gain in dB that makes it as loud as the studio's other instruments, and, when the
 * file starts with silence, how far in to begin (0 to 1). Generated by tools/measure-pack-instruments.mjs.
 */
export const PACK_TUNING = \`
${lines.join('\n')}
\`;
`);

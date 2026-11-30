// Verify the two-deck demo evidence saved by --save-listening. No playback or network.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const reference = fileURLToPath(new URL('../docs/fixtures/studio-dj-listening/', import.meta.url));
const catalog = new URL('../src/lib/dj/demo-tracks.json', import.meta.url);
const json = async path => JSON.parse(await readFile(path, 'utf8'));

export async function readListeningKit(directory = reference) {
    const [mix, control, cue, metrics, demos] = await Promise.all([
        readFile(join(directory, 'demo-mix.wav')), readFile(join(directory, 'cue-only-master.wav')),
        json(join(directory, 'demo-cue-sheet.json')), json(join(directory, 'measurements.json')), json(catalog),
    ]);
    return { mix, control, cue, metrics, demos };
}

// This is the fixed 44-byte PCM layout emitted by Studio, not a general-purpose WAV reader.
function inspectWav(bytes, name) {
    const field = msg => name + ': ' + msg;
    assert.ok(bytes.length > 44, field('empty or truncated WAV'));
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', field('RIFF'));
    assert.equal(bytes.readUInt32LE(4), bytes.length - 8, field('RIFF length'));
    assert.equal(bytes.toString('ascii', 8, 16), 'WAVEfmt ', field('WAVE format'));
    assert.equal(bytes.readUInt32LE(16), 16, field('PCM header'));
    assert.equal(bytes.readUInt16LE(20), 1, field('PCM encoding'));
    assert.equal(bytes.readUInt16LE(22), 2, field('stereo'));
    assert.equal(bytes.readUInt16LE(34), 16, field('16-bit samples'));
    const sampleRate = bytes.readUInt32LE(24);
    assert.ok(sampleRate > 0, field('sample rate'));
    assert.equal(bytes.readUInt32LE(28), sampleRate * 4, field('byte rate'));
    assert.equal(bytes.readUInt16LE(32), 4, field('frame alignment'));
    assert.equal(bytes.toString('ascii', 36, 40), 'data', field('data chunk'));
    const size = bytes.readUInt32LE(40);
    assert.equal(size, bytes.length - 44, field('data length'));
    assert.equal(size % 4, 0, field('partial stereo frame'));
    let peak = 0;
    for (let i = 44; i < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
    return { frames: size / 4, sampleRate, peak };
}

export function verifyListeningKit({ mix, control, cue, metrics, demos }) {
    const phrase = inspectWav(mix, 'demo-mix');
    const cueOnly = inspectWav(control, 'cue-only-master');
    assert.equal(cue.version, 1, 'cue sheet version');
    assert.equal(cue.frames, phrase.frames, 'cue sheet / master frames');
    assert.equal(cue.sampleRate, phrase.sampleRate, 'cue sheet / master sample rate');
    assert.equal(cue.durationSeconds, phrase.frames / phrase.sampleRate, 'cue sheet / master duration');
    assert.equal(metrics.recordedPhrase.capturedFrames, phrase.frames, 'recorded phrase / master frames');
    assert.equal(metrics.recordedPhrase.sampleRate, phrase.sampleRate, 'recorded phrase / master sample rate');
    assert.ok(phrase.peak > 30 && phrase.peak < 32767, 'master must contain signal without a full-scale sample');

    const decks = ['A', 'B'];
    const ids = ['dj-demo-extended', 'dj-demo-drama'];
    assert.deepEqual(cue.assets.map(a => a.id), ids, 'expected demo source order');
    for (const [i, asset] of cue.assets.entries()) {
        const demo = demos.find(d => d.id === ids[i]);
        assert.ok(demo, 'bundled asset missing from manifest');
        assert.equal(asset.deck, decks[i], 'deck assignment');
        assert.equal(asset.source, 'cc0-demo', 'source kind');
        for (const key of ['title', 'artist', 'sourcePage', 'license', 'licenseUrl']) {
            assert.equal(asset[key], demo[key], 'bundled ' + key + ' for deck ' + decks[i]);
        }
    }
    assert.deepEqual(cue.marks.filter(m => m.type === 'play').map(m => [m.deck, m.assetId]),
        decks.map((deck, i) => [deck, ids[i]]), 'play marks for both credited decks');
    let previous = 0;
    for (const mark of cue.marks) {
        assert.ok(Number.isFinite(mark.offsetSeconds) && mark.offsetSeconds >= previous && mark.offsetSeconds <= cue.durationSeconds,
            'cue mark out of order or outside recording');
        previous = mark.offsetSeconds;
    }
    const fade = cue.marks.filter(m => m.type === 'crossfade');
    const early = fade.find(m => m.value > -1 && m.value < -0.35);
    const mid = fade.find(m => m.offsetSeconds === metrics.recordedPhrase.middleCueSeconds);
    const end = fade.find(m => m.offsetSeconds === metrics.recordedPhrase.deckBOnlyCueSeconds);
    assert.ok(fade[0]?.value === -1 && early && mid && Math.abs(mid.value) < 0.3 && end?.value === 1 &&
        early.offsetSeconds < mid.offsetSeconds && mid.offsetSeconds < end.offsetSeconds, 'crossfader marks for A, blend and B');
    // UI fader marks are sampled, not sample-accurate downbeats (same fit as the recorder).
    const seconds = 2 * (end.offsetSeconds - early.offsetSeconds) / (1 - early.value);
    const phraseInfo = metrics.recordedPhrase;
    assert.ok(phraseInfo.bars === 8 && Math.abs(seconds - 16) < 0.6, 'eight-bar demo transition');
    assert.ok(Math.abs(seconds - phraseInfo.fadeSeconds) <= 1 / phrase.sampleRate &&
        Math.abs(end.offsetSeconds - seconds - phraseInfo.estimatedFadeStartSeconds) <= 1 / phrase.sampleRate,
    'reported fade timing does not agree with cue marks');

    assert.equal(metrics.cueControl.device, 'emulated', 'type of cue control');
    assert.equal(metrics.cueControl.frames, cueOnly.frames, 'control frames');
    assert.equal(metrics.cueControl.sampleRate, cueOnly.sampleRate, 'control sample rate');
    assert.ok(cueOnly.frames >= cueOnly.sampleRate * 0.25, 'cue control shorter than 250 ms');
    assert.ok(cueOnly.peak <= 3, 'cue-only master exceeds -80 dBFS');
    assert.equal(metrics.cueControl.peakPcm16, cueOnly.peak, 'reported control peak');
    assert.ok(Number.isFinite(metrics.cuePcmPeak) && metrics.cuePcmPeak > 0, 'missing reported cue signal');
    return { phrase, cueOnly, physicalHeadphones: 'not_tested', musicalDownbeats: 'not_tested' };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    readListeningKit(process.argv[2]).then(verifyListeningKit).then(report => {
        console.log(JSON.stringify(report));
    }).catch(error => {
        console.error('DJ listening kit failed: ' + error.message);
        process.exitCode = 1;
    });
}

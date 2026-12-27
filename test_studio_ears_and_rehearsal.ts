import assert from 'node:assert/strict';
import test from 'node:test';
import { Ears, momentOf, SPECTRUM } from '@/lib/audio/ears';
import { buildSetRehearsalSection, type Rehearsal } from '@/lib/studio/rehearse';
import { DJ_MACRO_IDS, resolveDjMacroPlacement } from '@/lib/studio/djMacros';

function spectrumOf(samples: Float32Array): Float32Array {
    const size = samples.length, re = new Float64Array(size), im = new Float64Array(size), bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
        let place = 0;
        for (let bit = 0, rest = i; bit < bits; bit++, rest >>= 1) place = (place << 1) | (rest & 1);
        re[place] = samples[i] * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / size) + 0.08 * Math.cos((4 * Math.PI * i) / size));
    }
    for (let length = 2; length <= size; length *= 2) {
        for (let step = 0; step < length / 2; step++) {
            const cos = Math.cos((-2 * Math.PI * step) / length);
            const sin = Math.sin((-2 * Math.PI * step) / length);
            for (let i = step; i < size; i += length) {
                const j = i + length / 2;
                const a = re[j] * cos - im[j] * sin;
                const b = re[j] * sin + im[j] * cos;
                re[j] = re[i] - a;
                im[j] = im[i] - b;
                re[i] += a;
                im[i] += b;
            }
        }
    }
    return Float32Array.from({ length: size / 2 }, (_, i) => 20 * Math.log10(Math.max(1e-12, Math.hypot(re[i], im[i]) / size)));
}

function makeToneMoment(hz: number, level: number, rate = 48_000) {
    const samples = Float32Array.from({ length: SPECTRUM }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate));
    const side = { samples, spectrum: spectrumOf(samples) };
    return momentOf([side, side], rate);
}

test('FOH Ears v2: detects sidechain pumpingDb vs steady bass and flags unducked lowEndClash', () => {
    const kickHit = makeToneMoment(60, 0.8);
    const silence = makeToneMoment(60, 0);
    const steadyBass = makeToneMoment(65, 0.72);
    const duckedLowBass = makeToneMoment(65, 0.16);
    const duckedFullBass = makeToneMoment(65, 0.78);

    // 1. Steady unducked sub bass colliding with 4-on-the-floor kick
    const clashedEars = new Ears();
    for (let tick = 0; tick < 40; tick++) {
        const d = tick % 5 < 3 ? kickHit : silence;
        clashedEars.add(steadyBass, { drums: d, bass: steadyBass });
    }
    const clashed = clashedEars.read()!;
    assert.ok((clashed.stems.bass?.pumpingDb ?? 0) < 1.0, `Steady bass pumpingDb should be < 1 dB, got ${clashed.stems.bass?.pumpingDb}`);
    assert.equal(clashed.lowEndClash, true, 'Simultaneous unducked kick + sub bass must flag lowEndClash');
    assert.ok(clashed.fohHints?.some((h) => /clash in the sub lows/i.test(h)), 'FOH hints must recommend .duck("bass") or low EQ cut');

    // 2. Sidechain-ducked bass pumping out of the kick's way
    const duckedEars = new Ears();
    for (let tick = 0; tick < 40; tick++) {
        const kickActive = tick % 5 < 2;
        const d = kickActive ? kickHit : silence;
        const b = kickActive ? duckedLowBass : duckedFullBass;
        duckedEars.add(b, { drums: d, bass: b });
    }
    const ducked = duckedEars.read()!;
    assert.ok((ducked.stems.bass?.pumpingDb ?? 0) >= 6.0, `Sidechained bass pumpingDb should be >= 6 dB, got ${ducked.stems.bass?.pumpingDb}`);
    assert.equal(ducked.lowEndClash, false, 'Sidechained bass with healthy pumpingDb must clear lowEndClash');
});

test('SetRehearsalSection computes section-to-section deltaLufs and per-stem LUFS cleanly', () => {
    const introReport: Rehearsal = {
        bars: 4,
        key: 'F minor',
        mix: { loudness: -13.4, peak: -2.1, low: -14, mid: -16, high: -22 },
        stems: {
            drums: { loudness: -15.2, peak: -3.0, low: -16, mid: -18, high: -22 },
            bass: { loudness: -19.8, peak: -5.1, low: -18, mid: -30, high: -60 },
        },
        problems: [],
        notes: [],
    };
    const dropReport: Rehearsal = {
        bars: 4,
        key: 'F minor',
        mix: { loudness: -10.1, peak: -1.1, low: -11, mid: -13, high: -18 },
        stems: {
            drums: { loudness: -12.8, peak: -1.8, low: -13, mid: -15, high: -19 },
            bass: { loudness: -16.4, peak: -2.9, low: -15, mid: -26, high: -58 },
        },
        problems: [],
        notes: ['3.3 dB louder than the loudest part so far.'],
    };

    const s1 = buildSetRehearsalSection(1, 'Intro', introReport, null);
    const s2 = buildSetRehearsalSection(33, 'Drop', dropReport, s1.loudness);
    assert.equal(s1.deltaLufs, null);
    assert.equal(s1.key, 'F minor');
    assert.equal(s2.loudness, -10.1);
    assert.equal(s2.deltaLufs, 3.3);
    assert.equal(s2.stemLufs.drums, -12.8);
});

test('DJ Macros resolve exact turnaround beats and hold lengths in 4/4', () => {
    assert.equal(DJ_MACRO_IDS.length, 7);
    const cut1 = resolveDjMacroPlacement('pre_drop_cut_1b', { barBeatsCount: 4, currentBar: 7, currentBeatInBar: 2.0, endBar: 64 });
    assert.equal(cut1.targetBar, 7);
    assert.equal(cut1.beat, 4);
    assert.equal(cut1.forBeats, 1);

    // Late in bar 7 (beat 3.75) -> advances cleanly to bar 8, beat 4
    const cut1Late = resolveDjMacroPlacement('pre_drop_cut_1b', { barBeatsCount: 4, currentBar: 7, currentBeatInBar: 3.75, endBar: 64 });
    assert.equal(cut1Late.targetBar, 8);
    assert.equal(cut1Late.beat, 4);

    const stutter2 = resolveDjMacroPlacement('drum_stutter_fill_2b', { barBeatsCount: 4, currentBar: 15, currentBeatInBar: 1.5, endBar: 64 });
    assert.equal(stutter2.targetBar, 15);
    assert.equal(stutter2.beat, 3);
    assert.equal(stutter2.forBeats, 2);
});

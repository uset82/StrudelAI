import assert from 'node:assert/strict';
import test from 'node:test';
import { Ears, momentOf, SPECTRUM, type Moment } from '@/lib/audio/ears';
import { earGain, readSound } from '@/lib/audio/loudness';
import { sampleMeterTapsLabeled, snapshotTapLevelsLabeled } from '@/lib/audio/studioMixerLevels';

/** The spectrum of a sound as an AnalyserNode without smoothing gives it: a Blackman window, then dB of |X| / N. */
function spectrumOf(samples: Float32Array) {
    const size = samples.length, re = new Float64Array(size), im = new Float64Array(size), bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
        let place = 0;
        for (let bit = 0, rest = i; bit < bits; bit++, rest >>= 1) place = place << 1 | rest & 1;
        re[place] = samples[i] * (.42 - .5 * Math.cos(2 * Math.PI * i / size) + .08 * Math.cos(4 * Math.PI * i / size));
    }
    for (let length = 2; length <= size; length *= 2) for (let step = 0; step < length / 2; step++) {
        const cos = Math.cos(-2 * Math.PI * step / length), sin = Math.sin(-2 * Math.PI * step / length);
        for (let i = step; i < size; i += length) {
            const j = i + length / 2, a = re[j] * cos - im[j] * sin, b = re[j] * sin + im[j] * cos;
            re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b;
        }
    }
    return Float32Array.from({ length: size / 2 }, (_, i) => 20 * Math.log10(Math.hypot(re[i], im[i]) / size));
}
const side = (samples: Float32Array) => ({ samples, spectrum: spectrumOf(samples) });
const tone = (hz: number, level: number, rate = 48_000, from = 0) => Float32Array.from({ length: SPECTRUM }, (_, i) => level * Math.sin(2 * Math.PI * hz * (from + i) / rate));
const near = (actual: number, expected: number, within: number, what: string) => assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual}, expected ${expected}`);
const listen = (ticks: number, at: (tick: number) => { mix?: Moment } & Partial<Record<'drums' | 'bass' | 'melody' | 'fx', Moment>>) => {
    const ears = new Ears();
    for (let tick = 0; tick < ticks; tick++) { const { mix, ...stems } = at(tick); ears.add(mix ?? Object.values(stems)[0]!, stems); }
    return ears.read();
};

test('the ears read the same numbers from a spectrum as the meter reads from the samples', async () => {
    for (const rate of [44_100, 48_000]) for (const [hz, level] of [[60, .5], [997, 1], [3000, .2], [9000, .3]]) {
        const samples = tone(hz, level, rate), moment = momentOf([side(samples), side(samples)], rate);
        const heard = listen(20, () => ({ melody: moment }))!.stems.melody!, long = Float32Array.from({ length: rate * 2 }, (_, i) => level * Math.sin(2 * Math.PI * hz * i / rate));
        const measured = await readSound([{ channels: [long, long] }], rate);
        near(heard.loudness, measured.loudness, .3, `${hz} Hz at ${rate}, loudness`);
        near(heard.peak, measured.peak, .1, `${hz} Hz, peak`);
        const area = hz < 200 ? 'low' : hz > 4000 ? 'high' : 'mid';
        near(heard[area], 20 * Math.log10(level) - 3, .3, `${hz} Hz, ${area}`);
    }
    // One side only is half the power, and the master fader counts.
    const samples = tone(997, 1), rest = new Float32Array(SPECTRUM);
    near(listen(20, () => ({ melody: momentOf([side(samples), side(rest)], 48_000) }))!.stems.melody!.loudness, -3, .2, 'one side');
    near(listen(20, () => ({ melody: momentOf([side(samples), side(samples)], 48_000, .1) }))!.stems.melody!.loudness, -20, .2, 'at a tenth');
    near(10 * Math.log10(earGain(48_000, 997)), .69, .02, 'the ear at 997 Hz');
});

const sound = (hz: number, level: number) => { const samples = tone(hz, level); return momentOf([side(samples), side(samples)], 48_000); };
const kick = sound(62, .8), hats = sound(8000, .2), silence = sound(100, 0);

test('a stem that the rest covers is named, with what covers it', () => {
    const buried = listen(80, () => ({ drums: kick, bass: sound(65, .05), melody: hats }))!;
    assert.equal(buried.seconds, 8);
    assert.equal(buried.stems.bass!.clear, 0);
    assert.deepEqual(buried.notes, ['bass is hard to hear: 100% of the time it is covered, mostly by drums.']);
    const balanced = listen(80, () => ({ drums: kick, bass: sound(65, .7), melody: hats }))!;
    assert.deepEqual([balanced.stems.bass!.clear, balanced.stems.melody!.clear, balanced.notes], [100, 100, []]);
    // Alone in its octave, but far below the mix: nobody hears it either.
    assert.equal(listen(80, () => ({ drums: kick, melody: sound(1000, .005) }))!.stems.melody!.clear, 0);
});

test('only the time a stem plays counts, and soft effects are no fault', () => {
    // The bass answers the kick: covered on every fourth beat, free in between, silent half of the time.
    const answer = listen(80, tick => ({ drums: tick % 8 < 2 ? kick : silence, bass: tick % 8 < 4 ? sound(65, .1) : silence }))!;
    assert.equal(answer.stems.bass!.clear, 50);
    const texture = listen(80, () => ({ drums: kick, fx: sound(65, .02) }))!;
    assert.deepEqual([texture.stems.fx!.clear, texture.notes], [0, []]);
    assert.equal(listen(80, () => ({ drums: kick, bass: silence }))!.stems.bass, undefined, 'A silent stem is left out');
});

test('the ears need a second of sound, and forget what is older than eight', () => {
    assert.equal(listen(9, () => ({ drums: kick })), null);
    const ears = new Ears();
    for (let tick = 0; tick < 200; tick++) ears.add(kick, { drums: kick, ...(tick < 100 ? { bass: sound(65, .7) } : {}) });
    assert.deepEqual(Object.keys(ears.read()!.stems), ['drums']);
    ears.clear();
    assert.equal(ears.read(), null);
});

test('CH3.01: every Ears labeled reading carries measurement point, window, age and coverage', () => {
    const ears = new Ears({ tapPoint: 'post_limiter_master', windowSec: 8 });
    for (let tick = 0; tick < 20; tick++) ears.add(kick, { drums: kick });
    assert.equal('meta' in ears.read()!, false, 'v1 Hearing shape stays untouched');
    const hearing = ears.readLabeled()!;
    assert.equal(hearing.meta.tapPoint, 'post_limiter_master');
    assert.equal(hearing.meta.windowSec, 8);
    assert.equal(hearing.meta.coverageRatio, 0.25);
    assert.ok(hearing.meta.ageMs >= 0);
    assert.deepEqual(hearing.meta.missingSamples, []);
    assert.deepEqual(hearing.meta.silentStems, []);
    ears.setStaleDuringReconnect(true);
    assert.equal(ears.readLabeled()!.meta.staleDuringReconnect, true);
    assert.equal(ears.metadata().tapPoint, 'post_limiter_master');
});

test('CH3.01: a silent channel and a missing sample are distinguishable', () => {
    const ears = new Ears();
    for (let tick = 0; tick < 80; tick++) ears.add(kick, { drums: kick, bass: silence });
    const silentReading = ears.readLabeled()!;
    assert.equal(silentReading.meta.coverageRatio, 1);
    assert.deepEqual(silentReading.meta.silentStems, ['bass']);
    assert.deepEqual(silentReading.meta.missingSamples, []);
    assert.equal(silentReading.stems.bass, undefined, 'a silent stem is reported in meta, not as a loudness reading');

    ears.noteMissingSample('vcsl_sd:decode_failed');
    const missingReading = ears.readLabeled()!;
    assert.deepEqual(missingReading.meta.missingSamples, ['vcsl_sd:decode_failed']);
    assert.deepEqual(missingReading.meta.silentStems, ['bass'], 'a missing sample is not a silent channel');
});

/** Minimal AnalyserNode stand-in for labeled meter taps: no AudioContext is created. */
function fakeTap(samples: Float32Array, state: AudioContextState = 'running'): AnalyserNode {
    return {
        context: { state, sampleRate: 48_000 },
        fftSize: samples.length,
        getFloatTimeDomainData: (out: Float32Array) => out.set(samples),
    } as unknown as AnalyserNode;
}

test('CH3.01: labeled meter taps distinguish missing observations from silent channels', () => {
    const zeros = new Float32Array(256);
    const tone = Float32Array.from({ length: 256 }, (_, i) => .5 * Math.sin(2 * Math.PI * 440 * i / 48_000));

    const missing = sampleMeterTapsLabeled(undefined, 'internal_mix');
    assert.equal(missing.meta.status, 'missing_observation');
    assert.equal(missing.peakDbfs, null, 'missing observation is null, never 0');
    assert.equal(missing.rmsDbfs, null);
    assert.equal(missing.meta.ageMs, null);
    assert.equal(missing.meta.coverageRatio, 0);
    assert.equal(missing.meta.missingSamples.length, 1);

    const suspended = sampleMeterTapsLabeled([fakeTap(zeros, 'suspended')], 'internal_mix');
    assert.equal(suspended.meta.status, 'missing_observation');
    assert.equal(suspended.peakDbfs, null);

    const silent = sampleMeterTapsLabeled([fakeTap(zeros), fakeTap(zeros)], 'master_post_limiter', ['left', 'right']);
    assert.equal(silent.meta.status, 'silent');
    assert.equal(silent.peakDbfs, -120);
    assert.equal(silent.meta.coverageRatio, 1);
    assert.equal(silent.meta.windowSec, 256 / 48_000);
    assert.ok(silent.meta.ageMs !== null && silent.meta.ageMs >= 0);
    assert.deepEqual(silent.meta.silentChannels, ['left', 'right']);
    assert.deepEqual(silent.meta.missingSamples, []);

    const measured = sampleMeterTapsLabeled([fakeTap(tone), fakeTap(tone)], 'code_stem', ['left', 'right']);
    assert.equal(measured.meta.status, 'measured');
    assert.ok(measured.peakDbfs! > -10);
    assert.deepEqual(measured.meta.silentChannels, []);
});

test('CH3.01: labeled mixer snapshot reports coverage and lists absent stems as missing, not silent', () => {
    const zeros = new Float32Array(256);
    const tone = Float32Array.from({ length: 256 }, (_, i) => .5 * Math.sin(2 * Math.PI * 440 * i / 48_000));
    const taps = {
        drums: [fakeTap(tone), fakeTap(tone)],
        bass: [fakeTap(zeros), fakeTap(zeros)],
        melody: undefined,
        voice: undefined,
        fx: undefined,
    };
    const snap = snapshotTapLevelsLabeled([fakeTap(tone), fakeTap(tone)],
        (track) => taps[track as keyof typeof taps] as readonly AnalyserNode[] | undefined, 'internal_mix');
    assert.equal(snap.meta.coverageRatio, 0.5);
    assert.equal(snap.meta.sampleCount, 3);
    assert.equal(snap.meta.expectedSamples, 6);
    assert.equal(snap.master.meta.status, 'measured');
    assert.equal(snap.tracks.bass!.meta.status, 'silent');
    assert.equal(snap.tracks.melody, undefined);
    assert.equal(snap.meta.missingSamples.filter((s) => s.startsWith('track:')).length, 3);
    assert.ok(snap.meta.silentChannels.some((s) => s.includes('bass')));
});

test('CH3.06: sub-bass below 60 Hz is separate from the wider low band (45 / 110 / 170 Hz + silent)', () => {
    const probe = (hz: number, level: number) => {
        const moment = sound(hz, level);
        const ears = new Ears();
        for (let tick = 0; tick < 20; tick++) ears.add(moment, { bass: moment });
        const labeled = ears.readLabeled()!;
        const v3 = ears.readV3()!;
        assert.ok(labeled && v3, `labeled and v3 readings exist for ${hz} Hz`);
        assert.deepEqual(labeled.bands, v3.mix.bands, 'labeled bands match v3 bands');
        return { labeled, v3 };
    };

    // 45 Hz sits strictly below 60 Hz: sub carries it, lowMid (60-200 Hz) does not.
    const sub = probe(45, .5);
    assert.ok(sub.labeled.bands.sub > -15, `45 Hz sub band: ${sub.labeled.bands.sub}`);
    assert.ok(sub.labeled.bands.lowMid < sub.labeled.bands.sub - 10, `45 Hz must not leak into lowMid: ${sub.labeled.bands.lowMid}`);
    assert.ok(sub.labeled.bands.mid <= -60 && sub.labeled.bands.high <= -60);
    near(sub.labeled.mix.low, sub.labeled.bands.sub, 1, '45 Hz wide low equals sub');
    assert.equal(sub.v3.subBassCollapseWarning, false, 'strong sub with active bass is not a collapse');

    // 110 Hz and 170 Hz sit in the wider low band but above 60 Hz: not sub-bass.
    for (const hz of [110, 170]) {
        const lowMid = probe(hz, .5);
        assert.ok(lowMid.labeled.bands.lowMid > -15, `${hz} Hz lowMid band: ${lowMid.labeled.bands.lowMid}`);
        assert.ok(lowMid.labeled.bands.sub < -50, `${hz} Hz must not count as sub: ${lowMid.labeled.bands.sub}`);
        near(lowMid.labeled.mix.low, lowMid.labeled.bands.lowMid, 1, `${hz} Hz wide low equals lowMid`);
        assert.deepEqual(lowMid.v3.meta.silentStems, []);
    }
    const h170 = probe(170, .5);
    assert.ok(h170.labeled.bands.lowMid > h170.labeled.bands.mid + 10, '170 Hz stays out of the mid band');

    // The wide low band is the union of sub (<60 Hz) and lowMid (60-200 Hz).
    for (const [hz, level] of [[45, .5], [110, .5], [170, .5]] as const) {
        const { labeled } = probe(hz, level);
        const union = 10 * Math.log10(10 ** (labeled.bands.sub / 10) + 10 ** (labeled.bands.lowMid / 10));
        near(labeled.mix.low, Math.max(-70, union), 1, `${hz} Hz wide low = sub + lowMid`);
    }

    // Silent input: every band at the -70 dB floor, nothing mislabelled as a missing sample.
    const silentEars = new Ears();
    for (let tick = 0; tick < 20; tick++) silentEars.add(silence, { bass: silence });
    const silent = silentEars.readLabeled()!;
    const silentV3 = silentEars.readV3()!;
    assert.deepEqual(silent.bands, { sub: -70, lowMid: -70, mid: -70, high: -70 });
    assert.equal(silent.mix.loudness, -70);
    assert.equal(silent.meta.coverageRatio, 0.25);
    assert.deepEqual(silent.meta.silentStems, ['bass']);
    assert.deepEqual(silent.meta.missingSamples, []);
    assert.equal(silentV3.subBassCollapseWarning, false, 'silence is not a sub-bass collapse');
});

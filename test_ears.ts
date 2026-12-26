import assert from 'node:assert/strict';
import test from 'node:test';
import { Ears, momentOf, SPECTRUM, type Moment } from '@/lib/audio/ears';
import { earGain, readSound } from '@/lib/audio/loudness';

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

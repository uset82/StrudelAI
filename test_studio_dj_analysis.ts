import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyseDjPulse, DJ_ANALYSIS_MAX_SECONDS } from './src/lib/dj/beatAnalysis';
import { analyseDjBeatgrid } from './src/lib/dj/beatAnalysisClient';

const rate = 6000;

function pulseFixture(seconds: number, byBeat: (at: number) => { time: number; strength?: number }[]) {
    const pcm = new Float32Array(seconds * rate);
    for (const { time, strength = 1 } of byBeat(seconds)) {
        const frame = Math.round(time * rate);
        for (let i = 0; i < Math.round(rate * 0.037); i++) {
            if (frame + i >= 0 && frame + i < pcm.length) {
                pcm[frame + i] += strength * Math.exp(-i / (rate * 0.008)) * Math.cos(2 * Math.PI * 82 * i / rate);
            }
        }
    }
    return pcm;
}

function regular(seconds: number, bpm: number, offset: number) {
    const beats = Math.floor((seconds - offset) * bpm / 60);
    return Array.from({ length: Math.max(0, beats) }, (_, i) => ({ time: offset + i * 60 / bpm, strength: i % 4 === 0 ? 0.91 : 0.65 }));
}

test('regular pulses estimate tempo and first pulse after a silent intro, not an invented downbeat', () => {
    const pcm = pulseFixture(28, seconds => regular(seconds, 127.4, 1.337));
    const stereo = [pcm, Float32Array.from(pcm, n => -n)];
    const result = analyseDjPulse(stereo, rate);
    assert.equal(result.reason, 'ready');
    assert(result.bpm !== null && Math.abs(result.bpm - 127.4) < 0.25, JSON.stringify(result));
    assert(result.beatOffsetSec !== null && Math.abs(result.beatOffsetSec - 1.337) < 0.030, JSON.stringify(result));
    assert(result.confidence > 0.75, JSON.stringify(result));
});

test('a common even beat is not mislabeled as half-time or double-time', () => {
    const pcm = pulseFixture(24, seconds => regular(seconds, 120, 0.3));
    const result = analyseDjPulse([pcm], rate);
    assert.equal(result.reason, 'ready');
    assert(result.bpm !== null && Math.abs(result.bpm - 120) < 0.2, JSON.stringify(result));
});

test('multiple incompatible pulse trains do not produce one confident grid', () => {
    const pcm = pulseFixture(34, seconds => [
        ...regular(seconds, 111, 0.22),
        ...regular(seconds, 157, 0.4),
    ]);
    const result = analyseDjPulse([pcm], rate);
    assert(['ambiguous', 'weak'].includes(result.reason), JSON.stringify(result));
    assert.equal(result.bpm, null);
    assert.equal(result.beatOffsetSec, null);
});

test('silence, sparse transients and short recordings are reported without a BPM', () => {
    assert.equal(analyseDjPulse([new Float32Array(rate * 8)], rate).reason, 'silence');
    const sparse = pulseFixture(15, () => [{ time: 1 }, { time: 8 }]);
    assert.equal(analyseDjPulse([sparse], rate).reason, 'weak');
    assert.equal(analyseDjPulse([new Float32Array(rate * 2)], rate).reason, 'too_short');
});

test('analysis ignores samples beyond the first 72 seconds', () => {
    const pcm = pulseFixture(DJ_ANALYSIS_MAX_SECONDS + 1, () => [{ time: DJ_ANALYSIS_MAX_SECONDS + 0.2 }]);
    const result = analyseDjPulse([pcm], rate);
    assert.equal(result.reason, 'silence');
    assert.equal(result.analysedSeconds, DJ_ANALYSIS_MAX_SECONDS);
});

test('an already cancelled request does not read samples or start a worker', async () => {
    const cancellation = new AbortController();
    cancellation.abort();
    const input = {
        get sampleRate(): number { throw new Error('Aborted analysis must not touch the buffer'); },
    } as unknown as AudioBuffer;
    await assert.rejects(analyseDjBeatgrid(input, { signal: cancellation.signal }), { name: 'AbortError' });
});

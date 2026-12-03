import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoTrimSsnnReference, SSNN_TRIM_MAX_SECONDS, SSNN_TRIM_MIN_SECONDS } from './src/lib/ssnn/referenceTrim';

const step = 0.01;

test('skips leading silence and a single click while preserving the first synth attack and release', () => {
    const activity = new Float32Array(800);
    activity[20] = 0.95;
    activity.set([0.0008, 0.003, 0.012, 0.044], 153);
    activity.fill(0.12, 157, 184);
    activity.set([0.043, 0.013, 0.003, 0.0009, 0.0003], 184);
    activity.fill(0.55, 350, 410);

    const range = autoTrimSsnnReference(activity, step, 8);
    assert.ok(range.start >= 1.49 && range.start < 1.53);
    assert.ok(range.end > 1.89 && range.end < 1.96);
    assert.deepEqual(autoTrimSsnnReference(activity, step, 8), range);
});

test('separates the first drum hit from a steady room floor and later hits', () => {
    const activity = new Float32Array(400).fill(0.002);
    activity.set([0.2, 0.108, 0.054, 0.022, 0.009, 0.004], 120);
    activity.set([0.22, 0.06, 0.02], 155);

    const range = autoTrimSsnnReference(activity, step, 4);
    assert.ok(range.start >= 1.18 && range.start < 1.2);
    assert.ok(range.end > 1.26 && range.end < 1.33);
});

test('keeps a quiet note and also handles a one-bin drum transient', () => {
    const quiet = new Float32Array(100);
    quiet.fill(0.0002, 46, 59);
    const quietRange = autoTrimSsnnReference(quiet, step, 1);
    assert.ok(quietRange.start < 0.46 && quietRange.end >= 0.59);

    const hit = new Float32Array(110);
    hit[80] = 0.25;
    const hitRange = autoTrimSsnnReference(hit, step, 1.1);
    assert.ok(hitRange.start >= 0.78 && hitRange.start < 0.8);
    assert.ok(hitRange.end - hitRange.start >= SSNN_TRIM_MIN_SECONDS);
});

test('finds a late event on a long file and caps its sustained region', () => {
    const activity = new Float32Array(60_000);
    activity.fill(0.4, 42_000, 47_000);
    const range = autoTrimSsnnReference(activity, step, 600);
    assert.ok(range.start > 419.97 && range.start < 420);
    assert.equal(range.end, range.start + SSNN_TRIM_MAX_SECONDS);
});

test('can look from a requested source position and always stays inside the file', () => {
    const activity = new Float32Array(500);
    activity.fill(0.21, 65, 95);
    activity.fill(0.4, 146, 162);
    const later = autoTrimSsnnReference(activity, step, 5, 1.2);
    assert.ok(later.start >= 1.44 && later.start < 1.46);
    assert.ok(later.end > 1.62 && later.end < 1.69);

    assert.deepEqual(autoTrimSsnnReference(activity, step, 5, 3), { start: 3, end: 5 });
    assert.deepEqual(autoTrimSsnnReference(activity, step, 5, 9), { start: 4.97, end: 5 });
});

test('returns a bounded selection on empty, silent, short or incomplete activity', () => {
    assert.deepEqual(autoTrimSsnnReference(new Float32Array(0), step, 9), { start: 0, end: 2 });
    assert.deepEqual(autoTrimSsnnReference(new Float32Array(100), step, 0.01), { start: 0, end: 0.01 });
    assert.deepEqual(autoTrimSsnnReference(new Float32Array(0), NaN, NaN), { start: 0, end: 0 });
    assert.deepEqual(autoTrimSsnnReference(Float32Array.of(NaN, Infinity, -1), step, 1), { start: 0, end: 1 });
});

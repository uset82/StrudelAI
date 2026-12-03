import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSsnnGenePatch } from './src/lib/ssnn/genes';
import { analyzeSsnnReference } from './src/lib/ssnn/geneMatchAnalysis';
import { fitSsnnReference, type SsnnGeneMatchProgress } from './src/lib/ssnn/geneMatch';
import { renderSsnnGene } from './src/lib/ssnn/geneVoice';

const sampleRate = 22050;

function result(job: Generator<SsnnGeneMatchProgress>) {
    let last: SsnnGeneMatchProgress | undefined;
    for (const update of job) last = update;
    assert.ok(last?.done);
    return last;
}

test('search improves an editable synth match and honors a manual pitch', () => {
    const patch = createSsnnGenePatch('pitched', 233.08, 4077);
    Object.assign(patch.genes, { shape: 0.53, attack: 0.21, sustain: 0.36, cutoff: 0.62, fm: 0.14 });
    const samples = renderSsnnGene(patch, { sampleRate, duration: 0.6 });
    const measured = analyzeSsnnReference(samples, sampleRate, 'pitched');
    assert.ok(measured.pitchHz && Math.abs(measured.pitchHz - patch.rootHz) < 3);
    assert.ok(measured.pitchConfidence > 0.85);

    const input = { samples, sampleRate, kind: patch.kind, rootHz: 233.08, budget: 72, seed: 55 };
    const baseline = result(fitSsnnReference(input, { strategy: 'initial' }));
    const fitted = result(fitSsnnReference(input));
    assert.equal(fitted.evaluated, 72);
    assert.ok(fitted.candidates[0].score > baseline.candidates[0].score);
    assert.ok(fitted.candidates.length > 1);
    assert.ok(fitted.candidates.every(candidate => candidate.patch.rootHz === 233.08));
    assert.deepEqual(result(fitSsnnReference(input)), fitted);
});

test('a noisy drum has no pitch target and malformed or silent input is rejected', () => {
    const patch = createSsnnGenePatch('drum', 87, 702);
    Object.assign(patch.genes, { noise: 0.88, attack: 0.09, decay: 0.35, cutoff: 0.8, pitchSweep: 0.2 });
    const samples = renderSsnnGene(patch, { sampleRate, duration: 0.38 });
    const input = { samples, sampleRate, kind: patch.kind, budget: 48 };
    const initial = result(fitSsnnReference(input, { strategy: 'initial' }));
    const fitted = result(fitSsnnReference(input));
    assert.equal(fitted.analysis.pitchHz, null);
    assert.equal(fitted.candidates[0].metrics.pitch, null);
    assert.ok(fitted.candidates[0].score > initial.candidates[0].score);
    assert.throws(() => analyzeSsnnReference(new Float32Array(4000), sampleRate, 'drum'), /silent/);
    assert.throws(() => analyzeSsnnReference(samples, 0, 'drum'), /unsupported/);
    assert.throws(() => result(fitSsnnReference({ ...input, rootHz: 8100 })), /root frequency/);
});

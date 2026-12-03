import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { createSsnnGenePatch, growSsnnGenePatch, plantSsnnGeneBranch, sanitizeSsnnGenePatch, SSNN_GENE_CONTROLS } from './src/lib/ssnn/genes';
import { getSsnnGeneEnvelope, renderSsnnGene } from './src/lib/ssnn/geneVoice';
import { sanitizeIncomingSsnnConfig } from './src/lib/ssnn/safeConfig';
import { parseSsnnLabPreset, writeSsnnLabPreset } from './src/lib/studio/ssnnSessionFile';

test('sound genes survive a portable preset and reject invalid columns without changing factory presets', () => {
    const state = createDefaultSSNNState();
    const patch = createSsnnGenePatch('pitched', 220, 42);
    const legacyPreset = parseSsnnLabPreset(writeSsnnLabPreset(state));
    assert.equal(legacyPreset.columns[0].genePatch, undefined);

    state.columns[0].genePatch = patch;
    const restored = parseSsnnLabPreset(writeSsnnLabPreset(state));
    assert.deepEqual(restored.columns[0].genePatch, patch);
    assert.equal(restored.isEnabled, false);
    assert.equal(restored.specListen, false);
    assert.equal(sanitizeSsnnGenePatch({ ...patch, genes: { ...patch.genes, noise: 2 } }), null);
    const wrongVersion = state.columns.map(column => ({ ...column, genePatch: { ...patch, version: 42 } }));
    assert.equal(sanitizeIncomingSsnnConfig({ columns: wrongVersion }).columns, undefined);
});

test('branch growth is deterministic and keeps the seed root and envelope timing', () => {
    const patch = createSsnnGenePatch('pitched');
    const grown = growSsnnGenePatch(patch, 2, 0.8);
    assert.deepEqual(growSsnnGenePatch(patch, 2, 0), patch);
    assert.deepEqual(growSsnnGenePatch(patch, 2, 0.8), grown);
    assert.notDeepEqual(growSsnnGenePatch(patch, 4, 0.8), grown);
    assert.equal(grown.rootHz, patch.rootHz);
    assert.equal(grown.genes.pitchSweep, patch.genes.pitchSweep);
    assert.deepEqual(getSsnnGeneEnvelope(grown), getSsnnGeneEnvelope(patch));
    assert.ok(sanitizeSsnnGenePatch(grown));
    const planted = plantSsnnGeneBranch(patch, 2, 0.8);
    assert.deepEqual(renderSsnnGene(planted, { sampleRate: 22050, duration: 0.6 }),
        renderSsnnGene(grown, { sampleRate: 22050, duration: 0.6 }));
    assert.notDeepEqual(growSsnnGenePatch(planted, 2, 0.8).genes, growSsnnGenePatch(grown, 2, 0.8).genes);
    assert.deepEqual(sanitizeSsnnGenePatch(planted), planted);
});

test('every editable sound gene reaches the shared renderer', () => {
    const patch = createSsnnGenePatch('pitched');
    const options = { sampleRate: 22050, duration: 0.9, spike: 0.9 };
    const original = renderSsnnGene(patch, options);
    for (const { key } of SSNN_GENE_CONTROLS) {
        const edited = { ...patch, genes: { ...patch.genes, [key]: 0.92 } };
        const output = renderSsnnGene(edited, options);
        let squaredDelta = 0;
        for (let i = 0; i < output.length; i++) squaredDelta += (output[i] - original[i]) ** 2;
        assert.ok(squaredDelta > 0.00001, key + ' must audibly alter the rendered signal');
    }
    const quietSpike = renderSsnnGene(patch, { ...options, spike: 0.1 });
    assert.deepEqual(quietSpike, original, 'A patch must opt into spike modulation.');
});

function tonePower(pcm: Float32Array, sampleRate: number, frequency: number) {
    let real = 0, imaginary = 0;
    for (let i = Math.round(0.05 * sampleRate); i < Math.round(0.18 * sampleRate); i++) {
        const angle = 2 * Math.PI * frequency * i / sampleRate;
        real += pcm[i] * Math.cos(angle);
        imaginary += pcm[i] * Math.sin(angle);
    }
    return real * real + imaginary * imaginary;
}

test('pitched matches remain transposable and drum renders are seeded and bounded', () => {
    const sampleRate = 22050;
    const patch = createSsnnGenePatch('pitched', 220, 42);
    patch.genes.shape = 0;
    patch.genes.mix = 0;
    patch.genes.fm = 0;
    patch.genes.noise = 0;
    const pitchA = renderSsnnGene(patch, { sampleRate, duration: 0.7 });
    const pitchB = renderSsnnGene(patch, { sampleRate, duration: 0.7, frequency: 330 });
    assert.ok(tonePower(pitchA, sampleRate, 220) > 25 * tonePower(pitchA, sampleRate, 330));
    assert.ok(tonePower(pitchB, sampleRate, 330) > 25 * tonePower(pitchB, sampleRate, 220));

    const drum = createSsnnGenePatch('drum', 72, 37);
    const kick = renderSsnnGene(drum, { sampleRate, duration: 0.7 });
    assert.deepEqual(renderSsnnGene(drum, { sampleRate, duration: 0.7 }), kick);
    assert.ok(kick.some(value => Math.abs(value) > 0.02));
    assert.ok(kick.every(value => Number.isFinite(value) && Math.abs(value) <= 0.981));
    assert.ok(kick.at(-1) === 0);
});

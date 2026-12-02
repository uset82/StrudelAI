import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderGenomeWaveform, waveformToSvgPath } from './src/lib/synplant/botanical/waveform';
import { seededGenome, mutateGenome, type TrackGenome } from './src/lib/synplant/genome';
import { garden3dPaletteIsWarm, GARDEN3D, garden3dCssVars } from './src/lib/studio/gardenDesignTokens';
import { readFileSync } from 'node:fs';

const totalVariation = (data: Float32Array) => {
    let sum = 0;
    for (let i = 1; i < data.length; i++) sum += Math.abs(data[i] - data[i - 1]);
    return sum;
};

test('G3D-W1 · waveform is deterministic and normalised to a peak of 1', () => {
    const genome = seededGenome('bass', 'subsoil', 'wild');
    const a = renderGenomeWaveform(genome, { points: 96 });
    const b = renderGenomeWaveform({ ...genome }, { points: 96 });
    assert.equal(a.length, 96);
    assert.deepEqual(Array.from(a), Array.from(b));
    const peak = Math.max(...Array.from(a, Math.abs));
    assert.ok(Math.abs(peak - 1) < 1e-6, `peak ${peak}`);
    assert.ok(Array.from(a).every(Number.isFinite));
});

test('G3D-W2 · a darker filter yields a smoother waveform (real filter response, not decoration)', () => {
    const base: TrackGenome = { ...seededGenome('bass', 'subsoil', 'wild'), synth: 'sawtooth', spice: 0.2, fmDepth: 0, resonance: 1 };
    const bright = renderGenomeWaveform({ ...base, lpf: 0.05 }, { points: 128 });
    const dark = renderGenomeWaveform({ ...base, lpf: 0.95 }, { points: 128 });
    assert.ok(totalVariation(bright) > totalVariation(dark) * 1.4,
        `bright ${totalVariation(bright).toFixed(2)} vs dark ${totalVariation(dark).toFixed(2)}`);
});

test('G3D-W3 · different oscillators produce different shapes; mutations stay deterministic', () => {
    const base = seededGenome('melody', 'canopy', 'wild');
    const sine = renderGenomeWaveform({ ...base, synth: 'sine', fmDepth: 0, lpf: 0.1 });
    const square = renderGenomeWaveform({ ...base, synth: 'square', fmDepth: 0, lpf: 0.1 });
    let difference = 0;
    for (let i = 0; i < sine.length; i++) difference += Math.abs(sine[i] - square[i]);
    assert.ok(difference / sine.length > 0.05, 'sine and square should differ');
    const m1 = mutateGenome(base, 'wild', 'forest-1');
    const m2 = mutateGenome(base, 'wild', 'forest-1');
    assert.deepEqual(Array.from(renderGenomeWaveform(m1)), Array.from(renderGenomeWaveform(m2)));
});

test('G3D-W4 · SVG path stays inside its box', () => {
    const path = waveformToSvgPath(renderGenomeWaveform(seededGenome('bass', 'subsoil')), 72, 20, 1);
    const numbers = path.replace(/[ML]/g, ' ').trim().split(/\s+/).map(Number);
    for (let i = 0; i < numbers.length; i += 2) {
        assert.ok(numbers[i] >= 0 && numbers[i] <= 72, `x ${numbers[i]}`);
        assert.ok(numbers[i + 1] >= 0 && numbers[i + 1] <= 20, `y ${numbers[i + 1]}`);
    }
});

test('G3D-T1 · Garden 3D palette is warm and mirrored 1:1 in garden3d-tokens.css', () => {
    assert.ok(garden3dPaletteIsWarm());
    const css = readFileSync('src/styles/garden3d-tokens.css', 'utf8');
    for (const [name, value] of Object.entries(garden3dCssVars())) {
        assert.match(css, new RegExp(`${name}:\\s*${value}`, 'i'), `${name} should be ${value} in the CSS mirror`);
    }
    assert.equal(GARDEN3D.brass, '#e6a652');
});

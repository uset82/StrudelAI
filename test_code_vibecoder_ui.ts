import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCodeStemSections, validateVibeCoderSyntax } from './src/lib/studio/codeStemSections';

const read = (path: string) => readFileSync(new URL(`./${path}`, import.meta.url), 'utf8');

const VIBECODER_FILES = [
    'src/components/code3d/AudioTelemetryCanvases.tsx',
    'src/components/code3d/LivingCodeTree3D.tsx',
    'src/components/code3d/LivingCodePane.tsx',
    'src/components/code3d/LivingCodePane.module.css',
    'src/components/code3d/LiveSoundLaboratory.tsx',
    'src/components/code3d/LiveSoundLaboratory.module.css',
    'src/components/code3d/CodeRefinementCard.tsx',
    'src/components/code3d/CodeRefinementCard.module.css',
    'src/components/code3d/VibeCoderWorkspace.module.css',
    'src/components/SpectrumAnalyzer.tsx',
    'src/lib/studio/codeStemSections.ts',
];

const FORBIDDEN_COLD_BLUE = [
    '#0d1117', '#111827', '#0e1218', '#151922', '#11161d',
    '#38bdf8', '#075985', '#60a5fa', '#bae6fd', '#263138',
];

test('VibeCoder codeStemSections parses all 4 canonical stems and validates syntax', () => {
    const sample = `stack(
  // 01 -- DRUMS
  stack(
    s("bd*4").gain(0.78),
    s("~ sd ~ sd").gain(0.58)
  ),
  // 02 -- BASS
  note("c2 ~ eb2 ~ g1 ~ eb2 ~")
    .s("triangle")
    .lpf(520)
    .gain(0.58),
  // 03 -- MELODY
  note("c4 eb4 g4 bb4")
    .s("sine")
    .room(0.25),
  // 04 -- ATMOSPHERE
  s("pink").gain(0.06)
)`;

    const sections = parseCodeStemSections(sample);
    assert.deepEqual(sections.map(s => s.track), ['drums', 'bass', 'melody', 'fx']);
    const bass = sections.find(s => s.track === 'bass');
    assert.ok(bass && bass.bodyStartLine === 7 && bass.endLine >= 10, JSON.stringify(bass));

    const okReport = validateVibeCoderSyntax(sample);
    assert.equal(okReport.valid, true);
    assert.equal(okReport.activePatterns, 4);

    assert.equal(validateVibeCoderSyntax('note("c2 eb2"').valid, false);
    assert.equal(validateVibeCoderSyntax('s("bd").bank("RolandTR909")').valid, false);
});

test('Zero cold-blue hexes appear in VibeCoder or SpectrumAnalyzer surfaces', () => {
    for (const file of VIBECODER_FILES) {
        const src = read(file).toLowerCase();
        for (const hex of FORBIDDEN_COLD_BLUE) {
            assert.equal(src.includes(hex), false, `${file} contains forbidden cold-blue hex ${hex}`);
        }
    }
    const globalsCss = read('src/app/globals.css');
    const tokenSlice = globalsCss.slice(globalsCss.indexOf('.strudel-token-comment'), globalsCss.indexOf('/* Hardware-grade Range Slider */'));
    for (const hex of ['#60a5fa', '#38bdf8', '#94a3b8']) {
        assert.equal(tokenSlice.toLowerCase().includes(hex), false, `globals.css strudel-token block still contains ${hex}`);
    }
});

test('VibeCoder 3D and metering modules obey zero-worker, deterministic, optical-key, and reduced-motion rules', () => {
    const tree = read('src/components/code3d/LivingCodeTree3D.tsx');
    assert.match(tree, /useGLTF\(MODEL_URL,\s*false,\s*false\)/, 'LivingCodeTree3D must disable Draco/Meshopt workers');
    assert.equal(/Math\.random/.test(tree), false, 'LivingCodeTree3D must be deterministic');
    assert.equal(/@react-three\/drei.*Text/.test(tree), false, 'Never use troika Text (spawns worker)');

    const lab = read('src/components/code3d/LiveSoundLaboratory.tsx');
    assert.equal(/Math\.random/.test(lab), false, 'LiveSoundLaboratory meters must be real, never random');
    assert.match(lab, /scaleY\(/, 'LiveSoundLaboratory meters must be GPU transform-only');

    const card = read('src/components/code3d/CodeRefinementCard.tsx');
    assert.match(card, /optical-key--commit/, 'Apply changes must use brass commit optical key');
    assert.match(card, /optical-key--alive/, 'Active audition must use chlorophyll alive optical key');

    for (const cssFile of [
        'src/components/code3d/LivingCodePane.module.css',
        'src/components/code3d/LiveSoundLaboratory.module.css',
    ]) {
        assert.match(read(cssFile), /prefers-reduced-motion: reduce/, `${cssFile} must respect prefers-reduced-motion`);
    }
});

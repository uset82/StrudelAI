import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { FORBIDDEN_COLD_HEXES } from './src/lib/studio/growThemeTokens';
import { buildWorkstationPlaybackCode } from './src/lib/audio/workstationMasterBus';
import {
    DEFAULT_WORKSTATION_KNOBS,
    DEFAULT_WORKSTATION_TRACKS,
    useWorkstationStore,
} from './src/store/useWorkstationStore';
import { applyOledGardenTimbreSeed, transposeOledScoreToKey } from './src/lib/audio/oledScoreEdits';
import { computeBarBeatPhase } from './src/lib/audio/barBeatPhase';
import {
    applyStrudelDeckScene,
    computeKnobAngleValue,
    formatDjControlValueText,
} from './src/lib/dj/strudelDeckPerformance';
import { parseDjLocalAction } from './src/lib/studio/djChat';
import { printWorkstationScore } from './src/lib/audio/workstationScore';

const read = (relPath: string) => readFileSync(new URL(`./${relPath}`, import.meta.url), 'utf8');

test('DJ-9 · DJMixerView, DJTransitionPanel, and OLED performance macros contain zero forbidden cold-blue tokens and scope foliage to Garden', () => {
    const checkedFiles = [
        'src/components/DJMixerView.tsx',
        'src/components/DJTransitionPanel.tsx',
        'src/components/oled/OledPerformanceMacros.tsx',
        'src/components/oled/OledSubViews.tsx',
        'src/components/oled/TurntableOledScreen.tsx',
        'src/components/oled/TurntableOledScreen.module.css',
    ];
    for (const file of checkedFiles) {
        const lower = read(file).toLowerCase();
        for (const hex of FORBIDDEN_COLD_HEXES) {
            assert.equal(lower.includes(hex), false, `${file} still contains forbidden cold-blue hex ${hex}`);
        }
        assert.doesNotMatch(lower, /\b(?:sky|cyan|fuchsia|slate)-\d/, `${file} still contains cold Tailwind classes`);
    }

    const botanicalCss = read('src/components/studioBotanicalShell.css');
    assert.match(botanicalCss, /\.wb-botanical\[data-workspace="garden"\]\s+\.wb-browser::after/);
    assert.doesNotMatch(botanicalCss, /^\.wb-botanical\s+\.wb-browser::after/m);
});

test('DJ-5 · buildWorkstationPlaybackCode supports opt-in zipper-free Web Audio send buses while preserving default contract', () => {
    const knobs = { ...DEFAULT_WORKSTATION_KNOBS, delay: 0.65, reverb: 0.55, room: 0.72 };
    const flags = { drums: false, bass: false, melody: false, voice: false, fx: false };

    const legacy = buildWorkstationPlaybackCode({
        code: '',
        tracks: DEFAULT_WORKSTATION_TRACKS,
        useTracks: true,
        knobs,
        pitchRatio: 0.04,
        stemMuted: flags,
        stemSolo: flags,
    });
    assert.equal(legacy.ok, true);
    if (legacy.ok) {
        assert.match(legacy.code, /\.delay\(/);
        assert.match(legacy.code, /\.room\(/);
        assert.match(legacy.code, /\.speed\(1\.040\)/);
    }

    const busRouted = buildWorkstationPlaybackCode({
        code: '',
        tracks: DEFAULT_WORKSTATION_TRACKS,
        useTracks: true,
        knobs,
        pitchRatio: 0.04,
        stemMuted: flags,
        stemSolo: flags,
        useBusFxSends: true,
    });
    assert.equal(busRouted.ok, true);
    if (busRouted.ok) {
        // The global FX tail is replaced by Web Audio send buses (per-stem .room() in stems is untouched).
        assert.doesNotMatch(busRouted.code, /\.size\(/);
        assert.doesNotMatch(busRouted.code, /\.delaytime\(0\.25\)/);
        assert.match(busRouted.code, /\.speed\(1\.040\)/);
        assert.match(busRouted.code, /\.orbit\(11\)/);
    }
});

test('DJ-5 · OLED Sound Garden timbre seed and key transposition target tonal stems without corrupting drums', () => {
    const score = printWorkstationScore({
        drums: 's("bd*4, ~ sd ~ sd, hh*8").gain(0.8)',
        bass: "note('c2 ~ eb2 g2').s('sawtooth').lpf(420)",
        melody: 'note("c4 eb4 g4 bb4").s("sine").room(0.3)',
    });

    const reseededMelody = applyOledGardenTimbreSeed(score, 'rhodes', null);
    assert.match(reseededMelody, /s\("bd\*4, ~ sd ~ sd, hh\*8"\)\.gain\(0\.8\)/);
    assert.match(reseededMelody, /note\("c4 eb4 g4 bb4"\)\.s\("rhodes"\)\.room\(0\.3\)/);
    assert.match(reseededMelody, /note\('c2 ~ eb2 g2'\)\.s\('sawtooth'\)/);

    const reseededBass = applyOledGardenTimbreSeed(score, 'triangle', 'bass');
    assert.match(reseededBass, /note\('c2 ~ eb2 g2'\)\.s\("triangle"\)\.lpf\(420\)/);
    assert.match(reseededBass, /note\("c4 eb4 g4 bb4"\)\.s\("sine"\)/);
    assert.match(reseededBass, /s\("bd\*4, ~ sd ~ sd, hh\*8"\)/);

    const transposed = transposeOledScoreToKey(score, 'C minor', 'D dorian');
    assert.match(transposed, /s\("bd\*4, ~ sd ~ sd, hh\*8"\)/);
    assert.match(transposed, /d2 ~ f2 a2/);
    assert.match(transposed, /d4 f4 a4 c5/);
});

test('DJ-6 · BAR · BEAT phase counter and 1-bar quantize calculations align to 4-beat Strudel cycles', () => {
    const downbeat = computeBarBeatPhase(0, 16, 120);
    assert.equal(downbeat.label, '01 : 01');
    assert.equal(downbeat.msToNextBar, 0);

    const beat2 = computeBarBeatPhase(0.25, 16, 120);
    assert.equal(beat2.label, '01 : 02');
    assert.equal(beat2.msToNextBar, 1500);

    const bar16Beat4 = computeBarBeatPhase(15.75, 16, 120);
    assert.equal(bar16Beat4.label, '16 : 04');
    assert.equal(bar16Beat4.msToNextBar, 500);

    const store = useWorkstationStore.getState();
    assert.equal(store.quantizeMode, 'off');
    store.setQuantizeMode('1bar');
    assert.equal(useWorkstationStore.getState().quantizeMode, '1bar');
    store.setArmedQuantizeLabel('ARMED · BAR 02');
    assert.equal(useWorkstationStore.getState().armedQuantizeLabel, 'ARMED · BAR 02');
    store.setQuantizeMode('off');
    assert.equal(useWorkstationStore.getState().quantizeMode, 'off');
    assert.equal(useWorkstationStore.getState().armedQuantizeLabel, null);
});

test('DJ-2 & DJ-4 · Live creation chat loader and Strudel deck scenes + beat-loop rolls transform patterns cleanly', () => {
    assert.deepEqual(parseDjLocalAction('load live A'), { type: 'load_live', deck: 'A' });
    assert.deepEqual(parseDjLocalAction('load live track to deck b'), { type: 'load_live', deck: 'B' });
    assert.deepEqual(parseDjLocalAction('play A'), { type: 'play', deck: 'A' });

    const pattern = 'stack(s("RolandTR909_bd*4, hh*8"), note("c2 eb2").s("sawtooth"))';
    assert.equal(applyStrudelDeckScene(pattern, 0, null), pattern);

    const breakdown = applyStrudelDeckScene(pattern, 1, null);
    assert.doesNotMatch(breakdown, /RolandTR909_bd/);
    assert.match(breakdown, /hh\*8/);
    assert.match(breakdown, /\.hpf\(210\)\.room\(0\.28\)/);

    const dubLoop = applyStrudelDeckScene(pattern, 2, 2);
    assert.match(dubLoop, /\.lpf\(880\)\.delay\(0\.26\)/);
    assert.match(dubLoop, /\.fast\(2\)$/);

    const stutterPeak = applyStrudelDeckScene(pattern, 3, 1);
    assert.match(stutterPeak, /\.postgain\(1\.08\)/);
    assert.match(stutterPeak, /\.fast\(4\)$/);
});

test('DJ-3 · Musical aria-valuetext and outer-ring polar tap-to-angle math cover DJ knobs and faders', () => {
    assert.equal(formatDjControlValueText('filter', 0.5), 'Neutral (bypass)');
    assert.match(formatDjControlValueText('filter', 0.18), /^LPF \d+ Hz$/);
    assert.match(formatDjControlValueText('filter', 0.85), /^HPF [\d.]+ k?Hz$/);
    assert.equal(formatDjControlValueText('eq', 0.5), '0.0 dB (flat)');
    assert.equal(formatDjControlValueText('eq', 1), '+12.0 dB');
    assert.equal(formatDjControlValueText('eq', 0), '-18.0 dB');
    assert.equal(formatDjControlValueText('crossfader', -1), 'Full Deck A');
    assert.equal(formatDjControlValueText('crossfader', 0), 'Center blend (A 50% / B 50%)');
    assert.equal(formatDjControlValueText('crossfader', 1), 'Full Deck B');

    const box = { left: 100, top: 100, width: 48, height: 48 };
    const topCenter = computeKnobAngleValue(124, 102, box);
    assert.ok(topCenter.normRadius > 0.8);
    assert.ok(Math.abs(topCenter.value - 0.5) < 0.02);

    const left9OClock = computeKnobAngleValue(102, 124, box);
    assert.ok(Math.abs(left9OClock.value - 45 / 270) < 0.02);

    const right3OClock = computeKnobAngleValue(146, 124, box);
    assert.ok(Math.abs(right3OClock.value - 225 / 270) < 0.02);
});

test('DJ-1 & DJ-7 · Gapless Home-to-Studio handoff and non-aborting tab-switch transitions remain wired', () => {
    const mixer = read('src/components/DJMixerView.tsx');
    assert.doesNotMatch(mixer, /Transition cancelled when you left the DJ workspace/);
    assert.match(mixer, /aria-label="Load live creation to deck A"/);
    assert.match(mixer, /aria-label="Load live creation to deck B"/);
    assert.match(mixer, /aria-label="Snap crossfader to Deck A"/);
    assert.match(mixer, /aria-label="Center crossfader"/);
    assert.match(mixer, /aria-label="Snap crossfader to Deck B"/);

    const sonic = read('src/components/SonicInterface.tsx');
    assert.match(sonic, /prepareStudioAudioHandoff/);
    assert.match(sonic, /initialLiveDeckA=\{liveDjHandoff\}/);
    assert.match(sonic, /livePatterns=\{liveDjPatterns\}/);
    assert.match(sonic, /ON AIR · DJ/);
    assert.match(sonic, /ON AIR · STUDIO/);
});

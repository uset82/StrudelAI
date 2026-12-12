import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { answerCodingRequest } from './src/lib/music-agent/codingAssistant';
import { buildMusicContext } from './src/lib/music/musicIntent';
import { validateGeneratedTracks } from './src/lib/music/strudelValidation';
import { FORBIDDEN_COLD_HEXES } from './src/lib/studio/growThemeTokens';
import {
    findStudioLibraryPreset,
    STUDIO_LIBRARY_TEMPLATES,
    STUDIO_QUICK_STYLES,
} from './src/lib/studio/libraryPresets';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import {
    isDjBenchmarkEnabled,
    scoreDjBenchmarkSession,
    type DjBenchmarkEvent,
    type DjBenchmarkSample,
} from './src/lib/benchmark/djBenchmarkTelemetry';
import { TRACK_IDS } from './src/lib/music-agent/types';

test('DJBM-1 · all built-in Studio Library templates and Quick styles pass Strudel draft & music validators and resolve offline', async () => {
    const allPrompts = [
        ...STUDIO_LIBRARY_TEMPLATES.map((t) => t.prompt),
        ...STUDIO_QUICK_STYLES.map(([, prompt]) => prompt),
    ];
    assert.ok(allPrompts.length >= 10);

    for (const prompt of allPrompts) {
        const preset = findStudioLibraryPreset(prompt);
        assert.ok(preset, `Expected deterministic preset entry for "${prompt}"`);

        for (const id of TRACK_IDS) {
            const code = preset.tracks[id];
            if (!code) continue;
            const draftValid = validateStrudelDraft(code);
            assert.equal(
                draftValid.ok,
                true,
                `${preset.name} [${id}] failed validateStrudelDraft: ${!draftValid.ok ? draftValid.diagnostics[0]?.message : ''}`,
            );
        }

        const trackValidation = validateGeneratedTracks(preset.tracks, prompt);
        assert.equal(
            trackValidation.valid,
            true,
            `${preset.name} failed validateGeneratedTracks: ${trackValidation.issues.map((i) => `${i.trackId}: ${i.reason}`).join('; ')}`,
        );

        const reply = await answerCodingRequest(
            {
                prompt,
                coding: { history: [] },
                music: buildMusicContext({}),
            },
            async () => assert.fail(`Factory preset "${preset.name}" must not depend on live LLM provider`),
        );
        assert.equal(reply.type, 'update_tracks', `${preset.name} must resolve to update_tracks`);
        if (reply.type === 'update_tracks') {
            assert.equal(reply.author, 'builtin');
            assert.equal(reply.bpm, preset.bpm);
        }
    }
});

test('DJBM-2 · English prompts normalize Spanish thought drift from free-router models', async () => {
    const source = [
        'stack(',
        '  // drums',
        '  s("bd*4").gain(0.75),',
        '  // bass',
        '  note("e1 e2 f1 e2").s("sawtooth").lpf(420).gain(0.7)',
        ')',
    ].join('\n');
    const reply = await answerCodingRequest(
        {
            prompt: 'Change the bass line to be faster and more resonant for an acid drop',
            coding: {
                history: [],
                document: {
                    documentId: 'studio/default/workspace',
                    revision: 1,
                    source,
                    sourceHash: 'hash1',
                },
            },
            music: buildMusicContext({ currentCode: source }),
        },
        async () =>
            JSON.stringify({
                type: 'edit',
                thought: 'Hola, por favor ajustando la música con más velocidad en español.',
                before: 'note("e1 e2 f1 e2").s("sawtooth").lpf(420).gain(0.7)',
                after: 'note("e1 e2 f1 e2").fast(2).s("sawtooth").lpf(900).lpq(10).gain(0.72)',
            }),
    );
    assert.equal(reply.type, 'code_proposal');
    if (reply.type === 'code_proposal') {
        assert.doesNotMatch(reply.thought, /español|por favor|hola/i);
        assert.match(reply.thought, /Updated the requested Strudel pattern/i);
    }
});

test('DJBM-3 · 5-axis DJ benchmark scorecard rewards headroom-clean expressive sets and penalizes clipping/dropouts', () => {
    assert.equal(isDjBenchmarkEnabled('?benchmark=1'), true);
    assert.equal(isDjBenchmarkEnabled('?benchmark=true'), true);
    assert.equal(isDjBenchmarkEnabled(''), false);

    const strongSamples: DjBenchmarkSample[] = [];
    for (let i = 0; i <= 480; i += 1) {
        const tSec = i * 0.25;
        strongSamples.push({
            tSec,
            workspace: tSec > 80 && tSec < 105 ? 'dj' : 'home',
            isPlaying: tSec >= 1 && tSec <= 118,
            rmsDbfs: tSec >= 1 && tSec <= 118 ? -13.5 : -120,
            peakDbfs: tSec >= 1 && tSec <= 118 ? -5.8 : -120,
            activeStemCount: tSec > 35 && tSec < 50 ? 2 : 4,
            bpm: tSec < 12 ? 90 : 128,
            musicalKey: tSec < 12 ? 'C minor' : 'E phrygian',
            hasValidationError: false,
        });
    }
    const strongEvents: DjBenchmarkEvent[] = [
        { tSec: 1.0, tag: 'transport_play', detail: 'Play' },
        { tSec: 12.0, tag: 'tempo_change', detail: '90 -> 128' },
        { tSec: 13.0, tag: 'key_change', detail: 'C minor -> E phrygian' },
        { tSec: 35.0, tag: 'stem_dynamics', detail: 'Muted drums for breakdown' },
        { tSec: 42.0, tag: 'fx_modulation', detail: 'Swept filter & resonance' },
        { tSec: 60.0, tag: 'live_code_eval', detail: 'Hot-swapped 4-stem cyber-acid drop' },
        { tSec: 82.0, tag: 'workspace_switch', detail: 'home -> dj' },
        { tSec: 118.5, tag: 'clean_outro_stop', detail: 'Clean outro stop' },
    ];
    const strongScore = scoreDjBenchmarkSession(strongSamples, strongEvents, 120);
    assert.ok(strongScore.totalScore >= 90, `Expected S-tier score >= 90, got ${strongScore.totalScore}`);
    assert.equal(strongScore.grade, 'S');
    assert.equal(strongScore.axes.musicalArc.phasesCompleted.length, 5);

    const clippedSamples: DjBenchmarkSample[] = strongSamples.map((s, idx) => ({
        ...s,
        rmsDbfs: idx % 20 < 12 ? -120 : -2.0,
        peakDbfs: idx % 20 < 12 ? -120 : -0.1,
        hasValidationError: idx > 100,
    }));
    const weakScore = scoreDjBenchmarkSession(clippedSamples, [strongEvents[0]], 120);
    assert.ok(weakScore.totalScore < 35, `Expected clipped/dropout session < 35, got ${weakScore.totalScore}`);
    assert.equal(weakScore.grade, 'D');
});

test('DJBM-4 · touched UI and benchmark HUD files keep zero forbidden cold-blue hexes', () => {
    const files = [
        'src/components/DjBenchmarkHud.tsx',
        'src/components/HomeWorkstationChrome.tsx',
        'src/components/turntable3d/WorkstationCanvas3D.tsx',
        'src/components/turntable3d/WorkstationCanvas3D.module.css',
        'src/components/oled/TurntableOledScreen.tsx',
        'src/components/oled/OledSpectrumAndMeters.tsx',
        'src/components/arrange/RotaryBrassKnob.tsx',
        'src/components/arrange/RotaryBrassKnob.module.css',
    ];
    for (const rel of files) {
        const content = readFileSync(new URL(`./${rel}`, import.meta.url), 'utf8').toLowerCase();
        for (const hex of FORBIDDEN_COLD_HEXES) {
            assert.equal(content.includes(hex), false, `${rel} contains forbidden cold-blue hex ${hex}`);
        }
    }
});

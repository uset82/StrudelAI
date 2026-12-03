import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchArrangementCommand } from './src/lib/arrangement/commands';
import { ARRANGEMENT_TRACK_COLORS, createDefaultArrangement, flattenLanes } from './src/lib/arrangement/sessionSync';
import {
    compileAutomationPattern,
    dbToGain,
    formatDbReadout,
    gainToDb,
    getArrangementLaneOrbit,
    mapAutomationToParameterValue,
    readArrangementLaneLevel,
    readArrangementMasterTelemetry,
    sampleLaneAutomation,
} from './src/lib/audio/arrangementAudioBus';
import { buildArrangementCode } from './src/lib/strudel/engine';
import { isForbiddenColdHex } from './src/lib/studio/growThemeTokens';

test('Phase A2: split_clip, set_clip_gain, set_lane_fx, set_lane_automation, and set_total_bars validate cleanly', () => {
    const base = createDefaultArrangement();

    // Split 16-bar drums beat at bar 8
    const split = dispatchArrangementCommand(base, {
        type: 'split_clip',
        clipId: 'clip-drums-1',
        splitBar: 8,
        rightClipId: 'clip-drums-1-b',
    });
    assert.ok(split.ok && split.changed);
    const drums = flattenLanes(split.arrangement).find((l) => l.id === 'lane-drums')!;
    assert.equal(drums.clips.length, 2);
    assert.equal(drums.clips[0].startBar, 0);
    assert.equal(drums.clips[0].lengthBars, 8);
    assert.equal(drums.clips[1].id, 'clip-drums-1-b');
    assert.equal(drums.clips[1].startBar, 8);
    assert.equal(drums.clips[1].lengthBars, 8);

    // Reject out-of-bounds split
    const badSplit = dispatchArrangementCommand(base, {
        type: 'split_clip',
        clipId: 'clip-drums-1',
        splitBar: 16,
        rightClipId: 'clip-drums-bad',
    });
    assert.equal(badSplit.ok, false);

    // Clip gain + lane FX & trimDb + automation + extend totalBars
    const withGain = dispatchArrangementCommand(split.arrangement, {
        type: 'set_clip_gain',
        clipId: 'clip-drums-1',
        gain: 1.25,
    });
    assert.ok(withGain.ok);
    const withFx = dispatchArrangementCommand(withGain.arrangement, {
        type: 'set_lane_fx',
        laneId: 'lane-melody',
        reverb: 0.42,
        delay: 0.18,
        trimDb: 3,
        filter: { type: 'lpf', cutoff: 3200, q: 1.5 },
    });
    assert.ok(withFx.ok);
    const melody = flattenLanes(withFx.arrangement).find((l) => l.id === 'lane-melody')!;
    assert.equal(melody.trimDb, 3);
    assert.equal(melody.fx?.reverb, 0.42);
    assert.equal(melody.fx?.delay, 0.18);
    assert.equal(melody.fx?.filter?.cutoff, 3200);

    const withAuto = dispatchArrangementCommand(withFx.arrangement, {
        type: 'set_lane_automation',
        laneId: 'lane-bass',
        automation: {
            parameter: 'filterCutoff',
            enabled: true,
            points: [
                { id: 'p2', bar: 16, value: 0.9, curve: 'smooth' },
                { id: 'p1', bar: 8, value: 0.2, curve: 'smooth' },
            ],
        },
    });
    assert.ok(withAuto.ok);
    const bass = flattenLanes(withAuto.arrangement).find((l) => l.id === 'lane-bass')!;
    assert.equal(bass.automation?.points[0].bar, 8, 'points must be sorted ascending by bar');

    const extended = dispatchArrangementCommand(withAuto.arrangement, { type: 'set_total_bars', totalBars: 24 });
    assert.ok(extended.ok && extended.arrangement.totalBars === 24);
    const tooShort = dispatchArrangementCommand(withAuto.arrangement, { type: 'set_total_bars', totalBars: 8 });
    assert.equal(tooShort.ok, false, 'cannot shrink timeline shorter than active clips');
});

test('Phase A2: default arrangement track colors contain zero forbidden cold-blue hexes', () => {
    for (const hex of Object.values(ARRANGEMENT_TRACK_COLORS)) {
        assert.equal(isForbiddenColdHex(hex), false, `${hex} must not be cold blue`);
    }
});

test('Phase A3: buildArrangementCode emits deterministic per-lane orbits, trim gain, and spline automation', () => {
    const base = createDefaultArrangement();
    const code = buildArrangementCode(base);

    // Every active lane must route to its deterministic Superdough orbit
    assert.match(code, /\.orbit\(14\)/, 'Vocals routes to orbit 14');
    assert.match(code, /\.orbit\(11\)/, 'Drums routes to orbit 11');
    assert.match(code, /\.orbit\(12\)/, 'Bass routes to orbit 12');
    assert.match(code, /\.orbit\(13\)/, 'Guitar routes to orbit 13');
    // Default Reverb lane automation curve compiles into global room modulation across bars
    assert.match(code, /\.room\(m\("<[^>]+>"\)\)/, 'Reverb lane spline compiles into bar-indexed .room() automation');

    // Orbit mapping for custom lanes stays bounded and distinct
    assert.equal(getArrangementLaneOrbit({ id: 'custom-synth', type: 'synth' }, 5), 25);
});

test('Phase A3: automation sampling, dB math, and zero cold AudioContext metering safety', () => {
    const auto = {
        parameter: 'filterCutoff' as const,
        enabled: true,
        points: [
            { id: 'a', bar: 0, value: 0.0, curve: 'linear' as const },
            { id: 'b', bar: 8, value: 1.0, curve: 'linear' as const },
        ],
    };
    assert.equal(sampleLaneAutomation(auto, 0), 0);
    assert.equal(sampleLaneAutomation(auto, 4), 0.5);
    assert.equal(sampleLaneAutomation(auto, 8), 1);
    assert.equal(mapAutomationToParameterValue('filterCutoff', 0), 140);
    assert.equal(mapAutomationToParameterValue('filterCutoff', 1), 14000);

    const compiled = compileAutomationPattern(auto, 8);
    assert.ok(compiled && compiled.method === 'lpf' && compiled.expr.startsWith('m("<'));

    assert.equal(dbToGain(-60), 0);
    assert.ok(Math.abs(dbToGain(0) - 1) < 1e-6);
    assert.ok(Math.abs(gainToDb(0.5) - (-6.02)) < 0.05);
    assert.equal(formatDbReadout(0), '-∞ dB');

    // Outside browser / before audio unlock, meters must return null (never fake numbers or cold AudioContext)
    assert.equal(readArrangementLaneLevel({ id: 'lane-drums', type: 'drums' }, 1), null);
    assert.equal(readArrangementMasterTelemetry(), null);
});

test('Phase A6: multi-section AI v2 arrangement patches generate sub-bass, riser, markers, spline automation, and energy curve', async () => {
    const {
        arrangementAgentPatchSchema,
        deriveFallbackArrangeExecution,
        wantsDirectArrangementApply,
    } = await import('./src/lib/studio/arrangeChatPlan');
    const { applyAgentArrangementPatch } = await import('./src/lib/arrangement/sessionSync');
    const { createDefaultTracks } = await import('./src/lib/studio/defaultTracks');

    const base = createDefaultArrangement();
    const session = {
        bpm: 120,
        scale: 'C minor',
        isPlaying: false,
        tracks: createDefaultTracks(),
    };

    const refPrompt = 'Make the drums more energetic, add a deeper bassline after bar 8, and create a smooth transition into the drop';
    const derived = deriveFallbackArrangeExecution({
        prompt: refPrompt,
        previousState: session,
        nextState: session,
        arrangement: base,
    });

    assert.equal(derived.arrangementPatch.version, 2);
    assert.equal(arrangementAgentPatchSchema.safeParse(derived.arrangementPatch).success, true);
    assert.ok((derived.arrangementPatch.energyCurve?.length ?? 0) >= 8, 'energy curve populated');
    assert.ok((derived.arrangementPatch.changes?.length ?? 0) >= 3, 'structured diff rows populated');
    assert.ok((derived.arrangementPatch.automation?.length ?? 0) >= 1, 'reverb transition automation included');

    const applied = applyAgentArrangementPatch(base, derived.guardedState, derived.arrangementPatch, derived.rhythmReport);
    assert.equal(applied.changed, true);
    const bassLane = flattenLanes(applied.arrangement).find((l) => l.type === 'bass')!;
    assert.ok(bassLane.clips.some((c) => c.startBar === 8), 'sub bass clip starts at bar 9 (0-based 8)');
    const fxLane = flattenLanes(applied.arrangement).find((l) => l.type === 'fx')!;
    assert.ok(fxLane.automation?.enabled && fxLane.automation.points.length >= 3, 'fx spline automation attached');

    // Chorus after bar 16 expands timeline to 24 bars and adds Chorus marker
    const chorus = deriveFallbackArrangeExecution({
        prompt: 'Add a chorus after bar 16',
        previousState: session,
        nextState: session,
        arrangement: base,
    });
    const chorusApplied = applyAgentArrangementPatch(base, chorus.guardedState, chorus.arrangementPatch, chorus.rhythmReport);
    assert.equal(chorusApplied.arrangement.totalBars, 24);
    assert.ok(chorusApplied.arrangement.markers.some((m) => m.name === 'Chorus' && m.bar === 16));

    // Direct push privilege detection
    assert.equal(wantsDirectArrangementApply('Push directly to the board with punchier drums'), true);
    assert.equal(wantsDirectArrangementApply('Add a riser into the drop'), false);
});

test('Phase A7: project JSON round-trip, .strudel.js export, and canonical stereo 16-bit PCM WAV header', async () => {
    const {
        encodeStereoWav,
        exportArrangementProjectJson,
        exportArrangementStrudelFile,
        parseArrangementProjectJson,
    } = await import('./src/lib/arrangement/arrangementExport');

    const base = createDefaultArrangement();
    const rawJson = exportArrangementProjectJson(base, 'Living Demo');
    const parsed = parseArrangementProjectJson(rawJson);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
        assert.equal(parsed.projectName, 'Living Demo');
        assert.equal(parsed.arrangement.totalBars, base.totalBars);
        assert.equal(flattenLanes(parsed.arrangement).length, flattenLanes(base).length);
    }

    assert.equal(parseArrangementProjectJson('{not valid json').ok, false);
    assert.equal(parseArrangementProjectJson('{"version":99}').ok, false);

    const scoreText = exportArrangementStrudelFile(base, buildArrangementCode(base), 'Living Demo');
    assert.match(scoreText, /setcpm\(/);
    assert.match(scoreText, /\.orbit\(11\)/);

    // Encode 0.1 s stereo 440 Hz sine wave at 44.1 kHz and inspect RIFF/WAVE binary header + non-zero PCM
    const sr = 44100;
    const frames = 4410;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
        const s = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
        left[i] = s;
        right[i] = -s;
    }
    const wav = encodeStereoWav(left, right, sr);
    assert.equal(wav.byteLength, 44 + frames * 4);
    const ascii = (start: number, len: number) => String.fromCharCode(...wav.slice(start, start + len));
    assert.equal(ascii(0, 4), 'RIFF');
    assert.equal(ascii(8, 4), 'WAVE');
    assert.equal(ascii(12, 4), 'fmt ');
    assert.equal(ascii(36, 4), 'data');
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    assert.equal(view.getUint16(20, true), 1, 'PCM audio format');
    assert.equal(view.getUint16(22, true), 2, 'stereo channels');
    assert.equal(view.getUint32(24, true), sr, 'sample rate 44100');
    assert.equal(view.getUint16(34, true), 16, '16-bit depth');
    let peak = 0;
    for (let i = 44; i < wav.byteLength; i += 2) {
        peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    }
    assert.ok(peak > 10000, `WAV PCM peak must be audible, got ${peak}`);
});

test('Phase A8: all Living Arrangement stylesheets contain zero forbidden cold-blue/cyan/purple hexes', async () => {
    const { readFileSync } = await import('node:fs');
    const files = [
        './src/components/playlist.css',
        './src/components/arrange/ArrangementConsoleMixer.module.css',
        './src/components/arrange/RotaryBrassKnob.module.css',
        './src/components/ArrangeChatCard.module.css',
        './src/components/studioBotanicalShell.css',
    ];
    for (const rel of files) {
        const css = readFileSync(new URL(rel, import.meta.url), 'utf8');
        const hexes = css.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
        for (const hex of hexes) {
            assert.equal(isForbiddenColdHex(hex), false, `${rel} contains forbidden cold hex ${hex}`);
        }
    }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMusicContext, routeMusicIntent } from './src/lib/music/musicIntent';
import {
    buildIntentFallback, isAdditiveDrumEditPrompt, isDrumOnlyPrompt,
} from './src/lib/music/genreTemplates';
import type { SonicSessionState } from './src/types/sonic';
import {
    analyzeRhythm, normalizeArrangementContext, repairRhythm,
} from './src/lib/music-agent/rhythmDiagnostics';
import { buildDrumArrangeEdit, applyArrangeChatResponse } from './src/lib/music-agent/drumArrangeEdit';
import { buildLocalMusicAgentPipeline } from './src/lib/music-agent/pipeline';
import {
    arrangementAgentPatchSchema, arrangementContextSchema, rhythmReportSchema,
} from './src/lib/studio/arrangeChatPlan';

function session(bpm: number, tracks: { drums: string; bass: string; melody: string; voice?: string; fx?: string }): SonicSessionState {
    const track = (id: keyof SonicSessionState['tracks'], pattern: string) => ({
        id, name: id, pattern, muted: false, volume: 1,
    });
    return {
        bpm,
        scale: 'E minor',
        isPlaying: false,
        tracks: {
            drums: track('drums', tracks.drums),
            bass: track('bass', tracks.bass),
            melody: track('melody', tracks.melody),
            voice: track('voice', tracks.voice ?? ''),
            fx: track('fx', tracks.fx ?? ''),
        },
    } as SonicSessionState;
}

const rockContext = buildMusicContext({
    currentState: session(132, {
        drums: "stack(s('RolandTR909_bd*4').gain(0.95), s('~ RolandTR909_sd ~ RolandTR909_sd').gain(0.82).hpf(500))",
        bass: "note(m('e1 e1 e1 e1 g1 g1 a1 a1')).s('sawtooth').lpf(650).gain(0.72)",
        melody: "note(m('e2 g2 a2 b2')).s('sawtooth').distort(0.2).gain(0.4)",
    }),
});

test('additive drum prompts are not drum-only and preserve active tonal tracks', () => {
    for (const prompt of [
        'add more beats to the drums',
        'more kicks',
        'busier hi-hats',
        'add a drum fill in bar 8',
        'make drums punchier',
        'fix the drum rhythm',
        'change the drum groove',
    ]) {
        assert.equal(isAdditiveDrumEditPrompt(prompt), true, `${prompt} should be an additive drum edit`);
        assert.equal(isDrumOnlyPrompt(prompt), false, `${prompt} must not be treated as drum-only`);
        const intent = routeMusicIntent(prompt, rockContext);
        assert.equal(intent.kind, 'modify_current_track', `${prompt} should modify the current track set`);
        assert.deepEqual(intent.targetTracks, ['drums'], `${prompt} should target drums only`);
        assert.deepEqual(intent.clearTracks, [], `${prompt} must not clear tonal tracks`);
        assert.deepEqual(intent.preserveTracks, ['bass', 'melody', 'voice', 'fx'], `${prompt} should preserve all tonal tracks`);
        assert.ok(intent.preserveTracks.includes('bass'), `${prompt} should preserve bass`);
        assert.ok(intent.preserveTracks.includes('melody'), `${prompt} should preserve melody`);
        assert.equal(intent.isDrumOnly, false, `${prompt} must not be marked drum-only`);
    }
});

test('explicit solo drum prompts still clear tonal tracks', () => {
    for (const prompt of ['only drums', 'just drums', 'solo drums', 'pure drums']) {
        assert.equal(isAdditiveDrumEditPrompt(prompt), false, `${prompt} is explicit isolation`);
        assert.equal(isDrumOnlyPrompt(prompt), true, `${prompt} should remain drum-only`);
        const intent = routeMusicIntent(prompt, rockContext);
        assert.equal(intent.kind, 'track_only', `${prompt} should use the track-only path`);
        assert.deepEqual(intent.clearTracks, ['bass', 'melody', 'voice', 'fx']);
        const fallback = buildIntentFallback(intent, rockContext);
        assert.equal(fallback.tracks.bass, 'silence', `${prompt} should silence bass`);
        assert.equal(fallback.tracks.melody, 'silence', `${prompt} should silence melody`);
    }
});

test('the deterministic fallback merges regenerated drums with preserved tonal tracks', () => {
    const intent = routeMusicIntent('add more beats to the drums', rockContext);
    const fallback = buildIntentFallback(intent, rockContext);
    assert.equal(fallback.tracks.bass, rockContext.tracks.bass, 'bass must survive the drum edit');
    assert.equal(fallback.tracks.melody, rockContext.tracks.melody, 'melody must survive the drum edit');
    assert.notEqual(fallback.tracks.drums, rockContext.tracks.drums, 'drums should be regenerated');
    assert.match(fallback.thought ?? '', /drum|preserv/i);
    assert.notEqual(intent.templateId, null);
});

test('empty context additive drum edits still produce a drum-only loop', () => {
    const empty = buildMusicContext({});
    const intent = routeMusicIntent('add a drum fill', empty);
    assert.equal(intent.kind, 'modify_current_track');
    assert.deepEqual(intent.clearTracks, []);
    const fallback = buildIntentFallback(intent, empty);
    assert.ok(fallback.tracks.drums, 'drum fill should produce drums');
    assert.equal(fallback.tracks.bass, null, 'no tonal tracks were present to preserve');
});

const sevenStepDrums = "s('RolandTR909_bd ~ RolandTR909_sd ~ RolandTR909_bd ~ RolandTR909_sd')";
const eightStepDrums = "s('RolandTR909_bd ~ RolandTR909_sd ~ RolandTR909_bd ~ RolandTR909_sd ~')";
const bassWithRoom = "note(m('e1 e1 g1 a1 e1 e1 g1 a1')).s('sawtooth').gain(0.7)";
const rocks = { drums: sevenStepDrums, bass: bassWithRoom, melody: 'silence', voice: null, fx: null };

test('off-grid subdivisions are detected and repaired without touching tonal tracks', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 120, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const report = analyzeRhythm({ tracks: rocks, prompt: 'fix the drum rhythm', genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.ok(report.issues.includes('off_grid_subdivision'));
    const repaired = repairRhythm({ tracks: rocks, prompt: 'fix the drum rhythm', genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.equal(repaired.report.status === 'repaired' || repaired.report.status === 'repaired_and_tempo_recommended', true);
    assert.match(repaired.tracks.drums ?? '', / ~'\)$/);
    assert.notEqual(repaired.tracks.drums, rocks.drums);
});

test('five-step subdivisions are padded onto the 4/4 grid', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 120, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const five = { ...rocks, drums: "s('RolandTR909_bd ~ RolandTR909_sd ~ RolandTR909_bd')" };
    const repaired = repairRhythm({ tracks: five, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.ok(repaired.report.issues.includes('off_grid_subdivision'));
    assert.doesNotMatch(repaired.tracks.drums ?? '', /RolandTR909_bd'\)/);
});

test('a stacked drum pattern with one off-grid voice is detected across layers', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 120, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const stacked = {
        ...rocks,
        drums: "stack(s('RolandTR909_bd ~ RolandTR909_bd ~ RolandTR909_bd ~ RolandTR909_bd ~'), s('~ ~ RolandTR909_sd ~ ~ ~ RolandTR909_sd ~ ~ ~ RolandTR909_sd ~ ~ ~ RolandTR909_sd ~'), s('RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh'))",
    };
    const report = analyzeRhythm({ tracks: stacked, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.ok(report.issues.includes('off_grid_subdivision'), 'the 7-step hat layer should be found');
    const repaired = repairRhythm({ tracks: stacked, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.match(repaired.tracks.drums ?? '', /RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~ RolandTR909_hh ~/);
});

test('cycle drift and kick/bass low-end clashes are repaired deterministically', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 120, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const drifty = {
        ...rocks,
        drums: `${eightStepDrums}.slow(3)`,
    };
    const drift = analyzeRhythm({ tracks: drifty, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.ok(drift.issues.includes('cycle_bar_drift'));
    const repaired = repairRhythm({ tracks: drifty, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.doesNotMatch(repaired.tracks.drums ?? '', /\.slow\(3\)/);

    const clash = analyzeRhythm({ tracks: rocks, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.ok(clash.issues.includes('kick_bass_clash'));
    const clashRepair = repairRhythm({ tracks: rocks, genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.match(clashRepair.tracks.bass ?? '', /\.lpf\(220\)/);
});

test('PAT/SONG tempo desync and genre mismatch recommend one BPM without applying it', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 132, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const report = analyzeRhythm({ tracks: { ...rocks, bass: `${bassWithRoom}.lpf(220)` }, prompt: 'add more beats to the drums', genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.ok(report.issues.includes('session_playlist_bpm_desync'));
    assert.equal(report.recommendedBpm, 132);
    assert.equal(report.autoApplyTempo, false);
    assert.equal(report.status === 'tempo_recommended' || report.status === 'repaired_and_tempo_recommended', true);

    const explicit = analyzeRhythm({ tracks: { ...rocks, bass: `${bassWithRoom}.lpf(220)` }, prompt: 'fix the tempo to 132 bpm', genre: 'rock', arrangement, clipLengthBars: 8 });
    assert.equal(explicit.autoApplyTempo, true);
    assert.equal(explicit.recommendedBpm, 132);
});

test('a clean 4/4 pattern at a matching tempo is locked', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 132, sessionBpm: 132, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const report = analyzeRhythm({
        tracks: { ...rocks, drums: eightStepDrums, bass: `${bassWithRoom}.lpf(220)` },
        prompt: 'add more beats to the drums', genre: 'rock', arrangement, clipLengthBars: 8,
    });
    assert.equal(report.status, 'locked');
    assert.equal(report.recommendedBpm, null);
    assert.equal(report.autoApplyTempo, false);
});

test('peak headroom risk is reported and the generated layers are trimmed', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 132, sessionBpm: 132, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const loud = { ...rocks, drums: eightStepDrums, bass: `${bassWithRoom}.lpf(220)` };
    const report = analyzeRhythm({ tracks: loud, genre: 'rock', arrangement, frequency: { peakDbfs: -0.2 }, clipLengthBars: 8 });
    assert.ok(report.issues.includes('headroom_clipping_risk'));
    assert.equal(report.estimatedPeakDbfs, -0.2);
    const repaired = repairRhythm({ tracks: loud, genre: 'rock', arrangement, frequency: { peakDbfs: -0.2 }, clipLengthBars: 8 });
    assert.ok(repaired.report.issues.includes('headroom_clipping_risk'));
    assert.match(repaired.tracks.drums ?? '', /\.gain\(/);
});

test('the shared wire context normalizes into the internal diagnostics context', () => {
    const wire = arrangementContextSchema.parse({
        activeView: 'arrange', transportMode: 'SONG', arrangementBpm: 120,
        timeSignature: { beats: 4, noteValue: 4 }, totalBars: 8, loopStart: 0, loopEnd: 8, lanes: [],
    });
    const normalized = normalizeArrangementContext({ ...wire, sessionBpm: 132 });
    assert.ok(normalized);
    assert.equal(normalized.timeSignature, '4/4');
    assert.equal(normalized.transportMode, 'SONG');
    assert.equal(normalized.sessionBpm, 132);
    assert.equal(normalized.arrangementBpm, 120);
});

const recordingContext = buildMusicContext({
    currentState: session(132, {
        drums: "stack(s('aether_rock_kick:2 ~ ~ aether_rock_kick:0 ~ ~ ~ ~'), s('~ ~ aether_rock_snare:2 ~ ~ ~ ~ ~'), s('aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:2 aether_rock_hat:3'))",
        bass: "note(m('e1 e1 g1 a1')).s('aether_rock_bass').n('1 0 0 1').gain(0.62)",
        melody: "note(m('e2 g2 a2 b2')).s('aether_rock_guitar').gain(0.42)",
    }),
});

test('the drum Arrange edit preserves recorded rock samples and every tonal track', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 132, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const result = buildDrumArrangeEdit({
        prompt: 'add more beats to the drums', genre: 'rock', tracks: recordingContext.tracks, arrangement,
    });
    assert.equal(result.patch.version, 1);
    assert.equal(result.patch.scope, 'targeted_lanes');
    assert.equal(result.patch.clips.length, 1);
    assert.equal(result.patch.clips[0].trackId, 'drums');
    assert.equal(result.patch.clips[0].subdivisionSteps, 16);
    assert.ok(result.patch.clips[0].instrumentIds.every((id) => id.startsWith('aether_rock_')));
    assert.match(result.patch.clips[0].pattern, /aether_rock_kick/);
    assert.equal(result.tracks.bass, recordingContext.tracks.bass, 'bass must be untouched');
    assert.equal(result.tracks.melody, recordingContext.tracks.melody, 'guitar must be untouched');
    assert.equal(result.tracks.voice, recordingContext.tracks.voice);
    assert.equal(result.tracks.fx, recordingContext.tracks.fx);
    assert.ok(result.patch.laneMix[0].targetDb !== undefined && result.patch.laneMix[0].targetDb <= 0);
    assert.ok(result.rhythmReport.recommendedBpm === 132, 'tempo desync should be recommended, not applied');
    assert.equal(result.rhythmReport.autoApplyTempo, false);
    assert.equal(arrangementAgentPatchSchema.safeParse(result.patch).success, true);
    assert.equal(rhythmReportSchema.safeParse(result.rhythmReport).success, true);
});

test('bar-targeted drum fills split the loop while electronic tracks keep their kit family', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 128, sessionBpm: 128, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const result = buildDrumArrangeEdit({
        prompt: 'add a drum fill in bar 8', genre: 'house',
        tracks: {
            drums: "stack(s('RolandTR909_bd*4').gain(0.9), s('~ RolandTR909_sd ~ RolandTR909_sd').gain(0.7))",
            bass: "note(m('c1 c1 c1 c1')).s('sawtooth').lpf(220).gain(0.6)",
            melody: null, voice: null, fx: null,
        },
        arrangement,
    });
    assert.equal(result.patch.clips.length, 2);
    assert.equal(result.patch.clips[0].mode, 'replace_lane_loop');
    assert.equal(result.patch.clips[0].lengthBars, 7);
    assert.equal(result.patch.clips[1].mode, 'insert_fill_bar');
    assert.equal(result.patch.clips[1].startBar, 7);
    assert.equal(result.patch.clips[1].lengthBars, 1);
    assert.ok(result.patch.clips[0].instrumentIds.some((id) => id.startsWith('RolandTR909_')));
    assert.doesNotMatch(result.patch.clips[0].pattern, /aether_rock_/);
});

test('909 techno and 808 hip-hop drum edits keep their kits and tonal context', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 128, sessionBpm: 128, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    for (const [genre, kit, bass] of [
        ['techno', 'RolandTR909', "note(m('c1 c1 c1 c1')).s('sawtooth').lpf(220).gain(0.6)"],
        ['hiphop', 'RolandTR808', "note(m('f1 ~ f1 ~')).s('sine').lpf(95).gain(0.7)"],
    ] as const) {
        const result = buildDrumArrangeEdit({
            prompt: 'add more beats to the drums', genre,
            tracks: {
                drums: `stack(s('${kit}_bd*4').gain(0.9), s('~ ${kit === 'RolandTR808' ? 'RolandTR909' : kit}_sd ~ ${kit === 'RolandTR808' ? 'RolandTR909' : kit}_sd').gain(0.7))`,
                bass, melody: "note(m('e2 g2')).s('triangle').gain(0.3)", voice: null, fx: null,
            },
            arrangement,
        });
        assert.ok(result.patch.clips[0].instrumentIds.some((id) => id.startsWith(kit)), `${genre} should keep ${kit}`);
        assert.equal(result.tracks.bass, bass, `${genre} bass must survive`);
        assert.equal(result.tracks.melody, "note(m('e2 g2')).s('triangle').gain(0.3)", `${genre} melody must survive`);
    }
});

test('the response bridge restores tonal tracks even if the generator returns silence', () => {
    const arrangement = normalizeArrangementContext({ arrangementBpm: 120, sessionBpm: 132, timeSignature: '4/4', totalBars: 8 });
    assert.ok(arrangement);
    const intent = routeMusicIntent('add more beats to the drums', recordingContext);
    const response = {
        type: 'update_tracks' as const,
        thought: 'Generated drums.',
        bpm: 120,
        tracks: { drums: "s('RolandTR909_bd*4')", bass: 'silence', melody: 'silence', voice: 'silence', fx: 'silence' } as const,
    };
    const arranged = applyArrangeChatResponse({
        response: { ...response, tracks: { ...response.tracks } },
        prompt: 'add more beats to the drums', intent, context: recordingContext, arrangement,
    });
    assert.equal(arranged.type, 'update_tracks');
    assert.equal(arranged.tracks.bass, recordingContext.tracks.bass);
    assert.equal(arranged.tracks.melody, recordingContext.tracks.melody);
    assert.equal(arranged.tracks.voice, recordingContext.tracks.voice);
    assert.ok(arranged.arrangementPatch);
    assert.equal(arranged.arrangementPatch?.scope, 'targeted_lanes');
    assert.equal(arranged.rhythmReport?.recommendedBpm, 132);
    assert.equal(arranged.rhythmReport?.autoApplyTempo, false);
});

test('the local pipeline keeps the tonal context for a contextual drum edit', () => {
    const intent = routeMusicIntent('add more beats to the drums', recordingContext);
    const pipeline = buildLocalMusicAgentPipeline({
        prompt: 'add more beats to the drums',
        context: recordingContext,
        intent,
        enableOpenRouter: false,
    });
    assert.equal(pipeline.tracks.bass, recordingContext.tracks.bass);
    assert.equal(pipeline.tracks.melody, recordingContext.tracks.melody);
    assert.notEqual(pipeline.tracks.drums, recordingContext.tracks.drums);
});

test('POST /api/agent keeps drum-rate edits scoped even with a mismatched Playlist', { timeout: 30_000 }, async () => {
    const { POST } = await import('./src/app/api/agent/route');
    const drums = 's("aether_rock_kick ~ aether_rock_snare [~ aether_rock_kick], aether_rock_hat*8").gain(0.65)';
    const bass = 'note("c2 ~ eb2 g1").s("sawtooth").lpf(680).gain(0.68)';
    const request = async (prompt: string, drumPattern: string) => {
        const response = await POST(new Request('http://localhost/api/agent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt,
                currentState: session(90, { drums: drumPattern, bass, melody: '' }),
                arrangementContext: {
                    activeView: 'arrange', transportMode: 'SONG', arrangementBpm: 120,
                    timeSignature: { beats: 4, noteValue: 4 }, totalBars: 8, loopStart: 0, loopEnd: 8, lanes: [],
                },
                frequencyData: { peakDbfs: -0.4, lowEnergy: 0.5 },
            }),
        }));
        assert.equal(response.status, 200);
        return response.json();
    };
    for (const { prompt, method } of [
        { prompt: 'make the drums faster', method: 'fast' },
        { prompt: 'make the beats faster', method: 'fast' },
        { prompt: 'speed up the beats', method: 'fast' },
        { prompt: 'slow down the drums', method: 'slow' },
        { prompt: 'make the beats slower', method: 'slow' },
    ]) {
        const payload = await request(prompt, drums);
        assert.equal(payload.type, 'update_tracks');
        assert.equal(payload.bpm, 90);
        assert.deepEqual(payload.tracks, {
            drums: `stack(${drums}).${method}(2)`, bass: null, melody: null, voice: null, fx: null,
        });
        assert.equal(payload.rhythmReport, undefined);
        assert.equal(payload.arrangementPatch, undefined);
        assert.doesNotMatch(payload.thought, /fallback|low-pass|Playlist/i);
    }
    const empty = await request('make the drums faster', 'silence');
    assert.equal(empty.type, 'chat');
    assert.match(empty.message, /add a drum loop/i);
});

test('POST /api/agent returns an optional Arrange patch and rhythm report without breaking the legacy shape', { timeout: 30_000 }, async () => {
    const { POST } = await import('./src/app/api/agent/route');
    const state = session(132, {
        drums: "stack(s('aether_rock_kick:2 ~ ~ aether_rock_kick:0 ~ ~ ~ ~'), s('~ ~ aether_rock_snare:2 ~ ~ ~ ~ ~'), s('aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:2 aether_rock_hat:3'))",
        bass: "note(m('e1 e1 g1 a1')).s('aether_rock_bass').n('1 0 0 1').gain(0.62)",
        melody: "note(m('e2 g2 a2 b2')).s('aether_rock_guitar').gain(0.42)",
    });
    const response = await POST(new Request('http://localhost/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            prompt: 'add more beats to the drums',
            currentState: state,
            generationMode: 'preview',
            arrangementContext: {
                activeView: 'arrange', transportMode: 'SONG', arrangementBpm: 120,
                timeSignature: { beats: 4, noteValue: 4 }, totalBars: 8, loopStart: 0, loopEnd: 8, lanes: [],
            },
            frequencyData: { peakDbfs: -0.4, lowEnergy: 0.5, midEnergy: 0.3, highEnergy: 0.1 },
        }),
    }));
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.type, 'update_tracks');
    assert.equal(typeof payload.thought, 'string');
    assert.equal(typeof payload.bpm, 'number');
    assert.deepEqual(Object.keys(payload.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
    assert.equal(payload.tracks.bass, state.tracks.bass.pattern);
    assert.equal(payload.tracks.melody, state.tracks.melody.pattern);
    assert.equal(payload.arrangementPatch.version, 1);
    assert.equal(payload.arrangementPatch.scope, 'targeted_lanes');
    assert.equal(payload.rhythmReport.recommendedBpm, 132);
    assert.equal(payload.rhythmReport.autoApplyTempo, false);
});





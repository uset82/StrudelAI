import assert from 'node:assert/strict';
import test from 'node:test';
import {
    ARRANGE_CHAT_GOLDEN_FIXTURES,
    arrangementAgentPatchSchema,
    arrangementContextSchema,
    buildArrangementContextSnapshot,
    dbToLinearGainSplit,
    deriveFallbackArrangeExecution,
    inspectSubdivisionGrid,
    linearVolumeToDb,
    repairPatternRhythmGrid,
    rhythmReportSchema,
    shouldSyncChatToArrangement,
} from './src/lib/studio/arrangeChatPlan';
import {
    applyAgentArrangementPatch,
    createArrangementFromSession,
    createDefaultArrangement,
    flattenLanes,
} from './src/lib/arrangement/sessionSync';
import { arrangementEditSchema, dispatchArrangementCommand } from './src/lib/arrangement/commands';
import { createDefaultTracks } from './src/lib/studio/defaultTracks';
import { buildArrangementCode } from './src/lib/strudel/engine';
import type { SonicSessionState } from './src/types/sonic';

function makeRockSession(bpm = 132): SonicSessionState {
    const tracks = createDefaultTracks();
    tracks.drums = {
        ...tracks.drums,
        pattern: 'stack(s("aether_rock_kick:1 ~ aether_rock_kick:0 ~").gain(0.72), s("~ aether_rock_snare:2 ~ aether_rock_snare:3").gain(0.54), s("aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:2 aether_rock_hat:3").gain(0.28))',
        muted: false,
        volume: 0.92,
    };
    tracks.bass = {
        ...tracks.bass,
        pattern: 'note(m("e1 ~ e1 g1 a1 ~ b1 ~")).s("aether_rock_bass").gain(0.74)',
        muted: false,
        volume: 0.86,
    };
    tracks.melody = {
        ...tracks.melody,
        pattern: 'note(m("e2 b2 e3 ~ g2 d3 ~ b2")).s("aether_rock_guitar").gain(0.68)',
        muted: false,
        volume: 0.72,
    };
    return {
        bpm,
        scale: 'E minor',
        isPlaying: false,
        tracks,
    };
}

test('AG-01: strict Zod schemas validate golden fixtures and dB conversions round-trip cleanly', () => {
    const { chatobeatsRockDrumDensify, barEightDrumFill } = ARRANGE_CHAT_GOLDEN_FIXTURES;
    assert.equal(arrangementAgentPatchSchema.safeParse(chatobeatsRockDrumDensify.arrangementPatch).success, true);
    assert.equal(rhythmReportSchema.safeParse(chatobeatsRockDrumDensify.rhythmReport).success, true);
    assert.equal(arrangementAgentPatchSchema.safeParse(barEightDrumFill.arrangementPatch).success, true);

    // Reject unknown extra properties on strict schemas
    assert.equal(
        rhythmReportSchema.safeParse({ ...chatobeatsRockDrumDensify.rhythmReport, unexpectedField: 123 }).success,
        false,
    );

    const minusHalfDb = dbToLinearGainSplit(-0.5);
    assert.ok(minusHalfDb.laneVolume > 0.94 && minusHalfDb.laneVolume <= 1);
    assert.equal(minusHalfDb.clipGain, 1);
    assert.equal(linearVolumeToDb(minusHalfDb.laneVolume), -0.5);

    const plusTwoDb = dbToLinearGainSplit(2.0);
    assert.equal(plusTwoDb.laneVolume, 1);
    assert.ok(plusTwoDb.clipGain > 1.25 && plusTwoDb.clipGain < 1.27);

    const snap = buildArrangementContextSnapshot(createDefaultArrangement(), 'arrange', 'SONG');
    assert.equal(arrangementContextSchema.safeParse(snap).success, true);
    assert.equal(shouldSyncChatToArrangement({ prompt: 'add more beats to the drums', activeView: 'arrange', transportMode: 'SONG' }), true);
    assert.equal(shouldSyncChatToArrangement({ prompt: 'add a drum fill in bar 8', activeView: 'code', transportMode: 'PAT' }), true);
    assert.equal(shouldSyncChatToArrangement({ prompt: 'make bass warmer', activeView: 'garden', transportMode: 'PAT' }), false);
});

test('AG-01 & AG-02: CHATOBEATS "add more beats to the drums" preserves Bass/Guitar, keeps aether_rock kit, updates Arrange Drums clip, and recommends 132 BPM', () => {
    const previousSession = makeRockSession(132);
    // Start with an Arrange timeline at 120 BPM (desynced!) and a manually moved Bass clip at bars 2..10
    const initialArrange = {
        ...createArrangementFromSession(previousSession, undefined, 'explicit-sync'),
        bpm: 120,
    };
    const lanesBefore = flattenLanes(initialArrange);
    const bassLaneBefore = lanesBefore.find((l) => l.name === 'Bass')!;
    bassLaneBefore.clips[0] = { ...bassLaneBefore.clips[0], startBar: 2, lengthBars: 8 };
    const guitarClipBefore = structuredClone(lanesBefore.find((l) => l.name === 'Guitar')!.clips[0]);

    // Simulate the exact bug from CHATOBEATS.png where an unpatched drum-only route cleared Bass & Melody and used 909 synths
    const buggyAgentState: SonicSessionState = {
        ...previousSession,
        bpm: 120,
        tracks: {
            ...previousSession.tracks,
            drums: { ...previousSession.tracks.drums, pattern: 'stack(s("RolandTR909_bd*4"), s("~ RolandTR909_sd ~ RolandTR909_sd"), s("RolandTR909_hh*8"))' },
            bass: { ...previousSession.tracks.bass, pattern: 'silence' },
            melody: { ...previousSession.tracks.melody, pattern: 'silence' },
        },
    };

    const derived = deriveFallbackArrangeExecution({
        prompt: 'add more beats to the drums',
        previousState: previousSession,
        nextState: buggyAgentState,
        rawTracks: {
            drums: buggyAgentState.tracks.drums.pattern,
            bass: 'silence',
            melody: 'silence',
            voice: 'silence',
            fx: 'silence',
        },
        arrangement: initialArrange,
    });

    // 1. Tonal tracks were protected and recorded rock drum kit was preserved & densified!
    assert.equal(derived.guardedState.tracks.bass.pattern, previousSession.tracks.bass.pattern);
    assert.equal(derived.guardedState.tracks.melody.pattern, previousSession.tracks.melody.pattern);
    assert.match(derived.guardedState.tracks.drums.pattern, /aether_rock_kick/);
    assert.match(derived.guardedState.tracks.drums.pattern, /aether_rock_snare/);
    assert.match(derived.guardedState.tracks.drums.pattern, /aether_rock_hat/);

    // 2. Rhythm report caught the 132 vs 120 BPM desync and recommended 132 BPM without jarring auto-jump
    assert.equal(derived.rhythmReport.issues.includes('session_playlist_bpm_desync'), true);
    assert.equal(derived.rhythmReport.recommendedBpm, 132);
    assert.equal(derived.rhythmReport.autoApplyTempo, false);

    // 3. Applying the patch to ArrangementState updates ONLY Drums while preserving manually placed Bass (bars 2..10) and Guitar!
    const applied = applyAgentArrangementPatch(initialArrange, derived.guardedState, derived.arrangementPatch, derived.rhythmReport);
    assert.equal(applied.changed, true);
    const lanesAfter = flattenLanes(applied.arrangement);
    const drumsAfter = lanesAfter.find((l) => l.name === 'Drums')!;
    const bassAfter = lanesAfter.find((l) => l.name === 'Bass')!;
    const guitarAfter = lanesAfter.find((l) => l.name === 'Guitar')!;

    assert.match(drumsAfter.clips[0].pattern, /aether_rock_kick:2/);
    assert.equal(linearVolumeToDb(drumsAfter.volume), -0.5);
    assert.equal(bassAfter.clips[0].startBar, 2, 'Manually moved Bass clip startBar preserved');
    assert.equal(bassAfter.clips[0].lengthBars, 8, 'Manually moved Bass clip lengthBars preserved');
    assert.equal(bassAfter.clips[0].pattern, previousSession.tracks.bass.pattern, 'Bass clip pattern preserved');
    assert.deepEqual(guitarAfter.clips[0], guitarClipBefore, 'Guitar clip preserved verbatim');
});

test('AG-02: bar-8 drum fill carves 8-bar Drums clip into [0..7] + [7..8] without overlap, and lane filters compile into buildArrangementCode', () => {
    const rockSession = makeRockSession(132);
    const baseArrange = createArrangementFromSession(rockSession, undefined, 'explicit-sync');
    const fillPatch = {
        ...ARRANGE_CHAT_GOLDEN_FIXTURES.barEightDrumFill.arrangementPatch,
        laneMix: [{
            trackId: 'drums' as const,
            targetDb: -1.0,
            filter: { type: 'hpf' as const, cutoffHz: 55 },
        }],
    };

    const applied = applyAgentArrangementPatch(baseArrange, rockSession, fillPatch, null);
    assert.equal(applied.changed, true);

    const drumsLane = flattenLanes(applied.arrangement).find((l) => l.name === 'Drums')!;
    assert.equal(drumsLane.clips.length, 2);
    assert.deepEqual(
        drumsLane.clips.map((c) => [c.startBar, c.lengthBars]),
        [[0, 7], [7, 1]],
    );
    assert.deepEqual(drumsLane.fx?.filter, { type: 'hpf', cutoff: 55 });

    const compiled = buildArrangementCode(applied.arrangement);
    assert.match(compiled, /\.hpf\(55\)/);
    assert.match(compiled, /aether_rock_snare:3/);
});

test('AG-01 & AG-02: off-grid 7-step bar and .slow(3) bar-drift are auto-repaired, and paired arrangementEditSchema stays locked down', () => {
    const { rawPattern, expectedStepCount } = ARRANGE_CHAT_GOLDEN_FIXTURES.offGridSevenStepRepair;
    const beforeGrid = inspectSubdivisionGrid(rawPattern, 4);
    assert.equal(beforeGrid.offGrid, true);

    const repaired = repairPatternRhythmGrid(rawPattern, { beatsPerBar: 4, clipLengthBars: 8 });
    assert.equal(repaired.issues.includes('off_grid_subdivision'), true);
    assert.equal(repaired.issues.includes('cycle_bar_drift'), true);
    assert.match(repaired.pattern, /\.slow\(4\)/);

    const afterGrid = inspectSubdivisionGrid(repaired.pattern, 4);
    assert.equal(afterGrid.offGrid, false);
    assert.equal(afterGrid.subdivisionSteps, expectedStepCount);

    // Local command dispatcher supports update_clip_source and set_lane_filter
    const base = createDefaultArrangement();
    const clipUpdate = dispatchArrangementCommand(base, {
        type: 'update_clip_source',
        clipId: 'clip-drums-1',
        source: 's("bd ~ sd ~ bd bd sd ~").gain(0.8)',
        gain: 1.1,
    });
    assert.equal(clipUpdate.ok, true);
    if (clipUpdate.ok && clipUpdate.result.type === 'clip') {
        assert.equal(clipUpdate.result.clip.gain, 1.1);
        assert.match(clipUpdate.result.clip.pattern, /bd ~ sd ~/);
    }

    const filterUpdate = dispatchArrangementCommand(base, {
        type: 'set_lane_filter',
        laneId: 'lane-bass',
        filter: { type: 'lpf', cutoff: 280 },
    });
    assert.equal(filterUpdate.ok, true);

    // Paired external schema MUST continue rejecting arbitrary source injection!
    assert.equal(
        arrangementEditSchema.safeParse({
            type: 'update_clip_source',
            clipId: 'clip-drums-1',
            source: 's("bd*4")',
        }).success,
        false,
    );
});

import type { InstrumentType } from '@/types/sonic';
import type { AgentUpdateResponse, GenreKey, TrackMap } from '@/lib/music/genreTemplates';
import type { MusicContext, MusicIntent } from '@/lib/music/musicIntent';
import {
    buildChangesSummaryFromPatch,
    buildEnergyCurveFromPatch,
    extractInstrumentIdsFromPattern,
    inspectSubdivisionGrid,
    wantsDirectArrangementApply,
    type ArrangeAutomationPatch,
    type ArrangeChangeBullet,
    type ArrangeMarkerPatch,
} from '@/lib/studio/arrangeChatPlan';
import {
    analyzeRhythm, normalizeArrangementContext, repairRhythm, rhythmReportSummary,
    type ArrangementAgentPatch, type ArrangementContext, type FrequencySnapshot, type RhythmReport,
} from './rhythmDiagnostics';

export type DrumArrangeEditInput = {
    prompt: string;
    genre?: GenreKey | null;
    tracks: TrackMap;
    intent?: MusicIntent;
    arrangement?: ArrangementContext | null;
    frequency?: FrequencySnapshot | null;
};

export type DrumArrangeEditResult = {
    tracks: TrackMap;
    patch: ArrangementAgentPatch;
    rhythmReport: RhythmReport;
};

export type DrumFamily = 'aether_rock' | 'tr808' | 'tr909';

const DRUM_TRACK: InstrumentType = 'drums';

function familyFor(code: string | null | undefined): DrumFamily {
    if (/aether_rock_(?:kick|snare|hat)/i.test(code ?? '')) return 'aether_rock';
    if (/RolandTR808_/i.test(code ?? '')) return 'tr808';
    return 'tr909';
}

function familyPattern(family: DrumFamily) {
    if (family === 'aether_rock') {
        return {
            code: "stack(s('aether_rock_kick:2 ~ ~ aether_rock_kick:0 ~ ~ aether_rock_kick:3 ~ aether_rock_kick:1 ~ ~ aether_rock_kick:0 ~ ~ aether_rock_kick:2 ~').gain(0.7), s('~ ~ aether_rock_snare:2 ~ ~ ~ aether_rock_snare:3 ~ ~ ~ aether_rock_snare:2 ~ ~ ~ aether_rock_snare:3 ~').gain(0.62).hpf(480), s('aether_rock_hat:2 aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:0 aether_rock_hat:3 aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:0 aether_rock_hat:2 aether_rock_hat:1 aether_rock_hat:0 aether_rock_hat:3 aether_rock_hat:2 aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:0').gain(0.34).hpf(6800))",
            instrumentIds: ['aether_rock_kick', 'aether_rock_snare', 'aether_rock_hat'],
        };
    }
    const kit = family === 'tr808' ? 'RolandTR808' : 'RolandTR909';
    const fillSnare = family === 'tr808' ? 'RolandTR808_sd' : 'RolandTR909_sd';
    return {
        code: `stack(s('${kit}_bd ~ ~ ${kit}_bd ~ ~ ${kit}_bd ~ ${kit}_bd ~ ~ ${kit}_bd ~ ~ ${kit}_bd ~').gain(0.9).lpf(200), s('~ ~ ${fillSnare} ~ ~ ~ ${fillSnare} ~ ~ ~ ${fillSnare} ~ ~ ~ ${fillSnare} ~').gain(0.72).hpf(520), s('${kit}_hh*16').gain(0.2).hpf(6800))`,
        instrumentIds: [`${kit}_bd`, `${fillSnare}`, `${kit}_hh`],
    };
}

function fillPattern(family: DrumFamily) {
    if (family === 'aether_rock') {
        return "stack(s('aether_rock_snare:3 ~ aether_rock_snare:2 aether_rock_snare:1 ~ aether_rock_snare:3 ~ aether_rock_snare:2').gain(0.66).hpf(480), s('aether_rock_kick:0 ~ ~ aether_rock_kick:3 ~ ~ ~ aether_rock_kick:1').gain(0.7), s('aether_rock_hat:3 aether_rock_hat:2 aether_rock_hat:1 aether_rock_hat:0 aether_rock_hat:2 aether_rock_hat:1 aether_rock_hat:3 aether_rock_hat:0').gain(0.3).hpf(6800))";
    }
    const kit = family === 'tr808' ? 'RolandTR808' : 'RolandTR909';
    return `stack(s('${kit}_sd ~ ${kit}_sd ${kit}_sd ~ ${kit}_sd ~ ${kit}_sd ${kit}_sd').gain(0.7).hpf(480), s('${kit}_bd ~ ~ ${kit}_bd ~ ${kit}_bd ~ ~').gain(0.82).lpf(200), s('${kit}_hh*16').gain(0.16).hpf(7200))`;
}

function requestedBar(prompt: string) {
    const match = prompt.match(/\bbar\s*(\d{1,3})\b/i);
    if (!match) return null;
    const bar = Number(match[1]);
    return Number.isFinite(bar) && bar >= 1 && bar <= 256 ? bar - 1 : null;
}

function targetDbFor(peakDbfs: number | undefined) {
    if (peakDbfs === undefined) return -0.8;
    if (peakDbfs > -1) return -1.2;
    if (peakDbfs < -12) return 0;
    return -0.8;
}

function clipNameFor(genre: GenreKey | null | undefined, fill: boolean) {
    const base = genre === 'rock' || genre === 'clean_rock' || genre === 'punk' || genre === 'metal'
        ? 'Rock Drums'
        : genre === 'hiphop' ? 'Boom-Bap Drums' : 'Drums';
    return fill ? `${base} Fill` : base;
}

/**
 * Build a targeted Arrange drum patch from a contextual beat request.
 *
 * The returned patch is declarative: DeepSeek does not mutate ArrangementState,
 * start transport, or write track source. The browser applies it with Undo.
 */
export function buildDrumArrangeEdit(input: DrumArrangeEditInput): DrumArrangeEditResult {
    const arrangement = input.arrangement ? normalizeArrangementContext(input.arrangement) : null;
    const currentDrums = input.tracks.drums;
    const family = familyFor(currentDrums);
    const fillBar = requestedBar(input.prompt);
    const hasFill = fillBar !== null && /\bfill\b/i.test(input.prompt);
    const pattern = familyPattern(family);
    const loopStart = arrangement?.loopStart ?? 0;
    const loopEnd = Math.max(loopStart + 1, arrangement?.loopEnd ?? arrangement?.totalBars ?? 8);
    const clipName = clipNameFor(input.genre, hasFill);
    const targetDb = targetDbFor(input.frequency?.peakDbfs);

    const editedTracks: TrackMap = { ...input.tracks, drums: pattern.code };
    const repaired = repairRhythm({
        tracks: editedTracks,
        prompt: input.prompt,
        genre: input.genre ?? null,
        arrangement,
        frequency: input.frequency ?? null,
        clipLengthBars: Math.max(1, loopEnd - loopStart),
        explicitTempoChange: input.intent?.kind === 'tempo_change',
    });

    const drumPattern = repaired.tracks.drums ?? pattern.code;
    const clips: ArrangementAgentPatch['clips'] = [{
        mode: 'replace_lane_loop',
        trackId: DRUM_TRACK,
        clipName,
        startBar: loopStart,
        lengthBars: hasFill ? Math.max(1, fillBar - loopStart) : loopEnd - loopStart,
        pattern: drumPattern,
        instrumentIds: pattern.instrumentIds,
        subdivisionSteps: 16,
    }];
    if (hasFill) {
        clips.push({
            mode: 'insert_fill_bar',
            trackId: DRUM_TRACK,
            clipName: `${clipName} · bar ${fillBar + 1}`,
            startBar: fillBar,
            lengthBars: 1,
            pattern: fillPattern(family),
            instrumentIds: pattern.instrumentIds,
            subdivisionSteps: 16,
        });
    }

    const patch: ArrangementAgentPatch = {
        version: 1,
        scope: 'targeted_lanes',
        clips,
        laneMix: [{
            trackId: DRUM_TRACK,
            laneName: 'Drums',
            targetDb,
            ...(input.frequency?.highEnergy !== undefined && input.frequency.highEnergy < 0.08
                ? { filter: { type: 'hpf' as const, cutoffHz: 40 } }
                : {}),
        }],
        loopBars: { startBar: loopStart, endBar: loopEnd },
        summary: `${clipName}: 16-step ${family === 'aether_rock' ? 'recorded rock kit' : family === 'tr808' ? '808 kit' : '909 kit'}${hasFill ? ` with a fill at bar ${fillBar + 1}` : ''}; drums only, ${targetDb.toFixed(1)} dB.`,
    };

    const report = analyzeRhythm({
        tracks: repaired.tracks,
        prompt: input.prompt,
        genre: input.genre ?? null,
        arrangement,
        frequency: input.frequency ?? null,
        clipLengthBars: Math.max(1, loopEnd - loopStart),
    });

    return {
        tracks: { ...input.tracks, drums: drumPattern },
        patch,
        // `repairRhythm` already carries the original defects/repairs; keep that
        // report so chat can say what changed even when the new pattern is clean.
        rhythmReport: repaired.report.status === 'locked' ? report : repaired.report,
    };
}

export function drumArrangeEditForIntent(intent: MusicIntent, input: Omit<DrumArrangeEditInput, 'intent'>) {
    return buildDrumArrangeEdit({ ...input, intent });
}

export function preserveNonDrumTracks(before: TrackMap, after: TrackMap): TrackMap {
    return {
        ...after,
        bass: before.bass,
        melody: before.melody,
        voice: before.voice,
        fx: before.fx,
    };
}

export type ArrangeAwareResponse = AgentUpdateResponse & {
    arrangementPatch?: ArrangementAgentPatch;
    rhythmReport?: RhythmReport;
};

/**
 * Attach deterministic drum-patch/rhythm data after any generation path and
 * enforce the contextual-edit preservation rule. The standard response fields
 * stay untouched; callers that do not understand the optional fields ignore them.
 */
export function applyArrangeChatResponse(input: {
    response: AgentUpdateResponse;
    prompt: string;
    intent: MusicIntent;
    context: MusicContext;
    arrangement?: ArrangementContext | null;
    frequency?: FrequencySnapshot | null;
}): ArrangeAwareResponse {
    if (input.response.type !== 'update_tracks' || input.intent.drumRateEdit) return input.response;
    const arrangement = input.arrangement ? normalizeArrangementContext(input.arrangement) : null;
    const isDrumEdit = input.intent.kind === 'modify_current_track'
        && input.intent.targetTracks.length === 1
        && input.intent.targetTracks[0] === 'drums'
        && input.intent.clearTracks.length === 0;

    if (isDrumEdit) {
        const edit = buildDrumArrangeEdit({
            prompt: input.prompt,
            genre: input.intent.templateId,
            tracks: input.context.tracks,
            intent: input.intent,
            arrangement,
            frequency: input.frequency ?? null,
        });
        const tracks = preserveNonDrumTracks(input.context.tracks, {
            ...input.response.tracks,
            drums: edit.tracks.drums,
        });
        const report = edit.rhythmReport;
        return {
            ...input.response,
            ...(report.autoApplyTempo && report.recommendedBpm !== null ? { bpm: report.recommendedBpm } : {}),
            tracks,
            ...(arrangement ? { arrangementPatch: edit.patch } : {}),
            rhythmReport: report,
            thought: report.status === 'locked' ? input.response.thought : `${input.response.thought} ${rhythmReportSummary(report)}`.trim(),
        };
    }

    const repaired = repairRhythm({
        tracks: input.response.tracks,
        prompt: input.prompt,
        genre: input.intent.templateId,
        arrangement,
        frequency: input.frequency ?? null,
        explicitTempoChange: input.intent.kind === 'tempo_change',
    });
    const report = repaired.report;

    let arrangementPatch: ArrangementAgentPatch | undefined;
    if (arrangement) {
        const pLower = input.prompt.toLowerCase();
        const totalBars = Math.max(16, arrangement.totalBars ?? 16);
        const loopStart = arrangement.loopStart ?? 0;
        const loopEnd = Math.max(loopStart + 1, arrangement.loopEnd ?? Math.min(8, totalBars));
        const loopSpan = Math.max(1, loopEnd - loopStart);
        const clips: ArrangementAgentPatch['clips'] = [];
        const laneMix: ArrangementAgentPatch['laneMix'] = [];
        const markers: ArrangeMarkerPatch[] = [];
        const automation: ArrangeAutomationPatch[] = [];
        const changes: ArrangeChangeBullet[] = [];
        let nextTotalBars: number | undefined;

        const wantsTransition = /\b(transition|riser|build(?:\s*up)?|sweep|into\s+the\s+drop)\b/.test(pLower);
        const wantsSubAfter = pLower.match(/\b(?:bass(?:line)?|sub)\b.*?\b(?:after|at|from)\s+bar\s+(\d{1,2})\b/)
            ?? pLower.match(/\b(?:after|at|from)\s+bar\s+(\d{1,2})\b.*?\b(?:bass(?:line)?|sub)\b/);
        const wantsChorusAfter = pLower.match(/\bchorus\b.*?\b(?:after|at|from)\s+bar\s+(\d{1,2})\b/);
        const wantsWiden = /\b(widen|wider|stereo)\b.*\b(guitar|keys|melody|chords?)\b|\b(guitar|keys|melody)\b.*\b(widen|wider|stereo)\b/.test(pLower);
        const wantsSparseVerse = /\b(sparse(?:r)?|strip(?:ped)?|minimal|thin(?:\s+out)?)\b.*\bverse\b|\bverse\b.*\b(sparse(?:r)?|strip|minimal)\b/.test(pLower);
        const wantsDrop = /\b(drop|more\s+impact)\b/.test(pLower);
        const isMultiSectionArrange = wantsTransition || Boolean(wantsSubAfter) || Boolean(wantsChorusAfter) || wantsWiden || wantsSparseVerse;

        const trackLabel: Record<InstrumentType, string> = {
            drums: 'Beat',
            bass: 'Sub',
            melody: 'Keys',
            voice: 'Verse',
            fx: 'Riser',
        };
        const laneTitle: Record<InstrumentType, string> = {
            drums: 'Drums',
            bass: 'Bass',
            melody: 'Guitar',
            voice: 'Vocals',
            fx: 'Reverb',
        };

        if (isMultiSectionArrange) {
            if (repaired.tracks.drums && repaired.tracks.drums !== 'silence') {
                const pat = wantsSparseVerse
                    ? 'stack(s("RolandTR909_bd ~ ~ ~ RolandTR909_bd ~ ~ ~").gain(0.66).lpf(180), s("~ ~ ~ ~ RolandTR909_rim ~ ~ ~").gain(0.36).hpf(900))'
                    : repaired.tracks.drums;
                clips.push({
                    mode: 'replace_lane_loop',
                    trackId: 'drums',
                    clipName: wantsSparseVerse ? 'Sparse Verse' : 'Beat',
                    startBar: 0,
                    lengthBars: wantsSparseVerse ? Math.min(8, totalBars) : totalBars,
                    pattern: pat,
                    instrumentIds: extractInstrumentIdsFromPattern(pat),
                    subdivisionSteps: inspectSubdivisionGrid(pat).subdivisionSteps,
                });
                laneMix.push({ trackId: 'drums', laneName: 'Drums', targetDb: wantsSparseVerse ? -3.0 : -0.6 });
                changes.push({
                    label: wantsSparseVerse ? 'Verse' : 'Drums',
                    detail: wantsSparseVerse ? 'Sparser groove (bars 1–8)' : `Added energy (bars 1–${totalBars})`,
                });
            }
            if (wantsSubAfter) {
                const subStart = Math.max(1, Math.min(48, Number(wantsSubAfter[1])));
                const subLen = Math.max(4, totalBars - subStart);
                if (subStart + subLen > totalBars) nextTotalBars = subStart + subLen;
                const pat = repaired.tracks.bass && repaired.tracks.bass !== 'silence'
                    ? repaired.tracks.bass
                    : 'note("c1 ~ c1 ~ eb1 ~ g1 [~ bb0]").s("sawtooth").lpf(240).gain(0.74)';
                clips.push({
                    mode: 'add_section_clip',
                    trackId: 'bass',
                    clipName: 'Sub',
                    startBar: subStart,
                    lengthBars: subLen,
                    pattern: pat,
                    instrumentIds: extractInstrumentIdsFromPattern(pat),
                    subdivisionSteps: inspectSubdivisionGrid(pat).subdivisionSteps,
                });
                laneMix.push({ trackId: 'bass', laneName: 'Bass', targetDb: -1.4, filter: { type: 'lpf', cutoffHz: 420 } });
                markers.push({ name: 'Bass build', bar: subStart, color: '#e6a652' });
                changes.push({ label: 'Bass', detail: `Deeper subline (bars ${subStart + 1}–${subStart + subLen})` });
            }
            if (wantsTransition) {
                const dropBar = Math.min(totalBars - 2, 10);
                const riserStart = Math.max(0, dropBar - 3);
                const pat = repaired.tracks.fx && repaired.tracks.fx !== 'silence'
                    ? repaired.tracks.fx
                    : 's("pink").hpf(sine.range(320, 7400).slow(4)).room(0.7).gain(0.18)';
                clips.push({
                    mode: 'add_section_clip',
                    trackId: 'fx',
                    clipName: 'Riser',
                    startBar: riserStart,
                    lengthBars: Math.max(2, dropBar - riserStart + 1),
                    pattern: pat,
                    instrumentIds: extractInstrumentIdsFromPattern(pat),
                    subdivisionSteps: 8,
                });
                automation.push({
                    trackId: 'fx',
                    laneName: 'Reverb',
                    parameter: 'reverb',
                    points: [
                        { bar: 0, value: 0.16 },
                        { bar: Math.max(2, riserStart - 1), value: 0.34 },
                        { bar: dropBar, value: 0.88 },
                        { bar: Math.min(totalBars, dropBar + 1), value: 0.28 },
                        { bar: totalBars, value: 0.44 },
                    ],
                });
                laneMix.push({ trackId: 'fx', laneName: 'Reverb', reverb: 0.56, targetDb: -4.2 });
                changes.push({ label: 'Transition', detail: `Smooth build (bars ${riserStart + 1}–${dropBar + 1})` });
                if (wantsDrop) {
                    markers.push({ name: 'Drop', bar: dropBar, color: '#d97706' });
                    changes.push({ label: 'Drop', detail: `More impact (bars ${dropBar + 1}–${totalBars})` });
                }
            }
            if (wantsWiden) {
                const pat = repaired.tracks.melody && repaired.tracks.melody !== 'silence'
                    ? repaired.tracks.melody
                    : 'note("<[c4,eb4,g4,bb4] [ab3,c4,eb4,g4] [f3,ab3,c4,eb4] [g3,b3,d4,f4]>").s("triangle").room(0.46).delay(0.22).gain(0.42)';
                clips.push({
                    mode: 'update_existing_clips',
                    trackId: 'melody',
                    clipName: 'Wide Keys',
                    startBar: 4,
                    lengthBars: Math.min(8, totalBars - 4),
                    pattern: pat,
                    instrumentIds: extractInstrumentIdsFromPattern(pat),
                    subdivisionSteps: inspectSubdivisionGrid(pat).subdivisionSteps,
                });
                laneMix.push({ trackId: 'melody', laneName: 'Guitar', pan: 0.28, reverb: 0.46, delay: 0.22, targetDb: -2.4 });
                changes.push({ label: 'Guitar', detail: 'Widened stereo chords & shimmer reverb' });
            }
            if (wantsChorusAfter) {
                const afterBar = Math.max(4, Math.min(48, Number(wantsChorusAfter[1])));
                const chorusLen = 8;
                nextTotalBars = Math.max(totalBars, afterBar + chorusLen);
                const cDrums = repaired.tracks.drums && repaired.tracks.drums !== 'silence'
                    ? repaired.tracks.drums
                    : 'stack(s("RolandTR909_bd*4").gain(0.92).lpf(220), s("~ RolandTR909_sd ~ [RolandTR909_sd RolandTR909_cp]").gain(0.72), s("RolandTR909_hh*16").gain(0.24).hpf(6400))';
                const cBass = repaired.tracks.bass && repaired.tracks.bass !== 'silence'
                    ? repaired.tracks.bass
                    : 'note("c2 c2 eb2 g1 ab1 ab1 g1 bb1").s("sawtooth").lpf(360).gain(0.72)';
                const cMel = repaired.tracks.melody && repaired.tracks.melody !== 'silence'
                    ? repaired.tracks.melody
                    : 'note("c5 ~ eb5 g5 f5 eb5 d5 c5").s("triangle").room(0.42).delay(0.25).gain(0.48)';
                clips.push(
                    { mode: 'add_section_clip', trackId: 'drums', clipName: 'Chorus Beat', startBar: afterBar, lengthBars: chorusLen, pattern: cDrums, instrumentIds: extractInstrumentIdsFromPattern(cDrums), subdivisionSteps: 16 },
                    { mode: 'add_section_clip', trackId: 'bass', clipName: 'Chorus Sub', startBar: afterBar, lengthBars: chorusLen, pattern: cBass, instrumentIds: extractInstrumentIdsFromPattern(cBass), subdivisionSteps: 8 },
                    { mode: 'add_section_clip', trackId: 'melody', clipName: 'Chorus Lead', startBar: afterBar, lengthBars: chorusLen, pattern: cMel, instrumentIds: extractInstrumentIdsFromPattern(cMel), subdivisionSteps: 8 },
                );
                markers.push({ name: 'Chorus', bar: afterBar, color: '#7ee058' });
                changes.push({ label: 'Chorus', detail: `Added 8-bar chorus (bars ${afterBar + 1}–${afterBar + chorusLen})` });
            }
        } else {
            const targetIds: InstrumentType[] = input.intent.kind === 'modify_current_track' && input.intent.targetTracks.length > 0
                ? input.intent.targetTracks
                : (['drums', 'bass', 'melody', 'voice', 'fx'] as InstrumentType[]);
            for (const trackId of targetIds) {
                const pat = repaired.tracks[trackId];
                if (!pat || pat === 'silence') continue;
                clips.push({
                    mode: input.intent.kind === 'modify_current_track' ? 'update_existing_clips' : 'replace_lane_loop',
                    trackId,
                    clipName: trackLabel[trackId],
                    startBar: loopStart,
                    lengthBars: loopSpan,
                    pattern: pat,
                    instrumentIds: extractInstrumentIdsFromPattern(pat),
                    subdivisionSteps: inspectSubdivisionGrid(pat).subdivisionSteps,
                });
                laneMix.push({
                    trackId,
                    laneName: laneTitle[trackId],
                    targetDb: trackId === 'drums' ? -0.8 : trackId === 'bass' ? -1.6 : trackId === 'fx' ? -4.5 : -2.6,
                });
            }
        }

        if (clips.length > 0) {
            const basePatch: ArrangementAgentPatch = {
                version: isMultiSectionArrange ? 2 : 1,
                scope: input.intent.kind === 'modify_current_track' || isMultiSectionArrange ? 'targeted_lanes' : 'full_arrangement',
                clips,
                laneMix,
                ...(markers.length ? { markers } : {}),
                ...(automation.length ? { automation } : {}),
                ...(nextTotalBars ? { totalBars: nextTotalBars } : {}),
                ...(changes.length ? { changes } : {}),
                ...(wantsDirectArrangementApply(input.prompt) ? { directApply: true } : {}),
                summary: `Updated Arrange: ${clips.map(c => c.clipName).join(', ')}`,
            };
            arrangementPatch = {
                ...basePatch,
                changes: buildChangesSummaryFromPatch(basePatch),
                energyCurve: buildEnergyCurveFromPatch(basePatch, { totalBars: nextTotalBars ?? totalBars }),
            };
        }
    }

    return {
        ...input.response,
        tracks: repaired.tracks,
        ...(report.autoApplyTempo && report.recommendedBpm !== null ? { bpm: report.recommendedBpm } : {}),
        ...(arrangementPatch ? { arrangementPatch } : {}),
        rhythmReport: report,
        thought: report.status === 'locked' ? input.response.thought : `${input.response.thought} ${rhythmReportSummary(report)}`.trim(),
    };
}

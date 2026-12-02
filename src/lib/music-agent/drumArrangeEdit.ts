import type { InstrumentType } from '@/types/sonic';
import type { AgentUpdateResponse, GenreKey, TrackMap } from '@/lib/music/genreTemplates';
import type { MusicContext, MusicIntent } from '@/lib/music/musicIntent';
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
    return {
        ...input.response,
        tracks: repaired.tracks,
        ...(report.autoApplyTempo && report.recommendedBpm !== null ? { bpm: report.recommendedBpm } : {}),
        rhythmReport: report,
        thought: report.status === 'locked' ? input.response.thought : `${input.response.thought} ${rhythmReportSummary(report)}`.trim(),
    };
}

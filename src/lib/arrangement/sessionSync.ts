import * as strudelCore from '@strudel/core';
import { m as strudelMini } from '@strudel/mini';
import {
    ArrangementMarker,
    ArrangementState,
    Clip,
    InstrumentType,
    Lane,
    SonicSessionState,
} from '@/types/sonic';
import { interpretStrudelDraft, type StudioDraftRuntime } from '@/lib/studio/strudelDraft';
import { applyStudioGardenEvent, applyStudioSineRange } from '@/lib/studio/strudelDraftSignal';
import {
    dbToLinearGainSplit,
    type ArrangementAgentPatch,
    type RhythmReport,
} from '@/lib/studio/arrangeChatPlan';

/** Persist plain hex in project data. Botanical industrial hardware role tokens (zero blue/cyan/purple). */
export const ARRANGEMENT_TRACK_COLORS: Record<InstrumentType, string> = {
    drums: '#c98a4b', bass: '#6ec850', melody: '#8fd468', voice: '#d8a657', fx: '#aee078',
};

const SESSION_TRACKS: Array<{ id: InstrumentType; name: string; type: Lane['type']; laneName: string; color: string }> = [
    { id: 'voice', name: 'Vocals', type: 'voice', laneName: 'Vocals', color: ARRANGEMENT_TRACK_COLORS.voice },
    { id: 'drums', name: 'Drums', type: 'drums', laneName: 'Drums', color: ARRANGEMENT_TRACK_COLORS.drums },
    { id: 'bass', name: 'Bass', type: 'bass', laneName: 'Bass', color: ARRANGEMENT_TRACK_COLORS.bass },
    { id: 'melody', name: 'Melody', type: 'melody', laneName: 'Guitar', color: ARRANGEMENT_TRACK_COLORS.melody },
    { id: 'fx', name: 'FX', type: 'fx', laneName: 'Reverb', color: ARRANGEMENT_TRACK_COLORS.fx },
];

const DAW_TRACK_PRESETS: Array<Omit<Lane, 'id' | 'clips'>> = [
    { name: 'Audio', type: 'audio', synthType: 'audio', volume: 0.9, trimDb: 0, pan: 0, muted: false, solo: false, color: '#7ee058' },
    { name: 'Vocals', type: 'voice', synthType: 'sawtooth', volume: 0.82, trimDb: 0, pan: 0, muted: false, solo: false, color: ARRANGEMENT_TRACK_COLORS.voice },
    { name: 'Drums', type: 'drums', synthType: 'square', volume: 0.95, trimDb: 0, pan: 0, muted: false, solo: false, color: ARRANGEMENT_TRACK_COLORS.drums },
    { name: 'Bass', type: 'bass', synthType: 'triangle', volume: 0.88, trimDb: 0, pan: 0, muted: false, solo: false, color: ARRANGEMENT_TRACK_COLORS.bass },
    { name: 'Guitar', type: 'melody', synthType: 'sawtooth', volume: 0.72, trimDb: 0, pan: 0.08, muted: false, solo: false, color: ARRANGEMENT_TRACK_COLORS.melody },
    { name: 'Piano', type: 'melody', synthType: 'sine', volume: 0.68, trimDb: 0, pan: -0.08, muted: false, solo: false, color: '#e6a652' },
    { name: 'Other', type: 'synth', synthType: 'sine', volume: 0.65, trimDb: 0, pan: 0, muted: false, solo: false, color: '#8fa293' },
    { name: 'Reverb', type: 'fx', synthType: 'sine', volume: 0.55, trimDb: 0, pan: 0, muted: false, solo: false, color: ARRANGEMENT_TRACK_COLORS.fx },
];

/** Start a new lane with the same instrument and mix settings as its DAW preset. */
export function getArrangementLanePreset(type: Lane['type']) {
    return { ...DAW_TRACK_PRESETS.find((preset) => preset.type === type)! };
}

function stripExpr(pattern: string): string {
    const trimmed = pattern.trim();
    return trimmed.startsWith('expr:') ? trimmed.slice(5).trim() : trimmed;
}

function usableSessionSource(source: string | undefined): string {
    const pattern = stripExpr(source ?? '');
    if (!pattern || /^silence\s*;?$/i.test(pattern) || /^[~\s]+$/.test(pattern) ||
        /^(?:s|sound|note|n)\(\s*(?:m\(\s*)?(['"])[~\s]*\1\s*\)?\s*\)\s*;?$/i.test(pattern)) return '';
    return pattern;
}

/** A connected empty room and an all-silent generation cannot replace arranged music. */
export function hasSessionPatterns(state?: SonicSessionState | null): state is SonicSessionState {
    return Boolean(state && SESSION_TRACKS.some(({ id }) => usableSessionSource(state.tracks[id]?.pattern)));
}

function generateId(prefix: string) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function makeClip(name: string, pattern: string, startBar: number, lengthBars: number, color: string, muted: boolean): Clip {
    return {
        id: generateId('clip'),
        name,
        pattern,
        startBar,
        lengthBars,
        color,
        muted,
        gain: 1,
        phaseInverted: false,
    };
}

export function flattenLanes(arrangement: ArrangementState): Lane[] {
    return arrangement.groups.flatMap((group) => group.lanes);
}

export function createDefaultArrangement(): ArrangementState {
    const totalBars = 16;
    const loopEnd = 8;

    const lanes: Lane[] = [
        {
            id: 'lane-vocals',
            name: 'Vocals',
            type: 'voice',
            synthType: 'sawtooth',
            volume: 0.75,
            pan: 0,
            muted: false,
            solo: false,
            color: ARRANGEMENT_TRACK_COLORS.voice,
            clips: [{
                id: 'clip-vocals-1',
                name: 'Verse',
                pattern: 'note(m("c4 ~ e4 ~ g4 ~")).s("sawtooth").vowel("a").decay(0.25).slow(2)',
                startBar: 0,
                lengthBars: 8,
                color: ARRANGEMENT_TRACK_COLORS.voice,
                muted: false,
                gain: 1,
                phaseInverted: false,
            }],
        },
        {
            id: 'lane-drums',
            name: 'Drums',
            type: 'drums',
            synthType: 'square',
            volume: 0.9,
            pan: 0,
            muted: false,
            solo: false,
            color: ARRANGEMENT_TRACK_COLORS.drums,
            clips: [{
                id: 'clip-drums-1',
                name: 'Beat',
                pattern: 'stack(note(m("c2*4")).s("square").decay(0.1).lpf(200), note(m("~ c3 ~ c3")).s("square").hpf(500).decay(0.08), note(m("c5*8")).s("pink").hpf(6000).decay(0.02).gain(0.45))',
                startBar: 0,
                lengthBars: 16,
                color: ARRANGEMENT_TRACK_COLORS.drums,
                muted: false,
                gain: 1,
                phaseInverted: false,
            }],
        },
        {
            id: 'lane-bass',
            name: 'Bass',
            type: 'bass',
            synthType: 'triangle',
            volume: 0.85,
            pan: 0,
            muted: false,
            solo: false,
            color: ARRANGEMENT_TRACK_COLORS.bass,
            clips: [{
                id: 'clip-bass-1',
                name: 'Sub',
                pattern: 'note(m("c2 ~ g1 ~ c2 ~")).s("triangle").decay(0.15).sustain(0.2)',
                startBar: 8,
                lengthBars: 8,
                color: ARRANGEMENT_TRACK_COLORS.bass,
                muted: false,
                gain: 1,
                phaseInverted: false,
            }],
        },
        {
            id: 'lane-melody',
            name: 'Guitar',
            type: 'melody',
            synthType: 'sawtooth',
            volume: 0.65,
            pan: 0.1,
            muted: false,
            solo: false,
            color: ARRANGEMENT_TRACK_COLORS.melody,
            clips: [{
                id: 'clip-melody-1',
                name: 'Keys',
                pattern: 'note(m("c4 e4 g4 b4")).s("sawtooth").decay(0.2).sustain(0.3).slow(2)',
                startBar: 4,
                lengthBars: 8,
                color: ARRANGEMENT_TRACK_COLORS.melody,
                muted: false,
                gain: 1,
                phaseInverted: false,
            }],
        },
        {
            id: 'lane-fx',
            name: 'Reverb',
            type: 'fx',
            synthType: 'sine',
            volume: 0.62,
            trimDb: 0,
            pan: 0,
            muted: false,
            solo: false,
            color: ARRANGEMENT_TRACK_COLORS.fx,
            fx: { reverb: 0.45 },
            automation: {
                parameter: 'reverb',
                enabled: true,
                points: [
                    { id: 'auto-fx-0', bar: 0, value: 0.22, curve: 'smooth' },
                    { id: 'auto-fx-1', bar: 3, value: 0.48, curve: 'smooth' },
                    { id: 'auto-fx-2', bar: 6, value: 0.74, curve: 'smooth' },
                    { id: 'auto-fx-3', bar: 9, value: 0.34, curve: 'smooth' },
                    { id: 'auto-fx-4', bar: 12, value: 0.46, curve: 'smooth' },
                    { id: 'auto-fx-5', bar: 16, value: 0.64, curve: 'smooth' },
                ],
            },
            clips: [],
        },
    ];

    const markers: ArrangementMarker[] = [
        { id: 'marker-intro', name: 'Intro', bar: 0, color: '#7ee058' },
        { id: 'marker-verse', name: 'Verse', bar: 3, color: '#e6a652' },
        { id: 'marker-build', name: 'Bass build', bar: 8, color: '#f6b765' },
        { id: 'marker-drop', name: 'Drop', bar: 10, color: '#d96b38' },
    ];

    return {
        bpm: 120,
        timeSignature: { beats: 4, noteValue: 4 },
        totalBars,
        loopStart: 0,
        loopEnd,
        loopEnabled: true,
        currentBar: 0,
        isPlaying: false,
        scale: 'C minor',
        markers,
        groups: [{
            id: 'group-main',
            name: 'Session',
            collapsed: false,
            color: '#63747b',
            muted: false,
            solo: false,
            volume: 1,
            lanes,
        }],
    };
}

export function createArrangementFromSession(
    state: SonicSessionState | null,
    existing?: ArrangementState,
    intent?: 'explicit-sync',
): ArrangementState {
    const base = existing ?? createDefaultArrangement();
    if (!hasSessionPatterns(state) || (existing && intent !== 'explicit-sync')) return base;

    const startBar = Math.min(Math.max(0, base.loopStart), base.totalBars - 1);
    const loopSpan = Math.max(1, Math.min(base.totalBars, base.loopEnd) - startBar);

    const lanes: Lane[] = DAW_TRACK_PRESETS.map((preset) => {
        const sessionTrack = SESSION_TRACKS.find((track) => track.laneName === preset.name);
        const pattern = sessionTrack ? usableSessionSource(state.tracks[sessionTrack.id]?.pattern) : '';
        const muted = sessionTrack ? Boolean(state.tracks[sessionTrack.id]?.muted) : preset.muted;
        const clips: Clip[] = pattern
            ? [makeClip(
                preset.name,
                pattern,
                startBar,
                loopSpan,
                sessionTrack?.color ?? preset.color,
                muted,
            )]
            : [];

        return {
            id: `lane-${preset.name.toLowerCase()}`,
            name: preset.name,
            type: preset.type,
            synthType: preset.synthType,
            volume: sessionTrack ? (state.tracks[sessionTrack.id]?.volume ?? preset.volume) : preset.volume,
            pan: preset.pan,
            muted,
            solo: sessionTrack ? Boolean(state.tracks[sessionTrack.id]?.solo) : preset.solo,
            color: sessionTrack ? sessionTrack.color : preset.color,
            clips,
        };
    });

    const markers = base.markers.length > 0 ? base.markers : [
        { id: 'marker-intro', name: 'Intro', bar: 0, color: '#eab308' },
        { id: 'marker-drop', name: 'Drop', bar: Math.min(base.loopEnd, base.totalBars), color: '#f43f5e' },
    ];

    return {
        ...base,
        bpm: state.bpm,
        scale: state.scale,
        currentBar: 0,
        isPlaying: false,
        markers,
        groups: [{
            id: 'group-main',
            name: 'Session',
            collapsed: false,
            color: '#63747b',
            muted: false,
            solo: false,
            volume: 1,
            lanes,
        }],
    };
}

export function createEmptyDawArrangement(): ArrangementState {
    return {
        bpm: 120,
        timeSignature: { beats: 4, noteValue: 4 },
        totalBars: 32,
        loopStart: 0,
        loopEnd: 8,
        loopEnabled: true,
        groups: [{
            id: 'group-main',
            name: 'Session',
            collapsed: false,
            color: '#63747b',
            muted: false,
            solo: false,
            volume: 1,
            lanes: DAW_TRACK_PRESETS.map((preset) => ({
                id: generateId('lane'),
                name: preset.name,
                type: preset.type,
                synthType: preset.synthType,
                clips: [],
                volume: preset.volume,
                pan: preset.pan,
                muted: preset.muted,
                solo: preset.solo,
                color: preset.color,
            })),
        }],
        markers: [
            { id: generateId('marker'), name: 'Intro', bar: 0, color: '#eab308' },
            { id: generateId('marker'), name: 'Build', bar: 8, color: '#f97316' },
            { id: generateId('marker'), name: 'Drop', bar: 16, color: '#f43f5e' },
        ],
        currentBar: 0,
        isPlaying: false,
        scale: 'C minor',
    };
}

export function updateLaneInArrangement(
    arrangement: ArrangementState,
    laneId: string,
    updater: (lane: Lane) => Lane,
): ArrangementState {
    return {
        ...arrangement,
        groups: arrangement.groups.map((group) => ({
            ...group,
            lanes: group.lanes.map((lane) => (lane.id === laneId ? updater(lane) : lane)),
        })),
    };
}

export function formatBarTime(bar: number, bpm: number, beatsPerBar = 4): string {
    const seconds = (bar * beatsPerBar * 60) / Math.max(bpm, 1);
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function canonicalLaneNameForTrack(trackId: InstrumentType): string {
    return SESSION_TRACKS.find((t) => t.id === trackId)?.laneName ?? 'Drums';
}

type OnsetEvent = { whole?: { begin: { valueOf(): number } }; hasOnset(): boolean };
type OnsetPattern = { queryArc(start: number, end: number): OnsetEvent[] };
type OnsetMethod = (value: unknown) => OnsetPattern;
const onsetMini = (v: string | number) => (typeof v === 'string' ? strudelMini(v) : v);
const onsetRuntime: StudioDraftRuntime<OnsetPattern> = {
    sineRange: applyStudioSineRange,
    gardenEvent: applyStudioGardenEvent,
    sound: (v) => strudelCore.s(strudelMini(v)),
    note: (v) => strudelCore.note(onsetMini(v)),
    index: (v) => strudelCore.n(onsetMini(v)),
    stack: (ps) => strudelCore.stack(...ps),
    slowcat: (ps) => strudelCore.slowcat(...ps),
    method(p, name, v) {
        const fn = (p as unknown as Record<string, OnsetMethod>)[name];
        return fn.call(p, name === 's' || name === 'n' ? onsetMini(v) : v);
    },
};

function countPatternBarOnsets(source: string): number {
    try {
        const pat = interpretStrudelDraft(source, onsetRuntime);
        let count = 0;
        for (const ev of pat.queryArc(0, 1)) {
            if (ev.whole && ev.hasOnset()) count += 1;
        }
        return count;
    } catch {
        return 0;
    }
}

function ensureDrumDensityFloor(pattern: string, existingClips: Clip[], summary: string): string {
    if (/\b(less|thin|sparse|quieter|fewer|strip|minimal|half)\b/i.test(summary)) return pattern;
    const existingMax = existingClips.reduce((max, c) => Math.max(max, countPatternBarOnsets(c.pattern)), 0);
    if (existingMax <= 0) return pattern;
    const nextCount = countPatternBarOnsets(pattern);
    if (nextCount <= 0 || nextCount >= existingMax) return pattern;
    const deficit = existingMax - nextCount;
    const fastSuffix = deficit > 4 ? '.fast(2)' : '';
    const accent = /aether_rock_/i.test(pattern)
        ? `s('~ aether_rock_hat:3 ~ aether_rock_hat:1 ~ aether_rock_hat:3 ~ aether_rock_hat:2')${fastSuffix}.gain(0.18).hpf(6200)`
        : /RolandTR808_/i.test(pattern)
            ? `s('~ RolandTR808_oh ~ RolandTR808_cp ~ RolandTR808_oh ~ RolandTR808_cp')${fastSuffix}.gain(0.14).hpf(5400)`
            : `s('~ RolandTR909_oh ~ RolandTR909_cp ~ RolandTR909_oh ~ RolandTR909_cp')${fastSuffix}.gain(0.14).hpf(5400)`;
    return `stack(${pattern}, ${accent})`;
}

function findTargetLaneIndex(lanes: Lane[], trackId: InstrumentType, preferredName?: string): number {
    if (preferredName) {
        const byPreferred = lanes.findIndex((l) => l.name.toLowerCase() === preferredName.toLowerCase());
        if (byPreferred >= 0) return byPreferred;
    }
    const canonical = canonicalLaneNameForTrack(trackId).toLowerCase();
    const byCanonical = lanes.findIndex((l) => l.name.toLowerCase() === canonical);
    if (byCanonical >= 0) return byCanonical;
    return lanes.findIndex((l) => l.type === trackId);
}

function carveClipsAroundWindow(clips: Clip[], winStart: number, winEnd: number): Clip[] {
    const out: Clip[] = [];
    for (const clip of clips) {
        const clipEnd = clip.startBar + clip.lengthBars;
        if (clipEnd <= winStart || clip.startBar >= winEnd) {
            out.push(clip);
            continue;
        }
        // Left remainder before [winStart, winEnd)
        if (clip.startBar < winStart) {
            out.push({
                ...clip,
                lengthBars: winStart - clip.startBar,
            });
        }
        // Right remainder after [winStart, winEnd)
        if (clipEnd > winEnd) {
            out.push({
                ...clip,
                id: generateId('clip'),
                name: `${clip.name.slice(0, 110)} cont.`,
                startBar: winEnd,
                lengthBars: clipEnd - winEnd,
            });
        }
    }
    return out.sort((a, b) => a.startBar - b.startBar);
}

/**
 * Surgically apply an AI chat `ArrangementAgentPatch` + optional `RhythmReport` onto `ArrangementState`:
 * - In `targeted_lanes` mode (e.g., "add more beats to the drums"), updates ONLY the targeted lane's
 *   clips, `dB` fader, and filter `Hz` while preserving manual clip positions, lengths, and patterns
 *   on every untouched lane (such as `Bass`, `Guitar`, `Vocals`, `Piano`, `Audio`).
 * - In `full_arrangement` mode, updates active role lanes across `loopStart..loopEnd` and syncs BPM/scale.
 * - Preserves `isPlaying` and `currentBar` so live `SONG` playback continues seamlessly.
 */
export function applyAgentArrangementPatch(
    arrangement: ArrangementState,
    sessionState: SonicSessionState | null,
    patch: ArrangementAgentPatch,
    rhythmReport?: RhythmReport | null,
): { arrangement: ArrangementState; changed: boolean; updatedClipIds: string[]; updatedLaneIds: string[] } {
    const baseGroup = arrangement.groups[0] ?? {
        id: 'group-main',
        name: 'Session',
        collapsed: false,
        color: '#63747b',
        muted: false,
        solo: false,
        volume: 1,
        lanes: [],
    };
    const nextLanes = baseGroup.lanes.map((lane) => ({
        ...lane,
        clips: lane.clips.map((c) => ({ ...c })),
        ...(lane.fx ? { fx: { ...lane.fx, ...(lane.fx.filter ? { filter: { ...lane.fx.filter } } : {}) } } : {}),
    }));

    let totalBars = patch.totalBars ? Math.max(arrangement.totalBars, Math.min(256, patch.totalBars)) : arrangement.totalBars;
    const loopStart = patch.loopBars ? Math.max(0, patch.loopBars.startBar) : arrangement.loopStart;
    const loopEnd = patch.loopBars ? Math.max(loopStart + 1, patch.loopBars.endBar) : arrangement.loopEnd;
    if (loopEnd > totalBars) totalBars = loopEnd;
    const loopSpan = Math.max(1, loopEnd - loopStart);

    const updatedClipIds: string[] = [];
    const updatedLaneIds = new Set<string>();
    let mutated = totalBars !== arrangement.totalBars || loopStart !== arrangement.loopStart || loopEnd !== arrangement.loopEnd;

    if (patch.lanesToAdd?.length) {
        for (const toAdd of patch.lanesToAdd) {
            const exists = nextLanes.some(
                (l) => (toAdd.laneId && l.id === toAdd.laneId) || l.name.toLowerCase() === toAdd.name.toLowerCase(),
            );
            if (!exists) {
                const preset = getArrangementLanePreset(toAdd.laneType);
                const created: Lane = {
                    ...preset,
                    id: toAdd.laneId ?? `lane-${toAdd.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                    name: toAdd.name,
                    clips: [],
                };
                nextLanes.push(created);
                updatedLaneIds.add(created.id);
                mutated = true;
            }
        }
    }

    const ensureLane = (trackId: InstrumentType, preferredName?: string): number => {
        const idx = findTargetLaneIndex(nextLanes, trackId, preferredName);
        if (idx >= 0) return idx;
        const canonicalName = preferredName ?? canonicalLaneNameForTrack(trackId);
        const preset = DAW_TRACK_PRESETS.find((p) => p.name.toLowerCase() === canonicalName.toLowerCase())
            ?? DAW_TRACK_PRESETS.find((p) => p.type === trackId)
            ?? getArrangementLanePreset(trackId);
        const created: Lane = {
            ...preset,
            id: `lane-${canonicalName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            name: canonicalName,
            clips: [],
        };
        nextLanes.push(created);
        mutated = true;
        return nextLanes.length - 1;
    };

    // In full_arrangement mode, clear clips on session role lanes whose session track was silenced
    // while keeping Audio / custom non-session lanes intact.
    if (patch.scope === 'full_arrangement' && sessionState) {
        const patchedTracks = new Set(patch.clips.map((c) => c.trackId));
        for (const role of SESSION_TRACKS) {
            if (patchedTracks.has(role.id)) continue;
            const pat = usableSessionSource(sessionState.tracks[role.id]?.pattern);
            if (!pat) {
                const idx = findTargetLaneIndex(nextLanes, role.id, role.laneName);
                if (idx >= 0 && nextLanes[idx].clips.length > 0) {
                    nextLanes[idx] = { ...nextLanes[idx], clips: [] };
                    updatedLaneIds.add(nextLanes[idx].id);
                    mutated = true;
                }
            }
        }
    }

    // Track per-track clip gain boosts (> 0 dB) from laneMix
    const clipGainByTrack = new Map<InstrumentType, number>();
    for (const mix of patch.laneMix) {
        const idx = ensureLane(mix.trackId, mix.laneName);
        const lane = nextLanes[idx];
        let laneChanged = false;
        let nextVolume = lane.volume;
        if (typeof mix.targetDb === 'number') {
            const { laneVolume, clipGain } = dbToLinearGainSplit(mix.targetDb);
            clipGainByTrack.set(mix.trackId, clipGain);
            if (Math.abs(laneVolume - lane.volume) > 0.0005) {
                nextVolume = laneVolume;
                laneChanged = true;
            }
        }
        let nextPan = lane.pan;
        if (typeof mix.pan === 'number' && Math.abs(mix.pan - lane.pan) > 0.0005) {
            nextPan = mix.pan;
            laneChanged = true;
        }
        let nextTrimDb = lane.trimDb;
        if (typeof mix.trimDb === 'number' && Math.abs(mix.trimDb - (lane.trimDb ?? 0)) > 0.05) {
            nextTrimDb = Math.max(-24, Math.min(12, mix.trimDb));
            laneChanged = true;
        }
        let nextMuted = lane.muted;
        if (typeof mix.muted === 'boolean' && mix.muted !== lane.muted) {
            nextMuted = mix.muted;
            laneChanged = true;
        }
        let nextSolo = lane.solo;
        if (typeof mix.solo === 'boolean' && mix.solo !== lane.solo) {
            nextSolo = mix.solo;
            laneChanged = true;
        }
        let nextFx = lane.fx;
        if (typeof mix.reverb === 'number' && Math.abs(mix.reverb - (lane.fx?.reverb ?? 0)) > 0.005) {
            nextFx = { ...nextFx, reverb: Math.max(0, Math.min(1, mix.reverb)) };
            laneChanged = true;
        }
        if (typeof mix.delay === 'number' && Math.abs(mix.delay - (lane.fx?.delay ?? 0)) > 0.005) {
            nextFx = { ...nextFx, delay: Math.max(0, Math.min(1, mix.delay)) };
            laneChanged = true;
        }
        if (mix.filter) {
            const prevF = lane.fx?.filter;
            if (!prevF || prevF.type !== mix.filter.type || prevF.cutoff !== mix.filter.cutoffHz || prevF.q !== mix.filter.q) {
                nextFx = {
                    ...nextFx,
                    filter: {
                        type: mix.filter.type,
                        cutoff: mix.filter.cutoffHz,
                        ...(mix.filter.q !== undefined ? { q: mix.filter.q } : {}),
                    },
                };
                laneChanged = true;
            }
        }
        if (laneChanged) {
            nextLanes[idx] = {
                ...lane,
                volume: nextVolume,
                pan: nextPan,
                muted: nextMuted,
                solo: nextSolo,
                ...(nextTrimDb !== undefined ? { trimDb: nextTrimDb } : {}),
                fx: nextFx,
            };
            updatedLaneIds.add(lane.id);
            mutated = true;
        }
    }

    for (const clipPatch of patch.clips) {
        const rawPattern = usableSessionSource(clipPatch.pattern);
        if (!rawPattern) continue;
        const idx = ensureLane(clipPatch.trackId);
        const lane = nextLanes[idx];
        const pattern = patch.scope === 'targeted_lanes' && clipPatch.trackId === 'drums' && clipPatch.mode !== 'insert_fill_bar'
            ? ensureDrumDensityFloor(rawPattern, lane.clips, patch.summary)
            : rawPattern;
        const targetGain = clipGainByTrack.get(clipPatch.trackId);

        const hasSiblingFill = patch.clips.some(
            (other) => other !== clipPatch && other.trackId === clipPatch.trackId && other.mode === 'insert_fill_bar',
        );
        const shouldUpdateExistingInPlace = clipPatch.mode === 'update_existing_clips' || (
            patch.scope === 'targeted_lanes' &&
            clipPatch.mode === 'replace_lane_loop' &&
            !hasSiblingFill &&
            lane.clips.length > 0
        );

        if (shouldUpdateExistingInPlace) {
            if (lane.clips.length > 0) {
                const inLoop = lane.clips.filter((c) => c.startBar < loopEnd && c.startBar + c.lengthBars > loopStart);
                const targets = inLoop.length > 0 ? inLoop : lane.clips;
                const targetSet = new Set(targets.map((c) => c.id));
                const nextClips = lane.clips.map((c) => {
                    if (!targetSet.has(c.id)) return c;
                    const gain = targetGain ?? c.gain ?? 1;
                    const nextName = clipPatch.clipName || c.name;
                    if (c.pattern === pattern && (c.gain ?? 1) === gain && c.name === nextName) return c;
                    mutated = true;
                    updatedClipIds.push(c.id);
                    return { ...c, name: nextName, pattern, gain, muted: false };
                });
                nextLanes[idx] = { ...lane, muted: false, clips: nextClips };
                updatedLaneIds.add(lane.id);
            } else {
                const start = Math.max(0, clipPatch.startBar ?? loopStart);
                const len = Math.max(1, clipPatch.lengthBars ?? loopSpan);
                if (start + len > totalBars) totalBars = start + len;
                const created: Clip = {
                    ...makeClip(clipPatch.clipName, pattern, start, len, ARRANGEMENT_TRACK_COLORS[clipPatch.trackId] ?? lane.color, false),
                    gain: targetGain ?? 1,
                };
                nextLanes[idx] = { ...lane, muted: false, clips: [created] };
                updatedClipIds.push(created.id);
                updatedLaneIds.add(lane.id);
                mutated = true;
            }
            continue;
        }

        if (clipPatch.mode === 'insert_fill_bar') {
            const fillLen = Math.max(1, clipPatch.lengthBars ?? 1);
            const fillStart = Math.max(0, clipPatch.startBar ?? Math.max(0, loopEnd - fillLen));
            const fillEnd = fillStart + fillLen;
            if (fillEnd > totalBars) totalBars = fillEnd;
            const carved = carveClipsAroundWindow(lane.clips, fillStart, fillEnd);
            const fillClip: Clip = {
                ...makeClip(clipPatch.clipName, pattern, fillStart, fillLen, ARRANGEMENT_TRACK_COLORS[clipPatch.trackId] ?? lane.color, false),
                gain: targetGain ?? 1,
            };
            nextLanes[idx] = {
                ...lane,
                muted: false,
                clips: [...carved, fillClip].sort((a, b) => a.startBar - b.startBar),
            };
            updatedClipIds.push(fillClip.id);
            updatedLaneIds.add(lane.id);
            mutated = true;
            continue;
        }

        if (clipPatch.mode === 'add_section_clip') {
            const secLen = Math.max(1, clipPatch.lengthBars ?? loopSpan);
            const lastEnd = lane.clips.reduce((max, c) => Math.max(max, c.startBar + c.lengthBars), 0);
            const secStart = Math.max(0, clipPatch.startBar ?? lastEnd);
            const secEnd = secStart + secLen;
            if (secEnd > totalBars) totalBars = secEnd;
            const carved = carveClipsAroundWindow(lane.clips, secStart, secEnd);
            const secClip: Clip = {
                ...makeClip(clipPatch.clipName, pattern, secStart, secLen, ARRANGEMENT_TRACK_COLORS[clipPatch.trackId] ?? lane.color, false),
                gain: targetGain ?? 1,
            };
            nextLanes[idx] = {
                ...lane,
                muted: false,
                clips: [...carved, secClip].sort((a, b) => a.startBar - b.startBar),
            };
            updatedClipIds.push(secClip.id);
            updatedLaneIds.add(lane.id);
            mutated = true;
            continue;
        }

        // 'replace_lane_loop'
        const repStart = Math.max(0, clipPatch.startBar ?? loopStart);
        const repLen = Math.max(1, clipPatch.lengthBars ?? loopSpan);
        const repEnd = repStart + repLen;
        if (repEnd > totalBars) totalBars = repEnd;
        const outside = carveClipsAroundWindow(lane.clips, repStart, repEnd);
        const repClip: Clip = {
            ...makeClip(clipPatch.clipName, pattern, repStart, repLen, ARRANGEMENT_TRACK_COLORS[clipPatch.trackId] ?? lane.color, false),
            gain: targetGain ?? 1,
        };
        nextLanes[idx] = {
            ...lane,
            muted: false,
            clips: [...outside, repClip].sort((a, b) => a.startBar - b.startBar),
        };
        updatedClipIds.push(repClip.id);
        updatedLaneIds.add(lane.id);
        mutated = true;
    }

    if (patch.automation?.length) {
        for (const autoPatch of patch.automation) {
            const idx = ensureLane(autoPatch.trackId, autoPatch.laneName);
            const lane = nextLanes[idx];
            const sortedPoints = [...autoPatch.points]
                .map((pt, ptIdx) => ({
                    id: generateId(`pt-${ptIdx}`),
                    bar: Math.max(0, Math.min(totalBars, pt.bar)),
                    value: Math.max(0, Math.min(1, pt.value)),
                }))
                .sort((a, b) => a.bar - b.bar);
            nextLanes[idx] = {
                ...lane,
                automation: {
                    parameter: autoPatch.parameter,
                    enabled: true,
                    points: sortedPoints,
                },
            };
            updatedLaneIds.add(lane.id);
            mutated = true;
        }
    }

    let nextMarkers = arrangement.markers;
    if (patch.markers?.length) {
        const merged = [...arrangement.markers];
        for (const marker of patch.markers) {
            const clampedBar = Math.max(0, Math.min(totalBars, marker.bar));
            const existingIdx = merged.findIndex(
                (m) => (marker.id && m.id === marker.id)
                    || (m.bar === clampedBar && m.name.toLowerCase() === marker.name.toLowerCase()),
            );
            if (existingIdx >= 0) {
                merged[existingIdx] = {
                    ...merged[existingIdx],
                    name: marker.name,
                    bar: clampedBar,
                    color: marker.color ?? merged[existingIdx].color,
                };
            } else {
                merged.push({
                    id: marker.id ?? generateId('marker'),
                    name: marker.name,
                    bar: clampedBar,
                    color: marker.color ?? '#e6a652',
                });
            }
            mutated = true;
        }
        nextMarkers = merged.sort((a, b) => a.bar - b.bar);
    }

    let nextBpm = arrangement.bpm;
    if (rhythmReport?.autoApplyTempo && rhythmReport.recommendedBpm) {
        if (rhythmReport.recommendedBpm !== arrangement.bpm) {
            nextBpm = rhythmReport.recommendedBpm;
            mutated = true;
        }
    } else if (patch.scope === 'full_arrangement' && sessionState?.bpm && sessionState.bpm !== arrangement.bpm) {
        nextBpm = Math.max(40, Math.min(240, Math.round(sessionState.bpm)));
        mutated = true;
    }

    const nextScale = sessionState?.scale && sessionState.scale !== 'N/A' ? sessionState.scale : arrangement.scale;
    if (nextScale !== arrangement.scale) mutated = true;

    if (!mutated) {
        return { arrangement, changed: false, updatedClipIds: [], updatedLaneIds: [] };
    }

    const nextGroups = arrangement.groups.length > 0
        ? arrangement.groups.map((g, i) => (i === 0 ? { ...g, lanes: nextLanes } : g))
        : [{ ...baseGroup, lanes: nextLanes }];

    return {
        changed: true,
        updatedClipIds,
        updatedLaneIds: [...updatedLaneIds],
        arrangement: {
            ...arrangement,
            bpm: nextBpm,
            scale: nextScale,
            totalBars,
            loopStart,
            loopEnd,
            markers: nextMarkers,
            groups: nextGroups,
        },
    };
}

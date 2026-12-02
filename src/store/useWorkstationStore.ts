import { create } from 'zustand';
import type { InstrumentType } from '@/types/sonic';

export type OledTab = 'code' | 'mix' | 'arrange' | 'garden';

export type WorkstationKnobKey =
    | 'level'
    | 'filter'
    | 'resonance'
    | 'delay'
    | 'reverb'
    | 'room';

export type WorkstationKnobs = Record<WorkstationKnobKey, number>;

export type WorkstationStemFlags = Record<InstrumentType, boolean>;
export type WorkstationStemPatterns = Record<InstrumentType, string>;

export interface WorkstationTransportBridge {
    play: () => Promise<void>;
    stop: () => void;
    evaluateCode: (code: string) => Promise<void>;
    toggleRecord: () => Promise<void>;
    onBpmChange?: (bpm: number) => void;
    onPitchChange?: (pitchRatio: number) => void;
    onKnobChange?: (knob: WorkstationKnobKey, value: number) => void;
    onStemMuteChange?: (stem: InstrumentType, muted: boolean, allMuted: WorkstationStemFlags) => void;
    onStemSoloChange?: (stem: InstrumentType, solo: boolean, allSolo: WorkstationStemFlags) => void;
}

export const WORKSTATION_STEMS: readonly InstrumentType[] = [
    'drums',
    'bass',
    'melody',
    'voice',
    'fx',
] as const;

export const DEFAULT_WORKSTATION_KNOBS: WorkstationKnobs = {
    level: 0.78,
    filter: 0.88,
    resonance: 0.14,
    delay: 0.18,
    reverb: 0.24,
    room: 0.42,
};

export const DEFAULT_WORKSTATION_TRACKS: WorkstationStemPatterns = {
    drums: 's("bd ~ sd [~ bd], hh*8").gain(0.85)',
    bass: 'note("c2 ~ eb2 g1").s("sawtooth").lpf(680).gain(0.68)',
    melody: 'note("c4 eb4 g4 bb4").s("rhodes").room(0.4).gain(0.54)',
    voice: 'silence',
    fx: 'silence',
};

export const DEFAULT_WORKSTATION_CODE = `stack(
  s("bd ~ sd [~ bd], hh*8").gain(0.85),
  note("c2 ~ eb2 g1").s("sawtooth").lpf(680),
  note("c4 eb4 g4 bb4").s("rhodes").room(0.4)
)`;

export const WORKSTATION_KEYS = [
    'C minor',
    'D minor',
    'E minor',
    'F minor',
    'G minor',
    'A minor',
    'D dorian',
    'C major',
    'G major',
    'E phrygian',
] as const;

export const WORKSTATION_BAR_OPTIONS = [4, 8, 16, 32] as const;

export function clampUnit(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

export function clampBpm(bpm: number): number {
    if (!Number.isFinite(bpm)) return 90;
    return Math.round(Math.max(40, Math.min(240, bpm)));
}

export function clampPitchRatio(ratio: number): number {
    if (!Number.isFinite(ratio)) return 0;
    const clamped = Math.max(-0.08, Math.min(0.08, ratio));
    return Math.abs(clamped) < 0.004 ? 0 : Math.round(clamped * 1000) / 1000;
}

/** Logarithmic filter cutoff curve: 0 -> 80 Hz, 1 -> 18,000 Hz. */
export function knobToFilterHz(value: number): number {
    const t = clampUnit(value);
    const minHz = 80;
    const maxHz = 18000;
    return Math.round(minHz * Math.pow(maxHz / minHz, t));
}

/** Filter resonance Q curve: 0 -> 0.7 (smooth), 1 -> 16.0 (acid self-edge). */
export function knobToResonanceQ(value: number): number {
    const t = clampUnit(value);
    return Number((0.7 + Math.pow(t, 1.8) * 15.3).toFixed(2));
}

/** Master output gain multiplier: 0 -> 0.0, 0.78 -> ~1.0, 1.0 -> 1.25. */
export function knobToLevelGain(value: number): number {
    const t = clampUnit(value);
    return Number((Math.pow(t, 1.15) * 1.25).toFixed(3));
}

/** Delay wet send ratio: 0 -> 0, 1 -> 0.75. */
export function knobToDelaySend(value: number): number {
    return Number((clampUnit(value) * 0.75).toFixed(3));
}

/** Reverb wet mix ratio: 0 -> 0, 1 -> 0.85. */
export function knobToReverbSend(value: number): number {
    return Number((clampUnit(value) * 0.85).toFixed(3));
}

/** Room decay size: 0 -> 0.1, 1 -> 0.95. */
export function knobToRoomSize(value: number): number {
    return Number((0.1 + clampUnit(value) * 0.85).toFixed(3));
}

/** Effective BPM after applying the pitch fader (-8%..+8%). */
export function effectiveWorkstationBpm(bpm: number, pitchRatio: number): number {
    return Math.max(36, Math.min(260, bpm * (1 + clampPitchRatio(pitchRatio))));
}

/** Format active 5-stem tracks into a clean stack(...) preview for the OLED editor. */
export function formatWorkstationStack(tracks: Partial<WorkstationStemPatterns>): string {
    const entries = WORKSTATION_STEMS
        .map(stem => ({ stem, code: (tracks[stem] ?? '').trim() }))
        .filter(({ code }) => code.length > 0 && code !== 'silence' && code !== 's("~")');
    if (entries.length === 0) return DEFAULT_WORKSTATION_CODE;
    if (entries.length === 1) return entries[0].code;
    return `stack(\n${entries.map(({ code }) => `  ${code}`).join(',\n')}\n)`;
}

export interface WorkstationStoreState {
    code: string;
    tracks: WorkstationStemPatterns;
    bpm: number;
    musicalKey: string;
    bars: number;
    oledTab: OledTab;
    isCueing: boolean;
    isPlaying: boolean;
    isRecording: boolean;
    recordedBlobUrl: string | null;
    cpuLoad: number;
    knobs: WorkstationKnobs;
    pitchRatio: number;
    stemMuted: WorkstationStemFlags;
    stemSolo: WorkstationStemFlags;
    validationError: string | null;
    audioError: string | null;
    activeTakeId: string | null;
    activeTakeLabel: string;
    lastThought: string | null;
    lastNotice: string | null;
    transportBridge: WorkstationTransportBridge | null;

    // Actions (shared contract across Antigravity 3D, ZCode OLED, and DeepSeek AI)
    setOledTab: (tab: OledTab) => void;
    setCode: (code: string) => void;
    setTracks: (tracks: Partial<WorkstationStemPatterns>, syncCode?: boolean) => void;
    evaluateLiveCode: (code?: string) => Promise<void>;
    play: () => Promise<void>;
    stop: () => void;
    toggleRecord: () => Promise<void>;
    setBpm: (bpm: number) => void;
    setMusicalKey: (musicalKey: string) => void;
    setBars: (bars: number) => void;
    toggleStemMute: (stem: InstrumentType) => void;
    toggleStemSolo: (stem: InstrumentType) => void;
    setKnob: (knob: WorkstationKnobKey, value: number) => void;
    setPitchRatio: (ratio: number) => void;
    resetControls: () => void;
    setIsCueing: (cueing: boolean) => void;
    setIsPlaying: (playing: boolean) => void;
    setIsRecording: (recording: boolean) => void;
    setRecordedBlobUrl: (url: string | null) => void;
    setCpuLoad: (cpu: number) => void;
    setValidationError: (error: string | null) => void;
    setAudioError: (error: string | null) => void;
    applyGeneratedTake: (payload: {
        id?: string;
        label?: string;
        code: string;
        tracks?: Partial<WorkstationStemPatterns>;
        bpm?: number;
        musicalKey?: string;
        bars?: number;
        thought?: string | null;
        notice?: string | null;
    }) => void;
    registerTransportBridge: (bridge: WorkstationTransportBridge | null) => void;
}

const INITIAL_STEM_FLAGS: WorkstationStemFlags = {
    drums: false,
    bass: false,
    melody: false,
    voice: false,
    fx: false,
};

export const useWorkstationStore = create<WorkstationStoreState>((set, get) => ({
    code: DEFAULT_WORKSTATION_CODE,
    tracks: { ...DEFAULT_WORKSTATION_TRACKS },
    bpm: 90,
    musicalKey: 'C minor',
    bars: 16,
    oledTab: 'code',
    isCueing: false,
    isPlaying: false,
    isRecording: false,
    recordedBlobUrl: null,
    cpuLoad: 0.24,
    knobs: { ...DEFAULT_WORKSTATION_KNOBS },
    pitchRatio: 0,
    stemMuted: { ...INITIAL_STEM_FLAGS },
    stemSolo: { ...INITIAL_STEM_FLAGS },
    validationError: null,
    audioError: null,
    activeTakeId: null,
    activeTakeLabel: '90 BPM Boom-Bap Starter',
    lastThought: null,
    lastNotice: null,
    transportBridge: null,

    setOledTab: (oledTab) => set({ oledTab }),

    setCode: (code) => set({ code, validationError: null }),

    setTracks: (partial, syncCode = false) => set((state) => {
        const nextTracks: WorkstationStemPatterns = {
            ...state.tracks,
            ...Object.fromEntries(
                Object.entries(partial).filter(([, value]) => typeof value === 'string'),
            ),
        };
        return {
            tracks: nextTracks,
            code: syncCode ? formatWorkstationStack(nextTracks) : state.code,
        };
    }),

    evaluateLiveCode: async (overrideCode) => {
        const current = get();
        const nextCode = typeof overrideCode === 'string' ? overrideCode : current.code;
        if (typeof overrideCode === 'string' && overrideCode !== current.code) {
            set({ code: nextCode, validationError: null });
        }
        if (current.transportBridge) {
            await current.transportBridge.evaluateCode(nextCode);
        }
    },

    play: async () => {
        const bridge = get().transportBridge;
        set({ audioError: null });
        if (bridge) {
            await bridge.play();
        } else {
            set({ isPlaying: true });
        }
    },

    stop: () => {
        const bridge = get().transportBridge;
        if (bridge) {
            bridge.stop();
        }
        set({ isPlaying: false, isCueing: false });
    },

    toggleRecord: async () => {
        const bridge = get().transportBridge;
        if (bridge) {
            await bridge.toggleRecord();
        } else {
            set((state) => ({ isRecording: !state.isRecording }));
        }
    },

    setBpm: (bpm) => {
        const clamped = clampBpm(bpm);
        set({ bpm: clamped });
        get().transportBridge?.onBpmChange?.(clamped);
    },

    setMusicalKey: (musicalKey) => {
        const trimmed = musicalKey.trim();
        if (!trimmed) return;
        set({ musicalKey: trimmed });
    },

    setBars: (bars) => {
        const allowed = Number.isFinite(bars) ? Math.max(4, Math.min(32, Math.round(bars))) : 16;
        set({ bars: allowed });
    },

    toggleStemMute: (stem) => {
        const state = get();
        const nextMuted: WorkstationStemFlags = {
            ...state.stemMuted,
            [stem]: !state.stemMuted[stem],
        };
        set({ stemMuted: nextMuted });
        state.transportBridge?.onStemMuteChange?.(stem, nextMuted[stem], nextMuted);
    },

    toggleStemSolo: (stem) => {
        const state = get();
        const nextSolo: WorkstationStemFlags = {
            ...state.stemSolo,
            [stem]: !state.stemSolo[stem],
        };
        set({ stemSolo: nextSolo });
        state.transportBridge?.onStemSoloChange?.(stem, nextSolo[stem], nextSolo);
    },

    setKnob: (knob, value) => {
        const nextValue = clampUnit(value);
        set((state) => ({
            knobs: {
                ...state.knobs,
                [knob]: nextValue,
            },
        }));
        get().transportBridge?.onKnobChange?.(knob, nextValue);
    },

    setPitchRatio: (ratio) => {
        const nextRatio = clampPitchRatio(ratio);
        set({ pitchRatio: nextRatio });
        get().transportBridge?.onPitchChange?.(nextRatio);
    },

    resetControls: () => {
        const bridge = get().transportBridge;
        const resetKnobs = { ...DEFAULT_WORKSTATION_KNOBS };
        const resetMuted = { ...INITIAL_STEM_FLAGS };
        const resetSolo = { ...INITIAL_STEM_FLAGS };
        set({
            knobs: resetKnobs,
            pitchRatio: 0,
            stemMuted: resetMuted,
            stemSolo: resetSolo,
            validationError: null,
            audioError: null,
        });
        if (bridge) {
            bridge.onPitchChange?.(0);
            for (const key of Object.keys(resetKnobs) as WorkstationKnobKey[]) {
                bridge.onKnobChange?.(key, resetKnobs[key]);
            }
            for (const stem of WORKSTATION_STEMS) {
                bridge.onStemMuteChange?.(stem, false, resetMuted);
                bridge.onStemSoloChange?.(stem, false, resetSolo);
            }
        }
    },

    setIsCueing: (isCueing) => set({ isCueing }),
    setIsPlaying: (isPlaying) => set({ isPlaying }),
    setIsRecording: (isRecording) => set({ isRecording }),
    setRecordedBlobUrl: (recordedBlobUrl) => set((state) => {
        if (state.recordedBlobUrl && state.recordedBlobUrl !== recordedBlobUrl && typeof URL !== 'undefined') {
            try { URL.revokeObjectURL(state.recordedBlobUrl); } catch { /* ignore stale object url */ }
        }
        return { recordedBlobUrl };
    }),
    setCpuLoad: (cpuLoad) => set({
        cpuLoad: !Number.isFinite(cpuLoad)
            ? 0.24
            : Math.max(0, Math.min(1, cpuLoad > 1 ? cpuLoad / 100 : cpuLoad)),
    }),
    setValidationError: (validationError) => set({ validationError }),
    setAudioError: (audioError) => set({ audioError }),

    applyGeneratedTake: (payload) => set((state) => {
        const nextTracks = Object.fromEntries(
            WORKSTATION_STEMS.map(stem => [stem, payload.tracks?.[stem] ?? 'silence']),
        ) as WorkstationStemPatterns;
        const nextBpm = typeof payload.bpm === 'number' ? clampBpm(payload.bpm) : state.bpm;
        const nextBars = typeof payload.bars === 'number' ? Math.max(4, Math.min(32, Math.round(payload.bars))) : state.bars;
        return {
            activeTakeId: payload.id ?? state.activeTakeId,
            activeTakeLabel: payload.label ?? state.activeTakeLabel,
            code: payload.code.trim() || formatWorkstationStack(nextTracks),
            tracks: nextTracks,
            bpm: nextBpm,
            musicalKey: payload.musicalKey?.trim() || state.musicalKey,
            bars: nextBars,
            lastThought: payload.thought !== undefined ? payload.thought : state.lastThought,
            lastNotice: payload.notice !== undefined ? payload.notice : state.lastNotice,
            validationError: null,
            audioError: null,
        };
    }),

    registerTransportBridge: (transportBridge) => set({ transportBridge }),
}));

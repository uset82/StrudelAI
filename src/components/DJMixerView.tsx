'use client';

import '../styles/dj-hardware-tokens.css';
import '../styles/optical-key.css';
import './instruments.css';

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, ChevronsLeft, ChevronsRight, Crosshair, Disc3, Gauge, ListMusic, Pause, Play, Radio, RotateCcw, SlidersHorizontal, Sparkles, Zap } from 'lucide-react';
import { AudioDeck, type DeckLoop } from '@/lib/dj/audio-deck';
import { TurntableScratchController } from '@/lib/dj/turntableScratchEngine';
import { createDjDeckFxChain, type DjDeckFxChain } from '@/lib/dj/deckFxChain';
import { openDjTabAudioStream, supportsDjTabAudioCapture, type DjTabAudioSession } from '@/lib/dj/tabAudioCapture';
import { djFilterSweep, renderDjPreviewWav, type DjPreListenResult, type DjSmartTransitionStyle } from '@/lib/dj/preListenRender';
import { createDjSplitCueRouter } from '@/lib/dj/splitCueOutput';
import { DJ_GRID_MAX_BPM, DJ_GRID_MIN_BPM, keepBeat, nearestBeat, parseDjBeatgrid, planDjPhaseAlignment, type DjBeatgrid } from '@/lib/dj/beatgrid';
import demoTracks from '@/lib/dj/demo-tracks.json';
import { getDjDownload } from '@/lib/dj/downloadCatalog';
import { DJ_FILE_ACCEPT, DJ_FILE_DECODE_SAMPLE_RATE, djPcmBytes, djWaveformPeaks, hasDjAudioFileSignature, validateDjDecodedAudio, validateDjLocalFile, type DjFileOrigin } from '@/lib/dj/media';
import { attachDjPcmMeter } from '@/lib/dj/pcm-meter';
import { SILENCE_FLOOR_DBFS } from '@/lib/audio/pcmMeasurement';
import { syncUnlockAudioContextWithPromise } from '@/lib/audio/mobileAudioUnlock';
import {
    AUDIO_RESUME_TIMEOUT_MS,
    classifyPlaybackSignal,
    detectHostAudioContext,
    readUserActivationState,
    recordAudioStartupDiagnostic,
    resumeAudioContextBounded,
    updateAudioStartupDiagnostic,
    type AudioStartupDiagnostic,
} from '@/lib/audio/audioStartupDiagnostics';
import type { DjMixCueEvent } from '@/lib/dj/mixRecording';
import {
    getTransitionInvalidationReason,
    type DjCancelledTransitionRecovery,
    type DjTransitionEditAction,
    type DjTransitionMixSnapshot,
} from '@/lib/dj/transitionRecovery';
import { DJPlatterWheel } from './DJPlatterWheel';
import { useDJFaderDrag, useDJKnobDrag } from './useDJControlDrag';
import { DJRecordingPanel, type DjRecordingEventSink } from './DJRecordingPanel';
import { DJBeatSuggestion } from './DJBeatSuggestion';
import { DJCuePanel, type DjCuePreviewHandle } from './DJCuePanel';
import { DJDownloadCatalog } from './DJDownloadCatalog';
import { DJTransitionPanel } from './DJTransitionPanel';
import { DJSetDraftPanel, type DJSetProposal } from './DJSetDraftPanel';
import { DJDeckEditReview, type DeckReview } from './DJDeckEditReview';
import { buildDjDeckEditPlan, previewDjDeckEdits, type DjDeckEditState } from '@/lib/studio/djDeckEditPlan';
import { buildDjSourceLoopPlan, validateDjLoopDuration, type DjSourceLoopPlan } from '@/lib/studio/djSourceLoopPlan';
import { acquireDjStrudelRouting, DJ_STRUDEL_ORBITS } from '@/lib/dj/strudelRouting';
import { TRACK_LIBRARY } from '@/lib/dj/patternLibrary';
import { createDjDeckSampler, createDjSamplerBank, DJ_SAMPLER_LABELS } from '@/lib/dj/sampler';
import { cancelDjTransition, djTransitionGains, getDjTransitionFraction, planDjTransition, scheduleDjTransition, type DjTransitionIntent, type DjTransitionPlan } from '@/lib/dj/transition';
import type { CrateManifestV1, DeckStemControlState, DjDeckId, DjStemId, DjTransitionBarsV4, DjTransitionStyleV4, DeckPlaybackMode, HybridDeckSnapshot, HybridDjEnginePort, HybridMasterSnapshot, HearingV3Summary } from '@/lib/dj/dj4Contracts';
import { DJ_STEM_IDS } from '@/lib/dj/dj4Contracts';
import type { DjDeckView } from '@/lib/studio/browser-dj-session';
import type { StudioDjSetPlan } from '@/lib/studio/djSetPlan';
import { DEFAULT_DJ_SET, type DjLocalActions } from '@/lib/studio/djChat';
import turntableStyles from './DJTurntable.module.css';
import padStyles from './DJPerformancePads.module.css';
import './djPerformanceMixer.css';
import './djHardwareKeys.css';
import { GROW } from '@/lib/studio/growThemeTokens';
import { DjStemStrip } from './dj/DjStemStrip';
import { DjCrateBrowserPanel } from './dj/DjCrateBrowserPanel';
import { DjKeyLockBadge } from './dj/DjKeyLockBadge';
import { DjHybridMasterHud } from './dj/DjHybridMasterHud';
import { DjFohEarsHud } from './dj/DjFohEarsHud';

type DeckId = 'A' | 'B';
type PadMode = 'hotcue' | 'loop' | 'fx' | 'sampler';
type PadFx = 'reverb' | 'echo' | 'roll' | 'filter';

type StrudelEngineModule = typeof import('@/lib/strudel/engine');

let strudelEnginePromise: Promise<StrudelEngineModule> | null = null;

function loadStrudelEngine() {
    strudelEnginePromise ??= import('@/lib/strudel/engine');
    return strudelEnginePromise;
}

const PAD_FX_ORDER: PadFx[] = ['reverb', 'echo', 'roll', 'filter'];
const PAD_FX_LABEL: Record<PadFx, string> = {
    reverb: 'RV',
    echo: 'DL',
    roll: 'RL',
    filter: 'FX',
};

function nextPadFx(current: PadFx): PadFx {
    const idx = PAD_FX_ORDER.indexOf(current);
    return PAD_FX_ORDER[(idx + 1) % PAD_FX_ORDER.length];
}

type SyntheticLibraryItem = { kind: 'synthetic'; id: string; name: string; bpm: number; pattern: string };
type UploadedLibraryItem = {
    kind: 'uploaded';
    id: string;
    name: string;
    bpm: number | null;
    downbeatSec: number | null;
    gridSource?: 'verified-demo' | 'artist-tempo' | 'user-grid';
    bpmSource?: 'declared' | 'measured' | 'user';
    audioBuffer: AudioBuffer;
    waveform: number[];
    origin: DjFileOrigin;
};
type LibraryItem = SyntheticLibraryItem | UploadedLibraryItem;
type DeckSource = { kind: 'synthetic'; index: number } | { kind: 'uploaded'; id: string };
type QueuedDeckLoad = { source: DeckSource; label: string };
type BrowseGridInfo = DjBeatgrid & Pick<UploadedLibraryItem, 'id' | 'gridSource' | 'audioBuffer'>;

const SYNTH_LIBRARY: SyntheticLibraryItem[] = TRACK_LIBRARY.map((t, idx) => ({
    kind: 'synthetic',
    id: `synth_${idx}`,
    name: t.name,
    bpm: t.bpm,
    pattern: t.pattern,
}));

type DjChannel = {
    input: GainNode;
    fxChain: DjDeckFxChain;
    postMix: GainNode;
    crossMix: GainNode;
    deck: AudioDeck;
    sampler: ReturnType<typeof createDjDeckSampler>;
    meter: ReturnType<typeof attachDjPcmMeter>;
};

type DjAudio = {
    ctx: AudioContext;
    master: GainNode;
    splitCue: ReturnType<typeof createDjSplitCueRouter>;
    masterMeter: ReturnType<typeof attachDjPcmMeter>;
    deckA: DjChannel;
    deckB: DjChannel;
    releasePatternRouting?: () => void;
};

const INITIAL_PCM_LEVEL = { a: SILENCE_FLOOR_DBFS, b: SILENCE_FLOOR_DBFS, master: SILENCE_FLOOR_DBFS };

const PAD_LOOP_BEATS = [1, 2, 4, 8] as const;
const JUMP_BEATS = [1, 2, 4, 8, 16, 32] as const;
interface BeatJump { ready: boolean; snap: boolean; beats: number; onSnap: () => void; onBeats: (beats: number) => void; onJump: (beats: number) => void }

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const clampIndex = (i: number, length: number) => Math.max(0, Math.min(i, Math.max(0, length - 1)));

function makeId(prefix: string) {
    try {
        if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
            return `${prefix}_${(crypto as Crypto).randomUUID()}`;
        }
    } catch { /* ignore */ }
    return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function stripGain(src: string) {
    // Preserve per-voice gains inside stack(...), but remove a trailing gain(...) so we can apply deck gain consistently.
    return src.replace(/\.gain\([^)]+\)\s*$/g, '').trim();
}

function buildDeckExpr(base: string, opts: {
    gain: number;
    speed: number;
}) {
    let expr = stripGain(base);

    if (Math.abs(opts.speed - 1) > 0.01) {
        // Use .fast() to change pattern tempo (DJ pitch/tempo). This keeps the global scheduler BPM locked.
        expr = `(${expr}).fast(${opts.speed.toFixed(3)})`;
    }

    expr = `(${expr}).gain(${opts.gain.toFixed(3)})`;
    return expr;
}

interface DJMixerViewProps {
    bpm?: number;
    active?: boolean;
    ownsClock?: boolean;
    hybridEngine?: HybridDjEnginePort | null;
    fohEars?: () => HearingV3Summary | null;
    crate?: CrateManifestV1 | null;
    transitionProposal?: { id: string; intent: DjTransitionIntent } | null;
    djSetProposal?: DJSetProposal | null;
    onDismissDjSet?: (id: string) => void;
    actionsRef?: React.Ref<DjLocalActions>;
    onDjNotice?: (message: string) => void;
    onTransitionEnd?: (reason: 'completed' | 'manual_override' | 'stopped' | 'revoked') => void;
}

const DJ_HEADROOM_GAIN = 10 ** (-3 / 20);

async function readShippedDjTrack(track: typeof demoTracks[number], signal: AbortSignal) {
    const url = new URL(track.path, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/dj-demo/') || url.search || url.hash) {
        throw new Error('Invalid bundled audio origin.');
    }
    const response = await fetch(url, { signal, redirect: 'error', credentials: 'same-origin' });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > track.bytes) {
        throw new Error('Demo recording is unavailable.');
    }
    const reader = response.body.getReader();
    const bytes = new Uint8Array(track.bytes);
    let offset = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            signal.throwIfAborted();
            if (offset + value.byteLength > bytes.byteLength) throw new Error('Invalid bundled audio length.');
            bytes.set(value, offset);
            offset += value.byteLength;
        }
    } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
    if (offset !== bytes.byteLength || !hasDjAudioFileSignature(bytes.subarray(0, 12))) {
        throw new Error('Demo recording is unavailable.');
    }
    const fingerprint = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const digest = Array.from(fingerprint, value => value.toString(16).padStart(2, '0')).join('');
    if (digest !== track.sha256) throw new Error('Demo recording failed its integrity check.');
    signal.throwIfAborted();
    return bytes.buffer;
}

async function decodeDemo(demo: typeof demoTracks[number], request: AbortSignal, libraryBytes: number): Promise<UploadedLibraryItem> {
    const bytes = await readShippedDjTrack(demo, request);
    const audioBuffer = await new OfflineAudioContext(1, 1, DJ_FILE_DECODE_SAMPLE_RATE).decodeAudioData(bytes);
    request.throwIfAborted();
    const problem = validateDjDecodedAudio(audioBuffer, libraryBytes);
    if (problem) throw new Error(problem);
    const meta = demo as typeof demoTracks[number] & { downbeatSec?: number; gridVerified?: boolean };
    const downbeatSec = typeof meta.downbeatSec === 'number' && Number.isFinite(meta.downbeatSec) && meta.downbeatSec >= 0 && meta.downbeatSec < audioBuffer.duration
        ? meta.downbeatSec
        : null;
    const gridSource: UploadedLibraryItem['gridSource'] = meta.gridVerified && downbeatSec !== null ? 'verified-demo' : 'artist-tempo';
    return {
        kind: 'uploaded', id: demo.id, name: demo.title, bpm: demo.bpm, bpmSource: 'declared', downbeatSec,
        gridSource, audioBuffer, waveform: djWaveformPeaks(audioBuffer),
        origin: { kind: 'cc0-demo', artist: demo.artist, sourcePage: demo.sourcePage, license: 'CC0-1.0' },
    };
}

export function DJMixerView({ bpm = 120, active = true, ownsClock = false, hybridEngine, fohEars, crate, transitionProposal, djSetProposal, onDismissDjSet, actionsRef, onDjNotice, onTransitionEnd }: DJMixerViewProps) {
    const [phonePanel, setPhonePanel] = useState<'A' | 'mix' | 'B'>('A');
    const cuePlayback = useRef<DjCuePreviewHandle>(null);
    const djLayerId = `dj-${useId()}`;
    const [beatMatchStatus, setBeatMatchStatus] = useState<string | null>(null);

    const [crossfader, setCrossfader] = useState(0);
    const crossfaderRef = useRef(0);
    const transitionRef = useRef<DjTransitionPlan | null>(null);
    const [transition, setTransition] = useState<DjTransitionPlan | null>(null);
    const [transitionStatus, setTransitionStatus] = useState('');
    const [approvedSetPlan, setApprovedSetPlan] = useState<StudioDjSetPlan | null>(null);
    const [cuedFollower, setCuedFollower] = useState<DeckId | null>(null);
    const armedFollower = useRef<{ deck: DeckId; assetId: string; scheduledAt: number; cueSec: number; startedLogged: boolean } | null>(null);
    const recorderSinkRef = useRef<DjRecordingEventSink | null>(null);
    const handleRecorderSink = useCallback((sink: DjRecordingEventSink | null) => {
        recorderSinkRef.current = sink;
    }, []);
    const markCueEvent = useCallback((event: DjMixCueEvent, atAudioTime?: number) => {
        recorderSinkRef.current?.mark(event, atAudioTime);
    }, []);
    const activeTransitionStyleRef = useRef<DjSmartTransitionStyle>('smooth_blend');
    const activeTransitionFromRef = useRef<DeckId>('A');
    const transitionSnapshotRef = useRef<DjTransitionMixSnapshot | null>(null);
    const [cancelledRecovery, setCancelledRecovery] = useState<DjCancelledTransitionRecovery | null>(null);
    const [djAudioDiagnostic, setDjAudioDiagnostic] = useState<AudioStartupDiagnostic | null>(null);
    const queuedLoadsRef = useRef<Record<DeckId, QueuedDeckLoad | null>>({ A: null, B: null });
    const [queuedLoads, setQueuedLoads] = useState<Record<DeckId, QueuedDeckLoad | null>>({ A: null, B: null });
    const pendingAssignQueuedRef = useRef<((deck: DeckId, source: DeckSource) => void) | null>(null);
    const chatPreview = useRef<{ intent: DjTransitionIntent; stamp: string } | null>(null);
    const [loadedSetPhrase, setLoadedSetPhrase] = useState<{ id: string; intent: DjTransitionIntent; previousChatId: string | undefined } | null>(null);

    const [deckAPlaying, setDeckAPlaying] = useState(false);
    const [deckBPlaying, setDeckBPlaying] = useState(false);

    const [deckAVolume, setDeckAVolume] = useState(0.8);
    const [deckBVolume, setDeckBVolume] = useState(0.8);
    const [deckAFader, setDeckAFader] = useState(1);
    const [deckBFader, setDeckBFader] = useState(1);
    const [masterVolume, setMasterVolume] = useState(1);
    const [masterPitch, setMasterPitch] = useState(0.5);
    const [browseIndex, setBrowseIndex] = useState(0);
    const [uploadedTracks, setUploadedTracks] = useState<UploadedLibraryItem[]>([]);
    const [canMixLocal, setCanMixLocal] = useState(false);
    const [nextDownloadCreditId, setNextDownloadCreditId] = useState('');
    const [mediaBusy, setMediaBusy] = useState(false);
    const [mediaStatus, setMediaStatus] = useState<{ message: string; error?: boolean } | null>(null);
    const [djAudioVersion, setDjAudioVersion] = useState(0);
    const [pcmLevel, setPcmLevel] = useState(INITIAL_PCM_LEVEL);
    const recordingLock = useRef(false);
    const [recordingActive, setRecordingActive] = useState(false);
    const demoLoadRequest = useRef<AbortController | null>(null);
    const cancelPendingDemo = useCallback((message: string) => {
        const request = demoLoadRequest.current;
        if (!request || request.signal.aborted) return;
        request.abort();
        setMediaStatus({ message });
    }, []);

    const lockDeckSources = useCallback((locked: boolean) => {
        if (locked) cancelPendingDemo('Set load cancelled because recording started. Your decks are unchanged.');
        recordingLock.current = locked;
        setRecordingActive(locked);
        if (!locked) {
            const pending = queuedLoadsRef.current;
            const appliedDecks: string[] = [];
            for (const deck of ['A', 'B'] as const) {
                const entry = pending[deck];
                if (!entry) continue;
                queuedLoadsRef.current = { ...queuedLoadsRef.current, [deck]: null };
                pendingAssignQueuedRef.current?.(deck, entry.source);
                appliedDecks.push(`Deck ${deck} (${entry.label})`);
            }
            if (appliedDecks.length > 0) {
                setQueuedLoads({ A: null, B: null });
                setMediaStatus({ message: `Recording finished. Loaded queued source: ${appliedDecks.join(', ')}.` });
            }
        }
    }, [cancelPendingDemo]);

    const [deckASource, setDeckASource] = useState<DeckSource>({ kind: 'synthetic', index: 0 });
    const [deckBSource, setDeckBSource] = useState<DeckSource>({ kind: 'synthetic', index: 1 });

    const [deckASpeed, setDeckASpeed] = useState(1);
    const [deckBSpeed, setDeckBSpeed] = useState(1);

    const [deckAEqLow, setDeckAEqLow] = useState(0.5);
    const [deckAEqMid, setDeckAEqMid] = useState(0.5);
    const [deckAEqHigh, setDeckAEqHigh] = useState(0.5);
    const [deckBEqLow, setDeckBEqLow] = useState(0.5);
    const [deckBEqMid, setDeckBEqMid] = useState(0.5);
    const [deckBEqHigh, setDeckBEqHigh] = useState(0.5);

    const [deckAFilter, setDeckAFilter] = useState(0.5);
    const [deckBFilter, setDeckBFilter] = useState(0.5);

    const [killLowA, setKillLowA] = useState(false);
    const [killMidA, setKillMidA] = useState(false);
    const [killHighA, setKillHighA] = useState(false);
    const [killLowB, setKillLowB] = useState(false);
    const [killMidB, setKillMidB] = useState(false);
    const [killHighB, setKillHighB] = useState(false);

    const [echoA, setEchoA] = useState(0);
    const [reverbA, setReverbA] = useState(0);
    const [flangerA, setFlangerA] = useState(0);
    const [rollA, setRollA] = useState(false);

    const [echoB, setEchoB] = useState(0);
    const [reverbB, setReverbB] = useState(0);
    const [flangerB, setFlangerB] = useState(0);
    const [rollB, setRollB] = useState(false);

    const [jogBendA, setJogBendA] = useState(0);
    const [jogBendB, setJogBendB] = useState(0);

    const [transitionStyle, setTransitionStyle] = useState<DjSmartTransitionStyle>('smooth_blend');
    const smartFadeRafRef = useRef<number | null>(null);
    const styleTimerIdsRef = useRef<number[]>([]);

    const [tabSupported, setTabSupported] = useState(false);
    const tabSessionARef = useRef<DjTabAudioSession | null>(null);
    const tabSessionBRef = useRef<DjTabAudioSession | null>(null);
    const [tabLabelA, setTabLabelA] = useState<string | null>(null);
    const [tabLabelB, setTabLabelB] = useState<string | null>(null);

    const [deckPlayhead, setDeckPlayhead] = useState({ posA: 0, durA: 0, posB: 0, durB: 0 });

    const [reverbExitA, setReverbExitA] = useState(false);
    const [reverbExitB, setReverbExitB] = useState(false);



    const [padModeA, setPadModeA] = useState<PadMode>('sampler');
    const [padModeB, setPadModeB] = useState<PadMode>('sampler');
    const [shiftA, setShiftA] = useState(false);
    const [shiftB, setShiftB] = useState(false);
    const [tempoSyncA, setTempoSyncA] = useState(false);
    const [tempoSyncB, setTempoSyncB] = useState(false);
    const [pitchPlayCentsA, setPitchPlayCentsA] = useState(0);
    const [pitchPlayCentsB, setPitchPlayCentsB] = useState(0);
    const [hotcuesA, setHotcuesA] = useState<Array<number | null>>([null, null, null, null]);
    const [hotcuesB, setHotcuesB] = useState<Array<number | null>>([null, null, null, null]);
    /** Hot cues are set on the beat, and jumps keep the count. */
    const [snap, setSnap] = useState<Record<DeckId, boolean>>({ A: true, B: true });
    const [jumpBeats, setJumpBeats] = useState<Record<DeckId, number>>({ A: 4, B: 4 });
    const [editReview, setEditReview] = useState<DeckReview | null>(null);
    const sourceGeneration = useRef(0);
    const [sourceReview, setSourceReview] = useState<{ plan: DjSourceLoopPlan; stamp: string; generation: number; title: string } | null>(null);
    const [sourceJson, setSourceJson] = useState(''), [sourceNotice, setSourceNotice] = useState('');
    const loopsRef = useRef<Record<DeckId, DeckLoop | null>>({ A: null, B: null });
    const [loops, setLoops] = useState(loopsRef.current);
    const rememberLoop = useCallback((deck: DeckId, loop: DeckLoop | null) => {
        loopsRef.current = { ...loopsRef.current, [deck]: loop }; setLoops(loopsRef.current);
    }, []);
    const [loopPadA, setLoopPadA] = useState<number | null>(null);
    const [loopPadB, setLoopPadB] = useState<number | null>(null);
    const [samplerPadsA, setSamplerPadsA] = useState<boolean[]>([false, false, false, false]);
    const [samplerPadsB, setSamplerPadsB] = useState<boolean[]>([false, false, false, false]);
    const samplerGeneration = useRef<Record<DeckId, number>>({ A: 0, B: 0 });
    const heldLoops = useRef<Record<DeckId, { index: number; previous: DeckLoop | null } | null>>({ A: null, B: null });
    const [fxPadsA, setFxPadsA] = useState<boolean[]>([false, false, false, false]);
    const [fxPadsB, setFxPadsB] = useState<boolean[]>([false, false, false, false]);
    const [padFxAssignA, setPadFxAssignA] = useState<PadFx[]>(['reverb', 'echo', 'roll', 'filter']);
    const [padFxAssignB, setPadFxAssignB] = useState<PadFx[]>(['reverb', 'echo', 'roll', 'filter']);
    const [cueDeck, setCueDeck] = useState<DeckId | null>(null);
    const pendingEvalRef = useRef<number | null>(null);
    const desiredCodeRef = useRef<string>('');
    const appliedCodeRef = useRef<string>('');
    const applySeqRef = useRef(0);
    const audioInitPromiseRef = useRef<Promise<void> | null>(null);
    const importAudioRef = useRef<HTMLInputElement | null>(null);
    const mediaRequest = useRef<AbortController | null>(null);
    const importBeatgridRef = useRef<HTMLInputElement | null>(null);
    const djAudioRef = useRef<DjAudio | null>(null);
    const djAudioInitPromiseRef = useRef<Promise<DjAudio> | null>(null);
    const loadedUploadARef = useRef<string | null>(null);
    const loadedUploadBRef = useRef<string | null>(null);
    const mixerMounted = useRef(true);
    const localUnlock = useRef(false);

    const setFaderPosition = useCallback((position: number) => {
        crossfaderRef.current = position;
        setCrossfader(position);
    }, []);

    const clearStyleTimers = useCallback(() => {
        for (const id of styleTimerIdsRef.current) {
            window.clearTimeout(id);
        }
        styleTimerIdsRef.current = [];
        if (smartFadeRafRef.current !== null) {
            cancelAnimationFrame(smartFadeRafRef.current);
            smartFadeRafRef.current = null;
        }
    }, []);

    const captureMixSnapshot = useCallback((): DjTransitionMixSnapshot => ({
        crossfader: crossfaderRef.current,
        deckAFader,
        deckBFader,
        deckAEqLow,
        deckAEqMid,
        deckAEqHigh,
        deckBEqLow,
        deckBEqMid,
        deckBEqHigh,
        killLowA,
        killMidA,
        killHighA,
        killLowB,
        killMidB,
        killHighB,
        deckAFilter,
        deckBFilter,
        echoA,
        reverbA,
        echoB,
        reverbB,
    }), [
        deckAFader, deckBFader,
        deckAEqLow, deckAEqMid, deckAEqHigh,
        deckBEqLow, deckBEqMid, deckBEqHigh,
        killLowA, killMidA, killHighA,
        killLowB, killMidB, killHighB,
        deckAFilter, deckBFilter,
        echoA, reverbA, echoB, reverbB,
    ]);

    const cancelTransition = useCallback((reason = 'Transition cancelled. The mixer holds the current crossfader position.', end: 'manual_override' | 'stopped' | 'revoked' = 'manual_override') => {
        chatPreview.current = null;
        const hadSmartRaf = smartFadeRafRef.current !== null;
        clearStyleTimers();
        const plan = transitionRef.current;
        const activeStyle = activeTransitionStyleRef.current;
        const activeFrom = activeTransitionFromRef.current;
        const snapshot = transitionSnapshotRef.current;
        if (!plan) {
            if (hadSmartRaf) {
                transitionSnapshotRef.current = null;
                markCueEvent({ type: 'transition_cancelled', deck: activeFrom, style: activeStyle, reason });
                if (snapshot && end === 'manual_override') {
                    setCancelledRecovery({ reason, style: activeStyle, from: activeFrom, snapshot, cancelledAtMs: Date.now() });
                } else {
                    setCancelledRecovery(null);
                }
                setTransitionStatus(reason);
                onDjNotice?.(reason);
                onTransitionEnd?.(end);
            }
            return;
        }
        transitionRef.current = null;
        transitionSnapshotRef.current = null;
        const audio = djAudioRef.current;
        if (audio) {
            if (armedFollower.current && audio.ctx.currentTime < plan.when) {
                const a = armedFollower.current.deck === 'A';
                (a ? audio.deckA : audio.deckB).deck.pause();
                (a ? setDeckAPlaying : setDeckBPlaying)(false);
            }
            const position = cancelDjTransition(plan, audio.deckA.crossMix.gain, audio.deckB.crossMix.gain, audio.ctx.currentTime);
            setFaderPosition(position * 2 - 1);
        }
        setTransition(null);
        armedFollower.current = null;
        markCueEvent({ type: 'transition_cancelled', deck: plan.intent.from, style: activeStyle, bars: plan.intent.bars, reason });
        if (snapshot && end === 'manual_override') {
            setCancelledRecovery({ reason, style: activeStyle, from: plan.intent.from, snapshot, cancelledAtMs: Date.now() });
        } else {
            setCancelledRecovery(null);
        }
        setTransitionStatus(reason);
        onDjNotice?.(reason);
        onTransitionEnd?.(end);
    }, [clearStyleTimers, markCueEvent, onDjNotice, onTransitionEnd, setFaderPosition]);

    const holdCancelledMix = useCallback(() => {
        if (!cancelledRecovery) return;
        markCueEvent({ type: 'transition_recovery', deck: cancelledRecovery.from, style: cancelledRecovery.style, recovery: 'hold' });
        setCancelledRecovery(null);
        setTransitionStatus('Holding current mix settings after transition cancellation.');
    }, [cancelledRecovery, markCueEvent]);

    const restorePreTransitionMix = useCallback(() => {
        if (!cancelledRecovery) return;
        const { snapshot, from, style } = cancelledRecovery;
        setFaderPosition(snapshot.crossfader);
        setDeckAFader(snapshot.deckAFader);
        setDeckBFader(snapshot.deckBFader);
        setDeckAEqLow(snapshot.deckAEqLow);
        setDeckAEqMid(snapshot.deckAEqMid);
        setDeckAEqHigh(snapshot.deckAEqHigh);
        setDeckBEqLow(snapshot.deckBEqLow);
        setDeckBEqMid(snapshot.deckBEqMid);
        setDeckBEqHigh(snapshot.deckBEqHigh);
        setKillLowA(snapshot.killLowA);
        setKillMidA(snapshot.killMidA);
        setKillHighA(snapshot.killHighA);
        setKillLowB(snapshot.killLowB);
        setKillMidB(snapshot.killMidB);
        setKillHighB(snapshot.killHighB);
        setDeckAFilter(snapshot.deckAFilter);
        setDeckBFilter(snapshot.deckBFilter);
        setEchoA(snapshot.echoA);
        setReverbA(snapshot.reverbA);
        setEchoB(snapshot.echoB);
        setReverbB(snapshot.reverbB);
        markCueEvent({ type: 'transition_recovery', deck: from, style, recovery: 'restore' });
        setCancelledRecovery(null);
        setTransitionStatus('Restored pre-transition mix settings (crossfader, EQ, kills, filters, and FX).');
    }, [cancelledRecovery, markCueEvent, setFaderPosition]);

    const maybeInvalidateTransition = useCallback((action: DjTransitionEditAction): boolean => {
        if (!transitionRef.current && smartFadeRafRef.current === null) return false;
        const reason = getTransitionInvalidationReason(action, activeTransitionStyleRef.current, activeTransitionFromRef.current);
        if (!reason) return false;
        cancelTransition(reason, 'manual_override');
        return true;
    }, [cancelTransition]);

    const moveCrossfader = useCallback((position: number) => {
        maybeInvalidateTransition({ kind: 'crossfader' });
        setFaderPosition(clamp(position, -1, 1));
    }, [maybeInvalidateTransition, setFaderPosition]);

    useEffect(() => {
        setTabSupported(supportsDjTabAudioCapture());
    }, []);

    useEffect(() => {
        mixerMounted.current = true;
        return () => {
            mixerMounted.current = false;
            clearStyleTimers();
            tabSessionARef.current?.stop();
            tabSessionBRef.current?.stop();
            tabSessionARef.current = null;
            tabSessionBRef.current = null;
            mediaRequest.current?.abort();
            mediaRequest.current = null;
            demoLoadRequest.current = null;
            const audio = djAudioRef.current;
            if (!audio) return;
            audio.releasePatternRouting?.();
            if (appliedCodeRef.current && appliedCodeRef.current !== 'silence') {
                void loadStrudelEngine().then(({ updateAudioLayer }) => updateAudioLayer(djLayerId, 'silence')).catch(() => {});
            }
            audio.deckA.deck.dispose();
            audio.deckB.deck.dispose();
            audio.deckA.sampler.dispose();
            audio.deckB.sampler.dispose();
            audio.deckA.fxChain.dispose();
            audio.deckB.fxChain.dispose();
            audio.deckA.meter.disconnect();
            audio.deckB.meter.disconnect();
            audio.masterMeter.disconnect();
            audio.deckA.postMix.disconnect();
            audio.deckB.postMix.disconnect();
            audio.deckA.crossMix.disconnect();
            audio.deckB.crossMix.disconnect();
            audio.splitCue.dispose();
            audio.master.disconnect();
            djAudioRef.current = null;
        };
    }, [clearStyleTimers, djLayerId]);

    const deckItemsRef = useRef<{ A: LibraryItem; B: LibraryItem }>({
        A: SYNTH_LIBRARY[0],
        B: SYNTH_LIBRARY[Math.min(1, SYNTH_LIBRARY.length - 1)],
    });
    const mixerGainStateRef = useRef({
        masterVolume: 1,
        deckAFader: 1,
        deckBFader: 1,
        deckAVolume: 0.8,
        deckBVolume: 0.8,
    });
    mixerGainStateRef.current = { masterVolume, deckAFader, deckBFader, deckAVolume, deckBVolume };

    const isDeckMutedByMixer = useCallback((deck: DeckId) => {
        const g = mixerGainStateRef.current;
        const gains = djTransitionGains((crossfaderRef.current + 1) / 2);
        const crossGain = deck === 'A' ? gains.a : gains.b;
        const fader = deck === 'A' ? g.deckAFader : g.deckBFader;
        const trim = deck === 'A' ? g.deckAVolume : g.deckBVolume;
        return g.masterVolume <= 0.005 || fader <= 0.005 || trim <= 0.005 || crossGain <= 0.005;
    }, []);

    const scheduleMasterSignalVerification = useCallback((
        deck: DeckId,
        assetId: string,
        attemptId: number | null,
        audio: DjAudio,
    ) => {
        const hostContext = detectHostAudioContext();
        const probeDelaysMs = [250, 700, 1300];
        let settled = false;

        probeDelaysMs.forEach((delayMs, idx) => {
            const isFinalProbe = idx === probeDelaysMs.length - 1;
            window.setTimeout(() => {
                if (settled || !mixerMounted.current) return;
                const channel = deck === 'A' ? audio.deckA : audio.deckB;
                const sounding = channel.deck.isActivelySounding() || deckItemsRef.current[deck].kind === 'synthetic';
                if (!sounding) {
                    settled = true;
                    return;
                }
                const masterPeak = audio.masterMeter.read();
                const deckPeak = channel.meter.read();
                const peakDbfs = Math.max(masterPeak, deckPeak);
                const muted = isDeckMutedByMixer(deck);
                const signalStatus = classifyPlaybackSignal({
                    contextState: audio.ctx.state,
                    sourceStarted: true,
                    outputPeakDbfs: masterPeak,
                    mixerMuted: muted,
                    hostContext,
                });

                // Wait for later probes if the track is still in brief intro silence (e.g., 0.5 s).
                if (signalStatus !== 'signal_confirmed' && !isFinalProbe) return;
                settled = true;

                if (attemptId !== null) {
                    const updated = updateAudioStartupDiagnostic(attemptId, {
                        contextStateAfter: audio.ctx.state,
                        sourceStarted: true,
                        outputPeakDbfs: masterPeak,
                        signalStatus,
                        blockedByHost: signalStatus === 'silent_host_blocked' || (hostContext === 'embedded' && audio.ctx.state !== 'running'),
                        ...(signalStatus === 'silent_host_blocked'
                            ? { error: 'Embedded host produced zero PCM output after starting an unmuted source.' }
                            : { error: null }),
                    });
                    if (updated) setDjAudioDiagnostic(updated);
                }
                if (signalStatus === 'signal_confirmed') {
                    markCueEvent({ type: 'master_signal', deck, assetId, peakDbfs: masterPeak, outcome: 'ok' });
                } else if (signalStatus === 'muted_by_mixer') {
                    markCueEvent({
                        type: 'muted_signal',
                        deck,
                        assetId,
                        peakDbfs,
                        outcome: 'muted',
                        reason: 'Deck source is running, but mixer fader, trim, master, or crossfader muted the master output.',
                    });
                } else if (signalStatus === 'silent_host_blocked') {
                    markCueEvent({
                        type: 'muted_signal',
                        deck,
                        assetId,
                        peakDbfs: masterPeak,
                        outcome: 'failed',
                        reason: 'Embedded host produced silent master output despite an active, unmuted source.',
                    });
                    setTransitionStatus('This embedded pane kept DJ audio silent after starting playback. Use Open in browser.');
                }
            }, delayMs);
        });
    }, [isDeckMutedByMixer, markCueEvent]);

    const beginAudioInit = useCallback(() => {
        if (audioInitPromiseRef.current) return audioInitPromiseRef.current;

        const promise = loadStrudelEngine()
            .then(({ initAudio }) => initAudio())
            .catch((err) => {
                console.error('[DJ] Audio init error:', err);
                audioInitPromiseRef.current = null;
                throw err;
            });

        audioInitPromiseRef.current = promise;
        return promise;
    }, []);

    const buildDjMixerGraphSync = useCallback((ctx: AudioContext): DjAudio => {
        if (djAudioRef.current && djAudioRef.current.ctx === ctx) return djAudioRef.current;
        const master = ctx.createGain();
        // Leave 3 dB for overlapping signals at the center of the equal-power fade.
        // This is headroom, not a limiter; large EQ boosts can still clip.
        master.gain.value = DJ_HEADROOM_GAIN;
        const splitCue = createDjSplitCueRouter(ctx, master);

        const loadPadSound = createDjSamplerBank(ctx);
        DJ_SAMPLER_LABELS.forEach((_, index) => { void loadPadSound(index).catch(() => {}); });

        const createChannel = (deckId: DeckId, onTrackEnded: () => void): DjChannel => {
            const input = ctx.createGain();
            const fxChain = createDjDeckFxChain(ctx);

            const postMix = ctx.createGain();
            postMix.gain.value = 0;
            const crossMix = ctx.createGain();
            crossMix.gain.value = Math.SQRT1_2;

            input.connect(fxChain.input);
            fxChain.output.connect(postMix);
            postMix.connect(crossMix);
            crossMix.connect(master);

            const deck = new AudioDeck(ctx, input, onTrackEnded);
            deck.attachScratchController(new TurntableScratchController(ctx, input));
            const sampler = createDjDeckSampler(input, loadPadSound, (index, on) => {
                if (!mixerMounted.current) return;
                const setPads = deckId === 'A' ? setSamplerPadsA : setSamplerPadsB;
                setPads(current => current.map((value, pad) => pad === index ? on : value));
            });
            return { input, fxChain, postMix, crossMix, deck, sampler, meter: attachDjPcmMeter(crossMix) };
        };

        const engine: DjAudio = {
            ctx,
            master,
            splitCue,
            masterMeter: attachDjPcmMeter(master),
            deckA: createChannel('A', () => {
                cancelTransition('Transition stopped because Deck A reached the end.', 'stopped');
                setDeckAPlaying(false);
            }),
            deckB: createChannel('B', () => {
                cancelTransition('Transition stopped because Deck B reached the end.', 'stopped');
                setDeckBPlaying(false);
            }),
        };

        djAudioRef.current = engine;
        setDjAudioVersion((v) => v + 1);
        return engine;
    }, [cancelTransition]);

    const ensureDjAudio = useCallback(async (providedCtx?: AudioContext | null) => {
        if (djAudioRef.current) return djAudioRef.current;
        if (providedCtx && providedCtx.state !== 'closed') {
            if (!mixerMounted.current) throw new Error('Mixer closed');
            return buildDjMixerGraphSync(providedCtx);
        }
        if (djAudioInitPromiseRef.current) return djAudioInitPromiseRef.current;

        const promise = (async () => {
            // Fast path: obtain shared Web Audio context synchronously without blocking on
            // dynamic Strudel chunk loading or network drum-sample probes.
            const direct = syncUnlockAudioContextWithPromise();
            let ctx = direct.ctx;
            if (!ctx) {
                await beginAudioInit();
                const { getSampleAudioContext } = await loadStrudelEngine();
                ctx = await getSampleAudioContext();
            }
            if (!mixerMounted.current) throw new Error('Mixer closed');
            return buildDjMixerGraphSync(ctx);
        })();

        djAudioInitPromiseRef.current = promise;
        try {
            return await promise;
        } finally {
            djAudioInitPromiseRef.current = null;
        }
    }, [beginAudioInit, buildDjMixerGraphSync]);

    const getRecordingSource = useCallback(async () => {
        if (mediaRequest.current) throw new Error('Wait for the audio source change to finish.');
        const attempt = syncUnlockAudioContextWithPromise();
        const resumed = await resumeAudioContextBounded(attempt.ctx, {
            timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
            existingResume: attempt.resumePromise,
        });
        if (!attempt.ctx || resumed.state !== 'running') {
            throw new Error(resumed.error ?? 'Start the DJ audio engine in a browser that supports audio recording.');
        }
        return (await ensureDjAudio(attempt.ctx)).master;
    }, [ensureDjAudio]);

    const getCueGraph = useCallback(() => ensureDjAudio().then(({ ctx, deckA, deckB, splitCue }) => ({
        context: ctx, sourceA: deckA.fxChain.preFaderTap, sourceB: deckB.fxChain.preFaderTap,
        openSplitCue: splitCue.open,
    })), [ensureDjAudio]);

    const cancelScheduledSeekOnly = useCallback(() => {
        const audio = djAudioRef.current;
        const cancelledA = audio?.deckA.deck.cancelScheduledSeek();
        const cancelledB = audio?.deckB.deck.cancelScheduledSeek();
        if (cancelledA || cancelledB) setBeatMatchStatus('Pending phase alignment cancelled.');
    }, []);

    const cancelPhaseJump = useCallback((reason = 'Transition cancelled after a deck timing or source change.') => {
        cancelTransition(reason);
        cancelScheduledSeekOnly();
    }, [cancelScheduledSeekOnly, cancelTransition]);

    const toggleReference = useCallback((deck: DeckId) => {
        // Switching headphone/Beat-Match reference never invalidates a running transition.
        maybeInvalidateTransition({ kind: 'cue_reference', deck });
        setCueDeck(current => current === deck ? null : deck);
    }, [maybeInvalidateTransition]);

    const toggleDeckPlay = useCallback((deck: DeckId) => {
        const isA = deck === 'A';
        const currentlyPlaying = isA ? deckAPlaying : deckBPlaying;
        const setPlaying = isA ? setDeckAPlaying : setDeckBPlaying;
        const item = deckItemsRef.current[deck];
        cancelPendingDemo('Set load cancelled after a transport change. Your deck selections are unchanged.');

        if (currentlyPlaying) {
            maybeInvalidateTransition({ kind: 'stop_deck', deck });
            cancelScheduledSeekOnly();
            const audio = djAudioRef.current;
            (isA ? audio?.deckA : audio?.deckB)?.deck.pause();
            setPlaying(false);
            return;
        }

        // Starting playback: unlock audio synchronously in the click gesture and NEVER show as playing if unlock fails.
        markCueEvent({ type: 'play_requested', deck, assetId: item.id });
        const hostContext = detectHostAudioContext();
        const activation = readUserActivationState();
        const attempt = syncUnlockAudioContextWithPromise();
        const diag = recordAudioStartupDiagnostic({
            source: 'dj',
            action: `play_deck_${deck}`,
            hostContext,
            userActivationActive: activation.isActive,
            userActivationEver: activation.hasBeenActive,
            contextStateBefore: attempt.stateBefore,
            contextStateAfter: attempt.ctx?.state ?? 'unavailable',
            resumeTimedOut: false,
            sourceStarted: false,
            outputPeakDbfs: null,
            signalStatus: 'pending',
            blockedByHost: false,
            error: attempt.error,
        });

        const startSyntheticOrFile = async () => {
            const resumed = await resumeAudioContextBounded(attempt.ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                existingResume: attempt.resumePromise,
            });
            if (!mixerMounted.current) return;
            if (!attempt.ctx || resumed.state !== 'running') {
                localUnlock.current = false;
                const reason = resumed.error ?? `Audio context stayed "${resumed.state}".`;
                const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                    contextStateAfter: resumed.state,
                    resumeTimedOut: resumed.timedOut,
                    sourceStarted: false,
                    signalStatus: 'context_locked',
                    blockedByHost: hostContext === 'embedded',
                    error: reason,
                });
                if (updated) setDjAudioDiagnostic(updated);
                markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason });
                setTransitionStatus(
                    hostContext === 'embedded'
                        ? `Deck ${deck} could not start: embedded pane blocked audio unlock. Use Open in browser.`
                        : `Deck ${deck} could not start: ${reason}`,
                );
                return;
            }
            const audio = await ensureDjAudio(attempt.ctx);
            if (!mixerMounted.current) return;
            localUnlock.current = true;
            if (item.kind === 'synthetic') {
                void beginAudioInit().catch(() => {});
            } else {
                const channel = isA ? audio.deckA : audio.deckB;
                const loaded = isA ? loadedUploadARef : loadedUploadBRef;
                if (loaded.current !== item.id || !channel.deck.isLoaded()) {
                    channel.deck.load(item.audioBuffer);
                    const prevLoop = loopsRef.current[deck];
                    if (prevLoop) channel.deck.setLoop(prevLoop);
                    loaded.current = item.id;
                }
                channel.deck.play();
                if (!channel.deck.isPlaying()) {
                    const reason = `Deck ${deck} audio source failed to start.`;
                    const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                        contextStateAfter: audio.ctx.state,
                        sourceStarted: false,
                        signalStatus: 'context_locked',
                        blockedByHost: hostContext === 'embedded',
                        error: reason,
                    });
                    if (updated) setDjAudioDiagnostic(updated);
                    markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason });
                    return;
                }
            }
            const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: audio.ctx.state,
                sourceStarted: true,
                signalStatus: 'pending',
                blockedByHost: false,
                error: null,
            });
            if (updated) setDjAudioDiagnostic(updated);
            setPlaying(true);
            markCueEvent({
                type: 'source_started',
                deck,
                assetId: item.id,
                trackOffsetSeconds: item.kind === 'uploaded' ? (isA ? audio.deckA : audio.deckB).deck.getCurrentTimeSec() : 0,
                outcome: 'ok',
            });
            scheduleMasterSignalVerification(deck, item.id, diag.attemptId, audio);
        };

        void startSyntheticOrFile();
    }, [
        beginAudioInit,
        cancelPendingDemo,
        cancelScheduledSeekOnly,
        deckAPlaying,
        deckBPlaying,
        ensureDjAudio,
        markCueEvent,
        maybeInvalidateTransition,
        scheduleMasterSignalVerification,
    ]);

    const toggleDeckAPlay = useCallback(() => toggleDeckPlay('A'), [toggleDeckPlay]);
    const toggleDeckBPlay = useCallback(() => toggleDeckPlay('B'), [toggleDeckPlay]);

    useEffect(() => {
        if (!transition) return;
        const audio = djAudioRef.current;
        if (!audio) return;
        let raf = 0;
        let running = false;
        const stateChanged = () => {
            if (audio.ctx.state !== 'running') cancelTransition('Transition cancelled because browser audio stopped.', 'stopped');
        };
        const tick = () => {
            if (transitionRef.current !== transition) return;
            if (audio.ctx.state !== 'running') { stateChanged(); return; }
            const time = audio.ctx.currentTime;
            if (time >= transition.end) {
                transitionRef.current = null;
                transitionSnapshotRef.current = null;
                armedFollower.current = null;
                setFaderPosition(transition.endFraction * 2 - 1);
                setTransition(null);
                markCueEvent({
                    type: 'transition_completed',
                    deck: transition.intent.from,
                    style: activeTransitionStyleRef.current,
                    bars: transition.intent.bars,
                    outcome: 'ok',
                }, transition.end);
                setTransitionStatus(`Transition complete. Deck ${transition.intent.from === 'A' ? 'B' : 'A'} is on the master.`);
                onTransitionEnd?.('completed');
                return;
            }
            if (time >= transition.when && !running) {
                running = true;
                markCueEvent({
                    type: 'transition_started',
                    deck: transition.intent.from,
                    style: activeTransitionStyleRef.current,
                    bars: transition.intent.bars,
                    outcome: 'ok',
                }, transition.when);
                const armed = armedFollower.current;
                if (armed && !armed.startedLogged) {
                    armed.startedLogged = true;
                    (armed.deck === 'A' ? setDeckAPlaying : setDeckBPlaying)(true);
                    markCueEvent({
                        type: 'source_started',
                        deck: armed.deck,
                        assetId: armed.assetId,
                        trackOffsetSeconds: armed.cueSec,
                        delayMs: Math.round((time - armed.scheduledAt) * 1000),
                        outcome: 'ok',
                    }, armed.scheduledAt);
                    scheduleMasterSignalVerification(armed.deck, armed.assetId, null, audio);
                }
                setTransitionStatus(`Transition running · ${transition.intent.bars} bars (${activeTransitionStyleRef.current.replace('_', ' ')}).`);
            }
            // React observes the clock for the UI and cue sheet. DSP is already scheduled.
            setFaderPosition(getDjTransitionFraction(transition, time) * 2 - 1);
            raf = requestAnimationFrame(tick);
        };
        audio.ctx.addEventListener('statechange', stateChanged);
        raf = requestAnimationFrame(tick);
        return () => { cancelAnimationFrame(raf); audio.ctx.removeEventListener('statechange', stateChanged); };
    }, [transition, cancelTransition, markCueEvent, onTransitionEnd, scheduleMasterSignalVerification, setFaderPosition]);

    useEffect(() => {
        if (!beatMatchStatus) return;
        const t = window.setTimeout(() => setBeatMatchStatus(null), 4600);
        return () => window.clearTimeout(t);
    }, [beatMatchStatus]);

    const libraryItems = useMemo<LibraryItem[]>(() => {
        const merged: LibraryItem[] = [...SYNTH_LIBRARY, ...uploadedTracks];
        return merged.length > 0 ? merged : [...SYNTH_LIBRARY];
    }, [uploadedTracks]);

    const browseItem = useMemo(() => {
        return libraryItems[clampIndex(browseIndex, libraryItems.length)];
    }, [browseIndex, libraryItems]);

    const deckAItem = useMemo<LibraryItem>(() => {
        if (deckASource.kind === 'synthetic') {
            return SYNTH_LIBRARY[clampIndex(deckASource.index, SYNTH_LIBRARY.length)];
        }
        return uploadedTracks.find(t => t.id === deckASource.id) ?? SYNTH_LIBRARY[0];
    }, [deckASource, uploadedTracks]);

    const deckBItem = useMemo<LibraryItem>(() => {
        if (deckBSource.kind === 'synthetic') {
            return SYNTH_LIBRARY[clampIndex(deckBSource.index, SYNTH_LIBRARY.length)];
        }
        return uploadedTracks.find(t => t.id === deckBSource.id) ?? SYNTH_LIBRARY[Math.min(1, SYNTH_LIBRARY.length - 1)];
    }, [deckBSource, uploadedTracks]);
    deckItemsRef.current = { A: deckAItem, B: deckBItem };

    const tempoKnown = deckAItem.bpm !== null && deckBItem.bpm !== null;
    const deckABaseBpm = deckAItem.bpm ?? bpm;
    const deckBBaseBpm = deckBItem.bpm ?? bpm;
    const deckAName = tabLabelA ?? deckAItem.name;
    const deckBName = tabLabelB ?? deckBItem.name;
    const deckAIsUploaded = !tabLabelA && deckASource.kind === 'uploaded' && deckAItem.kind === 'uploaded';
    const deckBIsUploaded = !tabLabelB && deckBSource.kind === 'uploaded' && deckBItem.kind === 'uploaded';
    const masterDetuneCents = Math.round((masterPitch - 0.5) * 2400);
    const pitchRateA = deckAIsUploaded ? 2 ** ((masterDetuneCents + pitchPlayCentsA) / 1200) : 1;
    const pitchRateB = deckBIsUploaded ? 2 ** ((masterDetuneCents + pitchPlayCentsB) / 1200) : 1;
    const bpmA = deckABaseBpm * deckASpeed * (1 + jogBendA) * pitchRateA;
    const bpmB = deckBBaseBpm * deckBSpeed * (1 + jogBendB) * pitchRateB;

    const prepareTransition = useCallback((intent: DjTransitionIntent) => {
        const audio = djAudioRef.current;
        const fail = (note: string) => ({ ready: false as const, note, stamp: '' });
        if (!active || !audio || audio.ctx.state !== 'running') return fail('Start both file decks to review the transition.');
        if (deckAItem.kind !== 'uploaded' || deckBItem.kind !== 'uploaded') return fail('Load a file on each deck. Automatic fades use two measured file timelines.');
        const playerA = audio.deckA.deck;
        const playerB = audio.deckB.deck;
        const followerId: DeckId = intent.from === 'A' ? 'B' : 'A';
        const preparedCue = cuedFollower === followerId ? (followerId === 'A' ? hotcuesA[0] : hotcuesB[0]) : null;
        const preparedStart = preparedCue !== null && !(followerId === 'A' ? playerA : playerB).isPlaying();
        if (playerA.hasScheduledSeek() || playerB.hasScheduledSeek()) return fail('Wait for Beat Match to finish, then preview again.');
        const now = audio.ctx.currentTime;
        const timeline = (item: UploadedLibraryItem, deck: AudioDeck) => ({
            bpm: item.bpm ?? NaN, downbeatSec: item.downbeatSec ?? NaN,
            positionSec: deck.getCurrentTimeSec(now), durationSec: deck.getDurationSec(),
            playbackRate: deck.getEffectivePlaybackRate(), playing: deck.isPlaying(), looping: deck.isLooping(),
        });
        const A = timeline(deckAItem, playerA);
        const B = timeline(deckBItem, playerB);
        const result = planDjTransition(intent, {
            now, crossfadeFraction: (crossfaderRef.current + 1) / 2,
            leader: intent.from === 'A' ? A : B, follower: intent.from === 'A' ? B : A,
            preparedCueSec: preparedStart ? preparedCue : undefined,
        });
        if (!result.ok) return fail(result.message);
        const { plan } = result;
        const stamp = JSON.stringify([intent, deckAItem.id, deckBItem.id, A.bpm, B.bpm, A.downbeatSec, B.downbeatSec,
            A.playbackRate, B.playbackRate, plan.startFraction, preparedStart ? preparedCue : null]);
        const note = `Ready: about ${plan.duration.toFixed(1)} s, starting at ${preparedStart ? `the next eight-bar phrase; deck ${followerId} enters at cue 1` : 'the leader’s next safe bar'} after confirmation.${plan.followerBarAligned ? '' : ' The follower’s beats match, but its bar starts do not line up.'}`;
        return { ready: true as const, note, stamp, plan, audio, followerId, preparedCue: preparedStart ? preparedCue : null };
    }, [active, cuedFollower, deckAItem, deckBItem, hotcuesA, hotcuesB]);

    const applyTransitionCurveStyle = useCallback((fromDeck: DeckId, startDelaySec: number, durationSec: number, style: DjSmartTransitionStyle) => {
        clearStyleTimers();
        if (style === 'smooth_blend') return;
        const fromIsA = fromDeck === 'A';
        const setInKillLow = fromIsA ? setKillLowB : setKillLowA;
        const setOutKillLow = fromIsA ? setKillLowA : setKillLowB;
        const setInFilter = fromIsA ? setDeckBFilter : setDeckAFilter;
        const setOutFilter = fromIsA ? setDeckAFilter : setDeckBFilter;
        const setOutEcho = fromIsA ? setEchoA : setEchoB;
        const setOutReverb = fromIsA ? setReverbA : setReverbB;

        const startMs = Math.max(0, startDelaySec * 1000);
        const midMs = startMs + durationSec * 500;
        const endMs = startMs + durationSec * 1000;

        if (style === 'bass_swap') {
            styleTimerIdsRef.current.push(
                window.setTimeout(() => { setInKillLow(true); }, startMs),
                window.setTimeout(() => { setInKillLow(false); setOutKillLow(true); }, midMs),
                window.setTimeout(() => { setOutKillLow(false); }, endMs + 150),
            );
        } else if (style === 'filter_sweep') {
            const sweepSteps = 48;
            for (let i = 0; i <= sweepSteps; i++) {
                const progress = i / sweepSteps;
                const filter = djFilterSweep(progress);
                styleTimerIdsRef.current.push(window.setTimeout(() => {
                    setInFilter(filter.incoming);
                    setOutFilter(filter.outgoing);
                }, startMs + durationSec * 1000 * progress));
            }
            styleTimerIdsRef.current.push(window.setTimeout(() => setOutFilter(0.5), endMs + 150));
        } else if (style === 'echo_out') {
            const echoAtMs = startMs + durationSec * 620;
            styleTimerIdsRef.current.push(
                window.setTimeout(() => { setOutEcho(0.72); setOutReverb(0.5); }, echoAtMs),
                window.setTimeout(() => { setOutEcho(0); setOutReverb(0); }, endMs + 600),
            );
        }
    }, [clearStyleTimers]);

    const confirmTransition = useCallback((intent: DjTransitionIntent, stamp: string, styleOverride?: DjSmartTransitionStyle) => {
        if (transitionRef.current) return false;
        const prepared = prepareTransition(intent);
        if (!prepared.ready || prepared.stamp !== stamp) {
            setTransitionStatus(prepared.ready ? 'The decks or fader changed. Preview again before confirming.' : prepared.note);
            return false;
        }
        const { plan, audio, preparedCue, followerId } = prepared;
        const follower = followerId === 'A' ? audio.deckA.deck : audio.deckB.deck;
        const followerItem = followerId === 'A' ? deckAItem : deckBItem;
        if (preparedCue !== null && !follower.playAt(plan.when, preparedCue)) return false;
        try {
            scheduleDjTransition(plan, audio.deckA.crossMix.gain, audio.deckB.crossMix.gain);
        } catch {
            if (preparedCue !== null) follower.pause();
            setTransitionStatus('The audio engine could not schedule this fade. You can still use the crossfader.');
            return false;
        }
        const chosenStyle = styleOverride ?? transitionStyle;
        transitionRef.current = plan;
        activeTransitionStyleRef.current = chosenStyle;
        activeTransitionFromRef.current = intent.from;
        transitionSnapshotRef.current = captureMixSnapshot();
        setCancelledRecovery(null);
        const recOrigin = recorderSinkRef.current?.getAudioStartTime() ?? audio.ctx.currentTime;
        const scheduledOffset = Math.max(0, plan.when - recOrigin);
        if (preparedCue !== null) {
            // Do NOT flip deck playing to true early: keep follower armed until audio.ctx.currentTime >= plan.when
            // so the exported cue sheet records play_scheduled now and source_started/play only when sound actually starts.
            armedFollower.current = {
                deck: followerId,
                assetId: followerItem.id,
                scheduledAt: plan.when,
                cueSec: preparedCue,
                startedLogged: false,
            };
            markCueEvent({
                type: 'play_scheduled',
                deck: followerId,
                assetId: followerItem.id,
                trackOffsetSeconds: preparedCue,
                scheduledOffsetSeconds: Math.round(scheduledOffset * 1000) / 1000,
                delayMs: Math.round(Math.max(0, (plan.when - audio.ctx.currentTime) * 1000)),
                outcome: 'delayed',
            });
        }
        markCueEvent({
            type: 'transition_scheduled',
            deck: intent.from,
            style: chosenStyle,
            bars: intent.bars,
            scheduledOffsetSeconds: Math.round(scheduledOffset * 1000) / 1000,
            outcome: 'delayed',
        });
        applyTransitionCurveStyle(intent.from, Math.max(0, plan.when - audio.ctx.currentTime), plan.duration, chosenStyle);
        setTransition(plan);
        setTransitionStatus(`Transition scheduled at Deck ${intent.from} bar ${plan.leaderBar} · ${intent.bars} bars (${chosenStyle.replace('_', ' ')}).`);
        return true;
    }, [applyTransitionCurveStyle, captureMixSnapshot, deckAItem, deckBItem, markCueEvent, prepareTransition, transitionStyle]);

    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio) return;
        const update = () => {
            if (audio.ctx.state !== 'running') {
                setPcmLevel(INITIAL_PCM_LEVEL);
                return;
            }
            const next = { a: audio.deckA.meter.read(), b: audio.deckB.meter.read(), master: audio.masterMeter.read() };
            setPcmLevel(previous => previous.a === next.a && previous.b === next.b && previous.master === next.master ? previous : next);
        };
        update();
        const id = window.setInterval(update, 100);
        return () => window.clearInterval(id);
    }, [djAudioVersion]);

    useEffect(() => {
        if (!tempoSyncA || !tempoKnown) return;
        const next = bpmB / (deckABaseBpm * pitchRateA);
        if (next >= 0.5 && next <= 2) setDeckASpeed(prev => Math.abs(prev - next) < 0.000001 ? prev : next);
    }, [bpmB, deckABaseBpm, pitchRateA, tempoKnown, tempoSyncA]);

    useEffect(() => {
        if (!tempoSyncB || !tempoKnown) return;
        const next = bpmA / (deckBBaseBpm * pitchRateB);
        if (next >= 0.5 && next <= 2) setDeckBSpeed(prev => Math.abs(prev - next) < 0.000001 ? prev : next);
    }, [bpmA, deckBBaseBpm, pitchRateB, tempoKnown, tempoSyncB]);

    useEffect(() => {
        if (!deckAIsUploaded || padModeA !== 'hotcue' || !shiftA) {
            setPitchPlayCentsA(0);
        }
    }, [deckAIsUploaded, padModeA, shiftA]);

    useEffect(() => {
        if (!deckBIsUploaded || padModeB !== 'hotcue' || !shiftB) {
            setPitchPlayCentsB(0);
        }
    }, [deckBIsUploaded, padModeB, shiftB]);

    useEffect(() => {
        const audio = djAudioRef.current;

        if (deckASource.kind !== 'uploaded') {
            loadedUploadARef.current = null;
            if (audio) audio.deckA.deck.load(null);
            return;
        }

        if (deckAItem.kind !== 'uploaded' || (!audio && !deckAPlaying)) return;
        let cancelled = false;
        const sync = (engine: DjAudio) => {
            if (cancelled) return;
            if (loadedUploadARef.current !== deckAItem.id) {
                engine.deckA.deck.load(deckAItem.audioBuffer);
                if (loopsRef.current.A) engine.deckA.deck.setLoop(loopsRef.current.A);
                loadedUploadARef.current = deckAItem.id;
            }
            if (deckAPlaying) {
                if (engine.ctx.state === 'running') engine.deckA.deck.play();
                else setDeckAPlaying(false);
            } else if (!engine.deckA.deck.isArmedFutureStart()) {
                engine.deckA.deck.pause();
            }
        };
        if (audio) sync(audio);
        else void ensureDjAudio().then(sync).catch(() => { if (!cancelled) setDeckAPlaying(false); });
        return () => { cancelled = true; };
    }, [deckAItem, deckAPlaying, deckASource.kind, ensureDjAudio, djAudioVersion]);

    useEffect(() => {
        const audio = djAudioRef.current;

        if (deckBSource.kind !== 'uploaded') {
            loadedUploadBRef.current = null;
            if (audio) audio.deckB.deck.load(null);
            return;
        }

        if (deckBItem.kind !== 'uploaded' || (!audio && !deckBPlaying)) return;
        let cancelled = false;
        const sync = (engine: DjAudio) => {
            if (cancelled) return;
            if (loadedUploadBRef.current !== deckBItem.id) {
                engine.deckB.deck.load(deckBItem.audioBuffer);
                if (loopsRef.current.B) engine.deckB.deck.setLoop(loopsRef.current.B);
                loadedUploadBRef.current = deckBItem.id;
            }
            if (deckBPlaying) {
                if (engine.ctx.state === 'running') engine.deckB.deck.play();
                else setDeckBPlaying(false);
            } else if (!engine.deckB.deck.isArmedFutureStart()) {
                engine.deckB.deck.pause();
            }
        };
        if (audio) sync(audio);
        else void ensureDjAudio().then(sync).catch(() => { if (!cancelled) setDeckBPlaying(false); });
        return () => { cancelled = true; };
    }, [deckBItem, deckBPlaying, deckBSource.kind, ensureDjAudio, djAudioVersion]);

    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio) return;

        if (deckASource.kind === 'uploaded') {
            audio.deckA.deck.setPlaybackRate(deckASpeed);
        }
        if (deckBSource.kind === 'uploaded') {
            audio.deckB.deck.setPlaybackRate(deckBSpeed);
        }
    }, [deckASource.kind, deckASpeed, deckBSource.kind, deckBSpeed, djAudioVersion]);

    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio) return;

        const detuneBaseCents = Math.round((masterPitch - 0.5) * 2400);
        if (deckASource.kind === 'uploaded') {
            audio.deckA.deck.setDetuneCents(detuneBaseCents + pitchPlayCentsA);
        }
        if (deckBSource.kind === 'uploaded') {
            audio.deckB.deck.setDetuneCents(detuneBaseCents + pitchPlayCentsB);
        }
    }, [deckASource.kind, deckBSource.kind, masterPitch, pitchPlayCentsA, pitchPlayCentsB, djAudioVersion]);

    // Build and evaluate the mixed Strudel code (throttled so fast drags don't glitch).
    // All EQ, Isolator Kills, Resonant Filter & FX run through the real WebAudio fxChain!
    useEffect(() => {
        if (pendingEvalRef.current !== null) {
            cancelAnimationFrame(pendingEvalRef.current);
        }

        pendingEvalRef.current = requestAnimationFrame(() => {
            pendingEvalRef.current = null;

            const parts: string[] = [];

            const deckAHasPattern = !tabLabelA && deckAPlaying && deckAItem.kind === 'synthetic';
            if (deckAHasPattern) {
                const baseA = bpm > 0 ? deckABaseBpm / bpm : 1;
                const speedA = clamp(baseA * deckASpeed * (1 + jogBendA), 0.25, 4);
                const expression = buildDeckExpr(deckAItem.pattern, { gain: 0.72, speed: speedA });
                parts.push(`(${expression}).orbit(${DJ_STRUDEL_ORBITS.A})`);
            }

            const deckBHasPattern = !tabLabelB && deckBPlaying && deckBItem.kind === 'synthetic';
            if (deckBHasPattern) {
                const baseB = bpm > 0 ? deckBBaseBpm / bpm : 1;
                const speedB = clamp(baseB * deckBSpeed * (1 + jogBendB), 0.25, 4);
                const expression = buildDeckExpr(deckBItem.pattern, { gain: 0.72, speed: speedB });
                parts.push(`(${expression}).orbit(${DJ_STRUDEL_ORBITS.B})`);
            }

            let code =
                parts.length === 0 ? 'silence' :
                    parts.length === 1 ? parts[0] :
                        `stack(${parts.join(', ')})`;

            const detuneCents = Math.round((masterPitch - 0.5) * 2400);
            if (code !== 'silence' && detuneCents !== 0) {
                code = `(${code}).detune(${detuneCents})`;
            }

            desiredCodeRef.current = code;
            const seq = ++applySeqRef.current;

            const apply = async () => {
                try {
                    if (code === 'silence' && (!appliedCodeRef.current || appliedCodeRef.current === 'silence')) return;
                    const audio = code !== 'silence' ? await ensureDjAudio() : djAudioRef.current;
                    const { setTempoBpm, updateAudioLayer } = await loadStrudelEngine();
                    if (!mixerMounted.current || seq !== applySeqRef.current) return;
                    const latest = desiredCodeRef.current;
                    if (latest === appliedCodeRef.current) return;
                    if (latest !== 'silence' && audio && !audio.releasePatternRouting) {
                        audio.releasePatternRouting = acquireDjStrudelRouting({ A: audio.deckA.input, B: audio.deckB.input });
                    }
                    if (ownsClock && latest !== 'silence') setTempoBpm(bpm);
                    appliedCodeRef.current = latest;
                    await updateAudioLayer(djLayerId, latest);
                } catch {
                    if (mixerMounted.current && seq === applySeqRef.current) {
                        appliedCodeRef.current = '';
                        setMediaStatus({ message: 'Could not route the Strudel deck to the DJ master. File decks are still available.', error: true });
                    }
                }
            };

            void apply();
        });

        return () => {
            if (pendingEvalRef.current !== null) {
                cancelAnimationFrame(pendingEvalRef.current);
                pendingEvalRef.current = null;
            }
        };
    }, [
        bpm,
        djLayerId,
        ownsClock,
        deckAPlaying,
        deckBPlaying,
        deckASpeed,
        deckBSpeed,
        jogBendA,
        jogBendB,
        tabLabelA,
        tabLabelB,
        deckAItem,
        deckBItem,
        deckABaseBpm,
        deckBBaseBpm,
        masterPitch,
        ensureDjAudio,
    ]);

    // Separate mixer gain & FX from crossfade automation; moving EQ/FX never rewrites a scheduled curve.
    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio) return;

        const now = audio.ctx.currentTime;
        const gainA = deckAVolume * deckAFader;
        const gainB = deckBVolume * deckBFader;

        audio.deckA.postMix.gain.setTargetAtTime(gainA, now, 0.01);
        audio.deckB.postMix.gain.setTargetAtTime(gainB, now, 0.01);
        audio.master.gain.setTargetAtTime(masterVolume * DJ_HEADROOM_GAIN, now, 0.01);

        const padHasFx = (pads: boolean[], assigns: PadFx[], target: PadFx) =>
            pads.some((on, idx) => on && (assigns[idx] ?? 'reverb') === target);

        const effEchoA = Math.max(echoA, padHasFx(fxPadsA, padFxAssignA, 'echo') ? 0.62 : 0);
        const effReverbA = Math.max(reverbA, padHasFx(fxPadsA, padFxAssignA, 'reverb') ? 0.68 : 0);
        const effFlangerA = flangerA;
        const effRollA = rollA || padHasFx(fxPadsA, padFxAssignA, 'roll');
        const effFilterA = padHasFx(fxPadsA, padFxAssignA, 'filter') && Math.abs(deckAFilter - 0.5) < 0.03 ? 0.22 : deckAFilter;

        const effEchoB = Math.max(echoB, padHasFx(fxPadsB, padFxAssignB, 'echo') ? 0.62 : 0);
        const effReverbB = Math.max(reverbB, padHasFx(fxPadsB, padFxAssignB, 'reverb') ? 0.68 : 0);
        const effFlangerB = flangerB;
        const effRollB = rollB || padHasFx(fxPadsB, padFxAssignB, 'roll');
        const effFilterB = padHasFx(fxPadsB, padFxAssignB, 'filter') && Math.abs(deckBFilter - 0.5) < 0.03 ? 0.22 : deckBFilter;

        audio.deckA.fxChain.update({
            bpm: bpmA,
            low: deckAEqLow,
            mid: deckAEqMid,
            high: deckAEqHigh,
            killLow: killLowA,
            killMid: killMidA,
            killHigh: killHighA,
            filter: effFilterA,
            echo: effEchoA,
            reverb: effReverbA,
            flanger: effFlangerA,
            roll: effRollA,
            tailExit: reverbExitA,
        });

        audio.deckB.fxChain.update({
            bpm: bpmB,
            low: deckBEqLow,
            mid: deckBEqMid,
            high: deckBEqHigh,
            killLow: killLowB,
            killMid: killMidB,
            killHigh: killHighB,
            filter: effFilterB,
            echo: effEchoB,
            reverb: effReverbB,
            flanger: effFlangerB,
            roll: effRollB,
            tailExit: reverbExitB,
        });
    }, [
        bpmA,
        bpmB,
        deckAFader,
        deckAFilter,
        deckAEqHigh,
        deckAEqLow,
        deckAEqMid,
        deckAVolume,
        deckBFader,
        deckBFilter,
        deckBEqHigh,
        deckBEqLow,
        deckBEqMid,
        deckBVolume,
        echoA,
        echoB,
        flangerA,
        flangerB,
        fxPadsA,
        fxPadsB,
        killHighA,
        killHighB,
        killLowA,
        killLowB,
        killMidA,
        killMidB,
        masterVolume,
        padFxAssignA,
        padFxAssignB,
        reverbA,
        reverbB,
        reverbExitA,
        reverbExitB,
        rollA,
        rollB,
        djAudioVersion,
    ]);

    // Lightweight playhead position sync (only runs when audio is initialized — zero cold-entry activity)
    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio) return;
        const readPos = () => {
            const next = {
                posA: audio.deckA.deck.getCurrentTimeSec(),
                durA: audio.deckA.deck.getDurationSec(),
                posB: audio.deckB.deck.getCurrentTimeSec(),
                durB: audio.deckB.deck.getDurationSec(),
            };
            setDeckPlayhead((prev) =>
                Math.abs(prev.posA - next.posA) < 0.02 &&
                Math.abs(prev.posB - next.posB) < 0.02 &&
                prev.durA === next.durA &&
                prev.durB === next.durB
                    ? prev
                    : next,
            );
        };
        readPos();
        if (!deckAPlaying && !deckBPlaying) return;
        const id = window.setInterval(readPos, 50);
        return () => window.clearInterval(id);
    }, [deckAPlaying, deckBPlaying, djAudioVersion]);

    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio || transitionRef.current) return;
        const gains = djTransitionGains((crossfader + 1) / 2);
        const now = audio.ctx.currentTime;
        audio.deckA.crossMix.gain.setTargetAtTime(gains.a, now, 0.01);
        audio.deckB.crossMix.gain.setTargetAtTime(gains.b, now, 0.01);
    }, [crossfader, djAudioVersion]);

    const releasePadLoop = useCallback((deck: DeckId, index?: number) => {
        const held = heldLoops.current[deck];
        if (!held || (index !== undefined && held.index !== index)) return;
        heldLoops.current[deck] = null;
        (deck === 'A' ? setLoopPadA : setLoopPadB)(null);
        const audio = djAudioRef.current;
        const player = deck === 'A' ? audio?.deckA.deck : audio?.deckB.deck;
        if (player?.isLoaded()) {
            player.setLoop(held.previous ?? { enabled: false, startSec: 0, endSec: player.getDurationSec() });
        }
        rememberLoop(deck, held.previous);
    }, [rememberLoop]);

    const clearDeckPads = useCallback((deck: DeckId) => {
        samplerGeneration.current[deck]++;
        const audio = djAudioRef.current;
        (deck === 'A' ? audio?.deckA : audio?.deckB)?.sampler.stopAll();
        releasePadLoop(deck);
        if (deck === 'A') {
            setFxPadsA([false, false, false, false]);
            setPitchPlayCentsA(0);
            return;
        }
        setFxPadsB([false, false, false, false]);
        setPitchPlayCentsB(0);
    }, [releasePadLoop]);

    const stopTabCapture = useCallback((deck: DeckId) => {
        if (deck === 'A') {
            tabSessionARef.current?.stop();
            tabSessionARef.current = null;
            setTabLabelA(null);
        } else {
            tabSessionBRef.current?.stop();
            tabSessionBRef.current = null;
            setTabLabelB(null);
        }
    }, []);

    const stopDjDecks = useCallback(() => {
        cancelPendingDemo('Set load cancelled by Stop. Your deck selections are unchanged.');
        cancelTransition('Transition cancelled. DJ decks stopped.', 'stopped');
        cancelPhaseJump();
        stopTabCapture('A');
        stopTabCapture('B');
        const audio = djAudioRef.current;
        audio?.deckA.deck.pause();
        audio?.deckB.deck.pause();
        setDeckAPlaying(false);
        setDeckBPlaying(false);
        setRollA(false);
        setRollB(false);
        clearDeckPads('A');
        clearDeckPads('B');
    }, [cancelPendingDemo, cancelPhaseJump, cancelTransition, clearDeckPads, stopTabCapture]);

    const setPadMode = useCallback((deck: DeckId, mode: PadMode) => {
        if ((deck === 'A' ? padModeA : padModeB) === mode) return;
        clearDeckPads(deck);
        if (deck === 'A') {
            setPadModeA(mode);
        } else {
            setPadModeB(mode);
        }
    }, [clearDeckPads, padModeA, padModeB]);

    const cyclePadFxAssign = useCallback((deck: DeckId, padIndex: number) => {
        if (deck === 'A') {
            setPadFxAssignA(prev => {
                const next = [...prev];
                next[padIndex] = nextPadFx(next[padIndex] ?? 'reverb');
                return next;
            });
            return;
        }
        setPadFxAssignB(prev => {
            const next = [...prev];
            next[padIndex] = nextPadFx(next[padIndex] ?? 'reverb');
            return next;
        });
    }, []);

    /** `padIndex` counts beats, forward or back, when the mode is a jump. */
    const handlePadPress = useCallback((deck: DeckId, padIndex: number, requestedMode?: PadMode | 'jump') => {
        cancelPendingDemo('Set load cancelled after a performance pad action. Your deck selections are unchanged.');
        const mode = requestedMode ?? (deck === 'A' ? padModeA : padModeB);
        const isShift = !requestedMode && (deck === 'A' ? shiftA : shiftB);
        const isUploaded = deck === 'A' ? deckAIsUploaded : deckBIsUploaded;
        const item = deck === 'A' ? deckAItem : deckBItem;
        const grid = item.kind === 'uploaded' && item.bpm !== null && item.downbeatSec !== null
            ? { bpm: item.bpm, downbeatSec: item.downbeatSec } : null;
        if (isUploaded && (mode === 'loop' || (mode === 'fx' && isShift)) && !grid) {
            setBeatMatchStatus('Set BPM and the first downbeat before using beat-grid pads.');
            return;
        }
        const toggle = (arr: boolean[]) => arr.map((v, i) => (i === padIndex ? !v : v));
        const setPlaying = (playing: boolean) => {
            if (deck === 'A') setDeckAPlaying(playing);
            else setDeckBPlaying(playing);
        };
        const generation = samplerGeneration.current[deck];
        const prepareRecording = async () => {
            if (item.kind !== 'uploaded') return null;
            const attempt = syncUnlockAudioContextWithPromise();
            const resumed = await resumeAudioContextBounded(attempt.ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                existingResume: attempt.resumePromise,
            });
            if (!attempt.ctx || resumed.state !== 'running') return null;
            const engine = await ensureDjAudio(attempt.ctx);
            if (samplerGeneration.current[deck] !== generation || !mixerMounted.current) return null;
            const audioDeck = (deck === 'A' ? engine.deckA : engine.deckB).deck;
            const loaded = deck === 'A' ? loadedUploadARef : loadedUploadBRef;
            if (loaded.current !== item.id || !audioDeck.isLoaded()) {
                audioDeck.load(item.audioBuffer);
                const previousLoop = loopsRef.current[deck];
                if (previousLoop) audioDeck.setLoop(previousLoop);
                loaded.current = item.id;
            }
            return audioDeck;
        };

        const setLoopAfter = (jumped: { loop: DeckLoop }) => rememberLoop(deck, jumped.loop.enabled ? jumped.loop : null);
        /** Play on from there at once. With Snap, a track that already plays keeps its count. */
        const jumpTo = (audioDeck: AudioDeck, sec: number) => {
            const beats = audioDeck.isPlaying() && snap[deck] && item.kind === 'uploaded' ? item.bpm : null;
            const jumped = audioDeck.jump(position => beats ? keepBeat(beats, position, sec) : sec);
            if (jumped) setLoopAfter(jumped);
            else audioDeck.seek(sec);
            audioDeck.play();
            if (audioDeck.isPlaying()) setPlaying(true);
            return jumped?.offsetSec ?? sec;
        };

        if (mode === 'jump') {
            if (item.kind !== 'uploaded' || item.bpm === null) return;
            const seconds = padIndex * 60 / item.bpm;
            maybeInvalidateTransition({ kind: 'beat_jump', deck });
            cancelScheduledSeekOnly();
            void prepareRecording().then((audioDeck) => {
                if (!audioDeck) return;
                const jumped = audioDeck.jump(position => position + seconds, { moveLoop: true });
                if (!jumped) {
                    setBeatMatchStatus(`Deck ${deck} has no ${Math.abs(padIndex)} beats ${padIndex > 0 ? 'left' : 'before this point'}.`);
                    return;
                }
                setLoopAfter(jumped);
                markCueEvent({ type: 'pad', deck, assetId: item.id, value: padIndex, padMode: 'jump', label: 'beat_jump', trackOffsetSeconds: jumped.offsetSec });
            }).catch(() => setBeatMatchStatus('Could not access the deck audio for this jump.'));
            return;
        }

        if (mode === 'sampler') {
            maybeInvalidateTransition({ kind: 'sampler_pad', deck });
            const attempt = syncUnlockAudioContextWithPromise();
            markCueEvent({ type: 'pad', deck, padMode: 'sampler', padIndex, label: DJ_SAMPLER_LABELS[padIndex] });
            void resumeAudioContextBounded(attempt.ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                existingResume: attempt.resumePromise,
            }).then(async (resumed) => {
                if (!attempt.ctx || resumed.state !== 'running') {
                    throw new Error(resumed.error ?? 'Audio locked');
                }
                const engine = await ensureDjAudio(attempt.ctx);
                if (samplerGeneration.current[deck] !== generation || !mixerMounted.current) return;
                await (deck === 'A' ? engine.deckA : engine.deckB).sampler.trigger(padIndex);
            }).catch(() => {
                if (samplerGeneration.current[deck] !== generation || !mixerMounted.current) return;
                setMediaStatus({ message: `Deck ${deck} could not play ${DJ_SAMPLER_LABELS[padIndex]}.`, error: true });
            });
            return;
        }

        if (mode === 'hotcue') {
            if (!isUploaded) {
                if (deck === 'A' ? tabLabelA : tabLabelB) return;
                maybeInvalidateTransition({ kind: 'replace_source', deck });
                cancelScheduledSeekOnly();
                markCueEvent({ type: 'pad', deck, padMode: 'hotcue', padIndex, label: 'pattern_select' });
                const attempt = syncUnlockAudioContextWithPromise();
                if (deck === 'A') {
                    setDeckASource({ kind: 'synthetic', index: clamp(padIndex, 0, Math.max(0, SYNTH_LIBRARY.length - 1)) });
                    if (attempt.ctx?.state === 'running') setDeckAPlaying(true);
                } else {
                    setDeckBSource({ kind: 'synthetic', index: clamp(padIndex, 0, Math.max(0, SYNTH_LIBRARY.length - 1)) });
                    if (attempt.ctx?.state === 'running') setDeckBPlaying(true);
                }
                return;
            }

            const cue = deck === 'A' ? hotcuesA[padIndex] : hotcuesB[padIndex];
            const pitchPlay = isShift && cue != null;
            if (cue == null) {
                // Setting an unused hot cue NEVER cancels an active transition.
                maybeInvalidateTransition({ kind: 'set_hotcue', deck, slot: padIndex });
            } else {
                maybeInvalidateTransition({ kind: 'recall_hotcue', deck, slot: padIndex });
                cancelScheduledSeekOnly();
            }
            if (pitchPlay) {
                const centsByPad = [0, 300, 700, 1200] as const;
                const cents = centsByPad[clamp(padIndex, 0, centsByPad.length - 1)];
                if (deck === 'A') setPitchPlayCentsA(cents);
                else setPitchPlayCentsB(cents);
            }

            void prepareRecording().then((audioDeck) => {
                if (!audioDeck) return;
                const heard = audioDeck.getCurrentTimeSec();
                const now = grid && snap[deck] ? Math.min(nearestBeat(grid.bpm, grid.downbeatSec, heard), audioDeck.getDurationSec()) : heard;

                if (cue == null) {
                    if (deck === 'A') {
                        setHotcuesA((prev) => prev.map((v, i) => (i === padIndex ? now : v)));
                    } else {
                        setHotcuesB((prev) => prev.map((v, i) => (i === padIndex ? now : v)));
                    }
                    markCueEvent({ type: 'pad', deck, assetId: item.id, padMode: 'hotcue', padIndex, label: 'set', trackOffsetSeconds: now });
                    return;
                }

                if (pitchPlay) {
                    audioDeck.seek(cue);
                    audioDeck.play();
                    if (audioDeck.isPlaying()) setPlaying(true);
                    markCueEvent({ type: 'pad', deck, assetId: item.id, padMode: 'hotcue', padIndex, label: 'pitch_play', trackOffsetSeconds: cue });
                    return;
                }

                if (!isShift) {
                    const at = jumpTo(audioDeck, cue);
                    markCueEvent({ type: 'pad', deck, assetId: item.id, padMode: 'hotcue', padIndex, label: 'recall', trackOffsetSeconds: at });
                }
            }).catch(() => setBeatMatchStatus('Could not access the deck audio for this cue.'));

            return;
        }

        if (mode === 'loop') {
            if (!isUploaded || !grid) return;
            maybeInvalidateTransition({ kind: 'loop_pad', deck });
            cancelScheduledSeekOnly();
            const activeLoop = heldLoops.current[deck];
            releasePadLoop(deck);
            if (activeLoop?.index === padIndex) {
                markCueEvent({ type: 'loop', deck, assetId: item.id, value: 0, padMode: 'loop', padIndex, label: 'release' });
                return;
            }

            const beats = PAD_LOOP_BEATS[padIndex];
            const held = { index: padIndex, previous: loopsRef.current[deck] };
            heldLoops.current[deck] = held;
            void prepareRecording().then((audioDeck) => {
                if (heldLoops.current[deck] !== held) return;
                if (!audioDeck) {
                    releasePadLoop(deck, padIndex);
                    return;
                }

                const beatLenSec = 60 / grid.bpm;
                const t = audioDeck.getCurrentTimeSec();
                const beatsFromDownbeat = Math.max(0, Math.floor((t - grid.downbeatSec) / beatLenSec));
                const start = grid.downbeatSec + beatsFromDownbeat * beatLenSec;
                const end = start + beats * beatLenSec;
                if (end > audioDeck.getDurationSec()) {
                    releasePadLoop(deck, padIndex);
                    setBeatMatchStatus('This loop would run past the end of the track.');
                    return;
                }

                const loop = { enabled: true, startSec: start, endSec: end };
                audioDeck.setLoop(loop);
                rememberLoop(deck, loop);
                if (t < start || t >= end) audioDeck.seek(start);
                (deck === 'A' ? setLoopPadA : setLoopPadB)(padIndex);
                if (audioDeck.isPlaying()) setPlaying(true);
                markCueEvent({ type: 'loop', deck, assetId: item.id, value: beats, padMode: 'loop', padIndex, label: `${beats}_beat`, trackOffsetSeconds: start });
            }).catch(() => {
                if (heldLoops.current[deck] === held) releasePadLoop(deck, padIndex);
            });
            return;
        }

        if (mode === 'fx') {
            if (!isUploaded || !isShift) {
                const assigns = deck === 'A' ? padFxAssignA : padFxAssignB;
                const fxName = assigns[padIndex] ?? 'reverb';
                const currentOn = (deck === 'A' ? fxPadsA : fxPadsB)[padIndex] ?? false;
                // Toggling an FX pad NEVER cancels a running transition.
                maybeInvalidateTransition({ kind: 'fx_pad_toggle', deck, fx: fxName });
                if (deck === 'A') setFxPadsA(toggle);
                else setFxPadsB(toggle);
                markCueEvent({ type: 'pad', deck, padMode: 'fx', padIndex, label: fxName, value: currentOn ? 0 : 1 });
                return;
            }
            if (!grid) return;
            maybeInvalidateTransition({ kind: 'slicer_seek', deck });
            cancelScheduledSeekOnly();

            void prepareRecording().then((audioDeck) => {
                if (!audioDeck) return;

                const beatLenSec = 60 / grid.bpm;
                const t = audioDeck.getCurrentTimeSec();
                const beatsFromDownbeat = (t - grid.downbeatSec) / beatLenSec;
                const bar = Math.max(0, Math.floor(beatsFromDownbeat / 4));
                const barStart = grid.downbeatSec + bar * 4 * beatLenSec;
                const target = jumpTo(audioDeck, barStart + clamp(padIndex, 0, 3) * beatLenSec);
                markCueEvent({ type: 'pad', deck, assetId: item.id, padMode: 'slicer', padIndex, label: 'slice', trackOffsetSeconds: target });
            }).catch(() => setBeatMatchStatus('Could not access the deck audio for this slice.'));
        }
    }, [
        cancelPendingDemo,
        cancelScheduledSeekOnly,
        deckAIsUploaded,
        deckAItem,
        deckBIsUploaded,
        deckBItem,
        ensureDjAudio,
        fxPadsA,
        fxPadsB,
        hotcuesA,
        hotcuesB,
        markCueEvent,
        maybeInvalidateTransition,
        padFxAssignA,
        padFxAssignB,
        rememberLoop,
        padModeA,
        padModeB,
        releasePadLoop,
        shiftA,
        shiftB,
        snap,
        tabLabelA,
        tabLabelB,
    ]);
    const beatJump = (deck: DeckId): BeatJump => {
        const item = deck === 'A' ? deckAItem : deckBItem;
        return {
            ready: item.kind === 'uploaded' && item.bpm !== null, snap: snap[deck], beats: jumpBeats[deck],
            onSnap: () => setSnap(now => ({ ...now, [deck]: !now[deck] })),
            onBeats: beats => setJumpBeats(now => ({ ...now, [deck]: beats })),
            onJump: beats => handlePadPress(deck, beats, 'jump'),
        };
    };

    const handlePadRelease = useCallback((deck: DeckId, padIndex: number) => {
        const mode = deck === 'A' ? padModeA : padModeB;
        const isUploaded = deck === 'A' ? deckAIsUploaded : deckBIsUploaded;
        if (mode === 'hotcue' && isUploaded) {
            if (deck === 'A') setPitchPlayCentsA(0);
            else setPitchPlayCentsB(0);
        }

        releasePadLoop(deck, padIndex);
    }, [deckAIsUploaded, deckBIsUploaded, padModeA, padModeB, releasePadLoop]);

    const triggerReverbExit = useCallback((deck: DeckId) => {
        void beginAudioInit();

        const stopDelayMs = 360;
        const resetDelayMs = 1500;

        if (deck === 'A') {
            setReverbExitA(true);
            window.setTimeout(() => clearDeckPads('A'), stopDelayMs);
            window.setTimeout(() => setReverbExitA(false), resetDelayMs);
            return;
        }

        setReverbExitB(true);
        window.setTimeout(() => clearDeckPads('B'), stopDelayMs);
        window.setTimeout(() => setReverbExitB(false), resetDelayMs);
    }, [beginAudioInit, clearDeckPads]);

    const toggleTempoFollow = useCallback((follower: DeckId) => {
        cancelPhaseJump();
        const follows = follower === 'A' ? tempoSyncA : tempoSyncB;
        if (follows) {
            setTempoSyncA(false);
            setTempoSyncB(false);
            setBeatMatchStatus('Tempo follow off.');
            return;
        }
        if (!tempoKnown) {
            setBeatMatchStatus('Add BPM for both decks before matching tempo.');
            return;
        }
        const next = follower === 'A' ? bpmB / (deckABaseBpm * pitchRateA) : bpmA / (deckBBaseBpm * pitchRateB);
        if (next < 0.5 || next > 2) {
            setBeatMatchStatus('Target tempo is outside the deck speed range.');
            return;
        }
        setTempoSyncA(follower === 'A');
        setTempoSyncB(follower === 'B');
        setBeatMatchStatus(`Deck ${follower} follows tempo only; no phase alignment.`);
    }, [bpmA, bpmB, cancelPhaseJump, deckABaseBpm, deckBBaseBpm, pitchRateA, pitchRateB, tempoKnown, tempoSyncA, tempoSyncB]);

    const setDeckASpeedFromUi = useCallback((v: number) => {
        cancelPhaseJump();
        setTempoSyncA(false);
        setDeckASpeed(v);
    }, [cancelPhaseJump]);

    const setDeckBSpeedFromUi = useCallback((v: number) => {
        cancelPhaseJump();
        setTempoSyncB(false);
        setDeckBSpeed(v);
    }, [cancelPhaseJump]);

    const matchBeats = useCallback((lead: DeckId) => {
        const report = (message: string, ok = true) => {
            setBeatMatchStatus(message);
            return { ok, message };
        };
        const leadIsA = lead === 'A';
        const leader = leadIsA ? deckAItem : deckBItem;
        const follower = leadIsA ? deckBItem : deckAItem;
        const followerId = leadIsA ? 'B' : 'A';
        if (leader.bpm === null || follower.bpm === null) {
            return report('Add BPM for both decks before beat matching.', false);
        }
        const audio = djAudioRef.current;
        const leadDeck = audio && (leadIsA ? audio.deckA.deck : audio.deckB.deck);
        const followDeck = audio && (leadIsA ? audio.deckB.deck : audio.deckA.deck);
        const pcmPlaying = audio?.ctx.state === 'running' && leader.kind === 'uploaded' && follower.kind === 'uploaded' &&
            Boolean(leadDeck?.isPlaying() && followDeck?.isPlaying());
        const leadBpm = pcmPlaying && leadDeck ? leader.bpm * leadDeck.getEffectivePlaybackRate() : (leadIsA ? bpmA : bpmB);
        const followerPitch = pcmPlaying && followDeck ? followDeck.getRateMultiplierFromPitch() : (leadIsA ? pitchRateB : pitchRateA);
        const next = leadBpm / (follower.bpm * followerPitch);
        if (next < 0.5 || next > 2) {
            return report('Target tempo is outside the deck speed range.', false);
        }
        cancelPhaseJump();
        setTempoSyncA(false);
        setTempoSyncB(false);
        (leadIsA ? setDeckBSpeed : setDeckASpeed)(next);
        const tempoMatched = `${lead} → ${followerId} · Tempo ${leadBpm.toFixed(1)} BPM.`;
        if (leader.kind !== 'uploaded' || follower.kind !== 'uploaded' || leader.downbeatSec === null || follower.downbeatSec === null) {
            return report(`${tempoMatched} Phase requires two file decks with downbeats set.`);
        }
        if (!audio || !leadDeck || !followDeck || !pcmPlaying) {
            return report(`${tempoMatched} Start both decks to align their phase.`);
        }
        followDeck.setPlaybackRate(next);
        if (leadDeck.isLooping() || followDeck.isLooping()) {
            return report(`${tempoMatched} Leave loops before aligning phase.`);
        }
        const now = audio.ctx.currentTime;
        const phase = planDjPhaseAlignment(now, {
            bpm: leader.bpm, downbeatSec: leader.downbeatSec, positionSec: leadDeck.getCurrentTimeSec(now),
            durationSec: leadDeck.getDurationSec(), playbackRate: leadDeck.getEffectivePlaybackRate(),
        }, {
            bpm: follower.bpm, downbeatSec: follower.downbeatSec, positionSec: followDeck.getCurrentTimeSec(now),
            durationSec: followDeck.getDurationSec(), playbackRate: followDeck.getEffectivePlaybackRate(),
        });
        const scheduled = phase && followDeck.scheduleSeek(phase.when, phase.followerOffsetSec);
        markCueEvent({ type: 'sync', deck: followerId, value: Number(leadBpm.toFixed(2)), label: scheduled ? 'phase_aligned' : 'tempo_matched' });
        return report(scheduled ? `${tempoMatched} Phase alignment scheduled at the next safe beat.` : `${tempoMatched} No safe upcoming beat pair to align.`);
    }, [bpmA, bpmB, cancelPhaseJump, deckAItem, deckBItem, markCueEvent, pitchRateA, pitchRateB]);

    const deckAHotcueIndex = deckASource.kind === 'synthetic' ? deckASource.index : -1;
    const deckBHotcueIndex = deckBSource.kind === 'synthetic' ? deckBSource.index : -1;

    const browseCount = libraryItems.length;
    const browseLabel = browseItem?.name ?? 'Track';
    const browseTrackBpm = browseItem.bpm;
    const browseOrigin = browseItem.kind === 'uploaded' ? browseItem.origin : undefined;
    const canRemoveLocal = browseOrigin?.kind === 'local' &&
        !(deckASource.kind === 'uploaded' && deckASource.id === browseItem.id) &&
        !(deckBSource.kind === 'uploaded' && deckBSource.id === browseItem.id);

    const openImportAudio = useCallback(() => {
        if (canMixLocal && !mediaRequest.current) importAudioRef.current?.click();
    }, [canMixLocal]);

    const openImportBeatgrid = useCallback(() => {
        if (browseItem.kind !== 'uploaded') return;
        importBeatgridRef.current?.click();
    }, [browseItem.kind]);

    const importAudioFile = useCallback(async (file: File) => {
        if (mediaRequest.current) return;
        const problem = validateDjLocalFile(file, canMixLocal);
        if (problem) {
            setMediaStatus({ message: problem, error: true });
            return;
        }
        const credit = nextDownloadCreditId ? getDjDownload(nextDownloadCreditId) : undefined;
        const request = new AbortController();
        mediaRequest.current = request;
        setMediaBusy(true);
        setMediaStatus({ message: 'Reading the recording on your device…' });
        try {
            const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
            if (request.signal.aborted) return;
            if (!hasDjAudioFileSignature(header)) {
                setMediaStatus({ message: 'This file is not recognized as audio.', error: true });
                return;
            }
            const bytes = await file.arrayBuffer();
            if (request.signal.aborted) return;
            // Decode without waking the shared playback graph or requesting audio output.
            const audioBuffer = await new OfflineAudioContext(1, 1, DJ_FILE_DECODE_SAMPLE_RATE).decodeAudioData(bytes);
            if (request.signal.aborted) return;
            const decodeProblem = validateDjDecodedAudio(audioBuffer, uploadedTracks.reduce((sum, track) => sum + djPcmBytes(track.audioBuffer), 0));
            if (decodeProblem) {
                setMediaStatus({ message: decodeProblem, error: true });
                return;
            }
            const name = file.name.replace(/\.[^/.]+$/, '').trim().slice(0, 120) || 'Local recording';

            const nextTrack: UploadedLibraryItem = {
                kind: 'uploaded',
                id: makeId('upload'),
                name: credit?.title ?? name,
                bpm: null,
                downbeatSec: null,
                audioBuffer,
                waveform: djWaveformPeaks(audioBuffer),
                origin: { kind: 'local', permission: 'user-confirmed-mix', ...(credit ? { catalogId: credit.id } : {}) },
            };

            setUploadedTracks(prev => [...prev, nextTrack]);
            setBrowseIndex(SYNTH_LIBRARY.length + uploadedTracks.length);
            setCanMixLocal(false);
            setNextDownloadCreditId('');
            setMediaStatus({ message: credit
                ? `Recording added with credit to ${credit.artist}. Choose Load A or Load B.`
                : 'Recording added to the library. Choose Load A or Load B.' });
        } catch {
            if (!request.signal.aborted) {
                setMediaStatus({ message: 'Could not decode this recording. Try an unprotected MP3 or WAV file.', error: true });
            }
        } finally {
            if (mediaRequest.current === request) {
                mediaRequest.current = null;
                setMediaBusy(false);
            }
        }
    }, [canMixLocal, nextDownloadCreditId, uploadedTracks]);

    const assignDeckSource = useCallback((deck: DeckId, source: DeckSource, origin: 'manual' | 'verified-demo' = 'manual') => {
        if (recordingLock.current) {
            setMediaStatus({ message: 'Stop or cancel the recording before replacing a deck source.', error: true });
            return;
        }
        if (origin === 'manual') cancelPendingDemo('Set load cancelled after you replaced a deck. The new selection is unchanged.');
        sourceGeneration.current++;
        setEditReview(null);
        setSourceReview(null);
        stopTabCapture(deck);
        clearDeckPads(deck);
        rememberLoop(deck, null);
        cancelPhaseJump();
        const first = deck === 'A';
        const playing = first ? setDeckAPlaying : setDeckBPlaying;
        const select = first ? setDeckASource : setDeckBSource;
        setApprovedSetPlan(null);
        setCuedFollower(null);
        setTempoSyncA(false);
        setTempoSyncB(false);
        (first ? setDeckASpeed : setDeckBSpeed)(1);
        (first ? setPitchPlayCentsA : setPitchPlayCentsB)(0);
        (first ? setHotcuesA : setHotcuesB)([null, null, null, null]);
        (first ? setPadModeA : setPadModeB)('sampler');
        (first ? setShiftA : setShiftB)(false);
        // Replacing a source should stop that deck, never start it.
        const audioDeck = first ? djAudioRef.current?.deckA.deck : djAudioRef.current?.deckB.deck;
        audioDeck?.load(null);
        (first ? loadedUploadARef : loadedUploadBRef).current = null;
        playing(false);
        select(source);
    }, [cancelPendingDemo, cancelPhaseJump, clearDeckPads, rememberLoop, stopTabCapture]);

    const loadDemoTracks = useCallback(async (plan?: StudioDjSetPlan, signal?: AbortSignal): Promise<boolean> => {
        if (signal?.aborted || !active || !mixerMounted.current) return false;
        if (mediaRequest.current) {
            setMediaStatus({ message: 'Wait for the current audio source change to finish.', error: true });
            return false;
        }
        const audio = djAudioRef.current;
        if (recordingLock.current || transitionRef.current || deckAPlaying || deckBPlaying || audio?.deckA.deck.isPlaying() || audio?.deckB.deck.isPlaying() ||
            samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)) {
            setMediaStatus({ message: 'Stop the DJ decks, pads and recording before loading a set. Your decks are unchanged.', error: true });
            return false;
        }
        const trackA = plan ? demoTracks.find(track => track.id === plan.decks.A) : demoTracks[0];
        const trackB = plan ? demoTracks.find(track => track.id === plan.decks.B) : demoTracks[1];
        if (!trackA || !trackB || trackA.id === trackB.id || (plan && plan.version !== 1)) {
            setMediaStatus({ message: 'Choose two different bundled recordings. Your decks are unchanged.', error: true });
            return false;
        }
        const request = new AbortController();
        mediaRequest.current = request;
        demoLoadRequest.current = request;
        const abortWithPlan = () => {
            if (!request.signal.aborted) {
                request.abort();
                if (mixerMounted.current) setMediaStatus({ message: 'Set load cancelled. Your decks are unchanged.' });
            }
        };
        signal?.addEventListener('abort', abortWithPlan, { once: true });
        setMediaBusy(true);
        setMediaStatus({ message: 'Loading two CC0 recordings from the studio…' });
        const timeout = window.setTimeout(() => {
            if (request.signal.aborted) return;
            request.abort();
            setMediaStatus({ message: 'The demo download timed out. Your current decks are unchanged.', error: true });
        }, 30_000);
        try {
            let libraryBytes = uploadedTracks.reduce((sum, track) => sum + djPcmBytes(track.audioBuffer), 0);
            const additions: UploadedLibraryItem[] = [];
            for (const demo of [trackA, trackB]) {
                if (uploadedTracks.some(track => track.id === demo.id)) continue;
                const item = await decodeDemo(demo, request.signal, libraryBytes);
                libraryBytes += djPcmBytes(item.audioBuffer); additions.push(item);
            }
            if (request.signal.aborted || !mixerMounted.current || recordingLock.current || transitionRef.current || mediaRequest.current !== request ||
                djAudioRef.current?.deckA.deck.isPlaying() || djAudioRef.current?.deckB.deck.isPlaying()) return false;
            // Commit both selections in the same browser callback after both files have been verified and decoded.
            setUploadedTracks(prev => [...prev, ...additions]);
            assignDeckSource('A', { kind: 'uploaded', id: trackA.id }, 'verified-demo');
            assignDeckSource('B', { kind: 'uploaded', id: trackB.id }, 'verified-demo');
            setApprovedSetPlan(plan ?? DEFAULT_DJ_SET);
            const index = uploadedTracks.findIndex(track => track.id === trackA.id);
            setBrowseIndex(SYNTH_LIBRARY.length + (index >= 0 ? index : uploadedTracks.length));
            setMediaStatus({ message: `${trackA.title} on Deck A, ${trackB.title} on Deck B. Press Play when ready.` });
            return true;
        } catch (error) {
            if (!request.signal.aborted) {
                const specific = error instanceof Error && (error.message.startsWith('The DJ library') || error.message === 'Demo recording failed its integrity check.');
                setMediaStatus({ message: specific
                    ? `${error.message} Your current decks are unchanged.`
                    : 'Could not load the demo recordings. Your current decks are unchanged. Try again.',
                error: true });
            }
            return false;
        } finally {
            window.clearTimeout(timeout);
            signal?.removeEventListener('abort', abortWithPlan);
            if (demoLoadRequest.current === request) demoLoadRequest.current = null;
            if (mediaRequest.current === request) {
                mediaRequest.current = null;
                setMediaBusy(false);
            }
        }
    }, [active, assignDeckSource, deckAPlaying, deckBPlaying, samplerPadsA, samplerPadsB, uploadedTracks]);

    const cancelMediaLoad = useCallback(() => {
        mediaRequest.current?.abort();
        setMediaStatus({ message: 'Load cancelled. Your current decks are unchanged.' });
    }, []);

    const removeLocalTrack = useCallback(() => {
        if (!canRemoveLocal || mediaRequest.current) return;
        setUploadedTracks(prev => prev.filter(track => track.id !== browseItem.id));
        setBrowseIndex(0);
        setMediaStatus({ message: 'Recording removed from this session.' });
    }, [browseItem.id, canRemoveLocal]);

    const updateItemGrid = useCallback((item: LibraryItem, data: unknown, source: 'measured' | 'user' = 'user') => {
        if (item.kind !== 'uploaded') return false;
        const parsed = parseDjBeatgrid(data, item.audioBuffer.duration);
        if (!parsed) {
            setMediaStatus({ message: 'Invalid beatgrid. Enter BPM from 40 to 240 or a downbeat within the recording.', error: true });
            return false;
        }
        cancelPhaseJump();
        setCuedFollower(null);
        setUploadedTracks(prev => prev.map(t => t.id === item.id ? {
            ...t,
            bpm: parsed.bpm ?? t.bpm,
            bpmSource: parsed.bpm === null || (parsed.bpm === t.bpm && source !== 'measured') ? t.bpmSource : source,
            downbeatSec: parsed.downbeatSec ?? t.downbeatSec,
            gridSource: 'user-grid',
        } : t));
        setMediaStatus({ message: `Grid updated for ${item.name}. Marked unverified (manual grid).` });
        return true;
    }, [cancelPhaseJump]);
    const updateBrowseGrid = useCallback((data: unknown, source?: 'measured' | 'user') => updateItemGrid(browseItem, data, source), [browseItem, updateItemGrid]);

    const importBeatgridFile = useCallback(async (file: File) => {
        if (browseItem.kind !== 'uploaded') return;
        try {
            if (file.size > 16384) throw new Error('Too large');
            const text = await file.text();
            updateBrowseGrid(JSON.parse(text));
        } catch {
            setMediaStatus({ message: 'Invalid beatgrid. Provide JSON with BPM or a downbeat within the recording.', error: true });
        }
    }, [browseItem.kind, updateBrowseGrid]);

    pendingAssignQueuedRef.current = assignDeckSource;

    const currentBrowseDeckSource = useCallback((): DeckSource => (
        browseItem.kind === 'synthetic'
            ? { kind: 'synthetic', index: clampIndex(browseIndex, SYNTH_LIBRARY.length) }
            : { kind: 'uploaded', id: browseItem.id }
    ), [browseIndex, browseItem]);

    const loadBrowseToDeckA = useCallback(() => {
        assignDeckSource('A', currentBrowseDeckSource());
    }, [assignDeckSource, currentBrowseDeckSource]);

    const loadBrowseToDeckB = useCallback(() => {
        assignDeckSource('B', currentBrowseDeckSource());
    }, [assignDeckSource, currentBrowseDeckSource]);

    const queueBrowseLoad = useCallback((deck: DeckId) => {
        const entry: QueuedDeckLoad = { source: currentBrowseDeckSource(), label: browseItem.name };
        queuedLoadsRef.current = { ...queuedLoadsRef.current, [deck]: entry };
        setQueuedLoads({ ...queuedLoadsRef.current });
        setMediaStatus({
            message: `Queued "${browseItem.name}" for Deck ${deck}. It will load automatically once recording finishes.`,
        });
    }, [browseItem.name, currentBrowseDeckSource]);

    const clearQueuedLoad = useCallback((deck: DeckId) => {
        queuedLoadsRef.current = { ...queuedLoadsRef.current, [deck]: null };
        setQueuedLoads({ ...queuedLoadsRef.current });
        setMediaStatus({ message: `Cleared queued load for Deck ${deck}.` });
    }, []);

    const isAudioUnlocked = () => localUnlock.current && djAudioRef.current?.ctx.state === 'running';
    const unlockDjAudio = async () => {
        const hostContext = detectHostAudioContext();
        const activation = readUserActivationState();
        const attempt = syncUnlockAudioContextWithPromise();
        const diag = recordAudioStartupDiagnostic({
            source: 'dj',
            action: 'enable_dj_audio',
            hostContext,
            userActivationActive: activation.isActive,
            userActivationEver: activation.hasBeenActive,
            contextStateBefore: attempt.stateBefore,
            contextStateAfter: attempt.ctx?.state ?? 'unavailable',
            resumeTimedOut: false,
            sourceStarted: false,
            outputPeakDbfs: null,
            signalStatus: 'pending',
            blockedByHost: false,
            error: attempt.error,
        });
        try {
            const resumed = await resumeAudioContextBounded(attempt.ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                existingResume: attempt.resumePromise,
            });
            if (!attempt.ctx || resumed.state !== 'running') {
                localUnlock.current = false;
                const reason = resumed.error ?? `AudioContext stayed "${resumed.state}".`;
                const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                    contextStateAfter: resumed.state,
                    resumeTimedOut: resumed.timedOut,
                    signalStatus: 'context_locked',
                    blockedByHost: hostContext === 'embedded',
                    error: reason,
                });
                if (updated) setDjAudioDiagnostic(updated);
                setTransitionStatus(
                    hostContext === 'embedded'
                        ? 'DJ audio unlock was blocked in this embedded pane. Use Open in browser.'
                        : `DJ audio is still locked (${reason}).`,
                );
                return false;
            }
            const audio = await ensureDjAudio(attempt.ctx);
            localUnlock.current = audio.ctx.state === 'running';
            const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: audio.ctx.state,
                signalStatus: localUnlock.current ? 'pending' : 'context_locked',
                blockedByHost: !localUnlock.current && hostContext === 'embedded',
                error: localUnlock.current ? null : 'DJ audio is still locked.',
            });
            if (updated) setDjAudioDiagnostic(updated);
            setTransitionStatus(localUnlock.current ? 'DJ audio unlocked locally. Neither deck was started.' : 'DJ audio is still locked.');
            return localUnlock.current;
        } catch (err) {
            localUnlock.current = false;
            const reason = err instanceof Error ? err.message : 'Could not unlock DJ audio.';
            const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: attempt.ctx?.state ?? 'unavailable',
                signalStatus: 'context_locked',
                blockedByHost: hostContext === 'embedded',
                error: reason,
            });
            if (updated) setDjAudioDiagnostic(updated);
            setTransitionStatus(
                hostContext === 'embedded'
                    ? 'DJ audio unlock failed in this embedded pane. Use Open in browser.'
                    : 'Could not unlock DJ audio. Check your browser’s audio settings and try again.',
            );
            return false;
        }
    };
    const playDeck = (deck: DeckId, allowUnlock: boolean) => {
        const a = deck === 'A';
        if (mediaRequest.current || (!allowUnlock && !isAudioUnlocked())) return false;
        const item = a ? deckAItem : deckBItem;
        if (item.kind !== 'uploaded') return false;
        if (a ? deckAPlaying : deckBPlaying) return true;
        markCueEvent({ type: 'play_requested', deck, assetId: item.id });

        if (!allowUnlock) {
            const audio = djAudioRef.current;
            const player = a ? audio?.deckA.deck : audio?.deckB.deck;
            if (!audio || audio.ctx.state !== 'running' || !player?.isLoaded()) {
                markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason: 'Audio engine is locked or deck buffer is not loaded.' });
                return false;
            }
            player.play();
            if (!player.isPlaying()) {
                markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason: 'AudioBufferSourceNode did not start.' });
                return false;
            }
            (a ? setDeckAPlaying : setDeckBPlaying)(true);
            markCueEvent({ type: 'source_started', deck, assetId: item.id, trackOffsetSeconds: player.getCurrentTimeSec(), outcome: 'ok' });
            scheduleMasterSignalVerification(deck, item.id, null, audio);
            return true;
        }

        // Local user click: unlock synchronously inside the click gesture and NEVER show as playing until confirmed.
        const hostContext = detectHostAudioContext();
        const activation = readUserActivationState();
        const attempt = syncUnlockAudioContextWithPromise();
        const diag = recordAudioStartupDiagnostic({
            source: 'dj',
            action: `play_deck_${deck}`,
            hostContext,
            userActivationActive: activation.isActive,
            userActivationEver: activation.hasBeenActive,
            contextStateBefore: attempt.stateBefore,
            contextStateAfter: attempt.ctx?.state ?? 'unavailable',
            resumeTimedOut: false,
            sourceStarted: false,
            outputPeakDbfs: null,
            signalStatus: 'pending',
            blockedByHost: false,
            error: attempt.error,
        });

        const startLoadedDeck = (audio: DjAudio) => {
            const channel = a ? audio.deckA : audio.deckB;
            const loaded = a ? loadedUploadARef : loadedUploadBRef;
            if (loaded.current !== item.id || !channel.deck.isLoaded()) {
                channel.deck.load(item.audioBuffer);
                const prevLoop = loopsRef.current[deck];
                if (prevLoop) channel.deck.setLoop(prevLoop);
                loaded.current = item.id;
            }
            channel.deck.play();
            if (!channel.deck.isPlaying()) {
                const reason = `Deck ${deck} audio source failed to start.`;
                const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                    contextStateAfter: audio.ctx.state,
                    sourceStarted: false,
                    signalStatus: 'context_locked',
                    blockedByHost: hostContext === 'embedded',
                    error: reason,
                });
                if (updated) setDjAudioDiagnostic(updated);
                markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason });
                return false;
            }
            localUnlock.current = true;
            const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: audio.ctx.state,
                sourceStarted: true,
                signalStatus: 'pending',
                blockedByHost: false,
                error: null,
            });
            if (updated) setDjAudioDiagnostic(updated);
            (a ? setDeckAPlaying : setDeckBPlaying)(true);
            markCueEvent({ type: 'source_started', deck, assetId: item.id, trackOffsetSeconds: channel.deck.getCurrentTimeSec(), outcome: 'ok' });
            scheduleMasterSignalVerification(deck, item.id, diag.attemptId, audio);
            return true;
        };

        // Fast synchronous path when context is already running inside the gesture.
        if (attempt.ctx && attempt.ctx.state === 'running') {
            const audio = buildDjMixerGraphSync(attempt.ctx);
            return startLoadedDeck(audio);
        }

        // Async bounded unlock path: DO NOT mark deck as playing until ctx.state === 'running' and source starts.
        void resumeAudioContextBounded(attempt.ctx, {
            timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
            existingResume: attempt.resumePromise,
        }).then(async (resumed) => {
            if (!mixerMounted.current) return;
            if (!attempt.ctx || resumed.state !== 'running') {
                localUnlock.current = false;
                const reason = resumed.error ?? `AudioContext stayed "${resumed.state}".`;
                const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                    contextStateAfter: resumed.state,
                    resumeTimedOut: resumed.timedOut,
                    sourceStarted: false,
                    signalStatus: 'context_locked',
                    blockedByHost: hostContext === 'embedded',
                    error: reason,
                });
                if (updated) setDjAudioDiagnostic(updated);
                markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason });
                setTransitionStatus(
                    hostContext === 'embedded'
                        ? `Deck ${deck} did not start: embedded pane blocked audio unlock. Use Open in browser.`
                        : `Deck ${deck} did not start: ${reason}`,
                );
                return;
            }
            const audio = await ensureDjAudio(attempt.ctx);
            if (!mixerMounted.current) return;
            startLoadedDeck(audio);
        }).catch((err) => {
            if (!mixerMounted.current) return;
            localUnlock.current = false;
            const reason = err instanceof Error ? err.message : 'Unable to start DJ audio.';
            const updated = updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: attempt.ctx?.state ?? 'unavailable',
                sourceStarted: false,
                signalStatus: 'context_locked',
                blockedByHost: hostContext === 'embedded',
                error: reason,
            });
            if (updated) setDjAudioDiagnostic(updated);
            markCueEvent({ type: 'play_failed', deck, assetId: item.id, outcome: 'failed', reason });
        });
        return true;
    };
    const prepareCue = (deck: DeckId) => {
        const a = deck === 'A';
        const item = a ? deckAItem : deckBItem;
        if (transitionRef.current || mediaRequest.current || (a ? deckAPlaying : deckBPlaying)) return `Stop Deck ${deck} before preparing cue 1.`;
        if (item.kind !== 'uploaded' || item.bpm === null || item.downbeatSec === null) return `Verify Deck ${deck}'s grid first. Set its first downbeat in seconds.`;
        const leader = a ? deckBItem : deckAItem;
        if (leader.kind !== 'uploaded' || leader.downbeatSec === null || leader.bpm === null) return 'Verify the lead deck’s BPM and first downbeat first.';
        const rate = (a ? bpmB : bpmA) / (item.bpm * (a ? pitchRateA : pitchRateB));
        if (rate < 0.5 || rate > 2) return 'Cue tempo is outside the deck speed range.';
        const cue = (a ? hotcuesA : hotcuesB)[0] ?? item.downbeatSec;
        cancelPhaseJump();
        setTempoSyncA(false); setTempoSyncB(false);
        (a ? setDeckASpeed : setDeckBSpeed)(rate);
        (a ? setHotcuesA : setHotcuesB)(values => [cue, ...values.slice(1)]);
        const player = a ? djAudioRef.current?.deckA.deck : djAudioRef.current?.deckB.deck;
        player?.seek(cue);
        setCuedFollower(deck);
        setFaderPosition(a ? 1 : -1);
        markCueEvent({ type: 'cue', deck, assetId: item.id, trackOffsetSeconds: cue, label: 'prepare_cue_1' });
        return `Deck ${deck} prepared at cue 1 (${cue.toFixed(3)} s), matched to ${(a ? bpmB : bpmA).toFixed(1)} BPM. Only the leader is on the master.`;
    };
    const gridSummary = [deckAItem, deckBItem].map((item, i) => {
        const label = i ? 'B' : 'A';
        if (item.kind !== 'uploaded') return `${label}: ${item.bpm} BPM (pattern)`;
        if (item.downbeatSec === null) return `${label}: ${item.bpm ?? 'unknown'} BPM, downbeat not set`;
        const tag = item.gridSource === 'verified-demo' ? 'verified' : 'unverified manual';
        return `${label}: ${item.bpm ?? 'unknown'} BPM, downbeat ${item.downbeatSec} s (${tag})`;
    }).join('; ');
    const editState = (): DjDeckEditState => {
        const read = (item: LibraryItem, cues: (number | null)[]) => ({
            assetKey: item.kind === 'uploaded' ? item.id : null, durationSec: item.kind === 'uploaded' ? item.audioBuffer.duration : 0,
            bpm: item.bpm, downbeatSec: item.kind === 'uploaded' ? item.downbeatSec : null, cues: [...cues],
        });
        return { A: read(deckAItem, hotcuesA), B: read(deckBItem, hotcuesB) };
    };
    const stageEdits = (raw: unknown) => {
        if (editReview || sourceReview) return 'Apply or discard the open deck edit draft first.';
        const built = buildDjDeckEditPlan(raw);
        if (!built.ok) return built.message;
        const base = editState(), result = previewDjDeckEdits(built.plan, base);
        if (!result.ok) return result.message;
        setEditReview({ plan: built.plan, base, generation: sourceGeneration.current });
        return 'Deck edit draft ready for review. Nothing has changed.';
    };
    const stageEditJson = (json: string) => {
        if (json.length > 4096) return 'Deck edit plan is too large.';
        try { const data = JSON.parse(json); return stageEdits(data?.result?.plan ?? data?.plan ?? data); }
        catch { return 'Paste a version 1 deck edit plan or a dj_plan_deck_edits result.'; }
    };
    const editsStale = !!editReview && JSON.stringify(editReview.base) !== JSON.stringify(editState());
    const editsBusy = !active || mediaBusy || recordingActive || !!transition || deckAPlaying || deckBPlaying;
    const sourceStamp = JSON.stringify([deckAItem.id, deckBItem.id, loops, hotcuesA, hotcuesB, gridSummary, uploadedTracks.map(t => t.id)]);
    const sourceGuard = useRef({ stamp: sourceStamp, stopped: false });
    useLayoutEffect(() => { sourceGuard.current = { stamp: sourceStamp, stopped: active && !deckAPlaying && !deckBPlaying && !recordingActive && !transition }; },
        [sourceStamp, active, deckAPlaying, deckBPlaying, recordingActive, transition]);
    const resolveSource = (id: string) => uploadedTracks.filter(t => t.origin.kind === 'cc0-demo' ? t.id === id :
        t.origin.permission === 'user-confirmed-mix' && t.origin.catalogId === id && !!getDjDownload(id));
    const stageSource = (json: string) => {
        if (sourceReview || editReview) return 'Apply or discard the open deck edit draft first.';
        let raw;
        try { if (json.length > 4096) throw Error(); raw = JSON.parse(json); } catch { return 'Paste a version 1 source/loop plan.'; }
        const result = buildDjSourceLoopPlan(raw?.result?.plan ?? raw?.plan ?? raw);
        if (!result.ok) return result.message;
        const plan = result.plan, current = plan.deck === 'A' ? deckAItem : deckBItem;
        const demo = demoTracks.find(t => t.id === plan.sourceId);
        const matches = plan.sourceId ? resolveSource(plan.sourceId) : [];
        if (matches.length > 1) return 'Multiple local imports match the catalog credit. Select a unique recording first.';
        const target = plan.sourceId ? matches[0] : current.kind === 'uploaded' ? current : undefined;
        if (!target && !demo) return 'Import the credited recording with permission before proposing this edit.';
        if (target?.origin.kind === 'local' && (!target.origin.catalogId || !getDjDownload(target.origin.catalogId) || target.origin.permission !== 'user-confirmed-mix'))
            return 'Import the credited recording with permission before proposing this edit.';
        if (plan.loop && target && !validateDjLoopDuration(plan.loop, target.audioBuffer.duration)) return 'Loop is outside the recording.';
        setSourceReview({ plan, title: target?.name ?? demo!.title, stamp: sourceStamp, generation: sourceGeneration.current });
        return 'Source and loop draft ready for review. Nothing has changed.';
    };
    const applySource = async () => {
        if (!sourceReview || editsBusy || mediaRequest.current) return;
        const { plan, stamp, generation } = sourceReview;
        const safe = () => mixerMounted.current && sourceGuard.current.stopped && sourceGuard.current.stamp === stamp &&
            generation === sourceGeneration.current && !recordingLock.current && !transitionRef.current &&
            !djAudioRef.current?.deckA.deck.isPlaying() && !djAudioRef.current?.deckB.deck.isPlaying();
        if (!safe()) { setSourceNotice('Deck state changed. Review a fresh plan.'); return; }
        const request = new AbortController(); mediaRequest.current = demoLoadRequest.current = request; setMediaBusy(true);
        const timeout = window.setTimeout(() => request.abort(), 30_000);
        try {
            const current = plan.deck === 'A' ? deckAItem : deckBItem;
            let target = plan.sourceId ? resolveSource(plan.sourceId)[0] : current.kind === 'uploaded' ? current : undefined;
            let add = false;
            if (!target) {
                const demo = demoTracks.find(t => t.id === plan.sourceId);
                if (!demo) throw Error('missing');
                target = await decodeDemo(demo, request.signal, uploadedTracks.reduce((sum, t) => sum + djPcmBytes(t.audioBuffer), 0)); add = true;
            }
            if (!safe() || request.signal.aborted || (plan.loop && !validateDjLoopDuration(plan.loop, target.audioBuffer.duration))) throw Error('stale or invalid');
            const track = target;
            if (add) setUploadedTracks(previous => [...previous, track]);
            if (current.id !== track.id) assignDeckSource(plan.deck, { kind: 'uploaded', id: track.id }, 'verified-demo');
            if (plan.loop) {
                rememberLoop(plan.deck, plan.loop);
                if (current.id === track.id) (plan.deck === 'A' ? djAudioRef.current?.deckA : djAudioRef.current?.deckB)?.deck.setLoop(plan.loop);
            }
            chatPreview.current = null; setCuedFollower(null); setSourceReview(null); setSourceNotice('Approved deck changes applied. Playback is stopped.');
        } catch { if (mixerMounted.current) setSourceNotice('Not applied. Check the recording, loop bounds and current deck, then review again.'); }
        finally {
            window.clearTimeout(timeout);
            if (mediaRequest.current === request) { mediaRequest.current = null; if (mixerMounted.current) setMediaBusy(false); }
            if (demoLoadRequest.current === request) demoLoadRequest.current = null;
        }
    };
    const applyEdits = () => {
        if (!editReview || editsBusy || editsStale || editReview.generation !== sourceGeneration.current ||
            mediaRequest.current || recordingLock.current || transitionRef.current || djAudioRef.current?.deckA.deck.isPlaying() || djAudioRef.current?.deckB.deck.isPlaying()) return 'Decks changed or are busy. Review again.';
        const preview = previewDjDeckEdits(editReview.plan, editState());
        if (!preview.ok) return preview.message;
        // Commit only after all edits validate. Do not seek, unlock, play or load either deck.
        const grids = new Map(editReview.plan.edits.filter(e => e.type === 'set_grid').map(e => [editReview.base[e.deck].assetKey, e]));
        if (grids.size) setUploadedTracks(items => items.map(item => {
            const grid = grids.get(item.id);
            return grid ? { ...item, gridSource: 'user-grid', bpm: grid.bpm ?? item.bpm, bpmSource: grid.bpm === undefined ? item.bpmSource : 'user',
                downbeatSec: grid.downbeatSec ?? item.downbeatSec } : item;
        }));
        for (const deck of ['A', 'B'] as const) if (editReview.plan.edits.some(e => e.type === 'set_cue' && e.deck === deck))
            (deck === 'A' ? setHotcuesA : setHotcuesB)(preview.after[deck].cues);
        chatPreview.current = null; setCuedFollower(null); setEditReview(null);
        return 'Deck edits applied. Both decks are stopped.';
    };
    const toggleTabCapture = useCallback(async (deck: DeckId) => {
        if (recordingLock.current) {
            setMediaStatus({ message: 'Stop or cancel the recording before capturing tab audio.', error: true });
            return;
        }
        const currentRef = deck === 'A' ? tabSessionARef : tabSessionBRef;
        if (currentRef.current?.active) {
            stopTabCapture(deck);
            (deck === 'A' ? setDeckAPlaying : setDeckBPlaying)(false);
            setMediaStatus({ message: `Stopped live tab audio on Deck ${deck}.` });
            return;
        }
        cancelPendingDemo('Set load cancelled before tab capture.');
        cancelPhaseJump();
        try {
            const audio = await ensureDjAudio();
            if (audio.ctx.state === 'suspended') await audio.ctx.resume();
            localUnlock.current = audio.ctx.state === 'running';
            const channel = deck === 'A' ? audio.deckA : audio.deckB;
            channel.deck.pause();
            const session = await openDjTabAudioStream(audio.ctx, channel.input, {
                onEnded: () => {
                    if (!mixerMounted.current) return;
                    if (deck === 'A') {
                        tabSessionARef.current = null;
                        setTabLabelA(null);
                        setDeckAPlaying(false);
                    } else {
                        tabSessionBRef.current = null;
                        setTabLabelB(null);
                        setDeckBPlaying(false);
                    }
                    setMediaStatus({ message: `Browser tab share ended on Deck ${deck}.` });
                },
            });
            currentRef.current = session;
            clearDeckPads(deck);
            if (deck === 'A') {
                setPadModeA('sampler');
                setShiftA(false);
                setTabLabelA(session.label);
                setDeckAPlaying(true);
            } else {
                setPadModeB('sampler');
                setShiftB(false);
                setTabLabelB(session.label);
                setDeckBPlaying(true);
            }
            setMediaStatus({ message: `${session.label} routed live to Deck ${deck} EQ, Filter & FX.` });
        } catch (error) {
            setMediaStatus({
                message: error instanceof Error ? error.message : 'Could not capture browser tab audio.',
                error: true,
            });
        }
    }, [cancelPendingDemo, cancelPhaseJump, clearDeckPads, ensureDjAudio, stopTabCapture]);

    const handleBeginScratch = useCallback((deck: DeckId) => {
        cancelPhaseJump();
        const channel = deck === 'A' ? djAudioRef.current?.deckA : djAudioRef.current?.deckB;
        if (channel?.deck.isLoaded()) {
            channel.deck.beginScratch();
        }
    }, [cancelPhaseJump]);

    const handleScrubScratch = useCallback((deck: DeckId, deltaSec: number, dtSec: number) => {
        const channel = deck === 'A' ? djAudioRef.current?.deckA : djAudioRef.current?.deckB;
        if (!channel?.deck.isLoaded()) return;
        const pos = channel.deck.scrubScratch(deltaSec, dtSec);
        const dur = channel.deck.getDurationSec();
        setDeckPlayhead((prev) =>
            deck === 'A' ? { ...prev, posA: pos, durA: dur } : { ...prev, posB: pos, durB: dur },
        );
    }, []);

    const handleEndScratch = useCallback((deck: DeckId) => {
        const channel = deck === 'A' ? djAudioRef.current?.deckA : djAudioRef.current?.deckB;
        if (channel?.deck.isLoaded()) {
            channel.deck.endScratch();
        }
    }, []);

    const handleSpinback = useCallback((deck: DeckId) => {
        cancelPhaseJump();
        const channel = deck === 'A' ? djAudioRef.current?.deckA : djAudioRef.current?.deckB;
        if (channel?.deck.isLoaded()) {
            channel.deck.spinback((landed) => {
                const dur = channel.deck.getDurationSec();
                setDeckPlayhead((prev) =>
                    deck === 'A' ? { ...prev, posA: landed, durA: dur } : { ...prev, posB: landed, durB: dur },
                );
            });
            return;
        }
        triggerReverbExit(deck);
    }, [cancelPhaseJump, triggerReverbExit]);

    const handleJogBend = useCallback((deck: DeckId, bendRatio: number) => {
        if (deck === 'A') {
            setJogBendA(bendRatio);
            djAudioRef.current?.deckA.deck.setJogBend(bendRatio);
        } else {
            setJogBendB(bendRatio);
            djAudioRef.current?.deckB.deck.setJogBend(bendRatio);
        }
    }, []);

    const handleListenPreview = useCallback(async (input: {
        target: 'A' | 'B' | 'transition';
        from?: 'A' | 'B';
        bars?: 2 | 4 | 8;
        style?: DjSmartTransitionStyle;
    }): Promise<DjPreListenResult> => {
        const audio = djAudioRef.current;
        return renderDjPreviewWav({
            target: input.target,
            from: input.from ?? 'A',
            bars: input.bars ?? 4,
            style: input.style ?? transitionStyle,
            deckA: {
                name: deckAName,
                buffer: deckAItem.kind === 'uploaded' ? deckAItem.audioBuffer : null,
                bpm: deckAItem.bpm ?? bpm,
                downbeatSec: deckAItem.kind === 'uploaded' ? deckAItem.downbeatSec : 0,
                positionSec: audio?.deckA.deck.getCurrentTimeSec() ?? 0,
                playbackRate: deckASpeed * pitchRateA,
                eqFx: {
                    low: deckAEqLow,
                    mid: deckAEqMid,
                    high: deckAEqHigh,
                    killLow: killLowA,
                    killMid: killMidA,
                    killHigh: killHighA,
                    filter: deckAFilter,
                    echo: echoA,
                    reverb: reverbA,
                    flanger: flangerA,
                    roll: rollA,
                },
            },
            deckB: {
                name: deckBName,
                buffer: deckBItem.kind === 'uploaded' ? deckBItem.audioBuffer : null,
                bpm: deckBItem.bpm ?? bpm,
                downbeatSec: deckBItem.kind === 'uploaded' ? deckBItem.downbeatSec : 0,
                positionSec: audio?.deckB.deck.getCurrentTimeSec() ?? 0,
                playbackRate: deckBSpeed * pitchRateB,
                eqFx: {
                    low: deckBEqLow,
                    mid: deckBEqMid,
                    high: deckBEqHigh,
                    killLow: killLowB,
                    killMid: killMidB,
                    killHigh: killHighB,
                    filter: deckBFilter,
                    echo: echoB,
                    reverb: reverbB,
                    flanger: flangerB,
                    roll: rollB,
                },
            },
        });
    }, [
        bpm,
        deckAEqHigh,
        deckAEqLow,
        deckAEqMid,
        deckAFilter,
        deckAItem,
        deckAName,
        deckASpeed,
        deckBEqHigh,
        deckBEqLow,
        deckBEqMid,
        deckBFilter,
        deckBItem,
        deckBName,
        deckBSpeed,
        echoA,
        echoB,
        flangerA,
        flangerB,
        killHighA,
        killHighB,
        killLowA,
        killLowB,
        killMidA,
        killMidB,
        pitchRateA,
        pitchRateB,
        reverbA,
        reverbB,
        rollA,
        rollB,
        transitionStyle,
    ]);

    // ── HybridDjEnginePort adapter (DJ4.63–64) ──
    // Exposes the frozen HybridDjEnginePort as the API boundary for remote
    // control. When a hybridEngine is passed in, it is used directly and
    // subscribed to; otherwise a local AudioDeck-backed adapter is used.
    const enginePortRef = useRef<HybridDjEnginePort | null>(null);
    enginePortRef.current = hybridEngine ?? {
        getSnapshot(): HybridMasterSnapshot {
            const audio = djAudioRef.current;
            const crossfader = (crossfaderRef.current + 1) / 2;
            const deckSnapshot = (deckId: DjDeckId): HybridDeckSnapshot => {
                const isA = deckId === 'A';
                const item = isA ? deckAItem : deckBItem;
                const playing = isA ? deckAPlaying : deckBPlaying;
                const channel = audio ? (isA ? audio.deckA : audio.deckB) : null;
                const deckPlayer = channel?.deck;
                const eq = isA ? { low: deckAEqLow, mid: deckAEqMid, high: deckAEqHigh } : { low: deckBEqLow, mid: deckBEqMid, high: deckBEqHigh };
                return {
                    deck: deckId,
                    trackId: item.kind === 'uploaded' ? item.id : null,
                    title: item.name,
                    playing: playing && item.kind === 'uploaded',
                    mode: 'stereo' as DeckPlaybackMode,
                    bpm: item.bpm ?? null,
                    effectiveBpm: item.bpm ?? null,
                    musicalKey: null,
                    camelotKey: null,
                    keyLock: false,
                    positionSec: deckPlayer?.getCurrentTimeSec?.() ?? 0,
                    durationSec: deckPlayer?.getDurationSec?.() ?? 0,
                    cueSec: null,
                    loopActive: false,
                    eq,
                    filter: isA ? deckAFilter : deckBFilter,
                    fader: isA ? deckAFader : deckBFader,
                    stems: Object.fromEntries(DJ_STEM_IDS.map(stem => [stem, { muted: false, solo: false, gain: 1 }])) as Record<DjStemId, DeckStemControlState>,
                    onAir: playing && item.kind === 'uploaded',
                };
            };
            return {
                crossfader,
                deckA: deckSnapshot('A'),
                deckB: deckSnapshot('B'),
                codeStemsActive: [],
                transitionState: transitionRef.current ? 'running' : 'idle',
                transitionStyle: null,
                cueIsolated: false,
                recordingActive,
                recordingElapsedSec: 0,
            };
        },
        subscribe(_listener: (snapshot: HybridMasterSnapshot) => void): () => void {
            void _listener;
            // Port is polled via getSnapshot, not push-based.
            return () => {};
        },
        async loadTrack(deck: DjDeckId, trackId: string): Promise<{ ok: boolean; reason?: string }> {
            const audio = djAudioRef.current;
            if (!audio) return { ok: false, reason: 'audio_not_ready' };
            const track = demoTracks.find(t => t.id === trackId);
            if (!track) return { ok: false, reason: 'track_not_found' };
            try {
                const bytes = await readShippedDjTrack(track, new AbortController().signal);
                const audioBuffer = await new OfflineAudioContext(1, 1, DJ_FILE_DECODE_SAMPLE_RATE).decodeAudioData(bytes);
                const channel = deck === 'A' ? audio.deckA : audio.deckB;
                channel.deck.load(audioBuffer);
                return { ok: true };
            } catch {
                return { ok: false, reason: 'decode_failed' };
            }
        },
        setDeckMode(_deck: DjDeckId, _mode: DeckPlaybackMode): { ok: boolean; reason?: string } {
            void _deck;
            void _mode;
            return { ok: true }; // AudioDeck is stereo-only; mode is a no-op
        },
        setStemState(_deck: DjDeckId, _stem: DjStemId, _patch: Partial<DeckStemControlState>): { ok: boolean; reason?: string } {
            void _deck;
            void _stem;
            void _patch;
            return { ok: true }; // AudioDeck has no stem model
        },
        restoreAllStems(_deck: DjDeckId): { ok: boolean; reason?: string } {
            void _deck;
            return { ok: true };
        },
        setKeyLock(_deck: DjDeckId, _enabled: boolean): { ok: boolean; reason?: string } {
            void _deck;
            void _enabled;
            return { ok: true }; // AudioDeck has no key lock
        },
        setDeckPlay(deck: DjDeckId, playing: boolean): boolean {
            if (!playing) {
                const audio = djAudioRef.current;
                const player = deck === 'A' ? audio?.deckA.deck : audio?.deckB.deck;
                player?.pause();
                if (deck === 'A') setDeckAPlaying(false);
                else setDeckBPlaying(false);
                return true;
            }
            return playDeck(deck, false);
        },
        setCrossfader(value: number): void {
            setFaderPosition(value);
        },
        scheduleHybridTransition(input: { from: DjDeckId; bars: DjTransitionBarsV4; style: DjTransitionStyleV4; targetBar?: number; meter?: string }): { ok: boolean; targetAudioTime?: number; reason?: string } {
            const intent: DjTransitionIntent = { version: 1, from: input.from, bars: input.bars as DjTransitionIntent['bars'] };
            const prepared = prepareTransition(intent);
            if (!prepared.ready) return { ok: false, reason: prepared.note };
            const confirmed = confirmTransition(intent, prepared.stamp);
            if (!confirmed) return { ok: false, reason: 'transition_not_confirmed' };
            return { ok: true, targetAudioTime: prepared.plan?.when ?? null };
        },
        cancelTransition(reason?: string): void {
            cancelTransition(reason ?? 'cancelled');
        },
        stopAllDecks(): void {
            stopDjDecks();
        },
    };

    // Subscribe to the hybrid engine when it is passed in, so the port stays
    // live even though snapshots are polled via getSnapshot.
    useEffect(() => {
        if (!hybridEngine) return;
        const unsub = hybridEngine.subscribe(() => {
            // Hybrid engine drives its own state; tick a render so the port's
            // getSnapshot is re-polled on every engine update.
            setDjAudioVersion((v) => v + 1);
        });
        return () => unsub();
    }, [hybridEngine, setDjAudioVersion]);

    React.useImperativeHandle(actionsRef, (): DjLocalActions => ({
        view() {
            const visibleDeck = (item: LibraryItem, playing: boolean): DjDeckView => {
                if (item.kind !== 'uploaded' || item.origin.kind !== 'cc0-demo' || (item.id !== 'dj-demo-extended' && item.id !== 'dj-demo-drama')) {
                    return { assetId: null, playing, bpm: null, bpmSource: null };
                }
                return { assetId: item.id, playing, bpm: item.bpm, bpmSource: item.bpm === null ? null : item.bpmSource ?? 'declared' };
            };
            const plan = transitionRef.current, audio = djAudioRef.current;
            return { crossfader: (crossfaderRef.current + 1) / 2, decks: {
                A: visibleDeck(deckAItem, !!audio?.deckA.deck.isActivelySounding() || (deckAPlaying && deckAItem.kind === 'synthetic')),
                B: visibleDeck(deckBItem, !!audio?.deckB.deck.isActivelySounding() || (deckBPlaying && deckBItem.kind === 'synthetic')),
            }, automation: !plan || !audio ? (smartFadeRafRef.current !== null ? 'running' : 'idle') : audio.ctx.currentTime < plan.when ? 'scheduled' : 'running' };
        },
        ready(plan) {
            if (!approvedSetPlan || plan.decks.A !== approvedSetPlan.decks.A || plan.decks.B !== approvedSetPlan.decks.B ||
                plan.transition.from !== approvedSetPlan.transition.from || plan.transition.bars !== approvedSetPlan.transition.bars || transitionRef.current) return false;
            const prepared = prepareTransition({ version: 1, ...plan.transition });
            return prepared.ready && prepared.preparedCue !== null;
        },
        cancelRemote() { cancelTransition('IDE transition cancelled: pairing revoked.', 'revoked'); },
        isAudioUnlocked, play: (deck, allowUnlock) => {
            if (hybridEngine) return enginePortRef.current!.setDeckPlay(deck, true);
            return playDeck(deck, allowUnlock);
        }, stop: stopDjDecks,
        perform(intent) {
            if (!isAudioUnlocked()) return false;
            return enginePortRef.current!.scheduleHybridTransition({
                from: intent.from,
                bars: intent.bars,
                style: 'eq_bass_swap' as DjTransitionStyleV4,
            }).ok;
        },
        async listenPreview(action) {
            const res = await handleListenPreview(action);
            return {
                ok: res.ok,
                message: res.message,
                audioUrl: res.audioUrl ?? res.previewUrl,
                wavBlob: res.wavBlob,
                peakDbfs: res.peakDbfs ?? null,
            };
        },
        async playPreview(wav, onEnded) {
            return cuePlayback.current?.playPreview(wav, onEnded) ?? {
                ok: false, message: 'Open the DJ workspace to play this preview.',
            };
        },
        stopPreview() { cuePlayback.current?.stopPreview(); },
        setMixerEqFx(action) {
            const isA = action.deck !== 'B';
            const applied: string[] = [];
            if (action.low !== undefined) {
                const v = clamp(action.low, 0, 1);
                (isA ? setDeckAEqLow : setDeckBEqLow)(v);
                markCueEvent({ type: 'eq', deck: isA ? 'A' : 'B', control: 'low', value: v });
                applied.push(`low ${Math.round(v * 100)}%`);
            }
            if (action.mid !== undefined) {
                const v = clamp(action.mid, 0, 1);
                (isA ? setDeckAEqMid : setDeckBEqMid)(v);
                markCueEvent({ type: 'eq', deck: isA ? 'A' : 'B', control: 'mid', value: v });
                applied.push(`mid ${Math.round(v * 100)}%`);
            }
            if (action.high !== undefined) {
                const v = clamp(action.high, 0, 1);
                (isA ? setDeckAEqHigh : setDeckBEqHigh)(v);
                markCueEvent({ type: 'eq', deck: isA ? 'A' : 'B', control: 'high', value: v });
                applied.push(`high ${Math.round(v * 100)}%`);
            }
            if (action.killLow !== undefined) {
                maybeInvalidateTransition({ kind: 'kill_low', deck: isA ? 'A' : 'B' });
                (isA ? setKillLowA : setKillLowB)(action.killLow);
                markCueEvent({ type: 'eq', deck: isA ? 'A' : 'B', control: 'kill_low', value: action.killLow ? 1 : 0 });
                applied.push(action.killLow ? 'low killed' : 'low restored');
            }
            if (action.killMid !== undefined) {
                (isA ? setKillMidA : setKillMidB)(action.killMid);
                markCueEvent({ type: 'eq', deck: isA ? 'A' : 'B', control: 'kill_mid', value: action.killMid ? 1 : 0 });
                applied.push(action.killMid ? 'mid killed' : 'mid restored');
            }
            if (action.killHigh !== undefined) {
                (isA ? setKillHighA : setKillHighB)(action.killHigh);
                markCueEvent({ type: 'eq', deck: isA ? 'A' : 'B', control: 'kill_high', value: action.killHigh ? 1 : 0 });
                applied.push(action.killHigh ? 'high killed' : 'high restored');
            }
            if (action.filter !== undefined) {
                const v = clamp(action.filter, 0, 1);
                maybeInvalidateTransition({ kind: 'filter', deck: isA ? 'A' : 'B' });
                (isA ? setDeckAFilter : setDeckBFilter)(v);
                markCueEvent({ type: 'fx', deck: isA ? 'A' : 'B', control: 'filter', value: v });
                applied.push(`filter ${Math.round(v * 100)}%`);
            }
            if (action.fader !== undefined) {
                maybeInvalidateTransition({ kind: 'channel_fader', deck: isA ? 'A' : 'B' });
                (isA ? setDeckAFader : setDeckBFader)(clamp(action.fader, 0, 1));
                applied.push(`fader ${Math.round(action.fader * 100)}%`);
            }
            if (action.crossfader !== undefined) {
                moveCrossfader(action.crossfader);
                applied.push(`crossfader ${action.crossfader.toFixed(2)}`);
            }
            if (action.echo !== undefined) {
                const v = clamp(action.echo, 0, 1);
                maybeInvalidateTransition({ kind: 'fx_send', deck: isA ? 'A' : 'B', fx: 'echo' });
                (isA ? setEchoA : setEchoB)(v);
                markCueEvent({ type: 'fx', deck: isA ? 'A' : 'B', control: 'echo', value: v });
                applied.push(`echo ${Math.round(v * 100)}%`);
            }
            if (action.reverb !== undefined) {
                const v = clamp(action.reverb, 0, 1);
                maybeInvalidateTransition({ kind: 'fx_send', deck: isA ? 'A' : 'B', fx: 'reverb' });
                (isA ? setReverbA : setReverbB)(v);
                markCueEvent({ type: 'fx', deck: isA ? 'A' : 'B', control: 'reverb', value: v });
                applied.push(`reverb ${Math.round(v * 100)}%`);
            }
            if (action.flanger !== undefined) {
                const v = clamp(action.flanger, 0, 1);
                (isA ? setFlangerA : setFlangerB)(v);
                markCueEvent({ type: 'fx', deck: isA ? 'A' : 'B', control: 'flanger', value: v });
                applied.push(`flanger ${Math.round(v * 100)}%`);
            }
            if (action.roll !== undefined) {
                (isA ? setRollA : setRollB)(action.roll);
                markCueEvent({ type: 'fx', deck: isA ? 'A' : 'B', control: 'roll', value: action.roll ? 1 : 0 });
                applied.push(`roll ${action.roll ? 'on' : 'off'}`);
            }
            return {
                ok: true,
                message: `Deck ${isA ? 'A' : 'B'} updated: ${applied.join(', ') || 'unchanged'}.`,
            };
        },
        controlTurntable(action) {
            const isA = action.deck === 'A';
            const item = isA ? deckAItem : deckBItem;
            const audioDeck = isA ? djAudioRef.current?.deckA.deck : djAudioRef.current?.deckB.deck;

            switch (action.command) {
                case 'play': {
                    if (isA ? deckAIsUploaded : deckBIsUploaded) {
                        const ok = playDeck(action.deck, true);
                        return { ok, message: ok ? `Deck ${action.deck} playing.` : `Load a track on Deck ${action.deck} first.` };
                    }
                    void beginAudioInit();
                    (isA ? setDeckAPlaying : setDeckBPlaying)(true);
                    return { ok: true, message: `Deck ${action.deck} pattern started.` };
                }
                case 'pause': {
                    cancelPhaseJump();
                    audioDeck?.pause();
                    (isA ? setDeckAPlaying : setDeckBPlaying)(false);
                    return { ok: true, message: `Deck ${action.deck} paused.` };
                }
                case 'sync': return matchBeats(isA ? 'B' : 'A');
                case 'spinback': {
                    handleSpinback(action.deck);
                    return { ok: true, message: `Triggered vinyl spinback on Deck ${action.deck}.` };
                }
                case 'seek': {
                    if (!audioDeck?.isLoaded() || action.value === undefined) {
                        return { ok: false, message: `Load an audio recording on Deck ${action.deck} to seek.` };
                    }
                    cancelPhaseJump();
                    audioDeck.seek(action.value);
                    return { ok: true, message: `Deck ${action.deck} seeked to ${action.value.toFixed(2)}s.` };
                }
                case 'hotcue': {
                    const slot = clamp(Math.round((action.value ?? 1) - 1), 0, 3);
                    if (item.kind !== 'uploaded') {
                        return { ok: false, message: `Load an audio recording on Deck ${action.deck} to use hot cues.` };
                    }
                    const cue = (isA ? hotcuesA : hotcuesB)[slot];
                    handlePadPress(action.deck, slot, 'hotcue');
                    return { ok: true, message: `${cue == null ? 'Set' : 'Recalled'} Hot Cue ${slot + 1} on Deck ${action.deck}.` };
                }
                case 'loop': {
                    const beats = action.value ?? 4;
                    if (!audioDeck?.isLoaded()) {
                        return { ok: false, message: `Load an audio recording on Deck ${action.deck} to set a beat loop.` };
                    }
                    const effBpm = item.bpm ?? bpm;
                    const beatSec = 60 / clamp(effBpm, 40, 240);
                    const startSec = audioDeck.getCurrentTimeSec();
                    const endSec = Math.min(audioDeck.getDurationSec(), startSec + beats * beatSec);
                    if (endSec <= startSec + 0.05) {
                        return { ok: false, message: 'Loop exceeds end of track.' };
                    }
                    const nextLoop: DeckLoop = { enabled: true, startSec, endSec };
                    audioDeck.setLoop(nextLoop);
                    rememberLoop(action.deck, nextLoop);
                    return { ok: true, message: `Engaged ${beats}-beat loop on Deck ${action.deck}.` };
                }
            }
        },
        runSmartTransition(action) {
            const style = action.style ?? 'bass_swap';
            setTransitionStyle(style);
            const intent: DjTransitionIntent = { version: 1, from: action.from, bars: action.bars };

            // 1. Prefer sample-accurate audio-clock beatgrid transition when both file grids are ready
            const checked = prepareTransition(intent);
            if (checked.ready && confirmTransition(intent, checked.stamp, style)) {
                return {
                    ok: true,
                    message: `Scheduled ${action.bars}-bar ${style.replace('_', ' ')} from Deck ${action.from} to Deck ${action.from === 'A' ? 'B' : 'A'}.`,
                };
            }

            // 2. Live smart crossfade for Strudel patterns, Browser Tabs, or tracks without manual downbeat grids
            const fromIsA = action.from === 'A';
            const destDeck: DeckId = fromIsA ? 'B' : 'A';
            void beginAudioInit();
            if (fromIsA && !deckAPlaying) {
                if (deckAIsUploaded) playDeck('A', true);
                else setDeckAPlaying(true);
            }
            if (!fromIsA && !deckBPlaying) {
                if (deckBIsUploaded) playDeck('B', true);
                else setDeckBPlaying(true);
            }
            if (destDeck === 'A' && !deckAPlaying) {
                if (deckAIsUploaded) playDeck('A', true);
                else setDeckAPlaying(true);
            }
            if (destDeck === 'B' && !deckBPlaying) {
                if (deckBIsUploaded) playDeck('B', true);
                else setDeckBPlaying(true);
            }

            const refBpm = clamp(fromIsA ? bpmA : bpmB, 60, 200);
            const durationSec = clamp(action.bars * 4 * (60 / refBpm), 2, 64);
            const startPos = crossfaderRef.current;
            const endPos = fromIsA ? 1 : -1;
            const startedMs = performance.now();

            clearStyleTimers();
            activeTransitionStyleRef.current = style;
            activeTransitionFromRef.current = action.from;
            transitionSnapshotRef.current = captureMixSnapshot();
            setCancelledRecovery(null);
            markCueEvent({ type: 'transition_started', deck: action.from, style, bars: action.bars, outcome: 'ok' });
            applyTransitionCurveStyle(action.from, 0, durationSec, style);
            setTransitionStatus(`Transition running · ${action.bars} bars (${style.replace('_', ' ')}).`);

            const stepFade = () => {
                const elapsedSec = (performance.now() - startedMs) / 1000;
                const t = clamp(elapsedSec / durationSec, 0, 1);
                const pos = startPos + (endPos - startPos) * t;
                setFaderPosition(pos);
                if (t >= 1) {
                    smartFadeRafRef.current = null;
                    transitionSnapshotRef.current = null;
                    markCueEvent({ type: 'transition_completed', deck: action.from, style, bars: action.bars, outcome: 'ok' });
                    setTransitionStatus(`Transition complete. Deck ${destDeck} is on the master.`);
                    onTransitionEnd?.('completed');
                    return;
                }
                smartFadeRafRef.current = requestAnimationFrame(stepFade);
            };
            smartFadeRafRef.current = requestAnimationFrame(stepFade);

            return {
                ok: true,
                message: `Running ${action.bars}-bar ${style.replace('_', ' ')} transition (${action.from} → ${destDeck}).`,
            };
        },
        run(action) {
            switch (action.type) {
                case 'grids': return gridSummary + '. Mark a verified first beat with /dj grid A <seconds> or the grid editor.';
                case 'edit': return stageEditJson(action.json);
                case 'deck': return stageSource(action.json);
                case 'grid': return stageEdits({ version: 1, edits: [{ type: 'set_grid', deck: action.deck, downbeatSec: action.downbeatSec }] });
                case 'play': return playDeck(action.deck, true) ? `Play requested on Deck ${action.deck}.` : 'Load the planned decks before playing.';
                case 'cue': {
                    const current = editState()[action.deck];
                    if (current.cues[0] === null && current.downbeatSec !== null) return stageEdits({ version: 1, edits: [{ type: 'set_cue', deck: action.deck, slot: 1, positionSec: current.downbeatSec }] });
                    return prepareCue(action.deck);
                }
                case 'preview': {
                    const intent: DjTransitionIntent = { version: 1, from: approvedSetPlan?.transition.from ?? 'A', bars: 8 };
                    const review = prepareTransition(intent);
                    chatPreview.current = review.ready ? { intent, stamp: review.stamp } : null;
                    return review.note;
                }
                case 'perform': {
                    const review = chatPreview.current;
                    chatPreview.current = null;
                    return review && confirmTransition(review.intent, review.stamp) ? 'Fade scheduled on the audio clock.' : 'Preview again before performing. Both decks and a verified grid must be ready.';
                }
                case 'stop': stopDjDecks(); return 'DJ decks stopped. No transition is armed.';
                case 'export': return 'Use the local DJ mix recorder: Start recording before the set, Stop recording afterward, then download the WAV, cue sheet and project. Chat does not export audio.';
            }
        },
    }));

    return (
        <div className={`instrument dj-instrument dj-console-pro ${turntableStyles.consoleRoot} min-h-full w-full`}>
            <input
                ref={importAudioRef}
                type="file"
                accept={DJ_FILE_ACCEPT}
                aria-label="Choose local DJ audio"
                className="hidden"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importAudioFile(file);
                    e.currentTarget.value = '';
                }}
            />
            <input
                ref={importBeatgridRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importBeatgridFile(file);
                    e.currentTarget.value = '';
                }}
            />

            <div className="dj-rack">
                <header className="dj-performance-header">
                    <div className="dj-performance-title">
                        <div className="dj-performance-icon">
                            <Activity aria-hidden="true" />
                        </div>
                        <h2>Performance Mixer</h2>
                        <p>Deck A: {deckAName} · Deck B: {deckBName}</p>
                    </div>
                    <div className="dj-performance-readouts">
                        <span data-dj-header-bpm><Gauge aria-hidden="true" />{Math.round(
                            deckAPlaying && !deckBPlaying ? bpmA
                                : deckBPlaying && !deckAPlaying ? bpmB
                                : (deckAItem.bpm !== null ? bpmA : deckBItem.bpm !== null ? bpmB : bpm),
                        )} BPM</span>
                        <span><ListMusic aria-hidden="true" />{browseCount} tracks</span>
                    </div>
                </header>
                <DjHybridMasterHud master={enginePortRef.current!.getSnapshot()} />
                <DjFohEarsHud read={fohEars} active={active} />

                <nav className="dj-surface-switch" aria-label="DJ working surface">
                    {(['A', 'mix', 'B'] as const).map(panel => <button type="button" key={panel}
                        aria-controls={`${djLayerId}-${panel}`} aria-pressed={phonePanel === panel} onClick={() => setPhonePanel(panel)}>
                        {panel === 'mix' ? 'Master mix' : 'Deck ' + panel}
                    </button>)}
                </nav>

                    <div className="dj-mobile-transport" role="region" aria-label="Mobile quick crossfader bar">
                        <button
                            type="button"
                            aria-pressed={deckAPlaying}
                            onClick={() => { if (deckAIsUploaded && !deckAPlaying && !mediaBusy) playDeck('A', true); else toggleDeckAPlay(); }}
                            aria-label="Deck A play or pause"
                        >
                            {deckAPlaying ? 'A ❚❚' : 'A ▶'}
                        </button>
                        <input
                            type="range"
                            min={-1}
                            max={1}
                            step={0.01}
                            value={crossfader}
                            aria-label="Mobile quick crossfader"
                            onChange={(e) => moveCrossfader(Number(e.currentTarget.value))}
                            className="dj-touch-lock dj-native-fader"
                        />
                        <button
                            type="button"
                            aria-pressed={deckBPlaying}
                            onClick={() => { if (deckBIsUploaded && !deckBPlaying && !mediaBusy) playDeck('B', true); else toggleDeckBPlay(); }}
                            aria-label="Deck B play or pause"
                        >
                            {deckBPlaying ? 'B ❚❚' : 'B ▶'}
                        </button>
                    </div>
                <div className="dj-decks" data-surface={phonePanel}>
                    <DeckPanel
                        panelId={`${djLayerId}-A`}
                        deckId="A"
                        accent={GROW.emerald}
                        pattern={!tabLabelA && deckAItem.kind === 'synthetic' ? deckAItem.pattern : undefined}
                        isPlaying={deckAPlaying}
                        bpm={bpmA}
                        bpmKnown={deckAItem.bpm !== null}
                        waveform={!tabLabelA && deckAItem.kind === 'uploaded' ? deckAItem.waveform : undefined}
                        trackName={deckAName}
                        sourceBadge={tabLabelA ? 'Live Tab' : deckAIsUploaded ? 'Audio' : 'Pattern'}
                        durationSec={deckPlayhead.durA}
                        positionSec={deckPlayhead.posA}
                        loop={loops.A}
                        patternIndex={deckAHotcueIndex}
                        onTogglePlay={() => { if (deckAIsUploaded && !deckAPlaying && !mediaBusy) playDeck('A', true); else toggleDeckAPlay(); }}
                        onBeginScratch={() => handleBeginScratch('A')}
                        onScrubScratch={(d, dt) => handleScrubScratch('A', d, dt)}
                        onEndScratch={() => handleEndScratch('A')}
                        onSpinback={() => handleSpinback('A')}
                        onJogBend={(b) => handleJogBend('A', b)}
                        speed={deckASpeed}
                        onSpeedChange={setDeckASpeedFromUi}
                        onSync={() => toggleTempoFollow('A')}
                        onReverbExit={() => triggerReverbExit('A')}
                        tempoSync={tempoSyncA}
                        shift={shiftA}
                        onToggleShift={() => setShiftA((v) => !v)}
                        padMode={padModeA}
                        onPadModeChange={(m) => setPadMode('A', m)}
                        samplerPads={samplerPadsA}
                        fxPads={fxPadsA}
                        padFxAssign={padFxAssignA}
                        onCyclePadFx={(i) => cyclePadFxAssign('A', i)}
                        isUploaded={deckAIsUploaded}
                        loopReady={deckAIsUploaded && deckAItem.bpm !== null && deckAItem.kind === 'uploaded' && deckAItem.downbeatSec !== null}
                        hotcues={hotcuesA}
                        loopPad={loopPadA}
                        isCueActive={cueDeck === 'A'}
                        onToggleCue={() => toggleReference('A')}
                        onPadPress={(i) => handlePadPress('A', i)}
                        jump={beatJump('A')}
                        onPadRelease={(i) => handlePadRelease('A', i)}
                    >
                    <DjKeyLockBadge deck="A" snapshot={enginePortRef.current!.getSnapshot().deckA} onToggle={(enabled) => enginePortRef.current!.setKeyLock('A', enabled)} />
                    <DjStemStrip deck="A" snapshot={enginePortRef.current!.getSnapshot().deckA} recordingActive={recordingActive} onStemState={(stem, patch) => enginePortRef.current!.setStemState('A', stem, patch)} onRestoreAll={() => enginePortRef.current!.restoreAllStems('A')} onModeChange={(mode) => enginePortRef.current!.setDeckMode('A', mode)} />
                </DeckPanel>

                    <MixerPanel
                        channels={<div className="dj-channel-pair" aria-label="Deck channel strips">
                        <ChannelStrip
                            label="A"
                            accent={GROW.emerald}
                            trackName={deckAName}
                            isPlaying={deckAPlaying}
                            level={djAudioVersion ? pcmLevel.a : deckAIsUploaded ? SILENCE_FLOOR_DBFS : null}
                            cueActive={cueDeck === 'A'}
                            onCue={() => toggleReference('A')}
                            trim={deckAVolume}
                            onTrim={setDeckAVolume}
                            fader={deckAFader}
                            onFader={value => { maybeInvalidateTransition({ kind: 'channel_fader', deck: 'A' }); setDeckAFader(value); }}
                            eq={{ low: deckAEqLow, mid: deckAEqMid, high: deckAEqHigh }}
                            onEq={{
                                low: v => { setDeckAEqLow(v); markCueEvent({ type: 'eq', deck: 'A', control: 'low', value: Number(v.toFixed(3)) }); },
                                mid: v => { setDeckAEqMid(v); markCueEvent({ type: 'eq', deck: 'A', control: 'mid', value: Number(v.toFixed(3)) }); },
                                high: v => { setDeckAEqHigh(v); markCueEvent({ type: 'eq', deck: 'A', control: 'high', value: Number(v.toFixed(3)) }); },
                            }}
                            kills={{ low: killLowA, mid: killMidA, high: killHighA }}
                            onToggleKill={{
                                low: () => {
                                    maybeInvalidateTransition({ kind: 'kill_low', deck: 'A' });
                                    setKillLowA(v => { markCueEvent({ type: 'eq', deck: 'A', control: 'kill_low', value: v ? 0 : 1 }); return !v; });
                                },
                                mid: () => setKillMidA(v => { markCueEvent({ type: 'eq', deck: 'A', control: 'kill_mid', value: v ? 0 : 1 }); return !v; }),
                                high: () => setKillHighA(v => { markCueEvent({ type: 'eq', deck: 'A', control: 'kill_high', value: v ? 0 : 1 }); return !v; }),
                            }}
                            filter={deckAFilter}
                            onFilter={v => {
                                maybeInvalidateTransition({ kind: 'filter', deck: 'A' });
                                setDeckAFilter(v);
                                markCueEvent({ type: 'fx', deck: 'A', control: 'filter', value: Number(v.toFixed(3)) });
                            }}
                        />
                        <ChannelStrip
                            label="B"
                            accent={GROW.amber}
                            trackName={deckBName}
                            isPlaying={deckBPlaying}
                            level={djAudioVersion ? pcmLevel.b : deckBIsUploaded ? SILENCE_FLOOR_DBFS : null}
                            cueActive={cueDeck === 'B'}
                            onCue={() => toggleReference('B')}
                            trim={deckBVolume}
                            onTrim={setDeckBVolume}
                            fader={deckBFader}
                            onFader={value => { maybeInvalidateTransition({ kind: 'channel_fader', deck: 'B' }); setDeckBFader(value); }}
                            eq={{ low: deckBEqLow, mid: deckBEqMid, high: deckBEqHigh }}
                            onEq={{
                                low: v => { setDeckBEqLow(v); markCueEvent({ type: 'eq', deck: 'B', control: 'low', value: Number(v.toFixed(3)) }); },
                                mid: v => { setDeckBEqMid(v); markCueEvent({ type: 'eq', deck: 'B', control: 'mid', value: Number(v.toFixed(3)) }); },
                                high: v => { setDeckBEqHigh(v); markCueEvent({ type: 'eq', deck: 'B', control: 'high', value: Number(v.toFixed(3)) }); },
                            }}
                            kills={{ low: killLowB, mid: killMidB, high: killHighB }}
                            onToggleKill={{
                                low: () => {
                                    maybeInvalidateTransition({ kind: 'kill_low', deck: 'B' });
                                    setKillLowB(v => { markCueEvent({ type: 'eq', deck: 'B', control: 'kill_low', value: v ? 0 : 1 }); return !v; });
                                },
                                mid: () => setKillMidB(v => { markCueEvent({ type: 'eq', deck: 'B', control: 'kill_mid', value: v ? 0 : 1 }); return !v; }),
                                high: () => setKillHighB(v => { markCueEvent({ type: 'eq', deck: 'B', control: 'kill_high', value: v ? 0 : 1 }); return !v; }),
                            }}
                            filter={deckBFilter}
                            onFilter={v => {
                                maybeInvalidateTransition({ kind: 'filter', deck: 'B' });
                                setDeckBFilter(v);
                                markCueEvent({ type: 'fx', deck: 'B', control: 'filter', value: Number(v.toFixed(3)) });
                            }}
                        />
                        </div>}
                        postCrossfader={
                            <div className="space-y-2">
                                <DualBeatgridBar
                                    bpmA={deckAItem.bpm !== null ? bpmA : null}
                                    bpmB={deckBItem.bpm !== null ? bpmB : null}
                                    playingA={deckAPlaying}
                                    playingB={deckBPlaying}
                                    peaksA={deckAItem.kind === 'uploaded' ? deckAItem.waveform : undefined}
                                    peaksB={deckBItem.kind === 'uploaded' ? deckBItem.waveform : undefined}
                                    posA={deckPlayhead.posA}
                                    durA={deckPlayhead.durA}
                                    posB={deckPlayhead.posB}
                                    durB={deckPlayhead.durB}
                                />
                                <div className="grid grid-cols-2 gap-2">
                                    <div className={turntableStyles.fxToggleRow} role="group" aria-label="Channel A FX sends">
                                        {([
                                            ['echo', 'A·EC', echoA > 0.05, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'A', fx: 'echo' });
                                                setEchoA(v => { const next = v > 0.05 ? 0 : 0.62; markCueEvent({ type: 'fx', deck: 'A', control: 'echo', value: next }); return next; });
                                            }, 'Deck A Dub Echo'],
                                            ['reverb', 'A·RV', reverbA > 0.05, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'A', fx: 'reverb' });
                                                setReverbA(v => { const next = v > 0.05 ? 0 : 0.65; markCueEvent({ type: 'fx', deck: 'A', control: 'reverb', value: next }); return next; });
                                            }, 'Deck A Hall Reverb'],
                                            ['flanger', 'A·FL', flangerA > 0.05, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'A', fx: 'flanger' });
                                                setFlangerA(v => { const next = v > 0.05 ? 0 : 0.62; markCueEvent({ type: 'fx', deck: 'A', control: 'flanger', value: next }); return next; });
                                            }, 'Deck A Jet Flanger'],
                                            ['roll', 'A·RL', rollA, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'A', fx: 'roll' });
                                                setRollA(v => { const next = !v; markCueEvent({ type: 'fx', deck: 'A', control: 'roll', value: next ? 1 : 0 }); return next; });
                                            }, 'Deck A Beat Roll'],
                                        ] as const).map(([key, tag, isOn, toggle, fxName]) => (
                                            <button
                                                key={key}
                                                type="button"
                                                aria-pressed={isOn}
                                                aria-label={fxName}
                                                title={`Toggle ${fxName}`}
                                                onClick={toggle}
                                                className={`${turntableStyles.fxPill} ${isOn ? turntableStyles.fxPillActive : ''}`}
                                            >
                                                {tag}
                                            </button>
                                        ))}
                                    </div>
                                    <div className={turntableStyles.fxToggleRow} role="group" aria-label="Channel B FX sends">
                                        {([
                                            ['echo', 'B·EC', echoB > 0.05, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'B', fx: 'echo' });
                                                setEchoB(v => { const next = v > 0.05 ? 0 : 0.62; markCueEvent({ type: 'fx', deck: 'B', control: 'echo', value: next }); return next; });
                                            }, 'Deck B Dub Echo'],
                                            ['reverb', 'B·RV', reverbB > 0.05, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'B', fx: 'reverb' });
                                                setReverbB(v => { const next = v > 0.05 ? 0 : 0.65; markCueEvent({ type: 'fx', deck: 'B', control: 'reverb', value: next }); return next; });
                                            }, 'Deck B Hall Reverb'],
                                            ['flanger', 'B·FL', flangerB > 0.05, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'B', fx: 'flanger' });
                                                setFlangerB(v => { const next = v > 0.05 ? 0 : 0.62; markCueEvent({ type: 'fx', deck: 'B', control: 'flanger', value: next }); return next; });
                                            }, 'Deck B Jet Flanger'],
                                            ['roll', 'B·RL', rollB, () => {
                                                maybeInvalidateTransition({ kind: 'fx_send', deck: 'B', fx: 'roll' });
                                                setRollB(v => { const next = !v; markCueEvent({ type: 'fx', deck: 'B', control: 'roll', value: next ? 1 : 0 }); return next; });
                                            }, 'Deck B Beat Roll'],
                                        ] as const).map(([key, tag, isOn, toggle, fxName]) => (
                                            <button
                                                key={key}
                                                type="button"
                                                aria-pressed={isOn}
                                                aria-label={fxName}
                                                title={`Toggle ${fxName}`}
                                                onClick={toggle}
                                                className={`${turntableStyles.fxPill} ${isOn ? turntableStyles.fxPillActive : ''}`}
                                            >
                                                {tag}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        }
                        panelId={`${djLayerId}-mix`}
                        accentA={GROW.emerald}
                        accentB={GROW.amber}
                        deckAName={deckAName}
                        deckBName={deckBName}
                        filePeakMaster={djAudioVersion ? pcmLevel.master : deckAIsUploaded || deckBIsUploaded ? SILENCE_FLOOR_DBFS : null}
                        master={masterVolume}
                        onMaster={setMasterVolume}
                        masterPitch={masterPitch}
                        onMasterPitch={value => { cancelPhaseJump(); setMasterPitch(value); }}
                        crossfader={crossfader}
                        onCrossfader={moveCrossfader}
                        onAiBeatMatch={() => {
                            if (cueDeck) matchBeats(cueDeck);
                            else setBeatMatchStatus('Choose Ref on the deck that should lead.');
                        }}
                        beatMatchStatus={beatMatchStatus}
                        browseCount={browseCount}
                        browseIndex={browseIndex}
                        browseLabel={browseLabel}
                        browseTrackBpm={browseTrackBpm}
                        browseOrigin={browseOrigin}
                        browseGrid={browseItem.kind === 'uploaded' ? {
                            id: browseItem.id, bpm: browseItem.bpm, downbeatSec: browseItem.downbeatSec,
                            gridSource: browseItem.gridSource,
                            audioBuffer: browseItem.audioBuffer,
                        } : undefined}
                        onEditGrid={updateBrowseGrid}
                        onBrowseIndex={setBrowseIndex}
                        onLoadA={loadBrowseToDeckA}
                        onLoadB={loadBrowseToDeckB}
                        recordingActive={recordingActive}
                        queuedLoads={queuedLoads}
                        onQueueLoadA={() => queueBrowseLoad('A')}
                        onQueueLoadB={() => queueBrowseLoad('B')}
                        onClearQueuedLoad={clearQueuedLoad}
                        onRemoveLocal={canRemoveLocal && !mediaBusy ? removeLocalTrack : undefined}
                        onImportBeatgrid={openImportBeatgrid}
                        canImportBeatgrid={browseItem.kind === 'uploaded'}
                    >
                        <DJCuePanel
                            active={active}
                            getGraph={getCueGraph}
                            onListenPreview={handleListenPreview}
                            playbackRef={cuePlayback}
                        />
                        <DJTransitionPanel
                            key={(loadedSetPhrase?.previousChatId === transitionProposal?.id ? loadedSetPhrase?.id : transitionProposal?.id) ?? 'mixer'}
                            proposal={loadedSetPhrase?.previousChatId === transitionProposal?.id ? loadedSetPhrase?.intent : transitionProposal?.intent}
                            names={{ A: deckAName, B: deckBName }}
                            grids={gridSummary}
                            unlock={() => void unlockDjAudio()}
                            cuedFollower={cuedFollower}
                            prepareCue={prepareCue}
                            running={transition}
                            status={transitionStatus}
                            style={transitionStyle}
                            onStyleChange={setTransitionStyle}
                            preview={prepareTransition}
                            confirm={confirmTransition}
                            cancel={() => cancelTransition()}
                            stop={stopDjDecks}
                            canStop={deckAPlaying || deckBPlaying || transition !== null || samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)}
                            audioDiagnostic={djAudioDiagnostic}
                            cancelledRecovery={cancelledRecovery}
                            onHoldCancelledMix={holdCancelledMix}
                            onRestorePreTransitionMix={restorePreTransitionMix}
                        />
                        <DJRecordingPanel
                            projectState={{ plan: approvedSetPlan, transition, decks: {
                                A: { bpm: deckAItem.bpm, downbeatSec: deckAItem.kind === 'uploaded' ? deckAItem.downbeatSec : null, speed: deckASpeed * pitchRateA, cues: hotcuesA, loop: loops.A },
                                B: { bpm: deckBItem.bpm, downbeatSec: deckBItem.kind === 'uploaded' ? deckBItem.downbeatSec : null, speed: deckBSpeed * pitchRateB, cues: hotcuesB, loop: loops.B },
                            } }}
                            getPositions={time => ({ A: djAudioRef.current?.deckA.deck.getCurrentTimeSec(time) ?? 0, B: djAudioRef.current?.deckB.deck.getCurrentTimeSec(time) ?? 0 })}
                            deckA={{ id: deckAItem.id, title: deckAItem.name, origin: deckAItem.kind === 'uploaded' ? deckAItem.origin : { kind: 'studio-pattern' }, deck: 'A' }}
                            deckB={{ id: deckBItem.id, title: deckBItem.name, origin: deckBItem.kind === 'uploaded' ? deckBItem.origin : { kind: 'studio-pattern' }, deck: 'B' }}
                            playingA={deckAPlaying}
                            playingB={deckBPlaying}
                            crossfader={crossfader}
                            mediaBusy={mediaBusy}
                            getSource={getRecordingSource}
                            lockDeckSources={lockDeckSources}
                            onRecorderSink={handleRecorderSink}
                        />
                    </MixerPanel>

                    <DeckPanel
                        panelId={`${djLayerId}-B`}
                        deckId="B"
                        accent={GROW.amber}
                        pattern={!tabLabelB && deckBItem.kind === 'synthetic' ? deckBItem.pattern : undefined}
                        isPlaying={deckBPlaying}
                        bpm={bpmB}
                        bpmKnown={deckBItem.bpm !== null}
                        waveform={!tabLabelB && deckBItem.kind === 'uploaded' ? deckBItem.waveform : undefined}
                        trackName={deckBName}
                        sourceBadge={tabLabelB ? 'Live Tab' : deckBIsUploaded ? 'Audio' : 'Pattern'}
                        durationSec={deckPlayhead.durB}
                        positionSec={deckPlayhead.posB}
                        loop={loops.B}
                        patternIndex={deckBHotcueIndex}
                        onTogglePlay={() => { if (deckBIsUploaded && !deckBPlaying && !mediaBusy) playDeck('B', true); else toggleDeckBPlay(); }}
                        onBeginScratch={() => handleBeginScratch('B')}
                        onScrubScratch={(d, dt) => handleScrubScratch('B', d, dt)}
                        onEndScratch={() => handleEndScratch('B')}
                        onSpinback={() => handleSpinback('B')}
                        onJogBend={(b) => handleJogBend('B', b)}
                        speed={deckBSpeed}
                        onSpeedChange={setDeckBSpeedFromUi}
                        onSync={() => toggleTempoFollow('B')}
                        onReverbExit={() => triggerReverbExit('B')}
                        tempoSync={tempoSyncB}
                        shift={shiftB}
                        onToggleShift={() => setShiftB((v) => !v)}
                        padMode={padModeB}
                        onPadModeChange={(m) => setPadMode('B', m)}
                        samplerPads={samplerPadsB}
                        fxPads={fxPadsB}
                        padFxAssign={padFxAssignB}
                        onCyclePadFx={(i) => cyclePadFxAssign('B', i)}
                        isUploaded={deckBIsUploaded}
                        loopReady={deckBIsUploaded && deckBItem.bpm !== null && deckBItem.kind === 'uploaded' && deckBItem.downbeatSec !== null}
                        hotcues={hotcuesB}
                        loopPad={loopPadB}
                        isCueActive={cueDeck === 'B'}
                        onToggleCue={() => toggleReference('B')}
                        onPadPress={(i) => handlePadPress('B', i)}
                        jump={beatJump('B')}
                        onPadRelease={(i) => handlePadRelease('B', i)}
                    >
                    <DjKeyLockBadge deck="B" snapshot={enginePortRef.current!.getSnapshot().deckB} onToggle={(enabled) => enginePortRef.current!.setKeyLock('B', enabled)} />
                    <DjStemStrip deck="B" snapshot={enginePortRef.current!.getSnapshot().deckB} recordingActive={recordingActive} onStemState={(stem, patch) => enginePortRef.current!.setStemState('B', stem, patch)} onRestoreAll={() => enginePortRef.current!.restoreAllStems('B')} onModeChange={(mode) => enginePortRef.current!.setDeckMode('B', mode)} />
                </DeckPanel>
            </div>

                <section
                    aria-label="DJ audio sources"
                    className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#0e1218] p-3"
                    onDragOver={event => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = !mediaBusy && canMixLocal && event.dataTransfer.types.includes('Files') ? 'copy' : 'none';
                    }}
                    onDrop={event => {
                        event.preventDefault();
                        const files = event.dataTransfer.files;
                        if (files.length === 1) void importAudioFile(files[0]);
                        else setMediaStatus({ message: files.length ? 'Drop one recording at a time.' : 'Drop a local audio file. Web and YouTube links are not mixable sources.', error: true });
                    }}
                >
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs text-slate-400">
                        <h3 className="font-semibold text-slate-100">DJ audio sources</h3>
                        <p>Load two full CC0 tracks by Tricks &amp; Traps, capture live browser tab audio, or drop a cleared audio file here. Local files stay on this device for this session.</p>
                        <label className="flex items-start gap-2 text-slate-300">
                            <input type="checkbox" className="mt-0.5 accent-cyan-300" checked={canMixLocal} disabled={mediaBusy} onChange={event => setCanMixLocal(event.currentTarget.checked)} />
                            I have permission to mix the local recording.
                        </label>
                        {mediaStatus ? <p role={mediaStatus.error ? 'alert' : 'status'} className={mediaStatus.error ? 'text-rose-300' : 'text-cyan-100'}>{mediaStatus.message}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {tabSupported && (
                            <>
                                <button
                                    type="button"
                                    aria-pressed={Boolean(tabLabelA)}
                                    disabled={mediaBusy || recordingActive}
                                    onClick={() => void toggleTabCapture('A')}
                                    title="Share live audio from any browser tab into Deck A EQ, Filter & FX"
                                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                                        tabLabelA
                                            ? 'border-sky-400/70 bg-sky-400/20 text-sky-100'
                                            : 'border-white/15 bg-[#151922] text-slate-200 hover:border-sky-400/50'
                                    }`}
                                >
                                    <Radio className="h-3.5 w-3.5 text-sky-400" />
                                    {tabLabelA ? 'Stop Tab A' : 'Tab A'}
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={Boolean(tabLabelB)}
                                    disabled={mediaBusy || recordingActive}
                                    onClick={() => void toggleTabCapture('B')}
                                    title="Share live audio from any browser tab into Deck B EQ, Filter & FX"
                                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                                        tabLabelB
                                            ? 'border-amber-400/70 bg-amber-400/20 text-amber-100'
                                            : 'border-white/15 bg-[#151922] text-slate-200 hover:border-amber-400/50'
                                    }`}
                                >
                                    <Radio className="h-3.5 w-3.5 text-amber-400" />
                                    {tabLabelB ? 'Stop Tab B' : 'Tab B'}
                                </button>
                            </>
                        )}
                        <button type="button" onClick={openImportAudio} disabled={mediaBusy || !canMixLocal} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-slate-100 disabled:opacity-40">Choose audio file</button>
                        <button type="button" onClick={() => void loadDemoTracks()} disabled={mediaBusy || recordingActive || deckAPlaying || deckBPlaying || transition !== null || samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)} title="Replace both stopped deck selections without starting playback" className="min-h-9 rounded-md border border-cyan-300/30 bg-cyan-300/10 px-3 text-xs font-semibold text-cyan-100 disabled:opacity-40">Load demo decks</button>
                        {mediaBusy ? <button type="button" onClick={cancelMediaLoad} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-slate-100">Cancel media load</button> : null}
                        <a href={demoTracks[0].sourcePage} target="_blank" rel="noreferrer" className="text-xs text-slate-300 underline">Source &amp; license</a>
                    </div>
                    <DJDownloadCatalog selectedId={nextDownloadCreditId} onSelect={setNextDownloadCreditId} disabled={mediaBusy} />
                    <DjCrateBrowserPanel crate={crate ?? null} decks={{ A: enginePortRef.current!.getSnapshot().deckA, B: enginePortRef.current!.getSnapshot().deckB }} recordingActive={recordingActive} onLoadTrack={(deck, trackId) => enginePortRef.current!.loadTrack(deck, trackId)} />
                </section>

                <DJSetDraftPanel proposal={djSetProposal} active={active} mediaBusy={mediaBusy}
                    blocked={recordingActive || deckAPlaying || deckBPlaying || transition !== null || samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)}
                    names={{ A: deckAName, B: deckBName }} sourceIds={{ A: deckAItem.id, B: deckBItem.id }} dismiss={onDismissDjSet}
                    load={async (plan, signal) => {
                        const result = await loadDemoTracks(plan, signal);
                        if (result) setLoadedSetPhrase({ id: crypto.randomUUID(), intent: { version: 1, ...plan.transition }, previousChatId: transitionProposal?.id });
                        return result;
                    }} />
                <DJDeckEditReview draft={editReview} stage={stageEditJson} apply={applyEdits} discard={() => setEditReview(null)} blocked={editsBusy || editsStale} />
                <section aria-label="DJ source and loop draft" className="space-y-2 rounded-lg border border-white/10 p-3 text-xs">
                    <h3 className="font-semibold">DJ source and loop draft</h3>
                    <p aria-label="DJ reviewed loops">{(['A','B'] as const).map(d => d + ': ' + (loops[d] ? `${loops[d].startSec}–${loops[d].endSec} s (${loops[d].enabled ? 'on' : 'off'})` : 'off')).join('; ')}</p>
                    {sourceReview ? <>
                        <p>Deck {sourceReview.plan.deck}: {sourceReview.plan.deck === 'A' ? deckAName : deckBName} → {sourceReview.title}.
                            {sourceReview.plan.loop && ` Loop ${sourceReview.plan.loop.startSec}–${sourceReview.plan.loop.endSec} s (${sourceReview.plan.loop.enabled ? 'on' : 'off'}).`}
                            {' '}Replacing a source resets its previous cues and loop.</p>
                        <button type="button" disabled={editsBusy || sourceReview.stamp !== sourceStamp} onClick={() => void applySource()}>Apply source and loop</button>{' · '}
                        <button type="button" onClick={() => { demoLoadRequest.current?.abort(); setSourceReview(null); setSourceNotice('Discarded without changes.'); }}>Discard source and loop</button>
                    </> : <details><summary>Import a source/loop plan from an IDE</summary>
                        <label>Source/loop JSON<textarea className="block w-full bg-black/30" maxLength={4096} value={sourceJson} onChange={e => setSourceJson(e.target.value)} /></label>
                        <button type="button" onClick={() => setSourceNotice(stageSource(sourceJson))}>Review source and loop</button></details>}
                    {sourceNotice && <p role="status">{sourceNotice}</p>}
                </section>


            </div>
        </div>
    );
}

function DualBeatgridBar({
    bpmA,
    bpmB,
    playingA,
    playingB,
    peaksA,
    peaksB,
    posA,
    durA,
    posB,
    durB,
}: {
    bpmA: number | null;
    bpmB: number | null;
    playingA: boolean;
    playingB: boolean;
    peaksA?: number[];
    peaksB?: number[];
    posA: number;
    durA: number;
    posB: number;
    durB: number;
}) {
    const progressA = durA > 0 ? clamp(posA / durA, 0, 1) : 0;
    const progressB = durB > 0 ? clamp(posB / durB, 0, 1) : 0;
    const bpmDelta = bpmA !== null && bpmB !== null ? Math.abs(bpmA - bpmB) : null;

    const renderLaneWave = (peaks: number[] | undefined, color: string, progress: number) => {
        const bars = peaks && peaks.length > 0 ? peaks : [0.28, 0.55, 0.35, 0.72, 0.4, 0.65, 0.32, 0.58, 0.36, 0.68, 0.42, 0.6];
        const offsetPct = (0.5 - progress) * 40;
        return (
            <svg
                aria-hidden="true"
                className="h-full w-full"
                preserveAspectRatio="none"
                viewBox="0 0 240 12"
                style={{ transform: `translateX(${offsetPct.toFixed(1)}%)` }}
            >
                <path
                    d={bars
                        .map((p, idx) => {
                            const x = ((idx + 0.5) * 240) / bars.length;
                            const h = Math.max(1.2, p * 5.2);
                            return `M${x.toFixed(1)} ${(6 - h).toFixed(1)}V${(6 + h).toFixed(1)}`;
                        })
                        .join(' ')}
                    stroke={color}
                    strokeWidth="1.2"
                    opacity="0.88"
                />
            </svg>
        );
    };

    return (
        <div className={turntableStyles.dualBeatgridBar} role="region" aria-label="Dual deck beatgrid">
            <div className={turntableStyles.dualMetaTag} style={{ color: GROW.emerald }}>
                <span className={`h-1.5 w-1.5 rounded-full ${playingA ? 'bg-sky-400' : 'bg-slate-600'}`} />
                <span>A {bpmA === null ? '—' : bpmA.toFixed(1)}</span>
            </div>

            <div className={turntableStyles.dualTracksViewport}>
                <div className={turntableStyles.dualPlayheadNeedle} />
                <div className={turntableStyles.dualLane}>
                    {renderLaneWave(peaksA, GROW.emerald, progressA)}
                </div>
                <div className={turntableStyles.dualLane}>
                    {renderLaneWave(peaksB, GROW.amber, progressB)}
                </div>
            </div>

            <div className={turntableStyles.dualMetaTag} style={{ color: GROW.amber }}>
                {bpmDelta !== null && bpmDelta <= 0.15 && (
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] text-emerald-300">
                        LOCK
                    </span>
                )}
                <span>B {bpmB === null ? '—' : bpmB.toFixed(1)}</span>
                <span className={`h-1.5 w-1.5 rounded-full ${playingB ? 'bg-amber-400' : 'bg-slate-600'}`} />
            </div>
        </div>
    );
}

function DeckPanel({
    panelId,
    deckId,
    accent,
    pattern,
    isPlaying,
    bpm,
    bpmKnown,
    waveform,
    trackName,
    sourceBadge,
    durationSec,
    positionSec,
    loop,
    patternIndex,
    onTogglePlay,
    onBeginScratch,
    onScrubScratch,
    onEndScratch,
    onSpinback,
    onJogBend,
    speed,
    onSpeedChange,
    onSync,
    onReverbExit,
    tempoSync,
    shift,
    onToggleShift,
    padMode,
    onPadModeChange,
    samplerPads,
    fxPads,
    padFxAssign,
    onCyclePadFx,
    isUploaded,
    loopReady,
    hotcues,
    loopPad,
    isCueActive,
    onToggleCue,
    onPadPress,
    onPadRelease,
    jump,
    children,
}: {
    deckId: DeckId;
    panelId: string;
    accent: string;
    pattern?: string;
    isPlaying: boolean;
    bpm: number;
    bpmKnown: boolean;
    waveform?: number[];
    trackName: string;
    sourceBadge: string;
    durationSec: number;
    positionSec: number;
    loop: DeckLoop | null;
    patternIndex: number;
    onTogglePlay: () => void;
    onBeginScratch: () => void;
    onScrubScratch: (deltaSec: number, dtSec: number) => void;
    onEndScratch: () => void;
    onSpinback: () => void;
    onJogBend: (bendRatio: number) => void;
    speed: number;
    onSpeedChange: (v: number) => void;
    onSync: () => void;
    onReverbExit: () => void;
    tempoSync: boolean;
    shift: boolean;
    onToggleShift: () => void;
    padMode: PadMode;
    onPadModeChange: (mode: PadMode) => void;
    samplerPads: boolean[];
    fxPads: boolean[];
    padFxAssign: PadFx[];
    onCyclePadFx: (padIndex: number) => void;
    isUploaded: boolean;
    loopReady: boolean;
    hotcues: Array<number | null>;
    loopPad: number | null;
    isCueActive: boolean;
    onToggleCue: () => void;
    onPadPress: (i: number) => void;
    onPadRelease: (i: number) => void;
    jump: BeatJump;
    children?: React.ReactNode;
}) {
    const tempoPercent = Math.round((speed - 1) * 100);
    const tempoKnob = clamp((speed - 0.5) / 1.5, 0, 1);

    const modeButton = (mode: PadMode, label: string, unavailable?: string) => {
        const active = padMode === mode;
        return (
            <button
                key={mode}
                type="button"
                onClick={() => onPadModeChange(mode)}
                className={`optical-key optical-key--fit ${padStyles.modeKey}`}
                aria-pressed={active}
                aria-disabled={unavailable ? true : undefined}
                title={unavailable}
                disabled={Boolean(unavailable)}
            >
                {label}
            </button>
        );
    };

    return (
        <div
            className="dj-deck" id={panelId}
            role="region" aria-label={`Deck ${deckId}`} data-deck={deckId}
        >
            <div className="dj-deck-heading">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[10px] font-semibold uppercase text-slate-400">
                        <Disc3 className="h-3.5 w-3.5" style={{ color: accent }} />
                        <span>Deck {deckId}</span>
                        <span className={`h-1.5 w-1.5 rounded-full ${isPlaying ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                    </div>
                    <div className="dj-deck-title mt-0.5 truncate font-semibold">{trackName}</div>
                </div>
                <div className="dj-deck-readouts flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                    <span className="tabular-nums">
                        <span className="text-slate-500">BPM</span>{' '}
                        <span className="font-semibold" style={{ color: accent }}>{bpmKnown ? bpm.toFixed(1) : 'Unknown'}</span>
                    </span>
                    <span className="tabular-nums">
                        <span className="text-slate-500">Tempo</span>{' '}
                        <span className="font-semibold" style={{ color: accent }}>
                            {tempoPercent >= 0 ? '+' : ''}{tempoPercent}%
                        </span>
                    </span>
                    <span className="rounded-full border border-white/12 bg-[#151922] px-2 py-0.5 text-[10px] uppercase text-slate-300">
                        {sourceBadge}
                    </span>
                </div>

                <div className="dj-deck-tuning flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={onSpinback}
                        disabled={!isUploaded || !isPlaying}
                        aria-label={`Deck ${deckId} spinback`}
                        title="Trigger vinyl backspin"
                        className="flex h-9 w-9 items-center justify-center rounded-md border border-white/12 bg-[#151922] text-slate-300 transition-colors hover:border-rose-400/50 hover:text-rose-200"
                    >
                        <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <Knob
                        label="Pitch"
                        ariaLabel={`${deckId} tempo`}
                        accent={accent}
                        value={tempoKnob}
                        resetValue={1 / 3}
                        onChange={(v) => onSpeedChange(0.5 + clamp(v, 0, 1) * 1.5)}
                        size={48}
                    />
                </div>
            </div>

            <DJPlatterWheel
                deckId={deckId}
                accent={accent}
                speed={speed}
                isPlaying={isPlaying}
                bpm={bpmKnown ? bpm : null}
                waveform={waveform}
                trackName={trackName}
                patternIndex={patternIndex}
                sourceBadge={sourceBadge}
                durationSec={durationSec}
                positionSec={positionSec}
                hotcues={hotcues}
                loop={loop}
                onTogglePlay={onTogglePlay}
                onBeginScratch={isUploaded ? onBeginScratch : undefined}
                onScrubScratch={isUploaded ? onScrubScratch : undefined}
                onEndScratch={isUploaded ? onEndScratch : undefined}
                onSpinback={isUploaded ? onSpinback : undefined}
                onJogBend={isUploaded ? onJogBend : undefined}
            />

            <div className="dj-deck-transport">
                <button
                    onClick={onSync}
                    type="button"
                    aria-label={`Deck ${deckId} tempo follow`}
                    aria-pressed={tempoSync}
                    title="Follow the other deck's tempo; does not align phase"
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold uppercase transition-colors
                        ${tempoSync
                            ? 'border-sky-400/60 bg-sky-400/16 text-sky-100'
                            : 'border-white/10 bg-[#151922] text-slate-300 hover:border-sky-400/40 hover:text-sky-100'}`}
                >
                    <Zap className="h-3.5 w-3.5" />
                    Tempo
                </button>
                <button
                    type="button"
                    onClick={onReverbExit}
                    className="flex min-h-11 items-center justify-center gap-2 rounded-md border border-white/10 bg-[#151922] px-3 py-2 text-xs font-semibold uppercase text-slate-300 transition-colors hover:border-amber-400/40 hover:text-amber-100"
                >
                    <Activity className="h-3.5 w-3.5" />
                    Echo Out
                </button>
                <button
                    onClick={onToggleCue}
                    type="button"
                    title="Prefer this deck as the Beat Match reference; no separate headphone output"
                    aria-label={`Prefer Deck ${deckId} as the Beat Match reference`}
                    aria-pressed={isCueActive}
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold uppercase transition-colors
                        ${isCueActive
                            ? 'border-amber-400/60 bg-amber-400/16 text-amber-100'
                            : 'border-white/10 bg-[#151922] text-slate-300 hover:border-amber-400/40 hover:text-amber-100'}`}
                >
                    <Crosshair className="h-3.5 w-3.5" />
                    Ref
                </button>
                <button
                    type="button"
                    onClick={onTogglePlay}
                    aria-pressed={isPlaying}
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold uppercase transition-colors
                        ${isPlaying
                            ? 'border-emerald-400/60 bg-emerald-400/16 text-emerald-100'
                            : 'border-white/10 bg-[#151922] text-slate-200 hover:border-emerald-400/45 hover:text-emerald-100'}`}
                >
                    {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                    {isPlaying ? 'Pause' : 'Play'}
                </button>
            </div>
            {pattern && <details className="dj-pattern-source">
                <summary>Pattern source</summary><code>{pattern}</code>
            </details>}

            <div className={`dj-performance-pads ${padStyles.panel}`} aria-label={`Deck ${deckId} performance pads`} role="group">
                <div className={padStyles.heading}>
                    <span className={padStyles.caption}>
                        Performance Pads
                    </span>
                    <div className={`dj-pad-toolbar ${padStyles.modes}`}>
                        {modeButton('sampler', 'Sampler')}
                        {(isUploaded || pattern) && modeButton('hotcue', isUploaded ? 'Hot Cue' : 'Patterns')}
                        {isUploaded && modeButton('loop', 'Loop', loopReady ? undefined : 'Set BPM and downbeat in the beatgrid to enable loops.')}
                        {modeButton('fx', 'FX')}
                        {isUploaded && <button
                            type="button"
                            onClick={onToggleShift}
                            className={`optical-key optical-key--fit ${padStyles.modeKey}`}
                            aria-label={`${deckId} shift`}
                            aria-pressed={shift}
                            title="Shift (toggle)"
                        >
                            Shift
                        </button>}
                        {isUploaded && <button
                            type="button"
                            onClick={jump.onSnap}
                            className={`optical-key optical-key--fit ${padStyles.modeKey}`}
                            aria-label={`${deckId} snap`}
                            aria-pressed={jump.snap}
                            disabled={!jump.ready}
                            title={jump.ready ? 'Hot cues sit on the beat, and jumps stay in time' : 'Set BPM in the beatgrid to use Snap.'}
                        >
                            Snap
                        </button>}
                    </div>
                </div>

                {padMode === 'fx' && !(isUploaded && shift) ? (
                    <div className={padStyles.keys}>
                        {Array.from({ length: 4 }).map((_, i) => (
                            <button
                                key={i}
                                type="button"
                                onClick={() => onCyclePadFx(i)}
                                className={`optical-key optical-key--fit ${padStyles.modeKey}`}
                                aria-label={`${deckId} pad ${i + 1} fx assignment`}
                                title="Cycle pad effect"
                            >
                                {PAD_FX_LABEL[padFxAssign[i] ?? 'reverb']}
                            </button>
                        ))}
                    </div>
                ) : null}

                <div className={`dj-pad-bank ${padStyles.keys}`}>
                    {Array.from({ length: 4 }).map((_, i) => {
                        const active = (() => {
                            if (padMode === 'sampler') return Boolean(samplerPads[i]);
                            if (padMode === 'loop') return loopPad === i;
                            if (padMode === 'fx') return isUploaded && shift ? false : Boolean(fxPads[i]);
                            if (padMode === 'hotcue') {
                                return isUploaded ? hotcues[i] != null : patternIndex === i;
                            }
                            return false;
                        })();

                        const label = (() => {
                            if (padMode === 'sampler') return DJ_SAMPLER_LABELS[i];
                            if (padMode === 'hotcue' && !isUploaded) return TRACK_LIBRARY[i]?.name ?? String(i + 1);
                            if (padMode === 'loop') return String(PAD_LOOP_BEATS[i]);
                            if (padMode === 'fx') return isUploaded && shift ? String(i + 1) : PAD_FX_LABEL[padFxAssign[i] ?? 'reverb'];
                            return String(i + 1);
                        })();

                        const hint = (() => {
                            if (padMode === 'sampler') return `Play ${DJ_SAMPLER_LABELS[i]}`;
                            if (padMode === 'hotcue' && !isUploaded) return `Play ${label} pattern`;
                            if (padMode === 'hotcue') return shift ? 'Pitch play' : hotcues[i] == null ? 'Set hot cue' : 'Recall hot cue';
                            if (padMode === 'loop') return `Hold to loop ${PAD_LOOP_BEATS[i]} beat${i === 0 ? '' : 's'}`;
                            if (padMode === 'fx') return shift ? 'Slicer' : 'Toggle Deck FX';
                            return 'Trigger';
                        })();

                        return (
                            <button
                                key={i}
                                type="button"
                                onPointerDown={event => {
                                    if (event.button !== 0) return;
                                    event.currentTarget.setPointerCapture(event.pointerId);
                                    onPadPress(i);
                                }}
                                onPointerUp={() => onPadRelease(i)}
                                onPointerCancel={() => onPadRelease(i)}
                                onLostPointerCapture={() => onPadRelease(i)}
                                onKeyDown={event => {
                                    if (event.key !== 'Enter' && event.key !== ' ') return;
                                    event.preventDefault();
                                    if (!event.repeat) onPadPress(i);
                                }}
                                onKeyUp={event => {
                                    if (event.key !== 'Enter' && event.key !== ' ') return;
                                    event.preventDefault();
                                    onPadRelease(i);
                                }}
                                onClick={event => { if (event.detail === 0) onPadPress(i); }}
                                onBlur={() => onPadRelease(i)}
                                className={`optical-key dj-pad-key ${padStyles.padKey} ${active && padMode !== 'hotcue' ? 'optical-key--alive' : active ? 'is-selected' : ''}`}
                                aria-label={`Deck ${deckId} pad ${i + 1} · ${hint}`}
                                aria-pressed={padMode === 'fx' && !(isUploaded && shift) ? active : undefined}
                                data-dj-pad-active={active ? 'true' : 'false'}
                                title={hint}
                            >
                                <span className={padStyles.keyNumber}>{padMode === 'sampler' ? i + 1 : label}</span>
                                {padMode === 'sampler' && <span className={padStyles.voiceName}>{label}</span>}
                            </button>
                        );
                    })}
                </div>
                {isUploaded && <div className={padStyles.jump} role="group" aria-label={`Deck ${deckId} beat jump`} title={jump.ready ? undefined : 'Set BPM in the beatgrid to jump by beats.'}>
                    {([-1, 1] as const).map(direction => (
                        <button key={direction} type="button" className="optical-key optical-key--secondary" disabled={!jump.ready} onClick={() => jump.onJump(direction * jump.beats)}
                            style={{ order: direction }} aria-label={`Deck ${deckId} jump ${direction < 0 ? 'back' : 'ahead'} ${jump.beats} ${jump.beats > 1 ? 'beats' : 'beat'}`}>
                            {direction < 0 ? <ChevronsLeft size={15} aria-hidden="true" /> : <ChevronsRight size={15} aria-hidden="true" />}
                        </button>
                    ))}
                    <select value={jump.beats} disabled={!jump.ready} aria-label={`Deck ${deckId} jump length`} onChange={event => jump.onBeats(Number(event.target.value))}>
                        {JUMP_BEATS.map(beats => <option key={beats} value={beats}>{beats} {beats > 1 ? 'beats' : 'beat'}</option>)}
                    </select>
                </div>}
            </div>
        {children}
        </div>
    );
}

function MixerPanel({
    panelId,
    accentA,
    accentB,
    deckAName,
    deckBName,
    filePeakMaster,
    channels,
    postCrossfader,
    children,
    master,
    onMaster,
    masterPitch,
    onMasterPitch,
    crossfader,
    onCrossfader,
    onAiBeatMatch,
    beatMatchStatus,
    browseCount,
    browseIndex,
    browseLabel,
    browseTrackBpm,
    browseOrigin,
    browseGrid,
    onEditGrid,
    onBrowseIndex,
    onLoadA,
    onLoadB,
    recordingActive,
    queuedLoads,
    onQueueLoadA,
    onQueueLoadB,
    onClearQueuedLoad,
    onRemoveLocal,
    onImportBeatgrid,
    canImportBeatgrid,
}: {
    accentA: string;
    accentB: string;
    deckAName: string;
    deckBName: string;
    panelId: string;
    filePeakMaster: number | null;
    channels: React.ReactNode;
    postCrossfader?: React.ReactNode;
    children: React.ReactNode;
    master: number;
    onMaster: (v: number) => void;
    masterPitch: number;
    onMasterPitch: (v: number) => void;
    crossfader: number;
    onCrossfader: (v: number) => void;
    onAiBeatMatch: () => void;
    beatMatchStatus: string | null;
    browseCount: number;
    browseIndex: number;
    browseLabel: string;
    browseTrackBpm: number | null;
    browseOrigin?: DjFileOrigin;
    browseGrid?: BrowseGridInfo;
    onEditGrid: (values: DjBeatgrid, source?: 'measured' | 'user') => void;
    onBrowseIndex: (idx: number) => void;
    onLoadA: () => void;
    onLoadB: () => void;
    recordingActive: boolean;
    queuedLoads: Record<DeckId, QueuedDeckLoad | null>;
    onQueueLoadA: () => void;
    onQueueLoadB: () => void;
    onClearQueuedLoad: (deck: DeckId) => void;
    onRemoveLocal?: () => void;
    onImportBeatgrid: () => void;
    canImportBeatgrid: boolean;
}) {
    const safeBrowseCount = Math.max(1, browseCount);
    const browseValue = safeBrowseCount <= 1 ? 0 : clamp(browseIndex / (safeBrowseCount - 1), 0, 1);
    const semis = Math.round((masterPitch - 0.5) * 24);
    const browseTitle = browseLabel || `Track ${String(clamp(browseIndex, 0, safeBrowseCount - 1) + 1).padStart(2, '0')}`;
    const browseCredit = browseOrigin?.kind === 'cc0-demo' ? `${browseOrigin.artist} · CC0`
        : browseOrigin?.kind === 'local' ? 'Local' : 'Pattern';

    return (
        <section className="dj-mixer" id={panelId} aria-label="Master mix">
            <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                    <SlidersHorizontal className="h-4 w-4 text-slate-400" />
                    <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-white">Master mix</h3>
                        <p className="truncate text-[11px] text-slate-500">
                            {deckAName} / {deckBName}
                        </p>
                    </div>
                </div>
            </div>

            {channels}
            <div className="dj-crossfader-section">
                <div className="flex items-center justify-between gap-2 text-xs">
                    <strong>Crossfader</strong>
                    <span className="tabular-nums" title="Measured DJ master peak">DJ peak <output aria-label="DJ master peak">{formatDjPeak(filePeakMaster)}</output></span>
                </div>
                <Crossfader value={crossfader} onChange={onCrossfader} accentA={accentA} accentB={accentB} compact />
            </div>
            {postCrossfader}
            <div className="rounded-lg border border-white/10 bg-black/22 p-3">
                <div className="mb-3 flex items-start justify-between gap-3">
                    <div>
                        <div className="text-[10px] font-semibold uppercase text-slate-500">Master</div>
                        <div className="mt-1 text-xs text-slate-400 tabular-nums">
                            Pitch {semis >= 0 ? '+' : ''}{semis} st
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onAiBeatMatch}
                        className="flex min-h-9 items-center gap-1.5 rounded-md border border-emerald-300/25 bg-emerald-300/10 px-2.5 text-xs font-semibold text-emerald-100 transition-colors hover:border-emerald-200/50"
                    >
                        <Sparkles className="h-3.5 w-3.5" />
                        Beat Match
                    </button>
                </div>

                {beatMatchStatus ? (
                    <div role="status" className="mb-3 rounded-md border border-emerald-300/20 bg-emerald-300/8 px-2.5 py-2 text-xs font-medium text-emerald-100">
                        {beatMatchStatus}
                    </div>
                ) : null}

                <div className="dj-master-controls">
                    <Knob label="Main" accent={GROW.amber} value={master} resetValue={1} onChange={onMaster} size={52} />
                    <Knob label="Pitch" accent="#c79d83" value={masterPitch} onChange={onMasterPitch} size={52} ariaLabel="Master pitch" />
                </div>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/22 p-3">
                <div className="dj-library-heading mb-3">
                    <div className="flex min-w-0 items-center gap-2">
                        <ListMusic className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="truncate text-sm font-semibold text-slate-100" title={browseTitle}>{browseTitle}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        {onRemoveLocal ? <button
                            type="button"
                            onClick={onRemoveLocal}
                            className="flex h-9 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 text-xs font-semibold text-slate-300 transition-colors hover:border-cyan-300/35 hover:text-cyan-100"
                            title="Remove local recording from this session"
                        >
                            Remove
                        </button> : null}
                        <button
                            type="button"
                            onClick={onImportBeatgrid}
                            disabled={!canImportBeatgrid}
                            className={`h-9 rounded-md border px-2.5 text-xs font-semibold transition-colors ${canImportBeatgrid
                                ? 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-fuchsia-300/35 hover:text-fuchsia-100'
                                : 'cursor-not-allowed border-white/5 bg-white/[0.02] text-slate-600'}`}
                            title={canImportBeatgrid ? 'Import beatgrid JSON for selected track' : 'Select an uploaded track to import beatgrid'}
                        >
                            Import grid
                        </button>
                    </div>
                    <div className="dj-library-credit truncate text-[11px] text-slate-500 tabular-nums" title={browseCredit}>
                        {browseTrackBpm === null ? 'BPM unknown' : `${Math.round(browseTrackBpm)} BPM`} · {browseCredit}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <span className="text-[10px] font-semibold uppercase text-slate-600">Browse</span>
                    <input
                        type="range"
                        min={0}
                        max={Math.max(0, safeBrowseCount - 1)}
                        step={1}
                        value={clamp(browseIndex, 0, safeBrowseCount - 1)}
                        disabled={safeBrowseCount <= 1}
                        onChange={(e) => onBrowseIndex(clamp(Number(e.currentTarget.value), 0, safeBrowseCount - 1))}
                        className="dj-native-fader dj-browse-slider min-w-0 flex-1"
                        aria-label="Browse library"
                    />
                    <span className="w-10 text-right text-[10px] font-semibold tabular-nums text-slate-500">
                        {Math.round(browseValue * 100)}%
                    </span>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                        type="button"
                        onClick={onLoadA}
                        disabled={recordingActive}
                        title={recordingActive ? 'Deck sources are locked while recording. Use Queue A (after rec) below.' : 'Load selected track to Deck A'}
                        className="min-h-10 rounded-md border border-cyan-300/25 bg-cyan-300/10 text-xs font-semibold uppercase text-cyan-100 transition-colors hover:border-cyan-200/50 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label="Load deck A"
                    >
                        {recordingActive ? 'Load A (locked)' : 'Load A'}
                    </button>
                    <button
                        type="button"
                        onClick={onLoadB}
                        disabled={recordingActive}
                        title={recordingActive ? 'Deck sources are locked while recording. Use Queue B (after rec) below.' : 'Load selected track to Deck B'}
                        className="min-h-10 rounded-md border border-fuchsia-300/25 bg-fuchsia-300/10 text-xs font-semibold uppercase text-fuchsia-100 transition-colors hover:border-fuchsia-200/50 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label="Load deck B"
                    >
                        {recordingActive ? 'Load B (locked)' : 'Load B'}
                    </button>
                </div>
                {recordingActive ? (
                    <div
                        role="status"
                        data-dj-recording-load-notice="true"
                        className="mt-2 space-y-2 rounded-md border border-amber-300/30 bg-amber-300/8 p-2 text-[11px] text-amber-100"
                    >
                        <p>
                            Deck sources are locked while recording so the master take and credits stay consistent. Queue a track to load automatically after recording finishes:
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                data-dj-queue-load-a="true"
                                onClick={onQueueLoadA}
                                className="min-h-8 rounded border border-amber-300/40 bg-amber-300/12 px-2 py-1 text-[11px] font-semibold text-amber-50 hover:border-amber-200"
                            >
                                Queue A (after rec)
                            </button>
                            <button
                                type="button"
                                data-dj-queue-load-b="true"
                                onClick={onQueueLoadB}
                                className="min-h-8 rounded border border-amber-300/40 bg-amber-300/12 px-2 py-1 text-[11px] font-semibold text-amber-50 hover:border-amber-200"
                            >
                                Queue B (after rec)
                            </button>
                        </div>
                        {(queuedLoads.A || queuedLoads.B) && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5 text-[10px]">
                                {(['A', 'B'] as const).map(deck => queuedLoads[deck] ? (
                                    <span
                                        key={deck}
                                        data-dj-queued-deck={deck}
                                        className="inline-flex items-center gap-1.5 rounded border border-emerald-300/40 bg-emerald-400/15 px-2 py-0.5 text-emerald-100"
                                    >
                                        Queued {deck}: {queuedLoads[deck]!.label}
                                        <button
                                            type="button"
                                            aria-label={`Cancel queued Deck ${deck} load`}
                                            onClick={() => onClearQueuedLoad(deck)}
                                            className="ml-0.5 text-emerald-200 hover:text-white"
                                        >
                                            ×
                                        </button>
                                    </span>
                                ) : null)}
                            </div>
                        )}
                    </div>
                ) : null}
                {browseGrid ? <DjBeatgridEditor grid={browseGrid} onSave={onEditGrid} /> : null}
            </div>
            <div className="dj-mix-utilities">{children}</div>
        </section>
    );
}

function DjBeatgridEditor({ grid, onSave }: { grid: BrowseGridInfo; onSave: (values: DjBeatgrid, source?: 'measured' | 'user') => void }) {
    const verified = grid.gridSource === 'verified-demo' && grid.bpm !== null && grid.downbeatSec !== null;
    const status = verified ? 'Verified benchmark grid'
        : grid.gridSource === 'artist-tempo' ? 'Artist tempo, downbeat not set'
        : grid.bpm !== null && grid.downbeatSec !== null ? 'Unverified (manual grid)'
        : grid.bpm !== null || grid.downbeatSec !== null ? 'Incomplete unverified grid' : 'No beatgrid';
    return (
        <details
            className="mt-3 rounded-md border border-white/10 px-2.5 py-2 text-xs text-slate-300"
            data-grid-verified={verified ? 'true' : 'false'}
        >
            <summary className="cursor-pointer"><span className="font-semibold">Edit grid</span> · {status}</summary>
            <form
                key={`${grid.id}:${grid.bpm}:${grid.downbeatSec}`}
                className="mt-2 flex flex-wrap items-end gap-2"
                onSubmit={event => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const number = (key: string) => {
                        const text = data.get(key);
                        return typeof text === 'string' && text.trim() ? Number(text) : null;
                    };
                    onSave({ bpm: number('bpm'), downbeatSec: number('downbeatSec') });
                }}
            >
                <label className="min-w-20 flex-1">BPM
                    <input name="bpm" type="number" inputMode="decimal" step="any" min={DJ_GRID_MIN_BPM} max={DJ_GRID_MAX_BPM}
                        defaultValue={grid.bpm ?? ''} className="mt-1 block w-full rounded border border-white/15 bg-black/35 px-2 py-1" />
                </label>
                <label className="min-w-28 flex-1">First beat or downbeat (s)
                    <input name="downbeatSec" type="number" inputMode="decimal" step="any" min="0"
                        defaultValue={grid.downbeatSec ?? ''} className="mt-1 block w-full rounded border border-white/15 bg-black/35 px-2 py-1" />
                </label>
                <button type="submit" className="rounded border border-cyan-300/30 bg-cyan-300/10 px-2 py-1 font-semibold text-cyan-100">Save grid</button>
            </form>
            <DJBeatSuggestion key={grid.id} audio={grid.audioBuffer} onApply={values => onSave(values, 'measured')} />
        </details>
    );
}

function ChannelStrip({
    label,
    accent,
    trackName,
    isPlaying,
    level,
    cueActive,
    onCue,
    trim,
    onTrim,
    fader,
    onFader,
    eq,
    onEq,
    kills,
    onToggleKill,
    filter,
    onFilter,
}: {
    label: string;
    accent: string;
    trackName: string;
    isPlaying: boolean;
    level: number | null;
    cueActive: boolean;
    onCue: () => void;
    trim: number;
    onTrim: (v: number) => void;
    fader: number;
    onFader: (v: number) => void;
    eq: { low: number; mid: number; high: number };
    onEq: { low: (v: number) => void; mid: (v: number) => void; high: (v: number) => void };
    kills: { low: boolean; mid: boolean; high: boolean };
    onToggleKill: { low: () => void; mid: () => void; high: () => void };
    filter: number;
    onFilter: (v: number) => void;
}) {
    return (
        <div className="dj-channel-controls">
            <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase text-slate-400">
                        <span>CH {label}</span>
                        <span className={`h-1.5 w-1.5 rounded-full ${isPlaying ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                    </div>
                    <div className="truncate text-xs font-semibold text-slate-100">{trackName}</div>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-1">
                <Knob label="Trim" ariaLabel={`Channel ${label} trim`} accent={accent} value={trim} resetValue={0.8} onChange={onTrim} size={30} />
                <Knob label="High" ariaLabel={`Channel ${label} high EQ`} accent={accent} value={eq.high} onChange={onEq.high} size={30} />
                <Knob label="Mid" ariaLabel={`Channel ${label} mid EQ`} accent={accent} value={eq.mid} onChange={onEq.mid} size={30} />
                <Knob label="Low" ariaLabel={`Channel ${label} low EQ`} accent={accent} value={eq.low} onChange={onEq.low} size={30} />
            </div>

            <div className={turntableStyles.killCluster} role="group" aria-label={`Channel ${label} EQ kills`}>
                {([
                    ['low', 'KL', kills.low, onToggleKill.low, 'Low'],
                    ['mid', 'KM', kills.mid, onToggleKill.mid, 'Mid'],
                    ['high', 'KH', kills.high, onToggleKill.high, 'High'],
                ] as const).map(([key, tag, active, toggle, bandName]) => (
                    <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        aria-label={`Channel ${label} ${bandName} kill`}
                        title={`${active ? 'Restore' : 'Kill'} ${bandName} EQ (-72 dB)`}
                        onClick={toggle}
                        className={`${turntableStyles.killBtn} ${active ? turntableStyles.killBtnActive : ''}`}
                    >
                        {tag}
                    </button>
                ))}
            </div>

            <div className="flex items-end justify-between gap-1.5">
                <div className="flex flex-col items-center gap-1.5">
                    <Knob label="Filter" ariaLabel={`Channel ${label} filter`} accent={accent} value={filter} onChange={onFilter} size={36} />
                    <button
                        type="button"
                        onClick={onCue}
                        title="Prefer this deck as the Beat Match reference"
                        aria-label={`Prefer channel ${label} as the Beat Match reference`}
                        aria-pressed={cueActive}
                        className={`flex min-h-7 items-center gap-1 rounded border px-1.5 text-[10px] font-semibold uppercase transition-colors ${cueActive
                            ? 'border-amber-400/60 bg-amber-400/16 text-amber-100'
                            : 'border-white/10 bg-[#151922] text-slate-400 hover:border-amber-400/35 hover:text-amber-100'}`}
                    >
                        <Crosshair className="h-3 w-3" />
                        Ref
                    </button>
                </div>

                <VerticalFader
                    label="Level"
                    value={fader}
                    onChange={onFader}
                    min={0}
                    max={1}
                    step={0.01}
                    accent={accent}
                    height={92}
                    ariaLabel={`Channel ${label} fader`}
                />
                <LevelMeter level={level} accent={accent} />
            </div>
        </div>
    );
}

function formatDjPeak(level: number | null) {
    if (level === null) return '—';
    if (level <= SILENCE_FLOOR_DBFS) return 'Silent';
    return `${level.toFixed(1)} dBFS`;
}

function LevelMeter({ level, accent }: { level: number | null; accent: string }) {
    const lit = level === null ? 0 : Math.round(clamp((level + 60) / 60, 0, 1) * 12);

    return (
        <div className="flex h-16 w-3 flex-col-reverse gap-0.5 rounded-full bg-black/40 p-0.5" title={level === null ? 'DJ audio is not initialized' : `Channel peak: ${formatDjPeak(level)}`} aria-hidden="true">
            {Array.from({ length: 12 }).map((_, i) => {
                const active = i < lit;
                const color = i > 9 ? '#fb7185' : i > 7 ? '#facc15' : accent;
                return (
                    <div
                        key={i}
                        className="h-1 flex-1 rounded-full"
                        style={{
                            background: active ? color : 'rgba(185,200,186,0.16)',

                        }}
                    />
                );
            })}
        </div>
    );
}

function Knob({
    value,
    onChange,
    resetValue = 0.5,
    label,
    accent,
    size = 40,
    ariaLabel,
}: {
    value: number;
    onChange: (v: number) => void;
    resetValue?: number;
    label: string;
    accent: string;
    size?: number;
    ariaLabel?: string;
}) {
    const drag = useDJKnobDrag(value, onChange);
    const angle = -135 + value * 270;
    const keyboardStep = 0.05;

    return (
        <div className="flex flex-col items-center gap-1 select-none">
            <div
                role="slider"
                tabIndex={0}
                aria-label={ariaLabel || label || 'knob'}
                aria-valuemin={0}
                aria-valuemax={1}
                aria-valuenow={Number(value.toFixed(3))}
                className="dj-knob"
                style={{ width: size, height: size, touchAction: 'none' }}
                onDoubleClick={() => onChange(resetValue)}
                {...drag}
                onKeyDown={(e) => {
                    const step = e.shiftKey ? 0.01 : keyboardStep;
                    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        onChange(clamp(value + step, 0, 1));
                    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                        e.preventDefault();
                        onChange(clamp(value - step, 0, 1));
                    } else if (e.key === 'Home') {
                        e.preventDefault();
                        onChange(0);
                    } else if (e.key === 'End') {
                        e.preventDefault();
                        onChange(1);
                    }
                }}
            >
                <div className="dj-knob-cap" aria-hidden="true" />
                <div
                    className="dj-knob-index"
                    style={{ color: accent, transform: `rotate(${angle}deg)` }}
                    aria-hidden="true"
                />
            </div>
            {label ? (
                <div className="text-[9px] font-semibold uppercase text-slate-500">
                    {label}
                </div>
            ) : null}
        </div>
    );
}

function VerticalFader({
    label,
    value,
    onChange,
    min,
    max,
    step,
    accent,
    height = 170,
    ariaLabel,
}: {
    label: string;
    value: number;
    onChange: (v: number) => void;
    min: number;
    max: number;
    step: number;
    accent: string;
    height?: number;
    ariaLabel: string;
}) {
    const commit = useCallback((next: number) => {
        const stepped = step > 0 ? Math.round(next / step) * step : next;
        onChange(clamp(stepped, min, max));
    }, [max, min, onChange, step]);

    const normalized = max === min ? 0 : clamp((value - min) / (max - min), 0, 1);
    const drag = useDJFaderDrag(true, normalized, position => commit(min + position * (max - min)));

    return (
        <div className="flex flex-col items-center gap-1 select-none">
            <div
                role="slider"
                tabIndex={0}
                aria-label={ariaLabel}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-orientation="vertical"
                aria-valuenow={Number(value.toFixed(3))}
                className="dj-fader-track dj-vertical-fader"
                style={{ height, touchAction: 'none' }}
                {...drag}
                onKeyDown={(e) => {
                    const fineStep = step > 0 ? step : 0.01;
                    const delta = (e.shiftKey ? fineStep * 10 : fineStep);
                    if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        commit(value + delta);
                    } else if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        commit(value - delta);
                    } else if (e.key === 'PageUp') {
                        e.preventDefault();
                        commit(value + delta * 4);
                    } else if (e.key === 'PageDown') {
                        e.preventDefault();
                        commit(value - delta * 4);
                    } else if (e.key === 'Home') {
                        e.preventDefault();
                        commit(min);
                    } else if (e.key === 'End') {
                        e.preventDefault();
                        commit(max);
                    }
                }}
            >
                <div
                    className="dj-fader-cap absolute left-1/2 -translate-x-1/2 -translate-y-1/2"
                    style={{
                        color: accent,
                        top: `calc(${(1 - normalized) * 100}% + var(--dj-fader-end-stop) * ${2 * normalized - 1})`,
                    }}
                    aria-hidden="true"
                />
            </div>
            {label ? (
                <div className="text-[9px] font-semibold uppercase text-slate-500">
                    {label}
                </div>
            ) : null}
        </div>
    );
}

function Crossfader({
    value,
    onChange,
    accentA,
    accentB,
    compact = false,
}: {
    value: number;
    onChange: (v: number) => void;
    accentA: string;
    accentB: string;
    compact?: boolean;
}) {
    const commit = useCallback((next: number) => {
        const stepped = Math.round(next / 0.01) * 0.01;
        onChange(clamp(stepped, -1, 1));
    }, [onChange]);

    const normalized = clamp((value + 1) / 2, 0, 1);
    const drag = useDJFaderDrag(false, normalized, position => commit(position * 2 - 1));

    return (
        <div className={`w-full rounded-lg border border-white/10 bg-black/25 shadow-[inset_0_0_14px_rgba(0,0,0,0.34)] ${compact ? 'px-3 py-2' : 'px-4 py-3'}`}>
            {compact ? null : (
                <div className="text-center mb-2 text-[10px] font-semibold uppercase text-slate-500">
                    Crossfader
                </div>
            )}
            <div className="flex items-center gap-3">
                <span className="text-xs font-bold tabular-nums" style={{ color: accentA }}>A</span>
                <div
                    role="slider"
                    tabIndex={0}
                    aria-label="crossfader"
                    aria-valuemin={-1}
                    aria-valuemax={1}
                    aria-valuenow={Number(value.toFixed(3))}
                    className="dj-fader-track dj-horizontal-fader"
                    style={{ touchAction: 'none' }}
                    {...drag}
                    onKeyDown={(e) => {
                        if (e.key === 'ArrowLeft') {
                            e.preventDefault();
                            commit(value - 0.03);
                        } else if (e.key === 'ArrowRight') {
                            e.preventDefault();
                            commit(value + 0.03);
                        } else if (e.key === 'Home') {
                            e.preventDefault();
                            commit(-1);
                        } else if (e.key === 'End') {
                            e.preventDefault();
                            commit(1);
                        }
                    }}
                >
                    <div
                        className="absolute top-1/2"
                        style={{ left: `calc(${normalized * 100}% + var(--dj-fader-end-stop) * ${1 - 2 * normalized})`, transform: 'translate(-50%, -50%)' }}
                        aria-hidden="true"
                    >
                        <div className="dj-fader-cap" />
                    </div>
                </div>
                <span className="text-xs font-bold tabular-nums" style={{ color: accentB }}>B</span>
            </div>
        </div>
    );
}

export default DJMixerView;

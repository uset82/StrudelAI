'use client';

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, Crosshair, Disc3, Gauge, ListMusic, Pause, Play, SlidersHorizontal, Sparkles, Zap } from 'lucide-react';
import { AudioDeck, type DeckLoop } from '@/lib/dj/audio-deck';
import { DJ_GRID_MAX_BPM, DJ_GRID_MIN_BPM, parseDjBeatgrid, planDjPhaseAlignment, type DjBeatgrid } from '@/lib/dj/beatgrid';
import demoTracks from '@/lib/dj/demo-tracks.json';
import { getDjDownload } from '@/lib/dj/downloadCatalog';
import { DJ_FILE_ACCEPT, DJ_FILE_DECODE_SAMPLE_RATE, djPcmBytes, djWaveformPeaks, hasDjAudioFileSignature, validateDjDecodedAudio, validateDjLocalFile, type DjFileOrigin } from '@/lib/dj/media';
import { attachDjPcmMeter } from '@/lib/dj/pcm-meter';
import { SILENCE_FLOOR_DBFS } from '@/lib/audio/pcmMeasurement';
import { DJRecordingPanel } from './DJRecordingPanel';
import { DJBeatSuggestion } from './DJBeatSuggestion';
import { DJCuePanel } from './DJCuePanel';
import { DJDownloadCatalog } from './DJDownloadCatalog';
import { DJTransitionPanel } from './DJTransitionPanel';
import { DJSetDraftPanel, type DJSetProposal } from './DJSetDraftPanel';
import { DJDeckEditReview, type DeckReview } from './DJDeckEditReview';
import { buildDjDeckEditPlan, previewDjDeckEdits, type DjDeckEditState } from '@/lib/studio/djDeckEditPlan';
import { buildDjSourceLoopPlan, validateDjLoopDuration, type DjSourceLoopPlan } from '@/lib/studio/djSourceLoopPlan';
import { acquireDjStrudelRouting, DJ_STRUDEL_ORBITS } from '@/lib/dj/strudelRouting';
import { TRACK_LIBRARY } from '@/lib/dj/patternLibrary';
import { cancelDjTransition, djTransitionGains, getDjTransitionFraction, planDjTransition, scheduleDjTransition, type DjTransitionIntent, type DjTransitionPlan } from '@/lib/dj/transition';
import type { DjDeckView } from '@/lib/studio/browser-dj-session';
import type { StudioDjSetPlan } from '@/lib/studio/djSetPlan';
import { DEFAULT_DJ_SET, type DjLocalActions } from '@/lib/studio/djChat';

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

function applyPadFx(expr: string, fx: PadFx) {
    switch (fx) {
        case 'reverb':
            return `(${expr}).room(0.7).roomsize(12).release(0.8)`;
        case 'echo':
            return `(${expr}).delay(0.55).delaytime(0.25).delayfeedback(0.35)`;
        case 'roll':
            return `(${expr}).fast(2)`;
        case 'filter':
            return `(${expr}).lpf(900)`;
        default:
            return expr;
    }
}

type SyntheticLibraryItem = { kind: 'synthetic'; id: string; name: string; bpm: number; pattern: string };
type UploadedLibraryItem = {
    kind: 'uploaded';
    id: string;
    name: string;
    bpm: number | null;
    downbeatSec: number | null;
    gridSource?: 'artist-tempo' | 'user-grid';
    bpmSource?: 'declared' | 'measured' | 'user';
    audioBuffer: AudioBuffer;
    waveform: number[];
    origin: DjFileOrigin;
};
type LibraryItem = SyntheticLibraryItem | UploadedLibraryItem;
type DeckSource = { kind: 'synthetic'; index: number } | { kind: 'uploaded'; id: string };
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
    low: BiquadFilterNode;
    mid: BiquadFilterNode;
    high: BiquadFilterNode;
    filter: BiquadFilterNode;
    postMix: GainNode;
    crossMix: GainNode;
    deck: AudioDeck;
    meter: ReturnType<typeof attachDjPcmMeter>;
};

type DjAudio = {
    ctx: AudioContext;
    master: GainNode;
    masterMeter: ReturnType<typeof attachDjPcmMeter>;
    deckA: DjChannel;
    deckB: DjChannel;
    releasePatternRouting?: () => void;
};

const INITIAL_PCM_LEVEL = { a: SILENCE_FLOOR_DBFS, b: SILENCE_FLOOR_DBFS, master: SILENCE_FLOOR_DBFS };

// Synthetic pad sounds (full expressions, not sample names)
const PADS_A = [
    'note("c2").s("square").decay(0.08).lpf(180)',     // Kick
    'note("c3").s("square").decay(0.06).hpf(400)',     // Snare
    'note("c5").s("square").decay(0.02).hpf(6000)',    // Hi-hat
    'note("c4").s("square").decay(0.04).hpf(800)',     // Clap
];
const PADS_B = [
    'note("c2").s("triangle").decay(0.1).lpf(150)',    // Kick 2
    'note("d3").s("square").decay(0.05).hpf(500)',     // Snare 2
    'note("d5").s("square").decay(0.02).hpf(7000)',    // Hi-hat 2
    'note("d4").s("square").decay(0.04).hpf(900)',     // Clap 2
];

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clampIndex = (i: number, length: number) => Math.max(0, Math.min(i, Math.max(0, length - 1)));

function makeId(prefix: string) {
    try {
        if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
            return `${prefix}_${(crypto as Crypto).randomUUID()}`;
        }
    } catch { /* ignore */ }
    return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function eqToGain(v: number) {
    const d = v - 0.5;
    if (Math.abs(d) < 0.03) return 1;
    return clamp(1 + d * 2.2, 0, 2.5);
}

function applyEq(expr: string, low: number, mid: number, high: number) {
    const gLow = eqToGain(low);
    const gMid = eqToGain(mid);
    const gHigh = eqToGain(high);

    if (gLow === 1 && gMid === 1 && gHigh === 1) return expr;

    const base = `(${expr})`;
    const lowBand = `${base}.lpf(300).gain(${gLow.toFixed(2)})`;
    const midBand = `${base}.bandf(1200).gain(${gMid.toFixed(2)})`;
    const highBand = `${base}.hpf(2500).gain(${gHigh.toFixed(2)})`;
    return `stack(${lowBand}, ${midBand}, ${highBand})`;
}

function eqToDb(v: number) {
    if (v <= 0.02) return -80;
    const d = v - 0.5;
    if (Math.abs(d) < 0.03) return 0;
    return clamp(d * 24, -24, 12);
}

function applyFilterToNode(node: BiquadFilterNode, filter: number) {
    const d = filter - 0.5;
    if (Math.abs(d) < 0.02) {
        node.type = 'lowpass';
        node.frequency.setValueAtTime(20000, node.context.currentTime);
        node.Q.setValueAtTime(0.7, node.context.currentTime);
        return;
    }

    if (filter < 0.5) {
        const t = filter / 0.5;
        const cutoff = lerp(300, 20000, t);
        node.type = 'lowpass';
        node.frequency.setValueAtTime(cutoff, node.context.currentTime);
        node.Q.setValueAtTime(0.7, node.context.currentTime);
        return;
    }

    const t = (filter - 0.5) / 0.5;
    const cutoff = lerp(40, 9000, t);
    node.type = 'highpass';
    node.frequency.setValueAtTime(cutoff, node.context.currentTime);
    node.Q.setValueAtTime(0.7, node.context.currentTime);
}

function applyFilter(expr: string, filter: number) {
    const d = filter - 0.5;
    if (Math.abs(d) < 0.02) return expr;

    if (filter < 0.5) {
        const t = filter / 0.5;
        const cutoff = lerp(300, 20000, t);
        return `(${expr}).lpf(${cutoff.toFixed(0)})`;
    }

    const t = (filter - 0.5) / 0.5;
    const cutoff = lerp(40, 9000, t);
    return `(${expr}).hpf(${cutoff.toFixed(0)})`;
}

function stripGain(src: string) {
    // Preserve per-voice gains inside stack(...), but remove a trailing gain(...) so we can apply deck gain consistently.
    return src.replace(/\.gain\([^)]+\)\s*$/g, '').trim();
}

function buildDeckExpr(base: string, opts: {
    gain: number;
    speed: number;
    filter: number;
    eqLow: number;
    eqMid: number;
    eqHigh: number;
}) {
    let expr = stripGain(base);

    if (Math.abs(opts.speed - 1) > 0.01) {
        // Use .fast() to change pattern tempo (DJ pitch/tempo). This keeps the global scheduler BPM locked.
        expr = `(${expr}).fast(${opts.speed.toFixed(3)})`;
    }

    expr = applyFilter(expr, opts.filter);
    expr = applyEq(expr, opts.eqLow, opts.eqMid, opts.eqHigh);

    expr = `(${expr}).gain(${opts.gain.toFixed(3)})`;
    return expr;
}

interface DJMixerViewProps {
    bpm?: number;
    active?: boolean;
    ownsClock?: boolean;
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
    return { kind: 'uploaded', id: demo.id, name: demo.title, bpm: demo.bpm, bpmSource: 'declared', downbeatSec: null,
        gridSource: 'artist-tempo', audioBuffer, waveform: djWaveformPeaks(audioBuffer),
        origin: { kind: 'cc0-demo', artist: demo.artist, sourcePage: demo.sourcePage, license: 'CC0-1.0' } };
}

export function DJMixerView({ bpm = 120, active = true, ownsClock = false, transitionProposal, djSetProposal, onDismissDjSet, actionsRef, onDjNotice, onTransitionEnd }: DJMixerViewProps) {
    const djLayerId = `dj-${useId()}`;
    const [beatMatchStatus, setBeatMatchStatus] = useState<string | null>(null);

    const [crossfader, setCrossfader] = useState(0);
    const crossfaderRef = useRef(0);
    const transitionRef = useRef<DjTransitionPlan | null>(null);
    const [transition, setTransition] = useState<DjTransitionPlan | null>(null);
    const [transitionStatus, setTransitionStatus] = useState('');
    const [approvedSetPlan, setApprovedSetPlan] = useState<StudioDjSetPlan | null>(null);
    const [cuedFollower, setCuedFollower] = useState<DeckId | null>(null);
    const armedFollower = useRef<DeckId | null>(null);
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

    const [reverbExitA, setReverbExitA] = useState(false);
    const [reverbExitB, setReverbExitB] = useState(false);

    const [deckARotation, setDeckARotation] = useState(0);
    const [deckBRotation, setDeckBRotation] = useState(0);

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

    const setFaderPosition = useCallback((position: number) => {
        crossfaderRef.current = position;
        setCrossfader(position);
    }, []);

    const cancelTransition = useCallback((reason = 'Transition cancelled. The mixer holds the current crossfader position.', end: 'manual_override' | 'stopped' | 'revoked' = 'manual_override') => {
        chatPreview.current = null;
        const plan = transitionRef.current;
        if (!plan) return;
        transitionRef.current = null;
        const audio = djAudioRef.current;
        if (audio) {
            if (armedFollower.current && audio.ctx.currentTime < plan.when) {
                const a = armedFollower.current === 'A';
                (a ? audio.deckA : audio.deckB).deck.pause();
                (a ? setDeckAPlaying : setDeckBPlaying)(false);
            }
            const position = cancelDjTransition(plan, audio.deckA.crossMix.gain, audio.deckB.crossMix.gain, audio.ctx.currentTime);
            setFaderPosition(position * 2 - 1);
        }
        setTransition(null);
        armedFollower.current = null;
        setTransitionStatus(reason);
        onDjNotice?.(reason);
        onTransitionEnd?.(end);
    }, [onDjNotice, onTransitionEnd, setFaderPosition]);

    const moveCrossfader = useCallback((position: number) => {
        cancelTransition('Transition cancelled by the manual crossfader.');
        setFaderPosition(clamp(position, -1, 1));
    }, [cancelTransition, setFaderPosition]);

    useEffect(() => {
        mixerMounted.current = true;
        return () => {
            mixerMounted.current = false;
            mediaRequest.current?.abort();
            mediaRequest.current = null;
            demoLoadRequest.current = null;
            const audio = djAudioRef.current;
            if (!audio) return;
            audio.releasePatternRouting?.();
            if (appliedCodeRef.current && appliedCodeRef.current !== 'silence') {
                void loadStrudelEngine().then(({ updateAudioLayer }) => updateAudioLayer(djLayerId, 'silence')).catch(() => {});
            }
            audio.deckA.deck.load(null);
            audio.deckB.deck.load(null);
            audio.deckA.meter.disconnect();
            audio.deckB.meter.disconnect();
            audio.masterMeter.disconnect();
            audio.deckA.postMix.disconnect();
            audio.deckB.postMix.disconnect();
            audio.deckA.crossMix.disconnect();
            audio.deckB.crossMix.disconnect();
            audio.master.disconnect();
            djAudioRef.current = null;
        };
    }, [djLayerId]);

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

    const ensureDjAudio = useCallback(async () => {
        await beginAudioInit();
        if (djAudioRef.current) return djAudioRef.current;
        if (djAudioInitPromiseRef.current) return djAudioInitPromiseRef.current;

        const promise = (async () => {
            const { getSampleAudioContext } = await loadStrudelEngine();
            const ctx = await getSampleAudioContext();
            if (!mixerMounted.current) throw new Error('Mixer closed');
            const master = ctx.createGain();
            // Leave 3 dB for overlapping signals at the center of the equal-power fade.
            // This is headroom, not a limiter; large EQ boosts can still clip.
            master.gain.value = DJ_HEADROOM_GAIN;
            master.connect(ctx.destination);

            const createChannel = (onTrackEnded: () => void): DjChannel => {
                const input = ctx.createGain();

                const low = ctx.createBiquadFilter();
                low.type = 'lowshelf';
                low.frequency.value = 300;
                low.gain.value = 0;

                const mid = ctx.createBiquadFilter();
                mid.type = 'peaking';
                mid.frequency.value = 1200;
                mid.Q.value = 0.7;
                mid.gain.value = 0;

                const high = ctx.createBiquadFilter();
                high.type = 'highshelf';
                high.frequency.value = 2500;
                high.gain.value = 0;

                const filter = ctx.createBiquadFilter();
                filter.type = 'lowpass';
                filter.frequency.value = 20000;
                filter.Q.value = 0.7;

                const postMix = ctx.createGain();
                postMix.gain.value = 0;
                const crossMix = ctx.createGain();
                crossMix.gain.value = Math.SQRT1_2;

                input.connect(low);
                low.connect(mid);
                mid.connect(high);
                high.connect(filter);
                filter.connect(postMix);
                postMix.connect(crossMix);
                crossMix.connect(master);

                const deck = new AudioDeck(ctx, input, onTrackEnded);
                return { input, low, mid, high, filter, postMix, crossMix, deck, meter: attachDjPcmMeter(crossMix) };
            };

            const engine: DjAudio = {
                ctx,
                master,
                masterMeter: attachDjPcmMeter(master),
                deckA: createChannel(() => {
                    cancelTransition('Transition stopped because Deck A reached the end.');
                    setDeckAPlaying(false);
                }),
                deckB: createChannel(() => {
                    cancelTransition('Transition stopped because Deck B reached the end.');
                    setDeckBPlaying(false);
                }),
            };

            djAudioRef.current = engine;
            setDjAudioVersion((v) => v + 1);
            return engine;
        })();

        djAudioInitPromiseRef.current = promise;
        try {
            return await promise;
        } finally {
            djAudioInitPromiseRef.current = null;
        }
    }, [beginAudioInit, cancelTransition]);

    const getRecordingSource = useCallback(async () => {
        if (mediaRequest.current) throw new Error('Wait for the audio source change to finish.');
        return (await ensureDjAudio()).master;
    }, [ensureDjAudio]);

    const getCueGraph = useCallback(() => ensureDjAudio().then(({ ctx, deckA, deckB }) => ({
        context: ctx, sourceA: deckA.filter, sourceB: deckB.filter,
    })), [ensureDjAudio]);

    const cancelPhaseJump = useCallback(() => {
        cancelTransition('Transition cancelled after a deck timing or source change.');
        const audio = djAudioRef.current;
        const cancelledA = audio?.deckA.deck.cancelScheduledSeek();
        const cancelledB = audio?.deckB.deck.cancelScheduledSeek();
        if (cancelledA || cancelledB) setBeatMatchStatus('Pending phase alignment cancelled.');
    }, [cancelTransition]);

    const toggleReference = useCallback((deck: DeckId) => {
        cancelPhaseJump();
        setCueDeck(current => current === deck ? null : deck);
    }, [cancelPhaseJump]);

    const toggleDeckAPlay = useCallback(() => {
        cancelPendingDemo('Set load cancelled after a transport change. Your deck selections are unchanged.');
        cancelPhaseJump();
        void beginAudioInit();
        setDeckAPlaying(!deckAPlaying);
    }, [beginAudioInit, cancelPendingDemo, cancelPhaseJump, deckAPlaying]);

    const toggleDeckBPlay = useCallback(() => {
        cancelPendingDemo('Set load cancelled after a transport change. Your deck selections are unchanged.');
        cancelPhaseJump();
        void beginAudioInit();
        setDeckBPlaying(!deckBPlaying);
    }, [beginAudioInit, cancelPendingDemo, cancelPhaseJump, deckBPlaying]);

    useEffect(() => {
        if (!transition) return;
        const audio = djAudioRef.current;
        if (!audio) return;
        let raf = 0;
        let running = false;
        const stateChanged = () => {
            if (audio.ctx.state !== 'running') cancelTransition('Transition cancelled because browser audio stopped.');
        };
        const tick = () => {
            if (transitionRef.current !== transition) return;
            if (audio.ctx.state !== 'running') { stateChanged(); return; }
            const time = audio.ctx.currentTime;
            if (time >= transition.end) {
                transitionRef.current = null;
                armedFollower.current = null;
                setFaderPosition(transition.endFraction * 2 - 1);
                setTransition(null);
                setTransitionStatus(`Transition complete. Deck ${transition.intent.from === 'A' ? 'B' : 'A'} is on the master.`);
                onTransitionEnd?.('completed');
                return;
            }
            if (time >= transition.when && !running) {
                running = true;
                setTransitionStatus(`Transition running · ${transition.intent.bars} bars.`);
            }
            // React observes the clock for the UI and cue sheet. DSP is already scheduled.
            setFaderPosition(getDjTransitionFraction(transition, time) * 2 - 1);
            raf = requestAnimationFrame(tick);
        };
        audio.ctx.addEventListener('statechange', stateChanged);
        raf = requestAnimationFrame(tick);
        return () => { cancelAnimationFrame(raf); audio.ctx.removeEventListener('statechange', stateChanged); };
    }, [transition, cancelTransition, onTransitionEnd, setFaderPosition]);

    useLayoutEffect(() => {
        if (!active) {
            cancelPendingDemo('Set load cancelled when you left the DJ workspace. Your decks are unchanged.');
        }
    }, [active, cancelPendingDemo]);

    useEffect(() => {
        if (!active) cancelTransition('Transition cancelled when you left the DJ workspace.');
    }, [active, cancelTransition]);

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

    const tempoKnown = deckAItem.bpm !== null && deckBItem.bpm !== null;
    const deckABaseBpm = deckAItem.bpm ?? bpm;
    const deckBBaseBpm = deckBItem.bpm ?? bpm;
    const deckAName = deckAItem.name;
    const deckBName = deckBItem.name;
    const deckAIsUploaded = deckASource.kind === 'uploaded' && deckAItem.kind === 'uploaded';
    const deckBIsUploaded = deckBSource.kind === 'uploaded' && deckBItem.kind === 'uploaded';
    const masterDetuneCents = Math.round((masterPitch - 0.5) * 2400);
    const pitchRateA = deckAIsUploaded ? 2 ** ((masterDetuneCents + pitchPlayCentsA) / 1200) : 1;
    const pitchRateB = deckBIsUploaded ? 2 ** ((masterDetuneCents + pitchPlayCentsB) / 1200) : 1;
    const bpmA = deckABaseBpm * deckASpeed * pitchRateA;
    const bpmB = deckBBaseBpm * deckBSpeed * pitchRateB;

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

    const confirmTransition = useCallback((intent: DjTransitionIntent, stamp: string) => {
        if (transitionRef.current) return false;
        const prepared = prepareTransition(intent);
        if (!prepared.ready || prepared.stamp !== stamp) {
            setTransitionStatus(prepared.ready ? 'The decks or fader changed. Preview again before confirming.' : prepared.note);
            return false;
        }
        const { plan, audio, preparedCue, followerId } = prepared;
        const follower = followerId === 'A' ? audio.deckA.deck : audio.deckB.deck;
        if (preparedCue !== null && !follower.playAt(plan.when, preparedCue)) return false;
        try {
            scheduleDjTransition(plan, audio.deckA.crossMix.gain, audio.deckB.crossMix.gain);
        } catch {
            if (preparedCue !== null) follower.pause();
            setTransitionStatus('The audio engine could not schedule this fade. You can still use the crossfader.');
            return false;
        }
        transitionRef.current = plan;
        if (preparedCue !== null) {
            armedFollower.current = followerId;
            (followerId === 'A' ? setDeckAPlaying : setDeckBPlaying)(true);
        }
        setTransition(plan);
        setTransitionStatus(`Transition scheduled at Deck ${intent.from} bar ${plan.leaderBar} · ${intent.bars} bars.`);
        return true;
    }, [prepareTransition]);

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
            if (deckAPlaying) engine.deckA.deck.play();
            else engine.deckA.deck.pause();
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
            if (deckBPlaying) engine.deckB.deck.play();
            else engine.deckB.deck.pause();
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

    // Animate platters while playing (speed affects rotation rate)
    useEffect(() => {
        const interval = setInterval(() => {
            const baseA = bpm > 0 ? deckABaseBpm / bpm : 1;
            const baseB = bpm > 0 ? deckBBaseBpm / bpm : 1;
            const speedA = clamp(baseA * deckASpeed, 0.25, 4);
            const speedB = clamp(baseB * deckBSpeed, 0.25, 4);
            if (deckAPlaying) setDeckARotation(r => (r + 2.2 * speedA) % 360);
            if (deckBPlaying) setDeckBRotation(r => (r + 2.2 * speedB) % 360);
        }, 50);
        return () => clearInterval(interval);
    }, [bpm, deckAPlaying, deckABaseBpm, deckASpeed, deckBPlaying, deckBBaseBpm, deckBSpeed]);

    // Build and evaluate the mixed Strudel code (throttled so fast drags don't glitch).
    useEffect(() => {
        if (pendingEvalRef.current !== null) {
            cancelAnimationFrame(pendingEvalRef.current);
        }

        pendingEvalRef.current = requestAnimationFrame(() => {
            pendingEvalRef.current = null;

            const exitA = reverbExitA ? 1 : 0;
            const exitB = reverbExitB ? 1 : 0;

            const parts: string[] = [];

            const deckAPads = PADS_A.filter((_, i) => samplerPadsA[i]);
            const deckAHasPattern = deckAPlaying && deckAItem.kind === 'synthetic';
            if (deckAHasPattern || deckAPads.length > 0) {
                const baseA = bpm > 0 ? deckABaseBpm / bpm : 1;
                const speedA = clamp(baseA * deckASpeed, 0.25, 4);
                const exprs: string[] = [];

                if (deckAHasPattern) {
                    let expr = buildDeckExpr(deckAItem.pattern, {
                        gain: 0.7,
                        speed: speedA,
                        filter: deckAFilter,
                        eqLow: deckAEqLow,
                        eqMid: deckAEqMid,
                        eqHigh: deckAEqHigh,
                    });
                    if (exitA) {
                        expr = `(${expr}).room(0.85).roomsize(14).release(0.9)`;
                    }
                    exprs.push(expr);
                }

                for (const expr of deckAPads) {
                    let out = buildDeckExpr(expr, {
                        gain: 0.63,
                        speed: speedA,
                        filter: deckAFilter,
                        eqLow: deckAEqLow,
                        eqMid: deckAEqMid,
                        eqHigh: deckAEqHigh,
                    });
                    if (exitA) {
                        out = `(${out}).room(0.85).roomsize(14).release(0.9)`;
                    }
                    exprs.push(out);
                }

                if (exprs.length > 0) {
                    let deckOut = exprs.length === 1 ? exprs[0] : `stack(${exprs.join(', ')})`;
                    for (let i = 0; i < fxPadsA.length; i++) {
                        if (!fxPadsA[i]) continue;
                        deckOut = applyPadFx(deckOut, padFxAssignA[i] ?? 'reverb');
                    }
                    parts.push(`(${deckOut}).orbit(${DJ_STRUDEL_ORBITS.A})`);
                }
            }

            const deckBPads = PADS_B.filter((_, i) => samplerPadsB[i]);
            const deckBHasPattern = deckBPlaying && deckBItem.kind === 'synthetic';
            if (deckBHasPattern || deckBPads.length > 0) {
                const baseB = bpm > 0 ? deckBBaseBpm / bpm : 1;
                const speedB = clamp(baseB * deckBSpeed, 0.25, 4);
                const exprs: string[] = [];

                if (deckBHasPattern) {
                    let expr = buildDeckExpr(deckBItem.pattern, {
                        gain: 0.7,
                        speed: speedB,
                        filter: deckBFilter,
                        eqLow: deckBEqLow,
                        eqMid: deckBEqMid,
                        eqHigh: deckBEqHigh,
                    });
                    if (exitB) {
                        expr = `(${expr}).room(0.85).roomsize(14).release(0.9)`;
                    }
                    exprs.push(expr);
                }

                for (const expr of deckBPads) {
                    let out = buildDeckExpr(expr, {
                        gain: 0.63,
                        speed: speedB,
                        filter: deckBFilter,
                        eqLow: deckBEqLow,
                        eqMid: deckBEqMid,
                        eqHigh: deckBEqHigh,
                    });
                    if (exitB) {
                        out = `(${out}).room(0.85).roomsize(14).release(0.9)`;
                    }
                    exprs.push(out);
                }

                if (exprs.length > 0) {
                    let deckOut = exprs.length === 1 ? exprs[0] : `stack(${exprs.join(', ')})`;
                    for (let i = 0; i < fxPadsB.length; i++) {
                        if (!fxPadsB[i]) continue;
                        deckOut = applyPadFx(deckOut, padFxAssignB[i] ?? 'reverb');
                    }
                    parts.push(`(${deckOut}).orbit(${DJ_STRUDEL_ORBITS.B})`);
                }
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
                        audio.releasePatternRouting = acquireDjStrudelRouting({ A: audio.deckA.postMix, B: audio.deckB.postMix });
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
        deckAFilter,
        deckBFilter,
        deckAEqLow,
        deckAEqMid,
        deckAEqHigh,
        deckBEqLow,
        deckBEqMid,
        deckBEqHigh,
        deckAItem,
        deckBItem,
        deckABaseBpm,
        deckBBaseBpm,
        samplerPadsA,
        samplerPadsB,
        fxPadsA,
        fxPadsB,
        padFxAssignA,
        padFxAssignB,
        masterPitch,
        reverbExitA,
        reverbExitB,
        ensureDjAudio,
    ]);

    // Separate mixer gain from crossfade automation; moving EQ never rewrites a scheduled curve.
    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio) return;

        const now = audio.ctx.currentTime;
        const gainA = deckAVolume * deckAFader;
        const gainB = deckBVolume * deckBFader;
        const exitGainA = gainA * (reverbExitA ? 0.35 : 1);
        const exitGainB = gainB * (reverbExitB ? 0.35 : 1);

        audio.deckA.postMix.gain.setTargetAtTime(exitGainA, now, 0.01);
        audio.deckB.postMix.gain.setTargetAtTime(exitGainB, now, 0.01);
        audio.master.gain.setTargetAtTime(masterVolume * DJ_HEADROOM_GAIN, now, 0.01);

        audio.deckA.low.gain.setValueAtTime(eqToDb(deckAEqLow), now);
        audio.deckA.mid.gain.setValueAtTime(eqToDb(deckAEqMid), now);
        audio.deckA.high.gain.setValueAtTime(eqToDb(deckAEqHigh), now);
        applyFilterToNode(audio.deckA.filter, deckAFilter);

        audio.deckB.low.gain.setValueAtTime(eqToDb(deckBEqLow), now);
        audio.deckB.mid.gain.setValueAtTime(eqToDb(deckBEqMid), now);
        audio.deckB.high.gain.setValueAtTime(eqToDb(deckBEqHigh), now);
        applyFilterToNode(audio.deckB.filter, deckBFilter);
    }, [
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
        masterVolume,
        reverbExitA,
        reverbExitB,
        djAudioVersion,
    ]);

    useEffect(() => {
        const audio = djAudioRef.current;
        if (!audio || transitionRef.current) return;
        const gains = djTransitionGains((crossfader + 1) / 2);
        const now = audio.ctx.currentTime;
        audio.deckA.crossMix.gain.setTargetAtTime(gains.a, now, 0.01);
        audio.deckB.crossMix.gain.setTargetAtTime(gains.b, now, 0.01);
    }, [crossfader, djAudioVersion]);

    const clearDeckPads = useCallback((deck: DeckId) => {
        if (deck === 'A') {
            setSamplerPadsA([false, false, false, false]);
            setFxPadsA([false, false, false, false]);
            return;
        }
        setSamplerPadsB([false, false, false, false]);
        setFxPadsB([false, false, false, false]);
    }, []);

    const stopDjDecks = useCallback(() => {
        cancelPendingDemo('Set load cancelled by Stop. Your deck selections are unchanged.');
        cancelTransition('Transition cancelled. DJ decks stopped.', 'stopped');
        cancelPhaseJump();
        const audio = djAudioRef.current;
        audio?.deckA.deck.pause();
        audio?.deckB.deck.pause();
        setDeckAPlaying(false);
        setDeckBPlaying(false);
        clearDeckPads('A');
        clearDeckPads('B');
    }, [cancelPendingDemo, cancelPhaseJump, cancelTransition, clearDeckPads]);

    const setPadMode = useCallback((deck: DeckId, mode: PadMode) => {
        clearDeckPads(deck);
        if (deck === 'A') {
            setPadModeA(mode);
        } else {
            setPadModeB(mode);
        }
    }, [clearDeckPads]);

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

    const handlePadPress = useCallback((deck: DeckId, padIndex: number) => {
        cancelPendingDemo('Set load cancelled after a performance pad action. Your deck selections are unchanged.');
        const mode = deck === 'A' ? padModeA : padModeB;
        const isShift = deck === 'A' ? shiftA : shiftB;
        const isUploaded = deck === 'A' ? deckAIsUploaded : deckBIsUploaded;
        const item = deck === 'A' ? deckAItem : deckBItem;
        const grid = item.kind === 'uploaded' && item.bpm !== null && item.downbeatSec !== null
            ? { bpm: item.bpm, downbeatSec: item.downbeatSec } : null;
        if (isUploaded && (mode === 'loop' || mode === 'fx') && !grid) {
            setBeatMatchStatus('Set BPM and the first downbeat before using beat-grid pads.');
            return;
        }
        if (mode !== 'sampler') cancelPhaseJump();
        void beginAudioInit();

        const toggle = (arr: boolean[]) => arr.map((v, i) => (i === padIndex ? !v : v));
        const setPlaying = (playing: boolean) => {
            if (deck === 'A') setDeckAPlaying(playing);
            else setDeckBPlaying(playing);
        };

        if (mode === 'sampler') {
            if (deck === 'A') setSamplerPadsA(toggle);
            else setSamplerPadsB(toggle);
            return;
        }

        if (mode === 'hotcue') {
            if (!isUploaded) {
                if (deck === 'A') {
                    setDeckASource({ kind: 'synthetic', index: clamp(padIndex, 0, Math.max(0, SYNTH_LIBRARY.length - 1)) });
                    setDeckAPlaying(true);
                } else {
                    setDeckBSource({ kind: 'synthetic', index: clamp(padIndex, 0, Math.max(0, SYNTH_LIBRARY.length - 1)) });
                    setDeckBPlaying(true);
                }
                return;
            }

            const cue = deck === 'A' ? hotcuesA[padIndex] : hotcuesB[padIndex];
            const pitchPlay = isShift && cue != null;
            if (pitchPlay) {
                const centsByPad = [0, 300, 700, 1200] as const;
                const cents = centsByPad[clamp(padIndex, 0, centsByPad.length - 1)];
                if (deck === 'A') setPitchPlayCentsA(cents);
                else setPitchPlayCentsB(cents);
            }

            void ensureDjAudio().then((engine) => {
                const audioDeck = deck === 'A' ? engine.deckA.deck : engine.deckB.deck;
                if (!audioDeck.isLoaded()) return;
                const now = audioDeck.getCurrentTimeSec();

                if (cue == null) {
                    if (deck === 'A') {
                        setHotcuesA((prev) => prev.map((v, i) => (i === padIndex ? now : v)));
                    } else {
                        setHotcuesB((prev) => prev.map((v, i) => (i === padIndex ? now : v)));
                    }
                    return;
                }

                if (pitchPlay) {
                    audioDeck.seek(cue);
                    audioDeck.play();
                    return;
                }

                if (!isShift) {
                    audioDeck.seek(cue);
                    audioDeck.play();
                }
            });

            if (cue != null || !isShift) setPlaying(true);
            return;
        }

        if (mode === 'loop') {
            if (!isUploaded || !grid) return;

            const beatsByPad = [1, 2, 4, 8] as const;
            const beats = beatsByPad[clamp(padIndex, 0, beatsByPad.length - 1)];

            void ensureDjAudio().then((engine) => {
                const audioDeck = deck === 'A' ? engine.deckA.deck : engine.deckB.deck;
                if (!audioDeck.isLoaded()) return;

                const beatLenSec = 60 / grid.bpm;
                const t = audioDeck.getCurrentTimeSec();
                const beatsFromDownbeat = Math.max(0, Math.floor((t - grid.downbeatSec) / beatLenSec));
                const start = grid.downbeatSec + beatsFromDownbeat * beatLenSec;
                const end = start + beats * beatLenSec;
                if (end <= audioDeck.getDurationSec()) {
                    audioDeck.setLoop({ enabled: true, startSec: start, endSec: end });
                    rememberLoop(deck, { enabled: true, startSec: start, endSec: end });
                    if (t < start || t >= end) audioDeck.seek(start);
                } else {
                    (deck === 'A' ? setLoopPadA : setLoopPadB)(null);
                    setBeatMatchStatus('This loop would run past the end of the track.');
                }
            });

            if (deck === 'A') setLoopPadA(padIndex);
            else setLoopPadB(padIndex);
            setPlaying(true);
            return;
        }

        if (mode === 'fx') {
            if (!isUploaded) {
                if (deck === 'A') setFxPadsA(toggle);
                else setFxPadsB(toggle);
                return;
            }
            if (!grid) return;

            void ensureDjAudio().then((engine) => {
                const audioDeck = deck === 'A' ? engine.deckA.deck : engine.deckB.deck;
                if (!audioDeck.isLoaded()) return;

                const beatLenSec = 60 / grid.bpm;
                const t = audioDeck.getCurrentTimeSec();
                const beatsFromDownbeat = (t - grid.downbeatSec) / beatLenSec;
                const bar = Math.max(0, Math.floor(beatsFromDownbeat / 4));
                const barStart = grid.downbeatSec + bar * 4 * beatLenSec;
                const target = barStart + clamp(padIndex, 0, 3) * beatLenSec;

                audioDeck.seek(target);
                audioDeck.play();
            });

            setPlaying(true);
        }
    }, [
        beginAudioInit,
        cancelPendingDemo,
        cancelPhaseJump,
        deckAIsUploaded,
        deckAItem,
        deckBIsUploaded,
        deckBItem,
        ensureDjAudio,
        hotcuesA,
        hotcuesB,
        rememberLoop,
        padModeA,
        padModeB,
        shiftA,
        shiftB,
    ]);

    const handlePadRelease = useCallback((deck: DeckId, padIndex: number) => {
        const mode = deck === 'A' ? padModeA : padModeB;
        const isUploaded = deck === 'A' ? deckAIsUploaded : deckBIsUploaded;
        if (mode === 'hotcue' && isUploaded) {
            if (deck === 'A') setPitchPlayCentsA(0);
            else setPitchPlayCentsB(0);
        }

        if (mode !== 'loop') return;
        if (!isUploaded) return;

        const isActive = deck === 'A' ? loopPadA === padIndex : loopPadB === padIndex;
        if (!isActive) return;

        if (deck === 'A') setLoopPadA(null);
        else setLoopPadB(null);

        void ensureDjAudio().then((engine) => {
            const audioDeck = deck === 'A' ? engine.deckA.deck : engine.deckB.deck;
            if (!audioDeck.isLoaded()) return;
            audioDeck.setLoop({ enabled: false, startSec: 0, endSec: audioDeck.getDurationSec() });
            rememberLoop(deck, null);
        });
    }, [deckAIsUploaded, deckBIsUploaded, ensureDjAudio, loopPadA, loopPadB, padModeA, padModeB, rememberLoop]);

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

    const aiBeatMatch = useCallback(() => {
        if (!cueDeck) {
            setBeatMatchStatus('Choose Ref on the deck that should lead.');
            return;
        }
        const leadIsA = cueDeck === 'A';
        const leader = leadIsA ? deckAItem : deckBItem;
        const follower = leadIsA ? deckBItem : deckAItem;
        const followerId = leadIsA ? 'B' : 'A';
        if (leader.bpm === null || follower.bpm === null) {
            setBeatMatchStatus('Add BPM for both decks first. No tempo or phase change applied.');
            return;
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
            setBeatMatchStatus('Target tempo is outside the deck speed range; no change applied.');
            return;
        }
        cancelPhaseJump();
        setTempoSyncA(false);
        setTempoSyncB(false);
        (leadIsA ? setDeckBSpeed : setDeckASpeed)(next);
        const tempoMatched = `${cueDeck} → ${followerId} · Tempo ${leadBpm.toFixed(1)} BPM.`;
        if (leader.kind !== 'uploaded' || follower.kind !== 'uploaded' || leader.downbeatSec === null || follower.downbeatSec === null) {
            setBeatMatchStatus(`${tempoMatched} Phase requires two file decks with downbeats set.`);
            return;
        }
        if (!audio || !leadDeck || !followDeck || !pcmPlaying) {
            setBeatMatchStatus(`${tempoMatched} Start both decks to align their phase.`);
            return;
        }
        followDeck.setPlaybackRate(next);
        if (leadDeck.isLooping() || followDeck.isLooping()) {
            setBeatMatchStatus(`${tempoMatched} Leave loops before aligning phase.`);
            return;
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
        setBeatMatchStatus(scheduled ? `${tempoMatched} Phase alignment scheduled at the next safe beat.` : `${tempoMatched} No safe upcoming beat pair to align.`);
    }, [bpmA, bpmB, cueDeck, cancelPhaseJump, deckAItem, deckBItem, pitchRateA, pitchRateB]);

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
        (first ? setLoopPadA : setLoopPadB)(null);
        (first ? setFxPadsA : setFxPadsB)([false, false, false, false]);
        // Replacing a source should stop that deck, never start it.
        const audioDeck = first ? djAudioRef.current?.deckA.deck : djAudioRef.current?.deckB.deck;
        audioDeck?.load(null);
        (first ? loadedUploadARef : loadedUploadBRef).current = null;
        playing(false);
        select(source);
    }, [cancelPendingDemo, cancelPhaseJump, rememberLoop]);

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
        setMediaStatus({ message: `Grid updated for ${item.name}. This grid is user-supplied, not measured.` });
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

    const loadBrowseToDeckA = useCallback(() => {
        if (browseItem.kind === 'synthetic') {
            assignDeckSource('A', { kind: 'synthetic', index: clampIndex(browseIndex, SYNTH_LIBRARY.length) });
        } else {
            assignDeckSource('A', { kind: 'uploaded', id: browseItem.id });
        }
    }, [assignDeckSource, browseIndex, browseItem]);

    const loadBrowseToDeckB = useCallback(() => {
        if (browseItem.kind === 'synthetic') {
            assignDeckSource('B', { kind: 'synthetic', index: clampIndex(browseIndex, SYNTH_LIBRARY.length) });
        } else {
            assignDeckSource('B', { kind: 'uploaded', id: browseItem.id });
        }
    }, [assignDeckSource, browseIndex, browseItem]);

    const localUnlock = useRef(false);
    const isAudioUnlocked = () => active && localUnlock.current && djAudioRef.current?.ctx.state === 'running';
    const unlockDjAudio = async () => {
        try {
            const audio = await ensureDjAudio();
            if (audio.ctx.state === 'suspended') await audio.ctx.resume();
            localUnlock.current = audio.ctx.state === 'running';
            setTransitionStatus(localUnlock.current ? 'DJ audio unlocked locally. Neither deck was started.' : 'DJ audio is still locked.');
        } catch {
            localUnlock.current = false;
            setTransitionStatus('Could not unlock DJ audio. Check your browser’s audio settings and try again.');
        }
    };
    const playDeck = (deck: DeckId, allowUnlock: boolean) => {
        const a = deck === 'A';
        if (!active || mediaRequest.current || (!allowUnlock && !isAudioUnlocked())) return false;
        if ((a ? deckAItem : deckBItem).kind !== 'uploaded') return false;
        if (a ? deckAPlaying : deckBPlaying) return true;
        if (allowUnlock) {
            localUnlock.current = true;
            void beginAudioInit().catch(() => { localUnlock.current = false; });
        } else {
            const player = a ? djAudioRef.current?.deckA.deck : djAudioRef.current?.deckB.deck;
            if (!player?.isLoaded()) return false;
            player.play();
            if (!player.isPlaying()) return false;
        }
        (a ? setDeckAPlaying : setDeckBPlaying)(true);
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
        return `Deck ${deck} prepared at cue 1 (${cue.toFixed(3)} s), matched to ${(a ? bpmB : bpmA).toFixed(1)} BPM. Only the leader is on the master.`;
    };
    const gridSummary = [deckAItem, deckBItem].map((item, i) => `${i ? 'B' : 'A'}: ${item.bpm ?? 'unknown'} BPM, downbeat ${item.kind === 'uploaded' && item.downbeatSec !== null ? item.downbeatSec + ' s' : 'not set'}`).join('; ');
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
                A: visibleDeck(deckAItem, !!audio?.deckA.deck.isPlaying()), B: visibleDeck(deckBItem, !!audio?.deckB.deck.isPlaying()),
            }, automation: !plan || !audio ? 'idle' : audio.ctx.currentTime < plan.when ? 'scheduled' : 'running' };
        },
        ready(plan) {
            if (!approvedSetPlan || plan.decks.A !== approvedSetPlan.decks.A || plan.decks.B !== approvedSetPlan.decks.B ||
                plan.transition.from !== approvedSetPlan.transition.from || plan.transition.bars !== approvedSetPlan.transition.bars || transitionRef.current) return false;
            const prepared = prepareTransition({ version: 1, ...plan.transition });
            return prepared.ready && prepared.preparedCue !== null;
        },
        cancelRemote() { cancelTransition('IDE transition cancelled: pairing revoked.', 'revoked'); },
        isAudioUnlocked, play: playDeck, stop: stopDjDecks,
        perform(intent) {
            if (!isAudioUnlocked()) return false;
            const checked = prepareTransition(intent);
            return checked.ready && confirmTransition(intent, checked.stamp);
        },
        run(action) {
            if (!active) return 'Open the DJ workspace first.';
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
        <div className="min-h-full w-full overflow-x-hidden bg-[#0b0f14] p-4 text-slate-100 max-sm:p-3">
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

            <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                    <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-cyan-300/25 bg-cyan-300/10 text-cyan-200">
                            <Disc3 className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                            <h2 className="truncate text-base font-semibold text-white">Performance Mixer</h2>
                            <p className="truncate text-xs text-slate-500">
                                Deck A: {deckAName} · Deck B: {deckBName}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-medium text-slate-300">
                            <Gauge className="h-3.5 w-3.5 text-cyan-300" />
                            <span className="tabular-nums">{Math.round(bpm)} BPM</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-medium text-slate-300">
                            <ListMusic className="h-3.5 w-3.5 text-fuchsia-300" />
                            {browseCount} tracks
                        </span>
                    </div>
                </div>

                <section
                    aria-label="DJ audio sources"
                    className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#10161d] p-3"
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
                        <p>Load two full CC0 tracks by Tricks &amp; Traps, or drop a cleared audio file here. Local files stay on this device for this session.</p>
                        <label className="flex items-start gap-2 text-slate-300">
                            <input type="checkbox" className="mt-0.5 accent-cyan-300" checked={canMixLocal} disabled={mediaBusy} onChange={event => setCanMixLocal(event.currentTarget.checked)} />
                            I have permission to mix the local recording.
                        </label>
                        {mediaStatus ? <p role={mediaStatus.error ? 'alert' : 'status'} className={mediaStatus.error ? 'text-rose-300' : 'text-cyan-100'}>{mediaStatus.message}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" onClick={openImportAudio} disabled={mediaBusy || !canMixLocal} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-slate-100 disabled:opacity-40">Choose audio file</button>
                        <button type="button" onClick={() => void loadDemoTracks()} disabled={mediaBusy || recordingActive || deckAPlaying || deckBPlaying || transition !== null || samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)} title="Replace both stopped deck selections without starting playback" className="min-h-9 rounded-md border border-cyan-300/30 bg-cyan-300/10 px-3 text-xs font-semibold text-cyan-100 disabled:opacity-40">Load demo decks</button>
                        {mediaBusy ? <button type="button" onClick={cancelMediaLoad} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-slate-100">Cancel media load</button> : null}
                        <a href={demoTracks[0].sourcePage} target="_blank" rel="noreferrer" className="text-xs text-slate-300 underline">Source &amp; license</a>
                    </div>
                    <DJDownloadCatalog selectedId={nextDownloadCreditId} onSelect={setNextDownloadCreditId} disabled={mediaBusy} />
                </section>

                <DJSetDraftPanel proposal={djSetProposal} active={active} mediaBusy={mediaBusy}
                    blocked={recordingActive || deckAPlaying || deckBPlaying || transition !== null || samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)}
                    names={{ A: deckAName, B: deckBName }} sourceIds={{ A: deckAItem.id, B: deckBItem.id }} dismiss={onDismissDjSet}
                    load={async (plan, signal) => {
                        const result = await loadDemoTracks(plan, signal);
                        if (result) setLoadedSetPhrase({ id: crypto.randomUUID(), intent: { version: 1, ...plan.transition }, previousChatId: transitionProposal?.id });
                        return result;
                    }} />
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
                />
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
                <DJCuePanel active={active} canCueA={deckAIsUploaded} canCueB={deckBIsUploaded} getGraph={getCueGraph} />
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
                    preview={prepareTransition}
                    confirm={confirmTransition}
                    cancel={() => cancelTransition()}
                    stop={stopDjDecks}
                    canStop={deckAPlaying || deckBPlaying || transition !== null || samplerPadsA.some(Boolean) || samplerPadsB.some(Boolean)}
                />

                <div className="grid w-full gap-4 xl:grid-cols-[minmax(280px,1fr)_minmax(340px,430px)_minmax(280px,1fr)]">
                    <DeckPanel
                        deckId="A"
                        accent="#22d3ee"
                        rotation={deckARotation}
                        isPlaying={deckAPlaying}
                        bpm={bpmA}
                        bpmKnown={deckAItem.bpm !== null}
                        waveform={deckAItem.kind === 'uploaded' ? deckAItem.waveform : undefined}
                        trackName={deckAName}
                        patternIndex={deckAHotcueIndex}
                        onTogglePlay={() => { if (deckAIsUploaded && !deckAPlaying && !mediaBusy) playDeck('A', true); else toggleDeckAPlay(); }}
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
                        hotcues={hotcuesA}
                        loopPad={loopPadA}
                        isCueActive={cueDeck === 'A'}
                        onToggleCue={() => toggleReference('A')}
                        onPadPress={(i) => handlePadPress('A', i)}
                        onPadRelease={(i) => handlePadRelease('A', i)}
                    />

                    <MixerPanel
                        accentA="#22d3ee"
                        accentB="#e879f9"
                        deckAName={deckAName}
                        deckBName={deckBName}
                        deckAPlaying={deckAPlaying}
                        deckBPlaying={deckBPlaying}
                        filePeakA={djAudioVersion ? pcmLevel.a : deckAIsUploaded ? SILENCE_FLOOR_DBFS : null}
                        filePeakB={djAudioVersion ? pcmLevel.b : deckBIsUploaded ? SILENCE_FLOOR_DBFS : null}
                        filePeakMaster={djAudioVersion ? pcmLevel.master : deckAIsUploaded || deckBIsUploaded ? SILENCE_FLOOR_DBFS : null}
                        cueAActive={cueDeck === 'A'}
                        cueBActive={cueDeck === 'B'}
                        onCueA={() => toggleReference('A')}
                        onCueB={() => toggleReference('B')}
                        trimA={deckAVolume}
                        trimB={deckBVolume}
                        onTrimA={setDeckAVolume}
                        onTrimB={setDeckBVolume}
                        faderA={deckAFader}
                        faderB={deckBFader}
                        onFaderA={value => { cancelTransition('Transition cancelled by the manual Deck A fader.'); setDeckAFader(value); }}
                        onFaderB={value => { cancelTransition('Transition cancelled by the manual Deck B fader.'); setDeckBFader(value); }}
                        eqA={{ low: deckAEqLow, mid: deckAEqMid, high: deckAEqHigh }}
                        eqB={{ low: deckBEqLow, mid: deckBEqMid, high: deckBEqHigh }}
                        onEqA={{ low: setDeckAEqLow, mid: setDeckAEqMid, high: setDeckAEqHigh }}
                        onEqB={{ low: setDeckBEqLow, mid: setDeckBEqMid, high: setDeckBEqHigh }}
                        filterA={deckAFilter}
                        filterB={deckBFilter}
                        onFilterA={setDeckAFilter}
                        onFilterB={setDeckBFilter}
                        master={masterVolume}
                        onMaster={setMasterVolume}
                        masterPitch={masterPitch}
                        onMasterPitch={value => { cancelPhaseJump(); setMasterPitch(value); }}
                        crossfader={crossfader}
                        onCrossfader={moveCrossfader}
                        tempoBpm={bpm}
                        onAiBeatMatch={aiBeatMatch}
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
                        onRemoveLocal={canRemoveLocal && !mediaBusy ? removeLocalTrack : undefined}
                        onImportBeatgrid={openImportBeatgrid}
                        canImportBeatgrid={browseItem.kind === 'uploaded'}
                    />

                    <DeckPanel
                        deckId="B"
                        accent="#e879f9"
                        rotation={deckBRotation}
                        isPlaying={deckBPlaying}
                        bpm={bpmB}
                        bpmKnown={deckBItem.bpm !== null}
                        waveform={deckBItem.kind === 'uploaded' ? deckBItem.waveform : undefined}
                        trackName={deckBName}
                        patternIndex={deckBHotcueIndex}
                        onTogglePlay={() => { if (deckBIsUploaded && !deckBPlaying && !mediaBusy) playDeck('B', true); else toggleDeckBPlay(); }}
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
                        hotcues={hotcuesB}
                        loopPad={loopPadB}
                        isCueActive={cueDeck === 'B'}
                        onToggleCue={() => toggleReference('B')}
                        onPadPress={(i) => handlePadPress('B', i)}
                        onPadRelease={(i) => handlePadRelease('B', i)}
                    />
                </div>
            </div>
        </div>
    );
}

function DeckPanel({
    deckId,
    accent,
    rotation,
    isPlaying,
    bpm,
    bpmKnown,
    waveform,
    trackName,
    patternIndex,
    onTogglePlay,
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
    hotcues,
    loopPad,
    isCueActive,
    onToggleCue,
    onPadPress,
    onPadRelease,
}: {
    deckId: DeckId;
    accent: string;
    rotation: number;
    isPlaying: boolean;
    bpm: number;
    bpmKnown: boolean;
    waveform?: number[];
    trackName: string;
    patternIndex: number;
    onTogglePlay: () => void;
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
    hotcues: Array<number | null>;
    loopPad: number | null;
    isCueActive: boolean;
    onToggleCue: () => void;
    onPadPress: (i: number) => void;
    onPadRelease: (i: number) => void;
}) {
    const deckNumber = deckId === 'A' ? '1' : '2';
    const tempoPercent = Math.round((speed - 1) * 100);
    const tempoKnob = clamp((speed - 0.5) / 1.5, 0, 1);

    const modeButton = (mode: PadMode, label: string) => {
        const active = padMode === mode;
        return (
            <button
                key={mode}
                onClick={() => onPadModeChange(mode)}
                className={`min-h-8 rounded-md border px-2 py-1 text-[10px] font-semibold uppercase transition-colors
                    ${active
                        ? 'border-cyan-300/45 bg-cyan-300/12 text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.16)]'
                        : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-100'}`}
            >
                {label}
            </button>
        );
    };

    return (
        <div
            className="relative mx-auto flex w-full max-w-[430px] min-w-0 flex-col gap-4 rounded-xl border border-white/10 bg-[#10161d] p-4 shadow-[0_18px_40px_rgba(0,0,0,0.24),inset_0_1px_0_rgba(255,255,255,0.04)]"
            style={{
                backgroundImage:
                    'linear-gradient(180deg, rgba(255,255,255,0.035) 0%, rgba(255,255,255,0.008) 100%), ' +
                    'repeating-linear-gradient(90deg, rgba(255,255,255,0.018) 0px, rgba(255,255,255,0.018) 1px, transparent 1px, transparent 5px)',
                backgroundBlendMode: 'overlay',
            }}
        >
            <div className="w-full flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[10px] font-semibold uppercase text-slate-500">
                        <Disc3 className="h-3.5 w-3.5" style={{ color: accent }} />
                        <span>Deck {deckNumber}</span>
                        <span className={`h-1.5 w-1.5 rounded-full ${isPlaying ? 'bg-emerald-300' : 'bg-slate-600'}`} />
                    </div>
                    <div className="mt-1 truncate text-lg font-semibold text-white">{trackName}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <span className="tabular-nums">
                            <span className="text-slate-400">BPM</span>{' '}
                            <span className="font-semibold" style={{ color: accent }}>{bpmKnown ? bpm.toFixed(1) : 'Unknown'}</span>
                        </span>
                        <span className="tabular-nums">
                            <span className="text-slate-400">Tempo</span>{' '}
                            <span className="font-semibold" style={{ color: accent }}>
                                {tempoPercent >= 0 ? '+' : ''}{tempoPercent}%
                            </span>
                        </span>
                        <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase text-slate-400">
                            {isUploaded ? 'Audio' : 'Pattern'}
                        </span>
                    </div>
                </div>

                <Knob
                    label="Pitch"
                    ariaLabel={`${deckId} tempo`}
                    accent={accent}
                    value={tempoKnob}
                    onChange={(v) => onSpeedChange(0.5 + clamp(v, 0, 1) * 1.5)}
                    size={54}
                />
            </div>

            <div className="relative flex w-full items-center justify-center">
                <div
                    className="absolute left-3 top-3 z-10 h-2 w-2 rounded-full"
                    style={{ background: accent, boxShadow: `0 0 18px ${accent}` }}
                    aria-hidden="true"
                />
                <Platter
                    deckId={deckId}
                    accent={accent}
                    rotation={rotation}
                    isPlaying={isPlaying}
                    bpm={bpmKnown ? bpm : null}
                    waveform={waveform}
                    trackName={trackName}
                    patternIndex={patternIndex}
                    onTogglePlay={onTogglePlay}
                />
            </div>

            <div className="w-full rounded-lg border border-white/10 bg-black/20 p-3 shadow-[inset_0_1px_18px_rgba(0,0,0,0.22)]">
                <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <span className="text-[10px] font-semibold uppercase text-slate-400">
                        Performance Pads
                    </span>
                    <div className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:justify-end">
                        <button
                            onClick={onToggleShift}
                            className={`min-h-8 rounded-md border px-2 py-1 text-[10px] font-semibold uppercase transition-colors
                                ${shift
                                    ? 'border-amber-300/45 bg-amber-300/14 text-amber-100 shadow-[0_0_18px_rgba(251,191,36,0.14)]'
                                    : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-100'}`}
                            aria-label={`${deckId} shift`}
                            title="Shift (toggle)"
                        >
                            Shift
                        </button>
                        {modeButton('hotcue', 'Hot Cue')}
                        {modeButton('loop', 'Loop')}
                        {modeButton('fx', 'FX')}
                        {modeButton('sampler', 'Neural Mix')}
                    </div>
                </div>

                {padMode === 'fx' && !isUploaded ? (
                    <div className="grid grid-cols-4 gap-1.5 mb-2">
                        {Array.from({ length: 4 }).map((_, i) => (
                            <button
                                key={i}
                                onClick={() => onCyclePadFx(i)}
                                className="min-h-8 rounded-md border border-white/10 bg-white/[0.04] py-1 text-[10px] font-semibold uppercase text-slate-300 transition-colors hover:border-fuchsia-300/35 hover:text-fuchsia-100"
                                aria-label={`${deckId} pad ${i + 1} fx assignment`}
                                title="Cycle pad effect"
                            >
                                {PAD_FX_LABEL[padFxAssign[i] ?? 'reverb']}
                            </button>
                        ))}
                    </div>
                ) : null}

                <div className="grid grid-cols-4 gap-2 max-sm:grid-cols-2">
                    {Array.from({ length: 4 }).map((_, i) => {
                        const active = (() => {
                            if (padMode === 'sampler') return Boolean(samplerPads[i]);
                            if (padMode === 'loop') return loopPad === i;
                            if (padMode === 'fx') return isUploaded ? false : Boolean(fxPads[i]);
                            if (padMode === 'hotcue') {
                                return isUploaded ? hotcues[i] != null : patternIndex === i;
                            }
                            return false;
                        })();

                        const label = (() => {
                            if (padMode === 'loop') return ['1', '2', '4', '8'][i] ?? String(i + 1);
                            if (padMode === 'fx') return isUploaded ? String(i + 1) : PAD_FX_LABEL[padFxAssign[i] ?? 'reverb'];
                            return String(i + 1);
                        })();

                        const hint = (() => {
                            if (!isUploaded) return 'Trigger';
                            if (padMode === 'hotcue') return shift ? 'Pitch play' : 'Hot cue';
                            if (padMode === 'loop') return 'Bounce loop';
                            if (padMode === 'fx') return 'Slicer';
                            return 'Trigger';
                        })();

                        return (
                            <button
                                key={i}
                                onPointerDown={() => onPadPress(i)}
                                onPointerUp={() => onPadRelease(i)}
                                onPointerLeave={() => onPadRelease(i)}
                                onPointerCancel={() => onPadRelease(i)}
                                className={`aspect-square rounded-md border transition-colors select-none
                                    ${active
                                        ? 'border-rose-300/75 bg-rose-400/20 shadow-[0_0_22px_rgba(251,113,133,0.28),inset_0_1px_0_rgba(255,255,255,0.08)]'
                                        : 'border-white/10 bg-[#080b10] shadow-[inset_0_0_18px_rgba(0,0,0,0.62)] hover:border-rose-300/35 hover:bg-white/[0.04]'}`}
                                aria-label={`${deckId} pad ${i + 1}`}
                                title={hint}
                            >
                                <span className="text-sm font-semibold text-slate-100">
                                    {label}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="grid w-full grid-cols-4 gap-2 pt-1 max-sm:grid-cols-2">
                <button
                    onClick={onSync}
                    type="button"
                    aria-label={`Deck ${deckId} tempo follow`}
                    aria-pressed={tempoSync}
                    title="Follow the other deck's tempo; does not align phase"
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold uppercase transition-colors
                        ${tempoSync
                            ? 'border-cyan-300/60 bg-cyan-300/16 text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.16)]'
                            : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-cyan-300/35 hover:text-cyan-100'}`}
                >
                    <Zap className="h-3.5 w-3.5" />
                    Tempo
                </button>
                <button
                    onClick={onReverbExit}
                    className="flex min-h-11 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-semibold uppercase text-slate-300 transition-colors hover:border-fuchsia-300/35 hover:text-fuchsia-100"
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
                            ? 'border-amber-300/60 bg-amber-300/16 text-amber-100 shadow-[0_0_18px_rgba(251,191,36,0.16)]'
                            : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-amber-300/35 hover:text-amber-100'}`}
                >
                    <Crosshair className="h-3.5 w-3.5" />
                    Ref
                </button>
                <button
                    onClick={onTogglePlay}
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold uppercase transition-colors
                        ${isPlaying
                            ? 'border-emerald-300/60 bg-emerald-300/16 text-emerald-100 shadow-[0_0_18px_rgba(52,211,153,0.16)]'
                            : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-emerald-300/35 hover:text-emerald-100'}`}
                >
                    {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                    {isPlaying ? 'Pause' : 'Play'}
                </button>
            </div>
        </div>
    );
}

function Platter({
    deckId,
    accent,
    rotation,
    isPlaying,
    bpm,
    waveform,
    trackName,
    patternIndex,
    onTogglePlay,
}: {
    deckId: DeckId;
    accent: string;
    rotation: number;
    isPlaying: boolean;
    bpm: number | null;
    waveform?: number[];
    trackName: string;
    patternIndex: number;
    onTogglePlay: () => void;
}) {
    const trackLabel = trackName || `Track ${String(patternIndex + 1).padStart(2, '0')}`;

    return (
        <div
            onClick={onTogglePlay}
            className="relative aspect-square w-full max-w-[280px] cursor-pointer select-none rounded-full"
            style={{
                filter: isPlaying ? `drop-shadow(0 0 30px ${accent}55)` : undefined,
            }}
            aria-label={`${deckId} platter`}
        >
            {/* Outer housing */}
            <div
                className="absolute inset-0 rounded-full"
                style={{
                    background: 'radial-gradient(circle at 30% 24%, #2b3440 0%, #161d25 34%, #080b11 68%, #020409 100%)',
                    boxShadow:
                        'inset 0 10px 24px rgba(255,255,255,0.08), ' +
                        'inset 0 -24px 36px rgba(0,0,0,0.75), ' +
                        '0 18px 36px rgba(0,0,0,0.38)',
                }}
            />

            {/* Rivet ring impression */}
            <div
                className="absolute inset-[1.5%] rounded-full opacity-55"
                style={{
                    background:
                        'repeating-conic-gradient(from 10deg, rgba(255,255,255,0.16) 0deg 4deg, rgba(0,0,0,0.4) 4deg 12deg)',
                    filter: 'blur(0.25px)',
                }}
                aria-hidden="true"
            />

            {/* LED ring */}
            <div
                className="absolute inset-[4%] rounded-full border-[5px]"
                style={{
                    borderColor: `${accent}80`,
                    boxShadow: `0 0 22px ${accent}44, inset 0 0 18px rgba(0,0,0,0.62)`,
                }}
            />

            {/* Rotating disc */}
            <div
                className="absolute inset-[8%] rounded-full"
                style={{
                    transform: `rotate(${rotation}deg)`,
                    transition: isPlaying ? 'transform 50ms linear' : undefined,
                }}
                aria-hidden="true"
            >
                <div
                    className="absolute inset-0 rounded-full"
                    style={{
                        background: 'radial-gradient(circle at 35% 30%, #27313d 0%, #121821 34%, #080b11 62%, #010204 100%)',
                        boxShadow: 'inset 0 18px 30px rgba(255,255,255,0.055), inset 0 -22px 36px rgba(0,0,0,0.85)',
                    }}
                />
                <div
                    className="absolute inset-[6%] rounded-full opacity-45"
                    style={{
                        background: 'repeating-conic-gradient(rgba(255,255,255,0.12) 0deg 1.2deg, transparent 1.2deg 5.5deg)',
                        filter: 'blur(0.3px)',
                    }}
                />
                <div
                    className="absolute inset-[20%] rounded-full"
                    style={{
                        background: 'radial-gradient(circle at 40% 40%, #0f172a 0%, #070a10 62%, #000 100%)',
                        boxShadow: 'inset 0 0 30px rgba(0,0,0,0.9), 0 0 18px rgba(0,0,0,0.65)',
                    }}
                />
            </div>

            {/* Decorative arcs */}
            <div
                className="absolute right-6 top-0 h-24 w-24 rounded-full border-[5px] border-white/10 border-b-transparent border-l-transparent"
                aria-hidden="true"
            />
            <div
                className="absolute bottom-0 left-6 h-28 w-28 rounded-full border-[5px] border-white/10 border-r-transparent border-t-transparent"
                aria-hidden="true"
            />

            {/* Red LED glow */}
            <div
                className="absolute left-1/2 bottom-[9%] -translate-x-1/2 w-[66%] h-[12%] rounded-full opacity-70"
                style={{
                    background: 'radial-gradient(closest-side, rgba(239,68,68,0.55), transparent 72%)',
                }}
                aria-hidden="true"
            />

            {/* Center screen */}
            <div className="absolute inset-[32%] flex flex-col items-center justify-center rounded-full border border-white/10 bg-black/90 text-white shadow-[inset_0_0_18px_rgba(0,0,0,0.9)]">
                <div className="max-w-[72px] truncate text-[10px] font-semibold text-slate-200">{trackLabel}</div>
                <div className="text-[9px] text-slate-600 -mt-0.5">Live deck</div>
                <div className="mt-1">
                    {waveform ? <MiniWaveform accent={accent} peaks={waveform} /> : <div className="text-[9px] text-slate-400">Pattern</div>}
                </div>
                <div className="mt-1 text-[10px] text-slate-300">
                    <span className="text-[9px] text-slate-600 mr-1">BPM</span>
                    <span className="font-bold tabular-nums" style={{ color: accent }}>
                        {bpm === null ? '—' : bpm.toFixed(1)}
                    </span>
                </div>
            </div>
        </div>
    );
}

function MiniWaveform({ accent, peaks }: { accent: string; peaks: number[] }) {
    return (
        <svg role="img" aria-label="Decoded audio waveform" className="h-6 w-16" viewBox="0 0 72 20">
            <path d="M0 10H72" stroke="currentColor" className="text-white/20" />
            <path d={peaks.map((peak, index) => {
                const x = (index + 0.5) * 72 / peaks.length;
                return `M${x} ${10 - peak * 9}V${10 + peak * 9}`;
            }).join(' ')} stroke={accent} strokeWidth="0.9" />
        </svg>
    );
}

function MixerPanel({
    accentA,
    accentB,
    deckAName,
    deckBName,
    deckAPlaying,
    deckBPlaying,
    filePeakA,
    filePeakB,
    filePeakMaster,
    cueAActive,
    cueBActive,
    onCueA,
    onCueB,
    trimA,
    trimB,
    onTrimA,
    onTrimB,
    faderA,
    faderB,
    onFaderA,
    onFaderB,
    eqA,
    eqB,
    onEqA,
    onEqB,
    filterA,
    filterB,
    onFilterA,
    onFilterB,
    master,
    onMaster,
    masterPitch,
    onMasterPitch,
    crossfader,
    onCrossfader,
    tempoBpm,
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
    onRemoveLocal,
    onImportBeatgrid,
    canImportBeatgrid,
}: {
    accentA: string;
    accentB: string;
    deckAName: string;
    deckBName: string;
    deckAPlaying: boolean;
    deckBPlaying: boolean;
    filePeakA: number | null;
    filePeakB: number | null;
    filePeakMaster: number | null;
    cueAActive: boolean;
    cueBActive: boolean;
    onCueA: () => void;
    onCueB: () => void;
    trimA: number;
    trimB: number;
    onTrimA: (v: number) => void;
    onTrimB: (v: number) => void;
    faderA: number;
    faderB: number;
    onFaderA: (v: number) => void;
    onFaderB: (v: number) => void;
    eqA: { low: number; mid: number; high: number };
    eqB: { low: number; mid: number; high: number };
    onEqA: { low: (v: number) => void; mid: (v: number) => void; high: (v: number) => void };
    onEqB: { low: (v: number) => void; mid: (v: number) => void; high: (v: number) => void };
    filterA: number;
    filterB: number;
    onFilterA: (v: number) => void;
    onFilterB: (v: number) => void;
    master: number;
    onMaster: (v: number) => void;
    masterPitch: number;
    onMasterPitch: (v: number) => void;
    crossfader: number;
    onCrossfader: (v: number) => void;
    tempoBpm: number;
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
    onRemoveLocal?: () => void;
    onImportBeatgrid: () => void;
    canImportBeatgrid: boolean;
}) {
    const safeBrowseCount = Math.max(1, browseCount);
    const browseValue = safeBrowseCount <= 1 ? 0 : clamp(browseIndex / (safeBrowseCount - 1), 0, 1);
    const semis = Math.round((masterPitch - 0.5) * 24);

    return (
        <section className="mx-auto flex w-full max-w-[430px] flex-col gap-4 rounded-xl border border-white/10 bg-[#0d1117] p-4 shadow-[0_18px_40px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.04)]">
            <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                    <SlidersHorizontal className="h-4 w-4 text-slate-400" />
                    <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-white">Mixer</h3>
                        <p className="truncate text-[11px] text-slate-500">
                            {deckAName} / {deckBName}
                        </p>
                    </div>
                </div>
                <div className="rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-300">
                    {Math.round(tempoBpm)} BPM
                </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-black/22 p-3">
                <div className="mb-3 flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                        <ListMusic className="h-4 w-4 text-slate-500" />
                        <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-100">
                                {browseLabel || `Track ${String(clamp(browseIndex, 0, safeBrowseCount - 1) + 1).padStart(2, '0')}`}
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                                {browseTrackBpm === null ? 'BPM unknown' : `${Math.round(browseTrackBpm)} BPM`}
                                {browseOrigin?.kind === 'cc0-demo' ? ' · Tricks & Traps · CC0' : browseOrigin?.kind === 'local' ? ' · Local' : ' · Pattern'}
                            </div>
                        </div>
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
                        className="min-w-0 flex-1 accent-cyan-300"
                        style={{ accentColor: '#22d3ee' }}
                        aria-label="Browse library"
                    />
                    <span className="w-10 text-right text-[10px] font-semibold tabular-nums text-slate-500">
                        {Math.round(browseValue * 100)}%
                    </span>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                        onClick={onLoadA}
                        className="min-h-10 rounded-md border border-cyan-300/25 bg-cyan-300/10 text-xs font-semibold uppercase text-cyan-100 transition-colors hover:border-cyan-200/50"
                        aria-label="Load deck A"
                    >
                        Load A
                    </button>
                    <button
                        onClick={onLoadB}
                        className="min-h-10 rounded-md border border-fuchsia-300/25 bg-fuchsia-300/10 text-xs font-semibold uppercase text-fuchsia-100 transition-colors hover:border-fuchsia-200/50"
                        aria-label="Load deck B"
                    >
                        Load B
                    </button>
                </div>
                {browseGrid ? <DjBeatgridEditor grid={browseGrid} onSave={onEditGrid} /> : null}
            </div>

            <div className="grid grid-cols-2 gap-3">
                <ChannelStrip
                    label="A"
                    accent={accentA}
                    trackName={deckAName}
                    isPlaying={deckAPlaying}
                    level={filePeakA}
                    cueActive={cueAActive}
                    onCue={onCueA}
                    trim={trimA}
                    onTrim={onTrimA}
                    fader={faderA}
                    onFader={onFaderA}
                    eq={eqA}
                    onEq={onEqA}
                    filter={filterA}
                    onFilter={onFilterA}
                />
                <ChannelStrip
                    label="B"
                    accent={accentB}
                    trackName={deckBName}
                    isPlaying={deckBPlaying}
                    level={filePeakB}
                    cueActive={cueBActive}
                    onCue={onCueB}
                    trim={trimB}
                    onTrim={onTrimB}
                    fader={faderB}
                    onFader={onFaderB}
                    eq={eqB}
                    onEq={onEqB}
                    filter={filterB}
                    onFilter={onFilterB}
                />
            </div>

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

                <div className="grid grid-cols-[auto_auto_1fr] items-center gap-3">
                    <Knob label="Main" accent="#22d3ee" value={master} onChange={onMaster} size={52} />
                    <Knob label="Pitch" accent="#e879f9" value={masterPitch} onChange={onMasterPitch} size={52} ariaLabel="Master pitch" />
                    <div className="min-w-0">
                        <div className="mb-2 flex items-center justify-between text-[10px] font-semibold uppercase text-slate-500">
                            <span>Crossfader</span>
                            <span className="tabular-nums" title="Measured DJ master peak">DJ peak <output aria-label="DJ master peak">{formatDjPeak(filePeakMaster)}</output></span>
                        </div>
                        <Crossfader
                            value={crossfader}
                            onChange={onCrossfader}
                            accentA={accentA}
                            accentB={accentB}
                            compact
                        />
                    </div>
                </div>
            </div>
        </section>
    );
}

function DjBeatgridEditor({ grid, onSave }: { grid: BrowseGridInfo; onSave: (values: DjBeatgrid, source?: 'measured' | 'user') => void }) {
    const status = grid.gridSource === 'artist-tempo' ? 'Artist tempo, downbeat not set'
        : grid.bpm !== null && grid.downbeatSec !== null ? 'User-supplied grid'
        : grid.bpm !== null || grid.downbeatSec !== null ? 'Incomplete user grid' : 'No beatgrid';
    return (
        <details className="mt-3 rounded-md border border-white/10 px-2.5 py-2 text-xs text-slate-300">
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
    filter: number;
    onFilter: (v: number) => void;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-white/10 bg-[#111821] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.035)]">
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase text-slate-500">
                        <span>CH {label}</span>
                        <span className={`h-1.5 w-1.5 rounded-full ${isPlaying ? 'bg-emerald-300' : 'bg-slate-600'}`} />
                    </div>
                    <div className="mt-1 truncate text-xs font-semibold text-slate-200">{trackName}</div>
                </div>
                <LevelMeter level={level} accent={accent} />
            </div>

            <div className="grid grid-cols-2 gap-2">
                <Knob label="Trim" accent={accent} value={trim} onChange={onTrim} size={38} />
                <Knob label="High" accent={accent} value={eq.high} onChange={onEq.high} size={38} />
                <Knob label="Mid" accent={accent} value={eq.mid} onChange={onEq.mid} size={38} />
                <Knob label="Low" accent={accent} value={eq.low} onChange={onEq.low} size={38} />
            </div>

            <div className="flex items-end justify-between gap-3">
                <div className="flex flex-col items-center gap-3">
                    <Knob label="Filter" accent={accent} value={filter} onChange={onFilter} size={52} />
                    <button
                        type="button"
                        onClick={onCue}
                        title="Prefer this deck as the Beat Match reference"
                        aria-label={`Prefer channel ${label} as the Beat Match reference`}
                        aria-pressed={cueActive}
                        className={`flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-semibold uppercase transition-colors ${cueActive
                            ? 'border-amber-300/55 bg-amber-300/14 text-amber-100 shadow-[0_0_18px_rgba(251,191,36,0.14)]'
                            : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-amber-300/35 hover:text-amber-100'}`}
                    >
                        <Crosshair className="h-3.5 w-3.5" />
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
                    height={150}
                    ariaLabel={`Channel ${label} fader`}
                />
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
                            background: active ? color : 'rgba(148,163,184,0.16)',
                            boxShadow: active ? `0 0 8px ${color}88` : undefined,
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
    label,
    accent,
    size = 40,
    ariaLabel,
}: {
    value: number;
    onChange: (v: number) => void;
    label: string;
    accent: string;
    size?: number;
    ariaLabel?: string;
}) {
    const knobRef = useRef<HTMLDivElement | null>(null);
    const draggingRef = useRef(false);
    const angle = -135 + value * 270;
    const keyboardStep = 0.02;

    const updateFromPointer = useCallback((clientX: number, clientY: number) => {
        const el = knobRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = clientX - cx;
        const dy = clientY - cy;
        const degrees = (Math.atan2(dx, -dy) * 180) / Math.PI; // 0 = up, +90 = right
        const clamped = clamp(degrees, -135, 135);
        const next = (clamped + 135) / 270;
        onChange(clamp(next, 0, 1));
    }, [onChange]);

    return (
        <div className="flex flex-col items-center gap-1 select-none">
            <div
                ref={knobRef}
                role="slider"
                tabIndex={0}
                aria-label={ariaLabel || label || 'knob'}
                aria-valuemin={0}
                aria-valuemax={1}
                aria-valuenow={Number(value.toFixed(3))}
                className="relative rounded-full outline-none focus:ring-2 focus:ring-cyan-300/35"
                style={{ width: size, height: size, touchAction: 'none' }}
                onDoubleClick={() => onChange(0.5)}
                onPointerDown={(e) => {
                    e.preventDefault();
                    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                    draggingRef.current = true;
                    updateFromPointer(e.clientX, e.clientY);
                }}
                onPointerMove={(e) => {
                    if (!draggingRef.current) return;
                    updateFromPointer(e.clientX, e.clientY);
                }}
                onPointerUp={() => {
                    draggingRef.current = false;
                }}
                onPointerCancel={() => {
                    draggingRef.current = false;
                }}
                onKeyDown={(e) => {
                    const step = e.shiftKey ? keyboardStep * 4 : keyboardStep;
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
                <div
                    className="absolute inset-0 rounded-full"
                    style={{
                        background:
                            'radial-gradient(circle at 30% 25%, #3a4653 0%, #1d2630 35%, #0b1017 70%, #020409 100%)',
                        boxShadow:
                            'inset 0 10px 18px rgba(255,255,255,0.07), ' +
                            'inset 0 -18px 24px rgba(0,0,0,0.78), ' +
                            '0 8px 16px rgba(0,0,0,0.34)',
                    }}
                />
                <div
                    className="absolute inset-[10%] rounded-full opacity-45"
                    style={{
                        background:
                            'repeating-conic-gradient(from 0deg, rgba(255,255,255,0.18) 0deg 3deg, rgba(0,0,0,0.3) 3deg 9deg)',
                        filter: 'blur(0.25px)',
                    }}
                    aria-hidden="true"
                />
                <div
                    className="absolute inset-[18%] rounded-full"
                    style={{
                        background:
                            'radial-gradient(circle at 35% 30%, #101826 0%, #070b11 60%, #020409 100%)',
                        boxShadow: 'inset 0 0 18px rgba(0,0,0,0.85)',
                    }}
                />
                <div
                    className="absolute left-1/2 top-1/2 w-[2px] h-[40%] origin-bottom"
                    style={{
                        background: accent,
                        transform: `translate(-50%, -100%) rotate(${angle}deg)`,
                        boxShadow: `0 0 10px ${accent}`,
                    }}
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
    const trackRef = useRef<HTMLDivElement | null>(null);
    const draggingRef = useRef(false);

    const commit = useCallback((next: number) => {
        const stepped = step > 0 ? Math.round(next / step) * step : next;
        onChange(clamp(stepped, min, max));
    }, [max, min, onChange, step]);

    const updateFromPointer = useCallback((clientY: number) => {
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect) return;
        const t = 1 - (clientY - rect.top) / rect.height;
        const next = min + clamp(t, 0, 1) * (max - min);
        commit(next);
    }, [commit, max, min]);

    const normalized = max === min ? 0 : clamp((value - min) / (max - min), 0, 1);

    return (
        <div className="flex flex-col items-center gap-1 select-none">
            <div
                ref={trackRef}
                role="slider"
                tabIndex={0}
                aria-label={ariaLabel}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={Number(value.toFixed(3))}
                className="relative w-12 rounded-lg border border-white/10 bg-[#070a10] shadow-[inset_0_0_18px_rgba(0,0,0,0.76)] outline-none focus:ring-2 focus:ring-cyan-300/35"
                style={{ height, touchAction: 'none' }}
                onPointerDown={(e) => {
                    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                    draggingRef.current = true;
                    updateFromPointer(e.clientY);
                }}
                onPointerMove={(e) => {
                    if (!draggingRef.current) return;
                    updateFromPointer(e.clientY);
                }}
                onPointerUp={() => {
                    draggingRef.current = false;
                }}
                onPointerCancel={() => {
                    draggingRef.current = false;
                }}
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
                    className="absolute inset-0 rounded-xl opacity-40"
                    style={{
                        background:
                            'repeating-linear-gradient(0deg, rgba(255,255,255,0.16) 0px, rgba(255,255,255,0.16) 1px, transparent 1px, transparent 11px)',
                    }}
                    aria-hidden="true"
                />
                <div
                    className="absolute bottom-2 left-1/2 top-2 w-[10px] -translate-x-1/2 rounded-full border border-white/10 bg-black/80 shadow-[inset_0_0_12px_rgba(0,0,0,0.9)]"
                    aria-hidden="true"
                />
                <div
                    className="absolute left-1/2 h-6 w-14 -translate-x-1/2 -translate-y-1/2 rounded-md border border-white/15 shadow-[0_8px_16px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.16)]"
                    style={{
                        top: `${(1 - normalized) * 100}%`,
                        background: 'linear-gradient(180deg, #263241 0%, #141b25 55%, #090d13 100%)',
                    }}
                >
                    <div
                        className="absolute inset-1 rounded"
                        style={{
                            background:
                                'repeating-linear-gradient(90deg, rgba(255,255,255,0.18) 0px, rgba(255,255,255,0.18) 1px, transparent 1px, transparent 4px)',
                            opacity: 0.5,
                        }}
                        aria-hidden="true"
                    />
                    <div
                        className="absolute left-1/2 top-1 bottom-1 w-[2px] -translate-x-1/2 rounded-full"
                        style={{ background: accent, boxShadow: `0 0 10px ${accent}` }}
                        aria-hidden="true"
                    />
                </div>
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
    const trackRef = useRef<HTMLDivElement | null>(null);
    const draggingRef = useRef(false);

    const commit = useCallback((next: number) => {
        const stepped = Math.round(next / 0.01) * 0.01;
        onChange(clamp(stepped, -1, 1));
    }, [onChange]);

    const updateFromPointer = useCallback((clientX: number) => {
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect) return;
        const t = (clientX - rect.left) / rect.width;
        const next = -1 + clamp(t, 0, 1) * 2;
        commit(next);
    }, [commit]);

    const normalized = clamp((value + 1) / 2, 0, 1);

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
                    ref={trackRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="crossfader"
                    aria-valuemin={-1}
                    aria-valuemax={1}
                    aria-valuenow={Number(value.toFixed(3))}
                    className="relative h-8 flex-1 rounded-full border border-white/10 bg-[#070a10] shadow-[inset_0_0_18px_rgba(0,0,0,0.78)] outline-none focus:ring-2 focus:ring-cyan-300/35"
                    style={{ touchAction: 'none' }}
                    onPointerDown={(e) => {
                        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                        draggingRef.current = true;
                        updateFromPointer(e.clientX);
                    }}
                    onPointerMove={(e) => {
                        if (!draggingRef.current) return;
                        updateFromPointer(e.clientX);
                    }}
                    onPointerUp={() => {
                        draggingRef.current = false;
                    }}
                    onPointerCancel={() => {
                        draggingRef.current = false;
                    }}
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
                        className="absolute inset-0 rounded-full opacity-40"
                        style={{
                            background:
                                'repeating-linear-gradient(90deg, rgba(255,255,255,0.14) 0px, rgba(255,255,255,0.14) 1px, transparent 1px, transparent 12px)',
                        }}
                        aria-hidden="true"
                    />
                    <div className="absolute left-1/2 top-1/2 w-[2px] h-8 -translate-x-1/2 -translate-y-1/2 bg-white/25" aria-hidden="true" />
                    <div
                        className="absolute top-1/2"
                        style={{ left: `${normalized * 100}%`, transform: 'translate(-50%, -50%)' }}
                        aria-hidden="true"
                    >
                        <div className="relative h-6 w-12 rounded-md border border-white/15 bg-gradient-to-b from-[#263241] via-[#141b25] to-[#090d13] shadow-[0_10px_18px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.16)]">
                            <div
                                className="absolute inset-1 rounded"
                                style={{
                                    background:
                                        'repeating-linear-gradient(90deg, rgba(255,255,255,0.16) 0px, rgba(255,255,255,0.16) 1px, transparent 1px, transparent 4px)',
                                    opacity: 0.55,
                                }}
                            />
                        </div>
                    </div>
                </div>
                <span className="text-xs font-bold tabular-nums" style={{ color: accentB }}>B</span>
            </div>
        </div>
    );
}

export default DJMixerView;

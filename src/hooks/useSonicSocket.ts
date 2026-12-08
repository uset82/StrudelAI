import { useEffect, useState, useRef, useCallback, useMemo, useSyncExternalStore, type RefObject } from 'react';
import type { CodingContext, CodingResponse } from '@/lib/music-agent/codingContract';
import type { CodingEditorAdapter } from '@/lib/studio/codingEditorAdapter';
import { CodingConversation } from '@/lib/studio/codingConversation';
import { homeAgentContext } from '@/lib/studio/homeSoundEdits';
import { useWorkstationStore } from '@/store/useWorkstationStore';
export type { CodingReview, CodingFailure } from '@/lib/studio/codingConversation';
import { useMixerDraft } from './useMixerDraft';
import { listStudioScenarios, studioScenarioIdSchema } from '@/lib/studio/scenarios';
import { io, Socket } from 'socket.io-client';
import { ArrangementState, ClientToServerEvents, ServerToClientEvents, SonicSessionState, InstrumentType } from '@/types/sonic';
import {
    arrangementAgentPatchSchema,
    buildArrangementContextSnapshot,
    deriveFallbackArrangeExecution,
    rhythmReportSchema,
    shouldSyncChatToArrangement,
    wantsDirectArrangementApply,
    type ArrangementAgentPatch,
    type RhythmReport,
} from '@/lib/studio/arrangeChatPlan';
import { applyAgentArrangementPatch, createDefaultArrangement } from '@/lib/arrangement/sessionSync';
import { SSNNState } from '@/types/ssnn';
import { updateStrudel, initAudio, buildStrudelCode, evalStrudelCode, refreshAnalyser, addMusicGenSample, playMusicGenSample, formatStrudelDisplayCode, isStudioTransportAudioRunning, subscribeEngineAudioReady } from '../lib/strudel/engine';
import { syncUnlockAudioContextWithPromise } from '@/lib/audio/mobileAudioUnlock';
import {
    AUDIO_RESUME_TIMEOUT_MS,
    detectHostAudioContext,
    readUserActivationState,
    recordAudioStartupDiagnostic,
    resumeAudioContextBounded,
    updateAudioStartupDiagnostic,
} from '@/lib/audio/audioStartupDiagnostics';
import { buildStudioGardenPatch } from '@/lib/studio/gardenPlan';
import { createGardenComparisonPort } from '@/lib/studio/gardenComparisonPort';
import { applyGardenCandidate, applyGardenOriginalControls } from '@/lib/studio/gardenApply';
import type { GardenApplyResult } from '@/lib/studio/gardenComparison';
import { readGardenTrackPhrase } from '@/lib/studio/gardenPhraseCapture';
import { captureGardenPhrase } from '@/lib/strudel/engine';
import type { TrackMap } from '@/lib/music/genreTemplates';
import { BUILT_IN_GENERATOR_NOTICE } from '@/lib/music-agent/providerFallback';
import type { WorkstationContext } from '@/lib/music-agent/soundDesign';
import { getMeterChannels } from '@/lib/audio/studioMeter';
import { measurePcmLevel, measurePcmSpectrum } from '@/lib/audio/pcmMeasurement';
import { isPureChatGreeting } from '@/lib/music/musicIntent';
import { chatTransport, classifyAgentRequest, isDirectTrackRequest, isRawStrudelRequest, STUDIO_MEDIA_IMPORT_GUIDANCE } from '@/lib/agent/requestIntent';
import { createStudioProject, dispatchStudioCommand, parseStudioProject, reconcileStudioTracks, STUDIO_TRACKS, type StudioTrack } from '@/lib/studio/commands';
import { createDefaultTracks } from '@/lib/studio/defaultTracks';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { draftDiagnosticAck } from '@/lib/studio/browser-shared-lanes';
import { stageHostedBrowserRangeDraft } from '@/lib/studio/browser-range-draft';
import { parseStudioChat, proposeLastBassBar } from '@/lib/studio/chatDraft';
import { parseDjChatProposal } from '@/lib/studio/djChat';
import type { DjTransitionIntent } from '@/lib/dj/transition';
import type { StudioPairedTrackProposal, StudioPairingAck } from '@/lib/studio/browser-pairing-types';
import { dispatchStudioTransport, setStudioTransportState, type StudioTransportAction, type StudioTransportOrigin } from '@/lib/studio/browser-transport';

type Take = { bpm: number; tracks: TrackMap; thought?: string };
export interface PendingArrangementProposal {
    prompt: string;
    previousState: SonicSessionState | null;
    nextState: SonicSessionState;
    nextArrangement: ArrangementState;
    patch: ArrangementAgentPatch;
    rhythmReport: RhythmReport;
    updatedClipIds: string[];
    updatedLaneIds: string[];
}
export interface StudioArrangementBridge {
    readContext: () => {
        arrangement: ArrangementState;
        activeView: string;
        transportMode: 'PAT' | 'SONG';
    };
    shouldAutoApply?: () => boolean;
    stageAgentProposal?: (proposal: PendingArrangementProposal) => void;
    commitAgentUpdate: (payload: PendingArrangementProposal) => void;
    commitRecommendedTempo?: (bpm: number) => void;
}
export type HomeMusicResult = {
    source: string;
    displayCode?: string;
    bpm: number;
    musicalKey?: string;
    bars?: number;
    state?: SonicSessionState;
    thought?: string;
    notice?: string;
    prepareAudio?: () => Promise<void>;
    workstationContext?: WorkstationContext;
};
type Variation = { preview: SonicSessionState; candidate: Take; auditioning: boolean };
type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'locked' | 'error';
// A pending remote start is runtime-only (symbol keys are omitted from exported JSON).
const pairedStartKey = Symbol('pairedTransportStart');
type StartTicket = { allowsStart: () => boolean; began: boolean };
type StudioRuntimeState = SonicSessionState & { [pairedStartKey]?: StartTicket };

/**
 * Ask /api/studio/capabilities whether this deployment runs in hosted standalone
 * mode without a Socket.IO server (F-001). Loopback dev servers still connect.
 */
async function probeHostedStandalone(): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    try {
        const response = await fetch('/api/studio/capabilities', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return false;
        const payload = await response.json() as {
            socket?: string;
            access?: { socket?: string };
            hostedPairing?: string;
        } | null;
        if (payload?.socket === 'standalone' || payload?.access?.socket === 'standalone') return true;
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
        return payload?.hostedPairing === 'enabled' && !loopback;
    } catch {
        return false;
    } finally {
        window.clearTimeout(timer);
    }
}

function resolveSocketUrl() {
    const fallback = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

    if (typeof window === 'undefined') {
        return fallback;
    }

    try {
        const current = new URL(window.location.href);
        const envUrl = process.env.NEXT_PUBLIC_APP_URL ? new URL(process.env.NEXT_PUBLIC_APP_URL) : null;
        const isHttp = current.protocol === 'http:' || current.protocol === 'https:';

        // When running from file:// or other non-HTTP origins (e.g., VSCode preview),
        // always prefer the configured URL or localhost so the socket has a valid host.
        if (!isHttp) {
            if (envUrl) {
                return envUrl.origin;
            }
            console.warn('[SonicSocket] Non-HTTP origin detected, defaulting to localhost:3000 for socket.');
            return 'http://localhost:3000';
        }

        if (envUrl) {
            if (envUrl.host !== current.host) {
                console.warn('[SonicSocket] NEXT_PUBLIC_APP_URL differs from current host. Using window location.');
                return current.origin;
            }
            return envUrl.origin;
        }

        return current.origin;
    } catch (err) {
        console.warn('[SonicSocket] Invalid socket URL, falling back to env/default.', err);
        return fallback;
    }
}

function resolveApiUrl(path: string) {
    const base = resolveSocketUrl();
    try {
        return new URL(path, base).toString();
    } catch {
        return path;
    }
}

const AUDIO_INIT_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    return new Promise((resolve, reject) => {
        const timeout = window.setTimeout(() => {
            reject(new Error(`${label} timed out`));
        }, timeoutMs);

        promise.then(resolve, reject).finally(() => window.clearTimeout(timeout));
    });
}

function resolveRoomId() {
    if (typeof window === 'undefined') return 'default';

    try {
        const url = new URL(window.location.href);
        const params = url.searchParams;
        const fromUrl = (params.get('room') || params.get('roomId') || '').trim();
        if (fromUrl) {
            try {
                window.localStorage?.setItem('sonic_room', fromUrl);
            } catch { /* ignore */ }
            return fromUrl;
        }

        try {
            const fromStorage = (window.localStorage?.getItem('sonic_room') || '').trim();
            return fromStorage || 'default';
        } catch {
            return 'default';
        }
    } catch {
        return 'default';
    }
}

function hydrateSonicState(
    rawState: Partial<SonicSessionState> | null | undefined,
    fallbackPlaying = true
): SonicSessionState {
    const tracks = createDefaultTracks();
    const incomingTracks = rawState?.tracks ?? {};

    Object.entries(incomingTracks).forEach(([key, track]) => {
        if (key in tracks && track) {
            const trackId = key as InstrumentType;
            const partialTrack = track as Partial<SonicSessionState['tracks'][InstrumentType]>;
            tracks[trackId] = {
                ...tracks[trackId],
                ...partialTrack,
                id: trackId,
                name: partialTrack.name || tracks[trackId].name,
            };
        }
    });

    return {
        ...rawState,
        bpm: typeof rawState?.bpm === 'number' && Number.isFinite(rawState.bpm) ? rawState.bpm : 120,
        scale: rawState?.scale || 'C minor',
        isPlaying: typeof rawState?.isPlaying === 'boolean' ? rawState.isPlaying : fallbackPlaying,
        tracks,
    };
}

export function useSonicSocket({ readSsnn, receiveSsnn, playlistPlaying = false, restoreRoom, codingEditorRef }: {
    readSsnn: () => SSNNState;
    receiveSsnn: (settings: unknown) => void;
    playlistPlaying?: boolean;
    restoreRoom?: (session: SonicSessionState) => void;
    codingEditorRef?: RefObject<CodingEditorAdapter | null>;
}) {
    const [coding] = useState(() => new CodingConversation());
    const codingView = useSyncExternalStore(coding.subscribe, coding.snapshot, coding.snapshot);
    const codingProjectionRef = useRef<SonicSessionState | null>(null);
    const roomRestored = useRef(false);
    const [state, setState] = useState<StudioRuntimeState | null>(null);
    const [studioProject, setStudioProject] = useState(createStudioProject);
    const [transitionProposal, setTransitionProposal] = useState<{ id: string; intent: DjTransitionIntent } | null>(null);
    const studioProjectRef = useRef(studioProject);
    const studioTracksRef = useRef<Partial<Record<StudioTrack, string>>>({});
    const [studioAudition, setStudioAudition] = useState<{ state: SonicSessionState; trackId: StudioTrack; source: string } | null>(null);
    const previousAuditionRef = useRef(false);
    const [isConnected, setIsConnected] = useState(false);
    const [messages, setMessages] = useState<string[]>([]);
    const socketRef = useRef<Socket<ServerToClientEvents, ClientToServerEvents> | null>(null);
    const [currentCode, setCurrentCode] = useState<string>('');
    const currentCodeRef = useRef<string>('');
    const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
    const [isAudioReady, setIsAudioReady] = useState(false);
    const audioInitRef = useRef(false);
    const audioInitPromiseRef = useRef<Promise<void> | null>(null);
    const lastDisplayedRef = useRef<string>('');
    const lastAppliedRef = useRef<string>('');
    const mainLayerActiveRef = useRef(false);
    const [playbackStatus, setPlaybackStatus] = useState<PlaybackStatus>('idle');
    const [playbackError, setPlaybackError] = useState('');
    const [playbackRetry, setPlaybackRetry] = useState(0);
    const [variation, setVariation] = useState<Variation | null>(null);
    const [isRefining, setIsRefining] = useState(false);
    const activeRequestRef = useRef<AbortController | null>(null);
    const refinementRef = useRef<AbortController | null>(null);
    const atBarTransitionRef = useRef<SonicSessionState | null>(null);
    const stateRef = useRef<SonicSessionState | null>(null);
    const localTransportSequence = useRef(0);
    const socketErrorNotifiedRef = useRef(false);
    const arrangementBridgeRef = useRef<StudioArrangementBridge | null>(null);
    const [lastArrangementPatch, setLastArrangementPatch] = useState<ArrangementAgentPatch | null>(null);
    const [lastRhythmReport, setLastRhythmReport] = useState<RhythmReport | null>(null);
    const [lastUpdatedClipIds, setLastUpdatedClipIds] = useState<string[]>([]);

    const registerArrangementBridge = useCallback((bridge: StudioArrangementBridge | null) => {
        arrangementBridgeRef.current = bridge;
        return () => {
            if (arrangementBridgeRef.current === bridge) {
                arrangementBridgeRef.current = null;
            }
        };
    }, []);

    // Frequency analysis state for AI context
    const frequencyDataRef = useRef<{
        rms: number; peakDbfs: number; rmsDbfs: number; peakFrequency: number; spectralCentroid: number;
        lowEnergy: number; midEnergy: number; highEnergy: number;
    } | null>(null);

    const discardVariation = useCallback(() => {
        refinementRef.current?.abort();
        refinementRef.current = null;
        setIsRefining(false);
        setVariation(null);
    }, []);

    useEffect(() => () => {
        activeRequestRef.current?.abort();
        refinementRef.current?.abort();
        coding.discard();
    }, [coding]);

    // Keep stateRef in sync
    useEffect(() => {
        stateRef.current = state;
        if (!state) return;
        const tracks = Object.fromEntries(STUDIO_TRACKS.map((id) => [id, state.tracks[id].pattern ?? ''])) as typeof studioProjectRef.current.tracks;
        const next = reconcileStudioTracks(studioProjectRef.current, tracks);
        if (next === studioProjectRef.current) return;
        for (const id of STUDIO_TRACKS) if (studioTracksRef.current[id] !== tracks[id]) delete studioTracksRef.current[id];
        studioProjectRef.current = next;
        setStudioProject(next);
    }, [state]);

    // Keep currentCodeRef in sync
    useEffect(() => {
        currentCodeRef.current = currentCode;
    }, [currentCode]);

    // Keep isAudioReady synchronized with the real Web Audio engine across all views
    // (including when DJ mode initializes Strudel first or the browser suspends Web Audio).
    useEffect(() => {
        return subscribeEngineAudioReady((ready) => {
            setIsAudioReady(ready);
            if (ready) {
                import('@/lib/strudel/engine').then(async ({ getAnalyser }) => {
                    const node = await getAnalyser();
                    setAnalyser((prev) => prev ?? node);
                }).catch(() => {});
            } else {
                setPlaybackStatus((prev) => (prev === 'playing' ? 'locked' : prev));
            }
        });
    }, []);

    // Helper: ensure audio is ready
    // Removed 'state' from dependency by using stateRef
    const ensureAudioReady = useCallback(async () => {
        if (isAudioReady && isStudioTransportAudioRunning()) return;
        if (audioInitPromiseRef.current) return audioInitPromiseRef.current;
        audioInitRef.current = true;
        // Kick off synchronous gesture-locked AudioContext unlock before any await.
        syncUnlockAudioContextWithPromise();

        const initPromise = (async () => {
            try {
                await withTimeout(initAudio(), AUDIO_INIT_TIMEOUT_MS, 'Audio initialization');
                const running = isStudioTransportAudioRunning();
                setIsAudioReady(running);
                if (!running) {
                    throw new Error('Audio context did not reach running state.');
                }
                // The useEffect will handle updateStrudel when isAudioReady changes
                import('@/lib/strudel/engine').then(async ({ getAnalyser }) => {
                    const node = await getAnalyser();
                    setAnalyser(node);
                });
            } catch (e) {
                audioInitRef.current = false;
                setIsAudioReady(false);
                throw e;
            } finally {
                audioInitPromiseRef.current = null;
            }
        })();

        audioInitPromiseRef.current = initPromise;
        return initPromise;
    }, [isAudioReady]);

    // Effect 1: socket connection
    // Hosted standalone deployments have no Socket.IO server. Probe capabilities
    // first so we never open a failing socket or emit reconnect storms (F-001).
    useEffect(() => {
        if (socketRef.current?.connected) return;

        let disposed = false;
        const connectSocket = () => {
            if (disposed) return;
            const socketUrl = resolveSocketUrl();
            const roomId = resolveRoomId();

            const socket = io(socketUrl, {
                query: { room: roomId },
                transports: ['websocket', 'polling'],
                reconnection: true,
                reconnectionDelay: 1000,
                reconnectionAttempts: 3,
                timeout: 20000,
                autoConnect: true
            });
            socketRef.current = socket;

            // Connect the SSNN OSC Spike broadcaster to this client socket
            import('@/lib/ssnn/osc').then(({ oscSpikeBroadcaster }) => {
                oscSpikeBroadcaster.connectSocket((event, data) => {
                    if (socket.connected) {
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        socket.emit(event as any, data);
                    }
                });
            }).catch(err => {
                console.warn('[SonicSocket] Failed to dynamic import oscSpikeBroadcaster:', err);
            });

            socket.on('connect', async () => {
                setIsConnected(true);
                setMessages(prev => [...prev, 'System: Connected to server']);
            });

            socket.on('disconnect', () => {
                setIsConnected(false);
                setMessages(prev => [...prev, 'System: Disconnected from server']);
            });

            socket.on('connect_error', (err) => {
                const msg = (err as { message?: string })?.message || String(err);
                setIsConnected(false);
                if (!socketErrorNotifiedRef.current) {
                    console.warn('[SonicSocket] WebSocket unavailable, running in standalone mode:', msg);
                    setMessages(prev => [...prev, 'System: WebSocket unavailable, running in standalone mode.']);
                    socketErrorNotifiedRef.current = true;
                }
            });

            socket.on('sonic:state', (newState) => {
                const session = hydrateSonicState({ ...newState, ssnn: undefined }, false);
                if (!roomRestored.current) {
                    roomRestored.current = true;
                    restoreRoom?.(session);
                }
                setState(session);
            });

            socket.on('sonic:message', (msg) => {
                setMessages(prev => [...prev, `AI: ${msg}`]);
            });

            socket.on('sonic:error', (err) => {
                console.error('[SonicSocket] Server error:', err);
                setMessages(prev => [...prev, `Error: ${err}`]);
            });
        };

        void probeHostedStandalone().then((standalone) => {
            if (disposed) return;
            if (standalone) {
                if (!socketErrorNotifiedRef.current) {
                    console.info('[SonicSocket] Hosted standalone mode: Socket.IO skipped.');
                    socketErrorNotifiedRef.current = true;
                }
                return;
            }
            connectSocket();
        });

        return () => {
            disposed = true;
            if (socketRef.current) {
                socketRef.current.disconnect();
                socketRef.current = null;
            }
        };
    }, [restoreRoom]); // The room restore callback is stable for this session.

    // Separate    // Effect to handle audio init when connected (but only once)
    // REMOVED: Automatic initialization causes AudioContext to hang if no user gesture.
    // Audio will be initialized on first user interaction (Start Session, Command, or Play).
    /*
    useEffect(() => {
        if (isConnected && !isAudioReady && !audioInitRef.current) {
            console.log('[SonicSocket] Initializing audio after connection...');
            ensureAudioReady().catch(e => console.error('[SonicSocket] Audio init failed:', e));
        }
    }, [isConnected]); 
    */

    // Effect 2: sync engine when state changes
    useEffect(() => {
        if (!state || codingProjectionRef.current === state) return;

        // The Playlist owns the main audio layer until its transport stops.
        if (playlistPlaying) {
            lastAppliedRef.current = '';
            return;
        }

        // Build code for display (but don't trigger re-renders until we need to)
        const displayCode = state.isPlaying ? buildStrudelCode(state) : '// Audio Paused';
        const displayHash = JSON.stringify([state.bpm, state.isPlaying, displayCode]);
        const audition = state.isPlaying && studioAudition?.state === state ? studioAudition : null;
        const hash = JSON.stringify([displayHash, audition?.source, audition?.trackId]);

        const wantsPlayback = state.isPlaying && displayCode !== 'silence';
        // F-009: If the main rack layer is not active and playback is not requested,
        // never clobber the Code editor's display code or interrupt audioLayers with a silence eval.
        if (!wantsPlayback && !mainLayerActiveRef.current) {
            if (!isAudioReady) setPlaybackStatus('idle');
            return;
        }

        if (displayHash !== lastDisplayedRef.current) {
            lastDisplayedRef.current = displayHash;
            setCurrentCode(displayCode);
        }

        if (!isAudioReady) {
            setPlaybackStatus(wantsPlayback ? 'locked' : 'idle');
            return;
        }
        if (hash === lastAppliedRef.current) return;
        mainLayerActiveRef.current = wantsPlayback;
        const transportArmed = state.isPlaying;
        const pendingStart = state[pairedStartKey];
        const cancelPairedStart = () => {
            if (!pendingStart) return;
            setState(previous => {
                if (!previous || previous[pairedStartKey] !== pendingStart) return previous;
                const rest = { ...previous };
                delete rest[pairedStartKey];
                return setStudioTransportState(rest, false);
            });
        };
        const transportStart = pendingStart && !pendingStart.began ? {
            canStart: () => pendingStart.allowsStart() && isStudioTransportAudioRunning(),
            committed: () => { pendingStart.began = true; },
        } : undefined;

        // An older scheduling attempt must never acknowledge a newer take.
        let current = true;
        const atBarBoundary = atBarTransitionRef.current === state || Boolean(audition) || previousAuditionRef.current;
        atBarTransitionRef.current = null;
        previousAuditionRef.current = Boolean(audition);
        lastAppliedRef.current = '';
        setPlaybackError('');
        if (wantsPlayback && !atBarBoundary) setPlaybackStatus('loading');
        const auditionState = audition ? { ...state, tracks: {
            ...state.tracks, [audition.trackId]: { ...state.tracks[audition.trackId], pattern: audition.source },
        } } : state;
        const managedTracks = { ...studioTracksRef.current, ...(audition ? { [audition.trackId]: audition.source } : {}) };
        void updateStrudel(auditionState, undefined, atBarBoundary, managedTracks, transportStart).then(async (playing) => {
            if (!current) return;
            if (transportStart && !pendingStart?.began) {
                cancelPairedStart();
                return;
            }
            lastAppliedRef.current = hash;
            // A mute/solo edit can make an armed transport silent; keep Stop
            // available until the musician pauses the transport explicitly.
            setPlaybackStatus(playing || (transportArmed && !wantsPlayback) ? 'playing' : 'idle');
            const node = await refreshAnalyser();
            if (current) setAnalyser(node);
        }).catch((error: unknown) => {
            if (!current) return;
            if (transportStart && !pendingStart?.began) cancelPairedStart();
            setPlaybackError(error instanceof Error ? error.message : 'Audio playback failed.');
            setPlaybackStatus('error');
        });
        return () => { current = false; };
    }, [playlistPlaying, state, isAudioReady, playbackRetry, studioAudition]);

    // Effect 3: analyser loop
    useEffect(() => {
        if (!analyser) {
            frequencyDataRef.current = null;
            return;
        }
        const taps = getMeterChannels(analyser);
        const channels = taps.map((tap) => new Float32Array(tap.fftSize));
        const update = () => {
            if (analyser.context.state !== 'running') {
                frequencyDataRef.current = null;
                return;
            }
            taps.forEach((tap, index) => tap.getFloatTimeDomainData(channels[index]));
            const levels = measurePcmLevel(channels);
            const spectrum = measurePcmSpectrum({ channels, sampleRate: analyser.context.sampleRate });
            const profile = {
                ...levels,
                peakFrequency: spectrum.peakFrequencyHz ?? 0,
                spectralCentroid: spectrum.spectralCentroid,
                lowEnergy: spectrum.bassEnergy,
                midEnergy: spectrum.midEnergy,
                highEnergy: spectrum.highEnergy,
            };
            frequencyDataRef.current = profile;
            if (socketRef.current?.connected) socketRef.current.emit('sonic:analysis', profile);
        };
        update();
        const timer = window.setInterval(update, 500);
        return () => window.clearInterval(timer);
    }, [analyser]);

    const normalizeQuotes = (text: string) => text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

    const [isThinking, setIsThinking] = useState(false);

    // Base client state (used when socket/server state isn't available yet)
    const createBaseState = useCallback((prevState: SonicSessionState | null): SonicSessionState => {
        return hydrateSonicState(prevState, true);
    }, []);

    const readMixerState = useCallback(() => stateRef.current ?? hydrateSonicState(null, false), []);
    const commitMixer = useCallback((next: SonicSessionState, atBarBoundary = true) => {
        atBarTransitionRef.current = atBarBoundary && next.isPlaying ? next : null;
        stateRef.current = next;
        setState(next);
    }, []);
    const mixer = useMixerDraft(state, readMixerState, commitMixer);
    const editMixer = mixer.edit;

    const normalizeLocalPattern = useCallback((_trackId: InstrumentType, pattern: string) => {
        const p = pattern.trim();
        if (!p) return '';
        if (/^expr:/i.test(p)) return p;
        if (/^(s\(|note\(|stack\(|silence|sound\(|sample\(|n\(|m\()/.test(p)) {
            return `expr:${p}`;
        }
        return p;
    }, []);

    const applyAgentTrackUpdate = useCallback((
        baseState: SonicSessionState,
        data: { bpm?: unknown; thought?: unknown; tracks?: unknown; statePatch?: unknown }
    ): SonicSessionState => {
        const nextState: SonicSessionState = {
            ...baseState,
            tracks: { ...baseState.tracks },
            trackDescription: !data.statePatch && typeof data.thought === 'string' ? data.thought : baseState.trackDescription,
        };

        if (typeof data.bpm === 'number' && Number.isFinite(data.bpm)) {
            nextState.bpm = Math.max(40, Math.min(240, Math.round(data.bpm)));
        }

        const incomingTracks = data.tracks && typeof data.tracks === 'object'
            ? data.tracks as Record<string, unknown>
            : null;

        if (incomingTracks) {
            Object.entries(incomingTracks).forEach(([key, pattern]) => {
                if (!(key in nextState.tracks)) return;
                if (data.statePatch && typeof pattern !== 'string') return;

                const trackId = key as InstrumentType;
                const patternText = typeof pattern === 'string' ? pattern : String(pattern ?? '');
                const trimmed = patternText.trim();
                const lowered = trimmed.toLowerCase();

                if (trimmed && lowered !== 'null' && lowered !== 'silence') {
                    nextState.tracks[trackId] = {
                        ...nextState.tracks[trackId],
                        pattern: normalizeLocalPattern(trackId, trimmed),
                        muted: false,
                    };
                    return;
                }

                if (lowered === 'silence' || lowered === 'null' || (data.statePatch && !trimmed)) {
                    nextState.tracks[trackId] = {
                        ...nextState.tracks[trackId],
                        pattern: 'expr:silence',
                        muted: data.statePatch ? nextState.tracks[trackId].muted : false,
                    };
                }
            });
        }

        nextState.isPlaying = true;
        return nextState;
    }, [normalizeLocalPattern]);

    const applyAgentStatePatch = useCallback((
        baseState: SonicSessionState,
        patch: unknown,
    ): SonicSessionState => {
        if (!patch || typeof patch !== 'object') return baseState;
        const incoming = patch as Partial<SonicSessionState>;
        const next = hydrateSonicState({ ...baseState, ...incoming, tracks: baseState.tracks }, baseState.isPlaying);

        if (incoming.tracks && typeof incoming.tracks === 'object') {
            Object.entries(incoming.tracks).forEach(([key, trackPatch]) => {
                if (!(key in next.tracks) || !trackPatch || typeof trackPatch !== 'object') return;
                const trackId = key as InstrumentType;
                const fields = trackPatch as Partial<SonicSessionState['tracks'][InstrumentType]>;
                next.tracks[trackId] = {
                    ...next.tracks[trackId],
                    ...fields,
                    ...(fields.fx ? { fx: { ...next.tracks[trackId].fx, ...fields.fx } } : {}),
                    id: trackId,
                    name: next.tracks[trackId].name,
                };
            });
        }

        // The browser owns SSNN settings and device permissions separately.
        next.ssnn = undefined;
        return next;
    }, []);

    const requestVariation = useCallback(async (prompt: string, preview: Take, previewState: SonicSessionState) => {
        const controller = new AbortController();
        refinementRef.current = controller;
        setIsRefining(true);
        try {
            const response = await fetch(resolveApiUrl('/api/agent'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({ prompt, currentState: previewState, generationMode: 'variation', preview }),
            });
            if (!response.ok || controller.signal.aborted) return;
            const data = await response.json();
            if (!controller.signal.aborted && data.type === 'update_tracks' && data.tracks) {
                setVariation({ preview: previewState, candidate: data, auditioning: false });
            }
        } catch (error) {
            if (!controller.signal.aborted) console.warn('[SonicSocket] Variation unavailable:', error);
        } finally {
            if (refinementRef.current === controller) {
                refinementRef.current = null;
                setIsRefining(false);
            }
        }
    }, []);

    const auditionVariation = useCallback(() => {
        if (!variation || variation.auditioning) return;
        const current = stateRef.current ?? variation.preview;
        const next = applyAgentTrackUpdate(current, variation.candidate);
        next.bpm = current.bpm;
        next.isPlaying = current.isPlaying;
        Object.entries(current.tracks).forEach(([key, track]) => {
            const id = key as InstrumentType;
            next.tracks[id] = { ...track, pattern: next.tracks[id].pattern };
        });
        atBarTransitionRef.current = next;
        setState(next);
        setVariation({ ...variation, preview: current, auditioning: true });
    }, [applyAgentTrackUpdate, variation]);

    const revertVariation = useCallback(() => {
        if (!variation?.auditioning) return;
        const current = stateRef.current ?? variation.preview;
        const tracks = { ...current.tracks };
        for (const id of Object.keys(tracks) as InstrumentType[]) {
            tracks[id] = { ...tracks[id], pattern: variation.preview.tracks[id].pattern };
        }
        const restored = { ...current, tracks, trackDescription: variation.preview.trackDescription };
        atBarTransitionRef.current = restored;
        setState(restored);
        setVariation({ ...variation, auditioning: false });
    }, [variation]);

    const [studioFeedback, setStudioFeedback] = useState('');
    const [gardenSoundReview, setGardenSoundReview] = useState<Extract<GardenApplyResult, {status:'review'}>['draft']>(undefined);
    const setStudioDraftSource = useCallback((source: string) => {
        const project = studioProjectRef.current;
        if (!project.draft || project.draft.range) return;
        // Editing an older draft does not silently rebase it onto newer code.
        const draft = { ...project.draft, source: source.slice(0, 4096) };
        const validated = validateStrudelDraft(draft.source);
        draft.diagnostics = validated.ok ? [] : validated.diagnostics;
        const next = { ...project, draft };
        studioProjectRef.current = next;
        setStudioProject(next);
        setStudioAudition(null);
        setStudioFeedback('');
    }, []);
    const publishProject = useCallback((updated: typeof studioProject) => {
        const project = studioProjectRef.current;
        if (updated === project) return;
        studioProjectRef.current = updated;
        setStudioProject(updated);
        if (updated.revision !== project.revision) {
            activeRequestRef.current?.abort();
            setIsThinking(false);
            discardVariation();
            setStudioAudition(null);
            const base = createBaseState(stateRef.current);
            const next = { ...base, tracks: { ...base.tracks }, isPlaying: stateRef.current?.isPlaying ?? false };
            for (const trackId of STUDIO_TRACKS) {
                const value = updated.tracks[trackId];
                if (value === project.tracks[trackId]) continue;
                next.tracks[trackId] = { ...base.tracks[trackId], pattern: value };
                if (value && validateStrudelDraft(value).ok) studioTracksRef.current[trackId] = value;
                else delete studioTracksRef.current[trackId];
            }
            atBarTransitionRef.current = next;
            stateRef.current = next;
            setState(next);
        }
    }, [discardVariation, createBaseState]);

    const runStudioCommand = useCallback((id: string, input: unknown) => {
        const reply = dispatchStudioCommand(studioProjectRef.current, id, input);
        if (reply.ok) {
            publishProject(reply.project);
            if (id === 'code_patch' || id === 'code_patch_multi' || id === 'code_patch_range' || id === 'code_discard') setStudioAudition(null);
        } else setStudioFeedback(reply.error.message);
        return reply;
    }, [publishProject]);

    const gardenComparison = useMemo(() => {
        function publishSound({project, result}: ReturnType<typeof applyGardenCandidate>) {
            publishProject(project);
            if (result.status === 'review') setGardenSoundReview(result.draft);
            setStudioFeedback(result.status === 'applied' ? 'Garden sound applied. Undo restores the previous sound.' : result.reason);
            return result;
        }
        return createGardenComparisonPort({
            room:resolveRoomId, project:() => studioProjectRef.current, tempo:() => stateRef.current?.bpm ?? 120,
            read: readGardenTrackPhrase, record: captureGardenPhrase,
            write: (target, candidate) => publishSound(applyGardenCandidate(studioProjectRef.current, target, candidate)),
            writeOriginal: request => publishSound(applyGardenOriginalControls(studioProjectRef.current, request)),
        });
    }, [publishProject]);

    const openStudioDraft = useCallback((trackId: StudioTrack, source?: string) => {
        const project = studioProjectRef.current;
        if (source === undefined && project.draft?.trackId === trackId) return true;
        const reply = runStudioCommand('code_patch', {
            trackId, source: source ?? (project.tracks[trackId] || 'silence'), baseRevision: project.revision,
        });
        if (reply.ok) setStudioFeedback('Draft open. It does not change playback until you audition or apply it.');
        return reply.ok;
    }, [runStudioCommand]);

    const reviewHomeTracks = useCallback((take: SonicSessionState) => {
        const project = studioProjectRef.current;
        const edits = STUDIO_TRACKS.flatMap(trackId => {
            const pattern = take.tracks[trackId].pattern || '';
            if (pattern === project.tracks[trackId]) return [];
            return [{ trackId, source: pattern || 'silence' }];
        });
        if (!edits.length) { setStudioFeedback('The rack already contains these tracks.'); return; }
        const reply = runStudioCommand('code_patch_multi', { baseRevision: project.revision, edits });
        if (reply.ok) setStudioFeedback('Review the incoming tracks, then apply or discard the changes.');
    }, [runStudioCommand]);

    const stageGardenPatch = useCallback((input: unknown) => {
        const patch = buildStudioGardenPatch(input);
        if (!patch.ok) return patch;
        const project = studioProjectRef.current;
        if (project.draft) {
            if (project.draft.trackId === patch.plan.trackId && project.draft.source === patch.source && project.draft.baseRevision === project.revision) return patch;
            return { ok: false as const, message: 'Apply or discard the open track draft before preparing a different patch.' };
        }
        if (!openStudioDraft(patch.plan.trackId, patch.source)) return { ok: false as const, message: 'The Garden patch could not be staged.' };
        setStudioFeedback('Garden patch prepared. Audition it during playback, or apply without starting playback.');
        return patch;
    }, [openStudioDraft]);

    const importStudioDraft = useCallback(async (file: File) => {
        try {
            if (file.size > 2_000_000) throw new Error('This project snapshot is too large.');
            const imported = parseStudioProject(JSON.parse(await file.text()));
            const current = studioProjectRef.current;
            const pending = imported.multiDraft ?? imported.draft;
            if (!pending) throw new Error('No staged draft found. Stage a patch in your local client before importing.');
            if (pending.baseRevision !== current.revision || STUDIO_TRACKS.some((track) => imported.tracks[track] !== current.tracks[track])) {
                throw new Error('The snapshot no longer matches this project. Export a fresh snapshot and rebase the draft.');
            }
            if ('edits' in pending) {
                const reply = runStudioCommand('code_patch_multi', { baseRevision: pending.baseRevision, edits: pending.edits });
                if (reply.ok) setStudioFeedback('Multi-track draft imported. Compare every track before applying them together.');
            } else if (pending.range) {
                runStudioCommand('code_patch_range', { baseRevision: pending.baseRevision, trackId: pending.trackId, ...pending.range });
            } else openStudioDraft(pending.trackId, pending.source);
        } catch (error) {
            setStudioFeedback(error instanceof Error && !/\b(?:expected|invalid_type|JSON)\b/i.test(error.message) ? error.message : 'Not a valid Studio snapshot.');
        }
    }, [openStudioDraft, runStudioCommand]);

    const stagePairedDraft = useCallback((command: StudioPairedTrackProposal): StudioPairingAck => {
        const project = studioProjectRef.current;
        if ('kind' in command && command.kind === 'range') {
            const ack = stageHostedBrowserRangeDraft(project, command, input => runStudioCommand('code_patch_range', input));
            if (ack.status === 'staged') setStudioFeedback('Range draft staged from the paired IDE. Review the selected text before applying.');
            return ack;
        }
        const reject = (reason: string): StudioPairingAck => ({ requestId: command.requestId, status: 'rejected', reason });
        if (command.expiresAt <= Date.now()) return reject('Draft expired.');
        if (command.baseRevision !== project.revision) return reject('The browser revision changed. Read the current project and try again.');
        if (project.draft || project.multiDraft) return reject('A draft is already open. Ask the musician to apply or discard it first.');
        if ('kind' in command) {
            const failures = command.edits.flatMap((edit) => {
                const check = validateStrudelDraft(edit.source);
                return check.ok ? [] : [{ trackId: edit.trackId, diagnostics: check.diagnostics }];
            });
            if (failures.length > 0) return draftDiagnosticAck(command.requestId, failures);
            const reply = runStudioCommand('code_patch_multi', { baseRevision: command.baseRevision, edits: command.edits });
            if (!reply.ok) return reject(reply.error.message);
            setStudioFeedback('Multi-track draft staged from the paired IDE. Compare every track before applying them together.');
            return { requestId: command.requestId, status: 'staged' };
        }
        const validation = validateStrudelDraft(command.source);
        if (!validation.ok) return draftDiagnosticAck(command.requestId, validation.diagnostics);
        if (!openStudioDraft(command.trackId, command.source)) return reject('The browser could not stage this draft.');
        setStudioFeedback('Draft staged from the paired IDE. Review it before you test, audition, or apply.');
        return { requestId: command.requestId, status: 'staged' };
    }, [openStudioDraft, runStudioCommand]);

    const controlStudioDraft = useCallback((action: 'test' | 'audition' | 'apply' | 'discard' | 'undo' | 'redo') => {
        const project = studioProjectRef.current;
        const draft = project.draft;
        if (action === 'undo' || action === 'redo') {
            if (runStudioCommand(`code_${action}`, { baseRevision: project.revision }).ok) setStudioFeedback(action === 'undo' ? 'Last edit undone.' : 'Edit restored.');
        } else if (project.multiDraft) {
            if (action !== 'apply' && action !== 'discard') return;
            const reply = runStudioCommand(`code_${action}`, {
                draftId: project.multiDraft.id, ...(action === 'apply' ? { baseRevision: project.revision } : {}),
            });
            if (reply.ok) setStudioFeedback(action === 'apply' ? 'Multi-track draft applied as one edit.' : 'Multi-track draft discarded.');
        } else if (draft) {
            if (action === 'test') {
                const reply = runStudioCommand('code_patch', { trackId: draft.trackId, source: draft.source, baseRevision: project.revision });
                if (reply.ok) setStudioFeedback(reply.project.draft?.diagnostics.length ? 'Fix the draft diagnostics before applying.' : 'Syntax and limits passed. Audio not tested.');
            } else if (action === 'audition') {
                const base = stateRef.current;
                if (studioAudition && studioAudition.state === base) {
                    setStudioAudition(null);
                    setStudioFeedback('Returning to the applied track at the next bar.');
                    return;
                }
                if (draft.baseRevision !== project.revision) { setStudioFeedback('Test this draft to update it to the current revision.'); return; }
                if (!base?.isPlaying || !isAudioReady || base.useArrangement || base.tracks[draft.trackId].muted ||
                    (Object.values(base.tracks).some(track => track.solo) && !base.tracks[draft.trackId].solo)) {
                    setStudioFeedback('Audition needs an audible track in the playing Code mixer. Check mute and solo, or apply without playing.');
                    return;
                }
                const check = validateStrudelDraft(draft.source);
                if (!check.ok) { setStudioFeedback('Fix the draft before auditioning.'); return; }
                setStudioAudition({ state: base, trackId: draft.trackId, source: `expr:${check.code}` });
                setStudioFeedback('Audition queued for the next bar. Apply it or return to the original track.');
            } else if (action === 'apply' || action === 'discard') {
                const reply = runStudioCommand(`code_${action}`, action === 'apply'
                    ? { draftId: draft.id, baseRevision: project.revision } : { draftId: draft.id });
                if (reply.ok) {
                    setStudioAudition(null);
                    setStudioFeedback(action === 'apply' ? 'Draft applied to the track.' : 'Draft discarded.');
                }
            }
        }
    }, [runStudioCommand, isAudioReady, studioAudition]);

    const postMusicRequest = useCallback((
        prompt: string, currentCode: string, currentState: SonicSessionState | null,
        signal: AbortSignal,
        options?: { generationMode?: 'preview'; workstationContext?: WorkstationContext; home?: boolean; codingContext?: CodingContext },
    ) => {
        const liveArrange = options?.home ? undefined : arrangementBridgeRef.current?.readContext();
        const arrangementContext = liveArrange
            ? buildArrangementContextSnapshot(liveArrange.arrangement, liveArrange.activeView, liveArrange.transportMode)
            : undefined;
        return fetch(resolveApiUrl('/api/agent'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
                prompt,
                currentCode,
                currentState: currentState ? { ...currentState, ssnn: { ...readSsnn(), isEnabled: false, specListen: false } } : null,
                frequencyData: frequencyDataRef.current,
                generationMode: options?.generationMode,
                codingContext: options?.codingContext,
                ...(options?.workstationContext ? { workstationContext: options.workstationContext } : {}),
                ...(arrangementContext ? { arrangementContext } : {}),
            }),
        });
    }, [readSsnn]);

    // A reviewed editor score owns its playback. Reflect accepted stems in the mixer
    // without letting the legacy state effect reserialize the document or start it.
    const projectCodingTracks = useCallback((tracks: TrackMap, bpm?: number) => {
        const before = stateRef.current;
        // Coding arrangements are complete scores. A null stem is silent in the
        // accepted score, while the legacy incremental track API treats it as a no-op.
        const score = Object.fromEntries(STUDIO_TRACKS.map(id => [id, tracks[id] ?? 'silence']));
        const next = applyAgentTrackUpdate(hydrateSonicState(before, false), { tracks: score, bpm });
        next.isPlaying = before?.isPlaying ?? false;
        next.useArrangement = false;
        codingProjectionRef.current = next;
        stateRef.current = next;
        setState(next);
        return () => {
            if (stateRef.current !== next) return;
            codingProjectionRef.current = before;
            stateRef.current = before;
            setState(before);
        };
    }, [applyAgentTrackUpdate]);

    const sendCoding = useCallback(async (prompt: string) => {
        const kind = classifyAgentRequest(prompt);
        const editor = codingEditorRef?.current;
        if (!editor || (kind !== 'chat' && kind !== 'session') || /^bpm\s*:\s*\d/i.test(prompt)) return false;
        const transport = chatTransport(prompt);
        if (transport) {
            activeRequestRef.current?.abort();
            setIsThinking(false);
            if (!editor.transport(transport)) return false;
            if (transport === 'stop') coding.stopped();
            setMessages(messages => [...messages, transport === 'stop' ? 'System: Playback stopped.' : 'System: Play requested.']);
            return true;
        }
        const log = (message: string) => setMessages(messages => [...messages, `AI: ${message}`]);
        const run = async (action?: 'builtin'): Promise<void> => {
            activeRequestRef.current?.abort();
            discardVariation();
            const controller = new AbortController();
            activeRequestRef.current = controller;
            setIsThinking(true);
            coding.clearFailure();
            try {
                const doc = await editor.snapshot();
                if (controller.signal.aborted) return;
                const codingContext = coding.context(doc, action);
                codingContext.lastPlaybackError ??= playbackError.slice(0, 500) || undefined;
                const homeState = doc.documentId.startsWith('home/')
                    ? homeAgentContext(useWorkstationStore.getState()) : undefined;
                const session = homeState?.state ?? stateRef.current;
                const current = hydrateSonicState({
                    ...session, bpm: doc.bpm ?? session?.bpm, scale: doc.musicalKey ?? session?.scale,
                    isPlaying: doc.playing ?? session?.isPlaying,
                }, false);
                const result = await postMusicRequest(prompt, doc.source,
                    current, controller.signal, { home: Boolean(homeState), codingContext,
                        workstationContext: homeState?.workstationContext ?? (doc.musicalKey ? { musicalKey: doc.musicalKey } : undefined) });
                const data = await result.json();
                if (controller.signal.aborted) return;
                if (!result.ok) throw new Error(data?.error || 'The coding request failed. Please retry.');
                if (!data || !['chat', 'update_tracks', 'code_proposal'].includes(data.type) ||
                    !['openrouter', 'studio', 'builtin'].includes(data.author)) {
                    throw new Error('The studio could not verify the coding response. Please retry.');
                }
                await coding.receive(prompt, data as CodingResponse, doc, editor, run, log,
                    homeState ? undefined : projectCodingTracks, controller.signal);
            } catch (error) {
                if (controller.signal.aborted) return;
                const message = error instanceof Error ? error.message : 'The coding request failed. Please retry.';
                coding.failed(message, run);
                log(message);
            } finally {
                if (activeRequestRef.current === controller) {
                    activeRequestRef.current = null;
                    setIsThinking(false);
                }
            }
        };
        await run();
        return true;
    }, [coding, codingEditorRef, discardVariation, playbackError, postMusicRequest, projectCodingTracks]);

    const sendHomeRequest = useCallback(async (prompt: string, previous?: HomeMusicResult): Promise<HomeMusicResult | null> => {
        if (!prompt.trim() || (activeRequestRef.current && !chatTransport(prompt))) return null;
        setMessages(messages => [...messages, `You: ${prompt.trim()}`]);
        if (await sendCoding(prompt)) return null;
        const controller = new AbortController();
        activeRequestRef.current = controller;
        discardVariation();
        setIsThinking(true);
        const reply = (message: string) => setMessages(messages => [...messages, `AI: ${message}`]);
        try {
            const context = previous?.state ?? stateRef.current;
            const bpm = previous?.bpm ?? context?.bpm ?? 120;
            // Preserve pasted Strudel verbatim, including trailing spaces and blank lines.
            if (isRawStrudelRequest(prompt)) {
                reply('Your pattern is ready to play or open in Code.');
                return { source: prompt, bpm };
            }
            const response = await postMusicRequest(prompt, previous?.source ?? currentCodeRef.current, context, controller.signal, {
                home: true, workstationContext: previous?.workstationContext,
            });
            const data = await response.json();
            if (controller.signal.aborted) return null;
            if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'The music request failed. Please retry.');

            if (data.type === 'update_tracks' && data.tracks && typeof data.tracks === 'object') {
                const next = applyAgentStatePatch(applyAgentTrackUpdate(hydrateSonicState(context, false), data), data.statePatch);
                const resultState = { ...next, isPlaying: false, useArrangement: false };
                const thought = typeof data.thought === 'string' ? data.thought : '';
                const notice = thought.includes(BUILT_IN_GENERATOR_NOTICE) ? BUILT_IN_GENERATOR_NOTICE : undefined;
                reply(thought || 'Your tracks are ready.');
                const displayCode = typeof data.displayCode === 'string' && data.displayCode.trim() ? data.displayCode : undefined;
                const musicalKey = typeof data.musicalKey === 'string' && data.musicalKey.trim() ? data.musicalKey : resultState.scale;
                const bars = typeof data.bars === 'number' && Number.isFinite(data.bars) ? data.bars : undefined;
                return { source: buildStrudelCode(resultState), displayCode, bpm: resultState.bpm, musicalKey, bars, state: resultState, thought, notice };
            }
            if (data.type === 'code' && typeof data.code === 'string' && data.code.trim()) {
                reply(data.thought || 'Your pattern is ready.');
                return { source: data.code, bpm };
            }
            if (data.type === 'musicgen' && typeof data.audio_base64 === 'string' && data.audio_base64) {
                const { registerSampleSource } = await import('superdough');
                if (controller.signal.aborted) return null;
                const name = 'musicgen_' + crypto.randomUUID().replaceAll('-', '');
                // Registration stores the sample URL. Decoding and playback begin on a note trigger.
                registerSampleSource(name, ['data:audio/wav;base64,' + data.audio_base64], { tag: 'MusicGen' });
                reply(data.message || 'Your generated sample is ready.');
                return { source: `s("${name}")`, bpm };
            }
            if (data.type === 'voice_command') {
                window.dispatchEvent(new CustomEvent('aether:voice_command', { detail: data.command }));
                reply('Review the proposed settings in Voice Lab.');
                return null;
            }
            if (data.type === 'chat' && typeof data.message === 'string') {
                reply(data.message);
                return null;
            }
            throw new Error('The assistant returned an unreadable result. Please retry.');
        } catch (error) {
            if (controller.signal.aborted) return null;
            setMessages(messages => [...messages, `Error: ${error instanceof Error ? error.message : 'Please retry the request.'}`]);
            throw error;
        } finally {
            if (activeRequestRef.current === controller) {
                activeRequestRef.current = null;
                setIsThinking(false);
            }
        }
    }, [applyAgentTrackUpdate, applyAgentStatePatch, discardVariation, postMusicRequest, sendCoding]);

    const sendCommand = useCallback(async (text: string) => {
        const trimmed = normalizeQuotes(text).trim();
        if (!trimmed) return;
        if (/^\/(patch|range)(?:\s|$)/i.test(trimmed)) {
            const isRange = /^\/range/i.test(trimmed), verb = isRange ? '/range' : '/patch';
            let feedback: string;
            try {
                if (trimmed.length > 32_768) throw new Error('too large');
                const payload: unknown = JSON.parse(text.trim().slice(verb.length));
                if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('not a patch');
                const result = runStudioCommand(isRange ? 'code_patch_range' : 'code_patch_multi', { baseRevision: studioProjectRef.current.revision, ...payload });
                feedback = result.ok ? (isRange ? 'Range draft ready. Review the selection before applying.' : 'Multi-track draft ready. Review the individual tracks below or in Code, then apply them together.') : result.error.message;
            } catch {
                feedback = isRange ? 'Use /range with trackId, start, end, expected and replacement from the exact track text.' : 'Use /patch {"edits":[{"trackId":"bass","source":"note(36)"},{"trackId":"drums","source":"s(\'bd\')"}]}. Nothing was changed.';
            }
            setMessages(prev => [...prev, `You: ${verb}`, `Aether: ${feedback}`]);
            return;
        }
        setMessages(prev => [...prev, `You: ${trimmed}`]);
        const djProposal = parseDjChatProposal(trimmed);
        if (djProposal) {
            const result = dispatchStudioCommand(studioProjectRef.current, 'dj_plan_transition', djProposal);
            if (result.ok) {
                setTransitionProposal({ id: crypto.randomUUID(), intent: { version: 1, ...djProposal } });
                const to = djProposal.from === 'A' ? 'B' : 'A';
                setMessages(prev => [...prev, `Aether: Prepared a ${djProposal.bars}-bar crossfade from Deck ${djProposal.from} to Deck ${to}. Preview it in DJ, then confirm locally. I haven’t started or changed either deck.`]);
            } else setMessages(prev => [...prev, `Error: ${result.error.message}`]);
            return;
        }
        if (/^(?:\/test(?:\s|$)|test\s+(?:list|run)(?:\s|$))/i.test(trimmed)) {
            const request = /^(?:\/test\s+(?:run\s+)?|test\s+run\s+)([a-z0-9-]+)$/i.exec(trimmed);
            const selected = studioScenarioIdSchema.safeParse(request?.[1]?.toLowerCase());
            const names = listStudioScenarios().map(({ scenarioId }) => scenarioId).join(', ');
            if (!selected.success) {
                const hint = /^(?:\/test(?:\s+list)?|test\s+list)$/i.test(trimmed) ? '' : 'Choose a named isolated test. ';
                setMessages(prev => [...prev, `Aether: ${hint}Isolated tests: ${names}. Run one with /test run <name>.`]);
                return;
            }
            const result = dispatchStudioCommand(studioProjectRef.current, 'test_run', { scenarioId: selected.data, target: 'isolated' });
            if (!result.ok) { setMessages(prev => [...prev, `Error: ${result.error.message}`]); return; }
            const { status, checks, diagnostics, audio } = result.result;
            const notes = [checks, diagnostics].flatMap(items => Array.isArray(items) ? items.filter(item => typeof item === 'string') : []).join('; ');
            const measured = audio && typeof audio === 'object' && 'status' in audio && audio.status === 'measured';
            setMessages(prev => [...prev, `Aether: ${selected.data}: ${status === 'passed' ? 'passed' : 'failed'} in an isolated fixture.${notes ? ` ${notes}.` : ''} ${measured ? 'Measured synthetic PCM only. ' : ''}Browser audio was not tested.`]);
            return;
        }
        const requestKind = classifyAgentRequest(trimmed);
        if (requestKind === 'media_link') {
            setMessages(prev => [...prev, `Aether: ${STUDIO_MEDIA_IMPORT_GUIDANCE}`]);
            return;
        }
        const studioRequest = parseStudioChat(trimmed);
        if (studioRequest && (studioRequest.type === 'open' || !codingEditorRef?.current)) {
            if (studioRequest.type === 'open') {
                if (openStudioDraft(studioRequest.trackId, studioRequest.source)) {
                    setMessages(prev => [...prev, `Aether: The ${studioRequest.trackId} draft is open below and in Code. Test, audition or apply it there.`]);
                }
            } else {
                const source = proposeLastBassBar(studioProjectRef.current.tracks.bass);
                if (source) {
                    openStudioDraft('bass', source);
                    setMessages(prev => [...prev, 'Aether: I kept the first three bars of the bass loop and changed only bar four. The draft is ready to audition.']);
                } else {
                    openStudioDraft('bass');
                    setMessages(prev => [...prev, 'Aether: This bass track is empty or already uses a more complex phrase. I opened its code for a specific edit.']);
                }
            }
            return;
        }
        activeRequestRef.current?.abort();
        discardVariation();
        setIsThinking(false);

        if (await sendCoding(trimmed)) return;

        // Check if it's a direct command (track: pattern or bpm: number)
        // or if it looks like raw Strudel code (s("..."), note(...), etc.)
        const isDirectCommand = isDirectTrackRequest(trimmed) || /^bpm\s*:\s*\d/i.test(trimmed);
        const isRawCode = isRawStrudelRequest(trimmed);

        if (isRawCode) {
            setCurrentCode(formatStrudelDisplayCode(trimmed));
        }

        // Ensure audio is ready before doing anything
        if (!isAudioReady && requestKind !== 'voice' && !isPureChatGreeting(trimmed)) {
            console.log('[SonicSocket] Audio not ready, attempting init...');
            const shouldBlockForAudio = isDirectCommand || isRawCode;
            const audioReadyPromise = ensureAudioReady().catch((err) => {
                console.warn('[SonicSocket] Audio init failed before sending command:', err);
                if (shouldBlockForAudio) throw err;
            });

            if (shouldBlockForAudio) {
                try {
                    await audioReadyPromise;
                } catch {
                    // Continue anyway so code can still be shown and syntax errors surfaced.
                }
            }
        }

        if (isDirectCommand) {
            console.log('[SonicSocket] Applying direct command locally:', trimmed);
            setState(prev => {
                const base = createBaseState(prev);
                const next: SonicSessionState = {
                    ...base,
                    tracks: { ...base.tracks },
                    isPlaying: true,
                };

                const bpmMatch = trimmed.match(/^bpm\s*:\s*(\d{2,3})/i);
                if (bpmMatch) {
                    const bpm = parseInt(bpmMatch[1], 10);
                    if (!Number.isNaN(bpm)) next.bpm = bpm;
                    return next;
                }

                const trackMatch = trimmed.match(/^(drums|bass|melody|fx|voice)\s*:\s*(.+)$/i);
                if (trackMatch) {
                    const trackId = trackMatch[1].toLowerCase() as InstrumentType;
                    const pattern = trackMatch[2];
                    next.tracks[trackId] = {
                        ...next.tracks[trackId],
                        pattern: normalizeLocalPattern(trackId, pattern),
                        muted: false,
                        solo: false,
                    };
                    return next;
                }

                return base;
            });

            // Best-effort sync to server if available
            if (socketRef.current?.connected) {
                socketRef.current.emit('sonic:command', trimmed);
            } else {
                socketRef.current?.connect();
                socketRef.current?.emit('sonic:command', trimmed);
            }
            return;
        }

        if (isRawCode) {
            console.log('[SonicSocket] Evaluating raw Strudel code locally');
            try {
                await evalStrudelCode(trimmed);
                setMessages(prev => [...prev, 'System: Code executed successfully']);
            } catch (evalErr: unknown) {
                const errorMsg = evalErr instanceof Error ? evalErr.message : 'Invalid code syntax';
                console.error('[SonicSocket] Raw code evaluation error:', evalErr);
                setMessages(prev => [...prev, `Syntax error: ${errorMsg}`]);
            }

            // Also send to server if it later connects (optional)
            if (socketRef.current?.connected) {
                socketRef.current.emit('sonic:command', trimmed);
            }
            return;
        }

        // Otherwise, treat as natural language and ask the AI
        const controller = new AbortController();
        activeRequestRef.current = controller;
        setIsThinking(true);
        try {
            const response = await postMusicRequest(trimmed, currentCodeRef.current, stateRef.current, controller.signal, { generationMode: 'preview' });

            const data = await response.json();
            if (controller.signal.aborted) return;

            if (!response.ok) {
                const message = data?.error || 'Agent failed';
                // Provide a clearer hint when rate limited
                if (response.status === 429) {
                    setMessages(prev => [...prev, 'System: Rate limited by the provider. Please wait a moment and try again.']);
                } else {
                    setMessages(prev => [...prev, `System: Agent error - ${message}`]);
                }
                return;
            }

            // Handle different response types
            if (data.type === 'voice_command') {
                setMessages(prev => [...prev, 'System: Review the proposed settings in Voice Lab. Nothing has been applied or played.']);
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('aether:voice_command', { detail: data.command }));
                }
            } else if (data.type === 'chat') {
                setMessages(prev => [...prev, `AI: ${data.message}`]);
            } else if (data.type === 'musicgen') {
                // MusicGen AI-generated audio response
                setMessages(prev => [...prev, `AI: ${data.message || 'Generating AI audio...'}`]);
                
                if (data.audio_base64) {
                    try {
                        // Add the sample to the cache
                        const sampleName = `musicgen_${data.stemType || 'sample'}`;
                        await addMusicGenSample(
                            sampleName,
                            `Generated ${data.stemType} stem`,
                            data.audio_base64,
                            data.duration || 8
                        );
                        
                        // Play the generated sample
                        await playMusicGenSample(sampleName, { loop: true, gain: 0.8 });
                        
                        setMessages(prev => [...prev, 
                            `System: Playing AI-generated ${data.stemType} (${data.duration}s, generated in ${data.generation_time?.toFixed(1)}s)`
                        ]);
                    } catch (playErr) {
                        console.error('[SonicSocket] Failed to play MusicGen sample:', playErr);
                        setMessages(prev => [...prev, `Error: Failed to play generated audio`]);
                    }
                }
            } else if (data.type === 'update_tracks') {
                const ssnnConfig = data.statePatch?.ssnn ?? data.ssnn;
                const asksForLocalPermission = ssnnConfig?.isEnabled === true || ssnnConfig?.specListen === true;
                if (asksForLocalPermission) {
                    setMessages(prev => [...prev, 'Aether: Run SSNN and choose listening in the SSNN workspace. This response cannot turn on the synth or microphone.']);
                } else if (data.thought) {
                    setMessages(prev => [...prev, `AI Thought: ${data.thought}`]);
                }

                if (ssnnConfig) receiveSsnn(ssnnConfig);
                const previousState = stateRef.current;
                const rawNextState = applyAgentStatePatch(applyAgentTrackUpdate(createBaseState(previousState), data), data.statePatch);
                const bridge = arrangementBridgeRef.current;
                const liveArrangeCtx = bridge?.readContext();
                const baseArrangement = liveArrangeCtx?.arrangement ?? createDefaultArrangement();

                const parsedPatch = arrangementAgentPatchSchema.safeParse(data.arrangementPatch);
                const parsedRhythm = rhythmReportSchema.safeParse(data.rhythmReport);
                const fallback = deriveFallbackArrangeExecution({
                    prompt: trimmed,
                    previousState,
                    nextState: rawNextState,
                    rawTracks: data.tracks,
                    arrangement: baseArrangement,
                    frequencyData: frequencyDataRef.current,
                });

                const nextState = parsedPatch.success ? rawNextState : fallback.guardedState;
                const resolvedPatch = parsedPatch.success ? parsedPatch.data : fallback.arrangementPatch;
                const resolvedRhythm = parsedRhythm.success ? parsedRhythm.data : fallback.rhythmReport;

                console.log('[useSonicSocket] Updated state from tracks:', nextState);
                setState(nextState);
                setCurrentCode(buildStrudelCode(nextState));
                setLastArrangementPatch(resolvedPatch);
                setLastRhythmReport(resolvedRhythm);

                let handledAsArrangePatch = false;
                if (bridge && liveArrangeCtx && shouldSyncChatToArrangement({
                    prompt: trimmed,
                    activeView: liveArrangeCtx.activeView,
                    transportMode: liveArrangeCtx.transportMode,
                })) {
                    const applied = applyAgentArrangementPatch(baseArrangement, nextState, resolvedPatch, resolvedRhythm);
                    setLastUpdatedClipIds(applied.updatedClipIds);
                    if (applied.changed) {
                        handledAsArrangePatch = true;
                        const proposal: PendingArrangementProposal = {
                            prompt: trimmed,
                            previousState,
                            nextState,
                            nextArrangement: applied.arrangement,
                            patch: resolvedPatch,
                            rhythmReport: resolvedRhythm,
                            updatedClipIds: applied.updatedClipIds,
                            updatedLaneIds: applied.updatedLaneIds,
                        };
                        const pushDirectly = Boolean(resolvedPatch.directApply)
                            || wantsDirectArrangementApply(trimmed)
                            || Boolean(bridge.shouldAutoApply?.())
                            || !bridge.stageAgentProposal;
                        if (pushDirectly || !bridge.stageAgentProposal) {
                            bridge.commitAgentUpdate(proposal);
                        } else {
                            bridge.stageAgentProposal(proposal);
                        }
                    }
                } else {
                    setLastUpdatedClipIds([]);
                }

                const usedBuiltIn = typeof data.thought === 'string' && data.thought.includes(BUILT_IN_GENERATOR_NOTICE);
                if (data.variationAvailable === true && !usedBuiltIn && !handledAsArrangePatch) {
                    void requestVariation(trimmed, { bpm: data.bpm, tracks: data.tracks, thought: data.thought }, nextState);
                }

                if (resolvedRhythm.repairedSummary) {
                    setMessages(prev => [...prev, `System: Rhythm aligned — ${resolvedRhythm.repairedSummary}`]);
                }
                if (resolvedRhythm.tempoReason && resolvedRhythm.recommendedBpm && !resolvedRhythm.autoApplyTempo) {
                    setMessages(prev => [...prev, `Aether: ${resolvedRhythm.tempoReason}`]);
                }

                setMessages(prev => [...prev, data.statePatch ? 'System: Controls updated successfully' : 'System: Tracks updated successfully']);

            } else if (data.type === 'code') {
                // Show reasoning if available
                if (data.thought) {
                    setMessages(prev => [...prev, `AI Thought: ${data.thought}`]);
                }

                const generatedCode = data.code;
                console.log('[useSonicSocket] Received code:', generatedCode);

                // Update editor state
                if (setCurrentCode) {
                    setCurrentCode(formatStrudelDisplayCode(generatedCode));
                }

                // Execute locally with error handling
                try {
                    await evalStrudelCode(generatedCode);
                    setMessages(prev => [...prev, `System: Code executed successfully`]);
                } catch (evalErr: unknown) {
                    const errorMsg = evalErr instanceof Error ? evalErr.message : 'Invalid code syntax';
                    console.error('[SonicSocket] Code evaluation error:', evalErr);
                    setMessages(prev => [...prev, `Syntax error: ${errorMsg}`]);

                    // Automatically ask AI to fix the error
                    setIsThinking(true);
                    setMessages(prev => [...prev, `AI: Analyzing error and attempting fix...`]);
                    try {
                    const fixPrompt = `Syntax error: ${errorMsg}\n\nProblematic code:\n${generatedCode}\n\nPlease fix this code.`;
                    console.log('[SonicSocket] Sending error to AI for fixing:', fixPrompt);

                        const fixResponse = await fetch(resolveApiUrl('/api/agent'), {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            signal: controller.signal,
                            body: JSON.stringify({
                                prompt: fixPrompt,
                                currentCode: generatedCode,
                                frequencyData: frequencyDataRef.current
                            }),
                        });

                        if (fixResponse.ok) {
                            const fixData = await fixResponse.json();
                            console.log('[SonicSocket] AI fix response:', fixData);

                            if (fixData.type === 'code') {
                                const fixedCode = fixData.code;
                                setMessages(prev => [...prev, `AI: Fixed the error, trying again...`]);
                                setCurrentCode(formatStrudelDisplayCode(fixedCode));

                                try {
                                    await evalStrudelCode(fixedCode);
                                    setMessages(prev => [...prev, `System: Fixed code executed successfully ✓`]);
                                } catch (secondErr: unknown) {
                                    const errMsg = secondErr instanceof Error ? secondErr.message : 'Unknown error';
                                    console.error('[SonicSocket] Fixed code still has error:', secondErr);
                                    setMessages(prev => [...prev, `Error persists: ${errMsg}`]);
                                    setMessages(prev => [...prev, 'System: The attempted fix was kept in the editable workspace for review.']);
                                }
                            } else {
                                setMessages(prev => [...prev, fixData.message || 'AI could not fix the error']);
                            }
                        }
                    } catch (fixErr: unknown) {
                        console.error('[SonicSocket] Auto-fix failed:', fixErr);
                    } finally {
                        if (!controller.signal.aborted) setIsThinking(false);
                    }
                }
            }

            // Optional: Send to server if we had a way to sync full code
            // socketRef.current?.emit('sonic:code', generatedCode);

        } catch (err: unknown) {
            if (controller.signal.aborted) return;
            const errMsg = err instanceof Error ? err.message : 'Unknown error';
            console.error('[SonicSocket] Agent error:', err);
            setMessages(prev => [...prev, `Error: ${errMsg}`]);
        } finally {
            if (activeRequestRef.current === controller) {
                activeRequestRef.current = null;
                setIsThinking(false);
            }
        }
    }, [ensureAudioReady, isAudioReady, createBaseState, normalizeLocalPattern, applyAgentTrackUpdate, applyAgentStatePatch, discardVariation, requestVariation, openStudioDraft, runStudioCommand, postMusicRequest, receiveSsnn, sendCoding, codingEditorRef]);

    const startSession = useCallback(async () => {
        const hostContext = detectHostAudioContext();
        const activation = readUserActivationState();
        const attempt = syncUnlockAudioContextWithPromise();
        const diag = recordAudioStartupDiagnostic({
            source: 'code',
            action: 'start_session',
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
            if (isAudioReady && attempt.ctx) {
                const resumed = await resumeAudioContextBounded(attempt.ctx, {
                    timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                    existingResume: attempt.resumePromise,
                });
                if (resumed.state !== 'running') {
                    const msg = resumed.error ?? `Audio context stayed "${resumed.state}".`;
                    updateAudioStartupDiagnostic(diag.attemptId, {
                        contextStateAfter: resumed.state,
                        resumeTimedOut: resumed.timedOut,
                        signalStatus: 'context_locked',
                        blockedByHost: hostContext === 'embedded',
                        error: msg,
                    });
                    setIsAudioReady(false);
                    setPlaybackStatus('error');
                    setPlaybackError(msg);
                    return false;
                }
            } else {
                await ensureAudioReady();
            }
            lastAppliedRef.current = '';
            setPlaybackRetry((attemptCount) => attemptCount + 1);
            const running = isStudioTransportAudioRunning();
            const ctxStateAfter = attempt.ctx?.state ?? (running ? 'running' : 'suspended');
            updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: ctxStateAfter,
                sourceStarted: running,
                signalStatus: running ? 'pending' : 'context_locked',
                blockedByHost: !running && hostContext === 'embedded',
                error: running ? null : `Audio engine did not enter running state (${ctxStateAfter}).`,
            });
            if (!running) {
                setIsAudioReady(false);
                setPlaybackStatus('error');
                setPlaybackError('Audio did not unlock in this host.');
            }
            return running;
        } catch (error) {
            const msg = error instanceof Error ? error.message : 'Audio could not be started.';
            const ctxStateAfter = attempt.ctx?.state ?? 'unavailable';
            updateAudioStartupDiagnostic(diag.attemptId, {
                contextStateAfter: ctxStateAfter,
                resumeTimedOut: /timed out/i.test(msg),
                signalStatus: 'context_locked',
                blockedByHost: hostContext === 'embedded',
                error: msg,
            });
            setIsAudioReady(false);
            setPlaybackStatus('error');
            setPlaybackError(msg);
            return false;
        }
    }, [ensureAudioReady, isAudioReady]);

    const isTransportAudioUnlocked = useCallback(() => isAudioReady && isStudioTransportAudioRunning(), [isAudioReady]);

    const runTransport = useCallback((action: StudioTransportAction, origin: StudioTransportOrigin, stillAuthorized?: () => boolean) => {
        if (origin === 'paired' && !stillAuthorized?.()) return false;
        const localSequence = origin === 'local' ? ++localTransportSequence.current : undefined;
        const ticket = origin === 'paired' && action === 'start' && stillAuthorized
            ? { allowsStart: stillAuthorized, began: false }
            : undefined;
        const setArmed = (armed: boolean) => {
            setState(previous => {
                if (origin === 'paired' && (!stillAuthorized?.() || !isStudioTransportAudioRunning())) return previous;
                const current: StudioRuntimeState = previous ?? hydrateSonicState(null, false);
                if (origin === 'paired' && current.isPlaying === armed) return current;
                const next = setStudioTransportState(current, armed);
                if (ticket) return { ...next, [pairedStartKey]: ticket };
                if (!next[pairedStartKey]) return next;
                const rest = { ...next };
                delete rest[pairedStartKey];
                return rest;
            });
        };
        return dispatchStudioTransport(action, origin, {
            audioUnlocked: isTransportAudioUnlocked,
            requestLocalUnlock: () => {
                void startSession().then(unlocked => {
                    if (unlocked && localSequence === localTransportSequence.current) setArmed(true);
                });
            },
            setArmed,
        });
    }, [isTransportAudioUnlocked, startSession]);

    const performPairedTransport = useCallback((action: StudioTransportAction, stillAuthorized: () => boolean) => (
        runTransport(action, 'paired', stillAuthorized)
    ), [runTransport]);

    const setLocalTransport = useCallback((action: StudioTransportAction) => {
        const retry = playbackStatus === 'error' || playbackStatus === 'locked';
        if (action === 'start' && retry && isTransportAudioUnlocked()) void startSession();
        runTransport(action, 'local');
    }, [isTransportAudioUnlocked, playbackStatus, runTransport, startSession]);

    const toggleMute = useCallback((trackId: InstrumentType) => {
        editMixer(state => ({ type: 'set_mute', trackId, muted: !state.tracks[trackId].muted }));
    }, [editMixer]);

    const toggleSolo = useCallback((trackId: InstrumentType) => {
        editMixer(state => ({ type: 'set_solo', trackId, solo: !state.tracks[trackId].solo }));
    }, [editMixer]);

    const setVolume = useCallback((trackId: InstrumentType, val: number) => {
        editMixer({ type: 'set_gain', trackId, gain: val });
    }, [editMixer]);

    const setTrackFx = useCallback((trackId: InstrumentType, fxType: keyof NonNullable<SonicSessionState['tracks'][InstrumentType]['fx']>, val: number) => {
        editMixer({ type: 'set_fx', trackId, effect: fxType, value: val });
    }, [editMixer]);

    const setBpm = useCallback((bpm: number) => {
        editMixer({ type: 'set_tempo', bpm });
    }, [editMixer]);

    const applyRecommendedTempo = useCallback((rawBpm: number) => {
        const bpm = Math.max(40, Math.min(240, Math.round(rawBpm)));
        editMixer({ type: 'set_tempo', bpm });
        arrangementBridgeRef.current?.commitRecommendedTempo?.(bpm);
        setLastRhythmReport((prev) => prev
            ? { ...prev, status: 'locked', currentBpm: bpm, recommendedBpm: null, tempoReason: null }
            : null);
        setMessages((prev) => [...prev, `System: Tempo locked to ${bpm} BPM across Session and Playlist`]);
    }, [editMixer]);

    const dismissRhythmReport = useCallback(() => {
        setLastRhythmReport(null);
    }, []);

    const restoreSonicStateSnapshot = useCallback((snapshot: SonicSessionState) => {
        discardVariation();
        setState(snapshot);
        setCurrentCode(buildStrudelCode(snapshot));
    }, [discardVariation]);

    const setTrackPattern = useCallback((trackId: InstrumentType, pattern: string, play = false) => {
        discardVariation();
        // Only the explicitly triggered Garden performance buttons unlock audio.
        if (play && !isAudioReady) {
            ensureAudioReady().catch((err) => {
                console.warn('[SonicSocket] Audio init failed (setTrackPattern):', err);
            });
        }

        setState(prev => {
            const base = createBaseState(prev);
            const next: SonicSessionState = {
                ...base,
                tracks: { ...base.tracks },
                isPlaying: play || Boolean(prev?.isPlaying),
            };

            next.tracks[trackId] = {
                ...next.tracks[trackId],
                pattern: normalizeLocalPattern(trackId, pattern),
                ...(play ? { muted: false, solo: false } : {}),
            };

            return next;
        });
    }, [createBaseState, discardVariation, ensureAudioReady, isAudioReady, normalizeLocalPattern]);

    const logLocalExchange = useCallback((prompt: string | null, reply: string) => {
        setMessages((previous) => [...previous, ...(prompt === null ? [] : [`You: ${prompt}`]), `Aether: ${reply}`]);
    }, []);

    return {
        state,
        studioProject,
        logLocalExchange,
        stageGardenPatch,
        gardenComparison,
        gardenSoundReview,
        closeGardenSoundReview: () => setGardenSoundReview(undefined),
        transitionProposal,
        studioFeedback,
        studioAuditioning: Boolean(studioAudition && studioAudition.state === state),
        openStudioDraft,
        setStudioDraftSource,
        controlStudioDraft,
        importStudioDraft,
        stagePairedDraft,
        mixer,
        isConnected,
        messages,
        sendCommand,
        sendHomeRequest,
        codingReview: codingView.review,
        codingFailure: codingView.failure,
        previewCodingDraft: coding.preview,
        playCodingDraft: coding.play,
        applyCodingDraft: coding.apply,
        undoCodingDraft: coding.undo,
        discardCodingDraft: coding.discard,
        retryCodingRequest: coding.retryRequest,
        tryBuiltInTake: coding.tryBuiltIn,
        reviewHomeTracks,
        startSession,
        setLocalTransport,
        isTransportAudioUnlocked,
        performPairedTransport,
        currentCode,
        analyser,
        isAudioReady,
        isThinking,
        playbackStatus,
        playbackError,
        isRefining,
        variation: variation ? (variation.auditioning ? 'auditioning' as const : 'ready' as const) : null,
        auditionVariation,
        keepVariation: discardVariation,
        discardVariation,
        revertVariation,
        setCurrentCode, // Expose setter for manual editing
        toggleMute,
        toggleSolo,
        setVolume,
        setTrackFx,
        setBpm,
        setTrackPattern,
        registerArrangementBridge,
        lastArrangementPatch,
        lastRhythmReport,
        lastUpdatedClipIds,
        applyRecommendedTempo,
        dismissRhythmReport,
        restoreSonicStateSnapshot,
    };
}

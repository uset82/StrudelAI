import { useEffect, useState, useRef, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { ClientToServerEvents, ServerToClientEvents, SonicSessionState, InstrumentType } from '@/types/sonic';
import { SSNNState } from '@/types/ssnn';
import { updateStrudel, initAudio, buildStrudelCode, evalStrudelCode, refreshAnalyser, addMusicGenSample, playMusicGenSample, formatStrudelDisplayCode } from '../lib/strudel/engine';
import type { TrackMap } from '@/lib/music/genreTemplates';
import { getMeterChannels } from '@/lib/audio/studioMeter';
import { measurePcmLevel, measurePcmSpectrum } from '@/lib/audio/pcmMeasurement';
import { isPureChatGreeting } from '@/lib/music/musicIntent';
import { isDirectTrackRequest, isRawStrudelRequest } from '@/lib/agent/requestIntent';

type Take = { bpm: number; tracks: TrackMap; thought?: string };
type Variation = { preview: SonicSessionState; candidate: Take; auditioning: boolean };
type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'locked' | 'error';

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

function createDefaultTracks(): SonicSessionState['tracks'] {
    return {
        drums: { id: 'drums', name: 'Drums', pattern: '', muted: false, solo: false, volume: 1 },
        bass: { id: 'bass', name: 'Bass', pattern: '', muted: false, solo: false, volume: 1 },
        melody: { id: 'melody', name: 'Melody', pattern: '', muted: false, solo: false, volume: 1 },
        voice: { id: 'voice', name: 'Voice', pattern: '', muted: false, solo: false, volume: 1 },
        fx: { id: 'fx', name: 'FX', pattern: '', muted: false, solo: false, volume: 1 },
    };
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

export function useSonicSocket() {
    const [state, setState] = useState<SonicSessionState | null>(null);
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
    const [playbackStatus, setPlaybackStatus] = useState<PlaybackStatus>('idle');
    const [playbackError, setPlaybackError] = useState('');
    const [playbackRetry, setPlaybackRetry] = useState(0);
    const [variation, setVariation] = useState<Variation | null>(null);
    const [isRefining, setIsRefining] = useState(false);
    const activeRequestRef = useRef<AbortController | null>(null);
    const refinementRef = useRef<AbortController | null>(null);
    const atBarTransitionRef = useRef<SonicSessionState | null>(null);
    const stateRef = useRef<SonicSessionState | null>(null);
    const socketErrorNotifiedRef = useRef(false);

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
    }, []);

    // Keep stateRef in sync
    useEffect(() => {
        stateRef.current = state;
    }, [state]);

    // Keep currentCodeRef in sync
    useEffect(() => {
        currentCodeRef.current = currentCode;
    }, [currentCode]);

    // Helper: ensure audio is ready
    // Removed 'state' from dependency by using stateRef
    const ensureAudioReady = useCallback(async () => {
        if (isAudioReady) return;
        if (audioInitPromiseRef.current) return audioInitPromiseRef.current;
        audioInitRef.current = true;

        const initPromise = (async () => {
            try {
                await withTimeout(initAudio(), AUDIO_INIT_TIMEOUT_MS, 'Audio initialization');
                setIsAudioReady(true);
                // The useEffect will handle updateStrudel when isAudioReady changes
                import('@/lib/strudel/engine').then(async ({ getAnalyser }) => {
                    const node = await getAnalyser();
                    setAnalyser(node);
                });
            } catch (e) {
                audioInitRef.current = false;
                throw e;
            } finally {
                audioInitPromiseRef.current = null;
            }
        })();

        audioInitPromiseRef.current = initPromise;
        return initPromise;
    }, [isAudioReady]);

    // Effect 1: socket connection
    useEffect(() => {
        // Prevent multiple socket instances
        if (socketRef.current?.connected) {
            console.log('[SonicSocket] Socket already connected, skipping initialization');
            return;
        }

        console.log('[SonicSocket] Initializing socket...');
        const socketUrl = resolveSocketUrl();
        const roomId = resolveRoomId();
        console.log('[SonicSocket] Connecting to:', socketUrl);
        console.log('[SonicSocket] Room:', roomId);

        const socket = io(socketUrl, {
            query: { room: roomId },
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionAttempts: 10,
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
            console.log('[SonicSocket] ✅ Connected to server');
            setIsConnected(true);
            setMessages(prev => [...prev, 'System: Connected to server']);
        });

        socket.on('disconnect', () => {
            console.log('[SonicSocket] ❌ Disconnected from server');
            setIsConnected(false);
            setMessages(prev => [...prev, 'System: Disconnected from server']);
        });

        socket.on('connect_error', (err) => {
            const msg = (err as { message?: string })?.message || String(err);
            setIsConnected(false);
            // On some hosts or when using next dev without the custom server,
            // the socket server won't exist. Treat this as a warning and fall back.
            if (!socketErrorNotifiedRef.current) {
                console.warn('[SonicSocket] WebSocket unavailable, running in standalone mode:', msg);
                setMessages(prev => [...prev, 'System: WebSocket unavailable, running in standalone mode.']);
                socketErrorNotifiedRef.current = true;
            }
        });

        socket.io.on('reconnect_attempt', (attempt) => {
            console.log('[SonicSocket] Reconnect attempt', attempt);
            setMessages(prev => [...prev, `System: Reconnecting... (attempt ${attempt})`]);
        });

        socket.on('sonic:state', (newState) => {
            console.log('[SonicSocket] 📡 Received state:', newState);
            setState(hydrateSonicState(newState, false));
        });

        socket.on('sonic:message', (msg) => {
            console.log('[SonicSocket] 🤖 Received message:', msg);
            setMessages(prev => [...prev, `AI: ${msg}`]);
        });

        socket.on('sonic:error', (err) => {
            console.error('[SonicSocket] Server error:', err);
            setMessages(prev => [...prev, `Error: ${err}`]);
        });

        return () => {
            console.log('[SonicSocket] Cleaning up socket');
            if (socketRef.current) {
                socketRef.current.disconnect();
                socketRef.current = null;
            }
        };
    }, []); // Run once on mount - socket connection is stable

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
        if (!state) return;

        // Build code for display (but don't trigger re-renders until we need to)
        const displayCode = state.isPlaying ? buildStrudelCode(state) : '// Audio Paused';
        const hash = JSON.stringify([state.bpm, state.isPlaying, displayCode]);

        if (hash !== lastDisplayedRef.current) {
            lastDisplayedRef.current = hash;
            setCurrentCode(displayCode);
        }

        const wantsPlayback = state.isPlaying && displayCode !== 'silence';
        if (!isAudioReady) {
            setPlaybackStatus(wantsPlayback ? 'locked' : 'idle');
            return;
        }
        if (hash === lastAppliedRef.current) return;

        // An older scheduling attempt must never acknowledge a newer take.
        let current = true;
        const atBarBoundary = atBarTransitionRef.current === state;
        atBarTransitionRef.current = null;
        lastAppliedRef.current = '';
        setPlaybackError('');
        if (wantsPlayback && !atBarBoundary) setPlaybackStatus('loading');
        void updateStrudel(state, undefined, atBarBoundary).then(async (playing) => {
            if (!current) return;
            lastAppliedRef.current = hash;
            setPlaybackStatus(playing ? 'playing' : 'idle');
            const node = await refreshAnalyser();
            if (current) setAnalyser(node);
        }).catch((error: unknown) => {
            if (!current) return;
            setPlaybackError(error instanceof Error ? error.message : 'Audio playback failed.');
            setPlaybackStatus('error');
        });
        return () => { current = false; };
    }, [state, isAudioReady, playbackRetry]);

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

        if (incoming.ssnn) {
            next.ssnn = {
                ...(baseState.ssnn || incoming.ssnn),
                ...incoming.ssnn,
                columns: incoming.ssnn.columns || baseState.ssnn?.columns || [],
            };
        }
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

    // ... (existing code)

    const sendCommand = useCallback(async (text: string) => {
        const trimmed = normalizeQuotes(text).trim();
        if (!trimmed) return;
        activeRequestRef.current?.abort();
        discardVariation();
        setIsThinking(false);
        setMessages(prev => [...prev, `You: ${trimmed}`]);

        // Check if it's a direct command (track: pattern or bpm: number)
        // or if it looks like raw Strudel code (s("..."), note(...), etc.)
        const isDirectCommand = isDirectTrackRequest(trimmed) || /^bpm\s*:\s*\d/i.test(trimmed);
        const isRawCode = isRawStrudelRequest(trimmed);

        if (isRawCode) {
            setCurrentCode(formatStrudelDisplayCode(trimmed));
        }

        // Ensure audio is ready before doing anything
        if (!isAudioReady && !isPureChatGreeting(trimmed)) {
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
            const response = await fetch(resolveApiUrl('/api/agent'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    prompt: trimmed,
                    currentCode: currentCodeRef.current,
                    currentState: stateRef.current,
                    generationMode: 'preview',
                    frequencyData: frequencyDataRef.current  // Send frequency analysis to AI
                }),
            });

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
                if (data.thought) {
                    setMessages(prev => [...prev, `AI Thought: ${data.thought}`]);
                }
                setMessages(prev => [...prev, `System: Voice Lab updated - Preset "${data.command?.voiceStyle || 'custom'}" applied`]);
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
                if (data.thought) {
                    setMessages(prev => [...prev, `AI Thought: ${data.thought}`]);
                }

                let nextState = applyAgentTrackUpdate(createBaseState(stateRef.current), data);
                if (data.ssnn) {
                    nextState = {
                        ...nextState,
                        ssnn: {
                            ...(nextState.ssnn || {}),
                            ...data.ssnn
                        }
                    };
                }
                nextState = applyAgentStatePatch(nextState, data.statePatch);
                console.log('[useSonicSocket] Updated state from tracks:', nextState);
                setState(nextState);
                setCurrentCode(buildStrudelCode(nextState));
                if (data.variationAvailable === true) {
                    void requestVariation(trimmed, { bpm: data.bpm, tracks: data.tracks, thought: data.thought }, nextState);
                }

                // Check if this was a YouTube analysis
                if (data.youtube) {
                    setMessages(prev => [...prev, 
                        `🎵 YouTube Analysis: "${data.youtube.title}" by ${data.youtube.artist}`,
                        `   BPM: ${data.youtube.bpm} | Key: ${data.youtube.key} ${data.youtube.mode}`,
                        `System: Generated Strudel patterns from audio analysis!`
                    ]);
                } else {
                    setMessages(prev => [...prev, data.statePatch ? `System: Controls updated successfully` : `System: Tracks updated successfully`]);
                }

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
    }, [ensureAudioReady, isAudioReady, createBaseState, normalizeLocalPattern, applyAgentTrackUpdate, applyAgentStatePatch, discardVariation, requestVariation]);

    const startSession = useCallback(async () => {
        try {
            if (isAudioReady) {
                const { getAudioContext } = await import('@strudel/webaudio');
                const context: AudioContext = getAudioContext();
                if (context.state === 'suspended') await context.resume();
            } else {
                await ensureAudioReady();
            }
            lastAppliedRef.current = '';
            setPlaybackRetry((attempt) => attempt + 1);
        } catch (error) {
            setPlaybackStatus('error');
            setPlaybackError(error instanceof Error ? error.message : 'Audio could not be started.');
        }
    }, [ensureAudioReady, isAudioReady]);

    const togglePlayback = useCallback(() => {
        if (!isAudioReady || playbackStatus === 'error' || playbackStatus === 'locked') {
            void startSession();
            return;
        }
        setState(prev => prev ? { ...prev, isPlaying: !prev.isPlaying } : null);
    }, [isAudioReady, playbackStatus, startSession]);

    const toggleMute = useCallback((trackId: InstrumentType) => {
        setState(prev => {
            if (!prev) return null;
            const track = prev.tracks[trackId];

            // When manually muting/unmuting, clear all solo states
            const newTracks = { ...prev.tracks };
            Object.keys(newTracks).forEach((key) => {
                const id = key as InstrumentType;
                newTracks[id] = { ...newTracks[id], solo: false };
            });
            newTracks[trackId] = { ...newTracks[trackId], muted: !track.muted };

            return { ...prev, tracks: newTracks };
        });
    }, []);

    const toggleSolo = useCallback((trackId: InstrumentType) => {
        setState(prev => {
            if (!prev) return null;
            const track = prev.tracks[trackId];
            const wasSolo = track.solo;

            // Toggle solo state and update mute accordingly
            const newTracks = { ...prev.tracks };
            Object.keys(newTracks).forEach((key) => {
                const id = key as InstrumentType;
                if (wasSolo) {
                    // Un-solo: restore all tracks to unmuted
                    newTracks[id] = { ...newTracks[id], solo: false, muted: false };
                } else {
                    // Solo: mute all except target, mark target as solo
                    newTracks[id] = {
                        ...newTracks[id],
                        solo: id === trackId,
                        muted: id !== trackId
                    };
                }
            });
            return { ...prev, tracks: newTracks };
        });
    }, []);

    const setVolume = useCallback((trackId: InstrumentType, val: number) => {
        setState(prev => {
            if (!prev) return null;
            return {
                ...prev,
                tracks: {
                    ...prev.tracks,
                    [trackId]: { ...prev.tracks[trackId], volume: val }
                }
            };
        });
    }, []);

    const setTrackFx = useCallback((trackId: InstrumentType, fxType: keyof NonNullable<SonicSessionState['tracks'][InstrumentType]['fx']>, val: number) => {
        console.log(`[useSonicSocket] setTrackFx: ${trackId} ${fxType} = ${val}`);
        setState(prev => {
            if (!prev) return null;
            const track = prev.tracks[trackId];
            const currentFx = track.fx || { lpf: 0, reverb: 0, delay: 0, speed: 0.5, pitch: 0.5 };

            return {
                ...prev,
                tracks: {
                    ...prev.tracks,
                    [trackId]: {
                        ...track,
                        fx: { ...currentFx, [fxType]: val }
                    }
                }
            };
        });
    }, []);

    const setBpm = useCallback((bpm: number) => {
        setState(prev => {
            if (!prev) return null;
            return { ...prev, bpm };
        });
    }, []);

    const setTrackPattern = useCallback((trackId: InstrumentType, pattern: string) => {
        discardVariation();
        // UI-triggered pattern changes should be treated as a user gesture: ensure audio is initialized so
        // actions like Synplant "Quick Build-Ups / Drops" actually make sound even if the user started in DJ mode.
        if (!isAudioReady) {
            ensureAudioReady().catch((err) => {
                console.warn('[SonicSocket] Audio init failed (setTrackPattern):', err);
            });
        }

        setState(prev => {
            const base = createBaseState(prev);
            const next: SonicSessionState = {
                ...base,
                tracks: { ...base.tracks },
                isPlaying: true,
            };

            next.tracks[trackId] = {
                ...next.tracks[trackId],
                pattern: normalizeLocalPattern(trackId, pattern),
                muted: false,
                solo: false,
            };

            return next;
        });
    }, [createBaseState, discardVariation, ensureAudioReady, isAudioReady, normalizeLocalPattern]);

    const setSsnnState = useCallback((ssnnState: Partial<SSNNState>) => {
        setState(prev => {
            if (!prev) return null;
            return {
                ...prev,
                ssnn: {
                    ...(prev.ssnn || {}),
                    ...ssnnState
                }
            } as SonicSessionState;
        });
    }, []);

    return {
        state,
        isConnected,
        messages,
        sendCommand,
        startSession,
        togglePlayback,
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
        setSsnnState,
    };
}

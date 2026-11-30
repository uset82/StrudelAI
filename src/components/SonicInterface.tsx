'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSonicSocket } from '@/hooks/useSonicSocket';
import { useArrangementDraft } from '@/hooks/useArrangementDraft';
import { useSsnnPresetDraft } from '@/hooks/useSsnnPresetDraft';
import { useVoicePresetDraft } from '@/hooks/useVoicePresetDraft';
import { Mic, MicOff, Play, Square, Code, Layers, LayoutGrid, Sprout, Disc3, ChevronLeft, ChevronRight, GripVertical, Send, Brain, Sparkles, X } from 'lucide-react';
import { SpectrumAnalyzer } from './SpectrumAnalyzer';
import { StrudelCodeView } from './StrudelCodeView';
import { StudioDraftPanel } from './StudioDraftPanel';
import { StudioPairingPanel } from './StudioPairingPanel';
import { MixerDraftPanel } from './MixerDraftPanel';
import { DJMixerView } from './DJMixerView';
import type { DJSetProposal } from './DJSetDraftPanel';
import type { createDjBrowserSession, DjReview } from '@/lib/studio/browser-dj-session';
import { readStudioMixerLevels } from '@/lib/audio/studioMeter';
import { buildStudioDjSetPlan, listStudioDjTracks } from '@/lib/studio/djSetPlan';
import { DEFAULT_DJ_SET, parseDjLocalAction, type DjLocalActions } from '@/lib/studio/djChat';
import { normalizeStudioScale, parseStudioScaleRequest } from '@/lib/studio/mixerPlan';
import { STUDIO_VIEWS, studioViewFragment, studioViewMode, studioViewSchema, viewForMode, viewFromFragment, type ViewMode } from '@/lib/studio/viewLink';
import { describeDjDownloadCatalog, isDjDownloadCatalogRequest } from '@/lib/dj/downloadCatalog';
import { SynplantGarden } from './SynplantGarden';
import { GardenPatchPanel } from './GardenPatchPanel';
import { SSNNSynthesizer } from './SSNNSynthesizer';
import { SsnnPresetDraftPanel } from './SsnnPresetDraftPanel';
import { listStudioSsnnPresets } from '@/lib/studio/ssnnPlan';
import { VoiceSynthesizer } from './VoiceSynthesizer';
import { VoicePresetDraftPanel } from './VoicePresetDraftPanel';
import { listStudioVoicePresets } from '@/lib/studio/voicePlan';
import { StrudelLogo } from './StrudelLogo';
import { ThinkingOrb, OrbState } from './ui/ThinkingOrb';
import { BorderBeam } from './ui/BorderBeam';
import { MainFrontUI } from './MainFrontUI';
import { evalStrudelCode, buildArrangementCode, buildStrudelCode, setTempoBpm } from '@/lib/strudel/engine';
import { TrackStrip } from './TrackStrip';
import { ArrangementView, createDefaultArrangement } from './ArrangementView';
import { ArrangementDraftPanel } from './ArrangementDraftPanel';

const RIGHT_PANEL_DEFAULT_WIDTH = 520;
const RIGHT_PANEL_MAX_WIDTH = 900;
const RIGHT_PANEL_MIN_WIDTH = 320;
const RIGHT_PANEL_COLLAPSED_WIDTH = 44;
const SPLITTER_WIDTH = 14;
const UI_STORAGE_KEYS = {
    rightPanelWidth: 'aether:rightPanelWidth',
    rightPanelCollapsed: 'aether:rightPanelCollapsed',
} as const;

const VIEW_MODE_META: Record<ViewMode, {
    label: string;
    title: string;
    subtitle: string;
    Icon: React.ComponentType<{ className?: string }>;
}> = {
    hub: {
        label: 'Hub',
        title: 'Studio Hub',
        subtitle: 'Overview & launchers',
        Icon: Sparkles,
    },
    simple: {
        label: 'Code',
        title: 'Strudel Engine',
        subtitle: 'Live pattern workspace',
        Icon: LayoutGrid,
    },
    arrangement: {
        label: 'Arrange',
        title: 'Arrangement',
        subtitle: 'Timeline and clips',
        Icon: Layers,
    },
    garden: {
        label: 'Garden',
        title: 'Synplant Garden',
        subtitle: 'Pattern shaping',
        Icon: Sprout,
    },
    djmixer: {
        label: 'DJ',
        title: 'DJ Mixer',
        subtitle: 'Decks and performance',
        Icon: Disc3,
    },
    ssnn: {
        label: 'SSNN',
        title: 'Neural Network',
        subtitle: 'LIF Synth Engine',
        Icon: Brain,
    },
    voice: {
        label: 'Voice',
        title: 'Voice Lab',
        subtitle: 'Synthesizer & transformation',
        Icon: Mic,
    },
};

function clampNumber(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

type ChatMessage = {
    role: 'user' | 'assistant' | 'system' | 'error';
    label: string;
    body: string;
};

function toChatMessage(raw: string): ChatMessage | null {
    const text = raw.trim();
    if (!text) return null;

    if (text.startsWith('You:')) {
        return { role: 'user', label: 'You', body: text.replace(/^You:\s*/, '') };
    }

    if (text.startsWith('AI Thought:')) {
        return { role: 'assistant', label: 'Aether thought', body: text.replace(/^AI Thought:\s*/, '') };
    }

    if (text.startsWith('AI:')) {
        return { role: 'assistant', label: 'Aether', body: text.replace(/^AI:\s*/, '') };
    }

    if (/^(Error:|Syntax error:|Error persists:)/.test(text)) {
        return { role: 'error', label: 'Error', body: text.replace(/^(Error:|Syntax error:|Error persists:)\s*/, '') };
    }

    if (text.startsWith('Fixed code:')) {
        return { role: 'assistant', label: 'Aether fix', body: text.replace(/^Fixed code:\s*/, '') };
    }

    if (text.startsWith('System:')) {
        const body = text.replace(/^System:\s*/, '');
        if (/^(Reconnecting|Connected|Disconnected|WebSocket unavailable|Engine applied)/.test(body)) {
            return null;
        }
        return { role: 'system', label: 'Status', body };
    }

    return { role: 'system', label: 'Status', body: text };
}

type BrowserRecognitionEvent = {
    results: Array<Array<{ transcript: string }>>;
};

type BrowserRecognitionErrorEvent = {
    error: string;
};

type BrowserSpeechRecognition = {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    start: () => void;
    stop: () => void;
    onstart: (() => void) | null;
    onresult: ((event: BrowserRecognitionEvent) => void) | null;
    onerror: ((event: BrowserRecognitionErrorEvent) => void) | null;
    onend: (() => void) | null;
};

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type SpeechWindow = Window &
    typeof globalThis & {
        webkitSpeechRecognition?: SpeechRecognitionConstructor;
        SpeechRecognition?: SpeechRecognitionConstructor;
    };

type AudioWindow = Window &
    typeof globalThis & {
        webkitAudioContext?: typeof AudioContext;
    };

export default function SonicInterface() {
    const ssnn = useSsnnPresetDraft();
    const { stop: stopSsnn, preview: previewSsnn } = ssnn;
    const voice = useVoicePresetDraft();
    const stageVoice = voice.stage;
    const [voiceTextSuggestion, setVoiceTextSuggestion] = useState<{ text: string } | null>(null);
    const {
        state,
        studioProject,
        transitionProposal,
        studioFeedback,
        studioAuditioning,
        openStudioDraft,
        setStudioDraftSource,
        controlStudioDraft,
        importStudioDraft,
        stagePairedDraft,
        mixer,
        isConnected,
        messages,
        sendCommand: sendMusicCommand,
        logLocalExchange,
        stageGardenPatch,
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
        variation,
        auditionVariation,
        keepVariation,
        discardVariation,
        revertVariation,
        setCurrentCode,
        toggleMute,
        toggleSolo: toggleSoloTrack,
        setVolume,
        setTrackFx,
        setBpm,
        setTrackPattern,
    } = useSonicSocket({ readSsnn: ssnn.readState, receiveSsnn: ssnn.applyIncoming });

    const [isRecording, setIsRecording] = useState(false);
    const [, setTranscript] = useState('');
    const [speechError, setSpeechError] = useState<string | null>(() => {
        if (typeof window === 'undefined') return null;
        const speechWindow = window as SpeechWindow;
        const supported = Boolean(speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition);
        return supported ? null : 'Web Speech API not supported. Please use Chrome or Edge.';
    });
    const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
    const isRecordingRef = useRef(false);
    const logRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);

    // View mode: 'hub' (Front UI), 'simple' (tracks), 'arrangement' (Ableton-style), 'garden' (Synplant), 'djmixer', 'ssnn', or 'voice'
    const [viewMode, displayView] = useState<ViewMode>(() =>
        studioViewMode(typeof window !== 'undefined' ? viewFromFragment(window.location.hash) ?? 'hub' : 'hub'));
    const [isMobileAssistantOpen, setIsMobileAssistantOpen] = useState(false);
    const setViewMode = useCallback((mode: ViewMode) => {
        const fragment = studioViewFragment(viewForMode(mode));
        if (window.location.hash !== fragment) window.location.hash = fragment;
        displayView(mode);
        setIsMobileAssistantOpen(false);
    }, []);
    useEffect(() => {
        const followLink = () => {
            const hash = window.location.hash;
            const view = hash === '' ? 'hub' : viewFromFragment(hash);
            if (!view) return;
            displayView(studioViewMode(view));
            setIsMobileAssistantOpen(false);
        };
        window.addEventListener('hashchange', followLink);
        return () => window.removeEventListener('hashchange', followLink);
    }, []);
    const stageMixer = mixer.stage;
    const [djSetProposal, setDjSetProposal] = useState<DJSetProposal | null>(null);
    const djActions = useRef<DjLocalActions>(null);
    const djEvents = useRef<ReturnType<typeof createDjBrowserSession> | null>(null);
    const endDj = useCallback((reason: Parameters<NonNullable<typeof djEvents.current>['end']>[0]) => djEvents.current?.end(reason), []);
    const reviewDj = useCallback((review: DjReview) => {
        if (review.signal.aborted) return;
        const entry = { ...review, settle(loaded: boolean) {
            review.settle(loaded);
            setDjSetProposal(prev => prev?.review !== entry ? prev : loaded ? { id: review.id, plan: review.plan } : null);
        } };
        setDjSetProposal({ id: review.id, plan: review.plan, review: entry });
        review.signal.addEventListener('abort', () => setDjSetProposal(prev => prev?.review === entry ? null : prev), { once: true });
    }, []);
    const djNotice = useCallback((message: string) => logLocalExchange(null, message), [logLocalExchange]);
    useEffect(() => { if (transitionProposal) setViewMode('djmixer'); }, [transitionProposal, setViewMode]);
    const studioDraftProps = {
        project: studioProject, feedback: studioFeedback, auditioning: studioAuditioning,
        onOpen: openStudioDraft, onEdit: setStudioDraftSource, onAction: controlStudioDraft, onImport: importStudioDraft,
    };
    const {
        arrangement, updateArrangement: handleArrangementUpdate, controls: arrangementDraftControls,
        snapshot: arrangementSnapshot, stagePairedArrangement, stageFromChat,
    } = useArrangementDraft(createDefaultArrangement);
    const sendCommand = useCallback((text: string) => {
        const prompt = text.trim();
        if (/^\/view(?:\s|$)/i.test(prompt)) {
            const view = studioViewSchema.safeParse(prompt.slice(5).trim().toLowerCase());
            if (view.success) {
                const mode = studioViewMode(view.data);
                setViewMode(mode);
                logLocalExchange('/view ' + view.data, `Opened ${VIEW_MODE_META[mode].label}.`);
            } else {
                logLocalExchange('/view', `Choose a workspace: ${STUDIO_VIEWS.join(', ')}. For example: /view arrange.`);
            }
            return;
        }
        const scaleRequest = parseStudioScaleRequest(prompt);
        if (scaleRequest !== null) {
            const scale = normalizeStudioScale(scaleRequest);
            const staged = scale ? stageMixer({ operations: [{ type: 'set_scale', scale }] }, true) : undefined;
            const reply = !staged ? 'Use a root and a supported scale, for example /scale D dorian.' : staged.ok
                ? `Scale draft ready: ${scale}. Review it in Hub or Code. Playback and track code have not changed.` : staged.message;
            logLocalExchange(prompt.slice(0, 256), reply);
            return;
        }
        if (/^\/mix(?:\s|$)/i.test(prompt)) {
            const json = prompt.slice('/mix'.length).trim();
            let reply: string;
            try {
                if (json.length > 4096) throw new Error('Mixer plan too large');
                const result = stageMixer(JSON.parse(json) as unknown, true);
                reply = result.ok ? `Prepared a mixer draft with ${result.changes} changes. Review it in Hub or Code. Nothing has changed or played.` : result.message;
            } catch { reply = 'Use /mix {"operations":[{"type":"set_tempo","bpm":96}]} to prepare a mixer draft.'; }
            logLocalExchange(prompt.slice(0, 4100), reply);
            return;
        }
        if (isDjDownloadCatalogRequest(prompt)) {
            const names = describeDjDownloadCatalog().tracks.map(({ title, artist }) => `“${title}” by ${artist}`).join('; ');
            logLocalExchange(prompt, `Try ${names}. Open DJ → Find downloadable music for the download and license links. Download on the artist’s site, then import the saved file into a deck.`);
            return;
        }
        if (/^\/dj(?:\s|$)/i.test(prompt)) {
            const json = prompt.slice('/dj'.length).trim();
            const action = parseDjLocalAction(json);
            let reply: string;
            if (/^list$/i.test(json)) {
                reply = `Bundled CC0 recordings: ${listStudioDjTracks().map(({ id, title, bpm }) => `${title} (${bpm} BPM; ${id})`).join('; ')}. Use /dj load demo to review the two-deck set.`;
            } else if (action) {
                if (viewMode !== 'djmixer') {
                    setViewMode('djmixer');
                    reply = 'DJ opened. Repeat your command here to use these decks.';
                } else reply = djActions.current?.run(action) ?? 'DJ is opening. Try again.';
            } else {
                try {
                    if (json.length > 4096) throw new Error('Plan too large');
                    const input: unknown = /^(?:load|prepare) (?:demo|a\/b)$/i.test(json) ? DEFAULT_DJ_SET : JSON.parse(json);
                    const plan = input && typeof input === 'object' && !Array.isArray(input) ? { version: 1, ...input } : input;
                    const validated = buildStudioDjSetPlan(plan);
                    if (validated.ok) {
                        setDjSetProposal({ id: crypto.randomUUID(), plan: validated.plan });
                        reply = `Prepared ${validated.tracks.A.title} on A and ${validated.tracks.B.title} on B in DJ → DJ set drafts. Nothing has been loaded or played.`;
                    } else reply = validated.message;
                } catch {
                    reply = 'Use /dj list for bundled tracks, /dj downloads for artist downloads, or put a DJ set JSON plan after /dj to prepare it for review.';
                }
            }
            logLocalExchange(prompt.slice(0, 4100), reply);
            return;
        }
        if (/^\/voice(?:\s|$)/i.test(prompt)) {
            const json = prompt.slice('/voice'.length).trim();
            let reply: string;
            if (/^list$/i.test(json)) {
                reply = `Voice effect presets: ${listStudioVoicePresets().map(({ id }) => id).join(', ')}.`;
            } else {
                try {
                    if (json.length > 2048) throw new Error('Plan too large');
                    const result = stageVoice(JSON.parse(json) as unknown, true);
                    reply = result.ok ? `Prepared ${result.preset.label} in Voice → Voice effect drafts. Nothing has been applied or played.` : result.message;
                } catch {
                    reply = 'Use /voice list to see presets, or /voice {"presetId":"old_telephone"} to prepare one for review.';
                }
            }
            logLocalExchange(prompt.slice(0, 2055), reply);
            return;
        }
        if (/^\/ssnn(?:\s|$)/i.test(prompt)) {
            const json = prompt.slice('/ssnn'.length).trim();
            let reply: string;
            if (/^list$/i.test(json)) {
                reply = `Factory presets: ${listStudioSsnnPresets().map(({ id, name }) => `${id} · ${name}`).join('; ')}. Use /ssnn {"presetId":2} to prepare one for review.`;
            } else {
                try {
                    if (json.length > 2048) throw new Error('Plan too large');
                    const result = previewSsnn(JSON.parse(json) as unknown, true);
                    reply = result.ok ? `Prepared ${result.preset.name} in SSNN → SSNN preset drafts. No settings or listening permissions have changed.` : result.message;
                } catch {
                    reply = 'Use /ssnn list to see factory presets, or /ssnn {"presetId":2} to prepare one without starting SSNN.';
                }
            }
            logLocalExchange(prompt.slice(0, 2055), reply);
            return;
        }
        if (/^(?:stop|disable|deactivate|turn off)\s+(?:the\s+)?ssnn[.!]?$/i.test(prompt)) {
            stopSsnn();
            logLocalExchange(prompt, 'SSNN is stopped. The studio transport is unchanged.');
            return;
        }
        if (/^(?:start|run|enable|activate|turn on)\s+(?:the\s+)?(?:ssnn|spec\s*listen)[.!]?$/i.test(prompt)) {
            logLocalExchange(prompt, 'Open SSNN and use Run SSNN or the separate listening controls. Chat does not start SSNN or enable listening.');
            return;
        }
        if (/^\/arrange(?:\s|$)/i.test(prompt)) {
            logLocalExchange(prompt.slice(0, 4105), stageFromChat(prompt.slice('/arrange'.length).trim()));
            return;
        }
        if (/^\/garden(?:\s|$)/i.test(prompt)) {
            const json = prompt.slice('/garden'.length).trim();
            let reply: string;
            try {
                if (json.length > 2048) throw new Error('Patch is too large');
                const input: unknown = JSON.parse(json);
                const plan = input && typeof input === 'object' && !Array.isArray(input) ? { version: 1, ...input } : input;
                const patch = stageGardenPatch(plan);
                reply = patch.ok ? `Prepared the ${patch.plan.trackId} patch “${patch.plan.seed}” in Garden → Patches and Track drafts. Playback is unchanged.` : patch.message;
            } catch {
                reply = 'After /garden, paste the patch settings as JSON, for example: {"trackId":"bass","seed":"subsoil","depth":"gentle","branch":0}.';
            }
            logLocalExchange(prompt.slice(0, 2056), reply);
            return;
        }
        return sendMusicCommand(text);
    }, [logLocalExchange, sendMusicCommand, stageFromChat, stageGardenPatch, previewSsnn, stopSsnn, stageVoice, stageMixer, viewMode, setViewMode]);
    const [isHelpOpen, setIsHelpOpen] = useState(false);
    const [isCompactViewport, setIsCompactViewport] = useState(false);
    const lastLiveCodeRef = useRef<string | null>(null);
    const strudelAudioRef = useRef<AudioContext | null>(null);

    const resumeStrudelAudio = useCallback(() => {
        const existing = strudelAudioRef.current;
        if (existing) {
            if (existing.state === 'suspended') {
                existing.resume().catch(() => {});
            }
            return;
        }

        import('@strudel/webaudio').then(({ getAudioContext }) => {
            const ctx = getAudioContext();
            if (!ctx) return;
            strudelAudioRef.current = ctx;
            if (ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }
        }).catch((err) => {
            console.warn('[SonicInterface] Strudel audio resume failed:', err);
        });
    }, []);

    const clampRightPanelWidth = useCallback((width: number) => {
        if (typeof window === 'undefined') return clampNumber(width, RIGHT_PANEL_MIN_WIDTH, RIGHT_PANEL_MAX_WIDTH);

        const minForViewport = Math.min(
            RIGHT_PANEL_MIN_WIDTH,
            Math.max(240, Math.round(window.innerWidth * 0.28))
        );
        const maxForViewport = Math.min(
            RIGHT_PANEL_MAX_WIDTH,
            Math.max(minForViewport, window.innerWidth - 420 - SPLITTER_WIDTH)
        );

        return clampNumber(width, minForViewport, maxForViewport);
    }, []);

    const [rightPanelWidth, setRightPanelWidth] = useState<number>(() => {
        if (typeof window === 'undefined') return RIGHT_PANEL_DEFAULT_WIDTH;
        const stored = window.localStorage.getItem(UI_STORAGE_KEYS.rightPanelWidth);
        const storedValue = stored ? Number(stored) : Number.NaN;
        const defaultForViewport = Math.round(Math.min(RIGHT_PANEL_DEFAULT_WIDTH, window.innerWidth * 0.46));
        const raw = Number.isFinite(storedValue) ? storedValue : defaultForViewport;
        return clampRightPanelWidth(raw);
    });
    const [isRightPanelCollapsed, setIsRightPanelCollapsed] = useState<boolean>(() => {
        if (typeof window === 'undefined') return false;
        return window.localStorage.getItem(UI_STORAGE_KEYS.rightPanelCollapsed) === '1';
    });
    const rightPanelResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
    const [isResizingRightPanel, setIsResizingRightPanel] = useState(false);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        window.localStorage.setItem(UI_STORAGE_KEYS.rightPanelWidth, String(Math.round(rightPanelWidth)));
    }, [rightPanelWidth]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        window.localStorage.setItem(UI_STORAGE_KEYS.rightPanelCollapsed, isRightPanelCollapsed ? '1' : '0');
    }, [isRightPanelCollapsed]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const media = window.matchMedia('(max-width: 1023px)');
        const update = () => setIsCompactViewport(media.matches);

        update();
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handleResize = () => {
            if (isRightPanelCollapsed) return;
            setRightPanelWidth((current) => clampRightPanelWidth(current));
        };
        handleResize();
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [clampRightPanelWidth, isRightPanelCollapsed]);

    useEffect(() => {
        if (!isResizingRightPanel) return;
        const previousCursor = document.body.style.cursor;
        const previousUserSelect = document.body.style.userSelect;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        return () => {
            document.body.style.cursor = previousCursor;
            document.body.style.userSelect = previousUserSelect;
        };
    }, [isResizingRightPanel]);

    // Compatibility with the natural-language voice endpoint. Treat its payload
    // as a proposal, never as permission to play ambience, speak, or use a file.
    useEffect(() => {
        const handleVoiceCommand = (event: Event) => {
            const command = (event as CustomEvent<unknown>).detail;
            if (!command || typeof command !== 'object') return;
            const { voiceStyle, effects, text } = command as Record<string, unknown>;
            const fields = effects && typeof effects === 'object' ? effects as Record<string, unknown> : {};
            const overrides = Object.fromEntries(['pitch', 'speed', 'lowCut', 'highCut', 'distortion', 'reverb', 'delay', 'gain']
                .filter(key => Object.hasOwn(fields, key)).map(key => [key, fields[key]]));
            stageVoice({ presetId: voiceStyle, ...(Object.keys(overrides).length ? { overrides } : {}) }, true);
            if (typeof text === 'string' && text.trim()) setVoiceTextSuggestion({ text: text.slice(0, 2000) });
        };
        window.addEventListener('aether:voice_command', handleVoiceCommand);
        return () => {
            window.removeEventListener('aether:voice_command', handleVoiceCommand);
        };
    }, [stageVoice]);

    // SSNN is a local, foreground instrument. Returning does not re-arm it.
    useEffect(() => {
        if (viewMode !== 'ssnn') stopSsnn();
    }, [viewMode, stopSsnn]);

    // Timeline-only edits do not touch the shared audio tempo or transport.
    useEffect(() => {
        if (viewMode === 'arrangement' && isAudioReady) setTempoBpm(arrangement.bpm);
    }, [arrangement.bpm, viewMode, isAudioReady]);

    // Sync arrangement playback with audio
    useEffect(() => {
        if (viewMode !== 'arrangement' || !isAudioReady) return;

        if (arrangement.isPlaying) {
            if (!lastLiveCodeRef.current) {
                const fallback = state ? buildStrudelCode(state) : currentCode;
                lastLiveCodeRef.current = currentCode && !currentCode.startsWith('//') ? currentCode : fallback;
            }
            const code = buildArrangementCode(arrangement);
            setCurrentCode(code);
            evalStrudelCode(code);
            return;
        }

        // When paused in arrangement view, restore whatever was playing before we entered arrangement playback.
        if (lastLiveCodeRef.current) {
            const restore = lastLiveCodeRef.current;
            lastLiveCodeRef.current = null;
            setCurrentCode(restore);
            evalStrudelCode(restore);
        }
    }, [arrangement, viewMode, isAudioReady, currentCode, state, setCurrentCode]);

    const handleRunCode = useCallback((code: string) => {
        discardVariation();
        console.log('[SonicInterface] Running code manually:', code);
        return evalStrudelCode(code);
    }, [discardVariation]);

    // Simple Web Speech API wrapper
    useEffect(() => {
        if (typeof window === 'undefined') return;

        const speechWindow = window as SpeechWindow;
        const SpeechRecognitionCtor = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
        if (!SpeechRecognitionCtor) {
            console.error('Web Speech API not supported in this browser');
            return;
        }

        const recognition = new SpeechRecognitionCtor();
        recognition.continuous = false;  // Single utterance mode - waits for pause
        recognition.interimResults = true;  // Show interim results while speaking
        recognition.lang = 'en-US';

        recognition.onstart = () => {
            console.log('[Speech] Recognition started');
            setSpeechError(null);
        };

        recognition.onresult = (event: BrowserRecognitionEvent) => {
            console.log('[Speech] Result received:', event);
            // Get the latest result (last in the array)
            const lastResultIndex = event.results.length - 1;
            const result = event.results[lastResultIndex];
            const transcript = result?.[0]?.transcript ?? '';
            const isFinal = (result as unknown as { isFinal?: boolean })?.isFinal ?? true;

            console.log('[Speech] Transcript:', transcript, 'isFinal:', isFinal);
            setTranscript(transcript);

            // Fill the input field with the transcript - user will press Enter to send
            if (inputRef.current) {
                inputRef.current.value = transcript;
            }

            // When final, stop recording but don't send - user reviews and sends manually
            if (isFinal) {
                console.log('[Speech] Final transcript, filling input:', transcript);
                setIsRecording(false);
                isRecordingRef.current = false;
                // Focus the input so user can edit or press Enter to send
                inputRef.current?.focus();
            }
        };

        recognition.onerror = (event: BrowserRecognitionErrorEvent) => {
            console.warn('[Speech] Error:', event.error);
            if (event.error === 'network') {
                setSpeechError('Speech service unreachable. Check your internet connection and try again.');
                isRecordingRef.current = false;
                setIsRecording(false);
                try {
                    recognition.stop();
                } catch (e) {
                    console.warn('[Speech] Failed to stop after network error:', e);
                }
            } else if (event.error === 'no-speech') {
                setSpeechError('No speech detected. Still listening...');
            } else if (event.error === 'audio-capture') {
                setSpeechError('Microphone not found. Plug in or enable a microphone.');
                setIsRecording(false);
                isRecordingRef.current = false;
            } else if (event.error === 'not-allowed') {
                setSpeechError('Microphone access denied. Please allow microphone access.');
                setIsRecording(false);
                isRecordingRef.current = false;
            } else {
                setSpeechError('Speech recognition encountered a problem. Please retry.');
                setIsRecording(false);
                isRecordingRef.current = false;
                try {
                    recognition.stop();
                } catch (e) {
                    console.warn('[Speech] Failed to stop after generic error:', e);
                }
            }
        };

        recognition.onend = () => {
            console.log('[Speech] Recognition ended');
            // In single utterance mode, recognition ends after user stops speaking
            // Don't auto-restart - user can click mic again for another command
            setIsRecording(false);
            isRecordingRef.current = false;
        };

        recognitionRef.current = recognition;

        return () => {
            try {
                recognition.stop();
            } catch {
                // ignore
            }
            recognitionRef.current = null;
        };
    }, [sendCommand]);

    const chatMessages = useMemo(
        () => messages.map(toChatMessage).filter((message): message is ChatMessage => Boolean(message)).slice(-40),
        [messages]
    );

    // Always keep chat scrolled to the latest message
    useEffect(() => {
        queueMicrotask(() => {
            const el = logRef.current;
            if (!el) return;
            el.scrollTop = el.scrollHeight;
        });
    }, [chatMessages.length, isThinking]);

    // Auto-focus input when audio becomes ready
    useEffect(() => {
        if (isAudioReady && inputRef.current) {
            console.log('[SonicInterface] Audio ready, focusing input');
            setTimeout(() => {
                inputRef.current?.focus();
            }, 100);
        }
    }, [isAudioReady]);

    useEffect(() => {
        const recognition = recognitionRef.current;
        if (!recognition) return;

        if (isRecording) {
            isRecordingRef.current = true;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                queueMicrotask(() => {
                    setSpeechError('You appear to be offline. Speech recognition needs an internet connection.');
                    setIsRecording(false);
                });
                return;
            }
            try {
                recognition.start();
                console.log('[Speech] Called start()');
            } catch {
                console.warn('[Speech] Failed to start');
                queueMicrotask(() => {
                    setSpeechError('Unable to access the microphone. Check permissions and try again.');
                    setIsRecording(false);
                });
            }
        } else {
            isRecordingRef.current = false;
            try {
                recognition.stop();
            } catch {
                console.warn('[Speech] Failed to stop');
            }
        }
    }, [isRecording]);

    const toggleRecording = useCallback(async () => {
        setSpeechError(null);
        if (!isRecording) {
            try {
                await navigator.mediaDevices.getUserMedia({ audio: true });
                setIsRecording(true);
            } catch {
                console.warn('[Speech] Mic permission denied or unavailable');
                setSpeechError('Microphone permission is required to listen. Please allow mic access.');
                setIsRecording(false);
            }
            return;
        }
        setIsRecording(false);
    }, [isRecording]);

    const testAudio = useCallback(() => {
        resumeStrudelAudio();
        const audioWindow = window as AudioWindow;
        const Ctx = audioWindow.AudioContext || audioWindow.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        osc.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.2);
        console.log('Test beep played');
    }, [resumeStrudelAudio]);

    const handleInitClick = useCallback(() => {
        resumeStrudelAudio();
        startSession();
    }, [resumeStrudelAudio, startSession]);

    const startResizeRightPanel = useCallback((clientX: number) => {
        if (isRightPanelCollapsed) setIsRightPanelCollapsed(false);
        rightPanelResizeRef.current = { startX: clientX, startWidth: rightPanelWidth };
        setIsResizingRightPanel(true);
    }, [isRightPanelCollapsed, rightPanelWidth]);

    const updateResizeRightPanelFromClientX = useCallback((clientX: number) => {
        if (!rightPanelResizeRef.current) return;
        const dx = clientX - rightPanelResizeRef.current.startX;
        const next = rightPanelResizeRef.current.startWidth - dx;
        setRightPanelWidth(clampRightPanelWidth(next));
    }, [clampRightPanelWidth]);

    const beginResizeRightPanel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (e.detail > 1) return;
        e.preventDefault();
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        startResizeRightPanel(e.clientX);
    }, [startResizeRightPanel]);

    const beginMouseResizeRightPanel = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (e.button !== 0 || e.detail > 1) return;
        e.preventDefault();
        startResizeRightPanel(e.clientX);
    }, [startResizeRightPanel]);

    const updateResizeRightPanel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!isResizingRightPanel) return;
        updateResizeRightPanelFromClientX(e.clientX);
    }, [isResizingRightPanel, updateResizeRightPanelFromClientX]);

    const endResizeRightPanel = useCallback(() => {
        if (!isResizingRightPanel) return;
        setIsResizingRightPanel(false);
        rightPanelResizeRef.current = null;
    }, [isResizingRightPanel]);

    const resetRightPanelWidth = useCallback(() => {
        setIsRightPanelCollapsed(false);
        setRightPanelWidth(clampRightPanelWidth(RIGHT_PANEL_DEFAULT_WIDTH));
    }, [clampRightPanelWidth]);

    useEffect(() => {
        if (!isResizingRightPanel) return;

        const handlePointerMove = (event: PointerEvent) => {
            updateResizeRightPanelFromClientX(event.clientX);
        };
        const handleMouseMove = (event: MouseEvent) => {
            updateResizeRightPanelFromClientX(event.clientX);
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', endResizeRightPanel);
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', endResizeRightPanel);

        return () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', endResizeRightPanel);
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', endResizeRightPanel);
        };
    }, [endResizeRightPanel, isResizingRightPanel, updateResizeRightPanelFromClientX]);

    const activeView = VIEW_MODE_META[viewMode];
    const trackEntries = state?.tracks ? Object.entries(state.tracks) : [];
    const soloActive = trackEntries.some(([, track]) => track.solo);
    const activeTrackCount = trackEntries.filter(([, track]) => Boolean(track.pattern?.trim()) && !track.muted && (!soloActive || track.solo)).length;
    const isPlaying = playbackStatus === 'playing';
    const togglePlayback = () => setLocalTransport(isPlaying || playbackStatus === 'loading' ? 'stop' : 'start');
    const playbackControls = (
        <div data-studio-main-transport={playbackStatus} data-studio-transport-armed={state?.isPlaying === true} className="flex flex-wrap items-center gap-2 text-xs text-slate-300" aria-live="polite">
            {playbackStatus === 'loading' && <span>Preparing audio…</span>}
            {playbackStatus === 'locked' && <span>Start audio to hear this take.</span>}
            {playbackStatus === 'error' && (
                <>
                    <span role="alert">{playbackError}</span>
                    <button type="button" onClick={handleInitClick} className="rounded border border-white/20 px-2 py-1 text-amber-300">Retry audio</button>
                </>
            )}
            {isRefining && <span>Preparing an AI variation…</span>}
            {variation === 'ready' && (
                <button type="button" onClick={auditionVariation} className="rounded border border-amber-400/40 px-2 py-1 text-amber-300">Audition variation</button>
            )}
            {variation === 'auditioning' && (
                <>
                    <span>Auditioning AI variation</span>
                    <button type="button" onClick={keepVariation} className="rounded border border-amber-400/40 px-2 py-1 text-amber-300">Keep</button>
                    <button type="button" onClick={revertVariation} className="rounded border border-white/20 px-2 py-1">Revert</button>
                </>
            )}
        </div>
    );
    const bpm = state?.bpm ?? 0;
    const shouldCollapseRightPanel = isRightPanelCollapsed && !isCompactViewport;
    const showStudioDraftInCode = () => {
        setViewMode('simple');
        setIsMobileAssistantOpen(false);
        requestAnimationFrame(() => document.getElementById('studio-draft-code')?.focus());
    };

    if (viewMode === 'hub') {
        return (
            <div className="flex h-screen w-full flex-col overflow-hidden bg-[#090b10] text-slate-100 selection:bg-cyan-400/20 selection:text-cyan-50">
                {/* Global Top Nav for Hub */}
                <header className="flex min-h-16 shrink-0 items-center justify-between gap-4 border-b border-white/10 bg-[#0e1218] px-4 sm:px-6">
                    <div className="flex items-center gap-3">
                        <StrudelLogo variant="full" isPlaying={isPlaying} size="md" />
                    </div>

                    <nav aria-label="Studio workspaces" className="flex min-w-0 items-center overflow-x-auto studio-scrollbar">
                        <div className="mx-auto flex w-max shrink-0 rounded-lg border border-white/10 bg-[#06080c] p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                            {(Object.entries(VIEW_MODE_META) as Array<[ViewMode, typeof activeView]>).map(([mode, meta]) => {
                                const Icon = meta.Icon;
                                const active = viewMode === mode;
                                return (
                                    <button
                                        key={mode}
                                        type="button"
                                        onClick={() => setViewMode(mode)}
                                        className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-3 text-xs font-medium transition-colors ${
                                            active
                                                ? 'bg-slate-100 text-slate-950 shadow-sm font-bold'
                                                : 'text-slate-500 hover:bg-white/[0.04] hover:text-slate-200'
                                        }`}
                                        aria-pressed={active}
                                    >
                                        <Icon className="h-3.5 w-3.5" />
                                        {meta.label}
                                    </button>
                                );
                            })}
                        </div>
                    </nav>

                    <div className="flex items-center gap-3">
                        <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-400 max-sm:hidden">
                            <span className={`h-2 w-2 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-rose-500'}`} />
                            <span>{isConnected ? 'Socket linked' : 'Socket offline'}</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setViewMode('simple')}
                            className="flex items-center gap-2 rounded-lg bg-cyan-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-300 transition-colors shadow-[0_0_14px_rgba(34,211,238,0.25)]"
                        >
                            <Code className="h-3.5 w-3.5" />
                            <span>Open Studio DAW</span>
                        </button>
                    </div>
                </header>

                {/* Main Front UI Body - 100% full width and responsive */}
                <div className="min-h-0 flex-1 overflow-y-auto">
                    <MainFrontUI
                        state={state}
                        isConnected={isConnected}
                        isAudioReady={isAudioReady}
                        isThinking={isThinking}
                        isPlaying={isPlaying}
                        bpm={bpm || 120}
                        playbackControls={playbackControls}
                        draftEditor={<>
                            <StudioDraftPanel {...studioDraftProps} placement="chat" onShowCode={showStudioDraftInCode} />
                            <MixerDraftPanel {...mixer.controls} />
                        </>}
                        latestReply={chatMessages.findLast((message) => message.role === 'assistant' || message.role === 'error')?.body}
                        onSelectView={setViewMode}
                        onSendCommand={sendCommand}
                        onInitAudio={handleInitClick}
                        onTogglePlayback={togglePlayback}
                        onApplyTemplate={(template) => {
                            sendCommand(template);
                        }}
                    />
                </div>
            </div>
        );
    }

    const renderControlPanelContent = (isMobileSheet: boolean = false) => {
        const orbState: OrbState = isThinking ? 'working' : isPlaying ? 'composing' : 'idle';

        return (
        <>
            <header className="order-1 shrink-0 border-b border-white/10 pb-4 max-lg:w-full max-lg:bg-[#090b10]">
                <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <ThinkingOrb state={orbState} size="sm" showStatusText={false} />
                        <StrudelLogo variant="compact" isPlaying={isPlaying} size={isMobileSheet ? 'sm' : 'md'} />
                    </div>
                    <button
                        type="button"
                        onClick={() => setIsHelpOpen(true)}
                        className="shrink-0 rounded border border-white/10 px-2.5 py-1 text-[11px] font-mono text-slate-400 transition-colors hover:border-amber-400/40 hover:text-amber-300 tactile-interactive"
                    >
                        VOICE GUIDE
                    </button>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-2 max-sm:gap-1.5 font-mono">
                    <div className="rounded-lg border border-white/10 bg-[#12151c] px-3 py-2 max-sm:px-2">
                        <p className="text-[9px] uppercase tracking-wider text-slate-500 font-semibold">System</p>
                        <div className="mt-1 flex items-center gap-2">
                            <span className={`h-2 w-2 rounded-full ${isConnected ? 'bg-emerald-400 shadow-[0_0_6px_#10b981]' : 'bg-rose-500'}`} />
                            <span className="text-xs font-medium text-slate-200">{isConnected ? 'LINKED' : 'OFFLINE'}</span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={togglePlayback}
                        className={`rounded-lg border px-3 py-2 text-left transition-colors max-sm:px-2 tactile-interactive ${isPlaying
                            ? 'border-amber-400/40 bg-amber-400/10 text-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.15)]'
                            : 'border-white/10 bg-[#12151c] text-slate-300 hover:border-amber-400/30 hover:text-amber-200'
                            }`}
                        aria-label={isPlaying ? 'Stop playback' : 'Start playback'}
                    >
                        <p className="text-[9px] uppercase tracking-wider text-slate-500 font-semibold">Transport</p>
                        <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold">
                            {isPlaying ? <Square className="h-3 w-3 fill-current text-amber-400" /> : <Play className="h-3 w-3 fill-current text-emerald-400" />}
                            <span>{isPlaying ? 'PLAYING' : 'IDLE'}</span>
                        </div>
                    </button>
                    <div
                        className="rounded-lg border border-white/10 bg-[#12151c] px-3 py-2 max-sm:px-2 cursor-ns-resize"
                        onWheel={(e) => {
                            if (state?.bpm) {
                                const delta = e.deltaY > 0 ? -5 : 5;
                                setBpm(Math.max(60, Math.min(240, state.bpm + delta)));
                            }
                        }}
                        title="Scroll to change BPM"
                    >
                        <p className="text-[9px] uppercase tracking-wider text-slate-500 font-semibold">Tempo</p>
                        <p className="mt-1 text-xs font-bold tabular-nums text-amber-400">{bpm} BPM</p>
                    </div>
                </div>

                <button
                    type="button"
                    onClick={testAudio}
                    className="mt-2.5 text-[11px] font-mono text-slate-500 transition-colors hover:text-amber-300"
                >
                    &gt; Test system audio output
                </button>
            </header>

            {!isAudioReady && (
                <section className="order-2 shrink-0 border-b border-white/10 py-3 max-lg:w-full max-lg:bg-[#090b10]">
                    <div className="relative rounded-lg border border-amber-500/30 bg-[#131722] p-3.5 max-sm:p-3 overflow-hidden shadow-lg">
                        <BorderBeam size={180} duration={8} colorFrom="#f59e0b" colorTo="#3b82f6" borderWidth={1.5} />
                        <div className="flex items-start gap-3">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300">
                                <Mic className="h-4 w-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100">Initialize Audio Engine</h2>
                                <p className="mt-0.5 text-xs text-slate-400">Unlock local playback. Microphone and SSNN stay off until you use them.</p>
                            </div>
                        </div>
                        <div className="mt-3 grid grid-cols-[1fr_auto] gap-2 max-sm:grid-cols-1 font-mono">
                            <button
                                type="button"
                                onClick={handleInitClick}
                                className="min-h-9 rounded-md bg-amber-400 px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-slate-950 transition-colors hover:bg-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.3)] tactile-interactive"
                            >
                                START AUDIO
                            </button>
                            <button
                                type="button"
                                onClick={testAudio}
                                className="min-h-9 rounded-md border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:text-white tactile-interactive"
                            >
                                TEST
                            </button>
                        </div>
                    </div>
                </section>
            )}

            <section className={`order-4 flex min-h-0 flex-1 flex-col py-3 max-lg:w-full max-lg:bg-[#090b10] ${isMobileSheet ? 'min-h-[280px]' : ''}`}>
                <div className="mb-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5">
                        <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">Studio Assistant & Prompts</h2>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">{chatMessages.length > 0 ? `${chatMessages.length} MSGS` : 'READY'}</span>
                </div>

                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-white/10 bg-[#0c0f15] shadow-inner">
                    <div
                        ref={logRef}
                        className="studio-scrollbar min-h-0 flex-1 overflow-y-auto p-3"
                    >
                        <div className="flex flex-col gap-2.5">
                            {chatMessages.length === 0 && !isThinking && (
                                <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.015] px-3 py-4 text-xs leading-5 text-slate-500 font-mono">
                                    {`// Awaiting music instruction. Type any style, genre, or remix prompt below.`}
                                </div>
                            )}

                            {chatMessages.map((message, i) => {
                                const isUser = message.role === 'user';
                                const isAssistant = message.role === 'assistant';
                                const isError = message.role === 'error';
                                return (
                                    <div
                                        key={`${message.label}-${i}`}
                                        className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                                    >
                                        <div className={`max-w-[90%] rounded-lg border px-3 py-2 text-xs leading-5 ${isUser
                                            ? 'border-amber-400/30 bg-amber-400/10 text-amber-50'
                                            : isAssistant
                                                ? 'border-white/10 bg-[#131722] text-slate-100'
                                                : isError
                                                    ? 'border-rose-400/30 bg-rose-500/10 text-rose-100'
                                                    : 'border-white/8 bg-white/[0.025] text-slate-400'
                                            }`}
                                        >
                                            <div className={`mb-0.5 text-[9px] font-mono font-bold uppercase tracking-wider ${isUser
                                                ? 'text-amber-300'
                                                : isAssistant
                                                    ? 'text-blue-300'
                                                    : isError
                                                        ? 'text-rose-300'
                                                        : 'text-slate-500'
                                                }`}
                                            >
                                                {message.label}
                                            </div>
                                            <div className="whitespace-pre-wrap break-words">{message.body}</div>
                                        </div>
                                    </div>
                                );
                            })}

                            {isThinking && (
                                <div className="flex justify-start">
                                    <div className="max-w-[90%] rounded-lg border border-amber-400/30 bg-[#131722] px-3 py-2 text-xs leading-5 text-slate-100 flex items-center gap-2">
                                        <div className="h-3 w-3 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />
                                        <span className="font-mono text-amber-300">Synthesizing audio patterns...</span>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>

                    <StudioDraftPanel {...studioDraftProps} placement="chat" onShowCode={showStudioDraftInCode} />
                    <div className="shrink-0 border-t border-white/10 p-2.5 bg-[#0a0d13]">
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                const inputEl = document.getElementById(isMobileSheet ? 'mobile-command-input' : 'command-input') as HTMLInputElement;
                                if (inputEl) {
                                    const value = inputEl.value.trim();
                                    if (value) {
                                        sendCommand(value);
                                        inputEl.value = '';
                                    }
                                }
                            }}
                            className="relative flex items-center gap-2 rounded-lg border border-white/10 bg-[#11151e] pl-2.5 pr-1.5 py-1.5 transition-colors focus-within:border-amber-400/50"
                        >
                            <button
                                type="button"
                                onClick={() => toggleRecording()}
                                disabled={!isAudioReady}
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded transition-colors tactile-interactive ${isRecording
                                    ? 'bg-rose-500/20 text-rose-300 shadow-[0_0_8px_#f43f5e]'
                                    : 'bg-white/[0.04] text-slate-400 hover:text-amber-300'
                                    } ${!isAudioReady ? 'cursor-not-allowed opacity-40' : ''}`}
                                aria-label={isRecording ? 'Stop listening' : 'Start voice input'}
                            >
                                {isRecording ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                            </button>

                            <div className="relative min-w-0 flex-1 flex items-center">
                                <input
                                    ref={isMobileSheet ? undefined : inputRef}
                                    id={isMobileSheet ? 'mobile-command-input' : 'command-input'}
                                    name="command"
                                    type="text"
                                    autoComplete="off"
                                    aria-label="Chat command input"
                                    className="w-full border-none bg-transparent py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none font-sans"
                                    placeholder={isAudioReady ? 'Type genre, BPM, or tweak (e.g. acid 303)...' : 'Type prompt...'}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            const value = e.currentTarget.value.trim();
                                            if (value) {
                                                sendCommand(value);
                                                e.currentTarget.value = '';
                                            }
                                        }
                                    }}
                                />
                                {isRecording && (
                                    <span className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[9px] font-mono text-rose-300 animate-pulse">
                                        REC
                                    </span>
                                )}
                            </div>

                            <button
                                type="submit"
                                className="flex h-8 w-8 items-center justify-center rounded bg-amber-400 text-slate-950 hover:bg-amber-300 transition-colors shrink-0 shadow-md tactile-interactive"
                                aria-label="Send prompt"
                            >
                                <Send className="h-3.5 w-3.5" />
                            </button>
                        </form>
                        <div className="mt-2">{playbackControls}</div>
                        {speechError && (
                            <p className="mt-1.5 text-[11px] font-mono text-rose-400">{speechError}</p>
                        )}
                    </div>
                </div>
            </section>

            <section className={`order-3 shrink-0 border-b border-white/10 py-3 max-lg:w-full max-lg:bg-[#090b10] ${!isAudioReady ? 'hidden' : ''}`}>
                <div className="mb-2 flex items-center justify-between gap-3">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">Mixer Channels</h2>
                    <span className="text-[10px] font-mono text-slate-500">{activeTrackCount} ACTIVE</span>
                </div>
                {trackEntries.length > 0 ? (
                    <div className="-mx-3 flex snap-x gap-2.5 overflow-x-auto px-3 pb-1 studio-scrollbar">
                        {trackEntries.map(([trackId, track]) => (
                            <TrackStrip
                                key={trackId}
                                track={track}
                                onMute={toggleMute}
                                onSolo={toggleSoloTrack}
                                onVolumeChange={setVolume}
                                onTrackFx={setTrackFx}
                            />
                        ))}
                    </div>
                ) : (
                    <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.015] px-3 py-3 text-xs text-slate-500 font-mono">
                        {`// Start audio session to populate channel strips.`}
                    </div>
                )}
            </section>

            {isHelpOpen && (
                <div className="absolute inset-0 z-50 overflow-y-auto bg-[#0b0e12]/95 p-5 backdrop-blur-xl">
                    <div className="mx-auto max-w-2xl">
                        <div className="mb-4 flex items-center justify-between gap-4">
                            <div>
                                <h2 className="text-lg font-semibold text-white">Voice Effects Guide</h2>
                                <p className="text-xs text-slate-400">Useful phrases and mapped sound treatments.</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsHelpOpen(false)}
                                className="rounded-md border border-white/10 px-2.5 py-1.5 text-xs font-medium uppercase tracking-[0.12em] text-slate-400 transition-colors hover:text-white"
                            >
                                Close
                            </button>
                        </div>

                        <div className="space-y-4 text-xs leading-5 text-slate-300">
                            <section className="rounded-lg border border-white/10 bg-white/[0.03] p-3.5">
                                <h3 className="mb-1.5 font-semibold text-slate-100">Voice Synthesis</h3>
                                <ul className="space-y-1.5 text-slate-300">
                                    <li><strong className="text-white">Formant vowels:</strong> Add vowel sounds with .vowel(&quot;a e i o u&quot;).</li>
                                    <li><strong className="text-white">Robot voice:</strong> Combine crush and vowel shaping.</li>
                                    <li><strong className="text-white">Vocoder:</strong> Use moving band filters for synthetic voice color.</li>
                                </ul>
                            </section>

                            <section className="rounded-lg border border-white/10 bg-white/[0.03] p-3.5">
                                <h3 className="mb-1.5 font-semibold text-slate-100">Effects</h3>
                                <ul className="space-y-1.5 text-slate-300">
                                    <li><strong className="text-white">Filters:</strong> Low pass, high pass, and band pass movements.</li>
                                    <li><strong className="text-white">Distortion:</strong> Bit crush, lo-fi, and drive treatments.</li>
                                    <li><strong className="text-white">Spatial:</strong> Reverb, delay, and panning changes.</li>
                                </ul>
                            </section>
                        </div>
                    </div>
                </div>
            )}
        </>
        );
    };

    return (
        <div className="min-h-dvh w-full overflow-x-hidden bg-[#090b10] text-slate-200 selection:bg-amber-400/20 selection:text-amber-100 lg:h-screen lg:overflow-hidden flex flex-col">
            <div className="flex min-h-dvh min-w-0 flex-1 flex-col lg:h-full lg:flex-row lg:overflow-hidden pb-16 lg:pb-0">
                <section className="order-5 flex min-w-0 flex-1 flex-col border-r border-white/10 bg-[#0c0f15] max-lg:w-full max-lg:border-b max-lg:border-r-0 lg:order-1 lg:h-screen lg:overflow-hidden">
                    <header className="flex min-h-14 sm:min-h-16 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#10141c] px-3 sm:px-5 max-lg:w-full">
                        <div className="flex min-w-0 items-center gap-2.5">
                            <StrudelLogo variant="compact" isPlaying={isPlaying} size="sm" />
                            <div className="min-w-0 border-l border-white/10 pl-2.5 max-sm:hidden">
                                <h2 className="truncate text-xs font-semibold tracking-wide text-slate-200">{activeView.title}</h2>
                                <p className="truncate text-[10px] font-mono text-slate-500">{activeView.subtitle}</p>
                            </div>
                        </div>

                        {/* Desktop View Mode Switcher */}
                        <nav aria-label="Studio workspaces" className="hidden min-w-0 flex-1 items-center overflow-x-auto lg:flex studio-scrollbar">
                            <div className="mx-auto flex w-max shrink-0 rounded-lg border border-white/10 bg-[#090b0f] p-1 shadow-inner">
                                {(Object.entries(VIEW_MODE_META) as Array<[ViewMode, typeof activeView]>).map(([mode, meta]) => {
                                    const Icon = meta.Icon;
                                    const active = viewMode === mode;
                                    return (
                                        <button
                                            key={mode}
                                            type="button"
                                            onClick={() => setViewMode(mode)}
                                            className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-3 text-xs font-medium transition-colors tactile-interactive ${active
                                                ? 'bg-[#1e2432] text-amber-300 shadow-sm font-bold border border-amber-400/20'
                                                : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                                                }`}
                                            aria-pressed={active}
                                        >
                                            <Icon className="h-3.5 w-3.5" />
                                            {meta.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </nav>

                        {/* Mobile Quick Transport & AI Toggle */}
                        <div className="flex items-center gap-1.5 sm:gap-2 lg:hidden">
                            <button
                                type="button"
                                onClick={togglePlayback}
                                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-all min-h-[38px] tactile-interactive ${isPlaying
                                    ? 'border-amber-400/40 bg-amber-400/15 text-amber-300 shadow-[0_0_10px_rgba(245,158,11,0.2)]'
                                    : 'border-white/10 bg-white/[0.04] text-slate-300'
                                }`}
                                aria-label={isPlaying ? 'Pause' : 'Play'}
                            >
                                {isPlaying ? <Square className="h-3 w-3 fill-current text-amber-400" /> : <Play className="h-3 w-3 fill-current text-emerald-400" />}
                                <span>{isPlaying ? 'Stop' : 'Play'}</span>
                            </button>

                            <div className="flex items-center rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5 text-xs font-mono tabular-nums text-amber-400">
                                <span>{bpm || 120}</span>
                            </div>

                            <button
                                type="button"
                                onClick={() => setIsMobileAssistantOpen(true)}
                                className="relative flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-xs font-bold text-amber-300 hover:bg-amber-400/20 transition-all min-h-[38px] tactile-interactive"
                                aria-label="Open AI Assistant"
                            >
                                {isThinking && (
                                    <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-400 animate-ping" />
                                )}
                                <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                                <span className="hidden xs:inline font-mono text-[11px]">ASSISTANT</span>
                            </button>
                        </div>

                        {/* Desktop Right Header Controls */}
                        <div className="hidden lg:flex items-center gap-3">
                            {ssnn.state.isEnabled && (
                                <div className="flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200">
                                    <div className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
                                    <span className="font-semibold text-[11px] uppercase tracking-wider">SSNN Active</span>
                                    <button
                                        type="button"
                                        onClick={stopSsnn}
                                        className="flex items-center gap-1 rounded bg-rose-500/25 px-2 py-0.5 text-[10px] font-bold text-rose-100 hover:bg-rose-500/40 transition-colors"
                                        title="Stop SSNN sound"
                                    >
                                        <Square className="h-2.5 w-2.5 fill-current" />
                                        Stop
                                    </button>
                                </div>
                            )}
                            <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5">
                                <div className={`h-2 w-2 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-rose-500'}`} />
                                <span className="text-xs font-medium text-slate-400">{isConnected ? 'Socket linked' : 'Socket offline'}</span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsRightPanelCollapsed((v) => !v)}
                                className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-slate-400 transition-colors hover:border-cyan-400/40 hover:text-cyan-200"
                                aria-label={isRightPanelCollapsed ? 'Show control panel' : 'Hide control panel'}
                                title={isRightPanelCollapsed ? 'Show control panel' : 'Hide control panel'}
                            >
                                {isRightPanelCollapsed ? (
                                    <ChevronLeft className="h-4 w-4" />
                                ) : (
                                    <ChevronRight className="h-4 w-4" />
                                )}
                            </button>
                        </div>
                    </header>

                    <div className="flex min-h-0 flex-1 flex-col bg-[#11151b] max-lg:w-full max-lg:max-w-full lg:overflow-hidden">
                        <div className={`min-h-0 flex-col gap-4 p-5 max-lg:w-full max-lg:max-w-full max-lg:p-3 lg:h-full ${viewMode === 'simple' ? 'flex' : 'hidden'}`}>
                            <section className="flex min-h-[320px] min-w-0 flex-col overflow-hidden rounded-md border border-white/[0.07] bg-[#090b0f] shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] max-lg:h-[430px] max-lg:w-full max-lg:max-w-full max-sm:h-[390px] lg:flex-1">
                                <div className="flex shrink-0 items-center justify-between border-b border-white/[0.07] px-3 py-2.5">
                                    <div className="flex items-center gap-2">
                                        <Code className="h-4 w-4 text-lime-300" />
                                        <div>
                                            <h3 className="text-sm font-semibold text-slate-100">Code Workspace</h3>
                                            <p className="text-xs text-slate-500">Formatted Strudel stack</p>
                                        </div>
                                    </div>
                                    <div className="rounded border border-white/[0.07] bg-white/[0.025] px-2 py-1 text-xs text-slate-500 max-sm:hidden">
                                        {isConnected ? 'Socket linked' : 'Standalone mode'}
                                    </div>
                                </div>
                                <StudioDraftPanel {...studioDraftProps} placement="code" />
                                <MixerDraftPanel {...mixer.controls} />
                                <StudioPairingPanel project={studioProject} arrangement={arrangementSnapshot} ssnn={ssnn.snapshot} voice={voice.snapshot} mixer={mixer.snapshot} stageDraft={stagePairedDraft}
                                    djPort={djActions} djEvents={djEvents} reviewDj={reviewDj} meter={() => readStudioMixerLevels(analyser)}
                                    stagePairedArrangement={stagePairedArrangement} stagePairedSsnn={ssnn.stagePaired} stagePairedVoice={voice.stagePaired} stagePairedMixer={mixer.stagePaired}
                                    isTransportAudioUnlocked={isTransportAudioUnlocked} performPairedTransport={performPairedTransport} />
                                <div className="min-h-0 flex-1 p-2 max-sm:p-2">
                                    <StrudelCodeView
                                        code={currentCode}
                                        tracks={state?.tracks}
                                        isConnected={isConnected}
                                        onCodeChange={setCurrentCode}
                                        onRun={handleRunCode}
                                    />
                                </div>
                            </section>

                            <section className="flex h-[32%] min-h-[220px] min-w-0 flex-col overflow-hidden rounded-lg border border-white/10 bg-[#0e128] shadow-[inset_0_1px_0_rgba(255,255,255,0.035)] max-lg:h-[180px] max-lg:min-h-0 max-lg:w-full max-lg:max-w-full max-lg:flex-none max-sm:h-[150px]">
                                <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3">
                                    <div>
                                        <h3 className="text-sm font-semibold text-slate-100">Frequency Spectrum</h3>
                                        <p className="text-xs text-slate-500">Output monitor</p>
                                    </div>
                                    <span className="rounded-full bg-cyan-400/10 px-2.5 py-1 text-xs font-medium text-cyan-200 max-sm:hidden">
                                        Analyzer
                                    </span>
                                </div>
                                <div className="min-h-0 flex-1">
                                    <SpectrumAnalyzer analyser={analyser} />
                                </div>
                            </section>
                        </div>

                        <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${viewMode === 'arrangement' ? '' : 'hidden'}`}>
                            <ArrangementDraftPanel {...arrangementDraftControls} />
                            <ArrangementView
                                arrangement={arrangement}
                                onUpdate={handleArrangementUpdate}
                                onBuildCode={buildArrangementCode}
                                active={viewMode === 'arrangement'}
                                sessionState={state}
                                isAudioReady={isAudioReady}
                            />
                        </div>

                        <div className={`min-h-[620px] overflow-hidden lg:h-full lg:min-h-0 ${viewMode === 'garden' ? '' : 'hidden'}`}>
                            <SynplantGarden
                                state={state}
                                onApplyPattern={setTrackPattern}
                                patches={<>
                                    <GardenPatchPanel stagePatch={stageGardenPatch} />
                                    <StudioDraftPanel {...studioDraftProps} placement="garden" onShowCode={showStudioDraftInCode} />
                                </>}
                            />
                        </div>

                        <div className={`min-h-[620px] overflow-y-auto overflow-x-hidden lg:h-full lg:min-h-0 ${viewMode === 'djmixer' ? '' : 'hidden'}`}>
                            <DJMixerView bpm={bpm || 120} active={viewMode === 'djmixer'} transitionProposal={transitionProposal} djSetProposal={djSetProposal}
                                actionsRef={djActions} onDjNotice={djNotice} onTransitionEnd={endDj}
                                onDismissDjSet={id => setDjSetProposal(current => current?.id === id ? null : current)} />
                        </div>

                        {viewMode === 'ssnn' && (
                            <div className="min-h-[620px] overflow-hidden lg:h-full lg:min-h-0">
                                <SSNNSynthesizer
                                    sessionBpm={bpm || 128}
                                    isPlaying={isPlaying}
                                    workstationAnalyser={analyser}
                                    ssnnState={ssnn.state}
                                    onStateChange={ssnn.updateLocal}
                                    presetDrafts={<SsnnPresetDraftPanel {...ssnn.controls} />}
                                />
                            </div>
                        )}

                        <div className={`min-h-[620px] overflow-hidden lg:h-full lg:min-h-0 ${viewMode === 'voice' ? '' : 'hidden'}`}>
                            <VoiceSynthesizer active={viewMode === 'voice'} presetId={voice.presetId} effects={voice.effects} preparedAmbience={voice.ambience}
                                onChoosePreset={presetId => voice.stage({ presetId }, true)} onChangeEffect={voice.changeEffect} textSuggestion={voiceTextSuggestion}
                                presetDrafts={<VoicePresetDraftPanel {...voice.controls} />} />
                        </div>
                    </div>
                </section>

                <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize control panel"
                    aria-valuenow={Math.round(rightPanelWidth)}
                    tabIndex={0}
                    className={`group relative h-screen shrink-0 cursor-col-resize select-none border-x border-cyan-300/10 bg-[#0b0e12] outline-none transition-colors hover:border-cyan-300/25 hover:bg-[#151a21] focus-visible:border-cyan-300/50 focus-visible:bg-[#151a21] max-lg:hidden lg:order-2 ${isResizingRightPanel ? 'border-cyan-300/40 bg-[#151a21]' : ''}`}
                    style={{ width: SPLITTER_WIDTH, touchAction: 'none' }}
                    onPointerDown={beginResizeRightPanel}
                    onPointerMove={updateResizeRightPanel}
                    onPointerUp={endResizeRightPanel}
                    onPointerCancel={endResizeRightPanel}
                    onLostPointerCapture={endResizeRightPanel}
                    onMouseDown={beginMouseResizeRightPanel}
                    onKeyDown={(e) => {
                        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
                        e.preventDefault();
                        setIsRightPanelCollapsed(false);
                        if (e.key === 'Home') {
                            setRightPanelWidth(clampRightPanelWidth(RIGHT_PANEL_MIN_WIDTH));
                            return;
                        }
                        if (e.key === 'End') {
                            setRightPanelWidth(clampRightPanelWidth(RIGHT_PANEL_MAX_WIDTH));
                            return;
                        }
                        const delta = e.shiftKey ? 48 : 24;
                        setRightPanelWidth((current) => clampRightPanelWidth(current + (e.key === 'ArrowLeft' ? delta : -delta)));
                    }}
                    onClick={(e) => {
                        if (e.detail === 2) resetRightPanelWidth();
                    }}
                    onDoubleClick={resetRightPanelWidth}
                >
                    <div className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${isResizingRightPanel ? 'bg-cyan-300/50' : 'bg-white/15 group-hover:bg-cyan-300/35 group-focus-visible:bg-cyan-300/45'}`} aria-hidden="true" />
                    <div className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md border px-0.5 py-3 shadow-[0_0_18px_rgba(34,211,238,0.08)] transition-colors ${isResizingRightPanel ? 'border-cyan-300/45 bg-cyan-300/10' : 'border-white/10 bg-[#171c24] group-hover:border-cyan-300/30 group-hover:bg-cyan-300/10 group-focus-visible:border-cyan-300/40 group-focus-visible:bg-cyan-300/10'}`}>
                        <GripVertical className={`h-5 w-5 transition-colors ${isResizingRightPanel ? 'text-cyan-100' : 'text-slate-400 group-hover:text-cyan-200 group-focus-visible:text-cyan-100'}`} />
                    </div>
                </div>

                {/* Desktop Aside Control Panel */}
                <aside
                    className={`relative hidden lg:flex shrink-0 flex-col border-l border-white/10 bg-[#0b0e12] lg:order-3 lg:h-screen lg:min-h-0 ${isResizingRightPanel ? 'transition-none' : 'transition-[width] duration-200 ease-out'} ${shouldCollapseRightPanel ? 'overflow-hidden p-0' : 'p-5 lg:overflow-hidden'}`}
                    style={{
                        width: shouldCollapseRightPanel
                            ? RIGHT_PANEL_COLLAPSED_WIDTH
                            : isCompactViewport
                                ? '100%'
                                : `min(${rightPanelWidth}px, 100vw)`,
                    }}
                >
                    {shouldCollapseRightPanel ? (
                        <button
                            type="button"
                            className="flex h-full w-full items-center justify-center text-slate-500 transition-colors hover:text-cyan-200"
                            onClick={() => setIsRightPanelCollapsed(false)}
                            aria-label="Show control panel"
                            title="Show control panel"
                        >
                            <ChevronLeft className="h-6 w-6" />
                        </button>
                    ) : (
                        renderControlPanelContent(false)
                    )}
                </aside>
            </div>

            {/* Mobile Bottom Navigation Dock (iPhone & Android) */}
            <nav
                aria-label="Mobile Studio Navigation"
                className="fixed bottom-0 inset-x-0 z-40 flex items-center justify-around border-t border-white/10 bg-[#090b10]/95 backdrop-blur-xl px-1 pt-1.5 pb-safe lg:hidden shadow-[0_-4px_24px_rgba(0,0,0,0.8)]"
            >
                {(Object.entries(VIEW_MODE_META) as Array<[ViewMode, typeof activeView]>).map(([mode, meta]) => {
                    const Icon = meta.Icon;
                    const active = viewMode === mode && !isMobileAssistantOpen;
                    return (
                        <button
                            key={mode}
                            type="button"
                            onClick={() => {
                                setIsMobileAssistantOpen(false);
                                setViewMode(mode);
                            }}
                            className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1 px-0.5 transition-all touch-target ${
                                active
                                    ? 'text-amber-300 font-bold'
                                    : 'text-slate-500 hover:text-slate-300'
                            }`}
                            aria-label={meta.label}
                            aria-pressed={active}
                        >
                            <Icon className={`h-4.5 w-4.5 ${active ? 'text-amber-300 drop-shadow-[0_0_8px_rgba(245,158,11,0.5)]' : ''}`} />
                            <span className="text-[10px] font-mono tracking-tight truncate max-w-[50px]">{meta.label}</span>
                        </button>
                    );
                })}

                {/* AI Assistant Mobile Trigger Button */}
                <button
                    type="button"
                    onClick={() => setIsMobileAssistantOpen((prev) => !prev)}
                    className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1 px-0.5 transition-all touch-target ${
                        isMobileAssistantOpen
                            ? 'text-amber-300 font-bold'
                            : 'text-slate-500 hover:text-slate-300'
                    }`}
                    aria-label="AI Assistant"
                    aria-pressed={isMobileAssistantOpen}
                >
                    {isThinking && (
                        <span className="absolute top-1 right-2 h-2 w-2 rounded-full bg-amber-400 animate-ping" />
                    )}
                    <Sparkles className={`h-4.5 w-4.5 ${isMobileAssistantOpen ? 'text-amber-300 drop-shadow-[0_0_8px_rgba(245,158,11,0.6)]' : isThinking ? 'text-amber-400 animate-pulse' : ''}`} />
                    <span className="text-[10px] font-mono tracking-tight">AI AGENT</span>
                </button>
            </nav>

            {/* Mobile Slide-Up AI Sheet (iPhone & Android) */}
            {isMobileAssistantOpen && (
                <div className="fixed inset-0 z-50 flex flex-col justify-end lg:hidden">
                    {/* Backdrop */}
                    <div
                        className="fixed inset-0 bg-black/85 backdrop-blur-sm"
                        onClick={() => setIsMobileAssistantOpen(false)}
                        aria-hidden="true"
                    />

                    {/* Sheet Container */}
                    <div className="relative z-50 flex max-h-[85vh] w-full flex-col rounded-t-2xl border-t border-amber-400/30 bg-[#090b10] shadow-[0_-10px_35px_rgba(0,0,0,0.9)] pb-safe">
                        {/* Drag Handle & Close Header */}
                        <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3 bg-[#10141c]">
                            <div className="flex items-center gap-2">
                                <Sparkles className="h-4 w-4 text-amber-400" />
                                <span className="text-sm font-bold uppercase tracking-wider text-white">Aether Music Agent</span>
                                {isThinking && (
                                    <span className="rounded bg-amber-500/20 border border-amber-400/30 px-2 py-0.5 text-[10px] font-mono font-semibold text-amber-300 animate-pulse">
                                        Synthesizing...
                                    </span>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsMobileAssistantOpen(false)}
                                className="flex h-8 w-8 items-center justify-center rounded bg-white/10 text-slate-300 hover:bg-white/20 transition-colors"
                                aria-label="Close Assistant"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        {/* Sheet Content */}
                        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto studio-scrollbar p-3">
                            {renderControlPanelContent(true)}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

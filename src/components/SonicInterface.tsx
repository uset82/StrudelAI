'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useSonicSocket, type HomeMusicResult, type PendingArrangementProposal } from '@/hooks/useSonicSocket';
import { HomeRequestPanel, type HomeRequestPanelProps } from './HomeRequestPanel';
import { HomeWorkstationChrome } from './HomeWorkstationChrome';
import { DjBenchmarkHud } from './DjBenchmarkHud';
import { useWorkstationAudioController } from './turntable3d/useWorkstationAudioController';
import { useHomeSoundChat } from '@/hooks/useHomeSoundChat';
import { homeAgentContext, homeScoreMatches } from '@/lib/studio/homeSoundEdits';
import { DEFAULT_WORKSTATION_CODE, effectiveWorkstationBpm, useWorkstationStore } from '@/store/useWorkstationStore';
import type { DjInitialLiveHandoff, DjLivePatternSource } from '@/lib/dj/strudelDeckPerformance';

const WorkstationCanvas3D = dynamic(
    () => import('./turntable3d/WorkstationCanvas3D').then(mod => mod.WorkstationCanvas3D),
    { ssr: false },
);
import { codeDraftRevision, editRoomDraft, openHomeTake, readRoomDrafts } from '@/lib/studio/homeCodeDrafts';
import { useArrangementDraft } from '@/hooks/useArrangementDraft';
import { useCodeEditorBridge } from '@/hooks/useCodeEditorBridge';
import { useCodingEditorBinding } from '@/hooks/useCodingEditorBinding';
import { chatTransport } from '@/lib/agent/requestIntent';
import type { CodingEditorAdapter } from '@/lib/studio/codingEditorAdapter';
import { CodingReviewCard } from './CodingReviewCard';
import { useSsnnPresetDraft } from '@/hooks/useSsnnPresetDraft';
import { useSsnnLabFiles } from '@/hooks/useSsnnLabFiles';
import { useVoicePresetDraft } from '@/hooks/useVoicePresetDraft';
import { ChevronDown, Circle, GripVertical, Send, Mic, MicOff, Play, Square, Code, Layers, Sprout, Disc3, Brain, Pause as PauseIcon, House, X, FolderOpen, SlidersHorizontal, MessageSquare, CircleHelp, PanelLeft, Undo2, Wrench, Save, Copy } from 'lucide-react';
import { SpectrumAnalyzer } from './SpectrumAnalyzer';
import { StrudelCodeView, type CodeDraftTab } from './StrudelCodeView';
import { LivingCodePane } from './code3d/LivingCodePane';
import { LiveSoundLaboratory } from './code3d/LiveSoundLaboratory';
import { CodePlaybackMixer } from '@/lib/audio/codePlaybackMixer';
import { routeCodeMixerSource } from '@/lib/studio/codeMixerRouting';
import type { BrowserControlPort } from '@/lib/studio/browser-studio-control';
import { CodeRefinementCard } from './code3d/CodeRefinementCard';
import vibeStyles from './code3d/VibeCoderWorkspace.module.css';
import { parseCodeStemSections } from '@/lib/studio/codeStemSections';
import { CHANNEL_NAMES } from '@/lib/studio/defaultTracks';
import { StudioDraftPanel } from './StudioDraftPanel';
import { CODING_REQUEST_LIMIT_MS } from '@/lib/studio/codingConversation';
import { StudioPairingPanel, type PairingStatus } from './StudioPairingPanel';
import { MixerDraftPanel } from './MixerDraftPanel';
import { DJMixerView } from './DJMixerView';
import type { DJSetProposal } from './DJSetDraftPanel';
import type { createDjBrowserSession, DjReview } from '@/lib/studio/browser-dj-session';
import { getMeterChannels, getStudioMasterAnalyser, readStudioStemLevel, readStudioMixerLevels } from '@/lib/audio/studioMeter';
import { readArrangementLaneLevel, syncLiveArrangementMix } from '@/lib/audio/arrangementAudioBus';
import { ARRANGE_QUICK_SUGGESTIONS } from '@/lib/studio/arrangeChatPlan';
import { ArrangementConsoleMixer } from './arrange/ArrangementConsoleMixer';
import { buildStudioDjSetPlan, listStudioDjTracks } from '@/lib/studio/djSetPlan';
import { DEFAULT_DJ_SET, parseDjLocalAction, type DjLocalActions } from '@/lib/studio/djChat';
import { normalizeStudioScale, parseStudioScaleRequest } from '@/lib/studio/mixerPlan';
import { STUDIO_VIEWS, isStudioHome, studioHomeUrl, studioViewFragment, studioViewMode, studioViewSchema, viewForMode, viewFromFragment, type ViewMode } from '@/lib/studio/viewLink';
import { describeDjDownloadCatalog, isDjDownloadCatalogRequest } from '@/lib/dj/downloadCatalog';
import { SynplantGarden } from './SynplantGarden';
import { GardenComparisonContext } from './GardenComparisonContext';
import { useGardenStore } from '@/store/useGardenStore';
import { useStudioGardenChat } from './StudioGardenChat';
import { useVisualViewportCssVars } from '@/hooks/useVisualViewport';
import { IosAudioUnlockBanner } from './IosAudioUnlockBanner';
import { StudioTopBar, StudioKeyReadout } from './StudioTopBar';
import { StudioLedMeters } from './StudioLedMeters';
import { StudioSettingsPopover } from './StudioSettingsPopover';
import { GardenPatchPanel } from './GardenPatchPanel';
import { SSNNSynthesizer } from './SSNNSynthesizer';
import { SsnnLabMenus, type SsnnLabMenuItem } from './SsnnLabMenus';
import labShellStyles from './SsnnLabMenus.module.css';
import { SsnnPresetDraftPanel } from './SsnnPresetDraftPanel';
import { listStudioSsnnPresets } from '@/lib/studio/ssnnPlan';
import { VoiceSynthesizer } from './VoiceSynthesizer';
import { VoicePresetDraftPanel } from './VoicePresetDraftPanel';
import { listStudioVoicePresets } from '@/lib/studio/voicePlan';
import { GROOVE_ICON, GrooveMark, StudioChatDock, toStudioChatMessage, useStudioDjChat } from './StudioChatDock';
import { ProjectBrowser, StudioHub } from './MainFrontUI';
import { FlHintBar } from '@/components/fl-primitives/FlHintBar';
import { StudioChannelRack, StudioLiveMixer } from './StudioChannelRack';
import { createArrangementFromSession, hasSessionPatterns } from '@/lib/arrangement/sessionSync';
import {
    bounceArrangementToWav,
    exportArrangementProjectJson,
    exportArrangementStrudelFile,
    parseArrangementProjectJson,
    slugifyFilename,
    triggerFileDownload,
} from '@/lib/arrangement/arrangementExport';
import { dispatchArrangementCommand, type ArrangementCommand } from '@/lib/arrangement/commands';
import type { ArrangementState, InstrumentType, SonicSessionState, TrackState } from '@/types/sonic';
import './workstation.css';
import './studioBotanicalShell.css';
import { evalStrudelCode, buildArrangementCode, buildStrudelCode, formatStrudelDisplayCode, getPlaylistSchedulerCycle, isStudioTransportAudioRunning, lockTempoBpm, setTempoBpm, updateAudioLayer } from '@/lib/strudel/engine';
import { unlockStrudelAudioInGesture } from '@/lib/audio/mobileAudioUnlock';
import { ARRANGEMENT_LANE_CHOICES, ArrangementView, createDefaultArrangement } from './ArrangementView';
import { ArrangeChatCard } from './ArrangeChatCard';
import { ArrangementDraftPanel } from './ArrangementDraftPanel';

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
        Icon: FolderOpen,
    },
    simple: {
        label: 'Code',
        title: 'Code Workspace',
        subtitle: 'Live pattern workspace',
        Icon: Code,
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

type UndoEntry =
    | { type: 'playlist'; before: ArrangementState; name: string }
    | { type: 'studio'; entry: object }
    | { type: 'mixerDraft'; revision: number }
    | { type: 'liveControl'; restore: () => void };

type TransportMode = 'PAT' | 'SONG';
type CodeTab = 'living' | 'source' | 'rack' | 'spectrum';

const VIBECODER_QUICK_SUGGESTIONS = [
    { id: 'deep-bass', label: 'Add a deeper analog bass', prompt: 'Replace the bass track with a deeper, syncopated analog sub-bass line in C minor and keep the other tracks unchanged.' },
    { id: 'humanize-drums', label: 'Humanize the drums', prompt: 'Humanize the drums with subtle groove swing and crisp ghost hi-hats while keeping the bass and melody intact.' },
    { id: 'expressive-melody', label: 'Make the melody more expressive', prompt: 'Make the melody more expressive with warm evolving chord voicings and gentle stereo room reverb.' },
    { id: 'acid-groove', label: 'Create an acid groove', prompt: 'Transform the bassline into a resonant 303 acid groove locked to the existing tempo.' },
] as const;

const SSNN_QUICK_SUGGESTIONS = [
    { id: 'ssnn-factory-presets', label: 'List factory presets', prompt: '/ssnn list' },
    { id: 'ssnn-pulse-preset', label: 'Prepare a pulse preset', prompt: '/ssnn {"presetId":2}' },
] as const;

function readLocal(key: string) {
    try { return localStorage.getItem(key); } catch { return null; }
}
function writeLocal(key: string, value: string | null) {
    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); }
    catch { /* Drafts are still held in memory when browser storage is unavailable. */ }
}

type HomeTake = HomeMusicResult & { id: string; prompt: string; label: string };
type BeginHomeCue = () => (take?: HomeTake) => void;

function StudioPresentation({ result, results, onSelect, onOpenStudio, onOpenView, handoffRef, settings, unlock, onSubmit, onRetry, onSeeCode, log, queuedTake, loadQueuedTake, discardQueuedTake, ...panel }: {
    result?: HomeTake;
    results: HomeTake[];
    onSelect: (index: number) => void;
    onOpenStudio: () => void;
    onOpenView?: (view: 'code' | 'arrange' | 'garden' | 'hub') => void;
    handoffRef?: React.MutableRefObject<(() => void) | null>;
    settings?: React.ReactNode;
    unlock: () => Promise<boolean>;
    onSubmit: (prompt: string, beginCue: BeginHomeCue) => void;
    onRetry: (beginCue: BeginHomeCue) => void;
    log: (prompt: string | null, message: string) => void;
    queuedTake: HomeTake | null;
    loadQueuedTake: (cue: BeginHomeCue) => void;
    discardQueuedTake: () => void;
} & Pick<HomeRequestPanelProps, 'messages' | 'draft' | 'onDraftChange' | 'onSeeCode' | 'error' | 'busy' | 'codingCard'>) {
    const [audioError, setAudioError] = useState('');
    const { beginTakeCue, prepareStudioAudioHandoff, stop } = useWorkstationAudioController({
        result,
        unlock,
        onAudioError: setAudioError,
    });
    useEffect(() => {
        if (!handoffRef) return;
        handoffRef.current = prepareStudioAudioHandoff;
        return () => {
            if (handoffRef.current === prepareStudioAudioHandoff) handoffRef.current = null;
        };
    }, [handoffRef, prepareStudioAudioHandoff]);
    const stopUnlessPlayingHandoff = () => {
        if (useWorkstationStore.getState().isPlaying) {
            prepareStudioAudioHandoff();
        } else {
            stop();
        }
    };
    const soundChat = useHomeSoundChat({ log, unlock });
    const submitRequest = (prompt: string) => {
        soundChat.discard();
        onSubmit(prompt, beginTakeCue);
    };
    const showHomeCode = () => {
        useWorkstationStore.getState().setOledTab('code');
        requestAnimationFrame(() => {
            const editors = document.querySelectorAll<HTMLElement>('[data-testid="turntable-oled"] .cm-content');
            for (const editor of editors) {
                if (!editor.getClientRects().length) continue;
                editor.focus({ preventScroll: true });
                editor.scrollIntoView({ block: 'nearest' });
                break;
            }
        });
    };
    return <main className="wb-home" data-testid="studio-presentation">
        <link rel="icon" href={GROOVE_ICON}/>
        <DjBenchmarkHud/>
        <HomeWorkstationChrome
            onOpenStudio={() => { stopUnlessPlayingHandoff(); onOpenStudio(); }}
            onOpenView={view => {
                stopUnlessPlayingHandoff();
                if (onOpenView) onOpenView(view);
                else window.location.hash = `studio=${view}`;
            }}
            settings={settings}
            deck={<WorkstationCanvas3D/>}
            composer={<HomeRequestPanel {...panel} result={result && {
                id: result.id, label: result.label, source: result.source, bpm: result.bpm, notice: result.notice,
            }} soundChat={soundChat} onSubmitRequest={submitRequest} onRetry={() => onRetry(beginTakeCue)}
                onSeeCode={showHomeCode} onOpenStudioCode={(source, take) => { stopUnlessPlayingHandoff(); onSeeCode(source, take); }}/>}>
            {queuedTake && <section className="wb-home-takes" aria-label="New take ready">
                <span>{queuedTake.prompt} · ready to load</span>
                <button type="button" className="optical-key optical-key--commit" onClick={() => loadQueuedTake(beginTakeCue)}>Load take</button>
                <button type="button" className="optical-key optical-key--tab" onClick={discardQueuedTake}>Discard take</button>
            </section>}
            {results.length > 1 && <label className="wb-home-takes">Take <select value={result ? results.indexOf(result) : 0} onChange={e => {
                setAudioError(''); stop(); onSelect(Number(e.target.value));
            }}>{results.map((take, i) => <option key={take.id} value={i}>{i + 1}. {take.prompt}</option>)}</select></label>}
            {audioError && <p role="alert" className="wb-home-alert">{audioError}</p>}
        </HomeWorkstationChrome>
    </main>;
}

const STARTER_SOURCE = `stack(
  // 01. DRUMS
  stack(
    s("bd*4").gain(0.78),
    s("~ sd ~ sd").gain(0.58),
    s("hh*8").gain(0.16).hpf(6500)
  ),
  // 02. BASS
  note("c2 ~ eb2 ~ g1 ~ eb2 ~")
    .s("triangle")
    .decay(0.22)
    .lpf(520)
    .gain(0.58),
  // 03. MELODY
  note("c4 eb4 g4 bb4")
    .s("sine")
    .room(0.25)
    .gain(0.32)
    .slow(2),
  // 04. ATMOSPHERE
  s("pink")
    .hpf(sine.range(180, 6200).slow(4))
    .gain(0.06)
)`;

function TempoField({ value, playlist, onCommit }: { value: number; playlist: boolean; onCommit: (value: number) => void }) {
    const [entry, setEntry] = useState<string | null>(null);
    const commit = () => {
        const bpm = entry === null ? value : Number(entry);
        if (Number.isInteger(bpm) && bpm >= 40 && bpm <= 240 && bpm !== value) onCommit(bpm);
        setEntry(null);
    };
    return <label className="wb-tempo"><small>BPM</small>
        <input type="number" min={40} max={240} aria-label={playlist ? 'Arrangement tempo in beats per minute' : 'Live session tempo in beats per minute'}
            value={entry ?? value} onChange={e => setEntry(e.currentTarget.value)} onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
    </label>;
}

function stereoMeterChannels(analyser: AnalyserNode): readonly [AnalyserNode, AnalyserNode] {
    const [left, right] = getMeterChannels(analyser);
    return [left ?? analyser, right ?? left ?? analyser];
}

export default function SonicInterface() {
    const [presentation, setPresentation] = useState(() => isStudioHome(new URL(location.href)));
    const stopOnHome = useRef<() => void>(() => {});
    const [draftRoom] = useState(() => {
        const params = new URLSearchParams(location.search);
        return (params.get('room') || params.get('roomId') || readLocal('sonic_room') || 'default').trim() || 'default';
    });
    const draftKey = 'strudelai:source:v1:' + encodeURIComponent(draftRoom) + ':';
    const [drafts, setDrafts] = useState(() => readRoomDrafts(draftKey, readLocal));
    const draftsRef = useRef(drafts);
    const codingEditorRef = useRef<CodingEditorAdapter | null>(null);
    const selectedDraft = drafts.items.find(d => d.id === drafts.active);
    const editorDraft = selectedDraft?.source ?? null;
    const draftTempo = selectedDraft?.bpm;
    const saveDrafts = (next: typeof drafts) => {
        draftsRef.current = next;
        setDrafts(next);
        writeLocal(draftKey + 'drafts', JSON.stringify(next));
    };
    const setEditorDraft = (source: string, bpm?: number) => {
        const next = editRoomDraft(draftsRef.current, source);
        if (bpm !== undefined) {
            const active = next.items.find(item => item.id === next.active);
            if (active) active.bpm = bpm;
        }
        saveDrafts(next);
        return { room: draftRoom, documentId: next.active, revision: codeDraftRevision(next.items.find(draft => draft.id === next.active)) };
    };
    const [homeTakes, setHomeTakes] = useState<HomeTake[]>([]);
    const [selectedTake, setSelectedTake] = useState(0);
    const [homeError, setHomeError] = useState('');
    const [queuedHomeTake, setQueuedHomeTake] = useState<HomeTake | null>(null);
    const pendingHome = useRef(false);
    const lastHomeRequest = useRef('');
    const [viewMode, displayView] = useState<ViewMode>(() => studioViewMode(viewFromFragment(window.location.hash) ?? 'arrange'));
    const ssnnWorkspace = viewMode === 'ssnn';
    const [ssnnInspectorOpen, setSsnnInspectorOpen] = useState(false);
    const ssnnInstrumentActions = useRef<{ duplicatePreset: () => void }>(null);
    const [codeTab, setCodeTab] = useState<CodeTab>('living');
    const [sourceRevision, setSourceRevision] = useState(0);
    const [pairingStatus, setPairingStatus] = useState<PairingStatus>('Disconnected');
    const pairingTools = useRef<HTMLDetailsElement>(null);
    const [playingSource, setPlayingSource] = useState<string | null>(null);
    const [editorPlayback, setEditorPlayback] = useState<'idle' | 'starting' | 'playing'>('idle');
    const editorRequest = useRef(0);
    const cancelEditorStart = useRef<{ owner: () => boolean; cancel: () => void } | null>(null);
    const editorLayer = useRef(false);
    const [codeMixer] = useState(() => new CodePlaybackMixer());
    const [playingCodeStems, setPlayingCodeStems] = useState<InstrumentType[]>([]);
    const [transportMode, setTransportMode] = useState<TransportMode>(() => viewFromFragment(window.location.hash) === 'code' ? 'PAT' : 'SONG');
    const songMode = transportMode === 'SONG';
    const [previewingProposal, setPreviewingProposal] = useState(false);
    const [hint, setHint] = useState({ text: '', shortcut: '' });
    const displayHint = (target: EventTarget | null) => {
        const control = target instanceof Element ? target.closest<HTMLElement>('[data-hint]') : null;
        const text = control?.dataset.hint ?? '';
        const shortcut = control?.dataset.shortcut ?? '';
        setHint(previous => previous.text === text && previous.shortcut === shortcut ? previous : { text, shortcut });
    };
    const {
        arrangement, updateArrangement: handleArrangementUpdate, controls: arrangementDraftControls,
        snapshot: arrangementSnapshot, stagePairedArrangement, stageFromChat,
    } = useArrangementDraft(createDefaultArrangement);
    const [projectName, setProjectName] = useState('Studio starter');
    const userEdited = useRef(false);
    const undoHistory = useRef<UndoEntry[]>([]);
    const rememberEdit = useCallback((entry: UndoEntry) => {
        undoHistory.current.push(entry);
        if (undoHistory.current.length > 40) undoHistory.current.shift();
    }, []);
    const lastTimeline = useRef({ arrangement, revision: arrangementDraftControls.revision, name: projectName });
    const omitTimelineHistory = useRef(false);
    useEffect(() => {
        const revision = arrangementDraftControls.revision;
        const previous = lastTimeline.current;
        if (revision !== previous.revision) {
            if (!omitTimelineHistory.current) rememberEdit({ type: 'playlist', before: previous.arrangement, name: previous.name });
            omitTimelineHistory.current = false;
        }
        lastTimeline.current = { arrangement, revision, name: projectName };
    }, [arrangement, arrangementDraftControls.revision, projectName, rememberEdit]);
    const restoreRoom = useCallback((session: SonicSessionState) => {
        if (userEdited.current) return;
        const hasTracks = hasSessionPatterns(session);
        if (!session.arrangement && !hasTracks) return;
        const restored = session.arrangement ?? createArrangementFromSession(session);
        omitTimelineHistory.current = true;
        handleArrangementUpdate({ ...restored, currentBar: 0, isPlaying: false });
        setProjectName('Session arrangement');
    }, [handleArrangementUpdate]);
    const updatePlaylist = useCallback((next: typeof arrangement) => {
        userEdited.current = true;
        handleArrangementUpdate(next);
    }, [handleArrangementUpdate]);
    const [drawer, setDrawer] = useState<'browser' | 'assistant' | 'mixer' | null>(null);
    const [browserDock, setBrowserDock] = useState(true);
    const [mixerPreference, setMixerDock] = useState<boolean | null>(null);
    const mixerDock = mixerPreference ?? (viewMode !== 'simple' || codeTab !== 'source');
    const [instrumentMixer, setInstrumentMixer] = useState(false);
    const [narrow, setNarrow] = useState(() => window.innerWidth < 1100);
    const [wide, setWide] = useState(() => window.innerWidth >= 1200);
    const [mobile, setMobile] = useState(() => window.innerWidth < 768);
    const [compactPhone, setCompactPhone] = useState(() => window.innerWidth < 600);
    const [landscapePhone, setLandscapePhone] = useState(() => window.innerHeight < 500 && window.innerWidth > window.innerHeight);
    const [landscapePromptOpen, setLandscapePromptOpen] = useState(false);
    const [portraitPromptCollapsed, setPortraitPromptCollapsed] = useState(false);
    const codeModeGroupRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (viewMode !== 'simple') return;
        const frame = requestAnimationFrame(() => {
            const activeTab = codeModeGroupRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
            activeTab?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
        });
        return () => cancelAnimationFrame(frame);
    }, [codeTab, viewMode]);
    useVisualViewportCssVars();
    const [assistantDock, setAssistantDock] = useState<boolean | null>(() => {
        const stored = readLocal('aether:rightPanelCollapsed');
        return stored === null ? null : stored === '0';
    });
    const minChatWidth = ssnnWorkspace ? 285 : viewMode === 'arrangement' ? 300 : 340;
    const [chatWidth, setChatWidth] = useState<number | null>(() => {
        const stored = Number(readLocal('aether:rightPanelWidth'));
        return stored > 0 ? Math.max(285, Math.min(640, stored)) : null;
    });
    const resizeChat = (width: number) => {
        const next = Math.round(Math.max(minChatWidth, Math.min(640, window.innerWidth - 580, width)));
        setChatWidth(next);
        writeLocal('aether:rightPanelWidth', String(next));
    };
    const resizeOrigin = useRef<{ x: number; width: number } | null>(null);
    const [promptDraft, setPromptDraft] = useState('');
    const [selectedTrack, selectTrack] = useState<InstrumentType>(() => viewFromFragment(window.location.hash) === 'code' ? 'bass' : 'drums');
    const explicitlySelectedStem = useRef<InstrumentType | undefined>(undefined);
    const setSelectedTrack = (id: InstrumentType) => { explicitlySelectedStem.current = id; selectTrack(id); };
    const [beatPosition, setBeatPosition] = useState(0);
    const [unlockError, setUnlockError] = useState('');
    const [starting, setStarting] = useState(false);
    const lastTrigger = useRef<HTMLElement | null>(null);
    const browserTrigger = useRef<HTMLButtonElement>(null);
    const mixerTrigger = useRef<HTMLButtonElement>(null);
    const drawerPanel = useRef<HTMLDivElement>(null);
    const transportRequest = useRef(0);
    const playlistRef = useRef(arrangement);
    useEffect(() => { playlistRef.current = arrangement; }, [arrangement]);
    useEffect(() => {
        const update = () => {
            const w = window.innerWidth;
            const h = window.innerHeight;
            setNarrow(w < 1100);
            setWide(w >= 1200);
            setMobile(w < 768);
            setCompactPhone(w < 600);
            const isLandscapeCompact = h < 500 && w > h;
            setLandscapePhone(isLandscapeCompact);
            if (!isLandscapeCompact) setLandscapePromptOpen(false);
        };
        const tablet = window.matchMedia('(max-width: 1099px)');
        const phone = window.matchMedia('(max-width: 767px)');
        const compact = window.matchMedia('(max-width: 599px)');
        const landscape = window.matchMedia('(max-height: 499px) and (orientation: landscape)');
        const desktop = window.matchMedia('(min-width: 1200px)');
        desktop.addEventListener('change', update);
        tablet.addEventListener('change', update);
        phone.addEventListener('change', update);
        compact.addEventListener('change', update);
        landscape.addEventListener('change', update);
        window.addEventListener('orientationchange', update);
        return () => {
            desktop.removeEventListener('change', update);
            tablet.removeEventListener('change', update);
            phone.removeEventListener('change', update);
            compact.removeEventListener('change', update);
            landscape.removeEventListener('change', update);
            window.removeEventListener('orientationchange', update);
        };
    }, []);
    const closeDrawer = useCallback(() => {
        setDrawer(null);
        requestAnimationFrame(() => {
            if (lastTrigger.current?.isConnected) lastTrigger.current.focus();
            else document.querySelector<HTMLElement>('.wb-prompt button[aria-label="Studio assistant"]')?.focus();
        });
    }, []);
    useEffect(() => {
        if (!drawer) return;
        const panel = drawerPanel.current;
        const focusable = () => Array.from(panel?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, textarea, [tabindex="0"], summary') ?? []).filter(el => el.getClientRects().length);
        focusable()[0]?.focus();
        const keyboard = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); closeDrawer(); }
            if (event.key === 'Tab') {
                const items = focusable();
                const first = items[0], last = items[items.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
        };
        window.addEventListener('keydown', keyboard);
        return () => window.removeEventListener('keydown', keyboard);
    }, [drawer, closeDrawer]);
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
        sendHomeRequest,
        codingReview, codingFailure, codingStatus, cancelCodingRequest, previewCodingDraft, applyCodingDraft, playCodingDraft, undoCodingDraft,
        discardCodingDraft, retryCodingRequest, tryBuiltInTake,
        reviewHomeTracks,
        sendCommand: sendMusicCommand,
        logLocalExchange,
        stageGardenPatch,
        gardenComparison,
        gardenSoundReview,
        closeGardenSoundReview,
        startSession,
        setLocalTransport,
        isTransportAudioUnlocked,
        performPairedTransport,
        currentCode,
        analyser,
        isAudioReady,
        isThinking,
        playbackStatus,
        effectiveTransport,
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
        registerArrangementBridge,
        lastArrangementPatch,
        lastRhythmReport,
        lastUpdatedClipIds,
        applyRecommendedTempo,
        dismissRhythmReport,
        restoreSonicStateSnapshot,
    } = useSonicSocket({ editorPlayback, codingEditorRef, readSsnn: ssnn.readState, receiveSsnn: ssnn.applyIncoming, playlistPlaying: previewingProposal || (songMode && arrangement.isPlaying), restoreRoom });

    const [pendingArrangementProposal, setPendingArrangementProposal] = useState<PendingArrangementProposal | null>(null);
    const [autoApplyArrange, setAutoApplyArrange] = useState(false);
    const autoApplyArrangeRef = useRef(autoApplyArrange);
    useEffect(() => { autoApplyArrangeRef.current = autoApplyArrange; }, [autoApplyArrange]);

    const stopProposalPreview = useCallback(() => {
        setPreviewingProposal(false);
    }, []);

    const toggleProposalPreview = useCallback(async () => {
        if (previewingProposal) {
            stopProposalPreview();
            return;
        }
        const proposal = pendingArrangementProposal;
        if (!proposal) return;
        if (!isTransportAudioUnlocked() && !await startSession()) return;
        setPreviewingProposal(true);
    }, [isTransportAudioUnlocked, pendingArrangementProposal, previewingProposal, startSession, stopProposalPreview]);

    const commitArrangementProposal = useCallback((proposal: PendingArrangementProposal) => {
        const before = playlistRef.current;
        setPreviewingProposal(false);
        setPendingArrangementProposal(null);
        rememberEdit({
            type: 'liveControl',
            restore: () => {
                omitTimelineHistory.current = true;
                updatePlaylist({ ...before, isPlaying: playlistRef.current.isPlaying });
                if (proposal.previousState) restoreSonicStateSnapshot(proposal.previousState);
            },
        });
        omitTimelineHistory.current = true;
        const committed = { ...proposal.nextArrangement, isPlaying: proposal.nextArrangement.isPlaying || before.isPlaying };
        updatePlaylist(committed);
    }, [rememberEdit, restoreSonicStateSnapshot, updatePlaylist]);

    const discardArrangementProposal = useCallback(() => {
        if (previewingProposal) stopProposalPreview();
        setPendingArrangementProposal(null);
    }, [previewingProposal, stopProposalPreview]);

    const audition = previewingProposal ? pendingArrangementProposal?.nextArrangement : undefined;
    const updateEditorArrangement = (next: ArrangementState, command?: ArrangementCommand) => {
        if (audition) {
            setPendingArrangementProposal(proposal => proposal && { ...proposal, nextArrangement: next });
            return;
        }
        playlistRef.current = next;
        updatePlaylist(next);
        // Keep subsequent manual edits on both versions, without copying proposed clips into the live song.
        if (command) {
            setPendingArrangementProposal(proposal => {
                if (!proposal) return null;
                const result = dispatchArrangementCommand(proposal.nextArrangement, command);
                return result.ok && result.changed ? { ...proposal, nextArrangement: result.arrangement } : proposal;
            });
        }
    };
    const editSongMixer = (command: ArrangementCommand) => {
        const result = dispatchArrangementCommand(audition ?? playlistRef.current, command);
        if (result.ok && result.changed) updateEditorArrangement(result.arrangement, command);
    };
    const renderSongMixer = (active: boolean) => (
        <ArrangementConsoleMixer arrangement={audition ?? arrangement} onCommand={editSongMixer} active={active} />
    );

    useEffect(() => {
        if (viewMode === 'simple' && editorDraft !== null) setCurrentCode(editorDraft);
    }, [viewMode, editorDraft, setCurrentCode]);

    /**
     * Hand the socket a way to read the live playlist and to commit an
     * already-validated chat patch into it. One commit is one Undo step and
     * restores the exact arrangement plus session snapshot it replaced, so
     * Ctrl+Z reverts the drum edit and the timeline edit together. While SONG
     * is playing the arrangement keeps `isPlaying`, so the engine picks the
     * new code up on the next bar instead of stopping.
     */
    useEffect(() => registerArrangementBridge({
        readContext: () => ({ arrangement: playlistRef.current, activeView: viewMode, transportMode }),
        shouldAutoApply: () => autoApplyArrangeRef.current,
        stageAgentProposal: proposal => {
            setPreviewingProposal(false);
            setPendingArrangementProposal(proposal);
        },
        commitAgentUpdate: proposal => {
            const { previousState, nextArrangement } = proposal;
            setPreviewingProposal(false);
            setPendingArrangementProposal(null);
            const before = playlistRef.current;
            if (previousState) {
                rememberEdit({
                    type: 'liveControl',
                    restore: () => {
                        omitTimelineHistory.current = true;
                        updatePlaylist({ ...before, isPlaying: playlistRef.current.isPlaying });
                        restoreSonicStateSnapshot(previousState);
                    },
                });
            }
            omitTimelineHistory.current = true;
            updatePlaylist({ ...nextArrangement, isPlaying: nextArrangement.isPlaying || before.isPlaying });
        },
        commitRecommendedTempo: bpm => {
            const before = playlistRef.current;
            rememberEdit({
                type: 'liveControl',
                restore: () => {
                    omitTimelineHistory.current = true;
                    updatePlaylist({ ...before, isPlaying: playlistRef.current.isPlaying });
                },
            });
            omitTimelineHistory.current = true;
            updatePlaylist({ ...before, bpm });
        },
    }), [registerArrangementBridge, viewMode, transportMode, rememberEdit, updatePlaylist, restoreSonicStateSnapshot]);

    const liveStateRef = useRef(state);
    const variationStartedTransport = useRef(false);
    const variationRequest = useRef(0);
    useEffect(() => { liveStateRef.current = state; }, [state]);
    const latestTrackUndo = studioProject.undo.at(-1);
    const trackUndoSeen = useRef<readonly object[]>([]);
    const mixerUndoRevision = mixer.controls.canUndo ? mixer.snapshot?.revision : undefined;
    useEffect(() => {
        if (latestTrackUndo && !trackUndoSeen.current.includes(latestTrackUndo)) rememberEdit({ type: 'studio', entry: latestTrackUndo });
        trackUndoSeen.current = studioProject.undo;
    }, [studioProject.undo, latestTrackUndo, rememberEdit]);
    useEffect(() => {
        if (mixerUndoRevision !== undefined) rememberEdit({ type: 'mixerDraft', revision: mixerUndoRevision });
    }, [mixerUndoRevision, rememberEdit]);

    const [isRecording, setIsRecording] = useState(false);
    const [speechError, setSpeechError] = useState<string | null>(null);
    const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
    const isRecordingRef = useRef(false);
    const inputRef = useRef<HTMLInputElement | null>(null);

    const setViewMode = useCallback((mode: ViewMode, tab: CodeTab = 'living') => {
        setPresentation(false);
        if (mode === 'simple') setCodeTab(tab);
        if (mode !== 'ssnn') setSsnnInspectorOpen(false);
        const fragment = studioViewFragment(viewForMode(mode));
        if (window.location.hash !== fragment) window.location.hash = fragment;
        displayView(mode);
        setDrawer(null);
    }, []);
    useEffect(() => {
        const activeTab = document.querySelector<HTMLElement>('.wb-tabs button[aria-pressed="true"]');
        activeTab?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }, [viewMode]);
    useEffect(() => {
        const followLink = () => {
            if (isStudioHome(new URL(location.href))) {
                stopOnHome.current();
                setPresentation(true);
                setSsnnInspectorOpen(false);
                setDrawer(null);
                return;
            }
            const hash = window.location.hash;
            const view = hash === '' ? 'arrange' : viewFromFragment(hash);
            if (view) {
                const targetMode = studioViewMode(view);
                const ws = useWorkstationStore.getState();
                if (ws.isPlaying && homeAudioHandoffRef.current) {
                    homeAudioHandoffRef.current();
                    const effBpm = Math.round(effectiveWorkstationBpm(ws.bpm, ws.pitchRatio));
                    const liveSource = (ws.appliedCode || ws.code).trim();
                    if (liveSource && liveSource !== 'silence') {
                        if (targetMode === 'djmixer') {
                            setLiveDjHandoff({
                                id: `handoff_${Date.now()}`,
                                name: `Live Turntable · ${ws.activeTakeLabel || 'Home Mix'}`,
                                bpm: effBpm,
                                pattern: liveSource,
                                autoPlay: true,
                            });
                        } else {
                            pendingStudioPlaybackRef.current = { source: liveSource, bpm: effBpm };
                        }
                    }
                }
                setPresentation(false);
                if (view !== 'code') setCodeTab('living');
                if (view !== 'ssnn') setSsnnInspectorOpen(false);
                displayView(targetMode);
                setDrawer(null);
            }
        };
        window.addEventListener('hashchange', followLink);
        window.addEventListener('popstate', followLink);
        return () => {
            window.removeEventListener('hashchange', followLink);
            window.removeEventListener('popstate', followLink);
        };
    }, []);
    const stageMixer = mixer.stage;
    const [djSetProposal, setDjSetProposal] = useState<DJSetProposal | null>(null);
    const [liveDjHandoff, setLiveDjHandoff] = useState<DjInitialLiveHandoff | null>(null);
    const [djAudioActive, setDjAudioActive] = useState(false);
    const homeAudioHandoffRef = useRef<(() => void) | null>(null);
    const pendingStudioPlaybackRef = useRef<{ source: string; bpm: number } | null>(null);
    const djActions = useRef<DjLocalActions>(null);
    const djEvents = useRef<ReturnType<typeof createDjBrowserSession> | null>(null);
    const { handleSmartCommand, preview: djPreview } = useStudioDjChat(djActions, logLocalExchange, viewMode === 'djmixer' && !presentation, djEvents);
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
    const gardenActive = !presentation && viewMode === 'garden';
    const { request: requestGarden, pending: gardenThinking, card: gardenCard, view: gardenView } = useStudioGardenChat(gardenActive, gardenComparison, logLocalExchange);
    const quality = useGardenStore(s => s.quality);
    const reducedMotion = useGardenStore(s => s.reducedMotion);
    const sendCommand = useCallback(async (text: string) => {
        const prompt = text.trim();
        if (chatTransport(prompt)) { await sendMusicCommand(prompt); return; }
        if (viewMode === 'djmixer' && handleSmartCommand(prompt)) return;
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
        const demoSet = /^load the bundled demo dj set into decks a and b\.?$/i.test(prompt);
        if (demoSet || /^\/dj(?:\s|$)/i.test(prompt)) {
            const json = demoSet ? 'load demo' : prompt.slice('/dj'.length).trim();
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
                        if (viewMode !== 'djmixer') setViewMode('djmixer');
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
                    reply = result.ok
                        ? `Prepared ${result.kind === 'preset' ? result.preset.name : 'a sound matching request'} in SSNN → SSNN preset drafts for review.`
                        : result.message;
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
        const growCommand = /^\/grow\s+(.+)$/i.exec(prompt);
        if (growCommand || (gardenActive && !prompt.startsWith('/'))) {
            if (await requestGarden(growCommand?.[1] ?? prompt, Boolean(growCommand))) return;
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
    }, [handleSmartCommand, logLocalExchange, sendMusicCommand, stageFromChat, stageGardenPatch, gardenActive, requestGarden, previewSsnn, stopSsnn, stageVoice, stageMixer, viewMode, setViewMode]);
    const [isHelpOpen, setIsHelpOpen] = useState(false);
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
        if (!ssnnWorkspace || presentation) stopSsnn();
    }, [ssnnWorkspace, presentation, stopSsnn]);

    const releasePlaylist = useRef(false);
    const cycleOrigin = useRef(0);
    const playingSong = previewingProposal && pendingArrangementProposal
        ? pendingArrangementProposal.nextArrangement
        : songMode && arrangement.isPlaying ? arrangement : null;
    const songPattern = useMemo(() => playingSong && buildArrangementCode(playingSong, 0, true), [playingSong]);
    const songBpm = playingSong?.bpm;
    useEffect(() => {
        if (isAudioReady && playingSong) syncLiveArrangementMix(playingSong);
    }, [playingSong, isAudioReady]);
    useEffect(() => {
        if (!isAudioReady) return;
        if (songPattern !== null && songBpm !== undefined) {
            let active = true;
            if (!releasePlaylist.current) {
                const timeline = playlistRef.current;
                const loopBar = timeline.loopEnabled ? timeline.loopStart : 0;
                cycleOrigin.current = getPlaylistSchedulerCycle() - Math.max(0, timeline.currentBar - loopBar);
            }
            releasePlaylist.current = true;
            setTempoBpm(songBpm);
            const origin = cycleOrigin.current;
            const code = origin && songPattern !== 'silence' ? `${songPattern}.late(${origin.toFixed(5)})` : songPattern;
            void evalStrudelCode(code).catch(error => {
                if (!active) return;
                setUnlockError(error instanceof Error ? error.message : 'Playback failed.');
                setPreviewingProposal(false);
                updatePlaylist({ ...playlistRef.current, isPlaying: false });
            });
            return () => { active = false; };
        }
        if (releasePlaylist.current) {
            releasePlaylist.current = false;
            // A live session is restored by useSonicSocket when it regains the transport.
            if (!state?.isPlaying) void evalStrudelCode('silence').catch(() => {});
        }
    }, [songPattern, songBpm, isAudioReady, state?.isPlaying, updatePlaylist]);
    // The editor has its own audio layer so a stopped rack cannot silence a manual take.
    const releaseEditorLayer = useCallback(() => {
        cancelEditorStart.current = null;
        editorRequest.current++;
        if (editorLayer.current) {
            editorLayer.current = false;
            codeMixer.release();
            void updateAudioLayer('code-editor', 'silence').catch(() => {});
        }
    }, [codeMixer]);
    const stopEditor = useCallback(() => {
        releaseEditorLayer();
        setPlayingSource(null);
        setEditorPlayback('idle');
    }, [releaseEditorLayer]);
    useEffect(() => releaseEditorLayer, [releaseEditorLayer]);
    useEffect(() => {
        if (state?.isPlaying || arrangement.isPlaying) stopEditor();
    }, [state?.isPlaying, arrangement.isPlaying, stopEditor]);
    const handleRunCode = useCallback(async (source: string, authorized?: () => boolean, auditionBpm = draftTempo, atBarBoundary = false): Promise<'playing' | 'idle' | 'superseded'> => {
        if (authorized && !authorized()) return 'superseded';
        const ticket = ++editorRequest.current;
        const previousLayer = editorLayer.current;
        const routing = routeCodeMixerSource(source);
        const current = () => ticket === editorRequest.current && (!authorized || authorized());
        const activateMix = () => {
            setPlayingSource(source);
            codeMixer.activate(routing.stems);
            setPlayingCodeStems(routing.stems);
            if (typeof auditionBpm === 'number' && auditionBpm >= 40 && auditionBpm <= 240) lockTempoBpm(auditionBpm);
        };
        if (atBarBoundary) {
            if (!previousLayer || !isStudioTransportAudioRunning()) return 'superseded';
            await updateAudioLayer('code-editor', routing.code.trim() || 's("~")', {
                atBarBoundary: true,
                transportStart: { canStart: current, committed: () => {} },
                cycleChange: { current, committed: activateMix },
            });
            return current() ? 'playing' : 'superseded';
        }
        discardVariation();
        transportRequest.current++;
        setStarting(false);
        setUnlockError('');
        const playlist = playlistRef.current;
        if (playlist.isPlaying) updatePlaylist({ ...playlist, isPlaying: false });
        setLocalTransport('stop');
        setTransportMode('PAT');
        if (!source.trim() || source.trim() === 'silence') { stopEditor(); return 'idle'; }
        setEditorPlayback('starting');
        // A timed-out remote start must not leave the editor stuck in Loading.
        if (authorized) cancelEditorStart.current = { owner: authorized, cancel: () => {
            if (ticket !== editorRequest.current) return;
            editorRequest.current++;
            editorLayer.current = previousLayer;
            setEditorPlayback(previousLayer ? 'playing' : 'idle');
        } };
        try {
            const unlocked = isTransportAudioUnlocked() || (!authorized && await startSession());
            if (ticket !== editorRequest.current) return 'superseded';
            if (!unlocked) throw new Error('Audio could not start. Check your output device and run the code again.');
            editorLayer.current = true;
            let committed = false;
            await updateAudioLayer('code-editor', routing.code, {
                transportStart: { canStart: current, committed: () => { committed = true; } },
            });
            if (ticket !== editorRequest.current) return 'superseded';
            if (!committed) {
                editorLayer.current = previousLayer;
                setEditorPlayback(previousLayer ? 'playing' : 'idle');
                return 'superseded';
            }
            activateMix();
            setEditorPlayback('playing');
            return 'playing';
        } catch (error) {
            if (ticket !== editorRequest.current) return 'superseded';
            editorLayer.current = previousLayer;
            setEditorPlayback(previousLayer ? 'playing' : 'idle');
            throw error;
        } finally {
            if (cancelEditorStart.current?.owner === authorized) cancelEditorStart.current = null;
        }
    }, [codeMixer, discardVariation, draftTempo, isTransportAudioUnlocked, setLocalTransport, startSession, stopEditor, updatePlaylist]);

    useEffect(() => {
        if (presentation || !pendingStudioPlaybackRef.current) return;
        const pending = pendingStudioPlaybackRef.current;
        pendingStudioPlaybackRef.current = null;
        setBpm(pending.bpm);
        setTransportMode('PAT');
        void handleRunCode(pending.source, undefined, pending.bpm).catch(() => {});
    }, [handleRunCode, presentation, setBpm]);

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
            setPromptDraft(transcript);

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

    const chatMessages = useMemo(() => messages.map(toStudioChatMessage).filter(message => message !== null).slice(-80), [messages]);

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
            if (!recognitionRef.current) { setSpeechError('Voice input is unavailable in this browser. Type your prompt below.'); return; }
            try {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                stream.getTracks().forEach(track => track.stop());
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


    const isPlaylist = viewMode === 'arrangement';
    const livePlaying = playbackStatus === 'playing';
    const patternArmed = Boolean(state?.isPlaying);
    const playing = previewingProposal || (songMode ? arrangement.isPlaying : editorPlayback === 'playing' || livePlaying);
    const tempo = audition?.bpm ?? (songMode ? arrangement.bpm : state?.bpm || 120);
    const hasSession = hasSessionPatterns(state);
    const sessionSource = useMemo(() => state && hasSession ? buildStrudelCode(state) : null, [state, hasSession]);
    const incomingSource = currentCode.trim() && currentCode !== '// Audio Paused' && currentCode !== 'silence' ? currentCode : null;
    const editorSource = editorDraft ?? incomingSource ?? sessionSource ?? STARTER_SOURCE;
    const visibleEditorSource = editorDraft ?? formatStrudelDisplayCode(editorSource);
    const editorVisible = !presentation && viewMode === 'simple' && (codeTab === 'living' || codeTab === 'source');
    const previewCodeStems = useMemo(() => routeCodeMixerSource(editorSource).stems, [editorSource]);
    // PAT owns its track controls; Code's master and return act on the same physical output.
    useEffect(() => {
        if (viewMode !== 'simple' || !livePlaying || editorLayer.current) return;
        codeMixer.activate([]);
        return () => { if (!editorLayer.current) codeMixer.release(); };
    }, [livePlaying, viewMode, codeMixer]);
    const rackTake = homeTakes.findLast(take => take.state && take.source === editorDraft && take.bpm === draftTempo)?.state;
    const switchDraft = (id: string) => {
        const draft = drafts.items.find(d => d.id === id);
        if (!draft) return;
        saveDrafts({ ...drafts, active: id });
        setCurrentCode(draft.source);
        setSourceRevision(revision => revision + 1);
    };
    const browserVisible = !ssnnWorkspace && (narrow ? drawer === 'browser' : browserDock);
    const assistantVisible = narrow ? drawer === 'assistant' : (assistantDock ?? wide);
    const resizedChatWidth = chatWidth === null ? null : Math.max(minChatWidth, chatWidth);
    const defaultChatWidth = ssnnWorkspace
        ? Math.max(285, Math.min(window.innerWidth * .205, 388))
        : isPlaylist ? Math.max(300, Math.min(window.innerWidth * .205, 390)) : window.innerWidth * .252;
    const trackMixerView = isPlaylist || viewMode === 'simple';
    const mixerInDrawer = mobile || (narrow && landscapePhone);
    const mixerVisible = mixerInDrawer ? drawer === 'mixer' : trackMixerView ? mixerDock : instrumentMixer;
    const [draftTools, setDraftTools] = useState(false);
    const [playlistDraftTools, setPlaylistDraftTools] = useState(false);
    const sourceDirty = Boolean(studioProject.draft || studioProject.multiDraft || arrangementDraftControls.draft || mixer.controls.draft);
    const setAssistant = (open: boolean) => {
        if (narrow) { if (open) setDrawer('assistant'); else closeDrawer(); }
        else { setAssistantDock(open); writeLocal('aether:rightPanelCollapsed', open ? '0' : '1'); }
    };
    const rememberTrigger = () => { lastTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; };
    const toggleBrowser = () => {
        if (ssnnWorkspace) return;
        if (narrow) {
            if (drawer === 'browser') closeDrawer();
            else { lastTrigger.current = browserTrigger.current; setDrawer('browser'); }
        }
        else setBrowserDock(open => !open);
    };
    const toggleMixer = () => {
        if (mixerInDrawer) {
            if (drawer === 'mixer') closeDrawer();
            else { lastTrigger.current = mixerTrigger.current; setDrawer('mixer'); }
        }
        else if (trackMixerView) setMixerDock(!mixerDock);
        else setInstrumentMixer(open => !open);
    };
    const beginPlay = async () => {
        if (previewingProposal) {
            setPreviewingProposal(false);
            if (arrangement.isPlaying) updatePlaylist({ ...arrangement, isPlaying: false, currentBar: beatPosition });
            return;
        }
        if (editorPlayback !== 'idle') { stopEditor(); return; }
        if (!songMode) {
            if (editorVisible && !patternArmed && playbackStatus !== 'loading') {
                unlockStrudelAudioInGesture();
                try { await editorBridge.runFromEditor(visibleEditorSource); }
                catch { setUnlockError('Could not play this code. Check the editor and press Run mix to retry.'); }
                return;
            }
            setLocalTransport(patternArmed || playbackStatus === 'loading' ? 'stop' : 'start');
            return;
        }
        if (arrangement.isPlaying) { updatePlaylist({ ...arrangement, isPlaying: false, currentBar: beatPosition }); return; }
        if (starting) return;
        const ticket = ++transportRequest.current;
        userEdited.current = true;
        setUnlockError('');
        setStarting(true);
        const unlocked = isTransportAudioUnlocked() || await startSession();
        if (ticket !== transportRequest.current) return;
        setStarting(false);
        if (!unlocked) { setUnlockError('Could not start audio. Press Play to retry.'); return; }
        updatePlaylist({ ...playlistRef.current, isPlaying: true });
    };
    const stop = () => {
        stopEditor();
        setPreviewingProposal(false);
        transportRequest.current++;
        setStarting(false);
        if (songMode) {
            if (state?.isPlaying) setLocalTransport('stop');
            updatePlaylist({ ...arrangement, isPlaying: false, currentBar: 0 });
            setBeatPosition(0);
        }
        else setLocalTransport('stop');
    };
    useEffect(() => {
        stopOnHome.current = () => {
            if (playing || patternArmed || starting || editorPlayback !== 'idle') stop();
        };
    });
    const changeTransportMode = (mode: TransportMode) => {
        if (mode === transportMode) return;
        setPreviewingProposal(false);
        stopEditor();
        transportRequest.current++;
        setStarting(false);
        setUnlockError('');
        if (arrangement.isPlaying) updatePlaylist({ ...arrangement, isPlaying: false, currentBar: beatPosition });
        // Cancel both armed playback and a pending unlock without starting the other source.
        if (!songMode || patternArmed) setLocalTransport('stop');
        setTransportMode(mode);
    };
    const undoLastStudioAction = () => {
        while (undoHistory.current.length) {
            const entry = undoHistory.current.pop()!;
            if (entry.type === 'playlist') {
                omitTimelineHistory.current = true;
                const current = playlistRef.current;
                updatePlaylist({ ...entry.before, isPlaying: current.isPlaying, currentBar: Math.min(current.currentBar, entry.before.totalBars - 1) });
                setProjectName(entry.name);
            } else if (entry.type === 'studio') {
                if (latestTrackUndo !== entry.entry) continue;
                controlStudioDraft('undo');
            } else if (entry.type === 'mixerDraft') {
                if (entry.revision !== mixerUndoRevision) continue;
                mixer.controls.undoLastEdit();
            } else entry.restore();
            return true;
        }
        return false;
    };
    const labFiles = useSsnnLabFiles({
        readSession: () => ({ name: projectName, state, arrangement: playlistRef.current, transportMode, ssnn: ssnn.readState() }),
        restoreSession: session => {
            stop();
            stopSsnn();
            omitTimelineHistory.current = true;
            updatePlaylist(session.arrangement);
            setBeatPosition(0);
            setProjectName(session.name);
            setTransportMode(session.transportMode);
            restoreSonicStateSnapshot(session.state);
            ssnn.updateLocal(session.ssnn);
        },
        readPreset: ssnn.readState,
        restorePreset: ssnn.updateLocal,
        duplicatePreset: () => ssnnInstrumentActions.current?.duplicatePreset(),
    });
    useEffect(() => {
        const handleKey = (event: KeyboardEvent) => {
            if (presentation) return;
            if (event.defaultPrevented || event.repeat || event.isComposing) return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.closest('[data-ssnn-menus]')) return;
            if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), #strudel-code-editor, [role="textbox"], [role="slider"]')) return;
            if (event.code === 'Space' && target?.closest(
                'button, summary, [role="button"], [role="menuitem"], [data-studio-chat-dock] :is(a, audio), .ssnn-lab a',
            )) return;
            const key = event.key.toLowerCase();
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
                if (!event.altKey && !event.shiftKey && (event.ctrlKey !== event.metaKey) && key === 'z' && !drawer) {
                    if (undoLastStudioAction()) event.preventDefault();
                }
                // An uppercase L with Shift is also the L shortcut.
                if (key !== 'l' || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
            }
            if (drawer) {
                if ((drawer === 'browser' && event.key === 'F8') || (drawer === 'mixer' && event.key === 'F9')) {
                    event.preventDefault(); closeDrawer();
                }
                return;
            }
            if (target?.closest('[role="dialog"]')) return;
            if (event.code === 'Space') {
                event.preventDefault();
                if (playing || starting || editorPlayback === 'starting' || (!songMode && patternArmed)) stop();
                else void beginPlay();
            } else if (key === 'l') {
                event.preventDefault(); changeTransportMode(songMode ? 'PAT' : 'SONG');
            } else if (event.key === 'F5' || event.key === 'F6') {
                event.preventDefault(); setViewMode(event.key === 'F5' ? 'arrangement' : 'simple');
            } else if (event.key === 'F8') {
                event.preventDefault();
                if (!ssnnWorkspace) toggleBrowser();
            } else if (event.key === 'F9') {
                event.preventDefault(); toggleMixer();
            }
        };
        window.addEventListener('keydown', handleKey, true);
        return () => window.removeEventListener('keydown', handleKey, true);
    });
    const showStudioDraftInCode = () => {
        if (narrow) setAssistant(false);
        setViewMode('simple', 'rack');
        requestAnimationFrame(() => document.getElementById('studio-draft-code')?.focus());
    };
    const submit = (text: string) => {
        const prompt = text.trim();
        if (!prompt || ((isThinking || gardenThinking) && !chatTransport(prompt))) return false;
        variationRequest.current++;
        if (!/^\/view\s+(hub|code|arrange|garden|dj|ssnn|voice)$/i.test(prompt)) {
            rememberTrigger();
            setAssistant(true);
        }
        userEdited.current = true;
        void sendCommand(prompt);
        return true;
    };
    const syncSession = () => {
        if (!state || !hasSession) return;
        if (state.isPlaying) setLocalTransport('stop');
        updatePlaylist({ ...createArrangementFromSession(state, arrangement, 'explicit-sync'), isPlaying: false, currentBar: 0 });
        setBeatPosition(0); setProjectName('Session arrangement'); setTransportMode('SONG'); setViewMode('arrangement');
    };
    const chatDrafts = <><StudioDraftPanel {...studioDraftProps} placement="chat" onShowCode={showStudioDraftInCode}/><MixerDraftPanel {...mixer.controls}/></>;
    const editLiveGain = (id: InstrumentType, value: number) => {
        const previous = state?.tracks[id]?.volume ?? 1;
        if (previous === value) return;
        rememberEdit({ type: 'liveControl', restore: () => setVolume(id, previous) }); setVolume(id, value);
    };
    const editLiveFx = (id: InstrumentType, effect: keyof NonNullable<TrackState['fx']>, value: number) => {
        const previous = state?.tracks[id]?.fx?.[effect] ?? (effect === 'speed' || effect === 'pitch' ? 0.5 : 0);
        if (previous === value) return;
        rememberEdit({ type: 'liveControl', restore: () => setTrackFx(id, effect, previous) }); setTrackFx(id, effect, value);
    };
    const muteLiveTrack = (id: InstrumentType) => {
        const before = Boolean(state?.tracks[id]?.muted);
        rememberEdit({ type: 'liveControl', restore: () => {
            if (liveStateRef.current?.tracks[id]?.muted !== before) toggleMute(id);
        } });
        toggleMute(id);
    };
    const soloLiveTrack = (id: InstrumentType) => {
        const before = Boolean(state?.tracks[id]?.solo);
        rememberEdit({ type: 'liveControl', restore: () => {
            if (Boolean(liveStateRef.current?.tracks[id]?.solo) !== before) toggleSoloTrack(id);
        } });
        toggleSoloTrack(id);
    };
    const liveMixer = <><div className="wb-mixer-mode-title"><SlidersHorizontal/>Channel Mixer · PAT</div><StudioLiveMixer tracks={state?.tracks} selectedTrack={selectedTrack} onSelectTrack={setSelectedTrack}
        metering={isAudioReady && mixerVisible} onMute={muteLiveTrack}
        onSolo={soloLiveTrack}
        onVolumeChange={editLiveGain} onTrackFx={editLiveFx}/></>;
    const codeLab = <LiveSoundLaboratory analyser={analyser} playing={playing} tracks={state?.tracks}
        selectedTrack={selectedTrack} onSelectTrack={setSelectedTrack} onVolumeChange={editLiveGain}
        onMute={muteLiveTrack} onSolo={soloLiveTrack} mixer={codeMixer}
        codeStems={editorPlayback === 'playing' ? playingCodeStems : livePlaying ? null : previewCodeStems}
        reducedMotion={Boolean(reducedMotion)}/>;
    const readChannelLevel = useCallback((id: string) => {
        if (!isAudioReady) return null;
        const current = audition ?? playlistRef.current;
        const lanes = current.groups.flatMap(group => group.lanes);
        const laneIndex = lanes.findIndex(item => item.id === id);
        if (laneIndex < 0) return null;
        const lane = lanes[laneIndex];
        if (songMode || audition) {
            if (!current.isPlaying && !audition) return null;
            const level = readArrangementLaneLevel(lane, laneIndex);
            return level ? { rms: Math.pow(10, level.rmsDbfs / 20), peakDbfs: level.peakDbfs } : null;
        }
        if (!livePlaying || lane.type === 'audio' || lane.type === 'synth') return null;
        const level = readStudioStemLevel(lane.type);
        return level ? { rms: Math.pow(10, level.rmsDbfs / 20), peakDbfs: level.peakDbfs } : null;
    }, [audition, songMode, isAudioReady, livePlaying]);
    const arrangeGardenPattern = useCallback((track: InstrumentType, pattern: string) => {
        const playlist = playlistRef.current;
        const lane = playlist.groups.flatMap(group => group.lanes).find(lane => lane.type === track);
        if (!lane) return { ok: false, message: 'Add a ' + track + ' lane in Arrange first.' };
        const id = 'garden-clip-' + track;
        const previous = lane.clips.find(clip => clip.id === id);
        if (previous?.pattern === pattern) return { ok: true, message: 'This patch is already in Arrange.' };
        const start = lane.clips.reduce((end, clip) => Math.max(end, clip.startBar + clip.lengthBars), 0);
        const clip = previous ? { ...previous, pattern } : {
            id, name: 'Garden ' + track, startBar: start, lengthBars: 4,
            pattern, color: lane.color, muted: false, gain: 1,
        };
        const clips = previous ? lane.clips.map(item => item.id === id ? clip : item) : [...lane.clips, clip];
        const next = { ...playlist, totalBars: Math.max(playlist.totalBars, clip.startBar + clip.lengthBars), groups: playlist.groups.map(group => ({
            ...group, lanes: group.lanes.map(item => item.id === lane.id ? { ...item, clips } : item),
        })) };
        playlistRef.current = next;
        updatePlaylist(next);
        return { ok: true, message: 'Applied to ' + lane.name + ' at bar ' + (clip.startBar + 1) + '. Use Undo to restore the playlist.' };
    }, [updatePlaylist]);
    const exportProjectJson = useCallback(() => {
        const json = exportArrangementProjectJson(playlistRef.current, projectName);
        triggerFileDownload(json, `${slugifyFilename(projectName)}.strudel-project.json`, 'application/json');
    }, [projectName]);
    const exportStrudelScore = useCallback(() => {
        const code = buildArrangementCode(playlistRef.current);
        const content = exportArrangementStrudelFile(playlistRef.current, code, projectName);
        triggerFileDownload(content, `${slugifyFilename(projectName)}.strudel.js`, 'text/javascript');
    }, [projectName]);
    const bounceArrangementWav = useCallback(async () => {
        try {
            const wav = await bounceArrangementToWav(playlistRef.current);
            triggerFileDownload(wav, `${slugifyFilename(projectName)}.wav`, 'audio/wav');
        } catch {
            setSpeechError('Could not bounce stereo WAV in this browser.');
        }
    }, [projectName]);
    const importProjectJsonFile = useCallback((file: File) => {
        void file.text().then(raw => {
            const parsed = parseArrangementProjectJson(raw);
            if (!parsed.ok) {
                setSpeechError(parsed.error);
                return;
            }
            setSpeechError('');
            setProjectName(parsed.projectName);
            updatePlaylist(parsed.arrangement);
        }).catch(() => {
            setSpeechError('Could not read the selected project file.');
        });
    }, [updatePlaylist]);
    const browser = <ProjectBrowser projectName={projectName} arrangement={arrangement} onChoose={submit} onClose={toggleBrowser}
        selectedTrack={viewMode === 'simple' ? selectedTrack : undefined}
        tracks={viewMode === 'simple' ? state?.tracks : undefined}
        onMuteTrack={viewMode === 'simple' ? muteLiveTrack : undefined}
        onSoloTrack={viewMode === 'simple' ? soloLiveTrack : undefined}
        projectActions={[
            { label: 'Open Arrange', onSelect: () => setViewMode('arrangement') },
            { label: 'Sync session to Playlist', onSelect: syncSession, disabled: !hasSession },
            { label: 'Export project (.json)', onSelect: exportProjectJson },
            { label: 'Export Strudel (.js)', onSelect: exportStrudelScore },
            { label: 'Bounce stereo WAV', onSelect: () => void bounceArrangementWav() },
        ]}
        addChannelActions={ARRANGEMENT_LANE_CHOICES.map(({ type, name }) => ({
            label: name,
            disabled: arrangement.groups.length === 0,
            onSelect: () => {
                const result = dispatchArrangementCommand(playlistRef.current, {
                    type: 'add_lane', laneId: crypto.randomUUID(), laneType: type, name,
                });
                if (result.ok && result.changed) {
                    playlistRef.current = result.arrangement;
                    updatePlaylist(result.arrangement);
                }
            },
        }))}
        readChannelLevel={isAudioReady && (audition || (songMode ? arrangement.isPlaying : livePlaying)) ? readChannelLevel : undefined}
        channelActions={laneId => {
            const role = arrangement.groups.flatMap(group => group.lanes).find(lane => lane.id === laneId)?.type;
            if (!role || role === 'synth' || role === 'audio') return [];
            return [{label: 'Open channel rack', onSelect: () => { setSelectedTrack(role); setViewMode('simple', 'rack'); }}];
        }}
        onTrack={track => { setSelectedTrack(track); if (viewMode !== 'simple') setViewMode('simple', 'living'); }}/>;
    const finishVariation = (apply = false) => {
        variationRequest.current++;
        if (variation === 'auditioning') {
            if (apply) keepVariation(); else revertVariation();
        }
        if (variationStartedTransport.current) setLocalTransport('stop');
        variationStartedTransport.current = false;
    };
    const listenVariation = async () => {
        const request = ++variationRequest.current;
        if (!isTransportAudioUnlocked() && !await startSession()) return;
        if (request !== variationRequest.current) return;
        const playlist = playlistRef.current;
        if (playlist.isPlaying) updatePlaylist({ ...playlist, isPlaying: false, currentBar: beatPosition });
        stopEditor();
        setTransportMode('PAT');
        auditionVariation();
        variationStartedTransport.current = !liveStateRef.current?.isPlaying;
        if (variationStartedTransport.current) setLocalTransport('start');
    };
    const testAudioOutput = async () => {
                const ctx = new AudioContext();
                try {
                    await ctx.resume();
                    const oscillator = ctx.createOscillator();
                    const gain = ctx.createGain();
                    gain.gain.setValueAtTime(0.055, ctx.currentTime);
                    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
                    oscillator.connect(gain).connect(ctx.destination);
                    oscillator.onended = () => { void ctx.close(); };
                    oscillator.start(); oscillator.stop(ctx.currentTime + 0.24);
                } catch { await ctx.close(); setSpeechError('Audio output is unavailable. Check your device and retry.'); }
            };
    const chatTools = <>
        {hasSession && <div className="wb-preview-controls"><span>Session preview</span><button type="button" aria-label={livePlaying ? 'Stop session preview' : 'Play session preview'} onClick={() => setLocalTransport(livePlaying ? 'stop' : 'start')}>{livePlaying ? <Square/> : <Play/>}{livePlaying ? 'Stop' : 'Play'}</button></div>}
        {hasSession && <button className="wb-sync" onClick={syncSession}><Layers/>Sync session to Playlist</button>}
        {viewMode === 'arrangement' && (
            <label className="wb-auto-apply-toggle" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#eef2eb', cursor: 'pointer', padding: '4px 2px' }}>
                <input
                    type="checkbox"
                    checked={autoApplyArrange}
                    onChange={e => setAutoApplyArrange(e.target.checked)}
                />
                <span>Auto-apply AI edits direct to board</span>
            </label>
        )}
        {viewMode !== 'hub' && <details className="wb-reviews" open={draftTools || sourceDirty} onToggle={e => setDraftTools(e.currentTarget.open)}>
            <summary>Draft review {sourceDirty && <i/>}</summary>{chatDrafts}
        </details>}
        <details className="wb-help" open={isHelpOpen} onToggle={e => setIsHelpOpen(e.currentTarget.open)}>
            <summary><CircleHelp/>Voice guide &amp; session tools</summary>
            <button onClick={() => void startSession()}>Initialize audio</button>
            <button type="button" onClick={testAudioOutput}>Test audio output</button>
            <p>Use the microphone to dictate, edit the transcript, then send it. Type a genre, BPM, or a change such as “thin out the hi-hats”.</p>
            <p><code>/view code</code> opens the rack. <code>/voice list</code> lists vocal effects. <code>/mix</code> prepares a mixer draft.</p>
        </details>
    </>;
    const activeMusicalKey = gardenView?.musicalKey ?? (songMode ? arrangement.scale : state?.scale) ?? 'C minor';
    const writeEditorSource = (source: string, bpm?: number) => {
        const written = setEditorDraft(source, bpm);
        setCurrentCode(source);
        setSourceRevision(value => value + 1);
        return written;
    };
    const readPairedDocument = () => {
        const { active, items } = draftsRef.current;
        const doc = items.find(item => item.id === active);
        return { id: draftRoom + '/' + active, source: doc?.source ?? formatStrudelDisplayCode(editorSource),
            bpm: doc?.bpm ?? tempo, rackPlaying: livePlaying && !editorLayer.current };
    };
    const pairedControlPort: BrowserControlPort = {
        read: readPairedDocument,
        strips: codeMixer.snapshot,
        setStrips: changes => codeMixer.setStrips(changes),
        write(source, authorized) {
            const written = writeEditorSource(source);
            if (!editorLayer.current) return;
            const fresh = () => {
                const { active, items } = draftsRef.current;
                const doc = items.find(item => item.id === active);
                return authorized() && active === written.documentId && codeDraftRevision(doc) === written.revision;
            };
            void handleRunCode(source, fresh, readPairedDocument().bpm, true).catch(error => {
                setUnlockError(error instanceof Error ? error.message : 'Could not update the playing loop.');
            });
        },
    };
    const editorBridge = useCodeEditorBridge({
        room: draftRoom, documentId: selectedDraft?.id ?? 'live', label: selectedDraft?.label ?? 'Live editor',
        revision: codeDraftRevision(selectedDraft), source: visibleEditorSource,
        view: presentation ? 'home' : viewForMode(viewMode),
        visible: editorVisible, playingSource,
        bpm: draftTempo ?? tempo, key: activeMusicalKey, editorPlayback, transport: effectiveTransport,
        audioUnlocked: isTransportAudioUnlocked, write: writeEditorSource, run: handleRunCode, stop: stopEditor,
        cancelStart: owner => {
            if (cancelEditorStart.current?.owner !== owner) return;
            cancelEditorStart.current.cancel();
            cancelEditorStart.current = null;
        },
        meter: () => readStudioMixerLevels(getStudioMasterAnalyser())?.master,
    });
    const restoreCodingAudition = useRef<(() => void) | null>(null);
    useCodingEditorBinding(codingEditorRef, presentation, {
        read() {
            const { active, items } = draftsRef.current;
            const doc = items.find(item => item.id === active);
            return { documentId: 'studio/' + draftRoom + '/' + active, revision: codeDraftRevision(doc),
                source: doc?.source ?? formatStrudelDisplayCode(editorSource), selectedStem: explicitlySelectedStem.current,
                bpm: doc?.bpm ?? tempo, musicalKey: activeMusicalKey, playing: editorPlayback === 'playing' || playing,
                applyInWorkspace: viewMode === 'simple',
                lastError: editorBridge.lastError() || playbackError || undefined };
        },
        write: (source, bpm) => { writeEditorSource(source, bpm); },
        updatePlaying: async (source, bpm, fresh) => {
            if (viewMode !== 'simple' || !editorLayer.current || editorPlayback !== 'playing' || !fresh()) return;
            await handleRunCode(source, fresh, bpm, true);
        },
        unlock: async gesture => {
            if (isStudioTransportAudioRunning()) return true;
            if (!gesture) return false;
            unlockStrudelAudioInGesture();
            return startSession();
        },
        audition: async (source, bpm, fresh) => {
            const resume = editorPlayback === 'playing' ? () => { void handleRunCode(editorSource).catch(() => {}); }
                : playlistRef.current.isPlaying ? () => updatePlaylist({ ...playlistRef.current, isPlaying: true })
                : liveStateRef.current?.isPlaying ? () => setLocalTransport('start') : undefined;
            const result = await handleRunCode(source, fresh, bpm);
            if (result === 'playing') restoreCodingAudition.current = () => {
                stopEditor();
                setTempoBpm(tempo);
                resume?.();
            };
            return result === 'playing';
        },
        stop: () => {
            const restore = restoreCodingAudition.current;
            restoreCodingAudition.current = null;
            restore?.();
        },
        transport(action) {
            restoreCodingAudition.current = null;
            if (action === 'stop') stop();
            else if (!playing && !patternArmed && !starting && editorPlayback === 'idle') void beginPlay();
        },
    });
    const codingCard = codingStatus === 'Requesting' ? <div role="status" className={vibeStyles.request}>
        <span>Preparing a take · {CODING_REQUEST_LIMIT_MS / 1000} s limit</span>
        <button type="button" className="optical-key optical-key--secondary" onClick={cancelCodingRequest}>Cancel request</button>
    </div> : (codingReview || codingFailure) && <CodingReviewCard
        review={codingReview} failure={codingFailure} busy={isThinking} onPreview={previewCodingDraft}
        onApply={applyCodingDraft} onPlay={playCodingDraft} onUndo={undoCodingDraft}
        onDismiss={discardCodingDraft} onRetry={retryCodingRequest} onLocal={tryBuiltInTake}/>;
    const activeCodeDraft = studioProject.draft;
    const codeRefinementCard = viewMode === 'simple' && (activeCodeDraft || variation === 'ready' || variation === 'auditioning') ? (
        <CodeRefinementCard
            title={activeCodeDraft
                ? `${activeCodeDraft.trackId === 'bass' ? 'Bassline' : CHANNEL_NAMES[activeCodeDraft.trackId]} refinement`
                : `${selectedTrack === 'bass' ? 'Bassline' : CHANNEL_NAMES[selectedTrack]} refinement`}
            trackLabel={activeCodeDraft ? CHANNEL_NAMES[activeCodeDraft.trackId] : CHANNEL_NAMES[selectedTrack]}
            code={activeCodeDraft ? activeCodeDraft.source : (state?.tracks[selectedTrack]?.pattern || editorSource)}
            auditioning={activeCodeDraft ? studioAuditioning : variation === 'auditioning'}
            onListen={activeCodeDraft
                ? () => controlStudioDraft('audition')
                : (variation === 'ready' ? () => void listenVariation() : () => finishVariation())}
            onApply={activeCodeDraft
                ? () => controlStudioDraft('apply')
                : () => finishVariation(true)}
            onDiscard={activeCodeDraft
                ? () => controlStudioDraft('discard')
                : () => { finishVariation(); discardVariation(); }}
        />
    ) : null;
    const chatContents = <StudioChatDock mode={viewMode === 'djmixer' ? 'dj' : 'strudel'} messages={chatMessages}
        subtitle={viewMode === 'simple' ? 'AI music coding assistant' : ssnnWorkspace ? 'SSNN preset assistant' : undefined}
        bpm={gardenView?.bpm ?? tempo} scale={activeMusicalKey}
        connected={viewMode === 'simple' ? undefined : isConnected}
        instrument={gardenView?.track ?? (viewMode === 'arrangement' ? 'Arrange' : viewMode === 'simple' ? CHANNEL_NAMES[selectedTrack] : undefined)}
        gardenCard={gardenCard}
        codeCard={codingCard || codeRefinementCard}
        quickSuggestions={viewMode === 'arrangement' ? ARRANGE_QUICK_SUGGESTIONS : viewMode === 'simple' ? VIBECODER_QUICK_SUGGESTIONS : ssnnWorkspace ? SSNN_QUICK_SUGGESTIONS : undefined}
        menuTools={chatTools}
        placeholder={gardenActive ? 'Describe how you want this sound to evolve…' : viewMode === 'arrangement' ? 'Describe how you want to evolve the arrangement...' : viewMode === 'simple' ? 'Describe the music you want to code…'
            : ssnnWorkspace ? 'Ask about SSNN presets or your mix…' : undefined}
        djActions={djActions}
        draft={promptDraft} onDraftChange={setPromptDraft} onSend={submit} onClose={() => setAssistant(false)}
        busy={isThinking || isRefining || gardenThinking} inputRef={inputRef} inputId={narrow ? 'mobile-command-input' : 'command-input'} error={speechError}
        preview={(viewMode === 'djmixer' ? djPreview : null) ?? (!codeRefinementCard && (variation === 'ready' || variation === 'auditioning') ? {
            label: 'Strudel variation', listening: variation === 'auditioning',
            onListen: variation === 'ready' ? listenVariation : () => finishVariation(),
            onApply: variation === 'auditioning' ? () => finishVariation(true) : undefined, applyLabel: 'Apply variation',
            onDiscard: () => { finishVariation(); discardVariation(); },
        } : null)}
        arrangeCard={pendingArrangementProposal || lastArrangementPatch || lastRhythmReport
            ? <ArrangeChatCard
                patch={pendingArrangementProposal ? pendingArrangementProposal.patch : lastArrangementPatch}
                report={pendingArrangementProposal ? pendingArrangementProposal.rhythmReport : lastRhythmReport}
                staged={Boolean(pendingArrangementProposal)}
                previewing={previewingProposal}
                onPreview={pendingArrangementProposal ? () => void toggleProposalPreview() : undefined}
                onApplyPatch={pendingArrangementProposal ? () => commitArrangementProposal(pendingArrangementProposal) : undefined}
                onDiscardPatch={pendingArrangementProposal ? discardArrangementProposal : undefined}
                onUndo={() => { undoLastStudioAction(); }}
                onApplyTempo={applyRecommendedTempo}
                onDismiss={dismissRhythmReport}
            />
            : null}/>;
    const promptBar = (inChat = false) => {
        if (!inChat && mobile && !landscapePhone && portraitPromptCollapsed) {
            return (
                <div className="wb-prompt-reopen-bar">
                    <button
                        type="button"
                        className="wb-prompt-reopen"
                        aria-label="Show prompt bar"
                        onClick={() => setPortraitPromptCollapsed(false)}
                    >
                        <MessageSquare size={15} aria-hidden="true" />
                        <span>Chat / Generate</span>
                    </button>
                </div>
            );
        }
        return (
            <form className="wb-prompt" onSubmit={e => {
                e.preventDefault();
                if (submit(promptDraft)) setPromptDraft('');
            }}>
                {!inChat && <button type="button" className="wb-chat-launch" title="Open Strudel chat" aria-label="Studio assistant"
                    onClick={() => { rememberTrigger(); setAssistant(true); }}><MessageSquare/><span>Chat</span></button>}
                <input name="music-prompt" ref={inputRef} id={inChat && narrow ? 'mobile-command-input' : 'command-input'}
                    value={promptDraft} onChange={e => setPromptDraft(e.currentTarget.value)}
                    aria-label="Chat command input" autoComplete="off" placeholder="e.g. a dusty Rhodes beat at 86 BPM"/>
                <button type="button" className="wb-voice-input" onClick={() => void toggleRecording()} aria-label={isRecording ? 'Stop listening' : 'Start voice input'} aria-pressed={isRecording}>{isRecording ? <MicOff/> : <Mic/>}</button>
                <button className="wb-generate" type="submit" disabled={isThinking && !chatTransport(promptDraft)} title="Send prompt"><Send/>{inChat ? 'Send' : 'Generate'}</button>
                {!inChat && mobile && !landscapePhone && (
                    <button
                        type="button"
                        className="wb-prompt-collapse"
                        aria-label="Collapse prompt bar"
                        title="Hide prompt bar"
                        onClick={() => setPortraitPromptCollapsed(true)}
                    >
                        <ChevronDown size={15} aria-hidden="true" />
                    </button>
                )}
            </form>
        );
    };
    const navOrder: ViewMode[] = ['arrangement', 'simple', 'garden', 'djmixer', 'ssnn', 'voice', 'hub'];
    const currentBeat = Math.floor((beatPosition % 1) * arrangement.timeSignature.beats + 0.001) + 1;
    const [masterRecording, setMasterRecording] = useState(false);
    const masterRecorderRef = useRef<{ recorder: MediaRecorder; dest: MediaStreamAudioDestinationNode; source: AudioNode } | null>(null);
    const toggleMasterRecord = useCallback(async () => {
        const activeRec = masterRecorderRef.current;
        if (activeRec) {
            try { activeRec.recorder.stop(); } catch { /* ignore */ }
            try { activeRec.source.disconnect(activeRec.dest); } catch { /* ignore */ }
            masterRecorderRef.current = null;
            setMasterRecording(false);
            return;
        }
        if (!isTransportAudioUnlocked() && !await startSession()) return;
        const masterAnalyser = getStudioMasterAnalyser();
        const ctx = masterAnalyser?.context;
        if (!masterAnalyser || !(ctx instanceof AudioContext) || typeof MediaRecorder === 'undefined') {
            setSpeechError('Live audio recording requires an unlocked Web Audio session.');
            return;
        }
        try {
            const dest = ctx.createMediaStreamDestination();
            masterAnalyser.connect(dest);
            const chunks: BlobPart[] = [];
            const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : undefined;
            const recorder = mimeType ? new MediaRecorder(dest.stream, { mimeType }) : new MediaRecorder(dest.stream);
            recorder.ondataavailable = ev => { if (ev.data.size > 0) chunks.push(ev.data); };
            recorder.onstop = () => {
                if (chunks.length > 0) {
                    const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'strudelai-take'}.webm`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 4000);
                }
            };
            recorder.start();
            masterRecorderRef.current = { recorder, dest, source: masterAnalyser };
            setMasterRecording(true);
            if (!playing) void beginPlay();
        } catch {
            setSpeechError('Unable to arm live audio recorder in this browser.');
        }
    }, [beginPlay, isTransportAudioUnlocked, playing, projectName, startSession]);
    useEffect(() => () => {
        const activeRec = masterRecorderRef.current;
        if (!activeRec) return;
        try { activeRec.recorder.stop(); } catch { /* ignore */ }
        try { activeRec.source.disconnect(activeRec.dest); } catch { /* ignore */ }
        masterRecorderRef.current = null;
    }, []);
    const openHome = () => {
        stopOnHome.current();
        const url = studioHomeUrl(new URL(location.href));
        if (location.href !== url.href) history.pushState(null, '', url.href);
        setSsnnInspectorOpen(false);
        setDrawer(null);
        setPresentation(true);
    };
    const labMenus: Record<'File' | 'Edit' | 'Window', SsnnLabMenuItem[]> = {
        File: [
            { label: 'Open session…', icon: FolderOpen, select: labFiles.openSession },
            { label: 'Save session', icon: Save, select: labFiles.saveSession },
            { label: 'Open SSNN preset…', icon: FolderOpen, select: labFiles.openPreset },
            { label: 'Save SSNN preset', icon: Save, select: labFiles.savePreset },
        ],
        Edit: [
            { label: 'Duplicate preset', icon: Copy, select: labFiles.duplicatePreset },
            { label: 'Undo Studio edit', icon: Undo2, select: undoLastStudioAction },
        ],
        Window: [
            { label: 'Living Neural Network', icon: Brain, select: () => setSsnnInspectorOpen(true) },
            { label: assistantVisible ? 'Hide Strudel chat' : 'Show Strudel chat', icon: MessageSquare, select: opener => {
                if (!assistantVisible) lastTrigger.current = opener;
                setAssistant(!assistantVisible);
            } },
            { label: 'Home', icon: House, select: openHome },
            ...navOrder.map(mode => ({
                label: VIEW_MODE_META[mode].label,
                icon: VIEW_MODE_META[mode].Icon,
                current: mode === viewMode,
                select: () => setViewMode(mode),
            })),
        ],
    };
    const submitHome = async (prompt: string, beginCue: BeginHomeCue) => {
        if (chatTransport(prompt)) { await sendHomeRequest(prompt); return; }
        if (!prompt.trim() || pendingHome.current || isThinking) return;
        setHomeError('');
        if (/^\/view(?:\s|$)/i.test(prompt.trim())) { void sendCommand(prompt); return; }
        pendingHome.current = true;
        lastHomeRequest.current = prompt;
        setQueuedHomeTake(null);
        const base = useWorkstationStore.getState();
        let finishCue: ReturnType<BeginHomeCue> | undefined;
        let take: HomeTake | undefined;
        try {
            const result = await sendHomeRequest(prompt, homeAgentContext(base));
            if (result) {
                const received = { ...result, id: crypto.randomUUID(), prompt, label: prompt };
                const current = useWorkstationStore.getState();
                if (base.code === base.appliedCode && homeScoreMatches(base, current) && current.transportBridge === base.transportBridge) {
                    finishCue = beginCue();
                    take = received;
                    setSelectedTake(homeTakes.length);
                    setHomeTakes(previous => [...previous, received]);
                } else {
                    setQueuedHomeTake(received);
                }
            }
        } catch (problem) {
            setHomeError(problem instanceof Error ? problem.message : 'Unable to generate music. Try again.');
        } finally {
            pendingHome.current = false;
            finishCue?.(take);
        }
    };
    const syncHomeOledToStudioDraft = (targetMode?: ViewMode) => {
        const ws = useWorkstationStore.getState();
        const liveCode = ws.code.trim();
        if (liveCode && ws.code !== DEFAULT_WORKSTATION_CODE) {
            saveDrafts(openHomeTake(drafts, editorSource, ws.code, ws.bpm));
            setCurrentCode(ws.code);
            setSourceRevision(value => value + 1);
        }
        if (ws.isPlaying) {
            const effBpm = Math.round(effectiveWorkstationBpm(ws.bpm, ws.pitchRatio));
            const liveSource = (ws.appliedCode || ws.code).trim();
            if (liveSource && liveSource !== 'silence') {
                if (targetMode === 'djmixer') {
                    setLiveDjHandoff({
                        id: `handoff_${Date.now()}`,
                        name: `Live Turntable · ${ws.activeTakeLabel || 'Home Mix'}`,
                        bpm: effBpm,
                        pattern: liveSource,
                        autoPlay: true,
                    });
                } else {
                    pendingStudioPlaybackRef.current = { source: liveSource, bpm: effBpm };
                }
            }
        }
    };
    const homeStoreCode = useWorkstationStore(s => s.code);
    const homeStoreBpm = useWorkstationStore(s => s.bpm);
    const homeStorePitch = useWorkstationStore(s => s.pitchRatio);
    const homeStoreLabel = useWorkstationStore(s => s.activeTakeLabel);
    const liveDjPatterns = useMemo<DjLivePatternSource[]>(() => {
        const items: DjLivePatternSource[] = [];
        const seen = new Set<string>();
        const pushUnique = (entry: DjLivePatternSource) => {
            const norm = entry.pattern.trim();
            if (!norm || norm === 'silence' || norm === '// Audio Paused' || seen.has(norm)) return;
            seen.add(norm);
            items.push({ ...entry, pattern: norm });
        };
        pushUnique({
            id: 'live_home_workstation',
            name: `Live Turntable · ${homeStoreLabel || 'Home Mix'}`,
            bpm: Math.round(effectiveWorkstationBpm(homeStoreBpm, homeStorePitch)),
            pattern: homeStoreCode,
            badge: 'LIVE SESSION',
        });
        const codeSource = (editorDraft ?? editorSource).trim();
        pushUnique({
            id: `live_code_${selectedDraft?.id ?? 'workspace'}`,
            name: `VibeCoder · ${selectedDraft?.label ?? 'Live Draft'}`,
            bpm: Math.round(draftTempo ?? tempo),
            pattern: codeSource,
            badge: 'CODE DRAFT',
        });
        for (const take of homeTakes.slice(-3).reverse()) {
            pushUnique({
                id: `live_take_${take.id}`,
                name: `AI Take · ${(take.label || take.prompt || 'Take').slice(0, 34)}`,
                bpm: Math.round(take.bpm || 120),
                pattern: take.displayCode || take.source,
                badge: 'AI TAKE',
            });
        }
        return items;
    }, [draftTempo, editorDraft, editorSource, homeStoreBpm, homeStoreCode, homeStoreLabel, homeStorePitch, homeTakes, selectedDraft?.id, selectedDraft?.label, tempo]);
    if (presentation) return <StudioPresentation unlock={startSession} messages={chatMessages}
        handoffRef={homeAudioHandoffRef}
        codingCard={codingCard} log={logLocalExchange} queuedTake={queuedHomeTake} discardQueuedTake={() => setQueuedHomeTake(null)}
        loadQueuedTake={beginCue => {
            if (!queuedHomeTake) return;
            const finish = beginCue();
            setSelectedTake(homeTakes.length);
            setHomeTakes(previous => [...previous, queuedHomeTake]);
            setQueuedHomeTake(null);
            finish(queuedHomeTake);
        }}
        settings={<StudioSettingsPopover quality={quality} onQualityChange={useGardenStore.getState().setQuality}
            reducedMotion={reducedMotion} onReducedMotionChange={useGardenStore.getState().setReducedMotion}
            onTestAudio={testAudioOutput} chatOpen={false}
            onToggleChat={() => document.getElementById('home-music-request')?.focus()}/>}
        draft={promptDraft} onDraftChange={setPromptDraft} onSubmit={submitHome} onRetry={beginCue => void submitHome(lastHomeRequest.current, beginCue)}
        busy={isThinking} error={homeError} results={homeTakes} result={homeTakes[selectedTake]} onSelect={setSelectedTake}
        onOpenStudio={() => { syncHomeOledToStudioDraft('arrangement'); setViewMode('arrangement'); }}
        onOpenView={view => {
            const map = { code: 'simple', arrange: 'arrangement', garden: 'garden', hub: 'hub' } as const;
            syncHomeOledToStudioDraft(map[view]);
            if (view === 'code') setTransportMode('PAT');
            setViewMode(map[view]);
        }}
        onSeeCode={(source, result) => {
        if (useWorkstationStore.getState().isPlaying) {
            pendingStudioPlaybackRef.current = { source, bpm: Math.round(result.bpm || 120) };
        }
        saveDrafts(openHomeTake(drafts, editorSource, source, result.bpm));
        setCurrentCode(source);
        setSourceRevision(value => value + 1);
        setTransportMode('PAT');
        setViewMode('simple');
    }}/>;
    return <GardenComparisonContext.Provider value={gardenComparison}><div className="wb-studio wb-botanical" data-workspace={viewMode} data-landscape-compact={landscapePhone ? 'true' : undefined} data-compact-phone={compactPhone ? 'true' : undefined} onMouseOver={e => displayHint(e.target)} onFocus={e => displayHint(e.target)}
        onBlur={e => displayHint(e.relatedTarget)} onMouseLeave={() => displayHint(document.activeElement)}>
        <link rel="icon" href={GROOVE_ICON}/>
        <DjBenchmarkHud/>
        <StudioTopBar transportAttributes={{
            'data-transport-mode': transportMode,
            'data-studio-main-transport': effectiveTransport,
            'data-studio-transport-armed': String(state?.isPlaying === true || editorPlayback !== 'idle'),
            'data-g3d-region': 'topbar',
        }}
        brand={<div className="wb-brand"><GrooveMark size={30}/><strong>Strudel<span>AI</span></strong>{!ssnnWorkspace && <button type="button" className="wb-project-pill" title="Open Arrangement" onClick={() => setViewMode('arrangement')}><span>{projectName}</span><ChevronDown aria-hidden="true"/></button>}</div>}
        nav={ssnnWorkspace ? <SsnnLabMenus groups={labMenus} onExitToStudio={() => setViewMode('arrangement')}/> : <nav className="wb-tabs" aria-label="Studio workspaces"><button type="button" aria-label="Home" onClick={openHome}><House/><span>Home</span></button>{navOrder.map(mode => {
            const { Icon, label } = VIEW_MODE_META[mode];
            return <button key={mode} data-hint={'Open ' + VIEW_MODE_META[mode].title} data-shortcut={mode === 'arrangement' ? 'F5' : mode === 'simple' ? 'F6' : ''} aria-label={label} aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)}><Icon/><span>{label}</span></button>;
        })}</nav>}
        transport={<> <div className="wb-hint" data-studio-hint><FlHintBar mode={transportMode} onModeChange={changeTransportMode}
                hintText={hint.text || (songMode ? 'Playlist transport' : 'Channel pattern transport')} shortcutHint={hint.shortcut}/></div>
            <div className="wb-transport-controls" aria-label={songMode ? 'Arrangement transport' : 'Live session transport'}>
                <button className="wb-play" data-hint={songMode ? "Play / Pause arrangement" : "Play / Pause pattern"} data-shortcut="Space" data-running={playing} title={(playing || (!songMode && patternArmed)) ? 'Pause' : 'Play'} aria-label={(playing || (!songMode && patternArmed)) ? 'Pause' : 'Play'} disabled={starting}
                    onClick={() => void beginPlay()}>{(playing || (!songMode && patternArmed)) ? <PauseIcon/> : <Play fill="currentColor"/>}</button>
                <button data-hint={songMode ? "Stop arrangement" : "Stop pattern"} title="Stop" aria-label="Stop" onClick={stop}><Square fill="currentColor"/></button>
                <button type="button" className="wb-record" data-hint={masterRecording ? "Stop and save live recording" : "Record live master output"} title={masterRecording ? "Stop recording" : "Record live audio"} aria-label={masterRecording ? "Stop recording" : "Record"} aria-pressed={masterRecording} onClick={() => void toggleMasterRecord()}><Circle size={12} fill="currentColor"/></button>
                <button type="button" data-hint="Undo last edit" data-shortcut="Ctrl+Z" title="Undo" aria-label="Undo" onClick={() => { undoLastStudioAction(); }}><Undo2 size={15}/></button>
                {(unlockError || playbackStatus === 'error') && <div className="wb-transport-retry" role="alert">
                    <button type="button" title={unlockError || playbackError} onClick={() => { if (songMode || editorVisible) void beginPlay(); else setLocalTransport('start'); }}>Retry audio</button>
                    <span className="sr-only">{unlockError || playbackError}</span>
                </div>}
            </div> </>}
        readouts={<> <div className="wb-lcd" aria-label="Playback position"><small>{songMode ? 'Bar · beat' : 'Live session'}</small><strong data-studio-position>{songMode ? String(Math.floor(beatPosition) + 1).padStart(2, '0') + ' : ' + String(currentBeat).padStart(2, '0') : playing ? 'PLAY' : 'IDLE'}</strong></div>
            <TempoField key={songMode ? 'arrange' : 'live'} value={tempo} playlist={songMode} onCommit={next => {
                if (songMode) updatePlaylist({ ...arrangement, bpm: next });
                else { rememberEdit({ type: 'liveControl', restore: () => setBpm(tempo) }); setBpm(next); }
            }}/>
            <StudioKeyReadout musicalKey={activeMusicalKey}/></>}
        meters={<div className="wb-master-scope" data-hint="Master stereo output">{viewMode === 'simple' ? <SpectrumAnalyzer compact analyser={analyser}/> : <StudioLedMeters active={playing} getAnalyser={getStudioMasterAnalyser} getChannels={stereoMeterChannels}/>}</div>}
        status={<>
            <div className="wb-audio-state" role="status"><i data-ready={isAudioReady}/>{starting || editorPlayback === 'starting' ? 'Starting audio' : isAudioReady ? 'Audio ready' : 'Audio idle'}</div>
            {djAudioActive && viewMode !== 'djmixer' && (
                <span className="wb-on-air-pill" data-testid="topbar-on-air-dj">
                    <span>ON AIR · DJ</span>
                    <button type="button" aria-label="Stop background DJ decks" onClick={() => djActions.current?.stop()}>Mute DJ</button>
                </span>
            )}
            {playing && viewMode === 'djmixer' && (
                <span className="wb-on-air-pill" data-testid="topbar-on-air-studio">
                    <span>ON AIR · STUDIO</span>
                    <button type="button" aria-label="Stop background Studio transport" onClick={stop}>Stop Studio</button>
                </span>
            )}
        </>}
        docks={<div className="wb-dock-switches">
                {!ssnnWorkspace && <button ref={browserTrigger} data-hint="Toggle project browser" data-shortcut="F8" onClick={toggleBrowser} aria-pressed={browserVisible} aria-label="Project browser" title="Project browser"><PanelLeft/><span>Browser</span></button>}
                <button ref={mixerTrigger} data-hint="Toggle mixer" data-shortcut="F9" onClick={toggleMixer} aria-pressed={mixerVisible} aria-label="Mixer" title="Mixer"><SlidersHorizontal/><span>Mixer</span></button>
                <button data-hint="Toggle studio assistant" onClick={() => { if (landscapePhone && !assistantVisible) { setLandscapePromptOpen(open => !open); } else { if (!assistantVisible) rememberTrigger(); setAssistant(!assistantVisible); } }} aria-pressed={assistantVisible || (landscapePhone && landscapePromptOpen)} aria-label="Toggle assistant" title="Studio assistant"><MessageSquare/><span>Chat</span></button>
            </div> }
        settings={<StudioSettingsPopover quality={quality} onQualityChange={useGardenStore.getState().setQuality}
            reducedMotion={reducedMotion} onReducedMotionChange={useGardenStore.getState().setReducedMotion}
            onTestAudio={testAudioOutput} chatOpen={assistantVisible} onToggleChat={() => { if (!assistantVisible) rememberTrigger(); setAssistant(!assistantVisible); }}
            compactOverflow={compactPhone || landscapePhone}
            browserOpen={browserVisible} onToggleBrowser={!ssnnWorkspace ? toggleBrowser : undefined}
            mixerOpen={mixerVisible} onToggleMixer={toggleMixer}/>}
        />
        <IosAudioUnlockBanner isAudioReady={isAudioReady} audioError={unlockError || playbackError} onUnlock={startSession}/>
        {ssnnWorkspace && <>
            <input {...labFiles.fileInputProps} hidden />
            {labFiles.notice && <p className={labShellStyles.fileNotice} role={labFiles.notice.kind === 'error' ? 'alert' : 'status'}>{labFiles.notice.message}</p>}
        </>}
        <div className="wb-body">
            {browserVisible && !narrow && <aside className="wb-browser" data-g3d-region="browser" aria-label="Project browser">{browser}</aside>}
            <main className="wb-work">
                <div className="wb-editor-panels">
                    <div hidden={viewMode !== 'hub'} className="wb-pane wb-scroll"><StudioHub onChoose={submit}><button type="button" onClick={openHome}>Open Home</button>{viewMode === 'hub' && chatDrafts}<button onClick={() => void startSession()}>Initialize audio</button></StudioHub></div>
                    <div hidden={!isPlaylist} className="wb-pane">
                        <ArrangementView arrangement={audition ?? arrangement} onUpdate={updateEditorArrangement} onBuildCode={buildArrangementCode} active={isPlaylist} trackTransportWhileHidden={songMode}
                            sessionState={state} isAudioReady={isAudioReady} getCycleOrigin={() => cycleOrigin.current} shellTransport mixerOpen={songMode && mixerDock && !mobile && !landscapePhone}
                            projectName={projectName}
                            previewArrangement={audition}
                            previewHighlightClipIds={pendingArrangementProposal?.updatedClipIds ?? lastUpdatedClipIds}
                            previewAudioPlaying={previewingProposal}
                            renderMixer={renderSongMixer}
                            onExportProject={exportProjectJson}
                            onExportStrudel={exportStrudelScore}
                            onBounceWav={() => void bounceArrangementWav()}
                            onImportProject={importProjectJsonFile}
                            onRequestPlay={() => void beginPlay()} onPositionChange={setBeatPosition} onSessionSync={() => setProjectName('Session arrangement')}/>
                        <details className="wb-tools" open={playlistDraftTools || Boolean(arrangementDraftControls.draft)} onToggle={e => setPlaylistDraftTools(e.currentTarget.open)}><summary>Arrangement drafts</summary><ArrangementDraftPanel {...arrangementDraftControls}/></details>
                    </div>
                    <div hidden={viewMode !== 'simple'} className="wb-pane wb-code" data-editor-audio-prompt={editorBridge.needsAudio || undefined}>
                        {editorBridge.needsAudio && <style>{`[data-editor-audio-prompt] button[title^="Run mix"] { outline: 2px solid var(--g3d-brass); outline-offset: 2px; }`}</style>}
                        {(() => {
                            const codeDraftTabs: CodeDraftTab[] = drafts.items.length > 0
                                ? drafts.items.map(d => ({ id: d.id, label: d.label, active: drafts.active === d.id }))
                                : [{ id: 'workspace', label: 'Workspace draft', active: true }];
                            const activePatternCount = Math.max(1, parseCodeStemSections(editorSource).length);
                            const editorNode = <StrudelCodeView key={sourceRevision} code={visibleEditorSource} tracks={state?.tracks} isConnected={isConnected}
                                selectedTrack={selectedTrack}
                                aiDraftTrack={studioProject.draft?.trackId ?? null}
                                playing={playing}
                                isAudioReady={isAudioReady}
                                bpm={tempo}
                                musicalKey={activeMusicalKey}
                                onUndo={() => { undoLastStudioAction(); }}
                                onStop={stop}
                                draftTabs={codeDraftTabs}
                                onSelectDraftTab={id => { if (drafts.active !== id) switchDraft(id); }}
                                onCodeChange={text => { setEditorDraft(text); setCurrentCode(text); }}
                                onRun={editorBridge.runFromEditor}/>;
                            return <div className={vibeStyles.shell} data-vibecoder-workspace="true">
                                <header className={vibeStyles.header}>
                                    <div className={vibeStyles.brandGroup}>
                                        <h1 className={vibeStyles.title}><Code aria-hidden="true"/>VibeCoder</h1>
                                        <span className={vibeStyles.subtitle}>Live algorithmic music studio</span>
                                    </div>
                                    <div className={vibeStyles.headerRight}>
                                        <div ref={codeModeGroupRef} className={vibeStyles.modeGroup} role="group" aria-label="Code workspace views">
                                            {([
                                                { id: 'source', label: 'Code editor' },
                                                { id: 'rack', label: 'Channel rack' },
                                                { id: 'spectrum', label: 'Spectrum' },
                                                { id: 'living', label: 'Living Code', icon: true },
                                            ] as const).map(tab => (
                                                <button
                                                    key={tab.id}
                                                    type="button"
                                                    aria-pressed={codeTab === tab.id}
                                                    aria-label={tab.label}
                                                    className={`optical-key ${codeTab === tab.id ? (tab.id === 'living' ? 'optical-key--alive' : 'optical-key--secondary') : 'optical-key--secondary'}`}
                                                    style={codeTab === tab.id && tab.id !== 'living' ? { borderColor: '#e6a652', color: '#eef2eb' } : undefined}
                                                    onClick={(event) => {
                                                        setCodeTab(tab.id);
                                                        event.currentTarget.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
                                                    }}
                                                >
                                                    {'icon' in tab && <Sprout aria-hidden="true"/>}
                                                    <span>{mobile ? { source: 'Editor', rack: 'Rack', spectrum: 'Spectrum', living: 'Living' }[tab.id] : tab.label}</span>
                                                </button>
                                            ))}
                                        </div>
                                        <details ref={pairingTools} className={vibeStyles.toolsPopover} onKeyDown={event => {
                                            if (event.key === 'Escape') {
                                                event.currentTarget.open = false;
                                                event.currentTarget.querySelector('summary')?.focus();
                                            }
                                        }}>
                                            <summary className="optical-key optical-key--secondary" aria-label="Studio IDE pairing and mixer drafts" title="IDE pairing & mixer drafts">
                                                <Wrench size={13} aria-hidden="true"/>
                                            </summary>
                                            <div className={vibeStyles.toolsMenu}>
                                                {rackTake && <button type="button" className="optical-key optical-key--secondary" onClick={() => {
                                                    reviewHomeTracks(rackTake);
                                                    setCodeTab('rack');
                                                }}>Review tracks in rack</button>}
                                                {editorDraft !== null && sessionSource && sessionSource !== editorDraft && <button type="button" className="optical-key optical-key--secondary" onClick={() => {
                                                    writeEditorSource(sessionSource);
                                                }}>Load session code</button>}
                                                <StudioPairingPanel onStatus={setPairingStatus} directPort={pairedControlPort} project={studioProject} projectName={projectName} draftLabel={selectedDraft?.label ?? 'Workspace draft'} onGardenExchange={logLocalExchange} arrangement={arrangementSnapshot} ssnn={ssnn.snapshot} voice={voice.snapshot} mixer={mixer.snapshot}
                                                    stageDraft={stagePairedDraft} djPort={djActions} djEvents={djEvents} reviewDj={reviewDj} meter={() => readStudioMixerLevels(analyser)}
                                                    stagePairedArrangement={stagePairedArrangement} stagePairedSsnn={ssnn.stagePaired} stagePairedVoice={voice.stagePaired} stagePairedMixer={mixer.stagePaired}
                                                    isTransportAudioUnlocked={isTransportAudioUnlocked} performPairedTransport={performPairedTransport} editorBridge={editorBridge}/>
                                                <MixerDraftPanel {...mixer.controls}/>
                                            </div>
                                        </details>
                                    </div>
                                </header>

                                <div className={vibeStyles.connection} data-code-connection="">
                                    <div role="status" aria-live="polite">
                                        <span data-playing={effectiveTransport === 'playing' || undefined}>Audio<strong>{effectiveTransport === 'playing' ? 'Playing' : starting || effectiveTransport === 'loading' ? 'Starting' : isTransportAudioUnlocked() ? 'Ready' : 'Locked'}</strong></span>
                                        <span>Provider<strong>{codingStatus}</strong></span>
                                        <span>Pairing<strong>{pairingStatus}</strong></span>
                                    </div>
                                    {editorBridge.needsAudio && !isTransportAudioUnlocked() && <button type="button" className="optical-key optical-key--commit" onClick={() => {
                                        unlockStrudelAudioInGesture();
                                        void startSession();
                                    }}>Enable audio</button>}
                                    <button type="button" className="optical-key optical-key--secondary" onClick={() => {
                                        const tools = pairingTools.current;
                                        const panel = tools?.querySelector<HTMLDetailsElement>('[data-studio-pairing-panel]');
                                        if (!tools || !panel) return;
                                        tools.open = panel.open = true;
                                        panel.querySelector('summary')?.focus({ preventScroll: true });
                                        if (panel.parentElement) panel.parentElement.scrollTop = 0;
                                    }}>{pairingStatus === 'Paired' || pairingStatus === 'Awaiting approval' ? 'Manage pairing' : 'Connect to Codex'}</button>
                                </div>
                                <div className={vibeStyles.stageArea}>
                                    <div
                                        className={vibeStyles.splitGrid}
                                        data-mode={codeTab}
                                        hidden={codeTab !== 'living' && codeTab !== 'source'}
                                    >
                                        <div className={vibeStyles.editorCol}>
                                            {editorNode}
                                        </div>
                                        <div className={vibeStyles.visualizerCol} hidden={codeTab !== 'living'}>
                                            {viewMode === 'simple' && codeTab === 'living' && (
                                                <LivingCodePane
                                                    selectedTrack={selectedTrack}
                                                    onSelectStem={track => setSelectedTrack(track)}
                                                    playing={playing}
                                                    analyser={analyser}
                                                    bpm={tempo}
                                                    musicalKey={activeMusicalKey}
                                                    activePatternCount={activePatternCount}
                                                    reducedMotion={Boolean(reducedMotion)}
                                                />
                                            )}
                                        </div>
                                    </div>

                                    <div className={vibeStyles.surfacePane} hidden={codeTab !== 'rack'}>
                                        <StudioChannelRack tracks={state?.tracks} selectedTrack={selectedTrack} onSelectTrack={setSelectedTrack} onMute={muteLiveTrack} onVolumeChange={editLiveGain} drafts={studioDraftProps}/>
                                    </div>

                                    <div className={vibeStyles.surfacePane} hidden={codeTab !== 'spectrum'}>
                                        {viewMode === 'simple' && codeTab === 'spectrum' && <SpectrumAnalyzer analyser={analyser}/>}
                                    </div>
                                </div>

                                {!mobile && !landscapePhone && mixerVisible && (
                                    codeLab
                                )}
                            </div>;
                        })()}
                    </div>
                    <div hidden={viewMode !== 'garden'} className="wb-pane wb-instrument"><SynplantGarden key={draftKey} projectId={draftKey} onArrangePattern={arrangeGardenPattern} state={state} onApplyPattern={setTrackPattern}
                        patches={<><GardenPatchPanel stagePatch={stageGardenPatch}/><StudioDraftPanel {...studioDraftProps} placement="garden" onShowCode={showStudioDraftInCode}/></>}/></div>
                    <div hidden={viewMode !== 'djmixer'} className="wb-pane wb-instrument"><DJMixerView bpm={state?.bpm || 120} active={viewMode === 'djmixer'} transitionProposal={transitionProposal}
                        djSetProposal={djSetProposal} actionsRef={djActions} onDjNotice={djNotice} onTransitionEnd={endDj}
                        livePatterns={liveDjPatterns} initialLiveDeckA={liveDjHandoff}
                        onConsumeLiveHandoff={() => setLiveDjHandoff(null)}
                        onPlayingChange={setDjAudioActive}
                        onTakeOverStudioLive={() => { if (playing || editorPlayback !== 'idle') stop(); }}
                        onDismissDjSet={id => setDjSetProposal(current => current?.id === id ? null : current)}/></div>
                    {ssnnWorkspace && <div className="wb-pane wb-instrument"><SSNNSynthesizer sessionBpm={state?.bpm || 128} isPlaying={livePlaying} workstationAnalyser={analyser}
                        ssnnState={ssnn.state} onStateChange={ssnn.updateLocal} presetDrafts={<SsnnPresetDraftPanel {...ssnn.controls}/>}
                        inspectorOpen={ssnnInspectorOpen} onInspectorOpenChange={setSsnnInspectorOpen}
                        presetActionsRef={ssnnInstrumentActions} onOpenPreset={labFiles.openPreset} onSavePresetFile={labFiles.savePreset}/></div>}
                    <div hidden={viewMode !== 'voice'} className="wb-pane wb-instrument"><VoiceSynthesizer active={viewMode === 'voice'} presetId={voice.presetId} effects={voice.effects}
                        preparedAmbience={voice.ambience} onChoosePreset={presetId => voice.stage({ presetId }, true)} onChangeEffect={voice.changeEffect}
                        textSuggestion={voiceTextSuggestion} presetDrafts={<VoicePresetDraftPanel {...voice.controls}/>}/></div>
                </div>
                {!mobile && !landscapePhone && viewMode !== 'simple' && (!isPlaylist || !songMode) && mixerVisible && <div className="wb-live-dock">{songMode ? renderSongMixer((playing || previewingProposal) && isAudioReady) : liveMixer}</div>}
                {!assistantVisible && speechError && <p role="alert" className="wb-error">{speechError}</p>}
                {!assistantVisible && !ssnnWorkspace && (!landscapePhone || landscapePromptOpen) && promptBar()}
            </main>
            {!narrow && assistantVisible && <aside className="wb-assistant" data-g3d-region="chat" aria-label="Studio assistant" id="studio-chat"
                style={resizedChatWidth ? { '--chat-resized-width': `min(${resizedChatWidth}px, calc(100vw - 580px))` } as React.CSSProperties : undefined}>
                <div className="wb-chat-divider" role="separator" aria-label="Resize Strudel chat" aria-orientation="vertical"
                    aria-controls="studio-chat" aria-valuemin={minChatWidth} aria-valuemax={Math.min(640, window.innerWidth - 580)}
                    aria-valuenow={Math.min(resizedChatWidth ?? defaultChatWidth, window.innerWidth - 580)} tabIndex={0}
                    onPointerDown={e => {
                        if (e.button !== 0) return;
                        resizeOrigin.current = { x: e.clientX, width: e.currentTarget.parentElement!.getBoundingClientRect().width };
                        e.currentTarget.setPointerCapture(e.pointerId);
                    }}
                    onPointerMove={e => {
                        const start = resizeOrigin.current;
                        if (start && e.currentTarget.hasPointerCapture(e.pointerId)) resizeChat(start.width + start.x - e.clientX);
                    }}
                    onLostPointerCapture={() => { resizeOrigin.current = null; }}
                    onDoubleClick={() => { setChatWidth(null); writeLocal('aether:rightPanelWidth', null); }}
                    onKeyDown={e => {
                        if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
                        e.preventDefault();
                        const width = e.currentTarget.parentElement!.getBoundingClientRect().width;
                        resizeChat(e.key === 'Home' ? minChatWidth : e.key === 'End' ? 640 : width + (e.key === 'ArrowLeft' ? 24 : -24));
                    }}><GripVertical size={12}/></div>
                {chatContents}
            </aside>}
        </div>
        <footer className="wb-status"><span><i data-ready={isConnected}/>{isConnected ? 'Session connected' : 'Local session'}</span><span>{isPlaylist ? 'Arrangement' : VIEW_MODE_META[viewMode].label}</span><span>{isPlaylist ? arrangement.totalBars + ' bars' : 'Live session'}</span><span className="wb-status-right">{isPlaylist ? arrangement.scale : state?.scale || '—'}</span></footer>
        {narrow && drawer && (drawer !== 'browser' || browserVisible) && <div className="wb-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeDrawer(); }}>
            <div ref={drawerPanel} className={'wb-drawer wb-drawer-' + drawer} role="dialog" aria-modal="true" aria-label={drawer === 'assistant' ? 'Studio assistant' : drawer === 'browser' ? 'Project browser' : 'Mixer'}>
                {drawer === 'browser' ? browser : drawer === 'assistant' ? chatContents : <>
                    <div className="wb-dock-title"><span><SlidersHorizontal/>Mixer</span><button onClick={closeDrawer} aria-label="Close mixer"><X/></button></div>
                    {viewMode === 'simple' && !songMode ? codeLab : songMode ? renderSongMixer((playing || previewingProposal) && isAudioReady) : liveMixer}
                </>}
            </div>
        </div>}
        {gardenSoundReview && <dialog ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }}
            className="wb-garden-sound-review" aria-labelledby="garden-sound-review-title" onClose={closeGardenSoundReview}>
            <form method="dialog" className="wb-dock-title">
                <h2 id="garden-sound-review-title">Review Garden sound</h2>
                <button aria-label="Close sound review"><X/></button>
            </form>
            <p>Use the reference patch to adapt the sound in your Strudel code.</p>
            <label>Current track source<textarea rows={5} readOnly value={gardenSoundReview.originalSource}/></label>
            <label>Reference patch<textarea rows={4} defaultValue={gardenSoundReview.referenceSource}/></label>
        </dialog>}
    </div></GardenComparisonContext.Provider>;
}

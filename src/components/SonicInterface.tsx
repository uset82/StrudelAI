'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useSonicSocket, type HomeMusicResult, type PendingArrangementProposal } from '@/hooks/useSonicSocket';
import { HomeRequestPanel, type HomeRequestPanelProps } from './HomeRequestPanel';
import { HomeWorkstationChrome } from './HomeWorkstationChrome';
import { useWorkstationAudioController } from './turntable3d/useWorkstationAudioController';
import { useHomeSoundChat } from '@/hooks/useHomeSoundChat';
import { homeAgentContext, homeScoreMatches } from '@/lib/studio/homeSoundEdits';
import { useWorkstationStore } from '@/store/useWorkstationStore';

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
import { CodePlaybackMixer, MIX_LANES, type CodeMixChannel, type CodeMixerStrip, type GateChanges } from '@/lib/audio/codePlaybackMixer';
import { CODE_ORBITS, CODE_STEMS, extractCodeMixerTracks, readCodeMixerStack, replaceCodeMixerSection, replaceCodeMixerSections, routeCodeMixerSource, scoreStems } from '@/lib/studio/codeMixerRouting';
import { spliceHostedRange, toHostedDiagnostics, type HostedCommandUpdate, type HostedPendingSetlistDraft, type HostedPerformMove, type HostedSetlistPlan, type HostedTakeStatus, type HostedV14PerformEnvelope } from '@/lib/studio/hostedLanes';
import type { BrowserCuePort, BrowserPerformerPort, BrowserRehearsePort, BrowserSlotFillPort, BrowserTakeControlPort } from '@/lib/studio/browser-perform';
import { validatePerformerCode, validateSlotFillSource } from '@/lib/studio/liveSlotValidator';
import { IdePairApprovalSheet } from './IdePairApprovalSheet';
import { useIdePairRequests } from '@/hooks/useIdePairRequests';
import { sharedLiveTake } from '@/lib/studio/performanceProtocol';
import type { StudioDirectAck, StudioPairedTrackProposal, StudioPairingAck } from '@/lib/studio/browser-pairing-types';
import type { StudioTransportAction } from '@/lib/studio/browser-transport';
import { CodeDraftReviewCard, type PendingCodeDraftReview } from './code3d/CodeDraftReviewCard';
import { SetlistReviewCard } from './code3d/SetlistReviewCard';
import { LiveTake, livePlace, plannedBar, type LiveChange, type LiveTakeSnapshot, type LiveTempo } from '@/lib/studio/liveTake';
import { barBeats, meterOf, quartersIn, setBarBeats } from '@/lib/strudel/meter';
import { timeOf } from '@/lib/strudel/tempoMap';
import { TakeArchive, type TakeCheckReport, type TakeLog, type TakeStart } from '@/lib/studio/takeArchive';
import { buildTakeCheckReport, dropoutsBetween } from '@/lib/studio/takeCheck';
import { LiveTakePanel, readSectionsText, type TakeMove, type TakeMoveOutcome, type TakeSetup } from './code3d/LiveTakePanel';
import { isCheckTake, parseStoredLiveSetlist, type LiveSetlist, type SetlistCue, tempoChanges, tempoLabel } from '@/lib/studio/liveSetlist';
import { cancelQueuedCodeCycle, endTempoPlan, getDrumSampleStatus, hasActiveAudioLayer, loadScoreSounds, peekStudioWorkerTicker, planTempo, prepareStudioSamples, readLiveTakeClock, readStudioDropouts, readStudioTimingHealth, rehearseCode, subscribeDrumSampleStatus } from '@/lib/strudel/engine';
import type { BrowserControlPort, BrowserPerformancePort } from '@/lib/studio/browser-studio-control';
import { cueOperations, isSwitch, movedControl, operationChanges, operationCues, operationStrips, trimRamps, withRamps, type LiveMixOperation } from '@/lib/studio/liveMixMoves';
import { controlRange, mixTone, STRIP_CONTROL_NAMES, type CodeChannel, type MixControl } from '@/lib/studio/stripControls';
import { CodeRefinementCard } from './code3d/CodeRefinementCard';
import vibeStyles from './code3d/VibeCoderWorkspace.module.css';
import { parseCodeStemSections } from '@/lib/studio/codeStemSections';
import { noSoundCalled } from '@/lib/studio/soundNames';
import { isPlayableSound } from '@/lib/studio/strudelVocabulary';
import { isRegisteredSound } from '@/lib/audio/studioSampleLoader';
import { Rehearsals, buildSetRehearsalSection, rehearsalSummary, stemGains, type Rehearsal, type SetRehearsalSection } from '@/lib/studio/rehearse';
import { resolveDjMacroPlacement } from '@/lib/studio/djMacros';
import { startShowcaseVideoCapture, startStereoWavCapture, type ShowcaseVideoCaptureHandle, type StereoWavCaptureHandle } from '@/lib/studio/showcaseVideoRecorder';
import { inSlices } from '@/lib/strudel/rehearsal';
import { CHANNEL_NAMES } from '@/lib/studio/defaultTracks';
import { StudioDraftPanel } from './StudioDraftPanel';
import { StudioPairingPanel, type IdePairApprovalHandle, type PerformerModeStatus } from './StudioPairingPanel';
import { MixerDraftPanel } from './MixerDraftPanel';
import { DJMixerView } from './DJMixerView';
import { buildStudioCrateShare, createStudioHybridBridge, sanitizeHearingV3ForWire, SEASON1_CC0_CRATE_V1 } from '@/lib/dj/dj4Integration/studioHybridBridge';
import type { DJSetProposal } from './DJSetDraftPanel';
import type { createDjBrowserSession, DjReview } from '@/lib/studio/browser-dj-session';
import { StudioEars } from '@/lib/audio/ears';
import { captureModeFor, speakerHealthReport } from '@/lib/audio/speakerHealth';
import { ownSounds } from '@/lib/audio/ownSounds';
import { ensureStudioMasterLimiter, getMeterChannels, getStudioMasterAnalyser, getStudioOrbitOutput, peekStudioMasterOutput, readStudioStemLevel, readStudioMixerLevels, STUDIO_ORBITS } from '@/lib/audio/studioMeter';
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
import { useHeardKey } from '@/hooks/useHeardKey';
import { detectScoreMusicalKey } from '@/lib/studio/songKey';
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
import { shouldOfferOpenInBrowser, subscribeAudioStartupDiagnostics, type AudioStartupDiagnostic } from '@/lib/audio/audioStartupDiagnostics';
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

const StudioDjPane = React.memo(
    function StudioDjPane(
        props: React.ComponentProps<typeof DJMixerView> & { hybridRev: number },
    ) {
        const { hybridRev: _hybridRev, ...djProps } = props;
        void _hybridRev;
        return <DJMixerView {...djProps} />;
    },
    (prev, next) =>
        !prev.active &&
        !next.active &&
        prev.hybridEngine === next.hybridEngine &&
        prev.hybridRev === next.hybridRev &&
        prev.transitionProposal === next.transitionProposal &&
        prev.djSetProposal === next.djSetProposal,
);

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

/** The score in the editor opens the take, so a score cue on the first downbeat has nothing to change. */
const opensTake = (cue: SetlistCue) => cue.bar <= 1 && (cue.beat ?? 1) === 1;

function takeLog(snapshot: LiveTakeSnapshot, start: TakeStart | null, checkReport?: TakeCheckReport | null): TakeLog {
    return {
        version: 1,
        ...snapshot,
        ...(start?.takeId === snapshot.takeId ? { start } : {}),
        ...(checkReport ? { checkReport } : {}),
    };
}

function savedTakeStart(key: string): TakeStart | null {
    try { return JSON.parse(readLocal(key + ':start') || 'null'); }
    catch { return null; }
}

type HomeTake = HomeMusicResult & { id: string; prompt: string; label: string };
type BeginHomeCue = () => (take?: HomeTake) => void;

function StudioPresentation({ result, results, onSelect, onOpenStudio, unlock, onSubmit, onRetry, onSeeCode, log, queuedTake, loadQueuedTake, discardQueuedTake, ...panel }: {
    result?: HomeTake;
    results: HomeTake[];
    onSelect: (index: number) => void;
    onOpenStudio: () => void;
    unlock: () => Promise<boolean>;
    onSubmit: (prompt: string, beginCue: BeginHomeCue) => void;
    onRetry: (beginCue: BeginHomeCue) => void;
    log: (prompt: string | null, message: string) => void;
    queuedTake: HomeTake | null;
    loadQueuedTake: (cue: BeginHomeCue) => void;
    discardQueuedTake: () => void;
} & Pick<HomeRequestPanelProps, 'messages' | 'draft' | 'onDraftChange' | 'onSeeCode' | 'error' | 'busy' | 'codingCard'>) {
    const [audioError, setAudioError] = useState('');
    const { beginTakeCue, stop } = useWorkstationAudioController({
        result,
        unlock,
        onAudioError: setAudioError,
    });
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
        <HomeWorkstationChrome
            onOpenStudio={() => { stop(); onOpenStudio(); }}
            onOpenView={view => { stop(); window.location.hash = `studio=${view}`; }}
            deck={<WorkstationCanvas3D/>}
            composer={<HomeRequestPanel {...panel} result={result && {
                id: result.id, label: result.label, source: result.source, bpm: result.bpm, notice: result.notice,
            }} soundChat={soundChat} onSubmitRequest={submitRequest} onRetry={() => onRetry(beginTakeCue)}
                onSeeCode={showHomeCode} onOpenStudioCode={(source, take) => { stop(); onSeeCode(source, take); }}/>}>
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

type TempoFlushResult = { ok: boolean; bpm?: number; reason?: string };

/** During a take the box shows the tempo as it changes. */
function TakeTempoField({ take, ...field }: { take: LiveTake } & React.ComponentProps<typeof TempoField>) {
    const { value, locked } = field;
    const tempo = useSyncExternalStore(take.subscribe, () => locked ? Math.round(take.snapshot().tempo ?? value) : value, () => value);
    return <TempoField {...field} value={tempo}/>;
}

function TempoField({
    value,
    playlist,
    locked = false,
    onCommit,
    onLockedAttempt,
    onUncommittedChange,
    flushRef,
}: {
    value: number;
    playlist: boolean;
    locked?: boolean;
    onCommit: (value: number) => void;
    onLockedAttempt?: () => void;
    onUncommittedChange?: (reason: string) => void;
    flushRef?: React.MutableRefObject<(() => TempoFlushResult) | null>;
}) {
    const [entry, setEntry] = useState<string | null>(null);
    const entryRef = useRef<string | null>(null);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const updateEntry = useCallback((next: string | null) => {
        entryRef.current = next;
        setEntry(next);
    }, []);

    const clearDebounce = useCallback(() => {
        if (debounceRef.current !== null) {
            clearTimeout(debounceRef.current);
            debounceRef.current = null;
        }
    }, []);

    const validateAndCommit = useCallback((raw: string | null): TempoFlushResult => {
        clearDebounce();
        if (raw === null) {
            onUncommittedChange?.('');
            return { ok: true, bpm: value };
        }
        const trimmed = raw.trim();
        const parsed = trimmed === '' ? NaN : Number(trimmed);
        if (!Number.isInteger(parsed) || parsed < 40 || parsed > 240) {
            const reason = `Tempo "${trimmed || 'empty'}" is uncommitted. Enter a whole BPM between 40 and 240 before starting.`;
            onUncommittedChange?.(reason);
            return { ok: false, reason };
        }
        if (locked && parsed !== value) {
            onLockedAttempt?.();
            updateEntry(null);
            onUncommittedChange?.('');
            return { ok: true, bpm: value };
        }
        onCommit(parsed);
        updateEntry(null);
        onUncommittedChange?.('');
        return { ok: true, bpm: parsed };
    }, [clearDebounce, locked, onCommit, onLockedAttempt, onUncommittedChange, updateEntry, value]);

    useEffect(() => {
        if (!flushRef) return;
        flushRef.current = () => validateAndCommit(entryRef.current);
        return () => { if (flushRef.current) flushRef.current = null; };
    }, [flushRef, validateAndCommit]);

    useEffect(() => clearDebounce, [clearDebounce]);

    const handleChange = (raw: string) => {
        if (locked) {
            onLockedAttempt?.();
            return;
        }
        updateEntry(raw);
        clearDebounce();
        const trimmed = raw.trim();
        const parsed = trimmed === '' ? NaN : Number(trimmed);
        if (Number.isInteger(parsed) && parsed >= 40 && parsed <= 240) {
            onUncommittedChange?.('');
            debounceRef.current = setTimeout(() => {
                onCommit(parsed);
                onUncommittedChange?.('');
            }, 150);
        } else {
            onUncommittedChange?.(`Tempo "${trimmed || 'empty'}" is uncommitted. Enter a whole BPM between 40 and 240 before starting.`);
        }
    };

    const trimmedEntry = entry?.trim() ?? '';
    const parsedEntry = trimmedEntry === '' ? NaN : Number(trimmedEntry);
    const uncommitted = entry !== null && (!Number.isInteger(parsedEntry) || parsedEntry < 40 || parsedEntry > 240 || parsedEntry !== value);
    return <label className="wb-tempo" data-tempo-uncommitted={uncommitted ? 'true' : undefined}><small>BPM</small>
        <input id={playlist ? 'studio-arrange-bpm' : 'studio-live-bpm'} name={playlist ? 'studio-arrange-bpm' : 'studio-live-bpm'} type="number" min={40} max={240} aria-label={playlist ? 'Arrangement tempo in beats per minute' : 'Live session tempo in beats per minute'}
            value={entry ?? value}
            onFocus={e => { if (!locked && entryRef.current === null) updateEntry(e.currentTarget.value); }}
            onChange={e => handleChange(e.currentTarget.value)}
            onBlur={() => { void validateAndCommit(entryRef.current); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void validateAndCommit(entryRef.current ?? e.currentTarget.value); e.currentTarget.blur(); } }}/>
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
    const [explicitRoomBpm, setExplicitRoomBpm] = useState<number | undefined>(() => {
        const raw = Number(readLocal(draftKey + 'bpm'));
        return Number.isInteger(raw) && raw >= 40 && raw <= 240 ? raw : undefined;
    });
    const explicitRoomBpmRef = useRef(explicitRoomBpm);
    const draftTempo = selectedDraft?.bpm ?? explicitRoomBpm;
    const saveDrafts = (next: typeof drafts) => {
        draftsRef.current = next;
        setDrafts(next);
        writeLocal(draftKey + 'drafts', JSON.stringify(next));
    };
    const setEditorDraft = (source: string, bpm?: number) => {
        const next = editRoomDraft(draftsRef.current, source);
        const effectiveBpm = bpm ?? explicitRoomBpmRef.current;
        if (effectiveBpm !== undefined) {
            const active = next.items.find(item => item.id === next.active);
            if (active && (bpm !== undefined || active.bpm === undefined)) active.bpm = effectiveBpm;
        }
        if (bpm !== undefined) {
            explicitRoomBpmRef.current = bpm;
            setExplicitRoomBpm(bpm);
            writeLocal(draftKey + 'bpm', String(bpm));
        }
        saveDrafts(next);
        return { room: draftRoom, documentId: next.active, revision: codeDraftRevision(next.items.find(draft => draft.id === next.active)) };
    };
    const setEditorDraftBpm = useCallback((bpm: number) => {
        explicitRoomBpmRef.current = bpm;
        setExplicitRoomBpm(bpm);
        writeLocal(draftKey + 'bpm', String(bpm));
        const current = draftsRef.current;
        const active = current.items.find(item => item.id === current.active);
        if (!active) return;
        const next = {
            ...current,
            items: current.items.map(item => item.id === current.active ? { ...item, bpm } : item),
        };
        draftsRef.current = next;
        setDrafts(next);
        writeLocal(draftKey + 'drafts', JSON.stringify(next));
    }, [draftKey]);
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
    const [editorPlayback, setEditorPlayback] = useState<'idle' | 'starting' | 'playing'>('idle');
    const editorRequest = useRef(0);
    const editorLayer = useRef(false);
    const [codeMixer] = useState(() => new CodePlaybackMixer(readLiveTakeClock));
    const soundingCode = useRef('');
    const takeStorageKey = draftKey + 'confirmed-take';
    const liveTake = useMemo(() => {
        let previous: LiveTakeSnapshot | undefined;
        try {
            const saved = JSON.parse(readLocal(takeStorageKey) || 'null') as LiveTakeSnapshot | null;
            if (saved?.takeId && Array.isArray(saved.ledger)) previous = saved;
        } catch { /* A malformed local log cannot interrupt audio. */ }
        return new LiveTake({
            clock: readLiveTakeClock,
            planTempo: steps => {
                const moved = planTempo(steps);
                if (moved) codeMixer.retime(moved);
            },
            ticker: () => peekStudioWorkerTicker(),
            previous,
            persist: snap => writeLocal(takeStorageKey, JSON.stringify(snap)),
        });
    }, [takeStorageKey, codeMixer]);
    const archive = useMemo(() => new TakeArchive(draftRoom), [draftRoom]);
    const takeStart = useRef<TakeStart | null>(null);
    useEffect(() => {
        const previous = liveTake.snapshot();
        if (previous.takeId) takeStart.current = savedTakeStart(takeStorageKey);
        void archive.restore(previous.takeId ? takeLog(previous, takeStart.current) : undefined);
    }, [archive, liveTake, takeStorageKey]);
    useEffect(() => () => liveTake.stop(), [liveTake]);
    useEffect(() => {
        const scope = window as Window & {getLiveTakeOrigin?: () => number};
        scope.getLiveTakeOrigin = liveTake.originCycle;
        return () => { if (scope.getLiveTakeOrigin === liveTake.originCycle) delete scope.getLiveTakeOrigin; };
    }, [liveTake]);
    // A take counts its bars from its own start. Other music starts with the clock.
    const [heardKey, seedHeardKey] = useHeardKey(useCallback(() => ['running', 'tail'].includes(liveTake.snapshot().state) ? liveTake.originCycle() : 0, [liveTake]));
    const [chosenKey, setChosenKey] = useState<string | null>(null);
    const scheduledSources = useRef(new Map<string, { source: string; cycle: number; committed: boolean; committedAt?: number }>());
    /** Scores whose sounds were loaded before the take began. */
    const loadedTakeScores = useRef(new Set<string>());
    /** Score+range keys verified with zero missing or stand-in sounds in the active audio session. */
    const cleanLoadedTakeScoresRef = useRef(new Set<string>());
    // Scores are played into memory before the crowd hears them. What the musician approved goes on without that check.
    const [rehearsals] = useState(() => new Rehearsals({
        render: rehearseCode, gains: () => stemGains(codeMixer.standing()),
        known: name => isPlayableSound(name) || isRegisteredSound(name), pause: inSlices(),
    }));
    // The AI's ears. They listen only while a paired AI reads the take status.
    const [ears] = useState(() => new StudioEars(() => {
        const orbits = editorLayer.current ? CODE_ORBITS : STUDIO_ORBITS, { volume, muted } = codeMixer.snapshot().master;
        const mix = peekStudioMasterOutput();
        return {
            mix,
            postLimiter: performerActive.current && mix && mix.context.state === 'running' ? ensureStudioMasterLimiter(mix) : null,
            master: !editorLayer.current ? 1 : muted ? 0 : volume,
            stems: Object.fromEntries(CODE_STEMS.map(stem => [stem, getStudioOrbitOutput(orbits[stem])])),
        };
    }));
    const readFohEars = useCallback(() => ears.readV3(), [ears]);
    const cachedEarsV3Ref = useRef<{ at: number; value: HostedTakeStatus['earsV3'] }>({ at: 0, value: undefined });
    useEffect(() => () => ears.stop(), [ears]);
    const dropoutsBefore = useRef<ReturnType<typeof readStudioDropouts>>(null);
    const [rehearsed, setRehearsed] = useState<{ requestId: string; bar: number | null; report: Rehearsal; set?: { text: string; ok: boolean; sections?: SetRehearsalSection[] } }[]>([]);
    const unchecked = useRef(new Set<string>());
    const scheduledMixes = useRef(new Map<string, { operations: LiveMixOperation[]; moved: [CodeChannel, MixControl][]; confirmations: (() => boolean)[] }>());
    const [playingCodeStems, setPlayingCodeStems] = useState<InstrumentType[]>([]);
    const [hybridBridgeRev, setHybridBridgeRev] = useState(0);
    const [hybridBridge] = useState(() => createStudioHybridBridge({
        peekMasterOutput: peekStudioMasterOutput,
        ensureLimiter: ensureStudioMasterLimiter,
        clock: () => {
            const c = readLiveTakeClock();
            if (!c) return null;
            const s = liveTake.snapshot();
            const relCycle = Math.max(0, c.cycle - liveTake.originCycle());
            return {
                audioTime: c.audioTime,
                cycle: relCycle,
                secondsPerBar: c.secondsPerBar,
                bar: Math.max(1, s.bar || Math.floor(relCycle) + 1),
                beat: s.beatInBar || 1,
                bpm: s.bpm || 120,
                meter: meterOf(soundingCode.current || '') ?? '4/4',
            };
        },
        onStateChange: () => setHybridBridgeRev((rev) => rev + 1),
    }));
    useEffect(() => () => hybridBridge.dispose(), [hybridBridge]);
    // DJ4.39: subscribe root SonicInterface only to take state transitions, never every bar tick.
    const liveTakeState = useSyncExternalStore(
        liveTake.subscribe,
        () => liveTake.snapshot().state,
        () => 'idle',
    );
    const liveTakeActive = liveTakeState === 'running' || liveTakeState === 'tail';
    const drumSampleStatus = useSyncExternalStore(subscribeDrumSampleStatus, getDrumSampleStatus, getDrumSampleStatus);
    const idePair = useIdePairRequests(!presentation);
    const pairApprovalRef = useRef<IdePairApprovalHandle | null>(null);
    const [idePairBusyId, setIdePairBusyId] = useState<string | null>(null);
    const [performerStatus, setPerformerStatus] = useState<PerformerModeStatus | null>(null);
    const performerActive = useRef(false);
    useEffect(() => { performerActive.current = Boolean(performerStatus?.active); }, [performerStatus]);
    const performerUndoRef = useRef<(() => void) | null>(null);
    /** A score and a mix that are known to work. F7 brings them back when something goes wrong on stage. */
    const [safeLoop, setSafeLoop] = useState<{ source: string; bpm: number; mix: ReturnType<CodePlaybackMixer['snapshot']>; place: string; byHand: boolean } | null>(null);
    const takeStartMixSnapshotRef = useRef<ReturnType<CodePlaybackMixer['snapshot']> | null>(null);
    const lastTakeModifiedFadersRef = useRef(false);
    const approvedSetlistIdRef = useRef<string | null>(null);
    const armPendingCodeDraftRef = useRef<(() => void) | null>(null);
    const [tabHidden, setTabHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
    useEffect(() => {
        const update = () => setTabHidden(document.visibilityState === 'hidden');
        document.addEventListener('visibilitychange', update);
        return () => document.removeEventListener('visibilitychange', update);
    }, []);
    const [liveSetlist, setLiveSetlistState] = useState<LiveSetlist>(() => parseStoredLiveSetlist(readLocal(draftKey + 'live-setlist')));
    const setLiveSetlist = useCallback((next: LiveSetlist) => {
        setLiveSetlistState(next);
        writeLocal(draftKey + 'live-setlist', JSON.stringify(next));
    }, [draftKey]);
    const [autoDownloadMasters, setAutoDownloadMastersState] = useState<boolean>(() => readLocal('aether:autoDownloadMasters') === '1');
    const setAutoDownloadMasters = useCallback((enabled: boolean) => {
        setAutoDownloadMastersState(enabled);
        writeLocal('aether:autoDownloadMasters', enabled ? '1' : '0');
    }, []);
    const [recordShowcaseVideo, setRecordShowcaseVideoState] = useState<boolean>(() => readLocal('aether:recordShowcaseVideo') === '1');
    const setRecordShowcaseVideo = useCallback((enabled: boolean) => {
        setRecordShowcaseVideoState(enabled);
        writeLocal('aether:recordShowcaseVideo', enabled ? '1' : '0');
    }, []);
    const [resetMixerAfterTake, setResetMixerAfterTakeState] = useState<boolean>(() => readLocal('aether:resetMixerAfterTake') !== '0');
    const resetMixerAfterTakeRef = useRef(resetMixerAfterTake);
    resetMixerAfterTakeRef.current = resetMixerAfterTake;
    const setResetMixerAfterTake = useCallback((enabled: boolean) => {
        setResetMixerAfterTakeState(enabled);
        resetMixerAfterTakeRef.current = enabled;
        writeLocal('aether:resetMixerAfterTake', enabled ? '1' : '0');
    }, []);
    const editorDirtyDuringTakeRef = useRef(false);
    const [editorDivergedFromLive, setEditorDivergedFromLive] = useState(false);
    const takePeakDbfsRef = useRef<number | null>(null);
    const takeCheckReportRef = useRef<TakeCheckReport | null>(null);
    const [lastCheckReport, setLastCheckReport] = useState<TakeCheckReport | null>(null);
    const [tempoUncommittedReason, setTempoUncommittedReason] = useState('');
    const [tempoLockedMessage, setTempoLockedMessage] = useState('');
    const tempoFlushRef = useRef<(() => TempoFlushResult) | null>(null);
    const spaceStopConfirmAt = useRef(0);
    const [pairingStatusSummary, setPairingStatusSummary] = useState('');
    const [pendingCodeDraft, setPendingCodeDraft] = useState<PendingCodeDraftReview | null>(null);
    const [codeDraftError, setCodeDraftError] = useState('');
    const [pendingSetlistDraft, setPendingSetlistDraft] = useState<HostedPendingSetlistDraft | null>(null);
    const [setlistDraftError, setSetlistDraftError] = useState('');
    const liveTakeBar = useSyncExternalStore(
        liveTake.subscribe,
        () => (pendingCodeDraft || pendingSetlistDraft ? liveTake.snapshot().bar : 0),
        () => 0,
    );
    const [agentRttMs, setAgentRttMs] = useState(0);
    const pairingAckQueueRef = useRef<StudioDirectAck[]>([]);
    const commandUpdateQueueRef = useRef<HostedCommandUpdate[]>([]);
    const armedDraftCueRef = useRef(new Map<string, string>());
    const armedCommandCueRef = useRef(new Set<string>());
    const approvedSetlistsRef = useRef(new Map<string, HostedSetlistPlan>());
    const reviewedDraftsRef = useRef(new Map<string, { source: string; label: string }>());
    const codeSnapshotState = useRef<{ revision: number; tracksKey: string; tracks: Record<InstrumentType, string> | null }>({
        revision: 0,
        tracksKey: '',
        tracks: null,
    });
    useEffect(() => {
        if (!liveTakeActive) {
            setTempoLockedMessage('');
            return;
        }
        const timer = window.setInterval(() => {
            const levels = readStudioMixerLevels(getStudioMasterAnalyser());
            const peak = levels?.master?.peakDbfs;
            if (typeof peak === 'number' && Number.isFinite(peak)) {
                takePeakDbfsRef.current = takePeakDbfsRef.current === null ? peak : Math.max(takePeakDbfsRef.current, peak);
            }
        }, 250);
        return () => window.clearInterval(timer);
    }, [liveTakeActive]);
    useEffect(() => {
        return liveTake.subscribe(() => {
            for (const [cueId, draftRequestId] of armedDraftCueRef.current) {
                const receipt = liveTake.receipt(cueId);
                if (!receipt || receipt.status === 'armed') continue;
                armedDraftCueRef.current.delete(cueId);
                pairingAckQueueRef.current.push({
                    requestId: draftRequestId,
                    status: receipt.status,
                    targetBar: receipt.targetBar,
                    ...(receipt.actualBar !== undefined ? { actualBar: receipt.actualBar } : {}),
                    ...(receipt.reason ? { reason: receipt.reason } : {}),
                });
            }
            for (const cmdRequestId of [...armedCommandCueRef.current]) {
                const receipt = liveTake.receipt(cmdRequestId);
                if (!receipt || receipt.status === 'armed') continue;
                armedCommandCueRef.current.delete(cmdRequestId);
                if (receipt.status === 'applied') {
                    commandUpdateQueueRef.current.push({
                        requestId: cmdRequestId,
                        status: 'applied',
                        actualBar: receipt.actualBar ?? receipt.targetBar ?? 0,
                        ...(typeof receipt.lateMs === 'number' ? { lateMs: receipt.lateMs } : {}),
                    });
                } else {
                    commandUpdateQueueRef.current.push({
                        requestId: cmdRequestId,
                        status: 'expired',
                        ...(receipt.reason ? { reason: receipt.reason.slice(0, 120) } : {}),
                    });
                }
            }
        });
    }, [liveTake]);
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
    const toolsPopoverRef = useRef<HTMLDetailsElement>(null);
    const [reviewPending, setReviewPending] = useState(false);
    useEffect(() => {
        const dismissOutside = (event: PointerEvent) => {
            const popover = toolsPopoverRef.current;
            if (popover?.open && !event.composedPath().includes(popover)) popover.open = false;
        };
        const dismissEscape = (event: KeyboardEvent) => {
            const popover = toolsPopoverRef.current;
            if (!popover?.open || event.key !== 'Escape' || event.defaultPrevented) return;
            event.preventDefault();
            popover.open = false;
            popover.querySelector<HTMLElement>(':scope > summary')?.focus({ preventScroll: true });
        };
        document.addEventListener('pointerdown', dismissOutside, true);
        document.addEventListener('keydown', dismissEscape);
        return () => {
            document.removeEventListener('pointerdown', dismissOutside, true);
            document.removeEventListener('keydown', dismissEscape);
        };
    }, []);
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
        codingReview, codingFailure, previewCodingDraft, applyCodingDraft, playCodingDraft, undoCodingDraft,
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
    } = useSonicSocket({ codingEditorRef, readSsnn: ssnn.readState, receiveSsnn: ssnn.applyIncoming, playlistPlaying: previewingProposal || (songMode && arrangement.isPlaying), restoreRoom });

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
                if (window.location.hash === '#studio=home') {
                    const normalized = studioHomeUrl(new URL(location.href));
                    if (location.href !== normalized.href) history.replaceState(null, '', normalized.href);
                }
                setPresentation(true);
                setSsnnInspectorOpen(false);
                setDrawer(null);
                return;
            }
            const hash = window.location.hash;
            const view = hash === '' ? 'arrange' : viewFromFragment(hash);
            if (view) {
                setPresentation(false);
                if (view !== 'code') setCodeTab('living');
                if (view !== 'ssnn') setSsnnInspectorOpen(false);
                displayView(studioViewMode(view));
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
                // The stored position is a moment past its beat. Resume on the beat itself, so its notes play.
                const { beats } = timeline.timeSignature;
                const bar = Math.floor(Math.floor(timeline.currentBar * beats + 1e-6) / beats * 1e5) / 1e5;
                cycleOrigin.current = getPlaylistSchedulerCycle() - Math.max(0, bar - loopBar);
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
    /** The meter of the Code that plays. */
    const codeMeter = useRef('4/4');
    const releaseEditorLayer = useCallback(() => {
        editorRequest.current++;
        if (editorLayer.current) {
            editorLayer.current = false;
            codeMixer.release();
            void updateAudioLayer('code-editor', 'silence').catch(() => {});
        }
        // Everything else in the studio is in 4/4.
        codeMeter.current = '4/4';
        setBarBeats(4);
    }, [codeMixer]);
    const stopEditor = useCallback(() => {
        releaseEditorLayer();
        rehearsals.reset();
        cleanLoadedTakeScoresRef.current.clear();
        setEditorPlayback('idle');
    }, [releaseEditorLayer, rehearsals]);
    useEffect(() => releaseEditorLayer, [releaseEditorLayer]);
    useEffect(() => {
        if (state?.isPlaying || arrangement.isPlaying) stopEditor();
    }, [state?.isPlaying, arrangement.isPlaying, stopEditor]);
    const [latestCodeAudioDiag, setLatestCodeAudioDiag] = useState<AudioStartupDiagnostic | null>(null);
    useEffect(() => {
        return subscribeAudioStartupDiagnostics((history) => {
            for (let i = history.length - 1; i >= 0; i--) {
                if (history[i].source === 'code') {
                    setLatestCodeAudioDiag(history[i]);
                    return;
                }
            }
            setLatestCodeAudioDiag(null);
        });
    }, []);
    const handleRunCode = useCallback(async (source: string, authorized?: () => boolean, auditionBpm?: number, atBarBoundary = false): Promise<'playing' | 'idle' | 'superseded'> => {
        if (authorized && !authorized()) return 'superseded';
        if (!authorized) unlockStrudelAudioInGesture();
        const effectiveBpm = auditionBpm ?? (songMode ? arrangement.bpm : (draftTempo ?? state?.bpm ?? 120));
        const meter = meterOf(source), inTake = ['running', 'tail'].includes(liveTake.snapshot().state);
        if (!meter) throw new Error('Write the meter as // METER 3/4, with quarter, eighth or sixteenth notes.');
        // A take counts every bar alike. A cue without the line belongs to the meter that plays.
        if (inTake && !atBarBoundary && meter !== codeMeter.current) throw new Error(`This take counts in ${codeMeter.current}. Change the meter after the take.`);
        const countIn = () => {
            if (inTake) return;
            codeMeter.current = meter;
            setBarBeats(quartersIn(meter));
        };
        const ticket = ++editorRequest.current;
        const previousLayer = editorLayer.current;
        const routing = routeCodeMixerSource(source);
        const current = () => ticket === editorRequest.current && (!authorized || authorized());
        const activateMix = () => {
            const changed = soundingCode.current !== source;
            soundingCode.current = source;
            if (source.trim() && source.trim() !== 's("~")' && source.trim() !== 'silence') {
                const detectedKey = detectScoreMusicalKey(source);
                if (detectedKey) seedHeardKey(detectedKey);
            }
            editorDirtyDuringTakeRef.current = false;
            setEditorDivergedFromLive(false);
            codeMixer.activate(routing.stems);
            setPlayingCodeStems(routing.stems);
            countIn();
            if (typeof effectiveBpm === 'number' && effectiveBpm >= 40 && effectiveBpm <= 240) {
                lockTempoBpm(effectiveBpm);
                if (liveTake.snapshot().state !== 'running') {
                    setBpm(effectiveBpm);
                    setEditorDraftBpm(effectiveBpm);
                }
            }
            if (changed) liveTake.confirmNow('Run mix', [{track:'editor',kind:'source',value:source}]);
        };
        if (atBarBoundary) {
            if (!previousLayer || !isStudioTransportAudioRunning()) return 'superseded';
            await updateAudioLayer('code-editor', routing.code.trim() || 's("~")', {
                atBarBoundary: true,
                transportStart: { canStart: current, committed: () => {} },
                cycleChange: { current, committed: activateMix, ...(inTake ? {} : { cps: effectiveBpm / 60 / quartersIn(meter) }) },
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
        try {
            const unlocked = isStudioTransportAudioRunning() || (!authorized && await startSession());
            if (ticket !== editorRequest.current) return 'superseded';
            if (!unlocked) throw new Error('Audio could not start. Check your output device and run the code again.');
            editorLayer.current = true;
            let committed = false;
            await updateAudioLayer('code-editor', routing.code, {
                transportStart: {
                    canStart: current,
                    // The first notes are planned in this tempo and meter, not in the ones before.
                    starting: () => { countIn(); lockTempoBpm(effectiveBpm); },
                    committed: () => { committed = true; },
                },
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
        }
    }, [arrangement.bpm, codeMixer, liveTake, discardVariation, draftTempo, seedHeardKey, setBpm, setEditorDraftBpm, setLocalTransport, songMode, startSession, state?.bpm, stopEditor, updatePlaylist]);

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
    const livePlaying = isAudioReady && playbackStatus === 'playing';
    const patternArmed = Boolean(state?.isPlaying);
    const playing = isAudioReady && (previewingProposal || (songMode ? arrangement.isPlaying : editorPlayback === 'playing' || livePlaying));
    const showCodeOpenInBrowser = shouldOfferOpenInBrowser(latestCodeAudioDiag);
    const tempo = audition?.bpm ?? (songMode ? arrangement.bpm : state?.bpm || 120);
    const hasSession = hasSessionPatterns(state);
    const sessionSource = useMemo(() => state && hasSession ? buildStrudelCode(state) : null, [state, hasSession]);
    const incomingSource = currentCode.trim() && currentCode !== '// Audio Paused' && currentCode !== 'silence' ? currentCode : null;
    const editorSource = editorDraft ?? incomingSource ?? sessionSource ?? STARTER_SOURCE;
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
        unlockStrudelAudioInGesture();
        if (!songMode) {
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
        liveTake.stop();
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
            // This key works while typing too: in a broken mix there is no time to leave the editor first.
            if (event.key === 'F7' && !event.ctrlKey && !event.metaKey && !event.altKey && (viewMode === 'simple' || editorLayer.current)) {
                event.preventDefault();
                try {
                    if (event.shiftKey) setHint({ text: saveLoop(), shortcut: 'Shift+F7' });
                    else void goBack().then(text => setHint({ text, shortcut: 'F7' }), error => setHint({ text: String(error?.message ?? error), shortcut: 'F7' }));
                } catch (error) { setHint({ text: error instanceof Error ? error.message : 'The loop could not be saved.', shortcut: 'Shift+F7' }); }
                return;
            }
            if (target?.closest('[data-ssnn-menus]')) return;
            if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), #strudel-code-editor, [role="textbox"], [role="slider"]')) return;
            if (event.code === 'Space' && toolsPopoverRef.current?.contains(target)) return;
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
            // Phase 5: Esc immediately revokes Performer mode (`control` scope) anywhere in Studio while keeping playback running.
            if (event.code === 'Escape' && performerStatus?.active) {
                event.preventDefault();
                void performerStatus.revokeControl();
                return;
            }
            if (event.code === 'Escape' && viewMode === 'simple' && liveTakeActive && !toolsPopoverRef.current?.open) {
                if (liveTake.cancelNext('Cancelled next cue via Esc.')) {
                    event.preventDefault();
                    return;
                }
            }
            // Phase 4: Press `A` during a live take to arm a staged co-pilot draft at the next 8-bar phrase.
            if (
                key === 'a' &&
                !event.ctrlKey && !event.metaKey && !event.altKey &&
                viewMode === 'simple' &&
                liveTakeState === 'running' &&
                pendingCodeDraft &&
                armPendingCodeDraftRef.current
            ) {
                event.preventDefault();
                armPendingCodeDraftRef.current();
                return;
            }
            if (viewMode === 'simple' && liveTakeState === 'running' && /^[1-8]$/.test(event.key)) {
                const idx = Number(event.key) - 1;
                const scoreCues = liveSetlist.cues.filter(c => c.kind === 'score');
                const targetCue = scoreCues[idx];
                if (targetCue && targetCue.kind === 'score') {
                    event.preventDefault();
                    try {
                        armPanelMove({ type: 'edit', grid: 'next_phrase', label: targetCue.label, source: targetCue.source });
                    } catch { /* panel displays cue status */ }
                    return;
                }
            }
            if (event.code === 'Space') {
                event.preventDefault();
                if (liveTakeActive && masterRecording) {
                    const now = Date.now();
                    if (now - spaceStopConfirmAt.current <= 4000) {
                        spaceStopConfirmAt.current = 0;
                        liveTake.stop();
                    } else {
                        spaceStopConfirmAt.current = now;
                        setHint({ text: 'Recording active — press Space again within 4s to confirm stop', shortcut: 'Space' });
                    }
                    return;
                }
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
    /** What changed between two states of the mixer, for the take log. */
    const mixChanges = (before: ReturnType<CodePlaybackMixer['snapshot']>, after: typeof before) =>
        (Object.keys(after) as CodeMixChannel[]).flatMap(channel => (['volume', 'muted', 'solo', ...STRIP_CONTROL_NAMES] as const)
            .filter(key => before[channel][key] !== after[channel][key])
            .map(key => ({ track: channel, kind: key === 'volume' ? 'gain' : key, value: after[channel][key] ?? controlRange(key as MixControl).rest })));
    const applyManualStrip = (channel: CodeMixChannel, change: Partial<CodeMixerStrip>) => {
        for (const [id, { operations }] of scheduledMixes.current) {
            const planned = channel === 'reverb' ? { volume: operationStrips(operations).master?.reverb } : operationStrips(operations)[channel] ?? {};
            const conflicts = (Object.keys(change) as (keyof CodeMixerStrip)[]).some(key => planned[key as 'volume'] !== undefined);
            if (conflicts) liveTake.cancel(id, 'The control was changed manually.');
        }
        const before = codeMixer.snapshot();
        codeMixer.set(channel, change);
        liveTake.confirmNow(channel + ' mixer', mixChanges(before, codeMixer.snapshot()));
    };
    const codeLab = <LiveSoundLaboratory analyser={analyser} playing={playing} tracks={state?.tracks}
        selectedTrack={selectedTrack} onSelectTrack={setSelectedTrack} onVolumeChange={editLiveGain}
        onMute={muteLiveTrack} onSolo={soloLiveTrack} mixer={codeMixer} onSetStrip={applyManualStrip}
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
    // The key of what is playing, unless the musician fixed one. Before any note, the session's own setting.
    const activeMusicalKey = chosenKey ?? gardenView?.musicalKey ?? heardKey ?? (songMode ? arrangement.scale : state?.scale) ?? 'C minor';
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
            bpm: doc?.bpm ?? explicitRoomBpmRef.current ?? tempo, rackPlaying: livePlaying && !editorLayer.current };
    };
    // F-007a & DJ4.65: Keep the hosted snapshot's five tracks bound to the active Code score while
    // in Code view, while Code playback is running, or during a live take (even when viewing DJ/Arrange),
    // and guarantee monotonic revision numbering across all workspace switches so /sync never 409s.
    const currentCodeEditorSource = editorDraft ?? formatStrudelDisplayCode(editorSource);
    const keepCodeTracksActive = viewMode === 'simple' || editorPlayback === 'playing' || liveTakeActive;
    const extractedCodeTracks = useMemo(
        () => (keepCodeTracksActive ? extractCodeMixerTracks(currentCodeEditorSource) : null),
        [keepCodeTracksActive, currentCodeEditorSource],
    );
    const hostedProject = useMemo(() => {
        const activeTracks = extractedCodeTracks ?? studioProject.tracks;
        const key = JSON.stringify(activeTracks);
        const tracker = codeSnapshotState.current;
        if (tracker.tracks === null) {
            tracker.revision = Math.max(tracker.revision, studioProject.revision);
            tracker.tracksKey = key;
            tracker.tracks = activeTracks;
        } else if (tracker.tracksKey !== key) {
            tracker.revision = Math.max(tracker.revision + 1, studioProject.revision + 1);
            tracker.tracksKey = key;
            tracker.tracks = activeTracks;
        } else if (studioProject.revision > tracker.revision) {
            tracker.revision = studioProject.revision;
        }
        return {
            ...studioProject,
            revision: tracker.revision,
            tracks: activeTracks,
        };
    }, [extractedCodeTracks, studioProject]);
    const hostedProjectRef = useRef(hostedProject);
    hostedProjectRef.current = hostedProject;

    // F-007b: Stage co-pilot drafts directly against the Code editor's labelled stack when on the Code surface.
    const stagePairedCodeDraft = useCallback((proposal: StudioPairedTrackProposal): StudioPairingAck => {
        const currentSource = readPairedDocument().source;
        const tracks = (viewMode === 'simple' || editorPlayback === 'playing' || liveTakeActive) ? extractCodeMixerTracks(currentSource) : null;
        if (!tracks) return stagePairedDraft(proposal);
        const reject = (reason: string): StudioPairingAck => ({ requestId: proposal.requestId, status: 'rejected', reason });
        if (proposal.expiresAt <= Date.now()) return reject('Draft expired.');
        if (proposal.baseRevision !== hostedProjectRef.current.revision) {
            return reject('The editor revision changed. Read the current project and try again.');
        }
        if (pendingCodeDraft) {
            return reject('A co-pilot draft is already open for review in the Code view.');
        }
        if ('kind' in proposal && proposal.kind === 'range') {
            const spliced = spliceHostedRange(tracks[proposal.trackId] ?? '', proposal);
            if (!spliced.ok) return reject('The selected track range no longer matches the Code editor.');
            const res = replaceCodeMixerSection(currentSource, proposal.trackId, spliced.source);
            if (!res.ok) {
                return {
                    requestId: proposal.requestId,
                    status: 'rejected',
                    reason: res.reason,
                    ...(res.diagnostics ? { diagnostics: toHostedDiagnostics(res.diagnostics) } : {}),
                };
            }
            setCodeDraftError('');
            setPendingCodeDraft({
                requestId: proposal.requestId,
                label: `${CHANNEL_NAMES[proposal.trackId]} range`,
                nextSource: res.source,
                sections: [{ trackId: proposal.trackId, before: res.before, after: res.normalizedBody }],
            });
            return { requestId: proposal.requestId, status: 'staged' };
        }
        if ('kind' in proposal && proposal.kind === 'multi_track') {
            const res = replaceCodeMixerSections(currentSource, proposal.edits.map(e => ({ trackId: e.trackId, body: e.source })));
            if (!res.ok) {
                return {
                    requestId: proposal.requestId,
                    status: 'rejected',
                    reason: res.reason,
                    ...(res.diagnostics ? { diagnostics: toHostedDiagnostics([{ trackId: res.trackId ?? 'drums', diagnostics: res.diagnostics }]) } : {}),
                };
            }
            setCodeDraftError('');
            setPendingCodeDraft({
                requestId: proposal.requestId,
                label: 'Multi-track update',
                nextSource: res.source,
                sections: res.sections,
            });
            return { requestId: proposal.requestId, status: 'staged' };
        }
        if (!('kind' in proposal)) {
            const res = replaceCodeMixerSection(currentSource, proposal.trackId, proposal.source);
            if (!res.ok) {
                return {
                    requestId: proposal.requestId,
                    status: 'rejected',
                    reason: res.reason,
                    ...(res.diagnostics ? { diagnostics: toHostedDiagnostics(res.diagnostics) } : {}),
                };
            }
            setCodeDraftError('');
            setPendingCodeDraft({
                requestId: proposal.requestId,
                label: CHANNEL_NAMES[proposal.trackId],
                nextSource: res.source,
                sections: [{ trackId: proposal.trackId, before: res.before, after: res.normalizedBody }],
            });
            return { requestId: proposal.requestId, status: 'staged' };
        }
        return stagePairedDraft(proposal);
    }, [pendingCodeDraft, stagePairedDraft, viewMode]);

    // Phase 4: Stage a full setlist proposal for musician approval in the Code view.
    const stagePairedSetlist = useCallback((draft: HostedPendingSetlistDraft): StudioPairingAck => {
        if (draft.expiresAt <= Date.now()) {
            return { requestId: draft.requestId, status: 'rejected', reason: 'Setlist proposal expired.' };
        }
        if (pendingSetlistDraft) {
            return { requestId: draft.requestId, status: 'rejected', reason: 'Another setlist proposal is already waiting for review.' };
        }
        const snap = liveTake.snapshot();
        if (snap.state === 'running' && draft.plan.cues.some(c => c.bar <= snap.bar)) {
            const prior = draft.plan.replacesRequestId ? approvedSetlistsRef.current.get(draft.plan.replacesRequestId) : undefined;
            const changedFired = draft.plan.cues.some(c => {
                if (c.bar > snap.bar) return false;
                const old = prior?.cues.find(item => item.id === c.id);
                return !old || JSON.stringify(old) !== JSON.stringify(c);
            });
            if (changedFired) {
                return { requestId: draft.requestId, status: 'rejected', reason: 'Cannot modify cues that already fired.' };
            }
        }
        setSetlistDraftError('');
        setPendingSetlistDraft(draft);
        return { requestId: draft.requestId, status: 'staged' };
    }, [pendingSetlistDraft, liveTake]);

    // Phase 4 & Live DJ v2: Build rich read-only take status snapshot (F-025 universal levels, timing health, sections, mix, pendingDraft, setlist, performer).
    const readTakeStatus = useCallback((): HostedTakeStatus => {
        const snap = liveTake.snapshot();
        const masterAnalyser = analyser ?? getStudioMasterAnalyser();
        const meterLevels = readStudioMixerLevels(masterAnalyser);
        const codeStemLevels = codeMixer.readStemLevels();
        const mergedTracks: Record<string, { peakDbfs: number; rmsDbfs: number }> = {};
        if (meterLevels?.tracks) {
            for (const [k, v] of Object.entries(meterLevels.tracks)) {
                if (v) mergedTracks[k] = { peakDbfs: v.peakDbfs, rmsDbfs: v.rmsDbfs };
            }
        }
        for (const [k, v] of Object.entries(codeStemLevels)) {
            if (v) mergedTracks[k] = { peakDbfs: v.peakDbfs, rmsDbfs: v.rmsDbfs };
        }
        const levels: HostedTakeStatus['levels'] = meterLevels
            ? {
                  peakDbfs: meterLevels.master.peakDbfs,
                  rmsDbfs: meterLevels.master.rmsDbfs,
                  ...(Object.keys(mergedTracks).length ? { tracks: mergedTracks } : {}),
              }
            : null;
        const timingHealth = readStudioTimingHealth();
        let parsedSections: { bar: number; name: string }[] = [];
        let startBlockedReason: string | null = null;
        if (tempoUncommittedReason) {
            startBlockedReason = tempoUncommittedReason;
        } else {
            try {
                parsedSections = readSectionsText(liveSetlist.sectionsText, liveSetlist.bars);
            } catch (err) {
                startBlockedReason = err instanceof Error ? err.message : 'Invalid section map.';
            }
        }
        if (!startBlockedReason) {
            const docSource = readPairedDocument().source.trim();
            if (!docSource || docSource === 'silence') {
                startBlockedReason = 'Enter a Code score before recording.';
            }
        }
        const heard = ears.read(), dropoutsNow = readStudioDropouts();
        dropoutsBefore.current ??= dropoutsNow;
        const dropoutStats = dropoutsBetween(dropoutsBefore.current, dropoutsNow);
        const underrunCount = dropoutStats.dropouts ?? 0;
        const underrunTotalMs = dropoutStats.dropoutMs ?? 0;
        const speakerHealth = speakerHealthReport({
            underrunCount,
            underrunTotalMs,
            captureMode: captureModeFor({ recording: snap.recording, video: recordShowcaseVideo }),
            latencyHintSec: 0.03,
            status: underrunTotalMs >= 2000 ? 'stalled' : underrunCount > 0 ? 'degraded' : 'healthy',
        });
        ears.setSpeakerHealth(speakerHealth);
        const nowPerfMs = performance.now();
        if (nowPerfMs - cachedEarsV3Ref.current.at >= 800) {
            cachedEarsV3Ref.current = {
                at: nowPerfMs,
                value: sanitizeHearingV3ForWire(ears.readV3()) ?? undefined,
            };
        }
        const earsV3 = cachedEarsV3Ref.current.value;
        const mixSnap = codeMixer.snapshot();
        const tone = mixTone(channel => channel === 'master' ? { ...mixSnap.master, reverb: mixSnap.reverb.volume } : mixSnap[channel]);
        const nextPhraseBar = Math.ceil(Math.max(1, snap.bar) / 8) * 8 + 1;
        const approvedId = approvedSetlistIdRef.current;
        const approvedPlan = approvedId ? approvedSetlistsRef.current.get(approvedId) : undefined;
        const activeCrowdReq = (globalThis as { __aetherCrowdRequest?: HostedTakeStatus['crowdRequest'] }).__aetherCrowdRequest ?? null;
        return {
            takeId: snap.takeId,
            state: snap.state,
            bar: snap.bar,
            endBar: snap.endBar,
            bpm: (['running', 'tail'].includes(snap.state) ? snap.tempo : undefined) ?? snap.bpm ?? readPairedDocument().bpm,
            phrase: snap.phrase ?? Math.floor(Math.max(0, snap.bar - 1) / 8) + 1,
            beatInBar: snap.beatInBar ?? 1,
            ...(codeMeter.current === '4/4' ? {} : { meter: codeMeter.current }),
            section: snap.section,
            recording: snap.recording,
            elapsedSeconds: snap.elapsedSeconds,
            pageVisible: timingHealth.pageVisible,
            workerClockActive: timingHealth.workerClockActive,
            lateQueriesLastSec: timingHealth.lateQueriesLastSec,
            timingRisk: timingHealth.timingRisk,
            startBlockedReason,
            sections: parsedSections,
            mix: {
                master: mixSnap.master.volume,
                stems: {
                    drums: mixSnap.drums.volume,
                    bass: mixSnap.bass.volume,
                    melody: mixSnap.melody.volume,
                    voice: mixSnap.voice.volume,
                    fx: mixSnap.fx.volume,
                },
                muted: CODE_STEMS.filter((s) => mixSnap[s].muted),
                soloed: CODE_STEMS.filter((s) => mixSnap[s].solo),
                ...(Object.keys(tone).length ? { tone } : {}),
            },
            safeLoop: safeLoop ? { from: safeLoop.place } : null,
            ownSounds: ownSounds.snapshot().map(({ name, bars, seconds }) => ({ name, bars, seconds: Math.round(seconds * 100) / 100 })),
            hearing: heard ? { ...heard, key: heardKey, dropouts: dropoutStats.dropouts } : null,
            ...(earsV3 ? { earsV3 } : {}),
            speakerHealth,
            hybrid: hybridBridge.readHostedSnapshot({
                codeStemsActive: playingCodeStems,
                recordingActive: snap.recording,
                recordingElapsedSec: snap.elapsedSeconds,
            }),
            ...(performerStatus?.active
                ? { crateShare: buildStudioCrateShare(true, performerStatus.clientLabel) }
                : {}),
            rehearsals: rehearsed.map(({ requestId, bar, set, report: { problems, notes, key, mix, stems } }) => ({
                requestId,
                ...(bar ? { bar } : {}),
                problems: problems.slice(0, 24).map(({ text }) => text.slice(0, 200)),
                notes: notes.map(note => note.slice(0, 200)),
                key,
                mix,
                stems,
                ...(set?.sections ? { sections: set.sections } : {}),
            })),
            ...(activeCrowdReq && snap.state === 'running' && snap.bar >= activeCrowdReq.injectedAtBar
                ? { crowdRequest: activeCrowdReq }
                : {}),
            pendingDraft: pendingCodeDraft
                ? {
                      requestId: pendingCodeDraft.requestId,
                      status: 'staged',
                      armableBars: [nextPhraseBar, nextPhraseBar + 8],
                  }
                : null,
            setlist: approvedId && approvedPlan
                ? {
                      requestId: approvedId,
                      cues: approvedPlan.cues.slice(0, 32).map((cue) => {
                          const liveCue = (snap.cues ?? []).find((c) => c.label === cue.label && c.plannedBar === cue.bar);
                          return {
                              id: cue.id,
                              bar: cue.bar,
                              status: liveCue?.status ?? (snap.bar >= cue.bar ? 'passed' : 'queued'),
                          };
                      }),
                  }
                : null,
            performer: performerStatus
                ? {
                      active: performerStatus.active,
                      clientLabel: performerStatus.clientLabel,
                      controlExpiresAt: performerStatus.controlExpiresAt,
                  }
                : { active: false, controlExpiresAt: null },
            nextCues: (snap.cues ?? [])
                .filter(c => c.status === 'armed')
                .map(c => ({
                    requestId: c.requestId,
                    label: c.label,
                    targetBar: c.targetBar,
                    ...(c.beat !== undefined ? { beat: c.beat } : {}),
                    leadBars: c.leadBars,
                })),
            ledgerTail: snap.ledger.slice(-12).map(entry => ({
                requestId: entry.requestId,
                label: entry.label,
                ...(entry.plannedBar !== undefined ? { plannedBar: entry.plannedBar } : {}),
                bar: entry.bar,
                ...(entry.beat !== undefined ? { beat: entry.beat } : {}),
                ...(typeof entry.lateMs === 'number' ? { lateMs: entry.lateMs } : {}),
                seconds: entry.seconds,
                status: 'applied' as const,
            })),
            levels,
        };
    }, [liveTake, analyser, codeMixer, tempoUncommittedReason, liveSetlist, pendingCodeDraft, performerStatus, safeLoop, rehearsed, ears, heardKey, recordShowcaseVideo, hybridBridge, playingCodeStems]);

    // F-009: Pairing and remote transport never stop an already-running Code editor mix unexpectedly.
    const performPairedCodeTransport = useCallback((action: StudioTransportAction, stillAuthorized: () => boolean) => {
        if (viewMode === 'simple') {
            if (!stillAuthorized()) return false;
            if (action === 'stop') {
                if (editorLayer.current) { stopEditor(); return true; }
                return performPairedTransport(action, stillAuthorized);
            }
            if (editorLayer.current) return true;
            if (!isTransportAudioUnlocked()) return false;
            const doc = readPairedDocument();
            void handleRunCode(doc.source, stillAuthorized, doc.bpm).catch(() => {});
            return true;
        }
        return performPairedTransport(action, stillAuthorized);
    }, [viewMode, stopEditor, performPairedTransport, isTransportAudioUnlocked, handleRunCode]);
    /** Play the first bars of a score into memory and compare them with what has sounded. In a take, `bar` is where the score begins. */
    const rehearse = async (source: string, bar: number | null, requestId: string) => {
        const take = liveTake.snapshot(), sounding = editorLayer.current ? soundingCode.current : '';
        const secondsPerBar = readLiveTakeClock()?.secondsPerBar ?? 60 * quartersIn(meterOf(source) ?? '4/4') / readPairedDocument().bpm;
        const report = await rehearsals.check(
            { code: routeCodeMixerSource(source).code, from: bar ? bar - 1 : 0, secondsPerBar },
            sounding && sounding !== 's("~")' ? { code: routeCodeMixerSource(sounding).code, from: take.state === 'running' ? Math.max(0, take.bar - 1) : 0, secondsPerBar } : null,
        );
        setRehearsed(list => [{ requestId, bar, report }, ...list.filter(item => item.requestId !== requestId)].slice(0, 4));
        return report;
    };
    /** Rehearse the scores of a set in their order, each against the loudest before it. */
    const rehearseSet = async (cues: { label: string; bar: number; source: string }[], progress: (text: string) => void) => {
        const opening = liveSetlist.openingSource?.trim() ? liveSetlist.openingSource : readPairedDocument().source;
        const scores = [...(cues[0].bar > 1 ? [{ label: 'Bar 1 Opening', bar: 1, source: opening }] : []), ...cues];
        const found: string[] = [], loudness: number[] = [], sections: SetRehearsalSection[] = [];
        let prevLoudness: number | null = null;
        rehearsals.reset();
        for (const [i, { label, bar, source }] of scores.entries()) {
            progress(`Rehearsing ${i + 1} of ${scores.length}…`);
            const report = await rehearse(source, bar, crypto.randomUUID());
            const { problems, mix } = report;
            rehearsals.played(routeCodeMixerSource(source).code);
            const row = buildSetRehearsalSection(bar, label, report, prevLoudness);
            prevLoudness = row.loudness;
            sections.push(row);
            loudness.push(Math.round(mix.loudness));
            if (problems.length) found.push(`Bar ${bar}, ${label}: ${problems.map(({ text }) => text).join(' ')}`);
        }
        if (sections[0]?.key && !['running', 'tail'].includes(liveTake.snapshot().state)) {
            seedHeardKey(sections[0].key);
        }
        const text = found.join(' ') || `No problems in ${scores.length} scores, ${Math.min(...loudness)} to ${Math.max(...loudness)} LUFS.`;
        setRehearsed(([last, ...rest]) => [{ ...last, set: { text, ok: !found.length, sections } }, ...rest]);
    };
    /** Rehearse a score that is armed already. It rejects while there is still time to hold the score back. */
    const holdBackIfBroken = async (source: string, at: { bar: number; audioTime: number; requestId: string }, stillWaiting: () => boolean) => {
        // Notes are planned 350 ms ahead.
        const left = (at.audioTime - (readLiveTakeClock()?.audioTime ?? at.audioTime)) * 1000 - 500;
        if (left < 300) return;
        const report = await Promise.race([rehearse(source, at.bar, at.requestId).catch(() => null), new Promise<null>(resolve => setTimeout(resolve, left, null))]);
        if (report?.problems.length && stillWaiting()) throw Error(`Held back: ${report.problems[0].text}`);
    };
    const performancePort: BrowserPerformancePort = {
        take: liveTake,
        async scheduleSource(source, at, current) {
            if (!editorLayer.current || !current()) throw Error('The Code mix is no longer playing.');
            if (at.until !== undefined) throw Error('A length works with mixer moves. A score stays until the next score.');
            for (const existing of scheduledSources.current.values()) {
                if (!existing.committed && existing.cycle === at.cycle) {
                    throw Error(`Another editor change is already armed for ${livePlace(at.bar, at.beat)}.`);
                }
            }
            const routing = routeCodeMixerSource(source);
            void prepareStudioSamples(source).catch(() => {});
            if (!loadedTakeScores.current.has(source)) {
                void loadScoreSounds([{ code: routing.code, from: at.bar - 1, to: liveTake.snapshot().endBar }]).catch(() => {});
            }
            const job: { source: string; cycle: number; committed: boolean; committedAt?: number } = { source, cycle: at.cycle, committed: false };
            scheduledSources.current.set(at.requestId, job);
            await updateAudioLayer('code-editor', routing.code.trim() || 's("~")', {
                atBarBoundary: true, cycleChange: {
                    boundary: at.cycle,
                    requestId: at.requestId,
                    current: () => current() && scheduledSources.current.get(at.requestId) === job,
                    committed: () => {
                        job.committed = true;
                        job.committedAt = readLiveTakeClock()?.audioTime;
                        soundingCode.current = source;
                        rehearsals.played(routing.code);
                        queueMicrotask(() => {
                            codeMixer.activate(routing.stems);
                            setPlayingCodeStems((prev) =>
                                prev.length === routing.stems.length && prev.every((s, i) => s === routing.stems[i])
                                    ? prev
                                    : routing.stems,
                            );
                        });
                    },
                },
            });
            if (!unchecked.current.delete(at.requestId)) await holdBackIfBroken(source, at, () => !job.committed && current());
        },
        commitSource(source, requestId) {
            const job = scheduledSources.current.get(requestId);
            if (!job?.committed || job.source !== source) return false;
            if (readPairedDocument().source !== source) {
                if (editorDirtyDuringTakeRef.current) {
                    // DJB-009: Preserve unsaved performer edits in the editor while the queued cue plays live.
                    setEditorDivergedFromLive(true);
                } else {
                    writeEditorSource(source);
                    setEditorDivergedFromLive(false);
                }
            } else {
                setEditorDivergedFromLive(false);
            }
            scheduledSources.current.delete(requestId);
            return { applied: true, committedAt: job.committedAt };
        },
        scheduleMix(operations, at, current) {
            if (!current() || !editorLayer.current) throw Error('The Code mix is no longer playing.');
            const missing = operations.find(({ trackId }) => trackId !== 'master' && !isStemPlanned(trackId));
            if (missing) throw Error(`No score of this set has a ${missing.trackId} track.`);
            const moved: [CodeChannel, MixControl][] = [], clock = readLiveTakeClock();
            const confirmations: (() => boolean)[] = [];
            scheduledMixes.current.set(at.requestId, { operations, moved, confirmations });
            const gates: GateChanges = {};
            for (const op of operations) {
                if (isSwitch(op)) {
                    gates[op.trackId] = { ...gates[op.trackId], ...(op.type === 'set_mute' ? { muted: op.muted } : { solo: op.solo }) };
                    continue;
                }
                const { channel, control, value, from, durationBars = 0 } = movedControl(op);
                confirmations.push(codeMixer.scheduleMove(channel, control, {
                    from: durationBars ? from ?? codeMixer.valueAt(channel, control, at.audioTime) : value, to: value,
                    start: at.audioTime, end: durationBars && clock ? timeOf(clock, at.cycle + durationBars) : at.audioTime, until: at.until,
                }, at.requestId));
                moved.push([channel, control]);
            }
            if (Object.keys(gates).length) confirmations.push(codeMixer.scheduleGates(at.requestId, gates, at.audioTime, at.until));
        },
        commitMix(_operations, requestId) {
            const reservation = scheduledMixes.current.get(requestId);
            if (!reservation || !reservation.confirmations.every(reached => reached())) return false;
            scheduledMixes.current.delete(requestId);
            return true;
        },
        cancel(requestId) {
            const hadSource = scheduledSources.current.delete(requestId);
            if (hadSource) cancelQueuedCodeCycle(requestId);
            codeMixer.cancelGates(requestId);
            scheduledMixes.current.get(requestId)?.moved.forEach(([channel, control]) => codeMixer.cancelMoves(channel, control, requestId));
            scheduledMixes.current.delete(requestId);
        },
    };
    /** Is this track in the score that plays, or in one that is planned? */
    const isStemPlanned = (stem: InstrumentType) => scoreStems(soundingCode.current).includes(stem) ||
        liveSetlist.cues.some(cue => cue.kind === 'score' ? scoreStems(cue.source).includes(stem) : cue.kind === 'slot' && cue.trackId === stem) ||
        (liveTake.snapshot().cues ?? []).some(cue => cue.status === 'armed' &&
            (cue.changes ?? []).some(({ kind, value }) => kind === 'source' && scoreStems(String(value)).includes(stem)));
    const armPanelMove = (move: TakeMove): TakeMoveOutcome => {
        const snapshot = liveTake.snapshot();
        const requestId = crypto.randomUUID();
        const timing = {
            takeId: snapshot.takeId, afterBar: snapshot.bar, quantize: move.grid,
            ...(move.beat !== undefined ? { beat: move.beat } : {}),
            ...('forBeats' in move && move.forBeats ? { forBeats: move.forBeats } : {}),
        };
        const initial = readPairedDocument();
        const currentDocument = () => readPairedDocument().id === initial.id;
        const autoAdvanceLateBar = move.targetBar === undefined && move.grid === 'next_bar';
        let receipt;
        const notices: string[] = [];
        if (move.type === 'macro') {
            const resolved = resolveDjMacroPlacement(move.macroId, {
                barBeatsCount: barBeats(),
                currentBar: snapshot.bar,
                currentBeatInBar: snapshot.beatInBar,
                endBar: snapshot.endBar,
                targetBar: move.targetBar,
                beat: move.beat,
            });
            let ops = resolved.operations;
            const macroTiming = {
                takeId: snapshot.takeId,
                afterBar: snapshot.bar,
                quantize: 'next_bar' as const,
                ...(resolved.beat !== 1 ? { beat: resolved.beat } : {}),
                ...(resolved.forBeats ? { forBeats: resolved.forBeats } : {}),
            };
            const macroChanges: LiveChange[] = [
                ...operationChanges(ops),
                ...(resolved.forBeats ? [{ track: ops[0]?.trackId ?? 'master', kind: 'forBeats', value: resolved.forBeats }] : []),
            ];
            receipt = liveTake.arm({
                requestId,
                timing: macroTiming,
                targetBar: resolved.targetBar,
                autoAdvanceLateBar: move.targetBar === undefined,
                mixerOnly: true,
                label: resolved.spec.label,
                changes: macroChanges,
                prepare: (at, stillArmed) => {
                    if (snapshot.endBar > 0) {
                        ops = trimRamps(ops, Math.max(1, snapshot.endBar - at.bar + 1));
                    }
                    return performancePort.scheduleMix(ops, { ...at, requestId }, () => currentDocument() && stillArmed());
                },
                applied: () => performancePort.commitMix(ops, requestId),
                cancel: () => performancePort.cancel?.(requestId),
            });
        } else if (move.type === 'tempo') {
            const { bpm, bars } = move;
            receipt = liveTake.arm({
                requestId, timing, targetBar: move.targetBar, autoAdvanceLateBar,
                tempo: { bpm, bars }, label: move.label ?? tempoLabel(move), changes: tempoChanges(move), prepare: () => {},
            });
        } else if (move.type === 'edit') {
            const snapshotSource = move.source ?? initial.source;
            if (move.source === undefined) {
                editorDirtyDuringTakeRef.current = false;
            }
            if (move.anyway) unchecked.current.add(requestId);
            const before = soundingCode.current;
            if (move.source === undefined && before === snapshotSource) throw Error('Change a pattern in the editor before arming it.');
            const prev = readCodeMixerStack(before);
            const next = readCodeMixerStack(snapshotSource);
            const changes: { track: string; kind: string; value: string }[] = prev && next ? next.parts.flatMap(part => {
                const old = prev.parts.find(item => item.stem === part.stem);
                const value = snapshotSource.slice(part.start, part.end);
                return old && before.slice(old.start, old.end) === value ? [] : [{ track: part.stem, kind: 'pattern', value }];
            }) : [];
            // Include the actual full revision for replay, including removed tracks and outer score edits.
            changes.push({ track: 'editor', kind: 'source', value: snapshotSource });
            // F-011: editing the editor afterwards must NOT cancel an already-armed snapshot cue.
            receipt = liveTake.arm({
                requestId,
                timing,
                targetBar: move.targetBar,
                autoAdvanceLateBar,
                label: move.label,
                changes,
                prepare: (at, stillArmed) => performancePort.scheduleSource(snapshotSource, { ...at, requestId }, () => currentDocument() && stillArmed()),
                applied: () => performancePort.commitSource(snapshotSource, requestId),
                cancel: () => performancePort.cancel?.(requestId),
            });
        } else {
            const plannedTargetBar = move.targetBar ?? plannedBar(timing);
            let effectiveBars = move.type === 'ramp' ? move.bars : 0;
            if (move.type === 'ramp' && snapshot.endBar > 0) {
                const remainingBars = Math.max(1, snapshot.endBar - Math.min(plannedTargetBar, snapshot.endBar) + 1);
                if (effectiveBars > remainingBars) {
                    notices.push(`Trimmed ${move.track} ramp from ${effectiveBars} to ${remainingBars} bars to finish by bar ${snapshot.endBar}.`);
                    effectiveBars = remainingBars;
                }
            }
            const control = move.type === 'ramp' ? move.control ?? 'volume' : 'volume';
            const controlName = control === 'volume' ? 'gain' : control;
            let operations: LiveMixOperation[] = move.type === 'ramp'
                ? [{ type: 'set_strip', trackId: move.track, control, value: move.to, from: move.from, durationBars: effectiveBars }]
                : [move.control === 'mute' ? { type: 'set_mute', trackId: move.track, muted: move.enabled }
                    : { type: 'set_solo', trackId: move.track, solo: move.enabled }];
            const changes: LiveChange[] = move.type === 'ramp' ? [
                { track: move.track, kind: controlName + 'From', value: move.from },
                { track: move.track, kind: controlName + 'To', value: move.to },
                { track: move.track, kind: 'durationBars', value: effectiveBars },
                { track: move.track, kind: 'finalValue', value: move.to },
            ] : [{ track: move.track, kind: move.control, value: move.enabled }];
            if (move.forBeats) changes.push({ track: move.track, kind: 'forBeats', value: move.forBeats });
            const label = move.track + ' ' + (move.type === 'ramp'
                ? controlRange(control).label.toLowerCase() + (move.bars || control === 'volume' ? ' ramp' : ' to ' + move.to)
                : move.control + (move.enabled ? ' on' : ' off'))
                + (move.forBeats ? ` for ${move.forBeats} beat${move.forBeats === 1 ? '' : 's'}` : '');
            receipt = liveTake.arm({
                requestId,
                timing,
                targetBar: move.targetBar,
                autoAdvanceLateBar,
                mixerOnly: true,
                label,
                changes,
                prepare: (at, stillArmed) => {
                    // Re-check trim if autoAdvanceLateBar shifted the target bar.
                    if (move.type === 'ramp' && snapshot.endBar > 0) {
                        operations = trimRamps(operations, Math.max(1, snapshot.endBar - at.bar + 1));
                    }
                    return performancePort.scheduleMix(operations, { ...at, requestId }, () => currentDocument() && stillArmed());
                },
                applied: () => performancePort.commitMix(operations, requestId),
                cancel: () => performancePort.cancel?.(requestId),
            });
        }
        if (receipt.status === 'expired') throw Error(receipt.reason);
        if (receipt.notice) notices.unshift(receipt.notice);
        return {
            notice: notices.length ? notices.join(' ') : undefined,
            targetBar: receipt.targetBar,
            beat: receipt.beat,
            leadBars: receipt.leadBars,
        };
    };

    /** Keep what plays now, with the mixer, as the loop to come back to. */
    const saveLoop = (byAi = false) => {
        const { source: written, bpm } = readPairedDocument(), take = liveTake.snapshot();
        const source = editorLayer.current && soundingCode.current ? soundingCode.current : written;
        if (!source.trim() || ['silence', 's("~")'].includes(source.trim())) throw Error('Play a score first, then save it as your loop.');
        const place = (take.state === 'running' ? `bar ${Math.max(1, take.bar)}` : 'before the take') + (byAi ? ', saved by the AI' : '');
        setSafeLoop({ source, bpm, mix: codeMixer.standing(), place, byHand: true });
        return `Loop saved (${place}).`;
    };
    /** Bring the saved loop back on the next bar, score and mixer. What was armed before the next score is dropped, and from there the plan goes on. */
    const goBack = async (requestId: string = crypto.randomUUID()) => {
        if (!safeLoop) throw Error('Save a loop first.');
        const { source, bpm, mix, place } = safeLoop, take = liveTake.snapshot(), clock = readLiveTakeClock();
        if (!editorLayer.current || !clock) {
            writeEditorSource(source, bpm);
            codeMixer.restore(mix);
            return 'Your loop is in the editor.';
        }
        if (take.state !== 'running') {
            codeMixer.scheduleReturn(requestId, mix, timeOf(clock, Math.ceil(clock.scheduledThrough)));
            writeEditorSource(source, bpm);
            await handleRunCode(source, undefined, bpm, true);
            return 'Back to your loop on the next bar.';
        }
        const bar = liveTake.nextBar(), { id } = readPairedDocument();
        if (bar > take.endBar) throw Error('The take ends before the next bar.');
        const next = liveTake.nextScore(bar), plan = next && codeMixer.planAt(next.audioTime);
        unchecked.current.add(requestId);
        liveTake.cancelBefore(next?.audioTime ?? Infinity, 'Dropped on the way back to the safe loop.');
        const receipt = liveTake.arm({
            requestId,
            timing: { takeId: take.takeId, afterBar: take.bar, quantize: 'next_bar' },
            targetBar: bar,
            autoAdvanceLateBar: true,
            label: `Back to the loop (${place})`,
            changes: [...mixChanges(codeMixer.snapshot(), mix), { track: 'editor', kind: 'source', value: source }],
            prepare: (at, stillArmed) => {
                scheduledMixes.current.set(requestId, { operations: [], moved: MIX_LANES, confirmations: [] });
                codeMixer.scheduleReturn(requestId, mix, at.audioTime, plan);
                return performancePort.scheduleSource(source, { ...at, requestId }, () => readPairedDocument().id === id && stillArmed());
            },
            applied: () => performancePort.commitMix([], requestId) && performancePort.commitSource(source, requestId),
            cancel: () => performancePort.cancel?.(requestId),
        });
        if (receipt.status !== 'armed') throw Error(receipt.reason ?? 'The loop could not be brought back.');
        return `Back to your loop on bar ${receipt.targetBar}.` + (next ? ` The set goes on at bar ${next.bar}.` : '');
    };

    /** Slots wait until the co-pilot fills them. */
    const armSetlistCue = (cue: SetlistCue) => {
        if (cue.kind === 'slot') return;
        const at = { grid: 'next_bar' as const, targetBar: cue.bar, beat: cue.beat };
        if (cue.kind === 'score') armPanelMove({ type: 'edit', ...at, label: cue.label, source: cue.source, anyway: true });
        else if (cue.kind === 'tempo') armPanelMove({ type: 'tempo', ...at, label: cue.label, bpm: cue.bpm, bars: cue.bars });
        else if (cue.kind === 'ramp') armPanelMove({ type: 'ramp', ...at, forBeats: cue.forBeats, track: cue.track, control: cue.control, from: cue.from, to: cue.to, bars: cue.bars });
        else armPanelMove({ type: 'gate', ...at, forBeats: cue.forBeats, track: cue.track, control: cue.control, enabled: cue.enabled });
    };

    const stemTarget = (track: InstrumentType) => Math.min(1, codeMixer.targetStrip(track).volume);
    // Phase 4: Execute approved timed AI cues (`perform` scope, never `control`) strictly from approved setlists or reviewed drafts.
    const cuePort: BrowserCuePort = {
        check(cmd) {
            if (cmd.action === 'cancel') return { ok: true };
            const snap = liveTake.snapshot();
            if (snap.state !== 'running' || snap.takeId !== cmd.timing.takeId) {
                return { ok: false, reason: 'no_active_take' };
            }
            if (!editorLayer.current || !isTransportAudioUnlocked()) {
                return { ok: false, reason: 'user_action_required' };
            }
            if (cmd.setlistRequestId) {
                const approved = approvedSetlistsRef.current.get(cmd.setlistRequestId);
                if (!approved) return { ok: false, reason: 'setlist_not_approved' };
                if (cmd.cueId) {
                    const found = approved.cues.find(c => c.id === cmd.cueId);
                    if (!found) return { ok: false, reason: 'setlist_not_approved' };
                    if (!liveTake.isAhead(found.bar, found.beat)) return { ok: false, reason: 'cue_already_fired' };
                    return { ok: true, targetBar: found.bar };
                }
            }
            if (cmd.draftRequestId && !reviewedDraftsRef.current.has(cmd.draftRequestId)) {
                return { ok: false, reason: 'draft_not_approved' };
            }
            return { ok: true, targetBar: plannedBar(cmd.timing, snap.bar) };
        },
        execute(cmd, requestId) {
            if (cmd.action === 'cancel') {
                liveTake.cancel(cmd.cueId, 'Cancelled by paired IDE.');
                return true;
            }
            const checked = cuePort.check(cmd);
            if (!checked.ok || checked.targetBar === undefined) return false;
            const targetBar = checked.targetBar;
            const snap = liveTake.snapshot();
            const initial = readPairedDocument();
            const currentDocument = () => readPairedDocument().id === initial.id;
            let resolvedSource: string | undefined;
            let resolvedLabel = cmd.label ?? 'AI timed cue';
            let timing = cmd.timing;
            let ops: LiveMixOperation[] = [];
            let tempo: LiveTempo | undefined;

            if (cmd.setlistRequestId) {
                const approved = approvedSetlistsRef.current.get(cmd.setlistRequestId);
                const cue = cmd.cueId ? approved?.cues.find(c => c.id === cmd.cueId) : undefined;
                if (cue) {
                    timing = { takeId: cmd.timing.takeId, afterBar: cmd.timing.afterBar, quantize: 'next_bar', beat: cue.beat, forBeats: cue.forBeats };
                    resolvedLabel = cmd.label ?? cue.label;
                    if (cue.kind === 'score') {
                        if (cue.source) resolvedSource = cue.source;
                        else if (cue.edits?.length) {
                            const spliced = replaceCodeMixerSections(soundingCode.current || initial.source, cue.edits.map(e => ({ trackId: e.trackId, body: e.source })));
                            if (spliced.ok) resolvedSource = spliced.source;
                        }
                    } else if (cue.kind === 'tempo') tempo = { bpm: cue.bpm!, bars: cue.durationBars };
                    else ops = cueOperations(cue, stemTarget);
                }
            }
            if (cmd.draftRequestId) {
                const reviewed = reviewedDraftsRef.current.get(cmd.draftRequestId);
                if (reviewed) {
                    resolvedSource = reviewed.source;
                    resolvedLabel = cmd.label ?? reviewed.label;
                }
            }
            ops = withRamps([...ops, ...cmd.operations ?? []], cmd.ramps, stemTarget);

            if (!resolvedSource && !tempo && ops.length === 0) return false;
            if (cmd.setlistRequestId) unchecked.current.add(requestId);
            const changes: LiveChange[] = tempo ? tempoChanges(tempo) : [];
            if (resolvedSource) changes.push({ track: 'editor', kind: 'source', value: resolvedSource });
            changes.push(...operationChanges(ops));

            const receipt = liveTake.arm({
                requestId,
                timing,
                ...(timing.quantize === 'next_beat' ? {} : { targetBar }),
                mixerOnly: !resolvedSource && !tempo,
                tempo,
                label: resolvedLabel,
                changes,
                prepare: async (at, stillArmed) => {
                    if (ops.length > 0) {
                        const rem = snap.endBar > 0 ? Math.max(1, snap.endBar - at.bar + 1) : 256;
                        performancePort.scheduleMix(trimRamps(ops, rem), { ...at, requestId }, () => currentDocument() && stillArmed());
                    }
                    if (resolvedSource) {
                        await performancePort.scheduleSource(resolvedSource, { ...at, requestId }, () => currentDocument() && stillArmed());
                    }
                },
                applied: () => {
                    const mixOk = ops.length > 0 ? performancePort.commitMix(ops, requestId) : true;
                    const srcOk = resolvedSource ? performancePort.commitSource(resolvedSource, requestId) : true;
                    return mixOk && srcOk;
                },
                cancel: () => performancePort.cancel?.(requestId),
            });
            if (receipt.status !== 'armed') return false;
            armedCommandCueRef.current.add(requestId);
            return true;
        },
    };

    // Live DJ v2 Phase 4: Pre-approved co-pilot slot fill (`perform` scope, validated against Strudel + scale + constraints).
    const slotFillPort: BrowserSlotFillPort = {
        check(cmd) {
            const snap = liveTake.snapshot();
            if (snap.state !== 'running') return { ok: false, reason: 'no_active_take' };
            if (!editorLayer.current || !isTransportAudioUnlocked()) return { ok: false, reason: 'user_action_required' };
            const approved = approvedSetlistsRef.current.get(cmd.setlistRequestId);
            if (!approved) return { ok: false, reason: 'setlist_not_approved' };
            const slot = approved.cues.find((c) => c.id === cmd.slotId && c.kind === 'slot');
            if (!slot || !slot.trackId) return { ok: false, reason: 'slot_not_found' };
            const deadline = slot.fillBy ?? Math.max(1, slot.bar - 1);
            if (snap.bar > deadline || slot.bar <= snap.bar) return { ok: false, reason: 'slot_deadline_passed' };
            const check = validateSlotFillSource(cmd.source, slot.constraints);
            if (!check.ok) return { ok: false, reason: check.code };
            return { ok: true, targetBar: slot.bar };
        },
        execute(cmd, requestId) {
            const checked = slotFillPort.check(cmd);
            if (!checked.ok) return false;
            const approved = approvedSetlistsRef.current.get(cmd.setlistRequestId);
            const slot = approved?.cues.find((c) => c.id === cmd.slotId && c.kind === 'slot');
            if (!slot || !slot.trackId) return false;
            const snap = liveTake.snapshot();
            const initial = readPairedDocument();
            const baseSource = soundingCode.current || initial.source;
            const spliced = replaceCodeMixerSection(baseSource, slot.trackId, cmd.source);
            if (!spliced.ok) return false;
            const currentDocument = () => readPairedDocument().id === initial.id;
            const receipt = liveTake.arm({
                requestId,
                timing: { takeId: snap.takeId, afterBar: snap.bar, quantize: 'next_bar' },
                targetBar: slot.bar,
                label: `Slot · ${slot.label}`,
                changes: [
                    { track: slot.trackId, kind: 'pattern', value: spliced.normalizedBody },
                    { track: 'editor', kind: 'source', value: spliced.source },
                ],
                prepare: (at, stillArmed) => performancePort.scheduleSource(spliced.source, { ...at, requestId }, () => currentDocument() && stillArmed()),
                applied: () => performancePort.commitSource(spliced.source, requestId),
                cancel: () => performancePort.cancel?.(requestId),
            });
            if (receipt.status !== 'armed') return false;
            armedCommandCueRef.current.add(requestId);
            setLiveSetlist({
                ...liveSetlist,
                cues: liveSetlist.cues.map((c) =>
                    c.kind === 'slot' && c.id === slot.id ? { ...c, filledSource: spliced.normalizedBody } : c,
                ),
            });
            return true;
        },
    };

    const rehearsePort: BrowserRehearsePort = {
        check(cmd) {
            if (cmd.source && !validatePerformerCode(cmd.source).ok) return { ok: false, reason: 'invalid_draft' };
            if (cmd.edits?.length) {
                for (const edit of cmd.edits) {
                    if (!validatePerformerCode(edit.source).ok) return { ok: false, reason: 'invalid_draft' };
                }
            }
            if (cmd.sections?.length) {
                for (const section of cmd.sections) {
                    if (!validatePerformerCode(section.source).ok) return { ok: false, reason: 'invalid_draft' };
                }
            }
            return { ok: true };
        },
        async execute(cmd, requestId) {
            const checked = rehearsePort.check(cmd);
            if (!checked.ok) return false;
            try {
                if (cmd.sections?.length) {
                    for (const section of cmd.sections) {
                        const routed = routeCodeMixerSource(section.source);
                        await prepareStudioSamples(section.source).catch(() => {});
                        await loadScoreSounds([{ code: routed.code, from: Math.max(0, section.bar - 1), to: section.bar + 3 }]).catch(() => {});
                    }
                    const found: string[] = [];
                    const loudness: number[] = [];
                    const sections: SetRehearsalSection[] = [];
                    let prevLoudness: number | null = null;
                    let lastReport: Awaited<ReturnType<typeof rehearse>> | null = null;
                    rehearsals.reset();
                    for (const section of cmd.sections) {
                        const label = section.label ?? `Bar ${section.bar}`;
                        const report = await rehearse(section.source, section.bar, `${requestId}-b${section.bar}`);
                        lastReport = report;
                        rehearsals.played(routeCodeMixerSource(section.source).code);
                        const row = buildSetRehearsalSection(section.bar, label, report, prevLoudness);
                        prevLoudness = row.loudness;
                        sections.push(row);
                        loudness.push(Math.round(report.mix.loudness));
                        if (report.problems.length) {
                            found.push(`Bar ${section.bar}, ${label}: ${report.problems.map(({ text }) => text).join(' ')}`);
                        }
                    }
                    if (lastReport) {
                        const text = found.join(' ') || `No problems in ${sections.length} scores, ${Math.min(...loudness)} to ${Math.max(...loudness)} LUFS.`;
                        setRehearsed(list => [
                            { requestId, bar: cmd.sections![0].bar, report: lastReport!, set: { text, ok: !found.length, sections } },
                            ...list.filter(item => item.requestId !== requestId),
                        ].slice(0, 4));
                    }
                    commandUpdateQueueRef.current.push({ requestId, status: 'completed' });
                    return true;
                }
                const baseSource = soundingCode.current || readPairedDocument().source;
                let resolvedSource = cmd.source;
                if (!resolvedSource && cmd.edits?.length) {
                    const spliced = replaceCodeMixerSections(baseSource, cmd.edits.map(e => ({ trackId: e.trackId, body: e.source })));
                    if (!spliced.ok) return false;
                    resolvedSource = spliced.source;
                }
                if (!resolvedSource) return false;
                const routed = routeCodeMixerSource(resolvedSource);
                await prepareStudioSamples(resolvedSource).catch(() => {});
                const fromBar = Math.max(0, (cmd.bar ?? 1) - 1);
                await loadScoreSounds([{ code: routed.code, from: fromBar, to: fromBar + 4 }]).catch(() => {});
                await rehearse(resolvedSource, cmd.bar ?? null, requestId);
                commandUpdateQueueRef.current.push({ requestId, status: 'completed' });
                return true;
            } catch {
                commandUpdateQueueRef.current.push({ requestId, status: 'expired', reason: 'Rehearsal failed in browser.' });
                return true;
            }
        },
    };

    type SinglePerformerMove = HostedPerformMove & { rehearse?: true };

    const checkSinglePerformMove = (
        move: SinglePerformerMove,
        snap: LiveTakeSnapshot,
    ): { ok: true; targetBar?: number } | { ok: false; reason: 'invalid_draft' | 'late' } => {
        if (move.source && !validatePerformerCode(move.source).ok) return { ok: false, reason: 'invalid_draft' };
        if (move.edits?.length) {
            for (const edit of move.edits) {
                if (!validatePerformerCode(edit.source).ok) return { ok: false, reason: 'invalid_draft' };
            }
        }
        if (move.rehearse) return { ok: true };
        const running = snap.state === 'running' || snap.state === 'tail';
        if (move.bpm !== undefined && running && (snap.state === 'tail' || (move.targetBar === undefined && !move.timing))) {
            return { ok: false, reason: 'invalid_draft' };
        }
        if (snap.state === 'running' && (move.targetBar !== undefined || move.timing || move.macro !== undefined)) {
            if (move.macro !== undefined && move.targetBar === undefined && !move.timing) {
                const macroPlacement = resolveDjMacroPlacement(move.macro, {
                    barBeatsCount: barBeats(),
                    currentBar: snap.bar,
                    currentBeatInBar: snap.beatInBar,
                    endBar: snap.endBar,
                });
                return { ok: true, targetBar: macroPlacement.targetBar };
            }
            const targetBar = move.targetBar ?? plannedBar(move.timing!, snap.bar);
            const onNextBeat = move.targetBar === undefined && move.timing!.quantize === 'next_beat';
            if (!onNextBeat && !liveTake.isAhead(targetBar, move.targetBar ? move.beat : move.timing!.beat)) {
                return { ok: false, reason: 'late' };
            }
            return { ok: true, targetBar };
        }
        return { ok: true };
    };

    // Live DJ v2 Phase 5 + v1.3: Opt-in Performer mode (`control` scope) with Strudel validator, DJ macros, batched moves[], brickwall limiter, Undo, and ledger.
    const performerPort: BrowserPerformerPort = {
        check(cmd) {
            if (!performerStatus?.active) return { ok: false, reason: 'control_expired' };
            if (performerStatus.controlExpiresAt && performerStatus.controlExpiresAt <= Date.now()) {
                return { ok: false, reason: 'control_expired' };
            }
            if (!isTransportAudioUnlocked()) return { ok: false, reason: 'user_action_required' };
            const snap = liveTake.snapshot();
            if (cmd.v14) {
                const env: HostedV14PerformEnvelope = cmd.v14;
                if (env.kind === 'bundle') {
                    if (env.codeEdits?.length) {
                        for (const edit of env.codeEdits) {
                            if (!validatePerformerCode(edit.source).ok) return { ok: false, reason: 'invalid_draft' };
                        }
                    }
                    const targetBar = cmd.targetBar ?? (cmd.timing ? plannedBar(cmd.timing, snap.bar) : undefined);
                    if (snap.state === 'running' && targetBar !== undefined && !liveTake.isAhead(targetBar, cmd.beat)) {
                        return { ok: false, reason: 'late' };
                    }
                    return { ok: true, ...(targetBar !== undefined ? { targetBar } : {}) };
                }
                if (env.action === 'replace') {
                    if (env.source && !validatePerformerCode(env.source).ok) return { ok: false, reason: 'invalid_draft' };
                    if (env.edits?.length) {
                        for (const edit of env.edits) {
                            if (!validatePerformerCode(edit.source).ok) return { ok: false, reason: 'invalid_draft' };
                        }
                    }
                    const targetBar = env.targetBar ?? cmd.targetBar;
                    if (snap.state === 'running' && targetBar !== undefined && !liveTake.isAhead(targetBar, env.beat ?? cmd.beat)) {
                        return { ok: false, reason: 'late' };
                    }
                    return { ok: true, ...(targetBar !== undefined ? { targetBar } : {}) };
                }
                return { ok: true };
            }
            if (cmd.moves?.length) {
                let earliestTargetBar: number | undefined;
                for (const sub of cmd.moves) {
                    const subCheck = checkSinglePerformMove(sub, snap);
                    if (!subCheck.ok) return subCheck;
                    if (subCheck.targetBar !== undefined) {
                        earliestTargetBar = earliestTargetBar === undefined
                            ? subCheck.targetBar
                            : Math.min(earliestTargetBar, subCheck.targetBar);
                    }
                }
                return { ok: true, ...(earliestTargetBar !== undefined ? { targetBar: earliestTargetBar } : {}) };
            }
            return checkSinglePerformMove(cmd, snap);
        },
        async execute(cmd, requestId) {
            const checked = performerPort.check(cmd);
            if (!checked.ok) return false;
            const snap = liveTake.snapshot();
            const initial = readPairedDocument();
            const previousSource = initial.source;
            const previousMix = structuredClone(codeMixer.snapshot());
            performerUndoRef.current = () => {
                writeEditorSource(previousSource);
                codeMixer.restore(previousMix);
                if (editorLayer.current) {
                    void handleRunCode(previousSource, undefined, readPairedDocument().bpm, true).catch(() => {});
                }
            };

            const armOrRunMove = async (
                move: SinglePerformerMove,
                cueId: string,
                runningBaseSource: string,
                trackCommandCue: boolean,
            ): Promise<{ ok: boolean; nextBaseSource: string }> => {
                const subCheck = checkSinglePerformMove(move, snap);
                if (!subCheck.ok) return { ok: false, nextBaseSource: runningBaseSource };

                let resolvedSource: string | undefined = move.source;
                if (!resolvedSource && move.edits?.length) {
                    const spliced = replaceCodeMixerSections(runningBaseSource, move.edits.map((e) => ({ trackId: e.trackId, body: e.source })));
                    if (!spliced.ok) return { ok: false, nextBaseSource: runningBaseSource };
                    resolvedSource = spliced.source;
                }
                if (move.rehearse) {
                    if (!resolvedSource) return { ok: false, nextBaseSource: runningBaseSource };
                    const running = snap.state === 'running';
                    await rehearse(resolvedSource, running ? move.targetBar ?? (move.timing ? plannedBar(move.timing) : snap.bar + 1) : null, cueId);
                    if (trackCommandCue) commandUpdateQueueRef.current.push({ requestId: cueId, status: 'completed' });
                    return { ok: true, nextBaseSource: runningBaseSource };
                }

                let effectiveBeat = move.beat;
                let effectiveForBeats = move.forBeats;
                let effectiveLabel = move.label;
                let macroOps: LiveMixOperation[] = [];
                let splitTimedMacro: ReturnType<typeof resolveDjMacroPlacement> | null = null;
                if (move.macro !== undefined) {
                    const resolvedMacro = resolveDjMacroPlacement(move.macro, {
                        barBeatsCount: barBeats(),
                        currentBar: snap.bar,
                        currentBeatInBar: snap.beatInBar,
                        endBar: snap.endBar,
                        targetBar: subCheck.targetBar ?? move.targetBar,
                        beat: move.beat ?? move.timing?.beat,
                        forBeats: move.forBeats ?? move.timing?.forBeats,
                    });
                    if (resolvedSource && resolvedMacro.forBeats !== undefined) {
                        splitTimedMacro = resolvedMacro;
                    } else {
                        effectiveBeat ??= resolvedMacro.beat !== 1 ? resolvedMacro.beat : undefined;
                        effectiveForBeats ??= resolvedMacro.forBeats;
                        effectiveLabel ??= resolvedMacro.spec.label;
                        macroOps = resolvedMacro.operations;
                    }
                }

                const armed = snap.state === 'running' && subCheck.targetBar !== undefined;
                if (move.anyway && armed) unchecked.current.add(cueId);
                if (resolvedSource && !armed && !move.anyway && editorLayer.current) {
                    const report = await rehearse(resolvedSource, null, cueId).catch(() => null);
                    const reason = report?.problems.length ? `Held back: ${report.problems[0].text}`
                        : !performerActive.current ? 'Performer mode was stopped.'
                        : readPairedDocument().source !== previousSource || liveTake.snapshot().state !== snap.state ? 'The studio changed while the score was rehearsed.' : '';
                    if (reason) {
                        if (trackCommandCue) commandUpdateQueueRef.current.push({ requestId: cueId, status: 'expired', reason: reason.slice(0, 120) });
                        return { ok: true, nextBaseSource: runningBaseSource };
                    }
                }

                const ops = [...macroOps, ...withRamps(move.operations ?? [], move.ramps, stemTarget)];
                if (move.bpm !== undefined && snap.state !== 'running' && !(resolvedSource && editorLayer.current)) {
                    writeEditorSource(resolvedSource ?? previousSource, move.bpm);
                    setTempoBpm(move.bpm);
                }

                if (armed) {
                    const currentDocument = () => readPairedDocument().id === initial.id;
                    const tempo: LiveTempo | undefined = move.bpm !== undefined ? { bpm: move.bpm, bars: move.bpmBars } : undefined;
                    const changes: LiveChange[] = tempo ? tempoChanges(tempo) : [];
                    if (resolvedSource) changes.push({ track: 'editor', kind: 'source', value: resolvedSource });
                    changes.push(...operationChanges(ops));
                    const receipt = liveTake.arm({
                        requestId: cueId,
                        timing: move.targetBar || !move.timing
                            ? { takeId: snap.takeId, afterBar: snap.bar, quantize: 'next_bar', beat: effectiveBeat, forBeats: effectiveForBeats }
                            : {
                                  ...move.timing,
                                  ...(effectiveBeat !== undefined && move.timing.beat === undefined ? { beat: effectiveBeat } : {}),
                                  ...(effectiveForBeats !== undefined && move.timing.forBeats === undefined ? { forBeats: effectiveForBeats } : {}),
                              },
                        ...(move.targetBar || move.timing?.quantize !== 'next_beat' ? { targetBar: subCheck.targetBar } : {}),
                        mixerOnly: !resolvedSource && !tempo,
                        tempo,
                        label: effectiveLabel ?? (tempo && !resolvedSource && !ops.length ? tempoLabel(tempo) : 'AI Performer move'),
                        changes,
                        prepare: async (at, stillArmed) => {
                            if (ops.length > 0) {
                                const rem = snap.endBar > 0 ? Math.max(1, snap.endBar - at.bar + 1) : 256;
                                performancePort.scheduleMix(trimRamps(ops, rem), { ...at, requestId: cueId }, () => currentDocument() && stillArmed());
                            }
                            if (resolvedSource) {
                                await performancePort.scheduleSource(resolvedSource, { ...at, requestId: cueId }, () => currentDocument() && stillArmed());
                            }
                        },
                        applied: () => {
                            const mixOk = ops.length > 0 ? performancePort.commitMix(ops, cueId) : true;
                            const srcRes = resolvedSource ? performancePort.commitSource(resolvedSource, cueId) : true;
                            if (typeof srcRes === 'boolean') return mixOk && srcRes;
                            return { ...srcRes, applied: mixOk && srcRes.applied };
                        },
                        cancel: () => performancePort.cancel?.(cueId),
                    });
                    if (receipt.status !== 'armed') return { ok: false, nextBaseSource: runningBaseSource };
                    if (splitTimedMacro) {
                        const macroCueId = `${cueId}-macro`;
                        let timedOps = splitTimedMacro.operations;
                        const macroReceipt = liveTake.arm({
                            requestId: macroCueId,
                            timing: {
                                takeId: snap.takeId,
                                afterBar: snap.bar,
                                quantize: 'next_bar',
                                ...(splitTimedMacro.beat !== 1 ? { beat: splitTimedMacro.beat } : {}),
                                ...(splitTimedMacro.forBeats ? { forBeats: splitTimedMacro.forBeats } : {}),
                            },
                            targetBar: splitTimedMacro.targetBar,
                            mixerOnly: true,
                            label: splitTimedMacro.spec.label,
                            changes: [
                                ...operationChanges(timedOps),
                                ...(splitTimedMacro.forBeats
                                    ? [{ track: timedOps[0]?.trackId ?? 'master', kind: 'forBeats', value: splitTimedMacro.forBeats }]
                                    : []),
                            ],
                            prepare: (at, stillArmed) => {
                                const rem = snap.endBar > 0 ? Math.max(1, snap.endBar - at.bar + 1) : 256;
                                timedOps = trimRamps(timedOps, rem);
                                return performancePort.scheduleMix(timedOps, { ...at, requestId: macroCueId }, () => currentDocument() && stillArmed());
                            },
                            applied: () => performancePort.commitMix(timedOps, macroCueId),
                            cancel: () => performancePort.cancel?.(macroCueId),
                        });
                        if (macroReceipt.status !== 'armed') {
                            liveTake.cancel(cueId, 'Companion macro cue rejected.');
                            return { ok: false, nextBaseSource: runningBaseSource };
                        }
                    }
                    if (trackCommandCue) armedCommandCueRef.current.add(cueId);
                    return { ok: true, nextBaseSource: resolvedSource ?? runningBaseSource };
                }

                if (resolvedSource) {
                    writeEditorSource(resolvedSource, move.bpm);
                    if (editorLayer.current) {
                        await handleRunCode(resolvedSource, undefined, move.bpm ?? readPairedDocument().bpm, true);
                    }
                    liveTake.confirmNow(effectiveLabel ?? 'AI Performer edit', [{ track: 'editor', kind: 'source', value: resolvedSource }]);
                }
                if (ops.length > 0) {
                    codeMixer.updateStrips(operationStrips(ops));
                    liveTake.confirmNow(effectiveLabel ?? 'AI Performer mix', operationChanges(ops).map(change => ({ ...change, kind: change.kind.replace(/To$/, '') })));
                }
                if (trackCommandCue) commandUpdateQueueRef.current.push({ requestId: cueId, status: 'completed' });
                return { ok: true, nextBaseSource: resolvedSource ?? runningBaseSource };
            };

            if (cmd.v14) {
                const env = cmd.v14;
                if (env.kind === 'cue_control') {
                    liveTake.cancel(
                        env.targetRequestId,
                        env.action === 'replace' ? 'Replaced by AI Performer cue.' : 'Cancelled by AI Performer.',
                    );
                    if (env.action === 'cancel') {
                        hybridBridge.cancelTransition('v14_cue_cancel');
                        commandUpdateQueueRef.current.push({ requestId, status: 'completed' });
                        return true;
                    }
                    const replaceRes = await armOrRunMove(
                        {
                            targetBar: env.targetBar ?? cmd.targetBar,
                            beat: env.beat ?? cmd.beat,
                            label: env.label ?? cmd.label ?? 'Replaced AI cue',
                            source: env.source,
                            edits: env.edits,
                            operations: env.operations,
                            ramps: env.ramps,
                            macro: env.macro,
                        },
                        requestId,
                        soundingCode.current || previousSource,
                        true,
                    );
                    return replaceRes.ok;
                }

                const preloaded = await hybridBridge.preloadBundleTracks(env);
                if (!preloaded.ok) return false;
                const nonLoadDeckOps = env.deckOps?.filter((op) => op.action !== 'load');
                const runtimeDeckEnvelope: HostedV14PerformEnvelope = {
                    kind: 'bundle',
                    ...(nonLoadDeckOps?.length ? { deckOps: nonLoadDeckOps } : {}),
                    ...(env.stemOps?.length ? { stemOps: env.stemOps } : {}),
                    ...(env.transition ? { transition: env.transition } : {}),
                };
                const hasDeckRuntimeOps = Boolean(
                    nonLoadDeckOps?.length || env.stemOps?.length || env.transition,
                );
                const hasCodeOrMixOps = Boolean(env.codeEdits?.length || env.mixerOps?.length);
                const bundleTargetBar = cmd.targetBar ?? (cmd.timing ? plannedBar(cmd.timing, snap.bar) : undefined);

                if (snap.state === 'running' && bundleTargetBar !== undefined) {
                    const immediateBarEnvelope: HostedV14PerformEnvelope | null =
                        nonLoadDeckOps?.length || env.stemOps?.length
                            ? {
                                  kind: 'bundle',
                                  ...(nonLoadDeckOps?.length ? { deckOps: nonLoadDeckOps } : {}),
                                  ...(env.stemOps?.length ? { stemOps: env.stemOps } : {}),
                              }
                            : null;
                    const scheduleHybridAtBoundary = (at: { audioTime: number }, stillArmed: () => boolean) => {
                        let fired = false;
                        let cancelAlarm: (() => void) | undefined;
                        if (env.transition) {
                            const planned = hybridBridge.scheduleHybridTransition({
                                from: env.transition.from,
                                bars: env.transition.bars,
                                style: env.transition.style,
                                targetBar: bundleTargetBar,
                                meter: meterOf(soundingCode.current || previousSource) ?? '4/4',
                            });
                            if (!planned.ok) {
                                throw Error(planned.reason ?? 'Hybrid transition rejected.');
                            }
                        }
                        const runAtDownbeat = () => {
                            if (fired || !stillArmed()) return;
                            fired = true;
                            if (immediateBarEnvelope) {
                                void hybridBridge.applyV14DeckAndStemOps(immediateBarEnvelope, {
                                    requestId,
                                    targetBar: bundleTargetBar,
                                });
                            }
                        };
                        const liveClock = readLiveTakeClock();
                        if (immediateBarEnvelope && liveClock?.alarm) {
                            cancelAlarm = liveClock.alarm(at.audioTime, runAtDownbeat);
                        }
                        return {
                            ensureFired: () => {
                                runAtDownbeat();
                                return true;
                            },
                            cancel: () => {
                                cancelAlarm?.();
                                if (env.transition) hybridBridge.cancelTransition('bundle_cancelled');
                            },
                        };
                    };

                    if (hasCodeOrMixOps) {
                        const codeRes = await armOrRunMove(
                            {
                                targetBar: bundleTargetBar,
                                beat: cmd.beat,
                                label: cmd.label ?? 'AI Hybrid Bundle',
                                edits: env.codeEdits,
                                operations: env.mixerOps?.map((op) => ({
                                    type: 'set_strip' as const,
                                    trackId: op.trackId,
                                    control: op.control,
                                    value: op.value,
                                    ...(op.durationBars !== undefined ? { durationBars: op.durationBars } : {}),
                                })),
                            },
                            requestId,
                            soundingCode.current || previousSource,
                            true,
                        );
                        if (!codeRes.ok) return false;
                        if (hasDeckRuntimeOps) {
                            const deckCueId = `${requestId}-hybrid`;
                            let handle: ReturnType<typeof scheduleHybridAtBoundary> | null = null;
                            const deckReceipt = liveTake.arm({
                                requestId: deckCueId,
                                timing: { takeId: snap.takeId, afterBar: snap.bar, quantize: 'next_bar', beat: cmd.beat },
                                targetBar: bundleTargetBar,
                                mixerOnly: true,
                                label: `${cmd.label ?? 'AI Hybrid Bundle'} (decks)`,
                                changes: [{ track: 'master', kind: 'hybridBundle', value: bundleTargetBar }],
                                prepare: (at, stillArmed) => {
                                    handle = scheduleHybridAtBoundary(at, stillArmed);
                                },
                                applied: () => handle ? handle.ensureFired() : true,
                                cancel: () => handle?.cancel(),
                            });
                            if (deckReceipt.status !== 'armed') {
                                liveTake.cancel(requestId, 'Companion hybrid deck cue rejected.');
                                armedCommandCueRef.current.delete(requestId);
                                return false;
                            }
                        }
                        return true;
                    }
                    let onlyHandle: ReturnType<typeof scheduleHybridAtBoundary> | null = null;
                    const onlyDeckReceipt = liveTake.arm({
                        requestId,
                        timing: { takeId: snap.takeId, afterBar: snap.bar, quantize: 'next_bar', beat: cmd.beat },
                        targetBar: bundleTargetBar,
                        mixerOnly: true,
                        label: cmd.label ?? 'AI Hybrid Deck Bundle',
                        changes: [{ track: 'master', kind: 'hybridBundle', value: bundleTargetBar }],
                        prepare: (at, stillArmed) => {
                            onlyHandle = scheduleHybridAtBoundary(at, stillArmed);
                        },
                        applied: () => onlyHandle ? onlyHandle.ensureFired() : true,
                        cancel: () => onlyHandle?.cancel(),
                    });
                    if (onlyDeckReceipt.status !== 'armed') return false;
                    armedCommandCueRef.current.add(requestId);
                    return true;
                }

                if (hasDeckRuntimeOps) {
                    const deckRes = await hybridBridge.applyV14DeckAndStemOps(runtimeDeckEnvelope, {
                        requestId,
                        targetBar: bundleTargetBar,
                    });
                    if (!deckRes.ok) return false;
                }
                if (hasCodeOrMixOps) {
                    const immediateRes = await armOrRunMove(
                        {
                            label: cmd.label ?? 'AI Hybrid Bundle',
                            edits: env.codeEdits,
                            operations: env.mixerOps?.map((op) => ({
                                type: 'set_strip' as const,
                                trackId: op.trackId,
                                control: op.control,
                                value: op.value,
                                ...(op.durationBars !== undefined ? { durationBars: op.durationBars } : {}),
                            })),
                        },
                        requestId,
                        soundingCode.current || previousSource,
                        true,
                    );
                    return immediateRes.ok;
                }
                commandUpdateQueueRef.current.push({ requestId, status: 'completed' });
                return true;
            }

            if (cmd.moves?.length) {
                const ordered = [...cmd.moves].sort((a, b) => {
                    const barA = a.targetBar ?? (a.timing ? plannedBar(a.timing, snap.bar) : snap.bar);
                    const barB = b.targetBar ?? (b.timing ? plannedBar(b.timing, snap.bar) : snap.bar);
                    return barA - barB || ((a.beat ?? a.timing?.beat ?? 1) - (b.beat ?? b.timing?.beat ?? 1));
                });
                let baseSrc = soundingCode.current || previousSource;
                const armedSubIds: string[] = [];
                for (let i = 0; i < ordered.length; i++) {
                    const cueId = i === 0 ? requestId : `${requestId}-m${i + 1}`;
                    const res = await armOrRunMove(ordered[i], cueId, baseSrc, i === 0);
                    if (!res.ok) {
                        for (const priorId of armedSubIds) liveTake.cancel(priorId, 'Batch move cancelled.');
                        armedCommandCueRef.current.delete(requestId);
                        return false;
                    }
                    armedSubIds.push(cueId);
                    baseSrc = res.nextBaseSource;
                }
                return true;
            }

            const singleRes = await armOrRunMove(cmd, requestId, soundingCode.current || previousSource, true);
            return singleRes.ok;
        },
    };

    const takeControlPort: BrowserTakeControlPort = {
        check(cmd) {
            if (!performerStatus?.active) return { ok: false, reason: 'control_expired' };
            if (performerStatus.controlExpiresAt && performerStatus.controlExpiresAt <= Date.now()) {
                return { ok: false, reason: 'control_expired' };
            }
            if (cmd.action === 'go_back' && liveTake.snapshot().state === 'running') return { ok: true, targetBar: liveTake.nextBar() };
            if (cmd.action !== 'start') return { ok: true };
            if (!isTransportAudioUnlocked()) return { ok: false, reason: 'user_action_required' };
            return { ok: true };
        },
        async execute(cmd, requestId) {
            const checked = takeControlPort.check(cmd);
            if (!checked.ok) return false;
            if (cmd.action === 'save_loop') {
                saveLoop(true);
                return true;
            }
            if (cmd.action === 'go_back') {
                await goBack(requestId);
                if (liveTake.receipt(requestId)) armedCommandCueRef.current.add(requestId);
                return true;
            }
            if (cmd.action === 'stop') {
                liveTake.stop();
                return true;
            }
            const bars = cmd.bars ?? liveSetlist.bars;
            const tailSeconds = cmd.tailSeconds ?? liveSetlist.tailSeconds;
            const sections = cmd.sections ?? readSectionsText(liveSetlist.sectionsText, bars);
            if (cmd.bpm) {
                writeEditorSource(readPairedDocument().source, cmd.bpm);
                setTempoBpm(cmd.bpm);
            }
            try {
                await startRecordedTake({
                    bars,
                    tailSeconds,
                    sections,
                    checkTake: cmd.checkTake ?? Boolean(liveSetlist.checkTake),
                    setlistCues: liveSetlist.cues,
                });
                return true;
            } catch {
                return false;
            }
        },
    };

    const approvePendingSetlist = () => {
        const draft = pendingSetlistDraft;
        if (!draft) return;
        setSetlistDraftError('');
        let runningSource = readPairedDocument().source;
        const converted: SetlistCue[] = [];
        // Where each control stands after the cues so far. A ramp without a start begins there.
        const standing = new Map<string, number>();
        const inOrder = [...draft.plan.cues].sort((a, b) => a.bar - b.bar || (a.beat ?? 1) - (b.beat ?? 1));
        for (const cue of inOrder) {
            if (cue.kind === 'score') {
                let nextSource = cue.source;
                if (!nextSource && cue.edits?.length) {
                    const spliced = replaceCodeMixerSections(runningSource, cue.edits.map(e => ({ trackId: e.trackId, body: e.source })));
                    if (!spliced.ok) {
                        setSetlistDraftError(`Cue "${cue.label}" failed validation: ${spliced.reason}`);
                        return;
                    }
                    nextSource = spliced.source;
                }
                if (nextSource) {
                    runningSource = nextSource;
                    converted.push({ id: cue.id, bar: cue.bar, beat: cue.beat, label: cue.label, kind: 'score', source: nextSource });
                }
            } else if (cue.kind === 'ramp' || cue.kind === 'mixer') {
                const stands = (channel: CodeChannel, control: MixControl) => standing.get(channel + control) ?? codeMixer.targetValue(channel, control);
                const moves = operationCues(cue, cueOperations(cue, track => Math.min(1, stands(track, 'volume'))), stands);
                converted.push(...moves);
                for (const move of moves) if (move.kind === 'ramp' && !move.forBeats) standing.set(move.track + (move.control ?? 'volume'), move.to);
            } else if (cue.kind === 'tempo') {
                converted.push({ id: cue.id, bar: cue.bar, beat: cue.beat, label: cue.label, kind: 'tempo', bpm: cue.bpm!, bars: cue.durationBars ?? 0 });
            } else if (cue.kind === 'slot') {
                if (cue.trackId) {
                    converted.push({
                        id: cue.id,
                        bar: cue.bar,
                        label: cue.label,
                        kind: 'slot',
                        trackId: cue.trackId,
                        ...(cue.fillBy !== undefined ? { fillBy: cue.fillBy } : {}),
                        ...(cue.constraints ? { constraints: cue.constraints } : {}),
                        origin: 'ai',
                    });
                }
            }
        }
        approvedSetlistsRef.current.set(draft.requestId, draft.plan);
        approvedSetlistIdRef.current = draft.requestId;
        setLiveSetlist({
            ...liveSetlist,
            bars: draft.plan.endBar ?? liveSetlist.bars,
            ...(draft.plan.startMix ? { startMix: draft.plan.startMix } : {}),
            cues: converted.sort((a, b) => a.bar - b.bar),
        });
        const snap = liveTake.snapshot();
        // The set starts in its own tempo. In a take that runs already, tempo cues change it.
        if (draft.plan.bpm && snap.state !== 'running' && snap.state !== 'tail') {
            setBpm(draft.plan.bpm);
            setEditorDraftBpm(draft.plan.bpm);
            if (editorLayer.current) lockTempoBpm(draft.plan.bpm);
        }
        if (snap.state === 'running') {
            if (draft.plan.replacesRequestId) {
                for (const existing of snap.cues ?? []) {
                    if (existing.status === 'armed' && existing.targetBar > snap.bar) {
                        liveTake.cancel(existing.requestId, 'Replaced by updated setlist.');
                    }
                }
            }
            for (const cue of converted) {
                if (!liveTake.isAhead(cue.bar, cue.beat)) continue;
                try {
                    armSetlistCue(cue);
                } catch {
                    // Individual cue errors surface in the per-cue status list.
                }
            }
        }
        pairingAckQueueRef.current.push({ requestId: draft.requestId, status: 'applied' });
        setPendingSetlistDraft(null);
    };
    const pairedControlPort: BrowserControlPort = {
        performance: performancePort,
        read: readPairedDocument,
        targetStrip: track => codeMixer.targetStrip(track),
        effectiveStrip: track => codeMixer.effectiveStrip(track),
        setStrips: changes => {
            const before = codeMixer.snapshot();
            codeMixer.updateStrips(changes);
            liveTake.confirmNow('Paired mixer', mixChanges(before, codeMixer.snapshot()));
        },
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
        revision: codeDraftRevision(selectedDraft), source: editorDraft ?? formatStrudelDisplayCode(editorSource),
        view: presentation ? 'home' : viewForMode(viewMode),
        visible: !presentation && viewMode === 'simple' && (codeTab === 'living' || codeTab === 'source'),
        bpm: draftTempo ?? tempo, key: activeMusicalKey, editorPlayback, transport: playbackStatus,
        audioUnlocked: isTransportAudioUnlocked, write: writeEditorSource, run: handleRunCode, stop,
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
    const codingCard = (codingReview || codingFailure) && <CodingReviewCard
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
        connected={isConnected}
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
    const stopMasterRecorder = useCallback(() => {
        const active = masterRecorderRef.current;
        if (active && active.recorder.state !== 'inactive') active.recorder.stop();
        setMasterRecording(false);
    }, []);
    const startMasterRecorder = useCallback((name: string, takeId?: string, options?: { autoDownload?: boolean; recordVideo?: boolean }) => {
        if (masterRecorderRef.current) throw Error('Finish the current recording first.');
        const masterAnalyser = getStudioMasterAnalyser();
        const ctx = masterAnalyser?.context;
        if (!masterAnalyser || !(ctx instanceof AudioContext) || typeof MediaRecorder === 'undefined') {
            throw Error('Live audio recording requires an unlocked Web Audio session.');
        }
        const dest = ctx.createMediaStreamDestination();
        masterAnalyser.connect(dest);
        const wavCapturePromise: Promise<StereoWavCaptureHandle | null> = Promise.resolve().then(() =>
            startStereoWavCapture(masterAnalyser),
        );
        const videoCapture: ShowcaseVideoCaptureHandle | null = options?.recordVideo
            ? startShowcaseVideoCapture({
                analyser: masterAnalyser,
                audioStream: dest.stream,
                readHud: () => {
                    const snap = liveTake.snapshot();
                    const levels = readStudioMixerLevels(masterAnalyser);
                    const stemLevels: Partial<Record<InstrumentType, number>> = {};
                    for (const stem of CODE_STEMS) {
                        const rmsDb = levels?.tracks?.[stem]?.rmsDbfs;
                        stemLevels[stem] = typeof rmsDb === 'number' && Number.isFinite(rmsDb)
                            ? Math.max(0, Math.min(1, (rmsDb + 48) / 48))
                            : 0;
                    }
                    return {
                        projectName,
                        bar: snap.bar || 1,
                        endBar: snap.endBar || liveSetlist.bars || 64,
                        phrase: snap.phrase ?? Math.max(1, Math.floor(Math.max(0, (snap.bar || 1) - 1) / 8) + 1),
                        bpm: snap.tempo ?? snap.bpm ?? readPairedDocument().bpm,
                        musicalKey: activeMusicalKey,
                        section: snap.section || 'Live Performance',
                        nextCueLabel: snap.next ? `${snap.next.label} @ ${livePlace(snap.next.targetBar, snap.next.beat)}` : null,
                        elapsedSeconds: snap.elapsedSeconds || 0,
                        masterPeakDbfs: takePeakDbfsRef.current ?? levels?.master?.peakDbfs ?? null,
                        stemLevels,
                    };
                },
            })
            : null;
        const disconnect = () => {
            try { masterAnalyser.disconnect(dest); } catch { /* ignore */ }
            dest.stream.getTracks().forEach(track => track.stop());
        };
        try {
            const chunks: BlobPart[] = [];
            const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : undefined;
            const recorder = mimeType ? new MediaRecorder(dest.stream, { mimeType }) : new MediaRecorder(dest.stream);
            recorder.ondataavailable = ev => { if (ev.data.size > 0) chunks.push(ev.data); };
            recorder.onstop = () => {
                if (masterRecorderRef.current?.recorder === recorder) masterRecorderRef.current = null;
                setMasterRecording(false);
                const blob = chunks.length ? new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) : null;
                let filename = '';
                if (blob) {
                    const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
                    filename = name + '.' + extension;
                    // F-013: takes stay in the recoverable archive; download is explicit unless auto-download is enabled.
                    if (options?.autoDownload) triggerFileDownload(blob, filename);
                }
                void (async () => {
                    const [wavHandle, videoBlob] = await Promise.all([
                        wavCapturePromise.catch(() => null),
                        videoCapture ? videoCapture.stop().catch(() => null) : Promise.resolve(null),
                    ]);
                    const wavResult = wavHandle ? await wavHandle.stop().catch(() => null) : null;
                    disconnect();
                    if (takeId && liveTake.snapshot().takeId === takeId) {
                        liveTake.stop();
                        if (takeStart.current?.takeId === takeId) {
                            takeStart.current = { ...takeStart.current, endedAtMs: Date.now() };
                            writeLocal(takeStorageKey + ':start', JSON.stringify(takeStart.current));
                        }
                        const wavFilename = wavResult?.blob ? `${name}.wav` : undefined;
                        const videoFilename = videoBlob && videoCapture ? `${name}-showcase.${videoCapture.extension}` : undefined;
                        await archive.save(
                            takeLog(liveTake.snapshot(), takeStart.current, takeCheckReportRef.current),
                            blob,
                            filename,
                            {
                                audioBytes: blob?.size,
                                durationSec: wavResult?.durationSec,
                                wavAudio: wavResult?.blob ?? null,
                                wavFilename,
                                wavBytes: wavResult?.blob.size,
                                videoBlob,
                                videoFilename,
                                videoBytes: videoBlob?.size,
                            },
                        );
                    }
                })();
            };
            recorder.onerror = () => {
                setSpeechError('The master recorder encountered an error. Keep the partial take and record again.');
                liveTake.stop();
            };
            recorder.start();
            masterRecorderRef.current = { recorder, dest, source: masterAnalyser };
            setMasterRecording(true);
            setSpeechError('');
            return ctx.currentTime;
        } catch (error) {
            disconnect();
            throw error;
        }
    }, [liveTake, archive, activeMusicalKey, liveSetlist.bars, projectName, takeStorageKey]);
    useEffect(() => stopMasterRecorder, [stopMasterRecorder]);
    const toggleMasterRecord = async () => {
        if (masterRecorderRef.current) {
            liveTake.stop();
            stopMasterRecorder();
            return;
        }
        try {
            if (!isTransportAudioUnlocked() && !await startSession()) return;
            startMasterRecorder(slugifyFilename(projectName) || 'strudelai-take', undefined, { autoDownload: true });
            if (!playing) void beginPlay();
        } catch (error) { setSpeechError(error instanceof Error ? error.message : 'Could not start the recorder.'); }
    };
    const startRecordedTake = async (setup: TakeSetup, onStatus: (text: string) => void = () => {}) => {
        // F-004: flush any valid pending tempo entry, or block with a clear reason if uncommitted/invalid.
        const flushed = tempoFlushRef.current?.() ?? { ok: true };
        if (!flushed.ok) throw Error(flushed.reason || 'Commit a valid BPM before starting a take.');
        if (liveSetlist.openingSource?.trim() && readPairedDocument().source !== liveSetlist.openingSource) {
            writeEditorSource(liveSetlist.openingSource);
        }
        const doc = readPairedDocument();
        const takeBpm = flushed.bpm ?? doc.bpm;
        if (masterRecorderRef.current) throw Error('Finish the current recording first.');
        if (!doc.source.trim() || doc.source.trim() === 'silence') throw Error('Enter a Code score before recording.');
        if (!readLiveTakeClock() || !hasActiveAudioLayer('code-editor')) {
            // Prime a silent Code layer on the user's gesture. The requested score gets one musical origin.
            if (await handleRunCode('s("~")', undefined, takeBpm) !== 'playing') throw Error('Could not unlock Code playback.');
        } else if (!editorLayer.current) {
            const meter = meterOf(doc.source) ?? '4/4';
            codeMeter.current = meter;
            setBarBeats(quartersIn(meter));
            lockTempoBpm(takeBpm);
            editorLayer.current = true;
            setEditorPlayback('playing');
        }
        // Have every recording ready before bar 1: a sound that is still downloading skips its first hits.
        const scores = [
            { source: doc.source, bar: 1 },
            ...(setup.setlistCues ?? []).flatMap(cue => cue.kind === 'score' && !opensTake(cue) ? [cue] : []).sort((a, b) => a.bar - b.bar),
        ];
        const scoreCacheKeys = scores.map(({ source, bar }, i) => {
            const to = scores[i + 1] ? scores[i + 1].bar - 1 : setup.bars;
            return `${bar}:${to}:${source}`;
        });
        if (!scoreCacheKeys.every(key => cleanLoadedTakeScoresRef.current.has(key))) {
            await prepareStudioSamples(scores.map(score => score.source).join('\n'));
            const { silent, standIn } = await loadScoreSounds(scores.map(({ source, bar }, i) => ({
                code: routeCodeMixerSource(source).code, from: bar - 1, to: scores[i + 1] ? scores[i + 1].bar - 1 : setup.bars,
            })), (done, total) => onStatus(`Loading ${done} of ${total} sounds`));
            const unknown = silent.filter(name => !isPlayableSound(name) && !isRegisteredSound(name)), missing = silent.filter(name => !unknown.includes(name));
            onStatus([
                ...unknown.map(noSoundCalled),
                missing.length && `No recording to play for ${missing.join(', ')}.`,
                silent.length && `The take goes on without ${silent.length > 1 ? 'them' : 'it'}.`,
                standIn.length && `A synth plays ${standIn.join(', ')}: the recording could not be loaded.`,
            ].filter(Boolean).join(' '));
            if (silent.length === 0 && standIn.length === 0) {
                for (const key of scoreCacheKeys) cleanLoadedTakeScoresRef.current.add(key);
            }
        }
        loadedTakeScores.current = new Set(scores.map(score => score.source));
        // F-033: Apply explicit setlist startMix, or restore faders modified by ramps in a previous take.
        const mixResetControls: { track: string; kind: string; value: number | boolean }[] = [];
        if (liveSetlist.startMix && Object.keys(liveSetlist.startMix).length > 0) {
            const patch: Partial<Record<InstrumentType, Partial<CodeMixerStrip>>> = {};
            for (const stem of CODE_STEMS) {
                const target = liveSetlist.startMix[stem];
                if (typeof target === 'number' && Number.isFinite(target)) {
                    const clamped = Math.max(0, Math.min(1, target));
                    patch[stem] = { volume: clamped };
                    mixResetControls.push({ track: stem, kind: 'gain', value: clamped });
                }
            }
            if (Object.keys(patch).length > 0) codeMixer.updateStrips(patch);
        } else if (lastTakeModifiedFadersRef.current && takeStartMixSnapshotRef.current) {
            const before = codeMixer.snapshot();
            codeMixer.restore(takeStartMixSnapshotRef.current);
            mixResetControls.push(...mixChanges(before, codeMixer.snapshot()));
        }
        takeStartMixSnapshotRef.current = codeMixer.snapshot();
        lastTakeModifiedFadersRef.current = false;

        takePeakDbfsRef.current = null;
        const dropoutsAtStart = readStudioDropouts();
        takeCheckReportRef.current = null;
        setLastCheckReport(null);
        editorDirtyDuringTakeRef.current = false;
        setEditorDivergedFromLive(false);

        lockTempoBpm(takeBpm);
        seedHeardKey(detectScoreMusicalKey(doc.source));
        rehearsals.reset();
        setRehearsed([]);
        const running = liveTake.begin({
            ...setup,
            bpm: takeBpm,
            onTempoDrift: expectedBpm => {
                lockTempoBpm(expectedBpm);
                setTempoLockedMessage(`Tempo is locked at ${expectedBpm} BPM during a live take.`);
            },
            onTail: () => { void updateAudioLayer('code-editor', 's("~")').catch(() => {}); },
            onEnd: () => {
                endTempoPlan();
                const settled = codeMixer.finishMoves();
                const finalMix = Object.fromEntries(settled.flatMap(({ channel, control, value }) =>
                    control === 'volume' && channel !== 'master' && channel !== 'reverb' ? [[channel, value]] : []));
                if (settled.length) {
                    lastTakeModifiedFadersRef.current = true;
                }
                if (Object.keys(finalMix).length && takeStart.current?.takeId === running.takeId) {
                    takeStart.current = { ...takeStart.current, finalMix };
                    writeLocal(takeStorageKey + ':start', JSON.stringify(takeStart.current));
                    liveTake.recordFinalMix(finalMix);
                }
                // DJB-013: Build and persist structured post-take Check take report.
                const report = buildTakeCheckReport({
                    cues: liveTake.snapshot().cues ?? [],
                    peakDbfs: takePeakDbfsRef.current,
                    lateQueriesLastSec: readStudioTimingHealth().lateQueriesLastSec,
                    dropouts: dropoutsBetween(dropoutsAtStart, readStudioDropouts()),
                    drumSampleStatus: getDrumSampleStatus(),
                });
                takeCheckReportRef.current = report;
                setLastCheckReport(report);
                editorDirtyDuringTakeRef.current = false;
                setEditorDivergedFromLive(false);

                stopMasterRecorder();
                // F-020: keep the scheduler warm between takes by silencing code-editor with s("~") instead of tearing down audio.
                editorRequest.current++;
                editorLayer.current = false;
                setEditorPlayback('idle');
                codeMixer.release();
                // DJB-012: Restore pre-take mixer faders on take end when enabled so next take starts clean.
                if (resetMixerAfterTakeRef.current && takeStartMixSnapshotRef.current) {
                    codeMixer.restore(takeStartMixSnapshotRef.current);
                    lastTakeModifiedFadersRef.current = false;
                }
                void updateAudioLayer('code-editor', 's("~")').catch(() => {});
            },
        });
        if (mixResetControls.length > 0) {
            liveTake.confirmNow(liveSetlist.startMix ? 'Applied start mix' : 'Restored take-start mix', mixResetControls);
        }
        try {
            const shouldAutoDownload = autoDownloadMasters && !isCheckTake(setup.sections, setup.checkTake);
            const recorderStartedWallMs = Date.now();
            const recordedAt = startMasterRecorder(
                (slugifyFilename(projectName) || 'strudelai') + '-take-' + running.takeId.slice(0, 8),
                running.takeId,
                {
                    autoDownload: shouldAutoDownload,
                    recordVideo: setup.recordShowcaseVideo ?? recordShowcaseVideo,
                },
            );
            liveTake.setRecording(true);
            const clock = readLiveTakeClock();
            if (!clock) throw Error('The Code clock stopped before the first bar.');
            let origin = liveTake.originCycle();
            const routing = routeCodeMixerSource(doc.source);
            let staged = false;
            const current = () => liveTake.snapshot().takeId === running.takeId && liveTake.snapshot().state === 'running';
            for (let attempt = 0; attempt < 2 && !staged; attempt++) {
                try {
                    await updateAudioLayer('code-editor', routing.code, {
                        atBarBoundary: true,
                        transportStart: { canStart: current, committed: () => { staged = true; } },
                        cycleChange: {
                            boundary: origin,
                            fromBeginning: true,
                            requestId: running.takeId + ':start',
                            current,
                            committed: () => {
                                soundingCode.current = doc.source;
                                codeMixer.activate(routing.stems);
                                setPlayingCodeStems(routing.stems);
                            },
                        },
                    });
                } catch (err) {
                    const freshClock = readLiveTakeClock();
                    if (attempt === 0 && freshClock && err instanceof Error && /already been scheduled/i.test(err.message)) {
                        origin = liveTake.shiftOriginTo(Math.ceil(Math.max(freshClock.cycle, freshClock.scheduledThrough) + 0.05));
                        continue;
                    }
                    throw err;
                }
            }
            const finalClock = readLiveTakeClock() ?? clock;
            const downbeat = timeOf(finalClock, origin);
            const downbeatOffsetSeconds = downbeat - recordedAt;
            const before: TakeStart = {
                takeId: running.takeId,
                source: doc.source,
                bpm: takeBpm,
                bars: setup.bars,
                tailSeconds: setup.tailSeconds,
                sections: setup.sections,
                mixer: codeMixer.snapshot(),
                downbeatOffsetSeconds,
                startedAtMs: recorderStartedWallMs,
                downbeatAtMs: Math.round(recorderStartedWallMs + downbeatOffsetSeconds * 1000),
            };
            takeStart.current = before;
            writeLocal(takeStorageKey + ':start', JSON.stringify(before));
            if (!staged) throw Error('The first downbeat passed before the score was ready. Start another take.');
            // Activate mixer stems immediately so bar-1 / pre-built setlist ramps can attach to stem outputs.
            soundingCode.current = doc.source;
            codeMixer.activate(routing.stems);
            setPlayingCodeStems(routing.stems);
            // Until someone saves a loop, the way back leads to the opening.
            setSafeLoop(loop => loop?.byHand ? loop : { source: doc.source, bpm: takeBpm, mix: codeMixer.snapshot(), place: 'start of the take', byHand: false });
            // F-012: arm pre-built setlist cues on the audio clock.
            if (setup.setlistCues?.length) {
                for (const cue of setup.setlistCues) {
                    if (cue.kind === 'score' && opensTake(cue)) continue;
                    try {
                        armSetlistCue(cue);
                    } catch {
                        // Individual invalid/late setlist cues surface in the per-cue status list without aborting the take.
                    }
                }
            }
        } catch (error) { liveTake.stop(); throw error; }
    };
    const exportRecordedTake = () => {
        const snap = liveTake.snapshot();
        const log = takeLog(snap, takeStart.current, takeCheckReportRef.current);
        triggerFileDownload(JSON.stringify(log, null, 2), 'take-' + snap.takeId.slice(0,8) + '-ledger.json', 'application/json');
    };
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
    if (presentation) return <StudioPresentation unlock={startSession} messages={chatMessages}
        codingCard={codingCard} log={logLocalExchange} queuedTake={queuedHomeTake} discardQueuedTake={() => setQueuedHomeTake(null)}
        loadQueuedTake={beginCue => {
            if (!queuedHomeTake) return;
            const finish = beginCue();
            setSelectedTake(homeTakes.length);
            setHomeTakes(previous => [...previous, queuedHomeTake]);
            setQueuedHomeTake(null);
            finish(queuedHomeTake);
        }}
        draft={promptDraft} onDraftChange={setPromptDraft} onSubmit={submitHome} onRetry={beginCue => void submitHome(lastHomeRequest.current, beginCue)}
        busy={isThinking} error={homeError} results={homeTakes} result={homeTakes[selectedTake]} onSelect={setSelectedTake}
        onOpenStudio={() => setViewMode('arrangement')} onSeeCode={(source, result) => {
        saveDrafts(openHomeTake(drafts, editorSource, source, result.bpm));
        setCurrentCode(source);
        setSourceRevision(value => value + 1);
        setTransportMode('PAT');
        setViewMode('simple');
    }}/>;
    return <GardenComparisonContext.Provider value={gardenComparison}><div className="wb-studio wb-botanical" data-workspace={viewMode} data-landscape-compact={landscapePhone ? 'true' : undefined} data-compact-phone={compactPhone ? 'true' : undefined} onMouseOver={e => displayHint(e.target)} onFocus={e => displayHint(e.target)}
        onBlur={e => displayHint(e.relatedTarget)} onMouseLeave={() => displayHint(document.activeElement)}>
        <link rel="icon" href={GROOVE_ICON}/>
        <StudioTopBar transportAttributes={{
            'data-transport-mode': transportMode,
            'data-studio-main-transport': !isAudioReady && (editorPlayback === 'playing' || playbackStatus === 'playing')
                ? 'locked'
                : editorPlayback === 'idle' ? playbackStatus : editorPlayback === 'starting' ? 'loading' : 'playing',
            'data-studio-transport-armed': String(isAudioReady && (state?.isPlaying === true || editorPlayback !== 'idle')),
            'data-g3d-region': 'topbar',
        }}
        brand={<div className="wb-brand"><GrooveMark size={30}/><strong>Strudel<span>AI</span></strong>{!ssnnWorkspace && <button type="button" className="wb-project-pill" title="Open Arrangement" onClick={() => setViewMode('arrangement')}><span>{projectName}</span><ChevronDown aria-hidden="true"/></button>}</div>}
        nav={ssnnWorkspace ? <div className="flex items-center gap-1.5"><SsnnLabMenus groups={labMenus}/><button type="button" className="optical-key optical-key--tab" aria-label="Switch to Code workspace" onClick={() => setViewMode('simple')}><Code size={13} aria-hidden="true"/><span>Code</span></button><button type="button" className="optical-key optical-key--tab" aria-label="Switch to Arrange workspace" onClick={() => setViewMode('arrangement')}><Layers size={13} aria-hidden="true"/><span>Arrange</span></button></div> : <nav className="wb-tabs" aria-label="Studio workspaces"><button type="button" aria-label="Home" onClick={openHome}><House/><span>Home</span></button>{navOrder.map(mode => {
            const { Icon, label } = VIEW_MODE_META[mode];
            return <button key={mode} data-hint={'Open ' + VIEW_MODE_META[mode].title} data-shortcut={mode === 'arrangement' ? 'F5' : mode === 'simple' ? 'F6' : ''} aria-label={label} aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)}><Icon/><span>{label}</span></button>;
        })}</nav>}
        transport={<> <div className="wb-hint" data-studio-hint><FlHintBar mode={transportMode} onModeChange={changeTransportMode}
                hintText={hint.text || (songMode ? 'Playlist transport' : 'Channel pattern transport')} shortcutHint={hint.shortcut}/></div>
            <div className="wb-transport-controls" aria-label={songMode ? 'Arrangement transport' : 'Live session transport'}>
                <button className="wb-play" data-hint={songMode ? "Play / Pause arrangement" : "Play / Pause pattern"} data-shortcut="Space" data-running={playing} title={(playing || (!songMode && patternArmed && isAudioReady)) ? 'Pause' : 'Play'} aria-label={(playing || (!songMode && patternArmed && isAudioReady)) ? 'Pause' : 'Play'} disabled={starting}
                    onClick={() => void beginPlay()}>{(playing || (!songMode && patternArmed && isAudioReady)) ? <PauseIcon/> : <Play fill="currentColor"/>}</button>
                <button data-hint={songMode ? "Stop arrangement" : "Stop pattern"} title="Stop" aria-label="Stop" onClick={stop}><Square fill="currentColor"/></button>
                <button type="button" className="wb-record" data-hint={masterRecording ? "Stop and save live recording" : "Record live master output"} title={masterRecording ? "Stop recording" : "Record live audio"} aria-label={masterRecording ? "Stop recording" : "Record"} aria-pressed={masterRecording} onClick={() => void toggleMasterRecord()}><Circle size={12} fill="currentColor"/></button>
                <button type="button" data-hint="Undo last edit" data-shortcut="Ctrl+Z" title="Undo" aria-label="Undo" onClick={() => { undoLastStudioAction(); }}><Undo2 size={15}/></button>
                {(unlockError || playbackStatus === 'error' || showCodeOpenInBrowser) && <div className="wb-transport-retry" role="alert" data-studio-audio-diagnostic={latestCodeAudioDiag ? `${latestCodeAudioDiag.hostContext}:${latestCodeAudioDiag.contextStateAfter}:${latestCodeAudioDiag.signalStatus}` : undefined}>
                    {showCodeOpenInBrowser ? (
                        <a
                            href={typeof window !== 'undefined' ? window.location.href : '#'}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-studio-open-in-browser="true"
                            className="inline-flex items-center rounded border border-amber-300/60 bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-100 hover:border-amber-200"
                            title={unlockError || playbackError || latestCodeAudioDiag?.error || 'This embedded pane blocked Web Audio. Open StrudelAI in a full browser tab.'}
                        >
                            Open in browser
                        </a>
                    ) : null}
                    <button type="button" title={unlockError || playbackError || latestCodeAudioDiag?.error || undefined} onClick={() => { if (songMode) void beginPlay(); else setLocalTransport('start'); }}>Retry audio</button>
                    <span className="sr-only">{unlockError || playbackError || latestCodeAudioDiag?.error}</span>
                </div>}
            </div> </>}
        readouts={<> <div className="wb-lcd" aria-label="Playback position"><small>{songMode ? 'Bar · beat' : 'Live session'}</small><strong data-studio-position>{songMode ? String(Math.floor(beatPosition) + 1).padStart(2, '0') + ' : ' + String(currentBeat).padStart(2, '0') : playing ? 'PLAY' : (!isAudioReady && (playbackStatus === 'error' || playbackStatus === 'locked')) ? 'LOCKED' : 'IDLE'}</strong></div>
            <TakeTempoField take={liveTake} key={songMode ? 'arrange' : 'live'} value={songMode ? tempo : (draftTempo ?? tempo)} playlist={songMode}
                locked={!songMode && liveTakeActive}
                flushRef={songMode ? undefined : tempoFlushRef}
                onUncommittedChange={songMode ? undefined : setTempoUncommittedReason}
                onLockedAttempt={() => {
                    const check = liveTake.requestTempoChange(-1);
                    setTempoLockedMessage(check.reason || 'Tempo is locked during a live take.');
                }}
                onCommit={next => {
                    if (songMode) {
                        updatePlaylist({ ...arrangement, bpm: next });
                        if (!liveTakeActive) {
                            setBpm(next);
                            setEditorDraftBpm(next);
                        }
                        return;
                    }
                    const check = liveTake.requestTempoChange(next);
                    if (!check.ok) {
                        setTempoLockedMessage(check.reason || 'Tempo is locked during a live take.');
                        return;
                    }
                    setTempoLockedMessage('');
                    rememberEdit({ type: 'liveControl', restore: () => { setBpm(tempo); setEditorDraftBpm(tempo); } });
                    setBpm(next);
                    setEditorDraftBpm(next);
                    if (editorLayer.current) lockTempoBpm(next);
                }}/>
            <StudioKeyReadout musicalKey={activeMusicalKey} chosen={chosenKey} onChoose={setChosenKey}/></>}
        meters={<div className="wb-master-scope" data-hint="Master stereo output">{viewMode === 'simple' ? <SpectrumAnalyzer compact analyser={analyser}/> : <StudioLedMeters active={playing} getAnalyser={getStudioMasterAnalyser} getChannels={stereoMeterChannels}/>}</div>}
        status={<div className="wb-audio-state" role="status"><i data-ready={isAudioReady}/>{starting || editorPlayback === 'starting' ? 'Starting audio' : isAudioReady ? 'Audio ready' : 'Audio idle'}</div>}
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
                            const editorNode = <StrudelCodeView key={sourceRevision} code={editorDraft ?? formatStrudelDisplayCode(editorSource)} tracks={state?.tracks} isConnected={isConnected}
                                selectedTrack={selectedTrack}
                                aiDraftTrack={studioProject.draft?.trackId ?? null}
                                playing={playing}
                                isAudioReady={isAudioReady}
                                drumSampleStatus={drumSampleStatus}
                                bpm={draftTempo ?? tempo}
                                musicalKey={activeMusicalKey}
                                onUndo={() => { undoLastStudioAction(); }}
                                onStop={stop}
                                draftTabs={codeDraftTabs}
                                onSelectDraftTab={id => { if (drafts.active !== id) switchDraft(id); }}
                                onCodeChange={text => {
                                    if (liveTake.snapshot().state === 'running') editorDirtyDuringTakeRef.current = true;
                                    setEditorDraft(text);
                                    setCurrentCode(text);
                                }}
                                onRun={editorBridge.runFromEditor}/>;
                            return <div className={vibeStyles.shell} data-vibecoder-workspace="true">
                                <header className={vibeStyles.header}>
                                    <div className={vibeStyles.brandGroup}>
                                        <h1 className={vibeStyles.title}><Code aria-hidden="true"/>VibeCoder</h1>
                                        <span className={vibeStyles.subtitle}>Live algorithmic music studio</span>
                                    </div>
                                    <div className={vibeStyles.headerRight}>
                                        <span className={vibeStyles.audioPill} data-ready={isAudioReady ? 'true' : undefined}>
                                            <i aria-hidden="true"/>
                                            <span>{starting || editorPlayback === 'starting' ? 'Starting audio' : isAudioReady ? 'Audio ready' : 'Audio idle'}</span>
                                        </span>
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
                                                    className={`optical-key ${codeTab === tab.id ? (tab.id === 'living' ? 'optical-key--alive' : 'optical-key--secondary') : 'optical-key--secondary'}`}
                                                    style={codeTab === tab.id && tab.id !== 'living' ? { borderColor: '#e6a652', color: '#eef2eb' } : undefined}
                                                    onClick={(event) => {
                                                        setCodeTab(tab.id);
                                                        event.currentTarget.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
                                                    }}
                                                >
                                                    {'icon' in tab && <Sprout aria-hidden="true"/>}
                                                    <span>{tab.label}</span>
                                                </button>
                                            ))}
                                        </div>
                                        {pairingStatusSummary && (
                                            <span className={vibeStyles.audioPill} data-pairing-live-summary>
                                                <span>{pairingStatusSummary}</span>
                                            </span>
                                        )}
                                        <span className="sr-only" role="status">{reviewPending ? 'A studio edit is waiting for review.' : ''}</span>
                                        <details ref={toolsPopoverRef} className={vibeStyles.toolsPopover} onToggle={event => {
                                            const popover = event.currentTarget;
                                            if (event.target === popover && popover.open && reviewPending) {
                                                const review = popover.querySelector<HTMLElement>('[data-studio-change-review]');
                                                const pairing = review?.closest('details');
                                                if (pairing) pairing.open = true;
                                                review?.focus();
                                            }
                                        }}>
                                            <summary className="optical-key optical-key--secondary"
                                                aria-label={reviewPending ? 'Review pending studio edit' : 'Studio IDE pairing and mixer drafts'}
                                                title={reviewPending ? 'Review pending studio edit' : 'IDE pairing & mixer drafts'}>
                                                <Wrench size={13} aria-hidden="true"/>
                                                {reviewPending && <span>Review edit</span>}
                                            </summary>
                                            <div className={vibeStyles.toolsMenu}>
                                                {rackTake && <button type="button" className="optical-key optical-key--secondary" onClick={() => {
                                                    reviewHomeTracks(rackTake);
                                                    setCodeTab('rack');
                                                }}>Review tracks in rack</button>}
                                                {editorDraft !== null && sessionSource && sessionSource !== editorDraft && <button type="button" className="optical-key optical-key--secondary" onClick={() => {
                                                    writeEditorSource(sessionSource);
                                                }}>Load session code</button>}
                                                <MixerDraftPanel {...mixer.controls}/>
                                                <StudioPairingPanel onReviewPending={setReviewPending} directPort={pairedControlPort} project={hostedProject} projectName={projectName} draftLabel={selectedDraft?.label ?? 'Workspace draft'} onGardenExchange={logLocalExchange} arrangement={arrangementSnapshot} ssnn={ssnn.snapshot} voice={voice.snapshot} mixer={mixer.snapshot}
                                                    stageDraft={stagePairedCodeDraft} djPort={djActions} djEvents={djEvents} reviewDj={reviewDj} meter={() => readStudioMixerLevels(analyser ?? getStudioMasterAnalyser())}
                                                    stagePairedArrangement={stagePairedArrangement} stagePairedSsnn={ssnn.stagePaired} stagePairedVoice={voice.stagePaired} stagePairedMixer={mixer.stagePaired}
                                                    isTransportAudioUnlocked={isTransportAudioUnlocked} performPairedTransport={performPairedCodeTransport} editorBridge={editorBridge}
                                                    draftAckQueueRef={pairingAckQueueRef} commandUpdateQueueRef={commandUpdateQueueRef} onStatusSummary={setPairingStatusSummary}
                                                    livePerformance={() => { const snap = liveTake.snapshot(); return snap.takeId ? sharedLiveTake(snap) : undefined; }}
                                                    takeStatus={readTakeStatus} stagePairedSetlist={stagePairedSetlist} cuePort={cuePort}
                                                    slotFillPort={slotFillPort} performerPort={performerPort} takeControlPort={takeControlPort} rehearsePort={rehearsePort}
                                                    pairApprovalRef={pairApprovalRef} onPerformerStateChange={nextStatus => {
                                                        if (!nextStatus?.active) hybridBridge.revokeRemoteControl();
                                                        setPerformerStatus(nextStatus);
                                                    }} onIdePairDecided={idePair.removeLocal}
                                                    activeRoom={idePair.activeRoom ?? draftRoom}
                                                    onSyncRttMs={ms => setAgentRttMs(prev => {
                                                        const smoothed = prev === 0 ? ms : Math.round(prev * 0.7 + ms * 0.3);
                                                        const bucketed = Math.round(smoothed / 50) * 50;
                                                        return bucketed === prev ? prev : bucketed;
                                                    })}/>
                                            </div>
                                        </details>
                                    </div>
                                </header>
                                {(() => {
                                    const nextPhraseBarForDraft = Math.ceil(Math.max(1, liveTakeBar) / 8) * 8 + 1;
                                    const armPendingCodeDraftAtNextPhrase = () => {
                                        if (!pendingCodeDraft) return;
                                        setCodeDraftError('');
                                        const draft = pendingCodeDraft;
                                        try {
                                            const snapshot = liveTake.snapshot();
                                            const cueId = crypto.randomUUID();
                                            const initial = readPairedDocument();
                                            const currentDocument = () => readPairedDocument().id === initial.id;
                                            const receipt = liveTake.arm({
                                                requestId: cueId,
                                                timing: { takeId: snapshot.takeId, afterBar: snapshot.bar, quantize: 'next_phrase' },
                                                label: `Co-pilot · ${draft.label}`,
                                                changes: [
                                                    ...draft.sections.map(s => ({ track: s.trackId, kind: 'pattern', value: s.after })),
                                                    { track: 'editor', kind: 'source', value: draft.nextSource },
                                                ],
                                                prepare: (at, stillArmed) => performancePort.scheduleSource(draft.nextSource, { ...at, requestId: cueId }, () => currentDocument() && stillArmed()),
                                                applied: () => performancePort.commitSource(draft.nextSource, cueId),
                                                cancel: () => performancePort.cancel?.(cueId),
                                            });
                                            if (receipt.status === 'expired') throw Error(receipt.reason || 'Could not arm draft for next phrase.');
                                            armedDraftCueRef.current.set(cueId, draft.requestId);
                                            reviewedDraftsRef.current.set(draft.requestId, { source: draft.nextSource, label: draft.label });
                                            pairingAckQueueRef.current.push({
                                                requestId: draft.requestId,
                                                status: 'armed',
                                                targetBar: receipt.targetBar,
                                            });
                                            setPendingCodeDraft(null);
                                        } catch (err) {
                                            setCodeDraftError(err instanceof Error ? err.message : 'Could not arm draft at next phrase.');
                                        }
                                    };
                                    armPendingCodeDraftRef.current = pendingCodeDraft && liveTakeState === 'running' ? armPendingCodeDraftAtNextPhrase : null;
                                    const liveTimingHealth = readStudioTimingHealth();
                                    return <>
                                <LiveTakePanel
                                    take={liveTake}
                                    archive={archive}
                                    fohEars={performerStatus?.active && hybridBridge.hasLoadedCrateTrack() ? readFohEars : undefined}
                                    takeBpm={readPairedDocument().bpm}
                                    meter={meterOf(readPairedDocument().source) ?? '4/4'}
                                    agentLatencyBars={agentRttMs > 0 ? Math.max(0, Math.ceil((agentRttMs / 1000) / (60 * barBeats() / Math.max(40, readPairedDocument().bpm)))) : 0}
                                    timingHealth={liveTimingHealth}
                                    pendingCopilot={pendingCodeDraft && liveTakeState === 'running' ? {
                                        label: pendingCodeDraft.label,
                                        nextPhraseBar: nextPhraseBarForDraft,
                                        onArmNextPhrase: armPendingCodeDraftAtNextPhrase,
                                    } : null}
                                    performer={performerStatus?.active ? {
                                        active: performerStatus.active,
                                        clientLabel: performerStatus.clientLabel,
                                        controlExpiresAt: performerStatus.controlExpiresAt,
                                        onStopAi: () => { void performerStatus.revokeControl(); },
                                    } : null}
                                    tempoUncommittedReason={tempoUncommittedReason}
                                    tempoLockedMessage={tempoLockedMessage}
                                    currentEditorSource={editorDraft ?? formatStrudelDisplayCode(editorSource)}
                                    setlist={liveSetlist}
                                    onSetlistChange={setLiveSetlist}
                                    autoDownloadMasters={autoDownloadMasters}
                                    onAutoDownloadMastersChange={setAutoDownloadMasters}
                                    recordShowcaseVideo={recordShowcaseVideo}
                                    onRecordShowcaseVideoChange={setRecordShowcaseVideo}
                                    resetMixerAfterTake={resetMixerAfterTake}
                                    onResetMixerAfterTakeChange={setResetMixerAfterTake}
                                    editorDivergedFromLive={editorDivergedFromLive}
                                    onSyncEditorToLive={() => {
                                        if (soundingCode.current) writeEditorSource(soundingCode.current);
                                        editorDirtyDuringTakeRef.current = false;
                                        setEditorDivergedFromLive(false);
                                    }}
                                    onRestoreEditorSource={(src, nextBpm) => {
                                        writeEditorSource(src, nextBpm);
                                        if (nextBpm !== undefined) setTempoBpm(nextBpm);
                                    }}
                                    lastCheckReport={lastCheckReport}
                                    masterRecording={masterRecording}
                                    onStart={startRecordedTake}
                                    onMove={armPanelMove}
                                    safeLoop={safeLoop?.place}
                                    rehearsal={rehearsed[0] ? { requestId: rehearsed[0].requestId, ...(rehearsed[0].set ? { bar: null, ...rehearsed[0].set } : { bar: rehearsed[0].bar, text: rehearsalSummary(rehearsed[0].report), ok: !rehearsed[0].report.problems.length }) } : null}
                                    onRehearse={async (bar, progress) => {
                                        if (!isTransportAudioUnlocked() && !await startSession()) throw Error('Allow audio in this tab first.');
                                        const cues = bar ? [] : liveSetlist.cues.flatMap(cue => cue.kind === 'score' ? [cue] : []);
                                        if (cues.length) await rehearseSet(cues, progress);
                                        else await rehearse(readPairedDocument().source, bar, crypto.randomUUID());
                                    }}
                                    onSaveLoop={() => saveLoop()}
                                    onGoBack={() => goBack()}
                                    onCancelCue={id => { liveTake.cancel(id, 'Cancelled by performer.'); }}
                                    onClearCues={() => { liveTake.cancelAll('Cleared by performer.'); }}
                                    onExport={exportRecordedTake}
                                />
                                {pendingCodeDraft && (
                                    <CodeDraftReviewCard
                                        review={pendingCodeDraft}
                                        takeRunning={liveTakeState === 'running'}
                                        nextPhraseBar={nextPhraseBarForDraft}
                                        error={codeDraftError}
                                        onApplyNow={() => {
                                            setCodeDraftError('');
                                            const draft = pendingCodeDraft;
                                            writeEditorSource(draft.nextSource);
                                            if (editorLayer.current) {
                                                void handleRunCode(draft.nextSource, undefined, readPairedDocument().bpm, true).catch(err => {
                                                    setCodeDraftError(err instanceof Error ? err.message : 'Could not update the playing Code mix.');
                                                });
                                            }
                                            pairingAckQueueRef.current.push({ requestId: draft.requestId, status: 'applied' });
                                            reviewedDraftsRef.current.set(draft.requestId, { source: draft.nextSource, label: draft.label });
                                            setPendingCodeDraft(null);
                                        }}
                                        onArmNextPhrase={armPendingCodeDraftAtNextPhrase}
                                        onDiscard={() => {
                                            const draft = pendingCodeDraft;
                                            pairingAckQueueRef.current.push({
                                                requestId: draft.requestId,
                                                status: 'rejected',
                                                reason: 'Musician discarded draft.',
                                            });
                                            setCodeDraftError('');
                                            setPendingCodeDraft(null);
                                        }}
                                    />
                                )}
                                </>;
                                })()}
                                {pendingSetlistDraft && (
                                    <SetlistReviewCard
                                        draft={pendingSetlistDraft}
                                        currentSource={readPairedDocument().source}
                                        takeRunning={liveTakeState === 'running'}
                                        currentBar={liveTakeBar}
                                        error={setlistDraftError}
                                        onApprove={approvePendingSetlist}
                                        onDiscard={() => {
                                            pairingAckQueueRef.current.push({
                                                requestId: pendingSetlistDraft.requestId,
                                                status: 'rejected',
                                                reason: 'Musician discarded setlist.',
                                            });
                                            setSetlistDraftError('');
                                            setPendingSetlistDraft(null);
                                        }}
                                    />
                                )}
                                <div className={vibeStyles.stageArea}>
                                    <div
                                        className={vibeStyles.splitGrid} data-code-split="true"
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
                    <div hidden={viewMode !== 'djmixer'} className="wb-pane wb-instrument"><StudioDjPane hybridRev={hybridBridgeRev} bpm={state?.bpm || 120} active={viewMode === 'djmixer'}
                        hybridEngine={hybridBridge.hasLoadedCrateTrack() ? hybridBridge : null} fohEars={viewMode === 'djmixer' ? readFohEars : undefined} crate={SEASON1_CC0_CRATE_V1}
                        transitionProposal={transitionProposal} djSetProposal={djSetProposal} actionsRef={djActions} onDjNotice={djNotice} onTransitionEnd={endDj}
                        onDismissDjSet={id => setDjSetProposal(current => current?.id === id ? null : current)}/></div>
                    {ssnnWorkspace && <div className="wb-pane wb-instrument"><SSNNSynthesizer sessionBpm={state?.bpm || 128} isPlaying={livePlaying} workstationAnalyser={analyser}
                        ssnnState={ssnn.state} onStateChange={ssnn.updateLocal} presetDrafts={<SsnnPresetDraftPanel {...ssnn.controls}/>}
                        inspectorOpen={ssnnInspectorOpen} onInspectorOpenChange={setSsnnInspectorOpen}
                        presetActionsRef={ssnnInstrumentActions} onOpenPreset={labFiles.openPreset} onSavePresetFile={labFiles.savePreset}/></div>}
                    <div hidden={viewMode !== 'voice'} className="wb-pane wb-instrument"><VoiceSynthesizer active={viewMode === 'voice'} presetId={voice.presetId} effects={voice.effects}
                        preparedAmbience={voice.ambience} onChoosePreset={voice.selectPreset} onChangeEffect={voice.changeEffect}
                        textSuggestion={voiceTextSuggestion} presetDrafts={<VoicePresetDraftPanel {...voice.controls}/>}/></div>
                </div>
                {!mobile && !landscapePhone && viewMode !== 'simple' && (!isPlaylist || !songMode) && mixerVisible && <div className="wb-live-dock">{songMode ? renderSongMixer(playing) : liveMixer}</div>}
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
        <footer className="wb-status"><span><i data-ready={isConnected}/>{isConnected ? 'Session connected' : 'Local session'}</span><span>{isPlaylist ? 'Arrangement' : VIEW_MODE_META[viewMode].label}</span><span>{isPlaylist ? arrangement.totalBars + ' bars' : 'Live session'}</span>{tabHidden && (playing || editorPlayback === 'playing' || arrangement.isPlaying) && <span role="status" data-live-timing-risk>Tab hidden: timing at risk</span>}<span className="wb-status-right">{activeMusicalKey}</span></footer>
        {narrow && drawer && (drawer !== 'browser' || browserVisible) && <div className="wb-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeDrawer(); }}>
            <div ref={drawerPanel} className={'wb-drawer wb-drawer-' + drawer} role="dialog" aria-modal="true" aria-label={drawer === 'assistant' ? 'Studio assistant' : drawer === 'browser' ? 'Project browser' : 'Mixer'}>
                {drawer === 'browser' ? browser : drawer === 'assistant' ? chatContents : <>
                    <div className="wb-dock-title"><span><SlidersHorizontal/>Mixer</span><button onClick={closeDrawer} aria-label="Close mixer"><X/></button></div>
                    {viewMode === 'simple' && !songMode ? codeLab
                        : songMode ? renderSongMixer(playing) : liveMixer}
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
        <IdePairApprovalSheet
            requests={idePair.requests}
            nowMs={idePair.nowMs}
            busyRequestId={idePairBusyId}
            onApprove={async (req, decision) => {
                if (!pairApprovalRef.current) throw new Error('Pairing panel is still initializing.');
                setIdePairBusyId(req.requestId);
                try {
                    await pairApprovalRef.current.approve(req, decision);
                } finally {
                    setIdePairBusyId(null);
                }
            }}
            onDeny={async (req) => {
                if (!pairApprovalRef.current) throw new Error('Pairing panel is still initializing.');
                setIdePairBusyId(req.requestId);
                try {
                    await pairApprovalRef.current.deny(req);
                } finally {
                    setIdePairBusyId(null);
                }
            }}
        />
    </div></GardenComparisonContext.Provider>;
}

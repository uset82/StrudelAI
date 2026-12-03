'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { leaveHomeVoice, pressHomeVoicePad } from '@/lib/studio/homeVoiceSession';
import { ChevronDown, Circle, Disc3, Download, Mic, Play, RotateCcw, Square, Volume2, X } from 'lucide-react';
import {
    WORKSTATION_BAR_OPTIONS,
    WORKSTATION_KEYS,
    useWorkstationStore,
    type OledTab,
} from '@/store/useWorkstationStore';
import { hasStemPattern } from '@/lib/audio/workstationScore';
import {
    getKnownAudioContextState,
    playAudioUnlockTestTone,
    subscribeAudioContextState,
    unlockStrudelAudioInGesture,
} from '@/lib/audio/mobileAudioUnlock';
import type { InstrumentType } from '@/types/sonic';
import { HomeTransportMeter } from './HomeTransportMeter';
import '@/styles/optical-key.css';
import styles from './HomeDeckTransport.module.css';

const VIEWS: { id: OledTab; label: string }[] = [
    { id: 'code', label: 'Code' },
    { id: 'mix', label: 'Mix' },
    { id: 'arrange', label: 'Arrange' },
    { id: 'garden', label: 'Garden' },
];

const STEM_PADS: Array<{ stem: InstrumentType; label: string }> = [
    { stem: 'drums', label: 'DRUMS' },
    { stem: 'bass', label: 'BASS' },
    { stem: 'melody', label: 'MELODY' },
    { stem: 'voice', label: 'VOICE' },
    { stem: 'fx', label: 'FX' },
];

const opticalKey = 'optical-key optical-key--tab';
const compactLayout = '(max-width: 899px), (max-width: 1024px) and (pointer: coarse), (max-height: 499px) and (orientation: landscape)';

function subscribeCompactLayout(notify: () => void) {
    const media = window.matchMedia(compactLayout);
    media.addEventListener('change', notify);
    return () => media.removeEventListener('change', notify);
}

function DeckMenu({ id, isCueing, dialog, children }: {
    id: string;
    isCueing: boolean;
    dialog?: RefObject<HTMLDialogElement | null>;
    children?: ReactNode;
}) {
    const bpm = useWorkstationStore(state => state.bpm);
    const key = useWorkstationStore(state => state.musicalKey);
    const bars = useWorkstationStore(state => state.bars);
    const view = useWorkstationStore(state => state.oledTab);
    const isRecording = useWorkstationStore(state => state.isRecording);
    const recordedBlobUrl = useWorkstationStore(state => state.recordedBlobUrl);
    const [bpmDraft, setBpmDraft] = useState<string | null>(null);
    const applyTempo = (nextBpm: number) => {
        if (Number.isFinite(nextBpm) && nextBpm !== bpm) useWorkstationStore.getState().setBpm(nextBpm);
        setBpmDraft(null);
    };

    const options = <>
        <fieldset className={styles.group}>
            <legend>LCD view</legend>
            <div className={styles.views}>
                {VIEWS.map(({ id: viewId, label }) => <button key={viewId} type="button" className={opticalKey}
                    aria-label={`${label.toUpperCase()} view`} aria-pressed={viewId === view}
                    onClick={() => useWorkstationStore.getState().setOledTab(viewId)}>{label}</button>)}
            </div>
        </fieldset>

        <fieldset className={styles.group}>
            <legend>Settings</legend>
            <div className={styles.settings}>
                <label className={styles.field}>
                    <span>BPM</span>
                    <input type="number" min={40} max={240} value={bpmDraft ?? bpm} aria-label="Deck tempo in beats per minute"
                        onChange={event => setBpmDraft(event.currentTarget.value)}
                        onBlur={event => applyTempo(event.currentTarget.valueAsNumber)}
                        onKeyDown={event => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                applyTempo(event.currentTarget.valueAsNumber);
                            }
                        }}/>
                </label>

                <label className={styles.field}>
                    <span>Key</span>
                    <select value={key} aria-label="Deck key"
                        onChange={event => useWorkstationStore.getState().setMusicalKey(event.currentTarget.value)}>
                        {!WORKSTATION_KEYS.some(option => option === key) && <option value={key}>{key}</option>}
                        {WORKSTATION_KEYS.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                </label>

                <label className={styles.field}>
                    <span>Bars</span>
                    <select value={bars} aria-label="Deck bars"
                        onChange={event => useWorkstationStore.getState().setBars(Number(event.currentTarget.value))}>
                        {!WORKSTATION_BAR_OPTIONS.some(option => option === bars) && <option value={bars}>{bars}</option>}
                        {WORKSTATION_BAR_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                </label>
            </div>
            <div className={styles.recording}>
                <button type="button" className={isRecording ? `${opticalKey} optical-key--alive` : opticalKey}
                    aria-pressed={isRecording} disabled={isCueing && !isRecording}
                    onClick={() => void useWorkstationStore.getState().toggleRecord()}>
                    <Circle aria-hidden="true" fill="currentColor" />{isRecording ? 'Stop recording' : 'Record'}
                </button>
                <button type="button" className={opticalKey} onClick={() => pressHomeVoicePad()}>
                    <Mic aria-hidden="true" />Record voice
                </button>
                {recordedBlobUrl && <a className={opticalKey} href={recordedBlobUrl} download="strudel-take.webm"
                    aria-label="Download the recorded take"><Download aria-hidden="true" />Download</a>}
            </div>
        </fieldset>
    </>;

    if (dialog) return <dialog id={id} ref={dialog} className={`${styles.menu} ${styles.sheet}`} aria-label="Deck controls">
        <div className={styles.sheetHeading}>
            <h2>Deck</h2>
            <button type="button" className={`${opticalKey} optical-key--square`} aria-label="Close Deck"
                onClick={() => dialog.current?.close()}><X aria-hidden="true" /></button>
        </div>
        {children}
        {options}
    </dialog>;

    return <div id={id} className={styles.menu} popover="auto" role="dialog" aria-label="Deck controls">{options}</div>;
}

export interface HomeDeckTransportProps {
    deckOpen?: boolean;
    onToggleDeck?: () => void;
    onOpenNavigation?: () => void;
}

export function HomeDeckTransport({ deckOpen = false, onToggleDeck, onOpenNavigation }: HomeDeckTransportProps) {
    const deckMenuId = useId();
    const deckDialog = useRef<HTMLDialogElement>(null);
    const lastPadPointerTsRef = useRef<Partial<Record<InstrumentType, number>>>({});
    const [audioState, setAudioState] = useState<AudioContextState | 'unavailable'>(() => getKnownAudioContextState());
    const [testingAudio, setTestingAudio] = useState(false);
    const compact = useSyncExternalStore(subscribeCompactLayout, () => window.matchMedia(compactLayout).matches, () => false);

    useEffect(() => {
        const unsub = subscribeAudioContextState(setAudioState);
        window.addEventListener('aether:workstation-voice-pad', pressHomeVoicePad);
        window.addEventListener('pagehide', leaveHomeVoice);
        return () => {
            unsub();
            window.removeEventListener('aether:workstation-voice-pad', pressHomeVoicePad);
            window.removeEventListener('pagehide', leaveHomeVoice);
            leaveHomeVoice();
        };
    }, []);

    const isPlaying = useWorkstationStore(state => state.isPlaying);
    const isCueing = useWorkstationStore(state => state.isCueing);
    const cueingStem = useWorkstationStore(state => state.cueingStem);
    const tracks = useWorkstationStore(state => state.tracks);
    const stemMuted = useWorkstationStore(state => state.stemMuted);
    const stemSolo = useWorkstationStore(state => state.stemSolo);
    const audioError = useWorkstationStore(state => state.audioError);
    const audioDebugLine = useWorkstationStore(state => state.audioDebugLine);
    const play = useWorkstationStore(state => state.play);
    const stop = useWorkstationStore(state => state.stop);
    const resetControls = useWorkstationStore(state => state.resetControls);
    const launchStem = useWorkstationStore(state => state.launchStem);
    const toggleStemSolo = useWorkstationStore(state => state.toggleStemSolo);
    const setAudioDebugLine = useWorkstationStore(state => state.setAudioDebugLine);
    const setAudioError = useWorkstationStore(state => state.setAudioError);

    const anySolo = Object.values(stemSolo).some(Boolean);

    const handleEnableAudio = async () => {
        if (testingAudio) return;
        setTestingAudio(true);
        setAudioError(null);
        try {
            const report = await playAudioUnlockTestTone();
            setAudioState(report.state);
            if (report.error || report.state !== 'running') {
                setAudioError(report.error || `Audio context is ${report.state}. Tap again to enable audio.`);
                setAudioDebugLine(`Audio ${report.state}`);
            } else {
                const rateKhz = Math.round((report.sampleRate || 44100) / 100) / 10;
                setAudioDebugLine(
                    report.silentSwitchSuspected
                        ? `Audio running (${rateKhz} kHz) · If iPhone is silent, check the side Ring/Silent switch`
                        : `Audio running · ${rateKhz} kHz`,
                );
            }
        } finally {
            setTestingAudio(false);
        }
    };

    const triggerStem = (stem: InstrumentType, shiftKey: boolean) => {
        if (shiftKey) {
            toggleStemSolo(stem);
            return;
        }
        const active = isPlaying && hasStemPattern(tracks[stem]) && !stemMuted[stem] && (!anySolo || stemSolo[stem]);
        // Synchronously unlock WebAudio and play an immediate tactile preview inside this exact gesture.
        unlockStrudelAudioInGesture({ previewStem: active ? undefined : stem });
        void launchStem(stem);
    };

    const handlePlayTap = () => {
        unlockStrudelAudioInGesture();
        void play();
    };

    const statusLine = audioError || audioDebugLine || (isCueing ? 'Starting audio engine…' : null);
    const resetButton = (
        <button type="button" className={`${opticalKey} ${styles.reset}`} onClick={resetControls}
            aria-label="Reset controls" title="Reset mixer and effects">
            <RotateCcw aria-hidden="true" />
            <span>Reset</span>
        </button>
    );
    const enableAudioButton = (
        <button type="button" className={`${opticalKey} ${audioState !== 'running' ? styles.enableAudioCta : styles.audioReadyBtn}`}
            data-testid="home-enable-audio" onClick={() => void handleEnableAudio()} disabled={testingAudio}
            aria-label={audioState === 'running' ? 'Test audio output' : 'Tap to enable audio'}>
            <Volume2 aria-hidden="true" />
            <span>{testingAudio ? 'Testing…' : audioState === 'running' ? 'Audio on' : 'Enable audio'}</span>
        </button>
    );
    const deckToggle = onToggleDeck && (
        <button type="button" className={`${opticalKey} ${styles.deckToggle}${deckOpen ? ' optical-key--alive' : ''}`}
            aria-expanded={deckOpen} data-testid="home-deck-toggle" onClick={() => {
                deckDialog.current?.close();
                onToggleDeck();
            }}>
            <Disc3 aria-hidden="true" />
            <span>{deckOpen ? 'Hide Deck' : '3D Deck'}</span>
        </button>
    );

    const stemStrip = (
        <div className={styles.stemStrip} role="group" aria-label="Stem sound pads" data-testid="home-stem-pad-strip">
            {STEM_PADS.map((pad) => {
                const active = isPlaying && hasStemPattern(tracks[pad.stem]) && !stemMuted[pad.stem] && (!anySolo || stemSolo[pad.stem]);
                const loading = cueingStem === pad.stem;
                return (
                    <button
                        key={pad.stem}
                        type="button"
                        className={`${styles.stemBtn} optical-key optical-key--tab${active ? ' optical-key--alive' : ''}${loading ? ` ${styles.stemCueing}` : ''}`}
                        data-pad-stem={pad.stem}
                        data-cueing={loading ? 'true' : undefined}
                        aria-pressed={active}
                        aria-label={`${active ? 'Mute' : 'Play'} ${pad.label}`}
                        onPointerDown={(event) => {
                            if (event.button !== 0 && event.pointerType === 'mouse') return;
                            lastPadPointerTsRef.current[pad.stem] = performance.now();
                            triggerStem(pad.stem, event.shiftKey);
                        }}
                        onClick={(event) => {
                            const lastTs = lastPadPointerTsRef.current[pad.stem] ?? 0;
                            if (event.detail !== 0 && performance.now() - lastTs < 600) return;
                            triggerStem(pad.stem, event.shiftKey);
                        }}
                    >
                        <span className={styles.stemLed} aria-hidden="true" />
                        <span>{loading ? `${pad.label}…` : pad.label}</span>
                    </button>
                );
            })}
        </div>
    );
    const audioStatus = statusLine && (
        <p className={`${styles.audioStatus}${audioError ? ` ${styles.audioStatusError}` : ''}`}
            role="status" aria-live="polite" data-testid="home-audio-status">
            {statusLine}
        </p>
    );

    return (
        <section className={styles.controlsRoot} aria-label="Workstation controls"
            data-testid="home-controls-bar" data-audio-state={audioState}>
            <div className={styles.transportFrame} data-testid="home-chat-transport">
                <div className={styles.toolbar} role="group" aria-label="Deck transport" data-testid="home-deck-transport"
                    data-state={isPlaying ? 'playing' : isCueing ? 'cueing' : 'idle'}>
                    {onOpenNavigation && (
                        <div className={styles.transportTitle}>
                            <button type="button" className={opticalKey} data-testid="home-chat-transport-title"
                                aria-label="StrudelAI home navigation" aria-haspopup="dialog" onClick={onOpenNavigation}>
                                <span>StrudelAI</span>
                                <ChevronDown aria-hidden="true" />
                            </button>
                        </div>
                    )}
                    <div className={styles.transportCluster}>
                        <button type="button" className={isPlaying ? `${opticalKey} optical-key--alive` : opticalKey}
                            disabled={isPlaying || isCueing}
                            onPointerDown={() => {
                                if (!isPlaying && !isCueing) unlockStrudelAudioInGesture();
                            }} onClick={handlePlayTap}>
                            <Play aria-hidden="true" />
                            <span>{isCueing ? 'Starting…' : 'Play'}</span>
                        </button>
                        <button type="button" className={opticalKey} disabled={!isPlaying && !isCueing} onClick={stop}>
                            <Square aria-hidden="true" /><span>Stop</span>
                        </button>
                        {!compact && resetButton}
                    </div>
                    <div className={styles.utilityCluster}>
                        {!compact && enableAudioButton}
                        {!compact && deckToggle}
                        <button type="button" className={opticalKey}
                            popoverTarget={compact ? undefined : deckMenuId} aria-controls={compact ? deckMenuId : undefined}
                            onClick={compact ? () => deckDialog.current?.showModal() : undefined} aria-haspopup="dialog">
                            Deck<ChevronDown aria-hidden="true" />
                        </button>
                        {!compact && <DeckMenu id={deckMenuId} isCueing={isCueing} />}
                    </div>
                </div>
            </div>
            {compact && <HomeTransportMeter active={audioState === 'running' || isCueing || isPlaying || testingAudio} />}
            {compact ? (
                <DeckMenu id={deckMenuId} isCueing={isCueing} dialog={deckDialog}>
                    <div className={styles.sheetTools}>{enableAudioButton}{resetButton}{deckToggle}</div>
                    {stemStrip}
                    {audioStatus}
                </DeckMenu>
            ) : <>{stemStrip}{audioStatus}</>}
        </section>
    );
}

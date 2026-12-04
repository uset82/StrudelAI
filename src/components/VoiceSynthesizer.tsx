'use client';

import './instruments.css';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
    Mic, Play, Pause, Square, Download, Send,
    Trash2, RefreshCw, Volume2, Upload, AudioLines, SlidersHorizontal, Wind, Radio, Cpu, Feather, Phone, Box,
} from 'lucide-react';
import { VoiceStyle, VoiceEffectSettings, AmbienceType } from '../lib/voice-synthesizer/types';
import { voicePresets } from '../lib/voice-synthesizer/presets';
import { ttsAdapter } from '../lib/voice-synthesizer/ttsAdapter';
import { checkVoiceSafety } from '../lib/voice-synthesizer/safety';
import { voiceAmbienceManager } from '../lib/voice-synthesizer/ambience';
import type { StudioVoiceAmbience } from '../lib/studio/voicePlan';
import {
    renderProcessedAudio,
    renderVoiceBuffer,
    downloadBlob,


} from '../lib/voice-synthesizer/audioExport';
import { captureMicrophone } from '../lib/voice-synthesizer/captureMicrophone';
import styles from './VoiceLab.module.css';
import { VoiceTimeline, type VoiceDisplayMode } from './voice/VoiceTimeline';
import { VoiceFilterResponse } from './voice/VoiceFilterResponse';

import type { ArrangementState } from '@/types/sonic';
import { useVoiceTakeEditor } from '@/hooks/useVoiceTakeEditor';
import { takeDuration, type SpeechProvenance, type VoiceTake } from '@/lib/voice-synthesizer/takeEdits';
import { clearVoiceArrangeSamples, printVoiceAsset, type VoicePlacementAsset } from '@/lib/voice-synthesizer/voiceArrange';
import { VoiceTakeActions } from './voice/VoiceTakeActions';

type Props = {
    active: boolean;
    projectId?: string;
    getArrangement?: () => ArrangementState;
    onPlaceTake?: (asset: VoicePlacementAsset, bar?: number) => void;
    onRestoreArrangement?: (next: ArrangementState) => void;
    voiceDraftState?: unknown;
    validateVoiceDraftState?: (raw: unknown) => unknown;
    onRestoreVoiceDraftState?: (raw: unknown) => void;
    presetId: VoiceStyle;
    effects: VoiceEffectSettings;
    preparedAmbience?: StudioVoiceAmbience;
    onChoosePreset: (id: VoiceStyle) => void;
    onChangeEffect: (param: keyof VoiceEffectSettings, value: number) => void;
    textSuggestion?: { text: string } | null;
    presetDrafts: React.ReactNode;
};

export function formatVoiceEdisonDuration(durationSec?: number): string {
    if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec < 0) {
        return '00:00.000';
    }
    const mins = Math.floor(durationSec / 60);
    const secs = durationSec % 60;
    return `${String(mins).padStart(2, '0')}:${secs.toFixed(3).padStart(6, '0')}`;
}

export function VoiceSynthesizer({
    active, projectId = 'default', getArrangement, onPlaceTake, onRestoreArrangement,
    voiceDraftState, validateVoiceDraftState, onRestoreVoiceDraftState,
    presetId: selectedPresetId,
    effects,
    preparedAmbience,
    onChoosePreset,
    onChangeEffect,
    textSuggestion,
    presetDrafts,
}: Props) {
    const [displayMode, setDisplayMode] = useState<VoiceDisplayMode>('waveform');
    const [playProgress, setPlayProgress] = useState(0);
    const [text, setText] = useState('');
    const [activeAmbience, setActiveAmbience] = useState<AmbienceType>('none');
    const [ambienceVol, setAmbienceVol] = useState(0.15);

    // Audio & Recording state
    const [isRecording, setIsRecording] = useState(false);
    const [isRequestingMic, setIsRequestingMic] = useState(false);
    const [recordingTime, setRecordingTime] = useState(0);
    const [isPlayingProcessed, setIsPlayingProcessed] = useState(false);
    const [isPlayingClean, setIsPlayingClean] = useState(false);
    const [isGeneratingTTS, setIsGeneratingTTS] = useState(false);
    const [isTtsPlaying, setIsTtsPlaying] = useState(false);
    const [isRenderingExport, setIsRenderingExport] = useState(false);

    // Feedback messages
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [successMsg, setSuccessMsg] = useState<string | null>(null);

    // Refs
    const wavesurferRef = useRef<import('wavesurfer.js').default | null>(null);
    const captureAbort = useRef<AbortController | null>(null);
    const finishCapture = useRef<(() => void) | null>(null);
    const recordingTimerRef = useRef<number | null>(null);
    const previewContext = useRef<AudioContext | null>(null);
    const previewSource = useRef<AudioBufferSourceNode | null>(null);
    const viewGeneration = useRef(0);
    const fileGeneration = useRef(0);
    const noticeTimer = useRef<number | null>(null);
    const registered = useRef(new Map<string, string>());
    const exportBusy = useRef(false);

    const takeEditor = useVoiceTakeEditor(projectId, active, setErrorMsg);
    const { selectedClip } = takeEditor;
    const { takes: clips, selected: selectedClipId } = takeEditor.doc.catalog;
    const reportActionError = (err: unknown) => setErrorMsg(err instanceof Error ? err.message : 'The Voice project operation failed.');
    const currentTake = useRef(selectedClip?.url);
    useEffect(() => { currentTake.current = selectedClip?.url; }, [selectedClip?.url]);

    const releasePreview = useCallback(() => {
        const source = previewSource.current;
        const context = previewContext.current;
        previewSource.current = null;
        previewContext.current = null;
        if (source) {
            source.onended = null;
            try {
                source.stop();
            } catch {}
            source.disconnect();
        }
        if (context && context.state !== 'closed') void context.close().catch(() => {});
    }, []);

    const releaseRecorder = useCallback(() => {
        captureAbort.current?.abort();
        captureAbort.current = null;
        finishCapture.current = null;
        if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
    }, []);

    useEffect(() => {
        if (!active) return;
        return () => {
            viewGeneration.current += 1;
            fileGeneration.current += 1;
            releaseRecorder();
            releasePreview();
            if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
            ttsAdapter.cancel();
            voiceAmbienceManager.stop();
            setIsRequestingMic(false);
            setIsRecording(false);
            setIsPlayingClean(false);
            setIsPlayingProcessed(false);
            setIsGeneratingTTS(false);
            setIsTtsPlaying(false);
            setIsRenderingExport(false);
            exportBusy.current = false;
            setActiveAmbience('none');
            setSuccessMsg(null);
        };
    }, [active, releasePreview, releaseRecorder]);

    useEffect(() => {
        const samples = registered.current;
        return () => {
            for (const url of samples.values()) URL.revokeObjectURL(url);
            samples.clear();
        };
    }, []);

    useEffect(() => {
        releasePreview();
        setIsPlayingClean(false);
        setIsPlayingProcessed(false);
        setPlayProgress(0);
    }, [active, selectedClip?.url, releasePreview]);

    const showSuccess = (msg: string) => {
        setSuccessMsg(msg);
        if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
        noticeTimer.current = window.setTimeout(() => setSuccessMsg(null), 4000);
    };

    const addLocalClip = async (blob: Blob, source: VoiceTake['source'], name: string, generation: number, speech?: SpeechProvenance) => {
        const ticket = ++fileGeneration.current;
        const valid = () => generation === viewGeneration.current && ticket === fileGeneration.current;
        try {
            await takeEditor.add(blob, source, name, speech, valid);
            if (valid()) showSuccess('Take saved to this project.');
        } catch (err) { if (valid()) reportActionError(err); }
    };

    // ── Microphone Recording (Strictly Explicit Gesture Only) ────────────────
    const startRecording = async () => {
        if (captureAbort.current) return;
        const abort = new AbortController();
        captureAbort.current = abort;
        const generation = viewGeneration.current;
        setErrorMsg(null);
        setIsRequestingMic(true);
        setRecordingTime(0);
        try {
            const capture = await captureMicrophone(abort.signal);
            if (abort.signal.aborted) { await capture.result; return; }
            finishCapture.current = capture.stop;
            setIsRequestingMic(false);
            setIsRecording(true);
            const started = performance.now();
            recordingTimerRef.current = window.setInterval(() => {
                setRecordingTime(Math.floor((performance.now() - started) / 1000));
            }, 1000);
            const audioBlob = await capture.result;
            if (!abort.signal.aborted) {
                void addLocalClip(audioBlob, 'recorded', `recorded_voice_${clips.length + 1}`, generation);
            }
        } catch (error) {
            if (!abort.signal.aborted) setErrorMsg(error instanceof Error && error.name !== 'NotAllowedError'
                ? error.message : 'Microphone access denied or unavailable. You can still import a local audio file.');
        } finally {
            if (captureAbort.current === abort) {
                releaseRecorder();
                setIsRequestingMic(false);
                setIsRecording(false);
            }
        }
    };

    const stopRecording = () => finishCapture.current?.();

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (!file) return;
        setErrorMsg(null);
        const name =
            file.name
                .replace(/\.[^.]*$/, '')
                .toLowerCase()
                .replace(/[^a-z0-9_]/g, '_')
                .slice(0, 80) || 'voice_clip';
        void addLocalClip(file, 'imported', name, viewGeneration.current);
    };

    const generateTTS = () => {
        if (!text.trim()) {
            setErrorMsg('Please enter some text to synthesize.');
            return;
        }

        setErrorMsg(null);
        const safety = checkVoiceSafety('', text);
        if (!safety.approved) {
            setErrorMsg(safety.reason || 'Impersonation blocked.');
            return;
        }

        setIsGeneratingTTS(true);
        setIsTtsPlaying(true);

        ttsAdapter.speak(
            text,
            selectedPresetId,
            () => setIsGeneratingTTS(false),
            () => setIsTtsPlaying(false),
            (err) => {
                console.error('[TTS] Error:', err);
                const msg = err instanceof Error ? err.message : 'Speech synthesis failed.';
                setErrorMsg(msg);
                setIsGeneratingTTS(false);
                setIsTtsPlaying(false);
            },
        );
    };

    const stopTTS = () => {
        ttsAdapter.cancel();
        setIsTtsPlaying(false);
        setIsGeneratingTTS(false);
    };

    const playProcessed = async () => {
        if (!selectedClip?.blob || previewContext.current) return;

        if (isPlayingClean && wavesurferRef.current) {
            wavesurferRef.current.pause();
            setIsPlayingClean(false);
        }

        setIsPlayingProcessed(true);
        setErrorMsg(null);
        const generation = viewGeneration.current;
        let context: AudioContext | undefined;
        try {
            context = new AudioContext();
            previewContext.current = context;
            if (context.state === 'suspended') await context.resume();
            if (previewContext.current !== context) return;
            const audio = await renderVoiceBuffer(selectedClip.blob, effects);
            if (previewContext.current !== context || generation !== viewGeneration.current) return;
            const source = context.createBufferSource();
            previewSource.current = source;
            source.buffer = audio;
            source.connect(context.destination);
            source.onended = stopProcessed;
            source.start();
        } catch {
            if (generation !== viewGeneration.current || (context && previewContext.current !== context)) return;
            stopProcessed();
            setErrorMsg('Could not preview this audio with the current effects.');
        }
    };

    const stopProcessed = () => {
        releasePreview();
        setIsPlayingProcessed(false);
    };

    const toggleClean = () => {
        if (!wavesurferRef.current || !selectedClip) return;

        if (isPlayingProcessed) {
            stopProcessed();
        }

        if (isPlayingClean) {
            wavesurferRef.current.pause();
            setIsPlayingClean(false);
        } else {
            const current = wavesurferRef.current;
            void current
                .play()
                .then(() => {
                    if (wavesurferRef.current === current) setIsPlayingClean(true);
                })
                .catch(() => {
                    if (wavesurferRef.current === current) setErrorMsg('Could not play this clip.');
                });
        }
    };

    const auditionAmbience = (type: AmbienceType, volume: number) => {
        setActiveAmbience(type);
        void voiceAmbienceManager.start(type, volume).catch(() => {
            setActiveAmbience('none');
            setErrorMsg('Could not start the atmosphere. Try the audition again.');
        });
    };

    const toggleAmbience = (type: AmbienceType) =>
        auditionAmbience(activeAmbience === type ? 'none' : type, ambienceVol);

    const handleAmbienceVolChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        setAmbienceVol(val);
        voiceAmbienceManager.setVolume(val);
    };

    const choosePreset = (presetId: VoiceStyle) => {
        onChoosePreset(presetId);
        document.getElementById('voice-drafts-title')?.focus();
    };

    const handleSliderChange = (param: keyof VoiceEffectSettings, val: number) => {
        onChangeEffect(param, val);
    };

    const deleteClip = (id: string) => void takeEditor.remove(id).catch(reportActionError);
    const setSelectedClipId = (id: string) => void takeEditor.select(id).catch(reportActionError);

    const exportAudio = async () => {
        if (!selectedClip?.blob || exportBusy.current) return;
        const generation = viewGeneration.current;
        exportBusy.current = true;
        setIsRenderingExport(true);
        setErrorMsg(null);

        try {
            const wavBlob = await renderProcessedAudio(selectedClip.blob, effects);
            if (generation !== viewGeneration.current) return;
            downloadBlob(wavBlob, `${selectedClip.name}_processed.wav`);
            showSuccess('WAV Audio rendered and exported.');
        } catch {
            if (generation === viewGeneration.current) setErrorMsg('Failed to render and export audio with effects.');
        } finally {
            if (generation === viewGeneration.current) {
                exportBusy.current = false;
                setIsRenderingExport(false);
            }
        }
    };

    const registerSample = async (settings: VoiceEffectSettings = effects) => {
        if (!selectedClip) throw Error('Select a take first.');
        const name = `voice_${selectedClip.id.replaceAll('-', '')}`;
        const [{ registerLocalVoiceSample }, wav] = await Promise.all([
            import('../lib/voice-synthesizer/registerLocalSample'), renderProcessedAudio(selectedClip.blob, settings),
        ]);
        if (currentTake.current !== selectedClip.url) throw Error('The selected take changed.');
        const url = registerLocalVoiceSample(name, wav);
        const prior = registered.current.get(name);
        if (prior) URL.revokeObjectURL(prior);
        registered.current.set(name, url);
        return name;
    };

    const placeProcessedTake = async (settings: VoiceEffectSettings = effects, bar?: number) => {
        if (!selectedClip || !onPlaceTake) throw Error('Select a take in the Studio first.');
        const rendered = await renderVoiceBuffer(selectedClip.blob, settings);
        if (currentTake.current !== selectedClip.url) throw Error('The selected take changed.');
        const asset = await printVoiceAsset(projectId, selectedClip.name, rendered);
        if (currentTake.current !== selectedClip.url) throw Error('The selected take changed.');
        onPlaceTake(asset, bar);
    };

    const takeActions = <VoiceTakeActions editor={takeEditor} cursorSeconds={playProgress * (selectedClip?.duration ?? 0)}
        projectId={projectId} getArrangement={getArrangement} onRestoreArrangement={onRestoreArrangement}
        drafts={voiceDraftState} validateDrafts={validateVoiceDraftState} restoreDrafts={onRestoreVoiceDraftState}
        onClearSamples={clearVoiceArrangeSamples} onNotice={showSuccess} onError={setErrorMsg} />;

    return (
        <div className={`instrument studio-scrollbar ${styles.edisonRoot}`}>
            {errorMsg && (
                <div role="alert" className={styles.alertError}>
                    {errorMsg}
                </div>
            )}
            {successMsg && (
                <div role="status" className={styles.alertSuccess}>
                    {successMsg}
                </div>
            )}

            <header className={styles.labTitle}>
                <Mic size={24} strokeWidth={1.6} /><h1>Voice Lab</h1>
                <span>Recording &amp; vocal processing</span>
            </header>
            <section className={styles.edisonFrame} aria-label="Voice Lab Edison sample editor">
                <header className={styles.edisonHeader} role="group" aria-label="Edison clip info">
                    <span className={styles.edisonBadge}>Edison</span>
                    <div className={styles.edisonMetaPills}>
                        {selectedClip && <>
                            <span>{selectedClip.sampleRate.toLocaleString()} Hz</span>
                            <span>{selectedClip.channels > 1 ? 'Stereo' : 'Mono'}</span>
                        </>}
                        <span>{clips.length} {clips.length === 1 ? 'clip' : 'clips'}</span>
                    </div>
                    <span className={styles.edisonDuration} aria-label="Playhead time">{formatVoiceEdisonDuration(playProgress * (selectedClip?.duration ?? 0))}</span>
                    <div className={styles.modeSegment} role="group" aria-label="Sample display mode">
                        {(['waveform', 'spectral', 'formants'] as const).map(mode =>
                            <button type="button" key={mode} aria-pressed={displayMode === mode} onClick={() => setDisplayMode(mode)}>
                                {mode[0].toUpperCase() + mode.slice(1)}
                            </button>)}
                    </div>
                </header>

                {/* Record / Import / Clip Selector Directly Above Waveform */}
                <div className={styles.edisonToolbar}>
                    {isRecording ? (
                        <button type="button" onClick={stopRecording} className={styles.btnStopRecord}>
                            <Square size={13} fill="currentColor" />
                            Stop ({recordingTime}s)
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={startRecording}
                            disabled={isRequestingMic}
                            className={styles.btnRecord}
                        >
                            <Mic size={14} />
                            {isRequestingMic ? 'Waiting for microphone…' : 'Record Voice'}
                        </button>
                    )}

                    <label className={styles.btnImport}>
                        <Upload size={14} />
                        Import Audio
                        <input
                            type="file"
                            accept="audio/*"
                            onChange={handleFileUpload}
                            className="sr-only"
                        />
                    </label>

                    {clips.length > 0 && (
                        <>
                            <span className={styles.toolbarDivider} aria-hidden="true" />
                            <div className={styles.clipStrip} role="group" aria-label="Recorded clips">
                                {clips.map((clip) => (
                                    <div
                                        key={clip.id}
                                        className={styles.clipPill}
                                        data-selected={clip.id === selectedClipId}
                                    >
                                        <button
                                            type="button"
                                            className={styles.clipSelectBtn}
                                            onClick={() => setSelectedClipId(clip.id)}
                                            aria-pressed={clip.id === selectedClipId}
                                        >
                                            {clip.name}
                                        </button>
                                        <span className={styles.clipDurationTag}>
                                            {takeDuration(clip).toFixed(1)}s
                                        </span>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                deleteClip(clip.id);
                                            }}
                                            className={styles.clipDeleteBtn}
                                            title="Delete clip"
                                            aria-label={`Delete ${clip.name}`}
                                        >
                                            <Trash2 size={12} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}

                    {selectedClip && (
                        <div className={styles.clipActionsRight}>
                            <button
                                type="button"
                                onClick={toggleClean}
                                data-active={isPlayingClean}
                                className={styles.btnTransport}
                            >
                                {isPlayingClean ? (
                                    <Pause size={13} fill="currentColor" />
                                ) : (
                                    <Play size={13} fill="currentColor" />
                                )}
                                {isPlayingClean ? 'Pause clean' : 'Play Clean'}
                            </button>

                            <button
                                type="button"
                                onClick={isPlayingProcessed ? stopProcessed : playProcessed}
                                data-active={isPlayingProcessed}
                                className={styles.btnPrimaryAction}
                            >
                                {isPlayingProcessed ? (
                                    <Square size={13} fill="currentColor" />
                                ) : (
                                    <Play size={13} fill="currentColor" />
                                )}
                                {isPlayingProcessed ? 'Stop Processed' : 'Play Processed'}
                            </button>

                            <button
                                type="button"
                                onClick={() => void registerSample().then(name => showSuccess(`Registered s("${name}").`)).catch(reportActionError)}
                                disabled={isRenderingExport}
                                className={styles.btnSecondaryAction}
                                title="Registers sample so you can write s('voice_filename') in live-code"
                            >
                                <Send size={13} />
                                Register sample
                            </button>

                            {onPlaceTake && <button type="button" className={styles.btnSecondaryAction} disabled={isRenderingExport}
                                onClick={async () => {
                                    if (exportBusy.current) return;
                                    exportBusy.current = true; setIsRenderingExport(true);
                                    try { await placeProcessedTake(); showSuccess('Placed take in Arrange.'); }
                                    catch (err) { reportActionError(err); }
                                    finally { exportBusy.current = false; setIsRenderingExport(false); }
                                }}>Place in Arrange</button>}
                            <button
                                type="button"
                                onClick={exportAudio}
                                disabled={isRenderingExport}
                                className={styles.btnSecondaryAction}
                            >
                                {isRenderingExport ? (
                                    <RefreshCw size={13} className="animate-spin" />
                                ) : (
                                    <Download size={13} />
                                )}
                                {isRenderingExport ? 'Rendering WAV...' : 'Export WAV'}
                            </button>
                        </div>
                    )}
                </div>

                <VoiceTimeline url={active ? selectedClip?.url : undefined} duration={selectedClip?.duration ?? 0}
                    mode={displayMode} progress={playProgress} playing={isPlayingClean || isPlayingProcessed}
                    selection={takeEditor.selection} onSelectionChange={takeEditor.setSelection} playerRef={wavesurferRef}
                    onProgress={setPlayProgress} onCleanPlaying={setIsPlayingClean}
                    onSeek={() => { if (isPlayingProcessed) stopProcessed(); }} onError={setErrorMsg} />
                {takeActions}
            </section>

            {/* ── Lower Grouped Controls Dock: Voice Presets & TTS | DSP Rack | Ambience & Drafts ── */}
            <div className={styles.lowerDock}>
                <div className={styles.dockColumn}>
                    <div className={styles.panelCard}>
                        <div className={styles.panelHeader}>
                            <h3><Box size={16} />Voice Preset</h3>
                        </div>
                        <div className={styles.presetRow}>
                            <label htmlFor="voice-preset" className="sr-only">Voice preset</label>
                            <select
                                id="voice-preset"
                                value={selectedPresetId}
                                onChange={(event) => choosePreset(event.currentTarget.value as VoiceStyle)}
                            >
                                {voicePresets.map((preset) => (
                                    <option key={preset.id} value={preset.id}>
                                        {preset.label}
                                    </option>
                                ))}
                            </select>
                            <p className={styles.presetDesc}>
                                {voicePresets.find((preset) => preset.id === selectedPresetId)?.description}
                            </p>
                        </div>
                        <div className={styles.characterKeys} role="group" aria-label="Voice character">
                            {([
                                ['neutral', 'Clean', AudioLines], ['radio_announcer', 'Radio', Radio],
                                ['robotic', 'Robotic', Cpu], ['whisper', 'Whisper', Feather],
                                ['old_telephone', 'Telephone', Phone],
                            ] as const).map(([id, name, Icon]) => <button type="button" key={id}
                                aria-pressed={selectedPresetId === id} onClick={() => choosePreset(id)}>
                                <Icon size={16} strokeWidth={1.5} /><span>{name}</span>
                            </button>)}
                        </div>
                    </div>

                    <div className={styles.panelCard}>
                        <div className={styles.panelHeader}>
                            <h3><AudioLines size={16} />Speech Preview</h3>
                        </div>
                        <textarea
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            maxLength={2000}
                            aria-label="Speech preview text"
                            placeholder="Type a voice transcript here..."
                            rows={3}
                            className={styles.ttsTextarea}
                        />
                        {textSuggestion && (
                            <button
                                className={styles.btnSecondaryAction}
                                type="button"
                                onClick={() => setText(textSuggestion.text)}
                            >
                                Use text from chat
                            </button>
                        )}
                        <div>
                            {isTtsPlaying ? (
                                <button
                                    type="button"
                                    onClick={stopTTS}
                                    className={styles.btnStopRecord}
                                >
                                    <Square size={13} fill="currentColor" />
                                    Stop Speech
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={generateTTS}
                                    disabled={isGeneratingTTS}
                                    className={styles.btnPrimaryAction}
                                >
                                    <Volume2 size={14} />
                                    {isGeneratingTTS ? 'Synthesizing...' : 'Speak text'}
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {/* Column 2: 10-Parameter Vocal DSP Rack */}
                <div className={styles.panelCard}>
                    <div className={styles.panelHeader}>
                        <h3><SlidersHorizontal size={16} />Effect Controls</h3>
                        <span>10 DSP Parameters</span>
                    </div>

                    <div className={styles.dspGrid}>
                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Pitch Shift</span>
                                <span>{effects.pitch > 0 ? `+${effects.pitch}` : effects.pitch} st</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Pitch Shift"
                                min="-12"
                                max="12"
                                step="1"
                                value={effects.pitch}
                                onChange={(e) => handleSliderChange('pitch', parseInt(e.target.value, 10))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Playback Speed</span>
                                <span>{effects.speed.toFixed(2)}x</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Playback Speed"
                                min="0.5"
                                max="2.0"
                                step="0.05"
                                value={effects.speed}
                                onChange={(e) => handleSliderChange('speed', parseFloat(e.target.value))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>EQ Low Cut (HPF)</span>
                                <span>{effects.lowCut} Hz</span>
                            </div>
                            <input
                                type="range"
                                aria-label="EQ Low Cut (HPF)"
                                min="40"
                                max="1000"
                                step="10"
                                value={effects.lowCut}
                                onChange={(e) => handleSliderChange('lowCut', parseInt(e.target.value, 10))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>EQ High Cut (LPF)</span>
                                <span>{effects.highCut} Hz</span>
                            </div>
                            <input
                                type="range"
                                aria-label="EQ High Cut (LPF)"
                                min="2000"
                                max="16000"
                                step="100"
                                value={effects.highCut}
                                onChange={(e) => handleSliderChange('highCut', parseInt(e.target.value, 10))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Saturation / Drive</span>
                                <span>{Math.round(effects.distortion * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Saturation / Drive"
                                min="0"
                                max="1.0"
                                step="0.01"
                                value={effects.distortion}
                                onChange={(e) => handleSliderChange('distortion', parseFloat(e.target.value))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Space (Reverb)</span>
                                <span>{Math.round(effects.reverb * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Space (Reverb)"
                                min="0"
                                max="0.9"
                                step="0.01"
                                value={effects.reverb}
                                onChange={(e) => handleSliderChange('reverb', parseFloat(e.target.value))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Echo (Delay)</span>
                                <span>{Math.round(effects.delay * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Echo (Delay)"
                                min="0"
                                max="0.8"
                                step="0.01"
                                value={effects.delay}
                                onChange={(e) => handleSliderChange('delay', parseFloat(e.target.value))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Modulation (Chorus)</span>
                                <span>{Math.round(effects.chorus * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Modulation (Chorus)"
                                min="0"
                                max="0.9"
                                step="0.01"
                                value={effects.chorus}
                                onChange={(e) => handleSliderChange('chorus', parseFloat(e.target.value))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Digital Crush (Bitcrusher)</span>
                                <span>{Math.round(effects.bitcrusher * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Digital Crush (Bitcrusher)"
                                min="0"
                                max="0.95"
                                step="0.01"
                                value={effects.bitcrusher}
                                onChange={(e) => handleSliderChange('bitcrusher', parseFloat(e.target.value))}
                            />
                        </div>

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Vocal Gain</span>
                                <span>{effects.gain.toFixed(2)}</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Vocal Gain"
                                min="0.0"
                                max="1.5"
                                step="0.05"
                                value={effects.gain}
                                onChange={(e) => handleSliderChange('gain', parseFloat(e.target.value))}
                            />
                        </div>
                    </div>
                    <VoiceFilterResponse lowCut={effects.lowCut} highCut={effects.highCut} />
                </div>

                {/* Column 3: Atmosphere & Preset Drafts */}
                <div className={styles.dockColumn}>
                    <div className={styles.panelCard}>
                        <div className={styles.panelHeader}>
                            <h3><Wind size={16} />Ambience</h3>
                        </div>
                        {preparedAmbience && (
                            <button
                                type="button"
                                className={styles.btnSecondaryAction}
                                onClick={() => {
                                    auditionAmbience(preparedAmbience.type, preparedAmbience.volume);
                                    setAmbienceVol(preparedAmbience.volume);
                                }}
                            >
                                {preparedAmbience.type === 'none'
                                    ? 'Stop atmosphere'
                                    : `Audition prepared ${preparedAmbience.type} · ${Math.round(preparedAmbience.volume * 100)}%`}
                            </button>
                        )}

                        <div className={styles.dspControl}>
                            <div className={styles.dspLabelRow}>
                                <span>Atmosphere Volume</span>
                                <span>{Math.round(ambienceVol * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                aria-label="Atmosphere Volume"
                                min="0"
                                max="0.4"
                                step="0.01"
                                value={ambienceVol}
                                onChange={handleAmbienceVolChange}
                            />
                        </div>

                        <div className={styles.ambiencePills}>
                            {[
                                { id: 'rain', label: 'Rain' },
                                { id: 'wind', label: 'Wind' },
                                { id: 'thunder', label: 'Thunder' },
                                { id: 'cave', label: 'Cave' },
                                { id: 'space_ambience', label: 'Space' },
                                { id: 'electronic_hum', label: 'Hum' },
                                { id: 'relay_clicks', label: 'Clicks' },
                                { id: 'robotic_servo', label: 'Servo' },
                                { id: 'glitch_particles', label: 'Glitch' },
                                { id: 'alarm', label: 'Alarm' },
                                { id: 'siren', label: 'Siren' },
                            ].map((item) => (
                                <button
                                    key={item.id}
                                    type="button"
                                    aria-pressed={activeAmbience === item.id}
                                    onClick={() => toggleAmbience(item.id as AmbienceType)}
                                    className={styles.ambiencePill}
                                >
                                    {item.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {presetDrafts}
                </div>
            </div>
        </div>
    );
}
export default VoiceSynthesizer;

'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
    Mic, Play, Pause, Square, Download, Send, 
    Trash2, Sparkles, RefreshCw, Volume2, Upload 
} from 'lucide-react';
import { VoiceClip, VoiceStyle, VoiceEffectSettings, AmbienceType } from '../lib/voice-synthesizer/types';
import { voicePresets } from '../lib/voice-synthesizer/presets';
import { ttsAdapter } from '../lib/voice-synthesizer/ttsAdapter';
import { checkVoiceSafety } from '../lib/voice-synthesizer/safety';
import { voiceAmbienceManager } from '../lib/voice-synthesizer/ambience';
import type { StudioVoiceAmbience } from '../lib/studio/voicePlan';
import { decodeVoiceClip, renderProcessedAudio, renderVoiceBuffer, downloadBlob, VOICE_FILE_LIMIT, VOICE_SECONDS_LIMIT } from '../lib/voice-synthesizer/audioExport';

type Props = {
    active: boolean;
    presetId: VoiceStyle;
    effects: VoiceEffectSettings;
    preparedAmbience?: StudioVoiceAmbience;
    onChoosePreset: (id: VoiceStyle) => void;
    onChangeEffect: (param: keyof VoiceEffectSettings, value: number) => void;
    textSuggestion?: { text: string } | null;
    presetDrafts: React.ReactNode;
};

export function VoiceSynthesizer({ active, presetId: selectedPresetId, effects, preparedAmbience, onChoosePreset, onChangeEffect, textSuggestion, presetDrafts }: Props) {
    const [clips, setClips] = useState<VoiceClip[]>([]);
    const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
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
    const waveContainerRef = useRef<HTMLDivElement | null>(null);
    const wavesurferRef = useRef<import('wavesurfer.js').default | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const audioChunksRef = useRef<Blob[]>([]);
    const recordingTimerRef = useRef<number | null>(null);
    const previewContext = useRef<AudioContext | null>(null);
    const previewSource = useRef<AudioBufferSourceNode | null>(null);
    const viewGeneration = useRef(0);
    const fileGeneration = useRef(0);
    const noticeTimer = useRef<number | null>(null);
    const clipUrls = useRef(new Set<string>());
    const registered = useRef(new Map<string, string>());
    const exportBusy = useRef(false);

    const selectedClip = clips.find(c => c.id === selectedClipId) || null;

    // ── WaveSurfer.js Initialization ──────────────────────────────────────────
    const releasePreview = useCallback(() => {
        const source = previewSource.current;
        const context = previewContext.current;
        previewSource.current = null;
        previewContext.current = null;
        if (source) { source.onended = null; try { source.stop(); } catch {} source.disconnect(); }
        if (context && context.state !== 'closed') void context.close().catch(() => {});
    }, []);

    const releaseRecorder = useCallback(() => {
        const recorder = mediaRecorderRef.current;
        mediaRecorderRef.current = null;
        if (recorder) {
            recorder.ondataavailable = null;
            recorder.onstop = null;
            if (recorder.state !== 'inactive') recorder.stop();
        }
        mediaStreamRef.current?.getTracks().forEach(track => track.stop());
        mediaStreamRef.current = null;
        if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
        audioChunksRef.current = [];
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
        const urls = clipUrls.current;
        const samples = registered.current;
        return () => {
            for (const url of urls) URL.revokeObjectURL(url);
            for (const url of samples.values()) URL.revokeObjectURL(url);
            urls.clear(); samples.clear();
        };
    }, []);

    useEffect(() => {
        if (!active || !selectedClip) return;
        let cancelled = false;
        let instance: import('wavesurfer.js').default | undefined;
        void import('wavesurfer.js').then(({ default: WaveSurfer }) => {
            if (cancelled || !waveContainerRef.current) return;
            const ws = WaveSurfer.create({
                container: waveContainerRef.current,
                waveColor: 'rgba(34, 211, 238, 0.25)',
                progressColor: 'rgba(34, 211, 238, 0.85)',
                cursorColor: '#22d3ee',
                height: 100,
                barWidth: 2,
                barGap: 3,
                normalize: true,
            });
            instance = ws;
            wavesurferRef.current = ws;
            ws.on('finish', () => setIsPlayingClean(false));
            return ws.load(selectedClip.url);
        }).catch(() => { if (!cancelled) setErrorMsg('Unable to display this clip’s waveform.'); });
        return () => {
            cancelled = true;
            if (wavesurferRef.current === instance) wavesurferRef.current = null;
            instance?.destroy();
            releasePreview();
            setIsPlayingClean(false);
            setIsPlayingProcessed(false);
        };
    }, [active, releasePreview, selectedClip]);

    // ── Safety & Feedback Timing ──────────────────────────────────────────────
    const showSuccess = (msg: string) => {
        setSuccessMsg(msg);
        if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
        noticeTimer.current = window.setTimeout(() => setSuccessMsg(null), 4000);
    };

    const addLocalClip = async (blob: Blob, source: 'recorded' | 'imported', name: string, generation: number) => {
        const selection = ++fileGeneration.current;
        try {
            const audio = await decodeVoiceClip(blob);
            if (generation !== viewGeneration.current || selection !== fileGeneration.current) return;
            if (clipUrls.current.size >= 12) { setErrorMsg('Remove a clip before importing more than 12.'); return; }
            const url = URL.createObjectURL(blob);
            clipUrls.current.add(url);
            const clip = { id: crypto.randomUUID(), name, source, blob, url, duration: audio.duration, createdAt: Date.now() };
            setClips(previous => [clip, ...previous]);
            setSelectedClipId(clip.id);
            showSuccess(source === 'imported' ? 'Audio imported locally.' : 'Voice clip recorded locally.');
        } catch (error) {
            if (generation !== viewGeneration.current || selection !== fileGeneration.current) return;
            setErrorMsg(error instanceof DOMException ? 'Could not decode audio. Import a mono or stereo WAV or MP3.' : error instanceof Error ? error.message : 'Could not import this audio.');
        }
    };

    // ── Microphone Recording ──────────────────────────────────────────────────
    const startRecording = async () => {
        if (isRequestingMic || mediaRecorderRef.current) return;
        const generation = viewGeneration.current;
        setErrorMsg(null);
        setIsRequestingMic(true);
        audioChunksRef.current = [];
        setRecordingTime(0);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (generation !== viewGeneration.current) { stream.getTracks().forEach(track => track.stop()); return; }
            mediaStreamRef.current = stream;
            const recorder = new MediaRecorder(stream);
            let size = 0;
            
            recorder.ondataavailable = (e) => {
                if (e.data && e.data.size > 0) {
                    size += e.data.size;
                    if (size <= VOICE_FILE_LIMIT) audioChunksRef.current.push(e.data);
                    else if (recorder.state !== 'inactive') recorder.stop();
                }
            };

            recorder.onstop = () => {
                const audioBlob = new Blob(audioChunksRef.current, { type: recorder.mimeType });
                releaseRecorder();
                if (generation !== viewGeneration.current) return;
                setIsRecording(false);
                if (size > VOICE_FILE_LIMIT) { setErrorMsg('Recording exceeded 12 MiB. Record a shorter clip.'); return; }
                void addLocalClip(audioBlob, 'recorded', `recorded_voice_${clips.length + 1}`, generation);
            };

            mediaRecorderRef.current = recorder;
            recorder.start(250); // Get chunks every 250ms
            setIsRecording(true);

            const started = performance.now();
            recordingTimerRef.current = window.setInterval(() => {
                const seconds = Math.floor((performance.now() - started) / 1000);
                setRecordingTime(seconds);
                if (seconds >= VOICE_SECONDS_LIMIT - 1 && recorder.state === 'recording') recorder.stop();
            }, 1000);

        } catch {
            if (generation !== viewGeneration.current) return;
            releaseRecorder();
            setErrorMsg('Microphone access denied or unavailable. You can still import a local audio file.');
        } finally {
            if (generation === viewGeneration.current) setIsRequestingMic(false);
        }
    };

    const stopRecording = () => {
        if (mediaRecorderRef.current && isRecording) {
            mediaRecorderRef.current.stop();
            setIsRecording(false);
        }
        if (recordingTimerRef.current) {
            clearInterval(recordingTimerRef.current);
            recordingTimerRef.current = null;
        }
    };

    // ── File Import ───────────────────────────────────────────────────────────
    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (!file) return;
        setErrorMsg(null);
        const name = file.name.replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 80) || 'voice_clip';
        void addLocalClip(file, 'imported', name, viewGeneration.current);
    };

    // ── TTS Web Speech ────────────────────────────────────────────────────────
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
            () => {
                setIsGeneratingTTS(false);
            },
            () => {
                setIsTtsPlaying(false);
            },
            (err) => {
                console.error('[TTS] Error:', err);
                const msg = err instanceof Error ? err.message : 'Speech synthesis failed.';
                setErrorMsg(msg);
                setIsGeneratingTTS(false);
                setIsTtsPlaying(false);
            }
        );
    };

    const stopTTS = () => {
        ttsAdapter.cancel();
        setIsTtsPlaying(false);
        setIsGeneratingTTS(false);
    };

    // ── Processed Playback ────────────────────────────────────────────────────
    const playProcessed = async () => {
        if (!selectedClip?.blob || previewContext.current) return;
        
        // Stop clean playback if running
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
            // Unlock in the originating click, before the offline render awaits.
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

    // ── WaveSurfer Clean Playback ─────────────────────────────────────────────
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
            void current.play().then(() => { if (wavesurferRef.current === current) setIsPlayingClean(true); })
                .catch(() => { if (wavesurferRef.current === current) setErrorMsg('Could not play this clip.'); });
        }
    };

    // ── Ambience Control ──────────────────────────────────────────────────────
    const toggleAmbience = (type: AmbienceType) => {
        if (activeAmbience === type) {
            voiceAmbienceManager.stop();
            setActiveAmbience('none');
        } else {
            voiceAmbienceManager.start(type, ambienceVol);
            setActiveAmbience(type);
        }
    };

    const handleAmbienceVolChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        setAmbienceVol(val);
        voiceAmbienceManager.setVolume(val);
    };

    // ── Presets Handler ───────────────────────────────────────────────────────
    const choosePreset = (presetId: VoiceStyle) => {
        onChoosePreset(presetId);
        document.getElementById('voice-drafts-title')?.focus();
    };

    // ── Slider Adjustments ─────────────────────────────────────────────────────
    const handleSliderChange = (param: keyof VoiceEffectSettings, val: number) => {
        onChangeEffect(param, val);
    };

    // ── Clip Deletion ──────────────────────────────────────────────────────────
    const deleteClip = (id: string) => {
        const target = clips.find(c => c.id === id);
        if (target) {
            URL.revokeObjectURL(target.url);
            clipUrls.current.delete(target.url);
        }

        const remaining = clips.filter(c => c.id !== id);
        setClips(remaining);

        if (selectedClipId === id) {
            setSelectedClipId(remaining.length > 0 ? remaining[0].id : null);
        }
    };

    // ── Export Audio File ─────────────────────────────────────────────────────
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
            if (generation === viewGeneration.current) { exportBusy.current = false; setIsRenderingExport(false); }
        }
    };

    // ── Send to Workspace ─────────────────────────────────────────────────────
    const sendToWorkspace = async () => {
        if (!selectedClip?.blob || exportBusy.current) return;
        const name = `voice_${selectedClip.name.slice(0, 48)}_${selectedClip.id.slice(0, 8)}`;
        if (!registered.current.has(name) && registered.current.size >= 12) { setErrorMsg('This page already has 12 Voice Lab samples.'); return; }
        const generation = viewGeneration.current;
        exportBusy.current = true;
        setIsRenderingExport(true);
        setErrorMsg(null);

        try {
            const [{ registerSound, onTriggerSample }, wav] = await Promise.all([import('superdough'), renderProcessedAudio(selectedClip.blob, effects)]);
            if (generation !== viewGeneration.current) return;
            const url = URL.createObjectURL(wav);
            const bank = [url];
            try {
                registerSound(name, (time: number, value: Record<string, unknown>, onended: () => void) => onTriggerSample(time, value, onended, bank, (key: string) => key),
                    { type: 'sample', samples: bank, tag: 'Voice Lab (local)' });
            } catch (error) { URL.revokeObjectURL(url); throw error; }
            const prior = registered.current.get(name);
            if (prior) URL.revokeObjectURL(prior);
            registered.current.set(name, url);
            showSuccess(`Registered s("${name}") for this session. No audio started.`);
        } catch {
            if (generation === viewGeneration.current) setErrorMsg('Could not register this local clip as a Studio sample.');
        } finally {
            if (generation === viewGeneration.current) { exportBusy.current = false; setIsRenderingExport(false); }
        }
    };

    return (
        <div className="flex h-full flex-col gap-5 p-5 max-lg:p-3 overflow-y-auto studio-scrollbar text-slate-100 bg-[#0d1117]">
            {/* Header Banner */}
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <div>
                    <h2 className="text-xl font-bold tracking-wide text-cyan-400 flex items-center gap-2">
                        <Sparkles className="h-5 w-5 text-cyan-400 animate-pulse" />
                        Aether Voice Lab
                    </h2>
                    <p className="text-xs text-slate-400">Perform real-time browser-native voice recording, preset morphs, and FX synthesis.</p>
                </div>
                
                {/* Warning notice */}
                <div className="text-[10px] text-slate-500 bg-white/[0.03] px-3 py-1.5 rounded border border-white/5 max-sm:hidden">
                    ⚠ Fictional character clone presets only. Real-world impersonation blocked.
                </div>
            </div>
            {presetDrafts}

            {/* Error/Success Feedbacks */}
            {errorMsg && (
                <div role="alert" className="rounded border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-300">
                    {errorMsg}
                </div>
            )}
            {successMsg && (
                <div role="status" className="rounded border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                    {successMsg}
                </div>
            )}

            {/* Main Workbench Layout */}
            <div className="grid grid-cols-3 gap-5 max-xl:grid-cols-1">
                {/* Column 1: Record / TTS Input / Clip List */}
                <div className="flex flex-col gap-4 col-span-1">
                    {/* Recording Zone */}
                    <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-3 shadow-[0_4px_12px_rgba(0,0,0,0.15)]">
                        <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Microphone Input</h3>
                        <div className="flex items-center gap-3">
                            {isRecording ? (
                                <button
                                    onClick={stopRecording}
                                    className="flex items-center gap-2 px-4 py-2.5 bg-rose-500 hover:bg-rose-600 active:scale-95 text-xs font-semibold rounded-md shadow-md text-white transition-all"
                                >
                                    <Square className="h-4.5 w-4.5 fill-current" />
                                    Stop ({recordingTime}s)
                                </button>
                            ) : (
                                <button
                                    onClick={startRecording}
                                    disabled={isRequestingMic}
                                    className="flex items-center gap-2 px-4 py-2.5 bg-cyan-400 hover:bg-cyan-500 text-slate-950 active:scale-95 text-xs font-bold rounded-md shadow-md transition-all"
                                >
                                    <Mic className="h-4.5 w-4.5" />
                                    {isRequestingMic ? 'Waiting for microphone…' : 'Record Voice'}
                                </button>
                            )}

                            {/* Drag & Drop Import */}
                            <label className="flex items-center gap-2 px-4 py-2.5 bg-white/[0.04] border border-white/10 hover:bg-white/[0.08] focus-within:ring-2 focus-within:ring-cyan-400 cursor-pointer text-xs text-slate-300 font-semibold rounded-md transition-colors">
                                <Upload className="h-4 w-4" />
                                Import Audio
                                <input
                                    type="file"
                                    accept="audio/*"
                                    onChange={handleFileUpload}
                                    className="sr-only"
                                />
                            </label>
                        </div>
                    </div>

                    {/* Text to Speech Input */}
                    <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-3 shadow-[0_4px_12px_rgba(0,0,0,0.15)]">
                        <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Text-to-Speech (TTS Preview)</h3>
                        <textarea
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            maxLength={2000}
                            placeholder="Type a voice transcript here..."
                            rows={3}
                            className="w-full bg-[#0d1117] border border-white/10 rounded p-2 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400/50 resize-none"
                        />
                        {textSuggestion && <button className="self-start rounded border border-white/15 px-2 py-1 text-xs text-slate-200" type="button" onClick={() => setText(textSuggestion.text)}>Use text from chat</button>}
                        <div className="flex gap-2">
                            {isTtsPlaying ? (
                                <button
                                    onClick={stopTTS}
                                    className="flex items-center gap-2 px-4 py-2 bg-rose-500 hover:bg-rose-600 active:scale-95 text-xs font-semibold rounded-md shadow text-white transition-all"
                                >
                                    <Square className="h-3.5 w-3.5 fill-current" />
                                    Stop Speech
                                </button>
                            ) : (
                                <button
                                    onClick={generateTTS}
                                    disabled={isGeneratingTTS}
                                    className="flex items-center gap-2 px-4 py-2 bg-cyan-400 hover:bg-cyan-500 text-slate-950 disabled:bg-slate-700 disabled:text-slate-500 active:scale-95 text-xs font-bold rounded-md shadow transition-all"
                                >
                                    <Volume2 className="h-4 w-4" />
                                    {isGeneratingTTS ? 'Synthesizing...' : 'Speak text'}
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Clips List */}
                    <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-3 shadow-[0_4px_12px_rgba(0,0,0,0.15)] max-h-[220px] overflow-y-auto studio-scrollbar">
                        <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Voice Playlist</h3>
                        {clips.length === 0 ? (
                            <p className="text-xs text-slate-500 italic text-center py-4">No recorded or imported voice clips.</p>
                        ) : (
                            <div className="flex flex-col gap-1.5">
                                {clips.map((clip) => (
                                    <div 
                                        key={clip.id}
                                        onClick={() => setSelectedClipId(clip.id)}
                                        className={`flex items-center justify-between p-2 rounded cursor-pointer border text-xs transition-colors ${clip.id === selectedClipId 
                                            ? 'border-cyan-400/40 bg-cyan-400/5 text-cyan-200' 
                                            : 'border-white/5 bg-white/[0.015] hover:bg-white/[0.04] text-slate-300'
                                        }`}
                                    >
                                        <span className="truncate pr-2 font-mono">{clip.name}</span>
                                        <div className="flex items-center gap-2 shrink-0">
                                            <span className="text-[10px] text-slate-500">{(clip.duration).toFixed(1)}s</span>
                                            <button 
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    deleteClip(clip.id);
                                                }}
                                                className="text-slate-500 hover:text-rose-400 p-0.5 rounded transition-colors"
                                                title="Delete clip"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                {/* Column 2: Waveform display and controls */}
                <div className="flex flex-col gap-4 col-span-2 max-xl:col-span-1">
                    {/* Waveform Panel */}
                    <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-3 shadow-[0_4px_12px_rgba(0,0,0,0.15)]">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Waveform Analyzer</h3>
                            {selectedClip && (
                                <span className="text-[10px] text-slate-500 font-mono">Format: WAV/WebM | Duration: {selectedClip.duration.toFixed(2)}s</span>
                            )}
                        </div>

                        {/* Waveform Container */}
                        <div 
                            ref={waveContainerRef} 
                            className="w-full bg-[#0d1117] rounded border border-white/5 min-h-[100px] flex items-center justify-center relative p-1"
                        >
                            {!selectedClip && (
                                <span className="text-xs text-slate-600 italic">Select a voice clip from playlist to analyze waveform.</span>
                            )}
                        </div>

                        {/* Transport Buttons */}
                        {selectedClip && (
                            <div className="flex items-center gap-2">
                                {/* Raw Clean Play */}
                                <button
                                    onClick={toggleClean}
                                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border transition-all ${isPlayingClean 
                                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-400/30' 
                                        : 'bg-white/[0.03] text-slate-300 border-white/10 hover:bg-white/[0.06]'
                                    }`}
                                >
                                    {isPlayingClean ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                                    Play Clean
                                </button>

                                {/* Processed FX Play */}
                                <button
                                    onClick={isPlayingProcessed ? stopProcessed : playProcessed}
                                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border transition-all ${isPlayingProcessed 
                                        ? 'bg-cyan-400/15 text-cyan-300 border-cyan-400/40 animate-pulse' 
                                        : 'bg-cyan-400 text-slate-950 border-cyan-400 font-bold hover:bg-cyan-500'
                                    }`}
                                >
                                    {isPlayingProcessed ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                                    {isPlayingProcessed ? 'Stop Processed' : 'Play Processed'}
                                </button>

                                <div className="h-4 w-px bg-white/10 mx-1" />

                                {/* Send to Workspace */}
                                <button
                                    onClick={sendToWorkspace}
                                    disabled={isRenderingExport}
                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-violet-600 hover:bg-violet-700 text-xs font-semibold rounded border border-violet-500/40 transition-colors"
                                    title="Registers sample so you can write s('voice_filename') in live-code"
                                >
                                    <Send className="h-3.5 w-3.5" />
                                    Send to Workspace
                                </button>

                                {/* Export WAV */}
                                <button
                                    onClick={exportAudio}
                                    disabled={isRenderingExport}
                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-white/[0.03] border border-white/10 hover:bg-white/[0.06] text-xs font-semibold rounded disabled:opacity-50 transition-all ml-auto"
                                >
                                    {isRenderingExport ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                    {isRenderingExport ? 'Rendering WAV...' : 'Export WAV'}
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Presets Grid */}
                    <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-3 shadow-[0_4px_12px_rgba(0,0,0,0.15)]">
                        <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Creative Presets</h3>
                        <div className="grid grid-cols-4 gap-2 max-md:grid-cols-2 max-sm:grid-cols-1">
                            {voicePresets.map((preset) => (
                                <button
                                    key={preset.id}
                                    onClick={() => choosePreset(preset.id)}
                                    className={`p-2.5 rounded border text-left flex flex-col gap-1 transition-all ${preset.id === selectedPresetId 
                                        ? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-200 shadow-md scale-[1.01]' 
                                        : 'border-white/5 bg-white/[0.015] hover:bg-white/[0.04] text-slate-300'
                                    }`}
                                >
                                    <span className="text-xs font-bold tracking-wide">{preset.label}</span>
                                    <span className="text-[9px] text-slate-500 leading-tight line-clamp-2">{preset.description}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            </div>

            {/* Bottom Row: Parameter Controls & Ambience Selector */}
            <div className="grid grid-cols-3 gap-5 max-xl:grid-cols-1">
                {/* Column 1 & 2: Real-time FX sliders */}
                <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-4 col-span-2 max-xl:col-span-1 shadow-[0_4px_12px_rgba(0,0,0,0.15)]">
                    <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Synthesis / FX Parameters</h3>
                    
                    <div className="grid grid-cols-2 gap-x-6 gap-y-4 max-sm:grid-cols-1">
                        {/* Pitch Slider */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Pitch Shift</span>
                                <span className="text-cyan-300 font-mono">{effects.pitch > 0 ? `+${effects.pitch}` : effects.pitch} st</span>
                            </div>
                            <input 
                                type="range" 
                                min="-12" 
                                max="12" 
                                step="1"
                                value={effects.pitch} 
                                onChange={(e) => handleSliderChange('pitch', parseInt(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Speed Slider */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Playback Speed</span>
                                <span className="text-cyan-300 font-mono">{effects.speed.toFixed(2)}x</span>
                            </div>
                            <input 
                                type="range" 
                                min="0.5" 
                                max="2.0" 
                                step="0.05"
                                value={effects.speed} 
                                onChange={(e) => handleSliderChange('speed', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* EQ: Low Cut */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">EQ Low Cut (HPF)</span>
                                <span className="text-cyan-300 font-mono">{effects.lowCut} Hz</span>
                            </div>
                            <input 
                                type="range" 
                                min="40" 
                                max="1000" 
                                step="10"
                                value={effects.lowCut} 
                                onChange={(e) => handleSliderChange('lowCut', parseInt(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* EQ: High Cut */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">EQ High Cut (LPF)</span>
                                <span className="text-cyan-300 font-mono">{effects.highCut} Hz</span>
                            </div>
                            <input 
                                type="range" 
                                min="2000" 
                                max="16000" 
                                step="100"
                                value={effects.highCut} 
                                onChange={(e) => handleSliderChange('highCut', parseInt(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Distortion */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Saturation / Drive</span>
                                <span className="text-cyan-300 font-mono">{Math.round(effects.distortion * 100)}%</span>
                            </div>
                            <input 
                                type="range" 
                                min="0" 
                                max="1.0" 
                                step="0.01"
                                value={effects.distortion} 
                                onChange={(e) => handleSliderChange('distortion', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Reverb */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Space (Reverb)</span>
                                <span className="text-cyan-300 font-mono">{Math.round(effects.reverb * 100)}%</span>
                            </div>
                            <input 
                                type="range" 
                                min="0" 
                                max="0.9" 
                                step="0.01"
                                value={effects.reverb} 
                                onChange={(e) => handleSliderChange('reverb', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Delay */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Echo (Delay)</span>
                                <span className="text-cyan-300 font-mono">{Math.round(effects.delay * 100)}%</span>
                            </div>
                            <input 
                                type="range" 
                                min="0" 
                                max="0.8" 
                                step="0.01"
                                value={effects.delay} 
                                onChange={(e) => handleSliderChange('delay', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Chorus */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Modulation (Chorus)</span>
                                <span className="text-cyan-300 font-mono">{Math.round(effects.chorus * 100)}%</span>
                            </div>
                            <input 
                                type="range" 
                                min="0" 
                                max="0.9" 
                                step="0.01"
                                value={effects.chorus} 
                                onChange={(e) => handleSliderChange('chorus', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Bitcrusher */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Digital Crush (Bitcrusher)</span>
                                <span className="text-cyan-300 font-mono">{Math.round(effects.bitcrusher * 100)}%</span>
                            </div>
                            <input 
                                type="range" 
                                min="0" 
                                max="0.95" 
                                step="0.01"
                                value={effects.bitcrusher} 
                                onChange={(e) => handleSliderChange('bitcrusher', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Gain volume */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Vocal Gain</span>
                                <span className="text-cyan-300 font-mono">{effects.gain.toFixed(2)}</span>
                            </div>
                            <input 
                                type="range" 
                                min="0.0" 
                                max="1.5" 
                                step="0.05"
                                value={effects.gain} 
                                onChange={(e) => handleSliderChange('gain', parseFloat(e.target.value))}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>
                    </div>
                </div>

                {/* Column 3: Ambient layer environment selection */}
                <div className="rounded-lg border border-white/[0.08] bg-[#161b22] p-4 flex flex-col gap-4 col-span-1 shadow-[0_4px_12px_rgba(0,0,0,0.15)]">
                    <h3 className="text-sm font-semibold tracking-wide text-cyan-200">Atmosphere Layer</h3>
                    {preparedAmbience && <button type="button" className="rounded border border-white/15 p-2 text-xs" onClick={() => {
                        voiceAmbienceManager.stop();
                        if (preparedAmbience.type !== 'none') voiceAmbienceManager.start(preparedAmbience.type, preparedAmbience.volume);
                        setAmbienceVol(preparedAmbience.volume);
                        setActiveAmbience(preparedAmbience.type);
                    }}>{preparedAmbience.type === 'none' ? 'Stop atmosphere' : `Audition prepared ${preparedAmbience.type} · ${Math.round(preparedAmbience.volume * 100)}%`}</button>}
                    
                    <div className="flex flex-col gap-4">
                        {/* Ambience Volume */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs font-medium">
                                <span className="text-slate-400">Atmosphere Volume</span>
                                <span className="text-cyan-300 font-mono">{Math.round(ambienceVol * 100)}%</span>
                            </div>
                            <input 
                                type="range" 
                                min="0" 
                                max="0.4" 
                                step="0.01"
                                value={ambienceVol} 
                                onChange={handleAmbienceVolChange}
                                className="w-full accent-cyan-400 bg-slate-800 rounded-lg cursor-pointer"
                            />
                        </div>

                        {/* Ambience buttons */}
                        <div className="flex flex-wrap gap-2">
                            {[
                                { id: 'rain', label: '🌧 Rain' },
                                { id: 'wind', label: '💨 Wind' },
                                { id: 'thunder', label: '⚡ Thunder' },
                                { id: 'cave', label: '🕳 Cave' },
                                { id: 'space_ambience', label: '🌌 Space' },
                                { id: 'electronic_hum', label: '🔌 Hum' },
                                { id: 'relay_clicks', label: '⌨ Clicks' },
                                { id: 'robotic_servo', label: '⚙ Servo' },
                                { id: 'glitch_particles', label: '👾 Glitch' },
                                { id: 'alarm', label: '🚨 Alarm' },
                                { id: 'siren', label: '📢 Siren' },
                            ].map((item) => (
                                <button
                                    key={item.id}
                                    onClick={() => toggleAmbience(item.id as AmbienceType)}
                                    className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${activeAmbience === item.id 
                                        ? 'bg-cyan-400/15 text-cyan-300 border-cyan-400/40' 
                                        : 'bg-white/[0.02] border-white/5 hover:bg-white/[0.05] text-slate-400'
                                    }`}
                                >
                                    {item.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
export default VoiceSynthesizer;

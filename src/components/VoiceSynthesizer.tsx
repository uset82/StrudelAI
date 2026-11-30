'use client';

import './instruments.css';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
    Mic, Play, Pause, Square, Download, Send,
    Trash2, RefreshCw, Volume2, Upload,
} from 'lucide-react';
import { VoiceClip, VoiceStyle, VoiceEffectSettings, AmbienceType } from '../lib/voice-synthesizer/types';
import { voicePresets } from '../lib/voice-synthesizer/presets';
import { ttsAdapter } from '../lib/voice-synthesizer/ttsAdapter';
import { checkVoiceSafety } from '../lib/voice-synthesizer/safety';
import { voiceAmbienceManager } from '../lib/voice-synthesizer/ambience';
import type { StudioVoiceAmbience } from '../lib/studio/voicePlan';
import {
    decodeVoiceClip,
    renderProcessedAudio,
    renderVoiceBuffer,
    downloadBlob,
    VOICE_FILE_LIMIT,
    VOICE_SECONDS_LIMIT,
} from '../lib/voice-synthesizer/audioExport';
import styles from './VoiceLab.module.css';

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

interface ClipVisualAnalysis {
    sampleRateHz: number;
    channels: number;
    overviewPeaks: number[];
    spectrogramCols: Uint8Array[];
    bins: number;
}

const OVERVIEW_BAR_COUNT = 140;
const FFT_SIZE = 256;
const SPECTRAL_BINS = 96;
const MAX_SPECTRAL_COLS = 180;

export function formatVoiceEdisonDuration(durationSec?: number): string {
    if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec < 0) {
        return '00:00.000';
    }
    const mins = Math.floor(durationSec / 60);
    const secs = durationSec % 60;
    return `${String(mins).padStart(2, '0')}:${secs.toFixed(3).padStart(6, '0')}`;
}

function computeOverviewPeaks(samples: Float32Array, bucketCount = OVERVIEW_BAR_COUNT): number[] {
    if (samples.length === 0) return Array.from({ length: bucketCount }, () => 0.04);
    const peaks: number[] = [];
    let globalMax = 1e-4;
    const step = Math.max(1, Math.floor(samples.length / bucketCount));

    for (let b = 0; b < bucketCount; b++) {
        const start = b * step;
        const end = Math.min(samples.length, start + step);
        let maxAbs = 0;
        for (let i = start; i < end; i++) {
            const v = Math.abs(samples[i]);
            if (v > maxAbs) maxAbs = v;
        }
        if (maxAbs > globalMax) globalMax = maxAbs;
        peaks.push(maxAbs);
    }

    return peaks.map((p) => Math.max(0.06, Math.min(1, p / globalMax)));
}

function radix2FftInPlace(real: Float64Array, imag: Float64Array): void {
    const n = real.length;
    let j = 0;
    for (let i = 0; i < n; i++) {
        if (i < j) {
            const tr = real[i];
            const ti = imag[i];
            real[i] = real[j];
            imag[i] = imag[j];
            real[j] = tr;
            imag[j] = ti;
        }
        let m = n >> 1;
        while (m >= 1 && j >= m) {
            j -= m;
            m >>= 1;
        }
        j += m;
    }

    for (let len = 2; len <= n; len <<= 1) {
        const half = len >> 1;
        const angle = (-2 * Math.PI) / len;
        const wStepR = Math.cos(angle);
        const wStepI = Math.sin(angle);
        for (let i = 0; i < n; i += len) {
            let wr = 1;
            let wi = 0;
            for (let k = 0; k < half; k++) {
                const evenIdx = i + k;
                const oddIdx = evenIdx + half;
                const tr = wr * real[oddIdx] - wi * imag[oddIdx];
                const ti = wr * imag[oddIdx] + wi * real[oddIdx];
                real[oddIdx] = real[evenIdx] - tr;
                imag[oddIdx] = imag[evenIdx] - ti;
                real[evenIdx] += tr;
                imag[evenIdx] += ti;
                const nextWr = wr * wStepR - wi * wStepI;
                wi = wr * wStepI + wi * wStepR;
                wr = nextWr;
            }
        }
    }
}

function computeSpectrogram(samples: Float32Array): { cols: Uint8Array[]; bins: number } {
    if (samples.length < FFT_SIZE) {
        return { cols: [], bins: SPECTRAL_BINS };
    }
    const colCount = Math.min(MAX_SPECTRAL_COLS, Math.max(24, Math.floor(samples.length / 128)));
    const hop = Math.max(1, Math.floor((samples.length - FFT_SIZE) / Math.max(1, colCount - 1)));
    const window = new Float64Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
        window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
    }

    const real = new Float64Array(FFT_SIZE);
    const imag = new Float64Array(FFT_SIZE);
    const cols: Uint8Array[] = [];

    for (let c = 0; c < colCount; c++) {
        const offset = Math.min(samples.length - FFT_SIZE, c * hop);
        for (let i = 0; i < FFT_SIZE; i++) {
            real[i] = samples[offset + i] * window[i];
            imag[i] = 0;
        }
        radix2FftInPlace(real, imag);

        const col = new Uint8Array(SPECTRAL_BINS);
        for (let b = 0; b < SPECTRAL_BINS; b++) {
            const re = real[b + 1];
            const im = imag[b + 1];
            const mag = Math.sqrt(re * re + im * im) / (FFT_SIZE * 0.5);
            const db = 20 * Math.log10(mag + 1e-6);
            const norm = Math.max(0, Math.min(1, (db + 72) / 72));
            col[b] = Math.round(norm * 255);
        }
        cols.push(col);
    }

    return { cols, bins: SPECTRAL_BINS };
}

function spectralColorCss(intensity: number): string {
    const t = intensity / 255;
    if (t < 0.25) {
        const k = t / 0.25;
        return `rgb(${Math.round(30 + k * 24)}, ${Math.round(41 + k * 45)}, ${Math.round(48 + k * 56)})`;
    }
    if (t < 0.58) {
        const k = (t - 0.25) / 0.33;
        return `rgb(${Math.round(54 + k * 92)}, ${Math.round(86 + k * 116)}, ${Math.round(104 + k * 16)})`;
    }
    if (t < 0.85) {
        const k = (t - 0.58) / 0.27;
        return `rgb(${Math.round(146 + k * 100)}, ${Math.round(202 - k * 19)}, ${Math.round(120 - k * 19)})`;
    }
    const k = (t - 0.85) / 0.15;
    return `rgb(${Math.round(246 + k * 9)}, ${Math.round(183 + k * 59)}, ${Math.round(101 + k * 113)})`;
}

export function VoiceSynthesizer({
    active,
    presetId: selectedPresetId,
    effects,
    preparedAmbience,
    onChoosePreset,
    onChangeEffect,
    textSuggestion,
    presetDrafts,
}: Props) {
    const [clips, setClips] = useState<VoiceClip[]>([]);
    const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
    const [displayMode, setDisplayMode] = useState<'waveform' | 'spectral'>('waveform');
    const [zoomLevel, setZoomLevel] = useState<1 | 2 | 4 | 8>(1);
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
    const waveContainerRef = useRef<HTMLDivElement | null>(null);
    const spectralCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const wavesurferRef = useRef<import('wavesurfer.js').default | null>(null);
    const clipAnalysisRef = useRef<Map<string, ClipVisualAnalysis>>(new Map());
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

    const selectedClip = clips.find((c) => c.id === selectedClipId) || null;
    const selectedAnalysis = selectedClip ? clipAnalysisRef.current.get(selectedClip.id) : undefined;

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
        const recorder = mediaRecorderRef.current;
        mediaRecorderRef.current = null;
        if (recorder) {
            recorder.ondataavailable = null;
            recorder.onstop = null;
            if (recorder.state !== 'inactive') recorder.stop();
        }
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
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
        const analyses = clipAnalysisRef.current;
        return () => {
            for (const url of urls) URL.revokeObjectURL(url);
            for (const url of samples.values()) URL.revokeObjectURL(url);
            urls.clear();
            samples.clear();
            analyses.clear();
        };
    }, []);

    useEffect(() => {
        if (!active || !selectedClip) {
            setPlayProgress(0);
            return;
        }
        let cancelled = false;
        let instance: import('wavesurfer.js').default | undefined;
        void import('wavesurfer.js')
            .then(({ default: WaveSurfer }) => {
                if (cancelled || !waveContainerRef.current) return;
                const ws = WaveSurfer.create({
                    container: waveContainerRef.current,
                    waveColor: '#9ec99e',
                    progressColor: '#f6b765',
                    cursorColor: '#edf0ed',
                    height: 204,
                    cursorWidth: 2,
                    normalize: true,
                });
                instance = ws;
                wavesurferRef.current = ws;
                ws.on('finish', () => {
                    setIsPlayingClean(false);
                    setPlayProgress(0);
                });
                ws.on('timeupdate', (currentTime: number) => {
                    const dur = ws.getDuration();
                    if (dur > 0) setPlayProgress(Math.min(1, Math.max(0, currentTime / dur)));
                });
                return ws.load(selectedClip.url);
            })
            .catch(() => {
                if (!cancelled) setErrorMsg('Unable to display this clip’s waveform.');
            });
        return () => {
            cancelled = true;
            if (wavesurferRef.current === instance) wavesurferRef.current = null;
            instance?.destroy();
            releasePreview();
            setIsPlayingClean(false);
            setIsPlayingProcessed(false);
        };
    }, [active, releasePreview, selectedClip]);

    // Apply zoom level to WaveSurfer when loaded
    useEffect(() => {
        const ws = wavesurferRef.current;
        if (!ws || !selectedClip) return;
        try {
            ws.zoom(zoomLevel === 1 ? 0 : zoomLevel * 45);
        } catch {
            // WaveSurfer may still be decoding; safe no-op
        }
    }, [zoomLevel, selectedClip]);

    // Paint Spectral STFT canvas when in 'spectral' display mode
    useEffect(() => {
        if (displayMode !== 'spectral' || !spectralCanvasRef.current) return;
        const canvas = spectralCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const width = 720;
        const height = 210;
        canvas.width = width;
        canvas.height = height;

        ctx.fillStyle = '#263138';
        ctx.fillRect(0, 0, width, height);

        const cols = selectedAnalysis?.spectrogramCols;
        const bins = selectedAnalysis?.bins ?? SPECTRAL_BINS;
        if (!cols || cols.length === 0) {
            ctx.strokeStyle = 'rgba(202, 209, 209, 0.14)';
            for (let y = 1; y < 4; y++) {
                ctx.beginPath();
                ctx.moveTo(0, (height * y) / 4);
                ctx.lineTo(width, (height * y) / 4);
                ctx.stroke();
            }
            return;
        }

        const colW = width / cols.length;
        const binH = height / bins;
        for (let x = 0; x < cols.length; x++) {
            const col = cols[x];
            const px = Math.floor(x * colW);
            const pw = Math.max(1, Math.ceil(colW));
            for (let b = 0; b < bins; b++) {
                const val = col[b];
                if (val <= 6) continue;
                ctx.fillStyle = spectralColorCss(val);
                const py = Math.floor(height - (b + 1) * binH);
                ctx.fillRect(px, py, pw, Math.max(1, Math.ceil(binH)));
            }
        }
    }, [displayMode, selectedAnalysis, selectedClipId]);

    const showSuccess = (msg: string) => {
        setSuccessMsg(msg);
        if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
        noticeTimer.current = window.setTimeout(() => setSuccessMsg(null), 4000);
    };

    const addLocalClip = async (
        blob: Blob,
        source: 'recorded' | 'imported',
        name: string,
        generation: number,
    ) => {
        const selection = ++fileGeneration.current;
        try {
            const audio = await decodeVoiceClip(blob);
            if (generation !== viewGeneration.current || selection !== fileGeneration.current) return;
            if (clipUrls.current.size >= 12) {
                setErrorMsg('Remove a clip before importing more than 12.');
                return;
            }
            const pcm = audio.getChannelData(0);
            const overviewPeaks = computeOverviewPeaks(pcm);
            const { cols: spectrogramCols, bins } = computeSpectrogram(pcm);

            const url = URL.createObjectURL(blob);
            clipUrls.current.add(url);
            const id = crypto.randomUUID();
            clipAnalysisRef.current.set(id, {
                sampleRateHz: audio.sampleRate,
                channels: audio.numberOfChannels,
                overviewPeaks,
                spectrogramCols,
                bins,
            });

            const clip: VoiceClip = {
                id,
                name,
                source,
                blob,
                url,
                duration: audio.duration,
                createdAt: Date.now(),
            };
            setClips((previous) => [clip, ...previous]);
            setSelectedClipId(clip.id);
            showSuccess(source === 'imported' ? 'Audio imported locally.' : 'Voice clip recorded locally.');
        } catch (error) {
            if (generation !== viewGeneration.current || selection !== fileGeneration.current) return;
            setErrorMsg(
                error instanceof DOMException
                    ? 'Could not decode audio. Import a mono or stereo WAV or MP3.'
                    : error instanceof Error
                      ? error.message
                      : 'Could not import this audio.',
            );
        }
    };

    // ── Microphone Recording (Strictly Explicit Gesture Only) ────────────────
    const startRecording = async () => {
        if (isRequestingMic || mediaRecorderRef.current) return;
        const generation = viewGeneration.current;
        setErrorMsg(null);
        setIsRequestingMic(true);
        audioChunksRef.current = [];
        setRecordingTime(0);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (generation !== viewGeneration.current) {
                stream.getTracks().forEach((track) => track.stop());
                return;
            }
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
                if (size > VOICE_FILE_LIMIT) {
                    setErrorMsg('Recording exceeded 12 MiB. Record a shorter clip.');
                    return;
                }
                void addLocalClip(audioBlob, 'recorded', `recorded_voice_${clips.length + 1}`, generation);
            };

            mediaRecorderRef.current = recorder;
            recorder.start(250);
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

    const deleteClip = (id: string) => {
        const target = clips.find((c) => c.id === id);
        if (target) {
            URL.revokeObjectURL(target.url);
            clipUrls.current.delete(target.url);
        }
        clipAnalysisRef.current.delete(id);

        const remaining = clips.filter((c) => c.id !== id);
        setClips(remaining);

        if (selectedClipId === id) {
            setSelectedClipId(remaining.length > 0 ? remaining[0].id : null);
        }
    };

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

    const sendToWorkspace = async () => {
        if (!selectedClip?.blob || exportBusy.current) return;
        const name = `voice_${selectedClip.name.slice(0, 48)}_${selectedClip.id.slice(0, 8)}`;
        if (!registered.current.has(name) && registered.current.size >= 12) {
            setErrorMsg('This page already has 12 Voice Lab samples.');
            return;
        }
        const generation = viewGeneration.current;
        exportBusy.current = true;
        setIsRenderingExport(true);
        setErrorMsg(null);

        try {
            const [{ registerSound, onTriggerSample }, wav] = await Promise.all([
                import('superdough'),
                renderProcessedAudio(selectedClip.blob, effects),
            ]);
            if (generation !== viewGeneration.current) return;
            const url = URL.createObjectURL(wav);
            const bank = [url];
            try {
                registerSound(
                    name,
                    (time: number, value: Record<string, unknown>, onended: () => void) =>
                        onTriggerSample(time, value, onended, bank, (key: string) => key),
                    { type: 'sample', samples: bank, tag: 'Voice Lab (local)' },
                );
            } catch (error) {
                URL.revokeObjectURL(url);
                throw error;
            }
            const prior = registered.current.get(name);
            if (prior) URL.revokeObjectURL(prior);
            registered.current.set(name, url);
            showSuccess(`Registered s("${name}") for this session. No audio started.`);
        } catch {
            if (generation === viewGeneration.current) {
                setErrorMsg('Could not register this local clip as a Studio sample.');
            }
        } finally {
            if (generation === viewGeneration.current) {
                exportBusy.current = false;
                setIsRenderingExport(false);
            }
        }
    };

    const handleMinimapSeek = (event: React.MouseEvent<HTMLDivElement>) => {
        if (!wavesurferRef.current || !selectedClip) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        wavesurferRef.current.seekTo(ratio);
        setPlayProgress(ratio);
    };

    const overviewBars =
        selectedAnalysis?.overviewPeaks ??
        Array.from({ length: OVERVIEW_BAR_COUNT }, (_, idx) => (idx % 8 === 0 ? 0.14 : 0.06));
    const windowWidthPct = Math.max(12.5, 100 / zoomLevel);
    const windowLeftPct = Math.min(
        100 - windowWidthPct,
        Math.max(0, playProgress * 100 - windowWidthPct * 0.5),
    );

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

            {/* ── Edison Sample Editor Frame (≥60% Height) ── */}
            <section className={styles.edisonFrame} aria-label="Voice Lab Edison sample editor">
                <header className={styles.edisonHeader} role="group" aria-label="Edison clip info">
                    <div className={styles.edisonTitleGroup}>
                        <span className={styles.edisonBadge}>EDISON</span>
                        <h2 className={styles.edisonClipTitle}>
                            {selectedClip ? selectedClip.name : 'Voice Lab'}
                        </h2>
                    </div>

                    <div className={styles.edisonMetaPills}>
                        <span className={styles.edisonMetaPill}>
                            {selectedAnalysis?.sampleRateHz ?? 48000} Hz
                        </span>
                        <span className={styles.edisonMetaPill}>
                            {selectedAnalysis?.channels === 2 ? 'Stereo' : 'Mono'}
                        </span>
                        <span className={styles.edisonMetaPill}>
                            {clips.length} {clips.length === 1 ? 'clip' : 'clips'}
                        </span>
                    </div>

                    <span className={styles.edisonDuration}>
                        {formatVoiceEdisonDuration(selectedClip?.duration)}
                    </span>

                    <div className={styles.modeSegment} role="group" aria-label="Sample display mode">
                        <button
                            type="button"
                            aria-pressed={displayMode === 'waveform'}
                            onClick={() => setDisplayMode('waveform')}
                        >
                            Waveform
                        </button>
                        <button
                            type="button"
                            aria-pressed={displayMode === 'spectral'}
                            onClick={() => setDisplayMode('spectral')}
                        >
                            Spectral
                        </button>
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
                                            {clip.duration.toFixed(1)}s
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
                                onClick={sendToWorkspace}
                                disabled={isRenderingExport}
                                className={styles.btnSecondaryAction}
                                title="Registers sample so you can write s('voice_filename') in live-code"
                            >
                                <Send size={13} />
                                Send to Workspace
                            </button>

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

                {/* Dominant Recessed #263138 Sample Display (Waveform / Spectral FFT) */}
                <div className={styles.viewportWell}>
                    <div className={styles.zeroCrossLine} aria-hidden="true" />
                    <div
                        ref={waveContainerRef}
                        className={styles.waveLayer}
                        hidden={displayMode !== 'waveform'}
                    />
                    <div className={styles.spectralWrap} hidden={displayMode !== 'spectral'}>
                        <canvas
                            ref={spectralCanvasRef}
                            className={styles.spectralCanvas}
                            aria-label="Spectral frequency view"
                        />
                        <div className={styles.spectralAxis} aria-hidden="true">
                            <span>18 kHz</span>
                            <span>9 kHz</span>
                            <span>4 kHz</span>
                            <span>1 kHz</span>
                            <span>100 Hz</span>
                        </div>
                    </div>
                    {!selectedClip && (
                        <span className={styles.emptyPrompt}>
                            Record or import audio to view its waveform.
                        </span>
                    )}
                </div>

                {/* Bottom Edison Overview Minimap & Zoom Strip */}
                <div className={styles.overviewBar}>
                    <div
                        className={styles.minimapTrack}
                        role="slider"
                        tabIndex={0}
                        aria-label="Waveform overview position"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(playProgress * 100)}
                        onClick={handleMinimapSeek}
                    >
                        {overviewBars.map((peak, index) => (
                            <span
                                key={index}
                                className={styles.minimapBar}
                                style={{ height: `${Math.round(peak * 100)}%` }}
                            />
                        ))}
                        {selectedClip && (
                            <>
                                <span
                                    className={styles.minimapWindow}
                                    style={{
                                        left: `${windowLeftPct.toFixed(1)}%`,
                                        width: `${windowWidthPct.toFixed(1)}%`,
                                    }}
                                />
                                <span
                                    className={styles.minimapPlayhead}
                                    style={{ left: `${(playProgress * 100).toFixed(2)}%` }}
                                />
                            </>
                        )}
                    </div>

                    <div className={styles.zoomControls} role="group" aria-label="Waveform zoom">
                        <span>ZOOM</span>
                        {([1, 2, 4, 8] as const).map((factor) => (
                            <button
                                key={factor}
                                type="button"
                                aria-pressed={zoomLevel === factor}
                                onClick={() => setZoomLevel(factor)}
                            >
                                {factor}×
                            </button>
                        ))}
                    </div>
                </div>
            </section>

            {/* ── Lower Grouped Controls Dock: Voice Presets & TTS | DSP Rack | Ambience & Drafts ── */}
            <div className={styles.lowerDock}>
                <div className={styles.dockColumn}>
                    <div className={styles.panelCard}>
                        <div className={styles.panelHeader}>
                            <h3>Voice Preset</h3>
                        </div>
                        <div className={styles.presetRow}>
                            <label htmlFor="voice-preset">Voice preset</label>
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
                    </div>

                    <div className={styles.panelCard}>
                        <div className={styles.panelHeader}>
                            <h3>Speech Preview</h3>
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
                        <h3>Effect Controls</h3>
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
                </div>

                {/* Column 3: Atmosphere & Preset Drafts */}
                <div className={styles.dockColumn}>
                    <div className={styles.panelCard}>
                        <div className={styles.panelHeader}>
                            <h3>Ambience</h3>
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

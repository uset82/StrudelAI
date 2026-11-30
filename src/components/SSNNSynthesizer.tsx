'use client';

import './instruments.css';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { SSNNState, SSNNPreset, SSNNEngineType } from '../types/ssnn';
import { SSNNEngine, SSNN_LAYERS, SSNN_NEURONS_PER_LAYER, createDefaultSSNNState } from '../lib/ssnn/engine';
import { SSNNSynthManager } from '../lib/ssnn/dsp';
import { SSNNAudioAnalyser } from '../lib/ssnn/fft';
import { loadAllPresets, savePreset } from '../lib/ssnn/presets';
import { sanitizeIncomingSsnnConfig } from '../lib/ssnn/safeConfig';
import { CircuitBoard, Save, FileAudio, RefreshCw, Square, Play, VolumeX } from 'lucide-react';

interface SSNNSynthesizerProps {
    sessionBpm: number;
    isPlaying: boolean;
    workstationAnalyser?: AnalyserNode | null;
    ssnnState?: SSNNState;
    onStateChange?: (state: Partial<SSNNState>) => void;
    presetDrafts?: React.ReactNode;
}

export function SSNNSynthesizer({ sessionBpm, isPlaying, workstationAnalyser, ssnnState, onStateChange, presetDrafts }: SSNNSynthesizerProps) {
    // 1. Core Synthesis State
    const [presets, setPresets] = useState<SSNNPreset[]>([]);
    const [state, setState] = useState<SSNNState>(() => ({
        ...(ssnnState ?? createDefaultSSNNState()), isEnabled: false, specListen: false,
    }));


    const [activeEngineConfig, setActiveEngineConfig] = useState<SSNNEngineType>('pulse');
    const [infoText, setInfoText] = useState<string>('Ready');
    const [isSsnnAudioReady, setIsSsnnAudioReady] = useState(false);
    const [workstationListen, setWorkstationListen] = useState(false);
    const [micNotice, setMicNotice] = useState('');
    const currentWorkstationAnalyser = workstationListen && isPlaying ? workstationAnalyser : null;

    // Audio & Neural Engine References
    const engineRef = useRef<SSNNEngine | null>(null);
    const workerRef = useRef<Worker | null>(null);
    const synthRef = useRef<SSNNSynthManager | null>(null);
    const analyserRef = useRef<SSNNAudioAnalyser | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const runGenerationRef = useRef(0);
    const microphoneSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const recorderNodeRef = useRef<ScriptProcessorNode | null>(null);
    const silentMicSinkRef = useRef<GainNode | null>(null);
    const mainOutputGainRef = useRef<GainNode | null>(null);
    const animationFrameRef = useRef<number | null>(null);
    const simulationTimerRef = useRef<number | null>(null);
    const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const spikeCountRef = useRef<HTMLSpanElement | null>(null);
    const neuralInputRef = useRef<HTMLSpanElement | null>(null);
    const neuralInputLabelRef = useRef('OFF');
    const feedbackRecorderRef = useRef<ScriptProcessorNode | null>(null);
    const learningFrameCounterRef = useRef<number>(0);
    const lastAudioTriggerRef = useRef<number>(0);
    const fallbackNeuronCursorRef = useRef<number>(0);
    const stateRef = useRef<SSNNState>(state);

    const disconnectMicrophone = useCallback(() => {
        const microphoneSource = microphoneSourceRef.current;
        if (microphoneSource) {
            try { microphoneSource.disconnect(); } catch {}
            microphoneSource.mediaStream.getTracks().forEach((track) => track.stop());
            microphoneSourceRef.current = null;
        }
        if (recorderNodeRef.current) {
            recorderNodeRef.current.onaudioprocess = null;
            try { recorderNodeRef.current.disconnect(); } catch {}
            recorderNodeRef.current = null;
        }
        if (silentMicSinkRef.current) {
            try { silentMicSinkRef.current.disconnect(); } catch {}
            silentMicSinkRef.current = null;
        }
        analyserRef.current?.cleanup();
    }, []);

    const stopLoops = useCallback(() => {
        if (animationFrameRef.current !== null) {
            cancelAnimationFrame(animationFrameRef.current);
            animationFrameRef.current = null;
        }
        if (simulationTimerRef.current !== null) {
            window.clearInterval(simulationTimerRef.current);
            simulationTimerRef.current = null;
        }
        const worker = workerRef.current;
        workerRef.current = null;
        if (worker) {
            worker.onmessage = null;
            try { worker.postMessage({ type: 'STOP' }); }
            catch { /* A failed worker may already have closed its message port. */ }
            worker.terminate();
        }
    }, []);

    const releaseAudio = useCallback(() => {
        runGenerationRef.current += 1;
        stopLoops();
        disconnectMicrophone();
        if (feedbackRecorderRef.current) {
            feedbackRecorderRef.current.onaudioprocess = null;
            try { feedbackRecorderRef.current.disconnect(); } catch {}
            feedbackRecorderRef.current = null;
        }
        if (mainOutputGainRef.current) {
            try { mainOutputGainRef.current.disconnect(); } catch {}
            mainOutputGainRef.current = null;
        }
        const context = audioContextRef.current;
        audioContextRef.current = null;
        if (context && context.state !== 'closed') void context.close().catch(() => {});
        engineRef.current = null;
        synthRef.current = null;
        analyserRef.current = null;
        if (spikeCountRef.current) spikeCountRef.current.textContent = '0';
    }, [disconnectMicrophone, stopLoops]);

    const setNeuralInputLabel = (label: string) => {
        if (neuralInputLabelRef.current === label) return;
        neuralInputLabelRef.current = label;
        if (neuralInputRef.current) neuralInputRef.current.textContent = label;
    };
    const syncLiveState = useCallback((nextState: SSNNState) => {
        stateRef.current = nextState;
        if (engineRef.current) engineRef.current.updateState(nextState);
        if (synthRef.current) synthRef.current.updateState(nextState);
        workerRef.current?.postMessage({ type: 'UPDATE_STATE', data: { state: nextState } });

        if (mainOutputGainRef.current) {
            const now = audioContextRef.current?.currentTime || 0;
            mainOutputGainRef.current.gain.cancelScheduledValues(now);
            mainOutputGainRef.current.gain.setTargetAtTime(nextState.isEnabled ? nextState.mgain : 0, now, 0.025);
        }
    }, []);

    const commitState = useCallback((nextState: SSNNState) => {
        syncLiveState(nextState);
        setState(nextState);
        onStateChange?.(nextState);
    }, [onStateChange, syncLiveState]);

    // Synchronize parent SSNN state updates (such as AI commands)
    useEffect(() => {
        if (!ssnnState) return;
        const next = {
            ...stateRef.current,
            ...ssnnState,
            // Parent state can stop the instrument. Only local gestures can start it or enable the mic.
            isEnabled: stateRef.current.isEnabled && ssnnState.isEnabled,
            specListen: stateRef.current.specListen && ssnnState.specListen,
        };
        syncLiveState(next);
        setState(next);
    }, [ssnnState, syncLiveState]);

    // Load presets on mount
    useEffect(() => {
        const loaded = loadAllPresets();
        setPresets(loaded);
    }, []);

    // 2. Initialize Audio Context and DSP Manager
    const initializeAudio = useCallback(async () => {
        if (audioContextRef.current) return;
        const liveState = stateRef.current;
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        audioContextRef.current = ctx;

        const output = ctx.createGain();
        output.gain.value = 0;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -12;
        limiter.knee.value = 18;
        limiter.ratio.value = 8;
        limiter.attack.value = 0.004;
        limiter.release.value = 0.18;
        output.connect(limiter);
        limiter.connect(ctx.destination);
        mainOutputGainRef.current = output;

        engineRef.current = new SSNNEngine(liveState);
        synthRef.current = new SSNNSynthManager(ctx, output, liveState);
        analyserRef.current = new SSNNAudioAnalyser();

        // Feed the granular/tape buffer without sending a second copy to the speakers.
        const feedbackRecorder = ctx.createScriptProcessor(2048, 1, 1);
        feedbackRecorderRef.current = feedbackRecorder;
        feedbackRecorder.onaudioprocess = (event) => {
            if (!engineRef.current?.getState().specListen) synthRef.current?.writeToRecordBuffer(event.inputBuffer.getChannelData(0));
        };
        output.connect(feedbackRecorder);
        const silentRecorderSink = ctx.createGain();
        silentRecorderSink.gain.value = 0;
        feedbackRecorder.connect(silentRecorderSink);
        silentRecorderSink.connect(ctx.destination);
        if (ctx.state === 'suspended') await ctx.resume();
        if (audioContextRef.current !== ctx || !stateRef.current.isEnabled) return;
        if (ctx.state !== 'running') throw new Error('SSNN audio context did not start.');
        setIsSsnnAudioReady(true);
    }, []);

    // The global Stop action releases the same graph as the SSNN button.
    useEffect(() => {
        if (!state.isEnabled) {
            releaseAudio();
            setIsSsnnAudioReady(false);
            setWorkstationListen(false);
        }
    }, [releaseAudio, state.isEnabled]);
    useEffect(() => { if (!isPlaying) setWorkstationListen(false); }, [isPlaying]);

    // Cleanup audio context on unmount
    useEffect(() => releaseAudio, [releaseAudio]);

    // 3. Run the LIF matrix in a Worker and keep rendering/audio scheduling on
    // lightweight UI-side loops. The Worker is the real neural source; the
    // /api/agent endpoint only changes its typed state.
    useEffect(() => {
        if (!state.isEnabled || !isSsnnAudioReady || !engineRef.current || !synthRef.current) {
            stopLoops();
            setNeuralInputLabel(state.isEnabled ? 'INITIALIZING' : 'OFF');
            drawGridCanvas();
            drawWaveformCanvas();
            return;
        }

        const scheduleSpikes = (spikesThisFrame: number[], visualSpikes?: Float32Array | number[]) => {
            const engine = engineRef.current;
            const synth = synthRef.current;
            if (!engine || !synth) return;

            const liveState = engine.getState();
            if (visualSpikes) {
                engine.visualSpikes.set(visualSpikes);
            }

            const spikesByLayer: { [key: number]: number[] } = {};
            spikesThisFrame.forEach(idx => {
                const layer = Math.floor(idx / SSNN_NEURONS_PER_LAYER);
                const route = liveState.columns[layer % 4];
                if (!route || route.gain <= 0.001 || !liveState.activeEngines.includes(route.activeEngine)) return;
                if (!spikesByLayer[layer]) spikesByLayer[layer] = [];
                spikesByLayer[layer].push(idx);
            });

            const selectedSpikes: number[] = [];
            const layers = Object.keys(spikesByLayer).map(Number);
            
            const maxVoicesPerTick = 3;
            let added = true;
            while (selectedSpikes.length < maxVoicesPerTick && added) {
                added = false;
                for (const layer of layers) {
                    if (spikesByLayer[layer].length > 0 && selectedSpikes.length < maxVoicesPerTick) {
                        const list = spikesByLayer[layer];
                        selectedSpikes.push(list.shift() as number);
                        added = true;
                    }
                }
            }

            const audioNow = audioContextRef.current?.currentTime ?? 0;
            if (selectedSpikes.length === 0 && audioNow - lastAudioTriggerRef.current >= 0.12) {
                const activeColumnIndexes = liveState.columns
                    .map((column, index) => ({ column, index }))
                    .filter(({ column }) => column.gain > 0.001 && liveState.activeEngines.includes(column.activeEngine))
                    .map(({ index }) => index);
                if (activeColumnIndexes.length > 0) {
                    const cursor = fallbackNeuronCursorRef.current++;
                    const layerModulo = activeColumnIndexes[cursor % activeColumnIndexes.length];
                    const layer = layerModulo + 4 * (Math.floor(cursor / activeColumnIndexes.length) % 8);
                    selectedSpikes.push(layer * SSNN_NEURONS_PER_LAYER + (cursor % SSNN_NEURONS_PER_LAYER));
                }
            }

            selectedSpikes.forEach((neuronIdx, index) => {
                const scheduled = audioNow + 0.035 + index * 0.006;
                if (synth.triggerSpike(neuronIdx, 0.72, sessionBpm, scheduled)) {
                    lastAudioTriggerRef.current = scheduled;
                }
            });

            if (spikeCountRef.current) {
                spikeCountRef.current.textContent = String(spikesThisFrame.length);
            }
        };

        const readNeuralInput = () => {
            const engine = engineRef.current;
            const analyser = analyserRef.current;
            if (!engine || !analyser) return undefined;

            const liveState = engine.getState();
            let spectrum: Float32Array | undefined;
            let source = 'AUTONOMOUS';

            if (liveState.specListen && analyser.getAnalyserNode()) {
                spectrum = analyser.analyze();
                source = 'MIC FFT';
            } else if (currentWorkstationAnalyser) {
                spectrum = analyser.analyzeNode(currentWorkstationAnalyser);
                source = 'WORKSTATION FFT';
            }

            if (!spectrum) {
                setNeuralInputLabel(source);
                return undefined;
            }

            const meanEnergy = spectrum.reduce((sum, value) => sum + value, 0) / spectrum.length;
            if (meanEnergy < 0.002) {
                setNeuralInputLabel(`${source} IDLE`);
                return undefined;
            }

            setNeuralInputLabel(source);
            return spectrum;
        };

        const sendWorkerInput = () => {
            const spectrum = readNeuralInput();
            learningFrameCounterRef.current = (learningFrameCounterRef.current + 1) % 3;
            workerRef.current?.postMessage({
                type: 'SET_INPUT',
                data: {
                    spectrum: spectrum ? spectrum.slice() : undefined,
                    learn: Boolean(spectrum && learningFrameCounterRef.current === 0),
                },
            });
        };

        let usingWorker = false;
        try {
            const worker = new Worker(new URL('../lib/ssnn/ssnn.worker.ts', import.meta.url), { type: 'module' });
            workerRef.current = worker;
            worker.onmessage = (event: MessageEvent) => {
                const message = event.data as { type?: string; spikes?: number[]; visualSpikes?: Float32Array | number[] };
                if (message.type === 'TICK' && message.spikes) {
                    scheduleSpikes(message.spikes, message.visualSpikes);
                }
            };
            worker.postMessage({ type: 'INIT', data: { state: engineRef.current.getState() } });
            sendWorkerInput();
            worker.postMessage({ type: 'START' });
            simulationTimerRef.current = window.setInterval(sendWorkerInput, 80);
            usingWorker = true;
        } catch (error) {
            workerRef.current?.terminate();
            workerRef.current = null;
            console.warn('[SSNNSynthesizer] Worker unavailable, using main-thread LIF fallback:', error);
        }

        if (!usingWorker) {
            const runFallbackSimulation = () => {
                const engine = engineRef.current;
                if (!engine) return;
                const spectrum = readNeuralInput();
                const steps = Math.max(1, Math.min(8, Math.round(engine.getState().updateRate)));
                const spikes: number[] = [];
                for (let step = 0; step < steps; step++) spikes.push(...engine.step(spectrum));
                learningFrameCounterRef.current = (learningFrameCounterRef.current + 1) % 3;
                if (spectrum && learningFrameCounterRef.current === 0) engine.learnFromFFT(spectrum);
                scheduleSpikes(spikes, engine.visualSpikes);
            };
            runFallbackSimulation();
            simulationTimerRef.current = window.setInterval(runFallbackSimulation, 40);
        }

        let lastPaint = 0;
        const renderLoop = (timestamp: number) => {
            if (timestamp - lastPaint >= 33) {
                lastPaint = timestamp;
                drawWaveformCanvas();
                drawGridCanvas();
            }
            animationFrameRef.current = requestAnimationFrame(renderLoop);
        };

        animationFrameRef.current = requestAnimationFrame(renderLoop);

        return stopLoops;
    }, [currentWorkstationAnalyser, isSsnnAudioReady, state.isEnabled, state.specListen, state.updateRate, sessionBpm, stopLoops]);
    // Handle micro/audio source connection on SpecListen toggles
    useEffect(() => {
        let cancelled = false;
        const toggleMicInput = async () => {
            if (!state.isEnabled || !state.specListen || !isSsnnAudioReady || !audioContextRef.current || !analyserRef.current) {
                disconnectMicrophone();
                return;
            }

            let stream: MediaStream | undefined;
            try {
                stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
                if (cancelled || !stateRef.current.isEnabled || !stateRef.current.specListen) {
                    stream.getTracks().forEach((track) => track.stop());
                    return;
                }
                const ctx = audioContextRef.current;
                if (!ctx || !analyserRef.current) {
                    stream.getTracks().forEach((track) => track.stop());
                    return;
                }
                const source = ctx.createMediaStreamSource(stream);
                microphoneSourceRef.current = source;
                analyserRef.current.setup(ctx, source);

                // Set up script recorder node to populate granular/tape loop buffers in real-time
                const recorderNode = ctx.createScriptProcessor(2048, 1, 1);
                recorderNodeRef.current = recorderNode;
                recorderNode.onaudioprocess = (e) => {
                    const inputData = e.inputBuffer.getChannelData(0);
                    if (synthRef.current) {
                        synthRef.current.writeToRecordBuffer(inputData);
                    }
                };
                source.connect(recorderNode);
                const silentMicSink = ctx.createGain();
                silentMicSinkRef.current = silentMicSink;
                silentMicSink.gain.value = 0;
                recorderNode.connect(silentMicSink);
                silentMicSink.connect(ctx.destination);

                console.log('[SSNNSynthesizer] Microphone source connected for FFT learning & recording.');
            } catch (e) {
                stream?.getTracks().forEach((track) => track.stop());
                if (cancelled) return;
                disconnectMicrophone();
                console.warn('[SSNNSynthesizer] Microphone access denied or unavailable:', e);
                commitState({ ...stateRef.current, specListen: false });
                setMicNotice('Microphone unavailable. SSNN remains autonomous.');
            }
        };

        void toggleMicInput();
        return () => {
            cancelled = true;
            disconnectMicrophone();
        };
    }, [commitState, disconnectMicrophone, isSsnnAudioReady, state.isEnabled, state.specListen]);

    // Sync parameters to engine & synth refs
    useEffect(() => {
        syncLiveState(state);
    }, [state, syncLiveState, isSsnnAudioReady]);

    // 4. Waveform Canvas Drawer
    const drawWaveformCanvas = () => {
        const canvas = waveCanvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const w = canvas.width;
        const h = canvas.height;
        ctx.fillStyle = '#263138';
        ctx.fillRect(0, 0, w, h);

        const synth = synthRef.current;
        const engine = engineRef.current;
        if (!synth || !engine) return;

        const buffer = synth.getRecordBuffer();
        if (!buffer) return;

        const data = buffer.getChannelData(0);
        const bufferLen = data.length;
        const liveState = engine.getState();

        // Render 32 layers of horizontal offset slices
        const rowHeight = h / SSNN_LAYERS;
        
        ctx.lineWidth = 1.0;
        
        for (let layer = 0; layer < SSNN_LAYERS; layer++) {
            const y = layer * rowHeight + rowHeight / 2.0;

            // Offset of layer
            const offsetPercent = layer / SSNN_LAYERS;
            const startIdx = Math.floor(offsetPercent * (bufferLen - 500));

            // Draw layer grid line
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();

            // Draw visual waveforms slice
            ctx.beginPath();
            ctx.strokeStyle = liveState.activeEngines.includes('granular') || liveState.activeEngines.includes('tape')
                ? 'rgba(197, 165, 124, 0.85)'
                : 'rgba(148, 179, 183, 0.8)';

            for (let i = 0; i < w; i++) {
                const sampleIdx = startIdx + Math.floor((i / w) * 500);
                const sampleVal = data[sampleIdx] || 0.0;
                const offset = sampleVal * (rowHeight * 1.5);
                
                if (i === 0) {
                    ctx.moveTo(i, y + offset);
                } else {
                    ctx.lineTo(i, y + offset);
                }
            }
            ctx.stroke();

        }
    };

    // Draw SNN activity directly on canvas at a capped visual frame rate.
    const drawGridCanvas = () => {
        const canvas = gridCanvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const w = canvas.width;
        const h = canvas.height;

        ctx.fillStyle = '#263138';
        ctx.fillRect(0, 0, w, h);

        const engine = engineRef.current;
        const spikes = engine?.getState().spikeVis ? engine.visualSpikes : null;
        const layerWidth = w / SSNN_LAYERS;
        const cellHeight = h / SSNN_NEURONS_PER_LAYER;
        for (let layer = 0; layer < SSNN_LAYERS; layer++) {
            for (let neuron = 0; neuron < SSNN_NEURONS_PER_LAYER; neuron++) {
                const strength = spikes?.[layer * SSNN_NEURONS_PER_LAYER + neuron] ?? 0;
                ctx.fillStyle = strength > 0.05
                    ? `rgba(191, 215, 135, ${0.3 + strength * 0.7})`
                    : (layer % 4 === 0 ? '#46545b' : '#35424a');
                ctx.fillRect(layer * layerWidth + 1, neuron * cellHeight + 1, layerWidth - 2, cellHeight - 2);
            }
        }
    };

    const stopSsnn = useCallback(() => {
        const next = { ...stateRef.current, isEnabled: false, specListen: false };
        commitState(next);
        releaseAudio();
        setIsSsnnAudioReady(false);
        setWorkstationListen(false);
        setInfoText('SSNN stopped');
    }, [commitState, releaseAudio]);

    const toggleSsnnRun = async () => {
        if (stateRef.current.isEnabled) {
            stopSsnn();
        } else {
            const next = { ...stateRef.current, isEnabled: true };
            commitState(next);
            const generation = ++runGenerationRef.current;
            try {
                await initializeAudio();
            } catch {
                if (runGenerationRef.current !== generation || !stateRef.current.isEnabled) return;
                stopSsnn();
                setInfoText('Could not start SSNN audio. Select Run SSNN to retry.');
                return;
            }
            if (runGenerationRef.current === generation && stateRef.current.isEnabled && audioContextRef.current) setInfoText('SSNN running');
        }
    };

    // 5. Preset operations
    const applyPreset = (preset: SSNNPreset) => {
        const next = {
            ...createDefaultSSNNState(),
            ...sanitizeIncomingSsnnConfig(preset.state),
            // Presets change the sound configuration, not the user's current
            // decision to run SSNN.
            isEnabled: stateRef.current.isEnabled,
            specListen: stateRef.current.specListen,
            activePreset: preset.id,
            presetName: preset.name
        };
        commitState(next);
        setInfoText(`Loaded Preset ${preset.id}: ${preset.name}`);
    };

    const handleSavePreset = () => {
        const customName = state.presetName.trim() || `SSNN_preset_${state.activePreset}`;
        const newPreset: SSNNPreset = {
            id: state.activePreset,
            name: customName,
            state: { ...state, isEnabled: false, specListen: false }
        };
        savePreset(newPreset);
        
        // Reload presets
        const updated = loadAllPresets();
        setPresets(updated);
        setInfoText(`Successfully saved Preset ${state.activePreset} as: "${customName}"`);
    };

    const handleDuplicatePreset = () => {
        // Find next empty preset ID or add to end
        const nextId = presets.length + 1;
        const newPreset: SSNNPreset = {
            id: nextId,
            name: `${state.presetName}_dup`,
            state: { ...state, isEnabled: false, specListen: false }
        };
        savePreset(newPreset);
        
        const updated = loadAllPresets();
        setPresets(updated);
        applyPreset(newPreset);
        setInfoText(`Duplicated preset to Slot ${nextId}`);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handleParameterChange = (key: keyof SSNNState, val: any) => {
        const next = { ...stateRef.current, [key]: val };
        commitState(next);
        setInfoText(`${String(key)} → ${val}`);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handleColumnChange = (colIdx: number, key: keyof typeof state.columns[0], val: any) => {
        const current = stateRef.current;
        const nextCols = [...current.columns];
        nextCols[colIdx] = { ...nextCols[colIdx], [key]: val };
        const next = { ...current, columns: nextCols };
        commitState(next);
        setInfoText(`Column ${colIdx + 1} ${String(key)} → ${val}`);
    };

    const toggleEngine = (engine: SSNNEngineType) => {
        const current = stateRef.current;
        const active = current.activeEngines.includes(engine)
            ? current.activeEngines.filter(e => e !== engine)
            : [...current.activeEngines, engine];
        const next = { ...current, activeEngines: active };
        commitState(next);
        setInfoText(`${engine.toUpperCase()} ${active.includes(engine) ? 'enabled' : 'disabled'}`);
    };

    return (
        <div className="instrument ssnn-instrument studio-scrollbar">
            {/* Header / Info bar */}
            <header className="ssnn-console-head">
                <div className="flex min-w-0 items-center gap-3">
                    <CircuitBoard className="h-5 w-5 shrink-0 text-amber-500" />
                    <div className="min-w-0">
                        <h2 className="truncate text-sm font-semibold tracking-wide text-amber-400">SSNN synthesizer</h2>
                        <p className="truncate text-[10px] text-slate-500 uppercase tracking-widest font-bold">32 layers · 960 neurons</p>
                    </div>
                </div>
                
                <div className="ssnn-run-controls">
                    {state.isEnabled ? (
                        <button
                            type="button"
                            onClick={() => { stopSsnn(); }}
                            aria-label="Stop SSNN"
                            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-400/80 bg-rose-500/25 px-3.5 py-1.5 text-xs font-bold text-rose-100 shadow-[0_0_12px_rgba(244,63,94,0.3)] hover:bg-rose-500/35 transition-all"
                        >
                            <Square className="h-3 w-3 fill-current text-rose-200" />
                            STOP SSNN
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => { void toggleSsnnRun(); }}
                            aria-label="Run SSNN"
                            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/70 bg-amber-500/15 px-3.5 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/25 transition-all"
                        >
                            <Play className="h-3 w-3 fill-current text-amber-300" />
                            RUN SSNN
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => {
                            stopSsnn();
                            handleParameterChange('mgain', 0);
                        }}
                        className="flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-slate-400 hover:bg-white/[0.08] hover:text-slate-200 transition-colors"
                        title="Mute SSNN output immediately"
                    >
                        <VolumeX className="h-3.5 w-3.5" />
                        Mute
                    </button>
                    <label className="ssnn-preset-select">Preset
                        <select value={state.activePreset} onChange={event => {
                            const preset = presets.find(item => item.id === Number(event.currentTarget.value));
                            if (preset) applyPreset(preset);
                        }}>
                            {presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                        </select>
                    </label>
                    <div className="ssnn-readout">
                        INPUT: <span ref={neuralInputRef} className="font-bold">OFF</span>
                    </div>
                    <div className="ssnn-readout">
                        Spikes <span ref={spikeCountRef} className="inline-block min-w-[3ch] text-right font-bold">0</span>
                    </div>
                    {infoText && <span className="ssnn-run-status" role="status">{infoText}</span>}
                </div>
            </header>

            {/* main synthesiser layout split in grid */}
            <main className="ssnn-workbench">
                
                {/* 1. Left Controller Panel */}
                <section className="instrument-panel ssnn-controls">
                    <div className="text-xs font-bold uppercase tracking-[0.14em] text-slate-400 border-b border-white/5 pb-2">
                        Network Controllers
                    </div>

                    {/* SpecListen Toggle */}
                    <div className="flex flex-col gap-1">
                        <button
                            type="button"
                            disabled={!state.isEnabled || !isSsnnAudioReady}
                            aria-pressed={state.specListen}
                            onClick={() => { setMicNotice(''); setWorkstationListen(false); handleParameterChange('specListen', !state.specListen); }}
                            title="Opt in to microphone FFT learning while SSNN is running."
                            className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold tracking-wide transition-colors disabled:opacity-40 ${
                                state.specListen
                                    ? 'border-amber-500 bg-amber-500/10 text-amber-200'
                                    : 'border-white/10 bg-white/[0.02] text-slate-400 hover:text-white hover:bg-white/[0.04]'
                            }`}
                        >
                            <span className="flex items-center gap-1.5">
                                <FileAudio className="h-4 w-4" />
                                SpecListen
                            </span>
                            <span className={`h-2 w-2 rounded-full ${state.specListen ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]' : 'bg-slate-600'}`} />
                        </button>
                        <button type="button" aria-pressed={workstationListen} disabled={!isPlaying || !state.isEnabled || !isSsnnAudioReady || !workstationAnalyser}
                            className="rounded-lg border border-white/10 px-3 py-2 text-left text-xs text-slate-200 hover:border-amber-300/50 disabled:opacity-40"
                            onClick={() => { if (stateRef.current.specListen) handleParameterChange('specListen', false); setWorkstationListen((on) => !on); }}>
                            Listen to Studio mix{workstationListen ? ' · On' : ''}
                        </button>
                        {micNotice && <p role="status" className="text-xs text-amber-200">{micNotice}</p>}
                    </div>

                    {/* Left sliders */}
                    <div className="flex flex-col gap-3">
                        {[
                            { key: 'morph', label: 'Morph', min: 0.0, max: 1.0, step: 0.01, desc: 'Morph: Interpolates weights between a randomly distributed network (0.0) and the FFT-learned network (1.0).' },
                            { key: 'sweight', label: 'Sweight', min: -1.0, max: 1.0, step: 0.02, desc: 'Sweight: Adjusts spectral contrast. Positive values strengthen strong frequencies; negative values vice versa.' },
                            { key: 'inputGain', label: 'InputGain', min: 0.0, max: 20.0, step: 0.1, desc: 'InputGain: Scales amplification of the incoming audio signal fed into the network.' },
                            { key: 'bernoulli', label: 'Bernoulli', min: 0.0, max: 1.0, step: 0.01, desc: 'Bernoulli: Controls probability threshold of random stochastic voltage spikes injected into neurons.' },
                            { key: 'tau', label: 'Tau', min: 0.5, max: 10.0, step: 0.1, desc: 'Tau: The decay time constant of the membrane voltage leak in the Leaky-Integrate-and-Fire equation.' },
                            { key: 'spikeDec', label: 'SpikeDec', min: 0.0, max: 1.0, step: 0.01, desc: 'SpikeDec: Sets visual fade rate of active spike overlays on the visualizers.' },
                            { key: 'wCoef', label: 'wCoef', min: 0.0, max: 10.0, step: 0.1, desc: 'wCoef: Scalar multiplier coefficient for synaptic connection weights.' },
                            { key: 'g4', label: 'G4', min: 0.0, max: 5.0, step: 0.05, desc: 'G4: Overall output multiplier scaling spikes output triggering synthesis engines.' },
                            { key: 'updateRate', label: 'UpdateRate', min: 0.5, max: 20.0, step: 0.1, desc: 'UpdateRate: Simulating speeds of SNN updates per execution step (visual speed).' },
                            { key: 'buffLen', label: 'BuffLen', min: 5000, max: 50000, step: 1000, desc: 'BuffLen: Sample buffer lengths allocated for the granular and tape synthesis loopers.' },
                            { key: 'balanceTh', label: 'BalanceTh', min: 0.1, max: 1.0, step: 0.01, desc: 'BalanceTh: Membrane potential threshold required for a neuron to fire a spike.' }
                        ].map(slider => (
                            <label 
                                key={slider.key} 
                                className="flex flex-col gap-1 rounded bg-black/15 border border-white/5 p-2"
                                onMouseEnter={() => setInfoText(slider.desc)}
                            >
                                <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 uppercase">
                                    <span>{slider.label}</span>
                                    <span className="font-mono text-slate-300">
                                        {(() => {
                                            const val = state[slider.key as keyof SSNNState];
                                            return typeof val === 'number' ? val : String(val);
                                        })()}
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    min={slider.min}
                                    max={slider.max}
                                    step={slider.step}
                                    value={state[slider.key as keyof SSNNState] as number}
                                    onChange={(e) => handleParameterChange(slider.key as keyof SSNNState, parseFloat(e.target.value))}
                                    className="studio-range w-full accent-amber-500 cursor-ew-resize h-1"
                                />
                            </label>
                        ))}
                    </div>

                    {/* Overlays toggles */}
                    <div className="grid grid-cols-2 gap-2 mt-2">
                        <button
                            type="button"
                            aria-pressed={state.spikeVis}
                            onClick={() => handleParameterChange('spikeVis', !state.spikeVis)}
                            onMouseEnter={() => setInfoText('SpikeVis: Toggles the display of network activity.')}
                            className={`rounded-md border py-1.5 text-[11px] font-semibold transition-colors ${
                                state.spikeVis ? 'border-amber-500 bg-amber-500/10 text-amber-200' : 'border-white/10 text-slate-500'
                            }`}
                        >
                            SpikeVis
                        </button>
                        <button
                            type="button"
                            onClick={() => handleParameterChange('voiceAlloc', !state.voiceAlloc)}
                            onMouseEnter={() => setInfoText('VoiceAlloc: Renders highlight lines showing active synthesis voice assignments.')}
                            className={`rounded-md border py-1.5 text-[11px] font-semibold transition-colors ${
                                state.voiceAlloc ? 'border-cyan-500 bg-cyan-500/10 text-cyan-200' : 'border-white/10 text-slate-500'
                            }`}
                        >
                            VoiceAlloc
                        </button>
                    </div>

                    {/* Spiking Model Diagram */}
                    <details className="ssnn-model">
                        <summary>Neuron model</summary>
                        <div className="relative border border-dashed border-white/10 rounded h-24 flex items-center justify-center bg-black/30 overflow-hidden">
                            {/* Hand-drawn style LIF schema */}
                            <svg className="w-full h-full p-2" viewBox="0 0 200 100">
                                <line x1="10" y1="50" x2="60" y2="50" stroke="#f59e0b" strokeWidth="1.5" />
                                <text x="15" y="42" fill="#888" fontSize="8">Input I(t)</text>
                                
                                <circle cx="85" cy="50" r="18" fill="none" stroke="#666" strokeWidth="2" />
                                <text x="73" y="53" fill="#fff" fontSize="10" fontWeight="bold">V(t)</text>
                                
                                <line x1="85" y1="68" x2="85" y2="85" stroke="#888" strokeWidth="1" strokeDasharray="2" />
                                <text x="90" y="80" fill="#666" fontSize="8">Leakage</text>
                                
                                <line x1="103" y1="50" x2="160" y2="50" stroke="#f59e0b" strokeWidth="1.5" />
                                <text x="110" y="42" fill="#f59e0b" fontSize="8">Threshold V_th</text>
                                
                                <path d="M160,50 L170,40 M170,40 L180,60 M180,60 L190,50" fill="none" stroke="#f59e0b" strokeWidth="1.5" />
                                <text x="165" y="35" fill="#f59e0b" fontSize="8" fontWeight="bold">Spike!</text>
                            </svg>
                        </div>
                    </details>
                </section>

                <section className="instrument-panel ssnn-monitor" aria-label="Network activity">
                    <header className="ssnn-monitor-header">
                        <h3>Network activity</h3>
                        <span>{state.isEnabled ? (state.spikeVis ? 'Running' : 'Display off') : 'Stopped'}</span>
                    </header>
                    <div className="ssnn-layer-scale" aria-hidden="true"><span>Layer 1</span><span>8</span><span>16</span><span>24</span><span>32</span></div>
                    <canvas ref={gridCanvasRef} width={640} height={240} aria-label="Spike activity by layer and neuron" />
                </section>
                <section className="instrument-panel ssnn-tape" aria-label="Tape buffers">
                    <h3>Tape buffers</h3>
                    <canvas ref={waveCanvasRef} width={480} height={150} aria-label="Recorded audio by layer" />
                </section>

                {/* 4. Right Engine Settings Panel */}
                <section className="instrument-panel ssnn-engines">
                    <div className="text-xs font-bold uppercase tracking-[0.14em] text-slate-400 border-b border-white/5 pb-2">
                        Engine settings
                    </div>

                    {/* SpikeQ (Quantization Settings) */}
                    <div className="rounded-lg border border-white/5 bg-black/25 p-3">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Spike Quantize (SpikeQ)</span>
                            <button
                                type="button"
                                onClick={() => handleParameterChange('spikeQ', !state.spikeQ)}
                                className={`rounded px-2.5 py-0.5 text-[10px] font-bold transition-colors ${
                                    state.spikeQ 
                                        ? 'bg-amber-500 text-slate-950' 
                                        : 'bg-white/5 text-slate-500 hover:text-slate-300'
                                }`}
                            >
                                {state.spikeQ ? 'spikeQ ON' : 'spikeQ OFF'}
                            </button>
                        </div>
                        
                        <div className="mt-3 grid grid-cols-3 gap-2">
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[8px] font-bold uppercase text-slate-500">SpikeQth</span>
                                <input 
                                    type="number" 
                                    min={0.01} 
                                    max={1.0} 
                                    step={0.05} 
                                    value={state.spikeQth} 
                                    onChange={e => handleParameterChange('spikeQth', parseFloat(e.target.value))}
                                    className="rounded border border-white/10 bg-black/45 px-1 py-0.5 font-mono text-[10px] text-amber-200 w-full text-center"
                                />
                            </label>
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[8px] font-bold uppercase text-slate-500">EnvSTq</span>
                                <input 
                                    type="number" 
                                    min={1} 
                                    max={64} 
                                    value={state.envStq} 
                                    onChange={e => handleParameterChange('envStq', parseInt(e.target.value, 10))}
                                    className="rounded border border-white/10 bg-black/45 px-1 py-0.5 font-mono text-[10px] text-amber-200 w-full text-center"
                                />
                            </label>
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[8px] font-bold uppercase text-slate-500">QntRnd</span>
                                <input 
                                    type="number" 
                                    min={0} 
                                    max={100} 
                                    value={state.qntRnd} 
                                    onChange={e => handleParameterChange('qntRnd', parseInt(e.target.value, 10))}
                                    className="rounded border border-white/10 bg-black/45 px-1 py-0.5 font-mono text-[10px] text-amber-200 w-full text-center"
                                />
                            </label>
                        </div>
                    </div>

                    {/* Global Dials (Tuning, Decay, WetDry) */}
                    <div className="flex gap-2 justify-around">
                        <label className="ssnn-effect">
                            <span>Decay <output>{state.decay.toFixed(2)}</output></span>
                            <input type="range" min={0.05} max={1} step={0.01} value={state.decay} onChange={e => handleParameterChange('decay', e.currentTarget.valueAsNumber)} />
                        </label>
                        <label className="ssnn-effect">
                            <span>Dry / wet <output>{state.wetDry.toFixed(2)}</output></span>
                            <input type="range" min={0} max={1} step={0.01} value={state.wetDry} onChange={e => handleParameterChange('wetDry', e.currentTarget.valueAsNumber)} />
                        </label>
                    </div>

                    {/* Scale Selector */}
                    <label className="flex flex-col gap-1 rounded bg-black/15 border border-white/5 p-2.5">
                        <span className="text-[10px] font-bold text-slate-500 uppercase tracking-[0.08em]">Scala Scale Selection</span>
                        <div className="flex gap-2 items-center mt-1">
                            <select
                                value={state.tuningScale}
                                onChange={e => handleParameterChange('tuningScale', e.target.value)}
                                className="flex-1 rounded border border-white/10 bg-black/45 px-2 py-1 text-xs text-slate-300 font-semibold"
                            >
                                <option value="pentatonic">Pentatonic Scale (5 notes)</option>
                                <option value="diatonic">Diatonic Major (7 notes)</option>
                                <option value="wholetone">WholeTone scale (6 notes)</option>
                                <option value="xenakis_dial">Xenakis dial (non-octave)</option>
                                <option value="5th">Perfect Fifths (2 notes)</option>
                            </select>
                            <label className="flex items-center gap-1 cursor-pointer">
                                <input 
                                    type="checkbox" 
                                    checked={state.tune} 
                                    onChange={e => handleParameterChange('tune', e.target.checked)}
                                    className="accent-amber-500 h-3.5 w-3.5 rounded border border-white/10 bg-black"
                                />
                                <span className="text-[10px] text-slate-500 uppercase font-bold">Tune</span>
                            </label>
                        </div>
                    </label>

                    {/* 8 Synthesis Engines Selectors */}
                    <div className="rounded-lg border border-white/5 bg-black/15 p-3">
                        <div className="text-[10px] font-bold text-slate-500 uppercase mb-2.5 tracking-wide">DSP Engine Router</div>
                        <div className="grid grid-cols-2 gap-2">
                            {([
                                { id: 'pulse', label: 'Pulse Oscillator' },
                                { id: 'modal', label: 'Modal (Wood)' },
                                { id: 'synaptic', label: 'SYNaptic FM' },
                                { id: 'granular', label: 'Granular' },
                                { id: 'fm', label: 'Classic FM' },
                                { id: 'comb', label: 'Comb Filter' },
                                { id: 'tape', label: 'Tape Looper' },
                                { id: 'arpeg', label: 'Arpeggiator' }
                            ] as Array<{ id: SSNNEngineType; label: string }>).map(eng => {
                                const active = state.activeEngines.includes(eng.id);
                                const selectedInConfig = activeEngineConfig === eng.id;
                                
                                return (
                                    <div 
                                        key={eng.id} 
                                        className={`flex items-center justify-between rounded px-2.5 py-1.5 transition-colors cursor-pointer border ${
                                            selectedInConfig 
                                                ? 'border-amber-500 bg-[#282015]' 
                                                : 'border-white/5 bg-black/35 hover:bg-white/[0.02]'
                                        }`}
                                        onClick={() => setActiveEngineConfig(eng.id)}
                                    >
                                        <span className="text-[11px] font-semibold truncate text-slate-300">{eng.id.toUpperCase()}</span>
                                        
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                toggleEngine(eng.id);
                                            }}
                                            className={`h-4.5 w-4.5 rounded-full flex items-center justify-center border transition-colors ${
                                                active 
                                                    ? 'border-amber-500 bg-amber-500 text-slate-950 font-extrabold text-[8px]' 
                                                    : 'border-white/10 bg-white/5'
                                            }`}
                                        >
                                            {active && '✓'}
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Active Engine Parameters Editor */}
                    <div className="rounded-lg border border-white/5 bg-[#12151d] p-3 flex-1 flex flex-col min-h-[180px]">
                        <div className="text-[10px] font-bold text-amber-500 uppercase mb-3 border-b border-white/5 pb-1">
                            Engine Params: {activeEngineConfig.toUpperCase()}
                        </div>
                        
                        <div className="flex flex-col gap-2.5 flex-1 justify-start">
                            {/* Render different parameter sliders depending on selected config */}
                            {activeEngineConfig === 'pulse' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Simulates resistor-capacitor discharge rates, transistor decay shapes, and click events.
                                    </div>
                                    {renderParamSlider('decay', 'Capacitor Decay', 0.05, 1.0, 0.01)}
                                </>
                            )}

                            {activeEngineConfig === 'modal' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Mimics wooden percussive mallets utilizing resonant filter sweeps.
                                    </div>
                                    {renderParamSlider('reson', 'Modal Resonator Q', 0.01, 1.0, 0.01)}
                                </>
                            )}

                            {activeEngineConfig === 'synaptic' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        FM operator modulated by neural potential rates and connection weights.
                                    </div>
                                    {renderParamSlider('modDepth', 'Modulation Index', 0.0, 1.0, 0.01)}
                                </>
                            )}

                            {activeEngineConfig === 'granular' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Per-layer grain offsets reading different regions of captured loops.
                                    </div>
                                    {renderParamSlider('buffLen', 'Grain Window size', 1000, 50000, 500)}
                                </>
                            )}

                            {activeEngineConfig === 'fm' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Traditional frequency modulation synthesis with variable mod depth index.
                                    </div>
                                    {renderParamSlider('modDepth', 'Frequency Mod Index', 0.0, 1.0, 0.01)}
                                </>
                            )}

                            {activeEngineConfig === 'comb' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Feedback delay resonator modeling physical string and tube resonances.
                                    </div>
                                    {renderParamSlider('cfGain', 'Comb Feedback Gain', 0.0, 2.0, 0.05)}
                                    {renderParamSlider('reson', 'Feedback Damping Q', 0.01, 1.0, 0.01)}
                                    <label className="flex items-center gap-2 cursor-pointer mt-1">
                                        <input 
                                            type="checkbox" 
                                            checked={state.loPass} 
                                            onChange={e => handleParameterChange('loPass', e.target.checked)}
                                            className="accent-amber-500 h-3.5 w-3.5 rounded border border-white/10 bg-black"
                                        />
                                        <span className="text-[10px] text-slate-500 uppercase font-bold">Resonant Lowpass Filter</span>
                                    </label>
                                </>
                            )}

                            {activeEngineConfig === 'tape' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        32-layer circular delay line with layer-dependent pitch shifting.
                                    </div>
                                    {renderParamSlider('decayFact', 'Delay feedback factor', 0.01, 1.5, 0.01)}
                                </>
                            )}

                            {activeEngineConfig === 'arpeg' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Arpeggiation chord mapper. snap note steps dynamically.
                                    </div>
                                    <label className="flex flex-col gap-1 mt-1">
                                        <span className="text-[8px] font-bold uppercase text-slate-500">Chord Pattern</span>
                                        <select
                                            value={state.arpeggiatorPattern}
                                            onChange={e => handleParameterChange('arpeggiatorPattern', e.target.value)}
                                            className="rounded border border-white/10 bg-black/45 px-2 py-1 text-xs text-slate-300 font-semibold"
                                        >
                                            <option value="min-tri">Minor Triad (Arp 1)</option>
                                            <option value="octave">Octaves Jump (Arp 2)</option>
                                            <option value="5th">Perfect Fifths (Arp 3)</option>
                                        </select>
                                    </label>
                                </>
                            )}
                        </div>
                    </div>
                </section>
            </main>

            {/* Bottom Dashboard Area */}
            <footer className="ssnn-output">
                
                {/* A. Bottom left controls: Column parameters and spectral shift */}
                <div className="flex flex-col gap-3 pr-4 max-lg:pr-0 max-lg:pb-3">
                    
                    {/* Shift & stepped diagrams */}
                    <div className="flex gap-4 items-center max-sm:flex-wrap">
                        <label className="flex flex-col gap-0.5 w-60 max-sm:w-full">
                            <div className="flex items-center justify-between text-[9px] font-bold text-slate-500 uppercase tracking-wide">
                                <span>Spectral Shift</span>
                                <span className="font-mono text-amber-500">{state.spectralShift}</span>
                            </div>
                            <input 
                                type="range" 
                                min={0} 
                                max={10} 
                                step={1}
                                value={state.spectralShift}
                                onChange={e => handleParameterChange('spectralShift', parseInt(e.target.value, 10))}
                                className="studio-range w-full accent-amber-500 cursor-ew-resize h-1"
                            />
                        </label>
                        
                        {/* Stepped visualization bar */}
                        <div className="flex gap-1.5 items-end h-8 bg-black/40 px-3 py-1 rounded border border-white/5">
                            {[1, 2, 4, 6, 8].map(step => {
                                const active = state.spectralShift >= step;
                                return (
                                    <div 
                                        key={step} 
                                        className={`w-3 rounded-t-sm transition-colors ${active ? 'bg-amber-500' : 'bg-white/5'}`} 
                                        style={{ height: `${step * 10}%` }}
                                    />
                                );
                            })}
                        </div>
                    </div>

                    {/* Column faders */}
                    <div className="flex gap-4 items-center mt-2 overflow-x-auto studio-scrollbar max-sm:gap-2">
                        {Array.from({ length: 4 }).map((_, idx) => {
                            const col = state.columns[idx];
                            if (!col) return null;
                            
                            return (
                                <div key={idx} className="flex items-center gap-3 bg-black/15 border border-white/5 rounded-lg px-3 py-2 min-w-[140px]">
                                    <div className="flex flex-col items-center">
                                        <span className="text-[9px] font-bold text-slate-500 mb-1">COL {idx + 1}</span>
                                        <input 
                                            type="range"
                                            min={0.0}
                                            max={1.5}
                                            step={0.05}
                                            value={col.gain}
                                            onChange={e => handleColumnChange(idx, 'gain', parseFloat(e.target.value))}
                                            {...({ orient: "vertical" } as Record<string, unknown>)}
                                            className="h-16 w-3 accent-amber-500 cursor-ns-resize"
                                            style={{ writingMode: 'bt-lr', WebkitAppearance: 'slider-vertical' } as unknown as React.CSSProperties}
                                        />
                                        <span className="font-mono text-[9px] text-slate-300 mt-1">{col.gain.toFixed(2)}</span>
                                    </div>

                                    <div className="flex-1 flex flex-col gap-1.5">
                                        <label className="flex flex-col">
                                            <span className="text-[8px] font-bold uppercase text-slate-500">Engine</span>
                                            <select
                                                value={col.activeEngine}
                                                onChange={e => handleColumnChange(idx, 'activeEngine', e.target.value)}
                                                className="rounded border border-white/10 bg-black/55 px-1 py-0.5 text-[10px] text-slate-300"
                                            >
                                                <option value="pulse">PULSE</option>
                                                <option value="modal">MODAL</option>
                                                <option value="synaptic">SYNFM</option>
                                                <option value="granular">GRAN</option>
                                                <option value="fm">FM</option>
                                                <option value="comb">COMB</option>
                                                <option value="tape">TAPE</option>
                                            </select>
                                        </label>

                                        <div className="flex gap-2">
                                            <button
                                                type="button"
                                                onClick={() => handleColumnChange(idx, 'gainMod', !col.gainMod)}
                                                className={`rounded px-1.5 py-0.5 text-[8px] font-bold ${
                                                    col.gainMod ? 'bg-amber-500/10 text-amber-200 border border-amber-500/30' : 'bg-white/5 text-slate-600 border border-transparent'
                                                }`}
                                            >
                                                GM
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleColumnChange(idx, 'pitchMod', !col.pitchMod)}
                                                className={`rounded px-1.5 py-0.5 text-[8px] font-bold ${
                                                    col.pitchMod ? 'bg-cyan-500/10 text-cyan-200 border border-cyan-500/30' : 'bg-white/5 text-slate-600 border border-transparent'
                                                }`}
                                            >
                                                PM
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}

                        {/* Master gain vertical slider */}
                        <div className="flex flex-col items-center justify-center bg-black/25 border border-amber-500/20 rounded-lg px-4 py-2 ml-auto min-w-[70px]">
                            <span className="text-[9px] font-bold text-amber-500 mb-1 uppercase">Mgain</span>
                            <input 
                                type="range"
                                min={0.0}
                                max={1.5}
                                step={0.02}
                                value={state.mgain}
                                onChange={e => handleParameterChange('mgain', parseFloat(e.target.value))}
                                {...({ orient: "vertical" } as Record<string, unknown>)}
                                className="h-16 w-3.5 accent-amber-500 cursor-ns-resize"
                                style={{ writingMode: 'bt-lr', WebkitAppearance: 'slider-vertical' } as unknown as React.CSSProperties}
                            />
                            <span className="font-mono text-[9px] text-amber-300 font-bold mt-1">{state.mgain.toFixed(2)}</span>
                        </div>
                    </div>
                </div>

                {/* B. Bottom right controls: Preset grid */}
                <div className="flex flex-col gap-2.5 pl-4 max-lg:pl-0 max-lg:pt-3">
                    <div className="text-[9px] font-bold text-slate-500 uppercase tracking-wide">Preset memory</div>
                    
                    <div className="grid grid-cols-6 gap-1.5">
                        {Array.from({ length: 12 }).map((_, idx) => {
                            const presetNum = idx + 1;
                            const isCurrent = state.activePreset === presetNum;
                            const hasPresetDefined = presets.some(p => p.id === presetNum);
                            
                            return (
                                <button
                                    key={presetNum}
                                    type="button"
                                    onClick={() => {
                                        const p = presets.find(pr => pr.id === presetNum);
                                        if (p) {
                                            applyPreset(p);
                                        } else {
                                            // Instantiate default layout on empty slots
                                            const emptyPreset = {
                                                id: presetNum,
                                                name: `UserPreset_${presetNum}`,
                                                state: createDefaultSSNNState()
                                            };
                                            savePreset(emptyPreset);
                                            setPresets(loadAllPresets());
                                            applyPreset(emptyPreset);
                                        }
                                    }}
                                    className={`h-7 rounded text-[10px] font-bold font-mono transition-colors border ${
                                        isCurrent 
                                            ? 'bg-amber-500 text-slate-950 border-amber-500 shadow-[0_0_12px_rgba(245,158,11,0.25)]' 
                                            : hasPresetDefined
                                                ? 'bg-black/35 text-slate-300 border-white/10 hover:border-amber-500/50'
                                                : 'bg-white/[0.01] text-slate-600 border-white/5 hover:border-white/10'
                                    }`}
                                >
                                    {presetNum}
                                </button>
                            );
                        })}
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                        <button
                            type="button"
                            onClick={handleSavePreset}
                            className="flex items-center justify-center gap-1 rounded bg-[#1e2535] hover:bg-[#252f44] py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-300 border border-white/5"
                        >
                            <Save className="h-3 w-3" />
                            IMP
                        </button>
                        <button
                            type="button"
                            onClick={handleSavePreset}
                            className="flex items-center justify-center gap-1 rounded bg-[#1e2535] hover:bg-[#252f44] py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-300 border border-white/5"
                        >
                            <Save className="h-3 w-3" />
                            EXP
                        </button>
                        <button
                            type="button"
                            onClick={handleDuplicatePreset}
                            className="flex items-center justify-center gap-1 rounded bg-[#2c1d1a] hover:bg-[#382622] py-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-200 border border-white/5"
                        >
                            <RefreshCw className="h-3 w-3" />
                            DUP
                        </button>
                    </div>


                </div>
            </footer>
            {presetDrafts}
        </div>
    );

    // Helper for rendering parameters slider inside details block
    function renderParamSlider(key: keyof SSNNState, label: string, min: number, max: number, step: number) {
        return (
            <label className="flex flex-col gap-0.5 rounded bg-black/25 border border-white/5 p-2 w-full">
                <div className="flex items-center justify-between text-[9px] font-bold text-slate-500 uppercase">
                    <span>{label}</span>
                    <span className="font-mono text-slate-300">{(state[key] as number).toFixed(2)}</span>
                </div>
                <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={state[key] as number}
                    onChange={(e) => handleParameterChange(key, parseFloat(e.target.value))}
                    className="studio-range w-full accent-amber-500 cursor-ew-resize h-1"
                />
            </label>
        );
    }
}

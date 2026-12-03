'use client';

import './instruments.css';
import '../styles/optical-key.css';
import './ssnnLab.css';

import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useCallback } from 'react';
import type { SSNNColumnSettings, SSNNEngineType, SSNNPreset, SSNNState } from '../types/ssnn';
import { SSNNEngine, SSNN_LAYERS, SSNN_NEURONS_PER_LAYER, createDefaultSSNNState } from '../lib/ssnn/engine';
import { SSNNSynthManager } from '../lib/ssnn/dsp';
import { sanitizeSsnnGenePatch, type SsnnGenePatch } from '../lib/ssnn/genes';
import SsnnSoundLab from './SsnnSoundLab';
import { SSNNAudioAnalyser } from '../lib/ssnn/fft';
import { loadAllPresets, savePreset } from '../lib/ssnn/presets';
import { sanitizeIncomingSsnnConfig } from '../lib/ssnn/safeConfig';
import { GARDEN3D } from '../lib/studio/gardenDesignTokens';
import { CircuitBoard, Save, FileAudio, Headphones, RefreshCw, Square, Play, Volume2, VolumeX } from 'lucide-react';
import LivingNeuralNetwork, { type SsnnTelemetryFrame } from './LivingNeuralNetwork';
import { stepNeuralTick, type NeuralTick } from '../lib/ssnn/networkTelemetry';

const NETWORK_SLIDERS = [
    { key: 'morph', label: 'Morph', min: 0, max: 1, step: 0.01, hint: 'Blend the learned spectral weights with random connection weights.' },
    { key: 'sweight', label: 'Spectral weight', min: -1, max: 1, step: 0.02, hint: 'Adjust the contrast between strong and weak frequencies.' },
    { key: 'inputGain', label: 'Input gain', min: 0, max: 20, step: 0.1, hint: 'Scale the incoming audio signal before it enters the network.' },
    { key: 'tau', label: 'Tau', min: 0.5, max: 10, step: 0.1, hint: 'Set how quickly a neuron loses its stored voltage.' },
    { key: 'spikeDec', label: 'Spike decay', min: 0, max: 1, step: 0.01, hint: 'Set how long spike activity remains visible.' },
    { key: 'updateRate', label: 'Update rate', min: 0.5, max: 20, step: 0.1, hint: 'Set how many network steps the simulation runs each tick.' },
] as const;

const ADVANCED_SLIDERS = [
    { key: 'bernoulli', label: 'Bernoulli', min: 0, max: 1, step: 0.01, hint: 'Set the chance of an injected impulse.' },
    { key: 'wCoef', label: 'Weight coefficient', min: 0, max: 10, step: 0.1, hint: 'Scale the network’s connection weights.' },
    { key: 'g4', label: 'G4', min: 0, max: 5, step: 0.05, hint: 'Scale the signal that reaches subsequent layers.' },
    { key: 'balanceTh', label: 'Firing threshold', min: 0.1, max: 1, step: 0.01, hint: 'Set the voltage a neuron must reach to fire.' },
] as const;

const QUANTIZE_FIELDS = [
    { key: 'spikeQth', label: 'Threshold', min: 0.01, max: 1, step: 0.01 },
    { key: 'envStq', label: 'Division', min: 1, max: 64, step: 1 },
    { key: 'qntRnd', label: 'Jitter', min: 0, max: 100, step: 1 },
] as const;

type NumericSsnnParameter = {
    [Key in keyof SSNNState]: SSNNState[Key] extends number ? Key : never
}[keyof SSNNState];

const SSNN_ENGINE_LABELS: Record<SSNNEngineType, string> = {
    pulse: 'Pulse',
    modal: 'Modal',
    synaptic: 'Synaptic',
    granular: 'Granular',
    fm: 'FM',
    comb: 'Comb',
    tape: 'Tape',
    arpeg: 'Arpeg',
};

function paintActivity(canvas: HTMLCanvasElement | null, activity?: Float32Array, voices: readonly number[] = []) {
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width, height } = canvas;
    const layerWidth = width / SSNN_LAYERS;
    const cellHeight = height / SSNN_NEURONS_PER_LAYER;
    ctx.clearRect(0, 0, width, height);
    for (let layer = 0; layer < SSNN_LAYERS; layer++) {
        for (let neuron = 0; neuron < SSNN_NEURONS_PER_LAYER; neuron++) {
            const level = activity?.[layer * SSNN_NEURONS_PER_LAYER + neuron] ?? 0;
            const x = layer * layerWidth + 1;
            const y = neuron * cellHeight + 1;
            ctx.fillStyle = GARDEN3D.canopy;
            ctx.fillRect(x, y, layerWidth - 2, cellHeight - 2);
            if (level <= 0.035) continue;
            ctx.fillStyle = level > 0.9 ? GARDEN3D.sprout : GARDEN3D.chlorophyllDeep;
            ctx.globalAlpha = Math.min(1, level);
            ctx.fillRect(x, y, layerWidth - 2, cellHeight - 2);
            ctx.globalAlpha = 1;
        }
    }
    ctx.strokeStyle = GARDEN3D.amber;
    ctx.lineWidth = 1;
    for (const id of voices) {
        const x = Math.floor(id / SSNN_NEURONS_PER_LAYER) * layerWidth;
        const y = (id % SSNN_NEURONS_PER_LAYER) * cellHeight;
        ctx.strokeRect(x + 1.5, y + 1.5, layerWidth - 3, cellHeight - 3);
    }
}

function paintTape(canvas: HTMLCanvasElement | null, buffer?: AudioBuffer | null) {
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width, height } = canvas;
    const data = buffer?.getChannelData(0);
    ctx.clearRect(0, 0, width, height);
    if (!data) return;
    const lanes = canvas.dataset.layers === 'all' ? SSNN_LAYERS : 4;
    const rowHeight = height / lanes;
    const sampleCount = Math.min(data.length, 500);
    for (let lane = 0; lane < lanes; lane++) {
        const y = lane * rowHeight + rowHeight / 2;
        const offset = Math.floor(lane * (data.length - sampleCount) / Math.max(lanes - 1, 1));
        ctx.strokeStyle = lanes === 4 && lane % 2 ? GARDEN3D.chlorophyll : GARDEN3D.sprout;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x < width; x++) {
            const value = data[offset + Math.floor(x * sampleCount / width)] ?? 0;
            const position = y - Math.max(-1, Math.min(1, value * 3)) * rowHeight * 0.42;
            if (x === 0) ctx.moveTo(x, position);
            else ctx.lineTo(x, position);
        }
        ctx.stroke();
    }
}

interface SSNNSynthesizerProps {
    sessionBpm: number;
    isPlaying: boolean;
    workstationAnalyser?: AnalyserNode | null;
    ssnnState?: SSNNState;
    onStateChange?: (state: Partial<SSNNState>) => void;
    presetDrafts?: React.ReactNode;
    inspectorOpen?: boolean;
    onInspectorOpenChange?: (open: boolean) => void;
    presetActionsRef?: React.Ref<{ duplicatePreset: () => void }>;
    onOpenPreset?: () => void;
    onSavePresetFile?: () => void;
}

export function SSNNSynthesizer({
    sessionBpm, isPlaying, workstationAnalyser, ssnnState, onStateChange, presetDrafts,
    inspectorOpen, onInspectorOpenChange, presetActionsRef, onOpenPreset, onSavePresetFile,
}: SSNNSynthesizerProps) {
    // 1. Core Synthesis State
    const [presets, setPresets] = useState<SSNNPreset[]>([]);
    const [state, setState] = useState<SSNNState>(() => ({
        ...(ssnnState ?? createDefaultSSNNState()), isEnabled: false, specListen: false,
    }));


    const [selectedColumn, setSelectedColumn] = useState(0);
    const activeEngineConfig = state.columns[selectedColumn].activeEngine;
    const [infoText, setInfoText] = useState<string>('Ready');
    const [isSsnnAudioReady, setIsSsnnAudioReady] = useState(false);
    const [workstationListen, setWorkstationListen] = useState(false);
    const [micNotice, setMicNotice] = useState('');
    const [localInspectorOpen, setLocalInspectorOpen] = useState(false);
    const [muted, setMuted] = useState(false);
    const [allTapeLayers, setAllTapeLayers] = useState(false);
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
    const learningFrameCounterRef = useRef<number>(0);
    const lastAudioTriggerRef = useRef<number>(0);
    const fallbackNeuronCursorRef = useRef<number>(0);
    const nextVoiceColumnRef = useRef(0);
    const stateRef = useRef<SSNNState>(state);
    const telemetry = useRef<SsnnTelemetryFrame | null>(null);
    const observedNeuronRef = useRef(0);
    const lastRoutedSpikes = useRef<readonly number[]>([]);
    const mutedRef = useRef(false);
    const masterAnalyserRef = useRef<AnalyserNode | null>(null);
    const masterMeterNode = useRef<HTMLSpanElement>(null);
    const masterMeterSamples = useRef(new Float32Array(256));
    const channelMeterNodes = useRef<(HTMLSpanElement | null)[]>([]);

    const disconnectMicrophone = useCallback(() => {
        synthRef.current?.setCaptureSource(false);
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
        telemetry.current = null;
        lastRoutedSpikes.current = [];
        lastAudioTriggerRef.current = 0;
        fallbackNeuronCursorRef.current = 0;
        nextVoiceColumnRef.current = 0;
        masterAnalyserRef.current = null;
        if (masterMeterNode.current) masterMeterNode.current.style.transform = 'scaleY(0)';
        for (const node of channelMeterNodes.current) if (node) node.style.transform = 'scaleY(0)';
        if (spikeCountRef.current) spikeCountRef.current.textContent = '0';
        paintActivity(gridCanvasRef.current);
        paintTape(waveCanvasRef.current);
    }, [disconnectMicrophone, stopLoops]);

    const setNeuralInputLabel = (label: string) => {
        if (neuralInputLabelRef.current === label) return;
        neuralInputLabelRef.current = label;
        if (neuralInputRef.current) neuralInputRef.current.textContent = label;
    };
    const observeNeuron = useCallback((index: number) => {
        observedNeuronRef.current = index;
        workerRef.current?.postMessage({ type: 'OBSERVE_NEURON', data: { index } });
    }, []);
    const syncLiveState = useCallback((nextState: SSNNState) => {
        stateRef.current = nextState;
        if (engineRef.current) engineRef.current.updateState(nextState);
        if (synthRef.current) synthRef.current.updateState(nextState);
        workerRef.current?.postMessage({ type: 'UPDATE_STATE', data: { state: nextState } });

        if (mainOutputGainRef.current) {
            const now = audioContextRef.current?.currentTime || 0;
            mainOutputGainRef.current.gain.cancelScheduledValues(now);
            mainOutputGainRef.current.gain.setTargetAtTime(nextState.isEnabled && !mutedRef.current ? nextState.mgain : 0, now, 0.025);
        }
    }, []);

    const commitState = useCallback((nextState: SSNNState) => {
        syncLiveState(nextState);
        setState(nextState);
        onStateChange?.(nextState);
    }, [onStateChange, syncLiveState]);

    // Synchronize parent SSNN state updates (such as AI commands)
    useLayoutEffect(() => {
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
        const meter = ctx.createAnalyser();
        meter.fftSize = 256;
        limiter.connect(meter);
        masterAnalyserRef.current = meter;
        mainOutputGainRef.current = output;

        engineRef.current = new SSNNEngine(liveState);
        const synth = new SSNNSynthManager(ctx, output, liveState);
        synthRef.current = synth;
        analyserRef.current = new SSNNAudioAnalyser();

        if (ctx.state === 'suspended') await ctx.resume();
        if (audioContextRef.current !== ctx || !stateRef.current.isEnabled) return;
        if (ctx.state !== 'running') throw new Error('SSNN audio context did not start.');
        void synth.prepareSamples();
        syncLiveState(stateRef.current);
        setIsSsnnAudioReady(true);
    }, [syncLiveState]);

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
            paintActivity(gridCanvasRef.current);
            paintTape(waveCanvasRef.current);
            return;
        }

        const scheduleSpikes = ({ spikes: spikesThisFrame, strengths, visualSpikes, observation }: NeuralTick) => {
            const engine = engineRef.current;
            const synth = synthRef.current;
            if (!engine || !synth) return;

            const liveState = engine.getState();
            if (visualSpikes !== engine.visualSpikes) {
                engine.visualSpikes.set(visualSpikes);
            }
            const previousTrace = telemetry.current?.trace;
            const trace = observation?.index === observedNeuronRef.current ? {
                index: observation.index,
                samples: [
                    ...(previousTrace?.index === observation.index ? previousTrace.samples : []),
                    ...observation.samples,
                ].slice(-120),
            } : undefined;
            telemetry.current = { activity: engine.visualSpikes, spikes: spikesThisFrame, trace };

            const columnCount = liveState.columns.length;
            const spikesByColumn = liveState.columns.map(() => [] as number[]);
            for (const idx of spikesThisFrame) {
                const layer = Math.floor(idx / SSNN_NEURONS_PER_LAYER);
                const column = layer % columnCount;
                const route = liveState.columns[column];
                if (route && route.gain > 0.001 && (route.genePatch || liveState.activeEngines.includes(route.activeEngine))) {
                    spikesByColumn[column].push(idx);
                }
            }

            const selectedSpikes: number[] = [];
            let emptyColumns = 0;
            // Give every audible strip a turn when more channels fire than can be scheduled at once.
            while (selectedSpikes.length < 3 && emptyColumns < columnCount) {
                const column = nextVoiceColumnRef.current;
                nextVoiceColumnRef.current = (column + 1) % columnCount;
                const spike = spikesByColumn[column].shift();
                if (spike === undefined) {
                    emptyColumns++;
                    continue;
                }
                selectedSpikes.push(spike);
                emptyColumns = 0;
            }

            const audioNow = audioContextRef.current?.currentTime ?? 0;
            let fallbackNeuron: number | undefined;
            if (selectedSpikes.length === 0 && audioNow - lastAudioTriggerRef.current >= 0.12) {
                const activeColumnIndexes = liveState.columns
                    .map((column, index) => ({ column, index }))
                    .filter(({ column }) => column.gain > 0.001 && (column.genePatch || liveState.activeEngines.includes(column.activeEngine)))
                    .map(({ index }) => index);
                if (activeColumnIndexes.length > 0) {
                    const cursor = fallbackNeuronCursorRef.current++;
                    const layerModulo = activeColumnIndexes[cursor % activeColumnIndexes.length];
                    const layer = layerModulo + 4 * (Math.floor(cursor / activeColumnIndexes.length) % 8);
                    fallbackNeuron = layer * SSNN_NEURONS_PER_LAYER + (cursor % SSNN_NEURONS_PER_LAYER);
                }
            }

            const routed = selectedSpikes.filter((neuronIdx, index) => {
                const scheduled = audioNow + 0.035 + index * 0.006;
                if (synth.triggerSpike(neuronIdx, strengths[neuronIdx] || 0.72, sessionBpm, scheduled)) {
                    lastAudioTriggerRef.current = scheduled;
                    return true;
                }
                return false;
            });
            if (fallbackNeuron !== undefined && synth.triggerSpike(fallbackNeuron, 0.72, sessionBpm, audioNow + 0.035, false)) {
                lastAudioTriggerRef.current = audioNow + 0.035;
            }
            lastRoutedSpikes.current = routed;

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
                const message = event.data as NeuralTick & { type?: string };
                if (message.type === 'TICK') scheduleSpikes(message);
            };
            worker.postMessage({ type: 'INIT', data: { state: engineRef.current.getState() } });
            observeNeuron(observedNeuronRef.current);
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
                const tick = stepNeuralTick(engine, spectrum, observedNeuronRef.current);
                learningFrameCounterRef.current = (learningFrameCounterRef.current + 1) % 3;
                if (spectrum && learningFrameCounterRef.current === 0) engine.learnFromFFT(spectrum);
                scheduleSpikes(tick);
            };
            runFallbackSimulation();
            simulationTimerRef.current = window.setInterval(runFallbackSimulation, 40);
        }

        let lastPaint = 0;
        const renderLoop = (timestamp: number) => {
            if (timestamp - lastPaint >= 33) {
                lastPaint = timestamp;
                paintTape(waveCanvasRef.current, synthRef.current?.getRecordBuffer());
                const currentState = stateRef.current;
                paintActivity(gridCanvasRef.current, currentState.spikeVis ? engineRef.current?.visualSpikes : undefined,
                    currentState.spikeVis && currentState.voiceAlloc ? lastRoutedSpikes.current : []);
                const peakToLevel = (peak: number) => Math.max(0, Math.min(1, (20 * Math.log10(peak) + 60) / 60));
                const channelPeaks = synthRef.current?.getColumnPeaks();
                for (let index = 0; index < channelMeterNodes.current.length; index++) {
                    const node = channelMeterNodes.current[index];
                    const level = peakToLevel(channelPeaks?.[index] ?? 0);
                    if (node) node.style.transform = `scaleY(${level.toFixed(3)})`;
                }
                if (masterAnalyserRef.current && masterMeterNode.current) {
                    const samples = masterMeterSamples.current;
                    masterAnalyserRef.current.getFloatTimeDomainData(samples);
                    let peak = 0;
                    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
                    const level = peakToLevel(peak);
                    masterMeterNode.current.style.transform = `scaleY(${level.toFixed(3)})`;
                }
            }
            animationFrameRef.current = requestAnimationFrame(renderLoop);
        };

        animationFrameRef.current = requestAnimationFrame(renderLoop);

        return stopLoops;
    }, [currentWorkstationAnalyser, isSsnnAudioReady, state.isEnabled, sessionBpm, stopLoops, observeNeuron]);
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
                synthRef.current?.setCaptureSource(true);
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
    const applyPreset = useCallback((preset: SSNNPreset) => {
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
    }, [commitState]);

    const handleSavePreset = () => {
        const current = stateRef.current;
        const customName = current.presetName.trim() || `SSNN_preset_${current.activePreset}`;
        const newPreset: SSNNPreset = {
            id: current.activePreset,
            name: customName,
            state: { ...current, isEnabled: false, specListen: false }
        };
        savePreset(newPreset);

        // Reload presets
        const updated = loadAllPresets();
        setPresets(updated);
        setInfoText(`Saved ${customName} to slot ${current.activePreset}`);
    };

    const handleDuplicatePreset = useCallback(() => {
        const current = stateRef.current;
        const used = new Set(loadAllPresets().map(preset => preset.id));
        const nextId = Array.from({ length: 12 }, (_, index) => index + 1).find(id => !used.has(id));
        if (nextId === undefined) {
            setInfoText('All 12 preset slots are occupied.');
            return;
        }
        const newPreset: SSNNPreset = {
            id: nextId,
            name: `${current.presetName.slice(0, 60)} copy`,
            state: { ...current, isEnabled: false, specListen: false }
        };
        savePreset(newPreset);

        const updated = loadAllPresets();
        setPresets(updated);
        applyPreset(newPreset);
        setInfoText(`Duplicated preset to Slot ${nextId}`);
    }, [applyPreset]);

    useImperativeHandle(presetActionsRef, () => ({ duplicatePreset: handleDuplicatePreset }), [handleDuplicatePreset]);

    const toggleMute = () => {
        const next = !mutedRef.current;
        mutedRef.current = next;
        setMuted(next);
        syncLiveState(stateRef.current);
        setInfoText(next ? 'SSNN output muted' : 'SSNN output unmuted');
    };

    const handleParameterChange = <Key extends keyof SSNNState>(key: Key, val: SSNNState[Key]) => {
        const next = { ...stateRef.current, [key]: val };
        commitState(next);
        setInfoText(`${String(key)} → ${val}`);
    };

    const handleColumnChange = <Key extends keyof SSNNColumnSettings>(colIdx: number, key: Key, val: SSNNColumnSettings[Key]) => {
        const current = stateRef.current;
        const nextCols = [...current.columns];
        nextCols[colIdx] = { ...nextCols[colIdx], [key]: val };
        const next = { ...current, columns: nextCols };
        commitState(next);
        setInfoText(`Column ${colIdx + 1} ${String(key)} → ${val}`);
    };

    const assignEngine = (columnIndex: number, engine: SSNNEngineType) => {
        const current = stateRef.current;
        const activeEngines = current.activeEngines.includes(engine)
            ? current.activeEngines
            : [...current.activeEngines, engine];
        const columns = current.columns.map((column, index) =>
            index === columnIndex ? { ...column, activeEngine: engine, genePatch: undefined } : column);
        commitState({ ...current, activeEngines, columns });
        setSelectedColumn(columnIndex);
        setInfoText(`Column ${columnIndex + 1} · ${SSNN_ENGINE_LABELS[engine]}`);
    };

    const applyGenePatch = (columnIndex: number, patch: SsnnGenePatch) => {
        const genePatch = sanitizeSsnnGenePatch(patch);
        const current = stateRef.current;
        const column = current.columns[columnIndex];
        if (!genePatch || !column) return false;
        const columns = current.columns.map((settings, index) =>
            index === columnIndex ? { ...settings, genePatch } : settings);
        commitState({ ...current, columns });
        setSelectedColumn(columnIndex);
        setInfoText(`Column ${columnIndex + 1} · Sound genes applied${column.gain === 0 ? ' · Fader at zero' : ''}`);
        return true;
    };

    return (
        <div className="instrument ssnn-instrument ssnn-lab studio-scrollbar">
            <header className="ssnn-console-head">
                <div className="ssnn-lab-heading">
                    <div className="ssnn-lab-mark"><CircuitBoard aria-hidden="true" /></div>
                    <div>
                        <h2>Neural Sound Laboratory</h2>
                        <p>SSNN · 32 layers · 960 neurons</p>
                    </div>
                </div>
                <div className="ssnn-run-controls">
                    <SsnnSoundLab column={selectedColumn} columnCount={state.columns.length}
                        savedPatch={state.columns[selectedColumn]?.genePatch} onColumnChange={setSelectedColumn} onApply={applyGenePatch} />
                    <button
                        type="button"
                        aria-label={state.isEnabled ? 'Stop SSNN' : 'Run SSNN'}
                        onClick={() => { void toggleSsnnRun(); }}
                        className={'ssnn-lab-key ssnn-run-key' + (state.isEnabled ? ' is-running' : '')}
                    >
                        {state.isEnabled ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                        {state.isEnabled ? 'Stop SSNN' : 'Run SSNN'}
                    </button>
                    <button type="button" className="ssnn-lab-key" onClick={toggleMute} aria-pressed={muted}
                        title={muted ? 'Unmute SSNN output' : 'Mute SSNN output'}>
                        {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                        Mute
                    </button>
                    <label className="ssnn-preset-select"><span className="sr-only">Preset</span>
                        <select value={state.activePreset} onChange={event => {
                            const preset = presets.find(item => item.id === Number(event.currentTarget.value));
                            if (preset) applyPreset(preset);
                        }}>
                            {!presets.some(item => item.id === state.activePreset) && <option value={state.activePreset}>{state.presetName}</option>}
                            {presets.map(item => <option key={item.id} value={item.id}>
                                {item.id === state.activePreset ? state.presetName : item.name}
                            </option>)}
                        </select>
                    </label>
                    <div className="ssnn-readout">
                        Input <strong ref={neuralInputRef}>OFF</strong>
                    </div>
                    <div className="ssnn-readout">
                        Spikes <strong ref={spikeCountRef}>0</strong>
                    </div>
                </div>
            </header>

            <main className="ssnn-workbench">
                <div className="ssnn-monitor-stack">
                    <section className="instrument-panel ssnn-monitor" aria-label="Network activity" data-running={state.isEnabled && state.spikeVis}>
                        <header className="ssnn-monitor-header">
                            <h3>Network activity</h3>
                            <span>{state.isEnabled ? (state.spikeVis ? 'Running' : 'Display off') : 'Stopped'}</span>
                        </header>
                        <div className="ssnn-layer-scale" aria-hidden="true"><span>Layer 1</span><span>8</span><span>16</span><span>24</span><span>32</span></div>
                        <canvas ref={gridCanvasRef} width={640} height={420} aria-label="Spike activity by layer and neuron" />
                    </section>
                    <section className="instrument-panel ssnn-tape" aria-label="Tape buffers">
                        <header className="ssnn-monitor-header">
                            <h3>Tape buffers</h3>
                            <button type="button" className="ssnn-lab-key ssnn-tape-detail" aria-pressed={allTapeLayers}
                                onClick={() => setAllTapeLayers(!allTapeLayers)}>
                                {allTapeLayers ? 'Show 4 traces' : 'Show all 32'}
                            </button>
                        </header>
                        <canvas ref={waveCanvasRef} width={480} height={allTapeLayers ? 256 : 64}
                            data-layers={allTapeLayers ? 'all' : 'overview'}
                            aria-label={allTapeLayers ? 'All 32 tape buffer traces' : 'Tape buffer overview, four audio traces'} />
                    </section>
                    <LivingNeuralNetwork telemetry={telemetry} running={state.isEnabled && isSsnnAudioReady}
                        visible={state.spikeVis} expanded={inspectorOpen ?? localInspectorOpen}
                        threshold={state.balanceTh} onObserveNeuron={observeNeuron}
                        onExpandedChange={onInspectorOpenChange ?? setLocalInspectorOpen} />
                </div>

                <section className="instrument-panel ssnn-controls" aria-label="Network controls">
                    <h3>Network controls</h3>
                    <div className="ssnn-network-inputs">
                        <button type="button" className="ssnn-lab-key"
                            disabled={!state.isEnabled || !isSsnnAudioReady} aria-pressed={state.specListen}
                            onClick={() => { setMicNotice(''); setWorkstationListen(false); handleParameterChange('specListen', !state.specListen); }}
                            title="Opt in to microphone FFT learning while SSNN is running.">
                            <FileAudio aria-hidden="true" /> SpecListen
                        </button>
                        <button type="button" className="ssnn-lab-key"
                            aria-pressed={workstationListen} disabled={!isPlaying || !state.isEnabled || !isSsnnAudioReady || !workstationAnalyser}
                            onClick={() => { if (stateRef.current.specListen) handleParameterChange('specListen', false); setWorkstationListen(on => !on); }}>
                            <Headphones aria-hidden="true" /> Listen to Studio mix
                        </button>
                        {micNotice && <p role="status" className="ssnn-mic-notice">{micNotice}</p>}
                    </div>

                    <div className="ssnn-network-sliders">
                        {NETWORK_SLIDERS.map(slider => renderParamSlider(slider.key, slider.label, slider.min, slider.max, slider.step, slider.hint))}
                    </div>

                    <details className="ssnn-advanced">
                        <summary>Advanced</summary>
                        <div className="ssnn-network-sliders">
                            {ADVANCED_SLIDERS.map(slider => renderParamSlider(slider.key, slider.label, slider.min, slider.max, slider.step, slider.hint))}
                        </div>
                        <div className="ssnn-overlay-keys">
                            <button type="button" className="ssnn-lab-key" aria-pressed={state.spikeVis}
                                title="Show or hide neuron activity"
                                onClick={() => handleParameterChange('spikeVis', !state.spikeVis)}>SpikeVis</button>
                            <button type="button" className="ssnn-lab-key" aria-pressed={state.voiceAlloc}
                                title="Mark spikes routed to synthesis in the matrix"
                                onClick={() => handleParameterChange('voiceAlloc', !state.voiceAlloc)}>VoiceAlloc</button>
                        </div>

                    </details>
                </section>

                {/* 4. Right Engine Settings Panel */}
                <section className="instrument-panel ssnn-engines" aria-label="Engine settings">
                    <h3>Engine settings</h3>

                    {/* SpikeQ (Quantization Settings) */}
                    <div className="ssnn-engine-module ssnn-quantize">
                        <div className="flex items-center justify-between gap-2">
                            <span>Spike quantize</span>
                            <button
                                type="button"
                                className="ssnn-lab-key"
                                aria-label="Spike quantize"
                                aria-pressed={state.spikeQ}
                                onClick={() => handleParameterChange('spikeQ', !state.spikeQ)}
                            >
                                {state.spikeQ ? 'On' : 'Off'}
                            </button>
                        </div>

                        <details className="ssnn-quantize-options">
                            <summary>Quantize settings</summary>
                            <div className="mt-2 grid grid-cols-3 gap-2">
                                {QUANTIZE_FIELDS.map(({ key, label, min, max, step }) => (
                                    <label className="flex min-w-0 flex-col gap-0.5" key={key}>
                                        <span>{label}</span>
                                        <input type="number" min={min} max={max} step={step} key={state[key]}
                                            defaultValue={state[key]} className="w-full font-mono"
                                            onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                                            onBlur={event => {
                                                const input = event.currentTarget;
                                                if (input.validity.valid && Number.isFinite(input.valueAsNumber)) {
                                                    handleParameterChange(key, input.valueAsNumber);
                                                } else {
                                                    input.value = String(stateRef.current[key]);
                                                }
                                            }} />
                                    </label>
                                ))}
                            </div>
                        </details>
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
                    <div className="ssnn-engine-module">
                        <div className="flex gap-2 items-center">
                            <select
                                aria-label="Scala scale"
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
                    </div>

                    <section className="ssnn-engine-module" aria-label="DSP engine router">
                        <h3>DSP engine router</h3>
                        <div role="group" aria-label="Routing target" className="ssnn-route-target">
                            <span>Column</span>
                            {state.columns.map((_, index) => (
                                <button key={index} type="button" className="ssnn-lab-key"
                                    aria-label={`Route to column ${index + 1}`}
                                    aria-pressed={selectedColumn === index} onClick={() => setSelectedColumn(index)}>
                                    {index + 1}
                                </button>
                            ))}
                        </div>
                        <div className="ssnn-engine-grid">
                            {(Object.entries(SSNN_ENGINE_LABELS) as Array<[SSNNEngineType, string]>).map(([id, label]) => (
                                <button key={id} type="button" className="ssnn-lab-key ssnn-engine-route"
                                    aria-pressed={!state.columns[selectedColumn].genePatch && activeEngineConfig === id && state.activeEngines.includes(id)}
                                    title={`Use ${label} on column ${selectedColumn + 1}`}
                                    onClick={() => assignEngine(selectedColumn, id)}>
                                    {label}
                                    <span className="ssnn-route-lamp" aria-hidden="true" />
                                </button>
                            ))}
                        </div>
                    </section>

                    {state.columns[selectedColumn].genePatch && <div className="ssnn-engine-module">
                        <h3>Sound genes active</h3>
                        <p className="ssnn-gene-route-note">Open Match sound to edit or audition this patch.</p>
                    </div>}
                    {!state.columns[selectedColumn].genePatch && <div className="ssnn-engine-module ssnn-engine-parameters">
                        <h3>{SSNN_ENGINE_LABELS[activeEngineConfig]} parameters</h3>
                        <div className="flex flex-col gap-2.5 flex-1 justify-start">
                            {/* Render different parameter sliders depending on selected config */}
                            {activeEngineConfig === 'pulse' && (
                                <>
                                    <div className="text-[10px] text-slate-400 leading-normal">
                                        Decay sets how long each pulse rings out.
                                    </div>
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
                                    {renderParamSlider('buffLen', 'Grain window (samples)', 1000, 50000, 500)}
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
                                    {renderParamSlider('decayFact', 'Delay feedback factor', 0.01, 1, 0.01)}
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
                    </div>}
                </section>
            </main>

            <footer className="ssnn-output">
                <section className="ssnn-mixer-bank" aria-label="Spectral mixer">
                    <div className="ssnn-mixer-heading">
                        <h3>Spectral mixer</h3>
                        {renderParamSlider('spectralShift', 'Spectral shift', 0, 10, 1, 'Change the tone from soft to bright while keeping the phrase.')}
                    </div>
                    <div className="ssnn-mixer-strips">
                        {state.columns.map((column, index) => (
                            <div className="ssnn-channel-strip" key={index}>
                                <h4><button type="button" className="ssnn-lab-key ssnn-column-key"
                                    aria-pressed={selectedColumn === index} onClick={() => setSelectedColumn(index)}>
                                    Column {index + 1}
                                </button></h4>
                                <div className="ssnn-strip-controls">
                                    <div className="ssnn-strip-gain">
                                        <input type="range" aria-label={'Column ' + (index + 1) + ' gain'}
                                            className="ssnn-vertical-fader" min={0} max={1.5} step={0.05}
                                            value={column.gain}
                                            onChange={event => handleColumnChange(index, 'gain', event.currentTarget.valueAsNumber)} />
                                        <div className="ssnn-strip-meter" aria-hidden="true" title="Measured column output">
                                            <span ref={node => { channelMeterNodes.current[index] = node; }} />
                                        </div>
                                    </div>
                                    <div className="ssnn-strip-routing">
                                        <select value={column.genePatch ? 'gene' : column.activeEngine} aria-label={'Column ' + (index + 1) + ' engine'}
                                            onChange={event => assignEngine(index, event.currentTarget.value as SSNNEngineType)}>
                                            {column.genePatch && <option value="gene">Sound genes</option>}
                                            {(Object.entries(SSNN_ENGINE_LABELS) as Array<[SSNNEngineType, string]>).map(([id, label]) => (
                                                <option key={id} value={id}>{label}</option>
                                            ))}
                                        </select>
                                        <div className="ssnn-modulation-keys">
                                            <button type="button" className="ssnn-lab-key" aria-pressed={column.gainMod}
                                                aria-label={'Column ' + (index + 1) + ' gain modulation'} title="Gain modulation"
                                                onClick={() => handleColumnChange(index, 'gainMod', !column.gainMod)}>GM</button>
                                            <button type="button" className="ssnn-lab-key" aria-pressed={column.pitchMod}
                                                aria-label={'Column ' + (index + 1) + ' pitch modulation'} title="Pitch modulation"
                                                onClick={() => handleColumnChange(index, 'pitchMod', !column.pitchMod)}>PM</button>
                                        </div>
                                    </div>
                                </div>
                                <output>{column.gain.toFixed(2)}</output>
                            </div>
                        ))}
                        <div className="ssnn-channel-strip ssnn-master-strip">
                            <h4>Main gain</h4>
                            <div className="ssnn-strip-gain">
                                <input type="range" aria-label="Main gain" className="ssnn-vertical-fader"
                                    min={0} max={1.5} step={0.02} value={state.mgain}
                                    onChange={event => handleParameterChange('mgain', event.currentTarget.valueAsNumber)} />
                                <div className="ssnn-strip-meter" title="Measured SSNN output" aria-hidden="true">
                                    <span ref={masterMeterNode} />
                                </div>
                            </div>
                            <output>{state.mgain.toFixed(2)}</output>
                        </div>
                    </div>
                </section>
                <section className="ssnn-memory-bank" aria-label="Preset memory">
                    <h3>Preset memory</h3>
                    <div className="ssnn-memory-grid">
                        {Array.from({ length: 12 }, (_, index) => {
                            const id = index + 1;
                            const preset = presets.find(item => item.id === id);
                            return (
                                <button key={id} type="button" className="ssnn-lab-key"
                                    data-empty={!preset}
                                    aria-label={preset ? 'Preset ' + id + ': ' + preset.name : 'Empty preset slot ' + id}
                                    aria-pressed={state.activePreset === id}
                                    onClick={() => {
                                        if (preset) {
                                            applyPreset(preset);
                                        } else {
                                            const emptyPreset = { id, name: 'UserPreset_' + id, state: createDefaultSSNNState() };
                                            savePreset(emptyPreset);
                                            setPresets(loadAllPresets());
                                            applyPreset(emptyPreset);
                                        }
                                    }}>
                                    {id}
                                </button>
                            );
                        })}
                    </div>
                    <div className="ssnn-memory-actions">
                        <button type="button" className="ssnn-lab-key" onClick={handleSavePreset} title="Save current patch to the selected slot">
                            <Save aria-hidden="true" /> Save slot
                        </button>
                        {onOpenPreset && <button type="button" className="ssnn-lab-key" onClick={onOpenPreset}>Import</button>}
                        {onSavePresetFile && <button type="button" className="ssnn-lab-key" onClick={onSavePresetFile}>Export</button>}
                        <button type="button" className="ssnn-lab-key" onClick={handleDuplicatePreset} title="Duplicate preset">
                            <RefreshCw aria-hidden="true" /> Duplicate
                        </button>
                    </div>
                </section>
            </footer>
            {infoText && <span className="ssnn-run-status" role="status">{infoText}</span>}
            {presetDrafts && <details className="ssnn-advanced ssnn-drafts" open>
                <summary>Preset drafts</summary>
                {presetDrafts}
            </details>}
        </div>
    );

    // Helper for rendering parameters slider inside details block
    function renderParamSlider(key: NumericSsnnParameter, label: string, min: number, max: number, step: number, hint?: string) {
        const value = state[key];
        return (
            <label className="ssnn-range-row" key={key} title={hint}>
                <span>
                    <span>{label}</span>
                    <output>{value.toFixed(step >= 1 ? 0 : step >= 0.1 ? 1 : 2)}</output>
                </span>
                <input
                    type="range"
                    aria-label={label}
                    min={min}
                    max={max}
                    step={step}
                    value={value}
                    style={{ '--ssnn-range-value': `${(value - min) / (max - min) * 100}%` } as React.CSSProperties}
                    onChange={event => handleParameterChange(key, event.currentTarget.valueAsNumber)}
                />
                {key === 'spectralShift' && <span className="ssnn-spectrum-endpoints"><span>Soft</span><span>Bright</span></span>}
            </label>
        );
    }
}

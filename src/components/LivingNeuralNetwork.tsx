'use client';

import dynamic from 'next/dynamic';
import { Component, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, Sparkles, Sprout, X } from 'lucide-react';
import { SSNN_LAYERS, SSNN_NEURONS_PER_LAYER } from '@/lib/ssnn/engine';
import { NETWORK_BURST_COOLDOWN_MS, NETWORK_BURST_DURATION_MS, SPECIMEN_NUCLEUS_UV, readNetworkBurst } from '@/lib/ssnn/networkBurst';
import { isSpecimenAnchors, readNetworkSelection, specimenPath, type SpecimenAnchors, type SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';
import { GARDEN3D } from '@/lib/studio/gardenDesignTokens';
import NeuronScope from './NeuronScope';
import '@/styles/optical-key.css';
import styles from './LivingNeuralNetwork.module.css';

export type { SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';

const Scene = dynamic(() => import('./LivingNeuralNetworkScene'), {
    ssr: false,
    loading: () => <p className={styles.loading} role="status">Loading 3D inspector…</p>,
});
const layers = Array.from({ length: SSNN_LAYERS }, (_, index) => index);
const neurons = Array.from({ length: SSNN_NEURONS_PER_LAYER }, (_, index) => index);

type Selection = { layer: number; neuron?: number };

type PreviewProps = {
    telemetry: RefObject<SsnnTelemetryFrame | null>;
    active: boolean;
    effects: boolean;
    anchors?: SpecimenAnchors;
    selection?: Selection;
    onSelect?: (selection: Selection) => void;
};

type InspectorProps = {
    telemetry: PreviewProps['telemetry'];
    running: boolean;
    visible?: boolean;
    expanded: boolean;
    threshold: number;
    onObserveNeuron: (index: number) => void;
    onExpandedChange: (expanded: boolean) => void;
};

type Burst = NonNullable<ReturnType<typeof readNetworkBurst>> & { start: number };
const motionPreference = '(prefers-reduced-motion: reduce)';
const getMotionPreference = () => window.matchMedia(motionPreference).matches;
const getServerMotionPreference = () => true;

function subscribeToMotionPreference(listener: () => void) {
    const query = window.matchMedia(motionPreference);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
}

function fitSpecimen(width: number, height: number, aspect: number, cover: boolean) {
    const innerWidth = cover ? Math.max(width, height * aspect) : Math.min(width, height * aspect);
    const innerHeight = innerWidth / aspect;
    return ([u, v]: readonly [number, number]): [number, number] => [
        (width - innerWidth) / 2 + u * innerWidth,
        (height - innerHeight) / 2 + v * innerHeight,
    ];
}

function drawBurst(ctx: CanvasRenderingContext2D, point: ReturnType<typeof fitSpecimen>, anchors: SpecimenAnchors, burst: Burst, now: number) {
    const progress = (now - burst.start) / NETWORK_BURST_DURATION_MS;
    const fade = (1 - progress) ** 1.5 * (0.4 + 0.6 * burst.energy);
    const expansion = 1 - (1 - progress) ** 2;
    const [centerX, centerY] = point(SPECIMEN_NUCLEUS_UV);
    const radius = 16 + 23 * expansion;

    ctx.save();
    ctx.globalAlpha = fade * 0.76;
    const glow = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, radius);
    glow.addColorStop(0, '#ffe3a0');
    glow.addColorStop(0.36, '#fbbf595d');
    glow.addColorStop(1, '#e6a65200');
    ctx.fillStyle = glow;
    ctx.fillRect(centerX - radius, centerY - radius, radius * 2, radius * 2);

    ctx.globalAlpha = fade;
    ctx.strokeStyle = GARDEN3D.amber;
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const id of burst.neurons) {
        const [x, y] = point(anchors.uv[id]);
        const angle = Math.atan2(y - centerY, x - centerX) + (id % 5 - 2) * 0.18;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        const travel = expansion * (9 + id % 17);
        const streak = 1 + (1 - progress) * (3 + id % 4);
        ctx.moveTo(x + dx * travel, y + dy * travel);
        ctx.lineTo(x + dx * (travel + streak), y + dy * (travel + streak));
    }
    ctx.stroke();
    ctx.restore();
}

function drawNetwork(ctx: CanvasRenderingContext2D, width: number, height: number, anchors: SpecimenAnchors | undefined, frame: SsnnTelemetryFrame | null, cover: boolean, selection?: Selection, burst?: Burst, now = 0) {
    ctx.clearRect(0, 0, width, height);
    if (!anchors) return;
    const point = fitSpecimen(width, height, anchors.camera.width / anchors.camera.height, cover);
    if (burst) drawBurst(ctx, point, anchors, burst, now);
    const highlighted = selection ? selection.layer * SSNN_NEURONS_PER_LAYER : -SSNN_NEURONS_PER_LAYER;
    const firedIndices = new Set(frame?.spikes);
    const show = new Set(firedIndices);
    for (const id of neurons) if (selection) show.add(highlighted + id);
    for (const index of show) {
        const isSelected = selection?.neuron !== undefined && index === highlighted + selection.neuron;
        const fired = firedIndices.has(index);
        const [x, y] = point(anchors.uv[index]);
        const radius = isSelected ? 4 : fired ? 1.7 : 1.2;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = isSelected ? GARDEN3D.amber : fired ? GARDEN3D.sprout : GARDEN3D.sage;
        ctx.globalAlpha = isSelected ? 1 : fired ? 0.9 : 0.68;
        if (isSelected || fired) {
            ctx.shadowColor = isSelected ? GARDEN3D.amber : GARDEN3D.chlorophyll;
            ctx.shadowBlur = isSelected ? 9 : 4;
        }
        ctx.fill();
        ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;
}

function NetworkPreview({ telemetry, active, effects, anchors, selection, onSelect }: PreviewProps) {
    const canvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const element = canvas.current;
        const context = element?.getContext('2d');
        if (!element || !context) return;
        let last: SsnnTelemetryFrame | null | undefined;
        let burst: Burst | undefined;
        let lastBurstAt = -Infinity;

        const paint = (force = false) => {
            const frame = active ? telemetry.current : null;
            const now = performance.now();
            const changed = frame !== last;
            if (changed && effects && frame && now - lastBurstAt >= NETWORK_BURST_COOLDOWN_MS) {
                const next = readNetworkBurst(frame);
                if (next) {
                    burst = { ...next, start: now };
                    lastBurstAt = now;
                }
            }
            if (!force && !changed && !burst) return;
            if (burst && (!frame || now - burst.start >= NETWORK_BURST_DURATION_MS)) burst = undefined;
            last = frame;
            const width = element.clientWidth;
            const height = element.clientHeight;
            if (width === 0 || height === 0) return;
            const ratio = Math.min(window.devicePixelRatio || 1, 1.6);
            const pixelWidth = Math.ceil(width * ratio);
            const pixelHeight = Math.ceil(height * ratio);
            if (element.width !== pixelWidth || element.height !== pixelHeight) {
                element.width = pixelWidth;
                element.height = pixelHeight;
            }
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            drawNetwork(context, width, height, anchors, frame, !onSelect, selection, burst, now);
        };
        paint(true);
        const observer = new ResizeObserver(() => paint(true));
        observer.observe(element);
        const timer = active ? window.setInterval(paint, 33) : undefined;
        return () => {
            observer.disconnect();
            window.clearInterval(timer);
        };
    }, [active, anchors, effects, onSelect, selection, telemetry]);

    return (
        <div className={styles.artwork}>
            <div className={styles.poster} />
            <canvas
                ref={canvas}
                aria-hidden="true"
                onClick={onSelect && anchors ? event => {
                    const { x, y, width, height } = event.currentTarget.getBoundingClientRect();
                    const pointerX = event.clientX - x;
                    const pointerY = event.clientY - y;
                    const point = fitSpecimen(width, height, anchors.camera.width / anchors.camera.height, false);
                    let nearest = 17;
                    let candidate: Selection | undefined;
                    anchors.uv.forEach((position, index) => {
                        const [neuronX, neuronY] = point(position);
                        const distance = Math.hypot(pointerX - neuronX, pointerY - neuronY);
                        if (distance >= nearest) return;
                        nearest = distance;
                        candidate = {
                            layer: Math.floor(index / SSNN_NEURONS_PER_LAYER),
                            neuron: index % SSNN_NEURONS_PER_LAYER,
                        };
                    });
                    if (candidate) onSelect(candidate);
                } : undefined}
            />
        </div>
    );
}

class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode; onFail: () => void }, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch() {
        this.props.onFail();
    }

    render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

function SelectionMeasurements({ telemetry, active, selection }: Pick<PreviewProps, 'telemetry' | 'active'> & { selection: Selection }) {
    const activity = useRef<HTMLOutputElement>(null);
    const spikes = useRef<HTMLOutputElement>(null);

    useEffect(() => {
        const paint = () => {
            const frame = active ? telemetry.current : null;
            const reading = readNetworkSelection(frame, selection.layer, selection.neuron);
            if (activity.current) activity.current.value = frame ? `${Math.round(reading.activity * 100)}%` : '—';
            if (spikes.current) spikes.current.value = frame ? String(reading.spikes) : '—';
        };
        paint();
        if (!active) return;
        const timer = window.setInterval(paint, 100);
        return () => window.clearInterval(timer);
    }, [active, selection, telemetry]);

    return (
        <dl className={styles.readings}>
            <div><dt>Activity</dt><dd><output ref={activity} aria-label="Selected activity" aria-live="off">—</output></dd></div>
            <div><dt>Spikes this tick</dt><dd><output ref={spikes} aria-label="Selected spikes this tick" aria-live="off">—</output></dd></div>
        </dl>
    );
}

export default function LivingNeuralNetwork({ telemetry, running, visible = true, expanded, threshold, onObserveNeuron, onExpandedChange }: InspectorProps) {
    const trigger = useRef<HTMLButtonElement>(null);
    const close = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const layerId = useId();
    const neuronId = useId();
    const [showScene, setShowScene] = useState(true);
    const [canShowScene, setCanShowScene] = useState(true);
    const [showEffects, setShowEffects] = useState(true);
    const reduceMotion = useSyncExternalStore(subscribeToMotionPreference, getMotionPreference, getServerMotionPreference);
    const effects = showEffects && !reduceMotion;
    const [selection, setSelection] = useState<Selection>({ layer: 3 });
    const [anchors, setAnchors] = useState<SpecimenAnchors>();
    const selectedNeuron = selection.neuron ?? 0;
    const observedIndex = selection.layer * SSNN_NEURONS_PER_LAYER + selectedNeuron;
    const neuronLabel = "Layer " + (selection.layer + 1) + " · Neuron " + (selectedNeuron + 1);

    useEffect(() => {
        const controller = new AbortController();
        void fetch(specimenPath + '-anchors.json', { signal: controller.signal })
            .then(response => response.ok ? response.json() : null)
            .then(value => {
                if (isSpecimenAnchors(value)) setAnchors(value);
                else setCanShowScene(false);
            })
            .catch(() => { if (!controller.signal.aborted) setCanShowScene(false); });
        return () => controller.abort();
    }, []);

    useEffect(() => onObserveNeuron(observedIndex), [observedIndex, onObserveNeuron]);
    const handleSceneFailure = useCallback(() => setCanShowScene(false), []);
    const active = running && visible;
    const status = !running ? 'Stopped' : visible ? 'Live activity' : 'Display off';

    useEffect(() => {
        const panel = dialog.current;
        if (!panel) return;
        if (expanded && !panel.open) {
            panel.showModal();
            close.current?.focus();
        } else if (!expanded && panel.open) {
            panel.close();
            trigger.current?.focus();
        }
    }, [expanded]);

    const fallback = <NetworkPreview telemetry={telemetry} active={active} effects={effects} anchors={anchors} selection={selection} onSelect={setSelection} />;
    const view3d = showScene && canShowScene;

    return (
        <section className={styles.panel} aria-label="Living Neural Network" data-ssnn-inspector="compact">
            <div className={styles.panelHeader}>
                <h3><Sprout size={16} aria-hidden="true" /> Living Neural Network</h3>
                <button ref={trigger} type="button" className="optical-key optical-key--fit" aria-haspopup="dialog" aria-expanded={expanded} onClick={() => onExpandedChange(true)}>
                    Expand inspector <ArrowUpRight size={15} aria-hidden="true" />
                </button>
            </div>
            <div className={styles.previewGrid}>
                <div className={styles.condensed}>
                    <NetworkPreview telemetry={telemetry} active={active && !expanded} effects={effects} anchors={anchors} />
                </div>
                <NeuronScope active={active && !expanded} telemetry={telemetry} threshold={threshold} index={observedIndex} label={neuronLabel} />
            </div>

            <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} data-ssnn-inspector="expanded"
                onCancel={event => { event.preventDefault(); onExpandedChange(false); }}>
                {expanded && <>
                    <header className={styles.dialogHeader}>
                        <div>
                            <h2 id={titleId}>Living Neural Network</h2>
                            <p><span className={styles.status} data-active={active} data-ssnn-inspector-source>{status}</span> · {SSNN_LAYERS} layers · {SSNN_LAYERS * SSNN_NEURONS_PER_LAYER} neurons</p>
                        </div>
                        <button ref={close} type="button" className="optical-key optical-key--square" aria-label="Close inspector" onClick={() => onExpandedChange(false)}>
                            <X size={18} aria-hidden="true" />
                        </button>
                    </header>
                    <div className={styles.toolbar} role="group" aria-label="Inspector controls">
                        <button type="button" className="optical-key optical-key--tab" aria-pressed={!view3d} onClick={() => setShowScene(false)}>2D</button>
                        <button type="button" className="optical-key optical-key--tab" aria-pressed={view3d} onClick={() => setShowScene(true)} disabled={!canShowScene}>3D</button>
                        {!reduceMotion && <button type="button" className="optical-key optical-key--fit" aria-pressed={effects}
                            onClick={() => setShowEffects(enabled => !enabled)}>
                            <Sparkles size={14} aria-hidden="true" /> Spike effects
                        </button>}
                        <span>{view3d ? 'Drag to orbit · scroll to zoom' : canShowScene ? 'Select a neuron in the image' : '3D unavailable · 2D inspection active'}</span>
                    </div>
                    <div className={styles.sceneGrid}>
                        <div className={styles.scene} data-ssnn-inspector-view={view3d ? '3d' : '2d'}>
                            {view3d ? (
                                <SceneBoundary fallback={fallback} onFail={handleSceneFailure}>
                                    <Scene telemetry={telemetry} active={active} effects={effects} anchors={anchors} selection={selection} onSelect={setSelection} onUnavailable={handleSceneFailure} />
                                </SceneBoundary>
                            ) : fallback}
                        </div>
                        <NeuronScope active={active} telemetry={telemetry} threshold={threshold} index={observedIndex} label={neuronLabel} />
                    </div>
                    <div className={styles.details}>
                        <div className={styles.selection}>
                            <div>
                                <label htmlFor={layerId}>Layer</label>
                                <select id={layerId} value={selection.layer} onChange={event => setSelection({ layer: Number(event.target.value) })}>
                                    {layers.map(layer => <option key={layer} value={layer}>Layer {layer + 1}</option>)}
                                </select>
                            </div>
                            <div>
                                <label htmlFor={neuronId}>Neuron</label>
                                <select id={neuronId} value={selection.neuron ?? ''} onChange={event => {
                                    const value = event.target.value;
                                    setSelection({ layer: selection.layer, neuron: value === '' ? undefined : Number(value) });
                                }}>
                                    <option value="">All neurons</option>
                                    {neurons.map(neuron => <option key={neuron} value={neuron}>Neuron {neuron + 1}</option>)}
                                </select>
                            </div>
                        </div>
                        <SelectionMeasurements telemetry={telemetry} active={active} selection={selection} />
                    </div>
                    <p className={styles.legend}>Lights mark live spikes. Choose a neuron to follow its voltage and reset.</p>
                </>}
            </dialog>
        </section>
    );
}

'use client';

import dynamic from 'next/dynamic';
import { Component, useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, Sprout, X } from 'lucide-react';
import { SSNN_LAYERS, SSNN_NEURONS_PER_LAYER } from '@/lib/ssnn/engine';
import { layerCurves, neuronPositions, pointOnLayer, readNetworkSelection, type SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';
import { GARDEN3D, GARDEN3D_MATERIALS } from '@/lib/studio/gardenDesignTokens';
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
    selection?: Selection;
    onSelect?: (selection: Selection) => void;
};

type InspectorProps = {
    telemetry: PreviewProps['telemetry'];
    running: boolean;
    visible?: boolean;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
};

function projection(width: number, height: number) {
    const scaleX = Math.max(1, (width - 26) / 11.7);
    const scaleY = Math.min(scaleX * 1.2, Math.max(1, (height - 16) / 4.15));
    return ([x, y, z]: readonly [number, number, number]): [number, number] => [
        width * 0.5 + x * scaleX,
        height * 0.52 - (y + z * 0.15) * scaleY,
    ];
}

function drawNetwork(ctx: CanvasRenderingContext2D, width: number, height: number, frame: SsnnTelemetryFrame | null, selection?: Selection) {
    const point = projection(width, height);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';

    const activityByLayer = new Uint8Array(SSNN_LAYERS);
    for (const index of frame?.spikes ?? []) activityByLayer[Math.floor(index / SSNN_NEURONS_PER_LAYER)] = 1;

    for (const [layer, [start, first, second, end]] of layerCurves.entries()) {
        const selected = selection?.layer === layer;
        const fired = activityByLayer[layer] === 1;
        ctx.beginPath();
        ctx.moveTo(...point(start));
        ctx.bezierCurveTo(...point(first), ...point(second), ...point(end));
        ctx.strokeStyle = selected ? GARDEN3D.amber : fired ? GARDEN3D.brassDeep : GARDEN3D.brassShadow;
        ctx.globalAlpha = selected ? 1 : fired ? 0.88 : 0.61;
        ctx.lineWidth = selected ? 1.8 : layer % 4 === 0 ? 1.15 : 0.7;
        ctx.stroke();

        if (layer % 3 !== 0) continue;
        const [tipX, tipY] = point(end);
        ctx.save();
        ctx.translate(tipX, tipY);
        ctx.rotate((layer % 2 === 0 ? 1 : -1) * (0.24 + layer % 5 * 0.14));
        const leafLength = Math.min(21, width * 0.045);
        const green = ctx.createLinearGradient(0, -4, 0, 4);
        green.addColorStop(0, GARDEN3D.bark);
        green.addColorStop(0.44, fired ? GARDEN3D_MATERIALS.leaf.color : GARDEN3D_MATERIALS.moss.dry);
        green.addColorStop(1, GARDEN3D_MATERIALS.leaf.deep);
        ctx.beginPath();
        ctx.moveTo(-leafLength * 0.42, 0);
        ctx.quadraticCurveTo(0, -7, leafLength * 0.58, 0);
        ctx.quadraticCurveTo(0, 5, -leafLength * 0.42, 0);
        ctx.fillStyle = green;
        ctx.globalAlpha = 1;
        ctx.fill();
        ctx.restore();
    }

    const [centerX, centerY] = point([0, -0.2, 0]);
    const firing = activityByLayer.some(Boolean);
    const radius = height > 140 ? 12 : 8;
    const core = ctx.createRadialGradient(centerX - radius * 0.3, centerY - radius * 0.3, 1, centerX, centerY, radius);
    core.addColorStop(0, firing ? GARDEN3D.bone : GARDEN3D_MATERIALS.seed.color);
    core.addColorStop(0.4, firing ? GARDEN3D.amber : GARDEN3D.brassDeep);
    core.addColorStop(1, GARDEN3D.brassShadow);
    ctx.globalAlpha = 1;
    ctx.shadowColor = GARDEN3D.brass;
    ctx.shadowBlur = firing ? 14 : 0;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.fillStyle = core;
    ctx.fill();
    ctx.shadowBlur = 0;

    if (selection) {
        const first = selection.layer * SSNN_NEURONS_PER_LAYER;
        for (const neuron of neurons) {
            const index = first + neuron;
            const [x, y] = point(neuronPositions[index]);
            const isSelected = selection.neuron === neuron;
            const strength = frame?.activity[index] ?? 0;
            ctx.beginPath();
            ctx.arc(x, y, isSelected ? 4.8 : 1.9, 0, Math.PI * 2);
            ctx.fillStyle = isSelected ? GARDEN3D.amber : strength > 0.2 ? GARDEN3D.sprout : GARDEN3D.lichenText;
            ctx.fill();
        }
    }

    const spikes = new Set(frame?.spikes);
    ctx.fillStyle = GARDEN3D.sprout;
    for (const index of spikes) {
        const position = neuronPositions[index];
        if (!position) continue;
        const [x, y] = point(position);
        ctx.beginPath();
        ctx.arc(x, y, selection ? 2.2 : 1.4, 0, Math.PI * 2);
        ctx.fill();
    }
}

function NetworkPreview({ telemetry, active, selection, onSelect }: PreviewProps) {
    const canvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const element = canvas.current;
        const context = element?.getContext('2d');
        if (!element || !context) return;
        let last: SsnnTelemetryFrame | null | undefined;

        const paint = (force = false) => {
            const frame = active ? telemetry.current : null;
            if (!force && frame === last) return;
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
            drawNetwork(context, width, height, frame, selection);
        };
        paint(true);
        const observer = new ResizeObserver(() => paint(true));
        observer.observe(element);
        const timer = active ? window.setInterval(paint, 33) : undefined;
        return () => {
            observer.disconnect();
            window.clearInterval(timer);
        };
    }, [active, selection, telemetry]);

    return (
        <canvas
            ref={canvas}
            aria-hidden="true"
            onClick={onSelect ? event => {
                const { x, y, width, height } = event.currentTarget.getBoundingClientRect();
                const pointerX = event.clientX - x;
                const pointerY = event.clientY - y;
                const point = projection(width, height);
                let nearest = 14;
                let candidate: Selection | undefined;

                for (const layer of layers) {
                    for (const distance of [0.44, 0.6, 0.75, 0.9, 1]) {
                        const [layerX, layerY] = point(pointOnLayer(layer, distance));
                        const d = Math.hypot(pointerX - layerX, pointerY - layerY);
                        if (d >= nearest) continue;
                        nearest = d;
                        candidate = { layer };
                    }
                }
                if (selection) {
                    const offset = selection.layer * SSNN_NEURONS_PER_LAYER;
                    let nearestNeuron = 6;
                    for (const neuron of neurons) {
                        const [neuronX, neuronY] = point(neuronPositions[offset + neuron]);
                        const d = Math.hypot(pointerX - neuronX, pointerY - neuronY);
                        if (d >= nearestNeuron) continue;
                        nearestNeuron = d;
                        candidate = { layer: selection.layer, neuron };
                    }
                }
                if (candidate) onSelect(candidate);
            } : undefined}
        />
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

export default function LivingNeuralNetwork({ telemetry, running, visible = true, expanded, onExpandedChange }: InspectorProps) {
    const trigger = useRef<HTMLButtonElement>(null);
    const close = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const layerId = useId();
    const neuronId = useId();
    const [showScene, setShowScene] = useState(true);
    const [canShowScene, setCanShowScene] = useState(true);
    const [selection, setSelection] = useState<Selection>({ layer: 0 });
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

    const fallback = <NetworkPreview telemetry={telemetry} active={active} selection={selection} onSelect={setSelection} />;
    const view3d = showScene && canShowScene;

    return (
        <section className={styles.panel} aria-label="Living Neural Network" data-ssnn-inspector="compact">
            <div className={styles.panelHeader}>
                <h3><Sprout size={16} aria-hidden="true" /> Living Neural Network</h3>
                <button ref={trigger} type="button" className="optical-key optical-key--fit" aria-haspopup="dialog" aria-expanded={expanded} onClick={() => onExpandedChange(true)}>
                    Expand inspector <ArrowUpRight size={15} aria-hidden="true" />
                </button>
            </div>
            <div className={styles.condensed}>
                <NetworkPreview telemetry={telemetry} active={active} />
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
                    <div className={styles.toolbar} role="group" aria-label="Inspector view">
                        <button type="button" className="optical-key optical-key--tab" aria-pressed={!view3d} onClick={() => setShowScene(false)}>2D</button>
                        <button type="button" className="optical-key optical-key--tab" aria-pressed={view3d} onClick={() => setShowScene(true)} disabled={!canShowScene}>3D</button>
                        <span>{view3d ? 'Drag to orbit · scroll to zoom' : canShowScene ? 'Select a branch or a neuron' : '3D unavailable · 2D inspection active'}</span>
                    </div>
                    <div className={styles.scene} data-ssnn-inspector-view={view3d ? '3d' : '2d'}>
                        {view3d ? (
                            <SceneBoundary fallback={fallback} onFail={handleSceneFailure}>
                                <Scene telemetry={telemetry} active={active} selection={selection} onSelect={setSelection} onUnavailable={handleSceneFailure} />
                            </SceneBoundary>
                        ) : fallback}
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
                    <p className={styles.legend}>Branches group layers. Lights show measured firing events.</p>
                </>}
            </dialog>
        </section>
    );
}

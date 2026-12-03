'use client';

import { useEffect, useRef, type RefObject } from 'react';
import type { NeuronSample, SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';
import { GARDEN3D } from '@/lib/studio/gardenDesignTokens';
import styles from './LivingNeuralNetwork.module.css';

function drawScope(context: CanvasRenderingContext2D, width: number, height: number, samples: readonly NeuronSample[], threshold: number) {
    const left = 8;
    const right = width - 8;
    const top = 14;
    const bottom = height - 12;
    const range = Math.max(0.1, threshold * 1.38, ...samples.map(sample => sample.voltage * 1.07));
    const y = (voltage: number) => bottom - (voltage / range) * (bottom - top);
    context.clearRect(0, 0, width, height);

    context.strokeStyle = GARDEN3D.seam;
    context.globalAlpha = 0.62;
    context.beginPath();
    for (let row = 0; row <= 4; row++) {
        const position = top + (bottom - top) * (row / 4);
        context.moveTo(left, position);
        context.lineTo(right, position);
    }
    for (let column = 0; column <= 8; column++) {
        const position = left + (right - left) * (column / 8);
        context.moveTo(position, top);
        context.lineTo(position, bottom);
    }
    context.stroke();
    context.globalAlpha = 1;

    context.setLineDash([5, 4]);
    context.strokeStyle = GARDEN3D.sprout;
    context.beginPath();
    context.moveTo(left, y(threshold));
    context.lineTo(right, y(threshold));
    context.stroke();
    context.setLineDash([]);
    context.fillStyle = GARDEN3D.sprout;
    context.font = '11px system-ui';
    context.fillText('Threshold', left + 4, Math.max(12, y(threshold) - 5));

    const display = samples.slice(-64);
    if (display.length === 0) return;
    const step = (right - left) / 63;
    const origin = right - step * (display.length - 1);

    context.lineWidth = 1.65;
    context.lineJoin = 'round';
    context.strokeStyle = GARDEN3D.amber;
    context.shadowColor = GARDEN3D.brass;
    context.shadowBlur = 5;
    context.beginPath();
    display.forEach(({ voltage, fired }, index) => {
        const x = origin + step * index;
        if (index === 0) context.moveTo(x, y(voltage));
        else context.lineTo(x, y(voltage));
        if (fired) context.lineTo(x, bottom);
    });
    context.stroke();
    context.shadowBlur = 0;
    context.fillStyle = GARDEN3D.amber;
    for (let index = 0; index < display.length; index++) {
        if (!display[index].fired) continue;
        context.beginPath();
        context.arc(origin + step * index, y(display[index].voltage), 2.2, 0, Math.PI * 2);
        context.fill();
    }
}

type Props = {
    active: boolean;
    telemetry: RefObject<SsnnTelemetryFrame | null>;
    threshold: number;
    index: number;
    label: string;
};

export default function NeuronScope({ active, telemetry, threshold, index, label }: Props) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const voltage = useRef<HTMLOutputElement>(null);
    useEffect(() => {
        const element = canvas.current;
        const context = element?.getContext('2d');
        if (!element || !context) return;
        let last: SsnnTelemetryFrame | null | undefined;
        const paint = (force = false) => {
            const frame = active ? telemetry.current : null;
            if (!force && frame === last) return;
            last = frame;
            const { clientWidth: width, clientHeight: height } = element;
            if (width < 20 || height < 30) return;
            const ratio = Math.min(window.devicePixelRatio || 1, 2);
            const pixelWidth = Math.round(width * ratio);
            const pixelHeight = Math.round(height * ratio);
            if (element.width !== pixelWidth || element.height !== pixelHeight) {
                element.width = pixelWidth;
                element.height = pixelHeight;
            }
            const samples = frame?.trace?.index === index ? frame.trace.samples : [];
            const latest = samples.at(-1);
            element.dataset.neuronSamples = String(samples.length);
            element.dataset.neuronResets = String(samples.filter(sample => sample.fired).length);
            if (voltage.current) voltage.current.value = latest ? (latest.fired ? 0 : latest.voltage).toFixed(2) : '—';
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            drawScope(context, width, height, samples, threshold);
        };
        paint(true);
        const observer = new ResizeObserver(() => paint(true));
        observer.observe(element);
        const timer = active ? window.setInterval(paint, 40) : undefined;
        return () => {
            observer.disconnect();
            window.clearInterval(timer);
        };
    }, [active, index, telemetry, threshold]);

    return (
        <section className={styles.scope} aria-label="Neuron model">
            <header className={styles.scopeHeading}>
                <h3>Neuron model</h3>
                <span>{label}</span>
            </header>
            <canvas ref={canvas} aria-label="Live membrane potential, normalized voltage over simulation steps. Dots mark spikes and the signal drops to zero on reset." />
            <div className={styles.scopeLegend}>
                <span>Voltage <output ref={voltage} aria-live="off" aria-label="Selected neuron voltage">—</output></span>
                <span className={styles.scopeReset}>Spike &amp; reset</span>
            </div>
        </section>
    );
}

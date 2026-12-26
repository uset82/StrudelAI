'use client';

import { useEffect, useId, useRef } from 'react';
import styles from '../VoiceLab.module.css';

/** Magnitude of the Voice graph's second-order high/low cut biquad. */
function magnitude(hz: number, cutoff: number, highpass: boolean, rate: number) {
    const w = 2 * Math.PI * hz / rate;
    const w0 = 2 * Math.PI * Math.min(cutoff, rate * 0.499) / rate;
    const cos0 = Math.cos(w0), alpha = Math.sin(w0) / (2 * 10 ** (0.707 / 20));
    const b0 = (1 + (highpass ? cos0 : -cos0)) / 2;
    const b1 = 2 * b0 * (highpass ? -1 : 1);
    const re = Math.cos(w), im = Math.sin(w);
    const re2 = Math.cos(2 * w), im2 = Math.sin(2 * w);
    return Math.hypot(b0 + b1 * re + b0 * re2, b1 * im + b0 * im2)
        / Math.hypot(1 + alpha - 2 * cos0 * re + (1 - alpha) * re2, -2 * cos0 * im + (1 - alpha) * im2);
}

export function VoiceFilterResponse({ lowCut, highCut, analyser }: { lowCut: number; highCut: number; analyser?: AnalyserNode | null }) {
    const identifier = useId();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rate = analyser?.context.sampleRate ?? 48000;
    const coords = Array.from({ length: 97 }, (_, i) => {
        const hz = 20 * 1000 ** (i / 96);
        const db = 20 * Math.log10(Math.max(1e-9, magnitude(hz, lowCut, true, rate) * magnitude(hz, highCut, false, rate)));
        return `${i * 2},${Math.min(59, Math.max(1, 12 - db * 1.35)).toFixed(2)}`;
    }).join(' ');
    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (!analyser) return;
        const bands = new Uint8Array(analyser.frequencyBinCount);
        let frame = 0;
        const draw = () => {
            analyser.getByteFrequencyData(bands);
            ctx.clearRect(0, 0, 144, 60);
            const gradient = ctx.createLinearGradient(0, 0, 0, 60);
            gradient.addColorStop(0, '#f1bb54'); gradient.addColorStop(0.45, '#c7e66c'); gradient.addColorStop(1, '#579a37');
            ctx.fillStyle = gradient;
            for (let i = 0; i < 18; i++) {
                const start = Math.min(bands.length - 1, Math.floor(25 * 800 ** (i / 18) / (rate / 2) * bands.length));
                const end = Math.min(bands.length, Math.max(start + 1, Math.ceil(25 * 800 ** ((i + 1) / 18) / (rate / 2) * bands.length)));
                let peak = 0;
                for (let j = start; j < end; j++) peak = Math.max(peak, bands[j]);
                const h = 60 * peak / 255;
                ctx.fillRect(i * 8 + 1, 60 - h, 6, h);
            }
            frame = requestAnimationFrame(draw);
        };
        draw();
        return () => cancelAnimationFrame(frame);
    }, [analyser, rate]);
    return <div className={styles.filterMonitors}>
        <figure><svg viewBox="0 0 192 60" preserveAspectRatio="none" role="img" aria-label={`Filter response from ${lowCut} to ${highCut} hertz`}>
            <defs><linearGradient id={identifier} x1="0" x2="0" y1="0" y2="1"><stop stopColor="#b5d26b" stopOpacity=".28" /><stop offset="1" stopColor="#b5d26b" stopOpacity="0" /></linearGradient></defs>
            <polygon points={`0,60 ${coords} 192,60`} fill={`url(#${identifier})`}/><polyline fill="none" stroke="#c0df7a" strokeWidth="1.8" vectorEffect="non-scaling-stroke" points={coords}/>
        </svg><figcaption>Filter response</figcaption></figure>
        <figure><canvas ref={canvasRef} width={144} height={60} aria-label="Measured voice output spectrum" /><figcaption>Output spectrum</figcaption></figure>
    </div>;
}

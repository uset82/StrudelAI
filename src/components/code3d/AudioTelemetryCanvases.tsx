'use client';

import React, { useEffect, useRef } from 'react';
import { getMeterChannels, getStudioMasterAnalyser } from '@/lib/audio/studioMeter';
import { analyserBinToDbfs, normalizeSpectrumDb } from '@/lib/audio/pcmMeasurement';

export interface TelemetryCanvasProps {
    analyser: AnalyserNode | null;
    active: boolean;
    reducedMotion?: boolean;
    className?: string;
}

const MIN_HZ = 28;
const MAX_HZ = 18000;
const MIN_DB = -86;
const MAX_DB = -2;
const BAND_COUNT = 32;
const BAND_LABELS: Array<{ hz: number; text: string }> = [
    { hz: 32, text: '32' },
    { hz: 63, text: '63' },
    { hz: 125, text: '125' },
    { hz: 250, text: '250' },
    { hz: 500, text: '500' },
    { hz: 1000, text: '1K' },
    { hz: 2000, text: '2K' },
    { hz: 4000, text: '4K' },
    { hz: 8000, text: '8K' },
    { hz: 16000, text: '16K' },
];

/**
 * Dual-channel stereo L / R phosphor-chlorophyll oscilloscope.
 * Uses only existing unlocked AnalyserNodes (never creates an AudioContext on cold load).
 */
export function StereoOscilloscopeCanvas({ analyser, active, reducedMotion = false, className }: TelemetryCanvasProps) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;

        let raf = 0;
        let lastPaint = 0;
        const leftBuf = new Float32Array(2048);
        const rightBuf = new Float32Array(2048);

        const paint = (time: number) => {
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            if (width < 20 || height < 20) return;

            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const pxW = Math.round(width * dpr);
            const pxH = Math.round(height * dpr);
            if (canvas.width !== pxW || canvas.height !== pxH) {
                canvas.width = pxW;
                canvas.height = pxH;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            // Deep subsoil chamber backdrop
            const bg = ctx.createLinearGradient(0, 0, 0, height);
            bg.addColorStop(0, '#0a120c');
            bg.addColorStop(1, '#0f1a12');
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, width, height);

            // Subtle instrumentation grid
            ctx.strokeStyle = 'rgba(126, 224, 88, 0.09)';
            ctx.lineWidth = 1;
            const cols = 8;
            for (let c = 1; c < cols; c++) {
                const x = Math.round((c / cols) * width) + 0.5;
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, height);
                ctx.stroke();
            }
            const midY = Math.round(height * 0.5) + 0.5;
            ctx.strokeStyle = 'rgba(174, 224, 120, 0.14)';
            ctx.beginPath();
            ctx.moveTo(0, midY);
            ctx.lineTo(width, midY);
            ctx.stroke();

            const liveNode = active ? (analyser ?? getStudioMasterAnalyser()) : null;
            const running = Boolean(liveNode && liveNode.context.state === 'running');
            const channels = running && liveNode ? getMeterChannels(liveNode) : [];
            const leftNode = channels[0] ?? liveNode;
            const rightNode = channels[1] ?? leftNode;

            if (running && leftNode && rightNode) {
                leftNode.getFloatTimeDomainData(leftBuf);
                rightNode.getFloatTimeDomainData(rightBuf);
            } else {
                leftBuf.fill(0);
                rightBuf.fill(0);
            }

            const drawLane = (buf: Float32Array, centerY: number, amp: number, label: string, color: string) => {
                // Center hairline
                ctx.strokeStyle = 'rgba(143, 162, 147, 0.16)';
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(22, centerY);
                ctx.lineTo(width - 6, centerY);
                ctx.stroke();

                // Channel label
                ctx.fillStyle = '#9db29f';
                ctx.font = '600 10px "Geist Mono", Consolas, monospace';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, 6, centerY);

                // Trigger zero-crossing search for steady readable waveform
                let start = 0;
                if (running) {
                    for (let i = 1; i < 512; i++) {
                        if (buf[i - 1] <= 0 && buf[i] > 0) {
                            start = i;
                            break;
                        }
                    }
                }
                const plotLeft = 22;
                const plotWidth = Math.max(10, width - plotLeft - 6);
                const span = Math.min(768, buf.length - start);

                ctx.save();
                ctx.beginPath();
                for (let x = 0; x <= plotWidth; x += 2) {
                    const idx = start + Math.floor((x / plotWidth) * (span - 1));
                    const sample = running ? Math.max(-1, Math.min(1, buf[idx] * 1.45)) : 0;
                    const y = centerY - sample * amp;
                    if (x === 0) ctx.moveTo(plotLeft + x, y);
                    else ctx.lineTo(plotLeft + x, y);
                }
                ctx.strokeStyle = running ? color : 'rgba(126, 224, 88, 0.34)';
                ctx.lineWidth = running ? 1.65 : 1.1;
                if (running && !reducedMotion) {
                    ctx.shadowColor = 'rgba(126, 224, 88, 0.45)';
                    ctx.shadowBlur = 6;
                }
                ctx.stroke();
                ctx.restore();
            };

            const laneAmp = Math.max(8, height * 0.20);
            drawLane(leftBuf, height * 0.26, laneAmp, 'L', '#86e85c');
            drawLane(rightBuf, height * 0.74, laneAmp, 'R', '#aee078');
            lastPaint = time;
        };

        const loop = (time: number) => {
            if (!document.hidden && time - lastPaint >= (reducedMotion ? 120 : 33)) {
                paint(time);
            }
            raf = requestAnimationFrame(loop);
        };

        paint(performance.now());
        if (active) {
            raf = requestAnimationFrame(loop);
        }

        const observer = new ResizeObserver(() => paint(performance.now()));
        observer.observe(canvas);
        return () => {
            cancelAnimationFrame(raf);
            observer.disconnect();
        };
    }, [analyser, active, reducedMotion]);

    return (
        <canvas
            ref={canvasRef}
            className={className}
            role="img"
            aria-label="Stereo left and right real-time audio oscilloscope"
        />
    );
}

/**
 * 32-band logarithmic FFT spectrum analyzer graded from chlorophyll green (#7ee058)
 * through sprout (#aee078) to warm CNC brass/amber (#f6b765) on higher bands.
 */
export function BotanicalSpectrumCanvas({ analyser, active, reducedMotion = false, className }: TelemetryCanvasProps) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;

        let raf = 0;
        let lastPaint = 0;
        const smoothed = new Float32Array(BAND_COUNT);
        const peaks = new Float32Array(BAND_COUNT);
        let bins = new Float32Array(4096);

        const paint = (time: number) => {
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            if (width < 24 || height < 24) return;

            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const pxW = Math.round(width * dpr);
            const pxH = Math.round(height * dpr);
            if (canvas.width !== pxW || canvas.height !== pxH) {
                canvas.width = pxW;
                canvas.height = pxH;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            const bg = ctx.createLinearGradient(0, 0, 0, height);
            bg.addColorStop(0, '#0a120c');
            bg.addColorStop(1, '#101b13');
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, width, height);

            const padL = 8;
            const padR = 8;
            const padT = 8;
            const padB = 18;
            const plotW = Math.max(16, width - padL - padR);
            const plotH = Math.max(12, height - padT - padB);

            // Subtle horizontal guide lines
            ctx.strokeStyle = 'rgba(126, 224, 88, 0.08)';
            ctx.lineWidth = 1;
            for (let g = 1; g <= 3; g++) {
                const gy = Math.round(padT + (plotH * g) / 4) + 0.5;
                ctx.beginPath();
                ctx.moveTo(padL, gy);
                ctx.lineTo(padL + plotW, gy);
                ctx.stroke();
            }

            const liveNode = active ? (analyser ?? getStudioMasterAnalyser()) : null;
            const running = Boolean(liveNode && liveNode.context.state === 'running');
            const dt = Math.min(0.15, Math.max(0.016, (time - lastPaint) / 1000));

            if (running && liveNode) {
                if (bins.length !== liveNode.frequencyBinCount) {
                    bins = new Float32Array(liveNode.frequencyBinCount);
                }
                liveNode.getFloatFrequencyData(bins);
                const sampleRate = liveNode.context.sampleRate || 48000;
                const nyquist = Math.min(MAX_HZ, sampleRate / 2);
                const logSpan = Math.log(nyquist / MIN_HZ);

                for (let b = 0; b < BAND_COUNT; b++) {
                    const f0 = MIN_HZ * Math.exp((b / BAND_COUNT) * logSpan);
                    const f1 = MIN_HZ * Math.exp(((b + 1) / BAND_COUNT) * logSpan);
                    const idx0 = Math.max(1, Math.floor((f0 * liveNode.fftSize) / sampleRate));
                    const idx1 = Math.min(bins.length - 1, Math.max(idx0, Math.floor((f1 * liveNode.fftSize) / sampleRate)));
                    let maxDb = MIN_DB;
                    for (let k = idx0; k <= idx1; k++) {
                        maxDb = Math.max(maxDb, analyserBinToDbfs(bins[k], k));
                    }
                    const norm = normalizeSpectrumDb(maxDb, MIN_DB, MAX_DB);
                    smoothed[b] = norm > smoothed[b] ? norm : Math.max(0, smoothed[b] - dt * 2.2);
                    peaks[b] = Math.max(smoothed[b], peaks[b] - dt * 0.75);
                }
            } else {
                for (let b = 0; b < BAND_COUNT; b++) {
                    smoothed[b] = Math.max(0, smoothed[b] - dt * 3.0);
                    peaks[b] = Math.max(0, peaks[b] - dt * 1.4);
                }
            }

            const slotW = plotW / BAND_COUNT;
            const barW = Math.max(2, slotW - 2.5);
            const segH = 4;
            const segGap = 1.5;

            for (let b = 0; b < BAND_COUNT; b++) {
                const x = padL + b * slotW + (slotW - barW) * 0.5;
                const ratio = b / (BAND_COUNT - 1);
                // Idle resting baseline ticks (3%) so hardware rack reads cleanly even before Play
                const level = Math.max(0.035, smoothed[b]);
                const totalBarH = level * plotH;

                // Botanical chlorophyll -> sprout -> warm CNC brass/amber across frequency spectrum
                const r = Math.round(98 + ratio * 144);
                const g = Math.round(214 - ratio * 42);
                const bl = Math.round(78 + (1 - Math.abs(ratio - 0.35)) * 18);

                const barGrad = ctx.createLinearGradient(0, padT + plotH - totalBarH, 0, padT + plotH);
                barGrad.addColorStop(0, `rgb(${Math.min(248, r + 24)}, ${Math.min(242, g + 20)}, ${Math.min(130, bl + 16)})`);
                barGrad.addColorStop(1, `rgba(${Math.round(r * 0.55)}, ${Math.round(g * 0.65)}, ${Math.round(bl * 0.5)}, 0.88)`);

                ctx.fillStyle = running ? barGrad : 'rgba(126, 224, 88, 0.16)';
                ctx.fillRect(x, padT + plotH - totalBarH, barW, totalBarH);

                // Segmented LED slits
                ctx.fillStyle = '#0b140d';
                for (let sy = padT + plotH - segH; sy > padT + plotH - totalBarH; sy -= segH + segGap) {
                    ctx.fillRect(x, sy - segGap, barW, segGap);
                }

                // Warm amber peak cap
                if (running && peaks[b] > 0.06) {
                    const py = padT + plotH - peaks[b] * plotH;
                    ctx.fillStyle = '#f6b765';
                    ctx.fillRect(x, Math.max(padT, py - 1.5), barW, 1.5);
                }
            }

            // Frequency tick labels along bottom
            const logSpan = Math.log(MAX_HZ / MIN_HZ);
            ctx.fillStyle = '#8fa293';
            ctx.font = '500 9px "Geist Mono", Consolas, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            for (let i = 0; i < BAND_LABELS.length; i++) {
                if (width < 320 && i % 2 === 1) continue;
                const tick = BAND_LABELS[i];
                const frac = Math.log(tick.hz / MIN_HZ) / logSpan;
                const tx = padL + Math.max(0.03, Math.min(0.97, frac)) * plotW;
                ctx.fillText(tick.text, tx, height - 3);
            }

            lastPaint = time;
        };

        const loop = (time: number) => {
            if (!document.hidden && time - lastPaint >= (reducedMotion ? 100 : 33)) {
                paint(time);
            }
            raf = requestAnimationFrame(loop);
        };

        paint(performance.now());
        if (active) {
            raf = requestAnimationFrame(loop);
        }

        const observer = new ResizeObserver(() => paint(performance.now()));
        observer.observe(canvas);
        return () => {
            cancelAnimationFrame(raf);
            observer.disconnect();
        };
    }, [analyser, active, reducedMotion]);

    return (
        <canvas
            ref={canvasRef}
            className={className}
            role="img"
            aria-label="32-band real-time logarithmic frequency spectrum analyzer"
        />
    );
}

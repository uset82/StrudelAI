'use client';

import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AudioLines } from 'lucide-react';
import {
    MAX_JOG_BEND,
    radiansToVinylSeconds,
    shortestAngleDeltaRad,
} from '@/lib/dj/turntableScratchEngine';
import type { DeckLoop } from '@/lib/dj/audio-deck';
import styles from './DJTurntable.module.css';

export interface DJPlatterWheelProps {
    deckId: 'A' | 'B';
    accent: string;
    speed: number;
    isPlaying: boolean;
    bpm: number | null;
    waveform?: number[];
    trackName: string;
    patternIndex: number;
    sourceBadge?: string;
    durationSec?: number;
    positionSec?: number;
    hotcues?: Array<number | null>;
    loop?: DeckLoop | null;
    onTogglePlay: () => void;
    onBeginScratch?: () => void;
    onScrubScratch?: (deltaSec: number, dtSec: number) => void;
    onEndScratch?: () => void;
    onSpinback?: () => void;
    onJogBend?: (bendRatio: number) => void;
}

type ActiveGesture = {
    pointerId: number;
    zone: 'vinyl' | 'rim';
    startX: number;
    startY: number;
    startMs: number;
    lastAngleRad: number;
    lastMs: number;
    movedPx: number;
    scratchEngaged: boolean;
    angularVelocityRadSec: number;
};

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function polarArcPath(
    cx: number,
    cy: number,
    r: number,
    startAngleDeg: number,
    endAngleDeg: number,
): string {
    const span = clamp(endAngleDeg - startAngleDeg, 2, 358);
    const a0 = ((startAngleDeg - 90) * Math.PI) / 180;
    const a1 = ((startAngleDeg + span - 90) * Math.PI) / 180;
    const x0 = cx + r * Math.cos(a0);
    const y0 = cy + r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1);
    const y1 = cy + r * Math.sin(a1);
    const largeArc = span > 180 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function PlatterMiniWaveform({ accent, peaks }: { accent: string; peaks: number[] }) {
    return (
        <svg
            role="img"
            aria-label="Decoded audio waveform"
            className="dj-wave"
            preserveAspectRatio="none"
            viewBox="0 0 72 20"
        >
            <path d="M0 10H72" stroke="currentColor" className="text-white/20" />
            <path
                d={peaks
                    .map((peak, index) => {
                        const x = ((index + 0.5) * 72) / peaks.length;
                        return `M${x.toFixed(2)} ${(10 - peak * 9).toFixed(2)}V${(10 + peak * 9).toFixed(2)}`;
                    })
                    .join(' ')}
                stroke={accent}
                strokeWidth="0.95"
            />
        </svg>
    );
}

export function DJPlatterWheel({
    deckId,
    accent,
    speed,
    isPlaying,
    bpm,
    waveform,
    trackName,
    patternIndex,
    sourceBadge,
    durationSec = 0,
    positionSec = 0,
    hotcues,
    loop,
    onTogglePlay,
    onBeginScratch,
    onScrubScratch,
    onEndScratch,
    onSpinback,
    onJogBend,
}: DJPlatterWheelProps) {
    const wheelRef = useRef<HTMLButtonElement | null>(null);
    const recordRef = useRef<HTMLSpanElement | null>(null);
    const gestureRef = useRef<ActiveGesture | null>(null);
    const suppressNextClickRef = useRef(false);

    const [scratchAngleDeg, setScratchAngleDeg] = useState(0);
    const [gestureMode, setGestureMode] = useState<'idle' | 'scratch' | 'bend' | 'spinback'>('idle');
    const [bendPct, setBendPct] = useState(0);

    const trackLabel = trackName || `Track ${String(patternIndex + 1).padStart(2, '0')}`;
    const tempoPercent = Math.round((speed - 1) * 100);
    const progressDeg =
        durationSec > 0 ? clamp((positionSec / durationSec) * 360, 0, 359.5) : 0;

    // Changing a CSS duration remaps all elapsed time and snaps the marker to a new angle.
    const updateSpinRate = useCallback(() => {
        const spin = recordRef.current?.getAnimations()[0];
        spin?.updatePlaybackRate(clamp(speed, 0.25, 4));
    }, [speed]);
    useLayoutEffect(updateSpinRate, [updateSpinRate]);

    const getPointerPolar = useCallback((clientX: number, clientY: number) => {
        const el = wheelRef.current;
        if (!el) return { angleRad: 0, normRadius: 0 };
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const radius = Math.max(1, Math.min(rect.width, rect.height) * 0.5);
        const dx = clientX - cx;
        const dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        // 0 rad at 12 o'clock, positive clockwise
        const angleRad = Math.atan2(dx, -dy);
        return {
            angleRad,
            normRadius: dist / radius,
        };
    }, []);

    const finishGesture = useCallback(
        (pointerId: number, cancelled: boolean) => {
            const g = gestureRef.current;
            if (!g || g.pointerId !== pointerId) return;
            gestureRef.current = null;

            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const elapsedMs = nowMs - g.startMs;

            if (g.zone === 'rim') {
                onJogBend?.(0);
                setBendPct(0);
                setGestureMode('idle');
                if (g.movedPx >= 5) {
                    suppressNextClickRef.current = true;
                }
                return;
            }

            // Inner vinyl zone
            const isQuickTap = !cancelled && g.movedPx < 6 && elapsedMs < 240;
            if (isQuickTap) {
                if (g.scratchEngaged) {
                    onEndScratch?.();
                }
                setGestureMode('idle');
                // Let native button click fire onTogglePlay cleanly for keyboard + mouse + touch tap
                return;
            }

            suppressNextClickRef.current = true;

            // Rapid counter-clockwise backspin flick (< -11 rad/s) triggers spinback inertia
            if (!cancelled && g.angularVelocityRadSec < -11 && onSpinback) {
                setGestureMode('spinback');
                onSpinback();
                setScratchAngleDeg((prev) => prev - 420);
                window.setTimeout(() => {
                    setGestureMode((curr) => (curr === 'spinback' ? 'idle' : curr));
                }, 580);
                return;
            }

            if (g.scratchEngaged) {
                onEndScratch?.();
            }
            setGestureMode('idle');
        },
        [onEndScratch, onJogBend, onSpinback],
    );

    const isScratching = gestureMode === 'scratch' || gestureMode === 'spinback';

    return (
        <button
            ref={wheelRef}
            type="button"
            aria-pressed={isPlaying}
            aria-label={`${deckId} platter`}
            title={onBeginScratch ? 'Drag vinyl to scratch, drag the outer rim to bend pitch, or tap for transport' : onJogBend ? 'Drag the outer rim to bend pitch, flick back to spinback, or tap for transport' : 'Tap for transport'}
            onClick={(event) => {
                if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    event.preventDefault();
                    return;
                }
                onTogglePlay();
            }}
            onPointerDown={(event) => {
                if (event.button !== undefined && event.button !== 0) return;
                if (gestureRef.current !== null) return;
                if (!onBeginScratch && !onJogBend) return;

                try {
                    event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                    // Ignore synthetic events without active pointer capture
                }

                const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                const { angleRad, normRadius } = getPointerPolar(event.clientX, event.clientY);
                const zone: 'vinyl' | 'rim' = normRadius >= 0.79 ? 'rim' : 'vinyl';

                gestureRef.current = {
                    pointerId: event.pointerId,
                    zone,
                    startX: event.clientX,
                    startY: event.clientY,
                    startMs: nowMs,
                    lastAngleRad: angleRad,
                    lastMs: nowMs,
                    movedPx: 0,
                    scratchEngaged: false,
                    angularVelocityRadSec: 0,
                };
            }}
            onPointerMove={(event) => {
                const g = gestureRef.current;
                if (!g || g.pointerId !== event.pointerId) return;

                const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                const dtSec = Math.max(0.004, (nowMs - g.lastMs) / 1000);
                const stepMove = Math.hypot(event.clientX - g.startX, event.clientY - g.startY);
                g.movedPx = Math.max(g.movedPx, stepMove);

                const { angleRad } = getPointerPolar(event.clientX, event.clientY);
                const deltaRad = shortestAngleDeltaRad(g.lastAngleRad, angleRad);
                g.lastAngleRad = angleRad;
                g.lastMs = nowMs;

                if (g.movedPx < 4) return;

                const omega = deltaRad / dtSec;
                g.angularVelocityRadSec = g.angularVelocityRadSec * 0.45 + omega * 0.55;

                if (g.zone === 'rim') {
                    // Outer strobe rim: smooth ±8% temporary CDJ pitch-bend nudge
                    const bend = clamp(g.angularVelocityRadSec / 28, -MAX_JOG_BEND, MAX_JOG_BEND);
                    onJogBend?.(bend);
                    setBendPct(Number((bend * 100).toFixed(1)));
                    setGestureMode('bend');
                    return;
                }

                if (!onBeginScratch) {
                    return;
                }

                // Inner vinyl surface: engage platter hold + bidirectional scratch
                if (!g.scratchEngaged) {
                    g.scratchEngaged = true;
                    onBeginScratch?.();
                    setGestureMode('scratch');
                }
                const deltaSec = radiansToVinylSeconds(deltaRad, 1);
                onScrubScratch?.(deltaSec, dtSec);
                setScratchAngleDeg((prev) => prev + (deltaRad * 180) / Math.PI);
            }}
            onPointerUp={(event) => finishGesture(event.pointerId, false)}
            onPointerCancel={(event) => finishGesture(event.pointerId, true)}
            onLostPointerCapture={(event) => finishGesture(event.pointerId, true)}
            className={`dj-platter ${styles.platterShell}`}
            style={{
                color: accent,
                filter: isPlaying ? `drop-shadow(0 0 12px ${accent}33)` : undefined,
            }}
        >
            {/* Anodized machined outer platter housing */}
            <span className={styles.platterChassis} aria-hidden="true" />

            {/* Outer Strobe Pitch-Bend Rim (0.80R .. 1.00R) */}
            <span className={styles.strobeRim} aria-hidden="true" />

            {/* Deck-colored LED Halo Ring */}
            <span
                className={styles.haloRing}
                style={{
                    borderColor: isScratching ? '#ee957f' : `${accent}${isPlaying ? 'cf' : '59'}`,
                    boxShadow: isScratching
                        ? '0 0 20px rgba(244, 63, 94, 0.55), inset 0 0 14px rgba(0, 0, 0, 0.7)'
                        : isPlaying ? `0 0 12px ${accent}53` : undefined,
                }}
                aria-hidden="true"
            />

            {/* Progress, Loop Arc & HotCue Radial Markers */}
            <svg className={styles.ringOverlaySvg} viewBox="0 0 100 100" aria-hidden="true">
                {progressDeg > 1 && (
                    <path
                        d={polarArcPath(50, 50, 46.5, 0, progressDeg)}
                        fill="none"
                        stroke={accent}
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        opacity="0.85"
                    />
                )}
                {loop?.enabled && durationSec > 0 && loop.endSec > loop.startSec && (
                    <path
                        d={polarArcPath(
                            50,
                            50,
                            44,
                            (loop.startSec / durationSec) * 360,
                            (loop.endSec / durationSec) * 360,
                        )}
                        fill="none"
                        stroke="#10b981"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                    />
                )}
                {durationSec > 0 &&
                    hotcues?.map((cueSec, idx) => {
                        if (cueSec === null || !Number.isFinite(cueSec)) return null;
                        const rad = (((cueSec / durationSec) * 360 - 90) * Math.PI) / 180;
                        const cx = 50 + 46.5 * Math.cos(rad);
                        const cy = 50 + 46.5 * Math.sin(rad);
                        const cueColors = ['#38bdf8', '#f59e0b', '#10b981', '#f43f5e'];
                        return (
                            <circle
                                key={idx}
                                cx={cx.toFixed(2)}
                                cy={cy.toFixed(2)}
                                r="2.2"
                                fill={cueColors[idx % cueColors.length]}
                                stroke="#080a0d"
                                strokeWidth="0.7"
                            />
                        );
                    })}
            </svg>

            {/* Rotating Vinyl Platter (.dj-record preserved for 60fps CSS spin + test contract) */}
            <span
                ref={recordRef}
                className={`dj-record ${styles.vinylDisc}`}
                onAnimationStart={updateSpinRate}
                style={{
                    animationDuration: '3.6s',
                    animationPlayState: isPlaying && !isScratching ? 'running' : 'paused',
                }}
                aria-hidden="true"
            >
                <span
                    className={styles.vinylRotor}
                    style={{
                        transform: `rotate(${scratchAngleDeg.toFixed(2)}deg)`,
                        transition:
                            gestureMode === 'spinback'
                                ? 'transform 560ms cubic-bezier(0.16, 1, 0.3, 1)'
                                : undefined,
                    }}
                >
                    <span className={styles.slipmatMarker} />
                </span>
            </span>

            {/* Stationary High-Contrast Center OLED Hub */}
            <span className={styles.oledHub}>
                <AudioLines aria-hidden="true" className={styles.hubIcon} />
                <span className={styles.hubTitle}>
                    {trackLabel}
                </span>

                {gestureMode !== 'idle' ? (
                    <span
                        className={styles.gestureBadge}
                        style={{
                            background:
                                gestureMode === 'bend'
                                    ? 'rgba(16, 185, 129, 0.22)'
                                    : 'rgba(244, 63, 94, 0.24)',
                            color: gestureMode === 'bend' ? '#a7f3d0' : '#fecdd3',
                        }}
                    >
                        {gestureMode === 'bend'
                            ? `BEND ${bendPct >= 0 ? '+' : ''}${bendPct}%`
                            : gestureMode === 'spinback'
                              ? 'SPINBACK'
                              : 'SCRATCH'}
                    </span>
                ) : (
                    <span className="text-[9px] font-medium uppercase tracking-wider text-slate-400">
                        {sourceBadge ?? (waveform ? 'Audio' : 'Pattern')} · {tempoPercent >= 0 ? '+' : ''}
                        {tempoPercent}%
                    </span>
                )}

                <span className="mt-0.5">
                    {waveform ? (
                        <PlatterMiniWaveform accent={accent} peaks={waveform} />
                    ) : (
                        <span className="text-[9px] text-slate-400">Live Orbit</span>
                    )}
                </span>

                <span className="mt-0.5 text-[10px] text-slate-300 tabular-nums">
                    <span className="mr-1 text-[9px] text-slate-500">BPM</span>
                    <span className="font-bold" style={{ color: accent }}>
                        {bpm === null ? '—' : bpm.toFixed(1)}
                    </span>
                </span>
            </span>
        </button>
    );
}

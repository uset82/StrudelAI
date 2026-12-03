'use client';

import { useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import styles from './RotaryBrassKnob.module.css';

export interface RotaryBrassKnobProps {
    label: string;
    ariaLabel: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    defaultValue: number;
    bipolar?: boolean;
    accent?: 'emerald' | 'brass';
    size?: number;
    disabled?: boolean;
    formatValue?: (value: number) => string;
    onChange: (next: number) => void;
}

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;

function clamp(v: number, min: number, max: number) {
    return Math.min(max, Math.max(min, v));
}

function snap(v: number, step: number) {
    if (step <= 0) return v;
    return Math.round(v / step) * step;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
    const delta = endAngle - startAngle;
    if (Math.abs(delta) < 0.5) return '';
    const from = delta > 0 ? startAngle : endAngle;
    const to = delta > 0 ? endAngle : startAngle;
    const start = polarToCartesian(cx, cy, r, from);
    const end = polarToCartesian(cx, cy, r, to);
    const largeArc = to - from > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * Tactile CNC spun-brass hardware knob combining our Blender 4.5 studio-lit
 * alpha cap with an SVG chlorophyll/brass arc and webaudio-controls ergonomics
 * (vertical drag, Shift 0.1x fine-tune, double-click reset, wheel, ARIA slider).
 */
export function RotaryBrassKnob({
    label,
    ariaLabel,
    value,
    min,
    max,
    step = 0.01,
    defaultValue,
    bipolar = false,
    accent = 'emerald',
    size = 38,
    disabled = false,
    formatValue,
    onChange,
}: RotaryBrassKnobProps) {
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef<{ startY: number; startValue: number } | null>(null);

    const span = Math.max(1e-6, max - min);
    const clamped = clamp(value, min, max);
    const norm = (clamped - min) / span;
    const angle = MIN_ANGLE + norm * (MAX_ANGLE - MIN_ANGLE);
    const valueText = formatValue ? formatValue(clamped) : clamped.toFixed(2);

    const cx = 24;
    const cy = 24;
    const r = 20.5;
    const trackPath = describeArc(cx, cy, r, MIN_ANGLE, MAX_ANGLE);
    const zeroNorm = clamp((0 - min) / span, 0, 1);
    const zeroAngle = MIN_ANGLE + zeroNorm * (MAX_ANGLE - MIN_ANGLE);
    const valuePath = bipolar
        ? describeArc(cx, cy, r, zeroAngle, angle)
        : describeArc(cx, cy, r, MIN_ANGLE, angle);

    const commit = (nextRaw: number) => {
        const next = Number(clamp(snap(nextRaw, step), min, max).toFixed(4));
        if (next !== clamped) onChange(next);
    };

    const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
        if (disabled || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { startY: e.clientY, startValue: clamped };
        setDragging(true);
    };

    const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const sensitivity = e.shiftKey ? 0.15 : 1;
        const deltaY = drag.startY - e.clientY;
        const deltaVal = (deltaY / 130) * span * sensitivity;
        commit(drag.startValue + deltaVal);
    };

    const handlePointerEnd = (e: PointerEvent<HTMLDivElement>) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        dragRef.current = null;
        setDragging(false);
    };

    const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
        if (disabled) return;
        e.preventDefault();
        const dir = e.deltaY < 0 ? 1 : -1;
        const mult = e.shiftKey ? 0.25 : 1;
        const nudge = Math.max(step, span / 48) * mult;
        commit(clamped + dir * nudge);
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (disabled) return;
        const coarse = Math.max(step, span / 24);
        const fine = Math.max(step, span / 100);
        const delta = e.shiftKey ? fine : coarse;
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            commit(clamped + delta);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            commit(clamped - delta);
        } else if (e.key === 'Home') {
            e.preventDefault();
            commit(min);
        } else if (e.key === 'End') {
            e.preventDefault();
            commit(max);
        } else if (e.key === 'Enter' || e.key === '0') {
            e.preventDefault();
            commit(defaultValue);
        }
    };

    return (
        <div
            className={styles.wrap}
            data-dragging={dragging ? 'true' : undefined}
            data-accent={accent}
        >
            <div
                className={styles.dial}
                role="slider"
                tabIndex={disabled ? -1 : 0}
                aria-label={ariaLabel}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={Number(clamped.toFixed(2))}
                aria-valuetext={valueText}
                aria-disabled={disabled || undefined}
                title={`${ariaLabel}: ${valueText} (drag vertically, Shift for fine, double-click to reset)`}
                style={{ width: size, height: size }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
                onDoubleClick={() => { if (!disabled) commit(defaultValue); }}
                onWheel={handleWheel}
                onKeyDown={handleKeyDown}
            >
                <svg className={styles.ring} viewBox="0 0 48 48" aria-hidden="true">
                    <path d={trackPath} className={styles.track} />
                    {bipolar && (
                        <circle cx={cx} cy={cy - r} r={1.35} className={styles.centerDot} />
                    )}
                    {valuePath && <path d={valuePath} className={styles.arc} />}
                </svg>
                <span className={styles.well} aria-hidden="true">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src="/models/arrange/knob-brass.webp"
                        alt=""
                        draggable={false}
                        className={styles.cap}
                        style={{ transform: `rotate(${angle.toFixed(1)}deg)` }}
                    />
                </span>
                <span className={styles.tooltip} aria-hidden="true">{valueText}</span>
            </div>
            <span className={styles.label}>{label}</span>
        </div>
    );
}

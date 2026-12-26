'use client';

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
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
    size = 48,
    disabled = false,
    formatValue,
    onChange,
}: RotaryBrassKnobProps) {
    const [dragging, setDragging] = useState(false);
    const dialRef = useRef<HTMLInputElement>(null);
    const dragRef = useRef<{ startX: number; startY: number; lastY: number; value: number; moved: boolean } | null>(null);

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

    const handlePointerDown = (e: PointerEvent<HTMLInputElement>) => {
        if (disabled || e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { startX: e.clientX, startY: e.clientY, lastY: e.clientY, value: clamped, moved: false };
        setDragging(true);
    };

    const handlePointerMove = (e: PointerEvent<HTMLInputElement>) => {
        const drag = dragRef.current;
        if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        if (!drag.moved && Math.hypot(drag.startX - e.clientX, drag.startY - e.clientY) < 3) return;
        drag.moved = true;
        drag.value = clamp(drag.value + (drag.lastY - e.clientY) * span / (e.shiftKey ? 1300 : 130), min, max);
        drag.lastY = e.clientY;
        commit(drag.value);
    };

    const handlePointerEnd = (e: PointerEvent<HTMLInputElement>) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        if (e.type === 'pointerup' && dragRef.current && !dragRef.current.moved) {
            const box = e.currentTarget.getBoundingClientRect();
            const dx = e.clientX - box.left - box.width / 2;
            const dy = e.clientY - box.top - box.height / 2;
            if (Math.hypot(dx, dy) > box.width * 0.16) {
                const degrees = clamp(Math.atan2(dx, -dy) * 180 / Math.PI, MIN_ANGLE, MAX_ANGLE);
                commit(min + (degrees - MIN_ANGLE) / (MAX_ANGLE - MIN_ANGLE) * span);
            }
        }
        e.currentTarget.releasePointerCapture(e.pointerId);
        dragRef.current = null;
        setDragging(false);
    };

    const handleWheel = useEffectEvent((e: WheelEvent) => {
        if (disabled || document.activeElement !== dialRef.current || !e.deltaY) return;
        e.preventDefault();
        commit(clamped - Math.sign(e.deltaY) * (e.shiftKey ? step : Math.max(step, span / 48)));
    });
    useEffect(() => {
        const dial = dialRef.current;
        dial?.addEventListener('wheel', handleWheel, { passive: false });
        return () => dial?.removeEventListener('wheel', handleWheel);
    }, []);

    const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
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
        } else if (e.key === 'PageUp' || e.key === 'PageDown') {
            e.preventDefault();
            commit(clamped + (e.key === 'PageUp' ? 1 : -1) * span / 10);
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
                style={{ width: size, height: size }}
            >
                <input
                    ref={dialRef}
                    type="range"
                    role="slider"
                    className={styles.rangeInput}
                    min={min}
                    max={max}
                    step={step}
                    value={Number(clamped.toFixed(4))}
                    disabled={disabled}
                    aria-label={ariaLabel}
                    aria-valuemin={min}
                    aria-valuemax={max}
                    aria-valuenow={Number(clamped.toFixed(2))}
                    aria-valuetext={valueText}
                    aria-disabled={disabled || undefined}
                    title={`${ariaLabel} · ${valueText} · Tap the dial or drag vertically. Shift for fine adjustment. Double-click to reset.`}
                    onChange={(e) => {
                        if (!disabled && !dragRef.current) commit(Number(e.target.value));
                    }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerEnd}
                    onPointerCancel={handlePointerEnd}
                    onLostPointerCapture={() => { dragRef.current = null; setDragging(false); }}
                    onDoubleClick={() => { if (!disabled) commit(defaultValue); }}
                    onKeyDown={handleKeyDown}
                />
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
                    />
                    <span className={styles.pointer} style={{ transform: `rotate(${angle.toFixed(1)}deg)` }} />
                </span>
            </div>
            <span className={styles.label} aria-hidden="true">
                <span className={styles.legend}>{label}</span>
                <span className={styles.value}>{valueText}</span>
            </span>
        </div>
    );
}

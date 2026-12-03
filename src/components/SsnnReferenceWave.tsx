'use client';

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, GripHorizontal } from 'lucide-react';
import { SSNN_TRIM_MAX_SECONDS, SSNN_TRIM_MIN_SECONDS, type SsnnReferenceTrim } from '@/lib/ssnn/referenceTrim';
import styles from './SsnnReferenceWave.module.css';

type Props = SsnnReferenceTrim & {
    duration: number;
    peaks: Float32Array;
    detailPeaks?: Float32Array;
    detailStart?: number;
    detailEnd?: number;
    onTrimChange: (trim: SsnnReferenceTrim) => void;
    onDetailRangeChange?: (range: SsnnReferenceTrim) => void;
};

type Handle = 'start' | 'end' | 'selection';
type Drag = {
    handle: Handle;
    pointer: number;
    x: number;
    secondsPerPixel: number;
    original: SsnnReferenceTrim;
    previous: SsnnReferenceTrim;
};

const DETAIL_SECONDS = 6;
const KEY_STEP = 0.01;

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

function formatTime(seconds: number) {
    const hundredths = Math.round(seconds * 100);
    const minutes = Math.floor(hundredths / 6000);
    return `${minutes}:${((hundredths % 6000) / 100).toFixed(2).padStart(5, '0')}`;
}

function preciseTime(seconds: number) {
    return `${seconds.toFixed(3)} seconds`;
}

function Wave({
    peaks, duration, from, to, start, end,
}: SsnnReferenceTrim & { peaks: Float32Array; duration: number; from: number; to: number }) {
    const canvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const element = canvas.current;
        const context = element?.getContext('2d');
        if (!element || !context || !peaks.length || duration <= 0 || to <= from) return;

        const palette = getComputedStyle(element);
        const baseline = palette.getPropertyValue('--ssnn-wave-baseline').trim();
        const inactive = palette.getPropertyValue('--ssnn-wave-inactive').trim();
        const active = palette.getPropertyValue('--ssnn-wave-active').trim();
        const paint = () => {
            const width = element.clientWidth;
            const height = element.clientHeight;
            if (!width || !height) return;
            const ratio = Math.min(window.devicePixelRatio || 1, 2);
            element.width = Math.round(width * ratio);
            element.height = Math.round(height * ratio);
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            const middle = height / 2;
            context.fillStyle = baseline;
            context.fillRect(0, middle, width, 1);

            const secondsPerPixel = (to - from) / width;
            for (let x = 0; x < width; x += 2) {
                const time = from + x * secondsPerPixel;
                const first = Math.floor(time * peaks.length / duration);
                const last = Math.ceil((time + 2 * secondsPerPixel) * peaks.length / duration);
                let amplitude = 0;
                for (let bin = first; bin < Math.min(last, peaks.length); bin++) {
                    amplitude = Math.max(amplitude, peaks[bin] ?? 0);
                }
                const barHeight = Math.max(1, Math.min(amplitude, 1) * (height - 12));
                context.fillStyle = time >= start && time < end ? active : inactive;
                context.fillRect(x, middle - barHeight / 2, 1.5, barHeight);
            }
        };

        paint();
        const observer = new ResizeObserver(paint);
        observer.observe(element);
        return () => observer.disconnect();
    }, [duration, end, from, peaks, start, to]);

    return <canvas ref={canvas} className={styles.wave} aria-hidden="true" />;
}

export default function SsnnReferenceWave({
    peaks, duration, start, end, onTrimChange, detailPeaks, detailStart, detailEnd, onDetailRangeChange,
}: Props) {
    const track = useRef<HTMLDivElement>(null);
    const drag = useRef<Drag | null>(null);
    const [anchor, setAnchor] = useState<number>();
    const minLength = Math.min(SSNN_TRIM_MIN_SECONDS, duration);
    const length = end - start;
    const span = Math.min(DETAIL_SECONDS, duration);
    const centeredStart = (start + end - span) / 2;
    const from = clamp(anchor ?? centeredStart, Math.max(0, end - span), Math.min(start, duration - span));
    const to = from + span;
    const hasDetail = detailPeaks?.length && detailEnd !== undefined && detailStart !== undefined
        && Math.abs(detailStart - from) < 0.0001 && Math.abs(detailEnd - to) < 0.0001;

    useEffect(() => {
        if (to > from) onDetailRangeChange?.({ start: from, end: to });
    }, [from, to, onDetailRangeChange]);

    function bounds(handle: Handle, trim: SsnnReferenceTrim) {
        if (handle === 'start') return [Math.max(0, trim.end - SSNN_TRIM_MAX_SECONDS), trim.end - minLength] as const;
        if (handle === 'end') return [trim.start + minLength, Math.min(duration, trim.start + SSNN_TRIM_MAX_SECONDS)] as const;
        return [0, duration - (trim.end - trim.start)] as const;
    }

    function change(handle: Handle, trim: SsnnReferenceTrim, value: number) {
        const [min, max] = bounds(handle, trim);
        const adjusted = clamp(value, min, max);
        if (handle === 'start') return { ...trim, start: adjusted };
        if (handle === 'end') return { ...trim, end: adjusted };
        return { start: adjusted, end: adjusted + (trim.end - trim.start) };
    }

    function startDrag(event: PointerEvent<HTMLButtonElement>, handle: Handle) {
        const width = track.current?.clientWidth;
        if (event.button !== 0 || !width || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        setAnchor(from);
        drag.current = {
            handle, pointer: event.pointerId, x: event.clientX, secondsPerPixel: span / width,
            original: { start, end }, previous: { start, end },
        };
    }

    function moveDrag(event: PointerEvent<HTMLButtonElement>) {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId) return;
        const { original, handle } = current;
        const initial = handle === 'end' ? original.end : original.start;
        const next = change(handle, original, initial + (event.clientX - current.x) * current.secondsPerPixel);
        if (next.start !== current.previous.start || next.end !== current.previous.end) {
            current.previous = next;
            onTrimChange(next);
        }
    }

    function finishDrag(event: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointer === event.pointerId) drag.current = null;
    }

    function seek(position: number) {
        const range = change('selection', { start, end }, position - length / 2);
        setAnchor((range.start + range.end - span) / 2);
        onTrimChange(range);
    }

    function keyPosition(event: KeyboardEvent, value: number, min: number, max: number, step: number) {
        const increment = event.shiftKey ? step * 10 : step;
        switch (event.key) {
            case 'Home': return min;
            case 'End': return max;
            case 'PageDown':
            case 'ArrowLeft':
            case 'ArrowDown': return value - (event.key === 'PageDown' ? step * 10 : increment);
            case 'PageUp':
            case 'ArrowRight':
            case 'ArrowUp': return value + (event.key === 'PageUp' ? step * 10 : increment);
            default: return undefined;
        }
    }

    const handles = [
        { kind: 'start', label: 'Trim start handle', Icon: ChevronRight, time: start },
        { kind: 'selection', label: 'Move trim selection', Icon: GripHorizontal, time: (start + end) / 2 },
        { kind: 'end', label: 'Trim end handle', Icon: ChevronLeft, time: end },
    ] as const;
    const selectionStyle = {
        '--ssnn-trim-from': `${(start - from) * 100 / span}%`,
        '--ssnn-trim-size': `${length * 100 / span}%`,
    } as CSSProperties;

    return <div className={styles.editor}>
        {duration > DETAIL_SECONDS && <div>
            <div className={styles.ruler} aria-hidden="true"><span>Overview</span><span>{formatTime(duration)}</span></div>
            <div
                className={styles.overview}
                role="slider" aria-label="Seek reference"
                aria-valuemin={length / 2} aria-valuemax={duration - length / 2}
                aria-valuenow={(start + end) / 2} aria-valuetext={preciseTime((start + end) / 2)}
                tabIndex={0}
                onClick={event => {
                    const box = event.currentTarget.getBoundingClientRect();
                    seek((event.clientX - box.left) * duration / box.width);
                }}
                onKeyDown={event => {
                    const next = keyPosition(event, (start + end) / 2, length / 2, duration - length / 2, Math.max(0.1, duration / 200));
                    if (next === undefined) return;
                    event.preventDefault();
                    seek(next);
                }}>
                <Wave peaks={peaks} duration={duration} from={0} to={duration} start={start} end={end} />
                <div className={styles.overviewRegion} aria-hidden="true" style={{
                    left: `${from * 100 / duration}%`, width: `${span * 100 / duration}%`,
                }} />
            </div>
        </div>}
        <div className={styles.detail} ref={track} style={selectionStyle}>
            {hasDetail
                ? <Wave peaks={detailPeaks} duration={span} from={0} to={span} start={start - from} end={end - from} />
                : <Wave peaks={peaks} duration={duration} from={from} to={to} start={start} end={end} />}
            <div className={styles.selected} aria-hidden="true" />
            {handles.map(({ kind, label, Icon, time }) => {
                const [min, max] = bounds(kind, { start, end });
                const value = kind === 'end' ? end : start;
                return <button
                    key={kind} type="button" className={styles.handle} data-handle={kind}
                    disabled={max - min < 0.0001} role="slider" aria-label={label}
                    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
                    aria-valuetext={kind === 'selection' ? `${preciseTime(start)} to ${preciseTime(end)}` : preciseTime(value)}
                    style={{ '--ssnn-handle-at': `${(time - from) * 100 / span}%` } as CSSProperties}
                    onPointerDown={event => startDrag(event, kind)} onPointerMove={moveDrag}
                    onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
                    onKeyDown={event => {
                        const next = keyPosition(event, value, min, max, KEY_STEP);
                        if (next === undefined) return;
                        event.preventDefault();
                        setAnchor(from);
                        onTrimChange(change(kind, { start, end }, next));
                    }}>
                    <Icon size={15} aria-hidden="true" />
                </button>;
            })}
        </div>
        <div className={styles.ruler} aria-hidden="true"><span>{formatTime(from)}</span><span>{formatTime(to)}</span></div>
    </div>;
}

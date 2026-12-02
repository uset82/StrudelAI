'use client';

import { useEffect, useId, useRef, type PointerEvent } from 'react';
import { RotateCcw } from 'lucide-react';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import styles from './GardenToneControls.module.css';
import '@/styles/optical-key.css';

type Control = keyof GardenPatchControls;
type ControlDefinition = {
    key: Control;
    label: string;
    position: string;
    min: number;
    max: number;
    step: number;
    neutral: number;
    display: (value: number) => string;
};

const percent = (value: number) => Math.round(value * 100) + '%';
const signed = (value: number) => (value > 0 ? '+' : '') + String(value);
const sliderKeys = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const controls: ControlDefinition[] = [
    { key: 'tuningCents', label: 'Tuning', position: 'top', min: -600, max: 600, step: 1, neutral: 0, display: value => signed(value) + ' ct' },
    { key: 'atonality', label: 'Atonality', position: 'upperLeft', min: 0, max: 1, step: .01, neutral: 0, display: percent },
    { key: 'effect', label: 'Effect', position: 'upperRight', min: 0, max: 1, step: .01, neutral: 0, display: percent },
    { key: 'releaseSeconds', label: 'Release', position: 'lowerLeft', min: .02, max: 4, step: .01, neutral: .05, display: value => value < 1 ? Math.round(value * 1000) + ' ms' : value.toFixed(2) + ' s' },
    { key: 'volumeDb', label: 'Volume', position: 'lowerRight', min: -24, max: 6, step: .5, neutral: 0, display: value => value === -60 ? 'Mute' : signed(value) + ' dB' },
];

const startAngle = -125;
const travel = 250;
function point(progress: number) {
    const angle = (startAngle + progress * travel) * Math.PI / 180;
    return { x: 32 + Math.sin(angle) * 27, y: 32 - Math.cos(angle) * 27 };
}

function arc(progress: number) {
    const start = point(0), end = point(progress);
    return `M${start.x} ${start.y} A27 27 0 ${progress * travel > 180 ? 1 : 0} 1 ${end.x} ${end.y}`;
}

interface ToneDrag {
    pointer: number;
    x: number;
    y: number;
    value: number;
    rotary: boolean;
    moved: boolean;
    previewing: boolean;
    timer: ReturnType<typeof setTimeout>;
}

function ToneControl({ definition, stored, onChange, onPrepare, onAudition, onTap }: {
    definition: ControlDefinition;
    stored?: number;
    onChange: (key: Control, value?: number) => void;
    onPrepare: () => void;
    onAudition: (active: boolean) => void;
    onTap: () => void;
}) {
    const { key, label, position, min, max, step, neutral, display } = definition;
    const id = useId();
    const dial = useRef<HTMLDivElement>(null);
    const keys = useRef(new Set<string>());
    const drag = useRef<ToneDrag | null>(null);
    useEffect(() => {
        const heldKeys = keys.current;
        return () => {
            const held = drag.current;
            clearTimeout(held?.timer);
            if (held?.previewing || heldKeys.size) onAudition(false);
            drag.current = null;
            heldKeys.clear();
        };
    }, [onAudition]);
    const value = stored ?? neutral;
    const progress = (value - min) / (max - min);
    const indicatorAngle = startAngle + progress * travel;
    const displayValue = stored === undefined && key === 'releaseSeconds' ? 'Patch' : display(value);

    function startPreview(held: ToneDrag) {
        if (held.previewing) return;
        clearTimeout(held.timer);
        held.previewing = true;
        onAudition(true);
    }

    function begin(event: PointerEvent<HTMLInputElement>) {
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        event.currentTarget.setAttribute('data-pointer-focus', '');
        const rotary = Boolean(dial.current?.getClientRects().length);
        if (rotary) {
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
        }
        drag.current = {
            pointer: event.pointerId, x: event.clientX, y: event.clientY,
            value, rotary, moved: false, previewing: false,
            timer: setTimeout(() => {
                if (drag.current) startPreview(drag.current);
            }, 200),
        };
        onPrepare();
    }

    function move(event: PointerEvent<HTMLInputElement>) {
        const held = drag.current;
        if (!held || event.pointerId !== held.pointer) return;
        const dx = event.clientX - held.x;
        const dy = held.y - event.clientY;
        if (!held.moved && Math.hypot(dx, dy) < 3) return;
        held.moved = true;
        if (held.rotary) {
            const travel = event.shiftKey ? 600 : 165;
            held.value = Math.max(min, Math.min(max, held.value + (dx + dy) / travel * (max - min)));
            held.x = event.clientX;
            held.y = event.clientY;
            onChange(key, Number((min + Math.round((held.value - min) / step) * step).toFixed(2)));
        }
        startPreview(held);
    }

    function finish(event: PointerEvent<HTMLInputElement>) {
        const held = drag.current;
        if (!held || held.pointer !== event.pointerId) return;
        clearTimeout(held.timer);
        drag.current = null;
        if (event.type === 'pointerup' && !held.previewing) onTap();
        else if (held.previewing && !keys.current.size) onAudition(false);
    }

    function cancel(input: HTMLInputElement) {
        const held = drag.current;
        const previewing = held?.previewing || keys.current.size > 0;
        clearTimeout(held?.timer);
        drag.current = null;
        keys.current.clear();
        if (held && input.hasPointerCapture(held.pointer)) input.releasePointerCapture(held.pointer);
        if (previewing) onAudition(false);
    }
    return (
        <div className={styles.control} data-tone-position={position} data-tone-control={key}>
            <div className={styles.label}>
                <label htmlFor={id}>{label}</label>
                {stored !== undefined && <button type="button" className={`${styles.reset} optical-key optical-key--square`} onClick={() => onChange(key)} aria-label={`Reset ${label}`}>
                    <RotateCcw size={12} aria-hidden="true" />
                </button>}
            </div>
            <div ref={dial} className={styles.dial} data-tone-dial="">
                <svg viewBox="0 0 64 64" aria-hidden="true">
                    <defs>
                        <linearGradient id={id + '-brass'} x1="10%" x2="72%" y1="13%" y2="94%">
                            <stop stopColor="#d0a159"/>
                            <stop offset=".28" stopColor="#f6d989"/>
                            <stop offset=".45" stopColor="#ad7632"/>
                            <stop offset=".7" stopColor="#dfb563"/>
                            <stop offset="1" stopColor="#86602f"/>
                        </linearGradient>
                    </defs>
                    <path className={styles.travel} d={arc(1)}/>
                    {progress > 0 && <path className={styles.amount} d={arc(progress)}/>}
                    <circle className={styles.skirt} cx="32" cy="33" r="22.5"/>
                    <circle className={styles.knurl} cx="32" cy="33" r="21"/>
                    <circle className={styles.face} cx="32" cy="31" r="19" fill={`url(#${id}-brass)`}/>
                    <path className={styles.mark} d="M32 16v6" transform={`rotate(${indicatorAngle} 32 31)`}/>
                </svg>
                <input id={id} className={styles.range} type="range" min={min} max={max} step={step}
                    value={value} aria-valuetext={displayValue === 'Patch' ? 'Patch default' : displayValue}
                    onChange={event => onChange(key, event.currentTarget.valueAsNumber)}
                    onPointerDown={begin} onPointerMove={move} onPointerUp={finish}
                    onPointerCancel={finish} onLostPointerCapture={finish}
                    onDoubleClick={() => { if (dial.current?.getClientRects().length) onChange(key); }}
                    onBlur={event => {
                        event.currentTarget.removeAttribute('data-pointer-focus');
                        cancel(event.currentTarget);
                    }}
                    onKeyDown={event => {
                        event.currentTarget.removeAttribute('data-pointer-focus');
                        if (event.key === 'Escape') cancel(event.currentTarget);
                        if (sliderKeys.has(event.key)) {
                            if (!keys.current.size && !drag.current) onAudition(true);
                            keys.current.add(event.key);
                        }
                        if (event.key === 'Backspace' || event.key === 'Delete') {
                            event.preventDefault();
                            onChange(key);
                        }
                    }}
                    onKeyUp={event => {
                        if (keys.current.delete(event.key) && !keys.current.size && !drag.current) onAudition(false);
                    }}/>
            </div>
            <output htmlFor={id} className={styles.value}>{displayValue}</output>
        </div>
    );
}

/** Ranges shared with the 3D knobs, so a knob's angle comes from the same min/max/neutral as its slider. */
export const GARDEN_TONE_DEFINITIONS: ReadonlyArray<{ key: Control; min: number; max: number; neutral: number }> =
    controls.map(({ key, min, max, neutral }) => ({ key, min, max, neutral }));

/** 0..1 knob position of a stored value (missing values sit at the control's neutral position). */
export function toneValue01(key: Control, stored: number | undefined): number {
    const definition = GARDEN_TONE_DEFINITIONS.find(entry => entry.key === key);
    if (!definition) return 0;
    const value = stored ?? definition.neutral;
    return Math.max(0, Math.min(1, (value - definition.min) / (definition.max - definition.min)));
}

export function GardenToneControls({ value, onChange, onPrepare, onAudition, onTap, visual = 'svg' }: {
    value: GardenPatchControls;
    onChange: (key: Control, value?: number) => void;
    onPrepare: () => void;
    onAudition: (active: boolean) => void;
    onTap: () => void;
    /** 'r3f' hides the 2D dial art (the 3D knob renders behind it); hit area, input and labels stay. */
    visual?: 'svg' | 'r3f';
}) {
    return <div className={visual === 'r3f' ? `${styles.controls} ${styles.controls3d}` : styles.controls} data-visual={visual}
        role="group" aria-label="Patch sound controls">
        {controls.map(definition => <ToneControl key={definition.key} definition={definition}
            stored={value[definition.key]} onChange={onChange} onPrepare={onPrepare} onAudition={onAudition} onTap={onTap}/>)}
    </div>;
}

'use client';

import { useId, useRef, type PointerEvent } from 'react';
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
    { key: 'volumeDb', label: 'Volume', position: 'lowerRight', min: -60, max: 6, step: .5, neutral: 0, display: value => value === -60 ? 'Mute' : signed(value) + ' dB' },
];

const startAngle = -125;
const travel = 250;
function point(progress: number) {
    const angle = (startAngle + progress * travel) * Math.PI / 180;
    return { x: 58 + Math.sin(angle) * 23, y: 31 - Math.cos(angle) * 23 };
}

function arc(progress: number) {
    const start = point(0), end = point(progress);
    return `M${start.x} ${start.y} A23 23 0 ${progress * travel > 180 ? 1 : 0} 1 ${end.x} ${end.y}`;
}

function ToneControl({ definition, stored, onChange, onAudition }: {
    definition: ControlDefinition;
    stored?: number;
    onChange: (key: Control, value?: number) => void;
    onAudition: (active: boolean) => void;
}) {
    const { key, label, position, min, max, step, neutral, display } = definition;
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const drag = useRef<{ pointer: number; x: number; y: number; value: number } | null>(null);
    const value = stored ?? neutral;
    const progress = (value - min) / (max - min);
    const marker = point(progress);
    function move(event: PointerEvent<HTMLDivElement>) {
        const held = drag.current;
        if (!held || event.pointerId !== held.pointer) return;
        const delta = ((event.clientX - held.x) + (held.y - event.clientY)) / (event.shiftKey ? 480 : 128);
        const next = Math.max(min, Math.min(max, held.value + delta * (max - min)));
        onChange(key, Number((Math.round(next / step) * step).toFixed(2)));
    }
    function finish(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current = null;
        onAudition(false);
    }
    return (
        <div className={styles.control} data-tone-position={position} data-tone-control={key}>
            <div className={styles.label}>
                <label htmlFor={id}>{label}</label>
                {stored !== undefined && <button type="button" className={`${styles.reset} optical-key optical-key--square`} onClick={() => onChange(key)} aria-label={`Reset ${label}`}>
                    <RotateCcw size={12} aria-hidden="true" />
                </button>}
            </div>
            <div className={styles.dial} data-tone-dial="" onPointerDown={event => {
                if (event.button !== 0 || drag.current) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, value };
                input.current?.focus({ preventScroll: true });
                onAudition(true);
            }} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
                onDoubleClick={() => onChange(key)} aria-hidden="true">
                <svg viewBox="0 0 116 59">
                    <path className={styles.travel} d={arc(1)}/>
                    {progress > 0 && <path className={styles.amount} d={arc(progress)}/>}
                    <circle className={styles.face} cx="58" cy="31" r="16"/>
                    <circle className={styles.mark} cx={marker.x} cy={marker.y} r="3.4"/>
                </svg>
            </div>
            <input ref={input} id={id} className={styles.range} type="range" min={min} max={max} step={step}
                value={value} aria-valuetext={stored === undefined && key === 'releaseSeconds' ? 'Patch default' : display(value)}
                onChange={event => onChange(key, event.currentTarget.valueAsNumber)}
                onPointerDown={event => {
                    if (!event.isPrimary || event.button !== 0) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    onAudition(true);
                }}
                onPointerUp={() => onAudition(false)}
                onPointerCancel={() => onAudition(false)}
                onLostPointerCapture={() => onAudition(false)}
                onBlur={() => { drag.current = null; onAudition(false); }}
                onKeyDown={event => {
                    if (event.key === 'Escape') drag.current = null;
                    if (sliderKeys.has(event.key)) onAudition(true);
                    if (event.key === 'Backspace' || event.key === 'Delete') {
                        event.preventDefault();
                        onChange(key);
                    }
                }} onKeyUp={event => { if (sliderKeys.has(event.key)) onAudition(false); }}/>
            <output htmlFor={id} className={styles.value}>{stored === undefined && key === 'releaseSeconds' ? 'Patch' : display(value)}</output>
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

export function GardenToneControls({ value, onChange, onAudition, visual = 'svg' }: {
    value: GardenPatchControls;
    onChange: (key: Control, value?: number) => void;
    onAudition: (active: boolean) => void;
    /** 'r3f' hides the 2D dial art (the 3D knob renders behind it); hit area, input and labels stay. */
    visual?: 'svg' | 'r3f';
}) {
    return <div className={visual === 'r3f' ? `${styles.controls} ${styles.controls3d}` : styles.controls} data-visual={visual}
        role="group" aria-label="Patch sound controls">
        {controls.map(definition => <ToneControl key={definition.key} definition={definition}
            stored={value[definition.key]} onChange={onChange} onAudition={onAudition}/>)}
    </div>;
}

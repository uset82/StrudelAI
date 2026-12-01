'use client';

import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import {
    GARDEN_BRANCH_LABELS, GARDEN_INNER_RATIO, GARDEN_TRAVEL_RATIO, branchAngle, branchFromPoint,
    clamp01, gestureTransition, radiusFromPoint,
    type GardenGesture, type GardenGestureType, type GardenPointerType,
} from './homeGardenContracts';
import styles from './GardenRadialControl.module.css';

const VIEW = 200;
const CENTER = VIEW / 2;
/**
 * Every branch, the seed and the SVG surface sit on one base, so capture is
 * never load-bearing: the window listeners in `onPointerDown` track the pointer
 * wherever it goes. Skipping capture also removes `lostpointercapture` from the
 * gesture's life, which automation and embedded webviews can fire spuriously.
 */
const CAPTURES_POINTER = false;

export interface GardenRadialControlProps {
    /** Controlled selected branch, 0–11. */
    branch?: number;
    /** Controlled growth for the selected branch, 0–1. */
    radius?: number;
    /** Optional per-branch growth for the other spokes. */
    radii?: readonly number[];
    branchLabels?: readonly string[];
    /** Controlled fine mode. Omit to let the component manage Shift and its Fine button. */
    fine?: boolean;
    /** Mirrors the engine's audition state. This component never creates audio. */
    listening?: boolean;
    disabled?: boolean;
    /** Outer diameter in CSS pixels. The layout shrinks on narrow screens. */
    size?: number;
    onGesture: (gesture: GardenGesture) => void;
    onSelect?: (branch: number) => void;
    onFineChange?: (fine: boolean) => void;
    onSeed?: () => void;
    id?: string;
    className?: string;
}

function pointerKind(value: string): GardenPointerType {
    return value === 'touch' || value === 'pen' || value === 'mouse' ? value : 'mouse';
}

/**
 * Visual Garden control. Emits start / move / end / cancel with branch 0–11 and
 * radius 0–1. Antigravity mounts it and maps those values to the engine and audio.
 */
export function GardenRadialControl({
    branch = 0, radius = 0, radii, branchLabels = GARDEN_BRANCH_LABELS, fine, listening,
    disabled, size = 264, onGesture, onSelect, onFineChange, onSeed, id, className,
}: GardenRadialControlProps) {
    const [fineToggle, setFineToggle] = useState(false);
    const [shiftHeld, setShiftHeld] = useState(false);
    const effectiveFine = fine ?? (fineToggle || shiftHeld);
    const count = Math.max(1, branchLabels.length);
    const drag = useRef<{ id: number; branch: number } | null>(null);

    const lastGrowth = useRef(0);
    const active = useRef(false);
    const send = (type: GardenGestureType, targetBranch: number, targetRadius: number, pointer: GardenPointerType) => {
        const growth = clamp01(targetRadius);
        if (type === 'move' || type === 'end') lastGrowth.current = growth;
        const gesture: GardenGesture = {
            type,
            branch: targetBranch,
            radius: growth,
            fine: effectiveFine,
            pointer,
        };
        const next = gestureTransition(active.current, gesture);
        active.current = next.active;
        if (next.emit) onGesture(gesture);
    };

    const toLocal = (event: PointerEvent<SVGSVGElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const scale = VIEW / Math.max(1, rect.width);
        return {
            dx: (event.clientX - rect.left) * scale - CENTER,
            dy: (event.clientY - rect.top) * scale - CENTER,
        };
    };
    const growthAt = (dx: number, dy: number, targetBranch: number) =>
        radiusFromPoint(dx, dy, targetBranch, VIEW, count);

    /** Screen point to viewBox coordinates, using whatever node owns the gesture. */
    const localFrom = (node: Element, clientX: number, clientY: number) => {
        const rect = node.getBoundingClientRect();
        const scale = VIEW / Math.max(1, rect.width);
        return { dx: (clientX - rect.left) * scale - CENTER, dy: (clientY - rect.top) * scale - CENTER };
    };

    /**
     * The surface tracks the whole gesture on `window`, not only on the SVG.
     * Browsers drop pointer capture at unpredictable moments, and dragging past
     * an edge or across the branch buttons is normal, so the pointer must keep
     * sounding until the musician really lets go. `pointerup` closes with end,
     * `pointercancel` closes with cancel, and a lost capture closes with end so
     * the engine never keeps a note alive. Release is idempotent: exactly one
     * terminal event per start.
     */
    const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
        if (disabled || !event.isPrimary || event.button !== 0) return;
        const surface = event.currentTarget;
        const pointerId = event.pointerId;
        const pointer = pointerKind(event.pointerType);
        const { dx, dy } = toLocal(event);
        const nextBranch = branchFromPoint(dx, dy, count);
        /* Capture is opt-in and off by default: the window listeners already track the pointer,
           and Chromium releases a capture immediately after it is granted. */
        if (CAPTURES_POINTER) { try { surface.setPointerCapture(pointerId); } catch { /* window listeners still work */ } }
        drag.current = { id: pointerId, branch: nextBranch };
        onSelect?.(nextBranch);
        send('start', nextBranch, growthAt(dx, dy, nextBranch), pointer);

        const onMove = (move: globalThis.PointerEvent) => {
            const current = drag.current;
            if (!current || current.id !== move.pointerId) return;
            const local = localFrom(surface, move.clientX, move.clientY);
            send('move', current.branch, growthAt(local.dx, local.dy, current.branch), pointer);
        };
        const onUp = (up: globalThis.PointerEvent) => {
            const current = drag.current;
            if (!current || current.id !== up.pointerId) { stop(); return; }
            const local = localFrom(surface, up.clientX, up.clientY);
            drag.current = null;
            stop();
            send('end', current.branch, growthAt(local.dx, local.dy, current.branch), pointer);
        };
        const onCancel = (cancel: globalThis.PointerEvent) => {
            const current = drag.current;
            if (!current || current.id !== cancel.pointerId) { stop(); return; }
            drag.current = null;
            stop();
            send('cancel', current.branch, lastGrowth.current, pointer);
        };
        const onLost = (lost: globalThis.PointerEvent) => {
            const current = drag.current;
            if (!current || current.id !== lost.pointerId) { stop(); return; }
            drag.current = null;
            stop();
            send('end', current.branch, lastGrowth.current, pointer);
        };
        function stop() {
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
            window.removeEventListener('lostpointercapture', onLost, true);
        }
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('lostpointercapture', onLost, true);
    };

    /** Keyboard auditions are deliberate: one start, one move and one end per key. */
    const keyboardGesture = (nextBranch: number, nextRadius: number) => {
        const safeBranch = ((nextBranch % count) + count) % count;
        const safeRadius = clamp01(nextRadius);
        onSelect?.(safeBranch);
        send('start', safeBranch, safeRadius, 'keyboard');
        send('move', safeBranch, safeRadius, 'keyboard');
        send('end', safeBranch, safeRadius, 'keyboard');
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Shift') { setShiftHeld(true); return; }
        if (disabled) return;
        const step = effectiveFine ? 0.01 : 0.05;
        switch (event.key) {
            case 'ArrowRight': case 'ArrowDown': keyboardGesture(branch + 1, radius); break;
            case 'ArrowLeft': case 'ArrowUp': keyboardGesture(branch - 1, radius); break;
            case '+': case '=': keyboardGesture(branch, radius + step); break;
            case '-': case '_': keyboardGesture(branch, radius - step); break;
            case 'PageUp': keyboardGesture(branch, radius + 0.2 * (effectiveFine ? 0.25 : 1)); break;
            case 'PageDown': keyboardGesture(branch, radius - 0.2 * (effectiveFine ? 0.25 : 1)); break;
            case 'Home': keyboardGesture(branch, 0); break;
            case 'End': keyboardGesture(branch, 1); break;
            case 'Escape':
                if (drag.current) {
                    send('cancel', drag.current.branch, radius, 'keyboard');
                    drag.current = null;
                } else return;
                break;
            default: return;
        }
        event.preventDefault();
    };

    const guideRadii = [GARDEN_INNER_RATIO, GARDEN_INNER_RATIO + GARDEN_TRAVEL_RATIO / 2, GARDEN_INNER_RATIO + GARDEN_TRAVEL_RATIO, 0.42];
    const growthOf = (index: number) => clamp01(radii?.[index] ?? (index === branch ? radius : 0));

    return <div id={id} className={`${styles.control}${className ? ` ${className}` : ''}`}
        style={{ '--radial-size': `${size}px` } as CSSProperties}
        role="group" aria-label={`Garden seed and ${count} branches`}
        aria-disabled={disabled || undefined} data-listening={listening || undefined}
        tabIndex={disabled ? -1 : 0} onKeyDown={onKeyDown} onKeyUp={event => { if (event.key === 'Shift') setShiftHeld(false); }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setShiftHeld(false); }}>
        <div className={styles.stage}>
            <svg className={styles.spokes} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true"
                onPointerDown={onPointerDown}>
                {guideRadii.map(value => <circle key={value} className={styles.guide} cx={CENTER} cy={CENTER} r={value * VIEW}/>)}
                {Array.from({ length: count }, (_, index) => {
                    const angle = branchAngle(index, count);
                    const point = (distance: number) => ({ x: CENTER + Math.cos(angle) * distance, y: CENTER + Math.sin(angle) * distance });
                    const root = point(16);
                    const end = point(84);
                    const current = point(VIEW * (GARDEN_INNER_RATIO + GARDEN_TRAVEL_RATIO * growthOf(index)));
                    return <g key={index} data-selected={index === branch || undefined}>
                        <line className={styles.axis} x1={root.x} y1={root.y} x2={end.x} y2={end.y}/>
                        <line className={styles.growth} x1={root.x} y1={root.y} x2={current.x} y2={current.y}/>
                        <circle className={styles.tip} cx={current.x} cy={current.y} r={index === branch ? 3.4 : 2.4}/>
                    </g>;
                })}
                <circle className={styles.seedRing} cx={CENTER} cy={CENTER} r={VIEW * GARDEN_INNER_RATIO}/>
            </svg>

            <button type="button" className={`${styles.node} ${styles.seed}`} onClick={onSeed}
                aria-label="Parent seed" disabled={disabled || !onSeed}>
                <span aria-hidden="true">S</span>
            </button>
            {branchLabels.slice(0, count).map((label, index) => {
                const angle = branchAngle(index, count);
                return <button key={`${index}-${label}`} type="button" className={`${styles.node} ${styles.branch}`}
                    style={{ left: `${50 + Math.cos(angle) * 46}%`, top: `${50 + Math.sin(angle) * 46}%` }}
                    aria-label={`Branch ${index + 1}, ${label}`} aria-pressed={index === branch}
                    disabled={disabled}
                    onClick={() => keyboardGesture(index, growthOf(index))}>
                    {label}
                </button>;
            })}
        </div>

        <div className={styles.footer}>
            <p className={styles.readout} role="status" aria-live="polite">
                <span>Branch {String(branch + 1).padStart(2, '0')} · {branchLabels[branch] ?? '—'}</span>
                <span>{Math.round(clamp01(radius) * 100)}% growth</span>
                {effectiveFine && <span className={styles.fineBadge}>Fine</span>}
                {listening && <span className={styles.liveBadge}>Auditioning</span>}
            </p>
            {fine === undefined && <button type="button" className={styles.fineToggle} aria-pressed={fineToggle}
                onClick={() => { const next = !fineToggle; setFineToggle(next); onFineChange?.(next); }}>
                Fine
            </button>}
        </div>
        <p className={styles.hint}>Drag a spoke or focus a branch: arrows select, +/− grow, Shift or Fine for small steps, Escape cancels.</p>
    </div>;
}

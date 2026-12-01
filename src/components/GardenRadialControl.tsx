'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Sprout } from 'lucide-react';
import {
    GARDEN_BRANCH_LABELS, GARDEN_INNER_RATIO, GARDEN_TRAVEL_RATIO, branchAngle, branchFromPoint,
    clamp01, gestureTransition, radiusFromPoint,
    type GardenGesture, type GardenGestureType, type GardenPointerType,
} from './homeGardenContracts';
import styles from './GardenRadialControl.module.css';

/* Same 200-unit frame as the Studio Garden map: centre 100, root 16, ring 27, travel 40, end 84. */
const VIEW = 200;
const CENTER = VIEW / 2;
const ROOT = 16;
const END = 84;
const RING = GARDEN_INNER_RATIO * VIEW;
const TRAVEL = GARDEN_TRAVEL_RATIO * VIEW;

export interface GardenRadialControlProps {
    /** Controlled selected branch, 0–11. */
    branch?: number;
    /** Controlled growth for the selected branch, 0–1. */
    radius?: number;
    /** Optional per-branch growth for the other spokes. */
    radii?: readonly number[];
    branchLabels?: readonly string[];
    /** Controlled fine mode. Omit to let the component manage Shift and its Fine chip. */
    fine?: boolean;
    /** Mirrors the engine's audition state. This component never creates audio. */
    listening?: boolean;
    disabled?: boolean;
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
 * Garden map for the Grow view. It renders the Studio's own Garden classes
 * (`garden-map`, `garden-spokes`, `garden-guide`, `garden-axis`, `garden-growth`,
 * `garden-tip`, `garden-note`, `garden-map-seed`) from `instruments.css`, so it
 * looks exactly like the rest of the instrument instead of shipping a second
 * palette. Only the Fine chip and the listening accent live in this module.
 *
 * It emits start / move / end / cancel with branch 0–11 and radius 0–1.
 * Antigravity mounts it and maps those values to the engine and audio.
 */
export function GardenRadialControl({
    branch = 0, radius = 0, radii, branchLabels = GARDEN_BRANCH_LABELS, fine, listening,
    disabled, onGesture, onSelect, onFineChange, onSeed, id, className,
}: GardenRadialControlProps) {
    const [fineToggle, setFineToggle] = useState(false);
    const [shiftHeld, setShiftHeld] = useState(false);
    const effectiveFine = fine ?? (fineToggle || shiftHeld);
    const count = Math.max(1, branchLabels.length);
    const drag = useRef<{ cancel: () => void; listeners: AbortController } | null>(null);
    const lastGrowth = useRef(0);
    const active = useRef(false);
    useEffect(() => () => { drag.current?.listeners.abort(); }, []);

    const send = (type: GardenGestureType, targetBranch: number, targetRadius: number, pointer: GardenPointerType) => {
        const growth = clamp01(targetRadius);
        lastGrowth.current = growth;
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

    const growthOf = (index: number) => clamp01(radii?.[index] ?? (index === branch ? radius : 0));
    const point = (index: number, distance: number) => {
        const angle = branchAngle(index, count);
        return { x: CENTER + Math.cos(angle) * distance, y: CENTER + Math.sin(angle) * distance };
    };
    const localFrom = (node: Element, clientX: number, clientY: number) => {
        const rect = node.getBoundingClientRect();
        const scale = VIEW / Math.max(1, rect.width);
        return { dx: (clientX - rect.left) * scale - CENTER, dy: (clientY - rect.top) * scale - CENTER };
    };
    const growthAt = (dx: number, dy: number, targetBranch: number) =>
        radiusFromPoint(dx, dy, targetBranch, VIEW, count);

    /**
     * The whole gesture is tracked on `window`. Pointer capture is deliberately
     * not used: Chromium releases it immediately after granting it, which used
     * to close the drag on press. `pointerup` closes with end, `pointercancel`
     * and lost capture cancel the audition. Only the initiating pointer may finish it.
     */
    const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
        if (disabled || drag.current || !event.isPrimary || event.button !== 0) return;
        const surface = event.currentTarget;
        const pointerId = event.pointerId;
        const pointer = pointerKind(event.pointerType);
        const { dx, dy } = localFrom(surface, event.clientX, event.clientY);
        const nextBranch = branchFromPoint(dx, dy, count);
        const listeners = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        const finish = (type: 'end' | 'cancel', growth: number) => {
            drag.current = null;
            listeners.abort();
            send(type, nextBranch, growth, pointer);
        };
        const cancel = () => finish('cancel', lastGrowth.current);
        drag.current = { cancel, listeners };
        onSelect?.(nextBranch);
        send('start', nextBranch, growthAt(dx, dy, nextBranch), pointer);

        const onMove = (move: globalThis.PointerEvent) => {
            if (move.pointerId !== pointerId) return;
            if (!surface.getClientRects().length) { cancel(); return; }
            const local = localFrom(surface, move.clientX, move.clientY);
            send('move', nextBranch, growthAt(local.dx, local.dy, nextBranch), pointer);
        };
        const onUp = (up: globalThis.PointerEvent) => {
            if (up.pointerId !== pointerId) return;
            if (!surface.getClientRects().length) { cancel(); return; }
            const local = localFrom(surface, up.clientX, up.clientY);
            finish('end', growthAt(local.dx, local.dy, nextBranch));
        };
        const onCancel = (event: globalThis.PointerEvent) => {
            if (event.pointerId === pointerId) cancel();
        };
        window.addEventListener('pointermove', onMove, options);
        window.addEventListener('pointerup', onUp, options);
        window.addEventListener('pointercancel', onCancel, options);
        window.addEventListener('lostpointercapture', onCancel, options);
        window.addEventListener('blur', cancel, { signal: listeners.signal });
        window.addEventListener('hashchange', cancel, options);
        document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); }, options);
    };

    /** Keyboard auditions are deliberate: one start, one move and one end per key. */
    const keyboardGesture = (nextBranch: number, nextRadius: number) => {
        if (drag.current) return;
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
                    drag.current.cancel();
                } else return;
                break;
            default: return;
        }
        event.preventDefault();
    };

    return <div id={id} className={`garden-map ${styles.control}${className ? ` ${className}` : ''}`}
        role="group" aria-label={`Seed and ${count} branches`}
        aria-disabled={disabled || undefined} data-listening={listening || undefined}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={onKeyDown} onKeyUp={event => { if (event.key === 'Shift') setShiftHeld(false); }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setShiftHeld(false); }}>
        <svg viewBox={`0 0 ${VIEW} ${VIEW}`} className="garden-spokes" aria-hidden="true"
            onPointerDown={onPointerDown}>
            {[RING, RING + TRAVEL / 2, RING + TRAVEL, END].map(value =>
                <circle className="garden-guide" key={value} cx={CENTER} cy={CENTER} r={value}/>)}
            {Array.from({ length: count }, (_, index) => {
                const root = point(index, ROOT);
                const end = point(index, END);
                const tip = point(index, RING + TRAVEL * growthOf(index));
                return <g key={index} data-selected={index === branch}>
                    <line className="garden-axis" x1={root.x} y1={root.y} x2={end.x} y2={end.y}/>
                    <line className="garden-growth" x1={root.x} y1={root.y} x2={tip.x} y2={tip.y}/>
                    <circle className="garden-tip" cx={tip.x} cy={tip.y} r={index === branch ? 2.7 : 2}/>
                    <title>{`${branchLabels[index] ?? index} branch`}</title>
                </g>;
            })}
        </svg>

        <button type="button" className="garden-map-seed" onClick={onSeed}
            aria-label="Edit parent seed DNA" title="Edit parent seed DNA" disabled={disabled || !onSeed}>
            <Sprout/><span>Seed</span>
        </button>

        {branchLabels.slice(0, count).map((label, index) => {
            const { x, y } = point(index, END);
            return <button key={`${index}-${label}`} type="button" className="garden-note" data-branch={index}
                style={{ left: `${x / 2}%`, top: `${y / 2}%` }}
                aria-label={`${label} branch`} aria-pressed={index === branch} title={`${label} branch`}
                disabled={disabled}
                onClick={() => keyboardGesture(index, growthOf(index))}>
                {label}
            </button>;
        })}

        {fine === undefined && <button type="button" className={styles.fineChip} aria-pressed={fineToggle}
            aria-label="Fine growth steps" title="Fine growth steps (or hold Shift)"
            onClick={() => { const next = !fineToggle; setFineToggle(next); onFineChange?.(next); }}>
            Fine
        </button>}
    </div>;
}

'use client';

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Sprout } from 'lucide-react';
import { getGardenPlantSkeleton, hitGardenPlantBranch } from '@/lib/synplant/plantGeometry';
import { GardenPlantScene } from './GardenPlantScene';
import {
    GARDEN_BRANCH_LABELS, GARDEN_CENTER, GARDEN_PLANT_LIMIT, GARDEN_RING_HIT_INNER_RATIO,
    GARDEN_RING_HIT_RATIO, GARDEN_TRAVEL_RATIO, GARDEN_VIEW, branchAngle, clamp01, growthPercent,
    sectorLabelPosition, sectorPath, type GardenGesture, type GardenPointerType,
} from './homeGardenContracts';
import styles from './GardenRadialControl.module.css';

export interface GardenRadialControlProps {
    branch?: number;
    radius?: number;
    radii?: readonly number[];
    branchLabels?: readonly string[];
    fine?: boolean;
    listening?: boolean;
    plantSeed?: string;
    modWheel?: number;
    onModWheelChange?: (value: number) => void;
    onPlayNote?: (branch: number) => void;
    disabled?: boolean;
    onGesture: (gesture: GardenGesture) => void;
    onSelect?: (branch: number) => void;
    onFineChange?: (fine: boolean) => void;
    onSeed?: () => void;
    id?: string;
    className?: string;
}

function pointInBulb(svg: SVGSVGElement, event: { clientX: number; clientY: number }) {
    const rect = svg.getBoundingClientRect();
    const scale = GARDEN_VIEW / rect.width;
    return {
        x: (event.clientX - rect.left) * scale - GARDEN_CENTER,
        y: (event.clientY - rect.top) * scale - GARDEN_CENTER,
        scale,
    };
}

const WHEEL_MIN = 36;
const WHEEL_TRAVEL = 23;
function wheelPoint(radius: number, degrees: number) {
    const radians = degrees * Math.PI / 180;
    return { x: 100 + radius * Math.cos(radians), y: 100 + radius * Math.sin(radians) };
}

export function GardenRadialControl({
    branch = 0, radius = 0, radii, branchLabels = GARDEN_BRANCH_LABELS, fine, listening,
    plantSeed = 'Garden', modWheel, onModWheelChange, onPlayNote, disabled, onGesture,
    onSelect, onFineChange, onSeed, id, className,
}: GardenRadialControlProps) {
    const [fineToggle, setFineToggle] = useState(false);
    const [hoverBranch, setHoverBranch] = useState<number | null>(null);
    const [localWheel, setLocalWheel] = useState(0);
    const [wheelActive, setWheelActive] = useState(false);
    const [dragging, setDragging] = useState(false);
    const drag = useRef<(() => void) | null>(null);
    const wheelDrag = useRef<(() => void) | null>(null);
    const ringRef = useRef<SVGSVGElement>(null);
    const wheelInput = useRef<HTMLInputElement>(null);
    const scaleId = useId();
    const count = Math.min(12, branchLabels.length);
    const effectiveFine = fine ?? fineToggle;
    const value = clamp01(modWheel ?? localWheel);
    const skeleton = useMemo(() => getGardenPlantSkeleton(plantSeed), [plantSeed]);
    const lengths = useMemo(() => Array.from({ length: count }, (_, i) =>
        clamp01(radii?.[i] ?? (i === branch ? radius : 0))), [branch, count, radii, radius]);
    const sectors = useMemo(() => Array.from({ length: count }, (_, i) => ({
        face: sectorPath(i, count),
        hit: sectorPath(i, count, GARDEN_RING_HIT_INNER_RATIO * GARDEN_VIEW, GARDEN_RING_HIT_RATIO * GARDEN_VIEW),
        label: sectorLabelPosition(i, count, 84),
    })), [count]);
    useEffect(() => () => {
        drag.current?.();
        wheelDrag.current?.();
    }, [plantSeed, disabled]);

    const setWheel = (next: number) => {
        const position = Math.round(clamp01(next) * 100) / 100;
        if (modWheel === undefined) setLocalWheel(position);
        onModWheelChange?.(position);
    };
    const hitBranch = (event: ReactPointerEvent<SVGCircleElement>) => {
        const svg = event.currentTarget.ownerSVGElement!;
        const { x, y, scale } = pointInBulb(svg, event);
        return hitGardenPlantBranch(skeleton, lengths, x, y, (event.pointerType === 'touch' ? 10 : 5) * scale);
    };
    const startBranch = (event: ReactPointerEvent<SVGCircleElement>) => {
        if (disabled || drag.current || !event.isPrimary || event.button !== 0) return;
        const index = hitBranch(event);
        if (index === null) return;
        const target = event.currentTarget;
        const svg = target.ownerSVGElement!;
        const owner = event.pointerId;
        const pointer: GardenPointerType = event.pointerType === 'touch' || event.pointerType === 'pen' ? event.pointerType : 'mouse';
        const start = pointInBulb(svg, event);
        const angle = branchAngle(index, count);
        const startGrowth = lengths[index];
        let moved = false;
        let current = startGrowth;
        const emit = (type: GardenGesture['type'], shift = false) =>
            onGesture({ type, pointer, branch: index, radius: current, fine: effectiveFine || shift });
        const listeners = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        const finish = (type: 'end' | 'cancel', shift = false) => {
            listeners.abort();
            drag.current = null;
            setDragging(false);
            setHoverBranch(null);
            emit(type, shift);
        };
        const cancel = () => finish('cancel');
        const move = (e: globalThis.PointerEvent) => {
            if (e.pointerId !== owner) return;
            if ((pointer !== 'touch' && !(e.buttons & 1)) || !svg.getClientRects().length) { cancel(); return; }
            const local = pointInBulb(svg, e);
            const dx = local.x - start.x;
            const dy = local.y - start.y;
            if (!moved && Math.hypot(dx, dy) / start.scale < (pointer === 'touch' ? 8 : 4)) return;
            moved = true;
            const projected = dx * Math.cos(angle) + dy * Math.sin(angle);
            const next = Math.round(clamp01(startGrowth + projected / (GARDEN_TRAVEL_RATIO * GARDEN_VIEW)) * 1000) / 1000;
            if (next === current) return;
            current = next;
            emit('move', e.shiftKey);
        };
        window.addEventListener('pointermove', move, options);
        window.addEventListener('pointerup', e => { if (e.pointerId === owner) finish('end', e.shiftKey); }, options);
        window.addEventListener('pointercancel', e => { if (e.pointerId === owner) cancel(); }, options);
        window.addEventListener('lostpointercapture', e => { if (e.target === target && e.pointerId === owner) cancel(); }, options);
        window.addEventListener('blur', cancel, { signal: listeners.signal });
        window.addEventListener('hashchange', cancel, options);
        window.addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        }, options);
        document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); }, options);
        drag.current = cancel;
        setHoverBranch(index);
        setDragging(true);
        try { target.setPointerCapture(owner); } catch { /* Window listeners also handle uncaptured pointers. */ }
        onSelect?.(index);
        emit('start', event.shiftKey);
    };

    const startWheel = (event: ReactPointerEvent<SVGGElement>) => {
        if (disabled || wheelDrag.current || event.button !== 0) return;
        const target = event.currentTarget;
        const svg = target.ownerSVGElement!;
        const start = pointInBulb(svg, event);
        const initialDistance = Math.hypot(start.x, start.y);
        const owner = event.pointerId;
        const listeners = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        const finish = () => { listeners.abort(); wheelDrag.current = null; setWheelActive(false); };
        window.addEventListener('pointermove', e => {
            if (e.pointerId !== owner) return;
            const { x, y } = pointInBulb(svg, e);
            setWheel(value + (Math.hypot(x, y) - initialDistance) / WHEEL_TRAVEL);
        }, options);
        const end = (e: globalThis.PointerEvent) => { if (e.pointerId === owner) finish(); };
        window.addEventListener('pointerup', end, options);
        window.addEventListener('pointercancel', end, options);
        window.addEventListener('lostpointercapture', e => { if (e.target === target) end(e); }, options);
        window.addEventListener('blur', finish, { signal: listeners.signal });
        window.addEventListener('keydown', e => { if (e.key === 'Escape') finish(); }, options);
        wheelDrag.current = finish;
        setWheelActive(true);
        setHoverBranch(null);
        wheelInput.current?.focus({ preventScroll: true });
        try { target.setPointerCapture(owner); } catch { /* Fall back to window tracking. */ }
    };

    const playSector = (index: number) => {
        if (disabled || drag.current) return;
        onSelect?.(index);
        if (onPlayNote) onPlayNote(index);
        else for (const type of ['start', 'end'] as const) {
            onGesture({ type, branch: index, radius: lengths[index], fine: effectiveFine, pointer: 'keyboard' });
        }
    };
    const onSectorKeyDown = (event: KeyboardEvent<SVGGElement>, index: number) => {
        if (disabled || drag.current || event.altKey || event.ctrlKey || event.metaKey) return;
        const smallStep = effectiveFine || event.shiftKey;
        let next = lengths[index];
        switch (event.key) {
            case 'ArrowRight': case 'ArrowDown': case 'ArrowLeft': case 'ArrowUp': {
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
                const other = (index + count + step) % count;
                onSelect?.(other);
                ringRef.current?.querySelector<SVGGElement>(`[data-branch="${other}"]`)?.focus({ preventScroll: true });
                break;
            }
            case 'Enter': case ' ': if (!event.repeat) playSector(index); break;
            case '+': case '=': next += smallStep ? 0.01 : 0.05; break;
            case '-': case '_': next -= smallStep ? 0.01 : 0.05; break;
            case 'PageUp': next += smallStep ? 0.05 : 0.2; break;
            case 'PageDown': next -= smallStep ? 0.05 : 0.2; break;
            case 'Home': next = 0; break;
            case 'End': next = 1; break;
            default: return;
        }
        if (next !== lengths[index]) {
            for (const type of ['start', 'move', 'end'] as const) {
                onGesture({ type, branch: index, radius: clamp01(next), fine: smallStep, pointer: 'keyboard' });
            }
        }
        event.preventDefault();
        event.stopPropagation();
    };

    const wheelRadius = WHEEL_MIN + WHEEL_TRAVEL * value;
    const arcStart = wheelPoint(wheelRadius, 35);
    const arcEnd = wheelPoint(wheelRadius, 74);
    const handle = wheelPoint(wheelRadius, 55);
    const arc = `M${arcStart.x} ${arcStart.y} A${wheelRadius} ${wheelRadius} 0 0 1 ${arcEnd.x} ${arcEnd.y}`;
    return <>
        <div id={id} className={`garden-map ${styles.bulb} ${className ?? ''}`} role="group"
            aria-label={`Grow: seed and ${count} pitch branches`} aria-disabled={disabled || undefined}
            data-growth={growthPercent(lengths[branch])} data-listening={listening || undefined}
            data-selected-branch={branch} data-hover-branch={hoverBranch ?? undefined}
            data-plant-seed={plantSeed} data-radii={JSON.stringify(lengths)} data-dragging={dragging || undefined}>
            <GardenPlantScene key={plantSeed} seedKey={plantSeed} radii={lengths} selectedBranch={branch} hoverBranch={hoverBranch} sounding={!!listening}/>
            <svg viewBox="0 0 200 200" className={styles.surface} aria-hidden="true">
                <circle data-grow-surface="" className={styles.dragSurface} cx="100" cy="100" r={GARDEN_PLANT_LIMIT + 4}
                    onPointerDown={startBranch} onPointerMove={e => {
                        if (!disabled && !drag.current && !e.buttons && e.pointerType !== 'touch') setHoverBranch(hitBranch(e));
                    }} onPointerLeave={() => { if (!drag.current) setHoverBranch(null); }}/>
                <g data-filter-wheel-handle="" className={styles.wheelArc} onPointerDown={startWheel}
                    onPointerEnter={() => { if (!drag.current) setHoverBranch(null); }}>
                    {wheelActive && <circle className={styles.wheelGuide} cx="100" cy="100" r={wheelRadius}/>}
                    <path className={styles.arcHit} d={arc}/>
                    <path className={styles.arcLine} d={arc}/>
                    <circle className={styles.arcKnob} cx={handle.x} cy={handle.y} r="2.1"/>
                </g>
            </svg>
            <svg ref={ringRef} viewBox="0 0 200 200" className={styles.ring}>
                <defs>
                    <linearGradient id={scaleId} x2="0.7" y2="1">
                        <stop stopColor="#66736f"/><stop offset=".42" stopColor="#424c4a"/><stop offset="1" stopColor="#303b3c"/>
                    </linearGradient>
                </defs>
                <circle cx="100" cy="100" r="98" className={styles.rim}/>
                {sectors.map((sector, i) => {
                    const x = sector.label.left * 2;
                    const y = sector.label.top * 2;
                    return <g key={i} className={styles.sector} role="button" tabIndex={disabled ? -1 : (i === branch ? 0 : -1)}
                        aria-label={`${branchLabels[i]}, play at ${growthPercent(lengths[i])} growth`} aria-pressed={i === branch}
                        data-branch={i} data-tip-hover={i === hoverBranch || undefined}
                        onClick={() => playSector(i)} onKeyDown={e => onSectorKeyDown(e, i)}>
                        <path className={styles.sectorHit} d={sector.hit}/>
                        <rect className={styles.sectorHit} x={x - 14.5} y={y - 14.5} width="29" height="29"/>
                        <path className={styles.sectorFace} d={sector.face} fill={`url(#${scaleId})`}/>
                        <path className={styles.sectorSeam} d={sector.face}/>
                        <path className={styles.tick} d="M100 32v-3.5" transform={`rotate(${i * 360 / count} 100 100)`}/>
                        <text x={x} y={y} className={styles.noteLabel}>{branchLabels[i]}</text>
                    </g>;
                })}
            </svg>
        </div>
        <div className={styles.controls} data-grow-controls="">
            {onSeed && <button type="button" className={styles.chip} onClick={onSeed} disabled={disabled}
                aria-label="Edit parent seed DNA"><Sprout size={14}/>Seed</button>}
            <label className={styles.wheelControl}>
                <span>Mod wheel <b>· Filter +</b></span>
                <input ref={wheelInput} type="range" min="0" max="100" step="1" disabled={disabled}
                    aria-label="Mod wheel · Filter +" value={Math.round(value * 100)}
                    onChange={e => setWheel(Number(e.currentTarget.value) / 100)}/>
                <output>{Math.round(value * 100)}%</output>
            </label>
            {fine === undefined && <button type="button" className={styles.chip} aria-pressed={fineToggle}
                aria-label="Fine growth steps" disabled={disabled} onClick={() => {
                    setFineToggle(!fineToggle);
                    onFineChange?.(!fineToggle);
                }}>Fine</button>}
        </div>
    </>;
}

'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Sprout } from 'lucide-react';
import { subscribeLiveGrowth } from '@/lib/synplant/liveGrowthBus';
import { GARDEN_SEED_SIZE, getGardenPlantSkeleton, hitGardenPlantBranch, nearestGardenTwig } from '@/lib/synplant/plantGeometry';
import { GardenPlantScene } from './GardenPlantScene';
import {
    GARDEN_BRANCH_LABELS, GARDEN_CENTER, GARDEN_PLANT_LIMIT, GARDEN_RING_HIT_INNER_RATIO,
    GARDEN_RING_HIT_RATIO, GARDEN_RING_INNER_RATIO, GARDEN_RING_OUTER_RATIO, GARDEN_VIEW,
    branchAngle, branchFromPoint, clamp01, growthPercent,
    sectorLabelPosition, sectorPath, type GardenGesture, type GardenPointerType,
} from './homeGardenContracts';
import styles from './GardenRadialControl.module.css';
import '@/styles/optical-key.css';
import { useGardenStore } from '@/store/useGardenStore';

export interface GardenRadialControlProps {
    /**
     * 'svg' (default) paints the ring and plant in 2D.
     * 'r3f' keeps every hit area, label, focus ring and test hook, but leaves the painting to the 3D
     * instrument behind it. The plant host keeps `[data-garden-plant-scene][data-renderer="webgl"]`,
     * and hover/press/drag state is published to useGardenStore.visual.
     */
    visual?: 'svg' | 'r3f' | 'booting';
    branch?: number;
    radius?: number;
    radii?: readonly number[];
    branchLabels?: readonly string[];
    fine?: boolean;
    listening?: boolean;
    plantSeed?: string;
    modWheel?: number;
    onModWheelChange?: (value: number) => void;
    proximityEnabled?: boolean;
    onProximityChange?: (branch: number | null) => void;
    onWheelAudition?: (active: boolean) => void;
    wheelNeutral?: number;
    onPlayNote?: (branch: number) => void;
    onSectorHover?: (branch: number | null) => void;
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
/** Snappy live drag span in 200-unit view space (~54% faster branch response per pixel of hand travel). */
const LIVE_DRAG_TRAVEL = 26;
/**
 * Strict outer note-ring hover band in 200-unit view space (visible C..B faces span 68..96).
 * Leaving a 3-unit buffer outside the inner brass bezel (67.9) ensures moving inside the
 * plant glass chamber never triggers outer-ring drum beats or note sectors.
 */
const RING_HOVER_INNER = GARDEN_RING_INNER_RATIO * GARDEN_VIEW + 3;
const RING_HOVER_OUTER = GARDEN_RING_OUTER_RATIO * GARDEN_VIEW - 1;
/** Angular hysteresis (~2.2 deg) at sector seams so tiny hand jitter never bounces between neighbors. */
const SECTOR_SEAM_HYSTERESIS = (2.2 * Math.PI) / 180;
/** Cooldown (ms) before re-triggering the exact same sector after a brief rim exit/re-entry. */
const SAME_SECTOR_COOLDOWN_MS = 90;
/** Calm dwell (ms) before inner-bulb melodic twig proximity previews a held note. */
const INNER_PROXIMITY_DWELL_MS = 85;
function wheelPoint(radius: number, degrees: number) {
    const radians = degrees * Math.PI / 180;
    return { x: 100 + radius * Math.cos(radians), y: 100 + radius * Math.sin(radians) };
}

export function GardenRadialControl({
    branch = 0, radius = 0, radii, branchLabels = GARDEN_BRANCH_LABELS, fine, listening,
    plantSeed = 'Garden', modWheel, onModWheelChange, onPlayNote, onSectorHover, disabled, onGesture,
    proximityEnabled = false, onProximityChange, onWheelAudition, wheelNeutral = 0,
    onSelect, onFineChange, onSeed, id, className, visual = 'svg',
}: GardenRadialControlProps) {
    const threeD = visual === 'r3f';
    const setVisual = useGardenStore(state => state.setVisual);
    const [fineToggle, setFineToggle] = useState(false);
    const [hoverBranch, setHoverBranch] = useState<number | null>(null);
    const [hoverSector, setHoverSector] = useState<number | null>(null);
    const hoveredSector = useRef<number | null>(null);
    const lastSectorTrigger = useRef<{ sector: number; at: number }>({ sector: -1, at: 0 });
    const hover = useRef<number | null>(null);
    const hoverVoice = useRef<number | null>(null);
    const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const onProximity = useRef(onProximityChange);
    const onSectorHoverRef = useRef(onSectorHover);
    const onWheel = useRef(onWheelAudition);
    const wheelSounding = useRef(false);
    useEffect(() => {
        onProximity.current = onProximityChange;
        onSectorHoverRef.current = onSectorHover;
        onWheel.current = onWheelAudition;
    }, [onProximityChange, onSectorHover, onWheelAudition]);
    const silenceProximity = useCallback(() => {
        clearTimeout(dwell.current);
        dwell.current = undefined;
        if (hoverVoice.current !== null) onProximity.current?.(null);
        hoverVoice.current = null;
        hover.current = null;
        setHoverBranch(null);
    }, []);
    const updateSectorHover = useCallback((next: number | null) => {
        if (hoveredSector.current === next) return;
        hoveredSector.current = next;
        setHoverSector(next);
        if (threeD) {
            setVisual({ hoverSector: next, ...(next === null ? { pressedSector: null } : {}) });
        }
        if (next !== null) {
            silenceProximity();
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (lastSectorTrigger.current.sector === next && now - lastSectorTrigger.current.at < SAME_SECTOR_COOLDOWN_MS) {
                return;
            }
            lastSectorTrigger.current = { sector: next, at: now };
        }
        onSectorHoverRef.current?.(next);
    }, [silenceProximity, setVisual, threeD]);
    const auditionWheel = useCallback((active: boolean) => {
        if (active === wheelSounding.current) return;
        wheelSounding.current = active;
        onWheel.current?.(active);
    }, []);
    const [localWheel, setLocalWheel] = useState(0);
    const [wheelActive, setWheelActive] = useState(false);
    const [dragging, setDragging] = useState(false);
    const drag = useRef<(() => void) | null>(null);
    const wheelDrag = useRef<(() => void) | null>(null);
    const bulbRef = useRef<HTMLDivElement>(null);
    const ringRef = useRef<SVGSVGElement>(null);
    const wheelInput = useRef<HTMLInputElement>(null);
    const currentArc = useRef<SVGPathElement>(null);
    const sliderPointer = useRef<number | null>(null);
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
    useEffect(() => {
        const cleanup = () => {
            drag.current?.();
            wheelDrag.current?.();
            sliderPointer.current = null;
            silenceProximity();
            updateSectorHover(null);
            auditionWheel(false);
        };
        const visibility = () => { if (document.hidden) cleanup(); };
        const key = () => { if (!drag.current && !wheelDrag.current) silenceProximity(); };
        window.addEventListener('blur', cleanup);
        window.addEventListener('keydown', key, true);
        window.addEventListener('focusin', key, true);
        document.addEventListener('visibilitychange', visibility);
        return () => {
            window.removeEventListener('blur', cleanup);
            window.removeEventListener('keydown', key, true);
            window.removeEventListener('focusin', key, true);
            document.removeEventListener('visibilitychange', visibility);
            cleanup();
        };
    }, [plantSeed, disabled, auditionWheel, silenceProximity, updateSectorHover]);
    useEffect(() => {
        if (proximityEnabled) return;
        clearTimeout(dwell.current);
        dwell.current = undefined;
        if (hoverVoice.current !== null) onProximity.current?.(null);
        hoverVoice.current = null;
    }, [proximityEnabled]);

    const setWheel = (next: number) => {
        const position = Math.round(clamp01(next) * 100) / 100;
        if (modWheel === undefined) setLocalWheel(position);
        onModWheelChange?.(position);
    };
    const hitBranch = (event: ReactPointerEvent<SVGCircleElement>) => {
        const svg = event.currentTarget.ownerSVGElement!;
        const { x, y, scale } = pointInBulb(svg, event);
        const distance = Math.hypot(x, y);
        if (distance <= GARDEN_SEED_SIZE || distance >= GARDEN_PLANT_LIMIT + 3) return null;
        const sector = branchFromPoint(x, y, count);
        // Prefer the clicked sector's own branch when un-grown or within reach so stray side-shoots
        // from an adjacent pitch sector do not hijack clicks aimed at this sector.
        if ((lengths[sector] ?? 0) < 0.25) return sector;
        const sectorOnly = lengths.map((len, idx) => (idx === sector ? len : 0));
        if (hitGardenPlantBranch(skeleton, sectorOnly, x, y, (event.pointerType === 'touch' ? 16 : 13) * scale) === sector) {
            return sector;
        }
        const direct = hitGardenPlantBranch(skeleton, lengths, x, y, (event.pointerType === 'touch' ? 10 : 6) * scale);
        if (direct !== null) return direct;
        return sector;
    };
    const senseBranch = (event: ReactPointerEvent<SVGCircleElement>) => {
        if (disabled || drag.current || wheelSounding.current || event.buttons || event.pointerType === 'touch' || !event.isPrimary) return;
        if (hoveredSector.current !== null) updateSectorHover(null);
        const { x, y, scale } = pointInBulb(event.currentTarget.ownerSVGElement!, event);
        const hit = nearestGardenTwig(skeleton, lengths, x, y, 14 * scale, hover.current, 18 * scale);
        // A fine arc connects the closest twig to the pointer across empty glass.
        // Arc endpoints follow pointer motion without repainting the whole instrument.
        if (currentArc.current) {
            const d = hit && hit.distance > scale * 3
                ? `M${100 + hit.x} ${100 + hit.y} Q${100 + (hit.x + x) / 2 - (y - hit.y) * .22} ${100 + (hit.y + y) / 2 + (x - hit.x) * .22} ${100 + x} ${100 + y}`
                : '';
            currentArc.current.setAttribute('d', d);
        }
        const next = hit?.branch ?? null;
        if (hover.current === next && (!proximityEnabled || hoverVoice.current === next || dwell.current !== undefined)) return;
        clearTimeout(dwell.current);
        if (next === null) { silenceProximity(); return; }
        hover.current = next;
        setHoverBranch(next);
        if (!proximityEnabled) return;
        dwell.current = setTimeout(() => {
            dwell.current = undefined;
            if (hover.current !== next || drag.current || wheelDrag.current || hoverVoice.current === next) return;
            // Direct pitch-to-pitch changes preserve a single continuous voice.
            hoverVoice.current = next;
            onProximity.current?.(next);
        }, INNER_PROXIMITY_DWELL_MS);
    };
    const startBranch = (event: ReactPointerEvent<SVGCircleElement>) => {
        if (disabled || drag.current || wheelSounding.current || !event.isPrimary || event.button !== 0) return;
        if (hoveredSector.current !== null) updateSectorHover(null);
        const index = hitBranch(event) ?? (event.pointerType === 'touch' ? null : hover.current);
        if (index === null) return;
        clearTimeout(dwell.current);
        if (hoverVoice.current !== index) silenceProximity();
        hover.current = null;
        hoverVoice.current = null;
        const target = event.currentTarget;
        const svg = target.ownerSVGElement!;
        const owner = event.pointerId;
        const pointer: GardenPointerType = event.pointerType === 'touch' || event.pointerType === 'pen' ? event.pointerType : 'mouse';
        const start = { x: event.clientX, y: event.clientY };
        const startBulb = pointInBulb(svg, event);
        const startDist = Math.hypot(startBulb.x, startBulb.y);
        const scale = startBulb.scale;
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
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (!moved && Math.hypot(dx, dy) < (pointer === 'touch' ? 6 : 2)) return;
            moved = true;
            const axial = (dx * Math.cos(angle) + dy * Math.sin(angle)) * scale;
            const radialDelta = Math.hypot(startBulb.x + dx * scale, startBulb.y + dy * scale) - startDist;
            // Preserve exact axial projection while boosting drags along curved off-axis branches.
            const travel = radialDelta * axial > 0 && Math.abs(radialDelta) > Math.abs(axial) ? radialDelta : axial;
            const next = Math.round(clamp01(startGrowth + travel / LIVE_DRAG_TRAVEL) * 1000) / 1000;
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
        if (disabled || wheelSounding.current || wheelDrag.current || drag.current || !event.isPrimary || event.button !== 0) return;
        // Keep focus on the native slider, even while the pointer moves its in-bulb handle.
        event.preventDefault();
        silenceProximity();
        const target = event.currentTarget;
        const svg = target.ownerSVGElement!;
        const start = pointInBulb(svg, event);
        const initialDistance = Math.hypot(start.x, start.y);
        const owner = event.pointerId;
        const listeners = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        const finish = () => { listeners.abort(); wheelDrag.current = null; setWheelActive(false); auditionWheel(false); };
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
        window.addEventListener('hashchange', finish, options);
        window.addEventListener('keydown', e => { if (e.key === 'Escape') finish(); }, options);
        wheelDrag.current = finish;
        setWheelActive(true);
        setHoverBranch(null);
        wheelInput.current?.focus({ preventScroll: true });
        auditionWheel(true);
        try { target.setPointerCapture(owner); } catch { /* Fall back to window tracking. */ }
    };

    const playSector = (index: number) => {
        if (disabled || drag.current || wheelSounding.current || wheelDrag.current) return;
        silenceProximity();
        onSelect?.(index);
        if (onPlayNote) onPlayNote(index);
        else for (const type of ['start', 'end'] as const) {
            onGesture({ type, branch: index, radius: lengths[index], fine: effectiveFine, pointer: 'keyboard' });
        }
    };
    const onSectorKeyDown = (event: KeyboardEvent<SVGGElement>, index: number) => {
        if (disabled || drag.current || wheelDrag.current || event.altKey || event.ctrlKey || event.metaKey) return;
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

    const endRangePointer = (event: ReactPointerEvent<HTMLInputElement>) => {
        if (event.pointerId !== sliderPointer.current) return;
        sliderPointer.current = null;
        auditionWheel(false);
    };
    // Publish proximity and drag to the 3D instrument (r3f mode only; cleared on unmount).
    useEffect(() => {
        if (!threeD) return;
        setVisual({ hoverBranch: hoverBranch, draggingBranch: dragging ? branch : null });
    }, [threeD, hoverBranch, dragging, branch, setVisual]);
    useEffect(() => {
        if (!threeD) return;
        return () => setVisual({ hoverSector: null, pressedSector: null, hoverBranch: null, draggingBranch: null });
    }, [threeD, setVisual]);
    const senseRing = (event: ReactPointerEvent<Element>) => {
        if (disabled || drag.current || wheelSounding.current || wheelDrag.current) return;
        if (event.pointerType === 'touch' || event.buttons || !event.isPrimary) return;
        const svg = ringRef.current;
        if (!svg) return;
        const { x, y } = pointInBulb(svg, event);
        const dist = Math.hypot(x, y);
        if (dist >= RING_HOVER_INNER && dist <= RING_HOVER_OUTER) {
            const current = hoveredSector.current;
            let next = branchFromPoint(x, y, count);
            if (current !== null && next !== current) {
                let delta = Math.atan2(y, x) - branchAngle(current, count);
                while (delta > Math.PI) delta -= Math.PI * 2;
                while (delta < -Math.PI) delta += Math.PI * 2;
                if (Math.abs(delta) <= (Math.PI / count) + SECTOR_SEAM_HYSTERESIS) {
                    next = current;
                }
            }
            updateSectorHover(next);
        } else if (hoveredSector.current !== null) {
            updateSectorHover(null);
        }
    };
    const sectorPointer = (i: number) => ({
        onPointerEnter: (event: ReactPointerEvent<SVGGElement>) => {
            senseRing(event);
        },
        onPointerLeave: () => {
            if (threeD) setVisual({ pressedSector: null });
        },
        onPointerDown: () => { if (threeD) setVisual({ pressedSector: i }); },
        onPointerUp: () => { if (threeD) setVisual({ pressedSector: null }); },
        onPointerCancel: () => { if (threeD) setVisual({ pressedSector: null }); },
    });
    const wheelRadius = WHEEL_MIN + WHEEL_TRAVEL * value;
    const arcStart = wheelPoint(wheelRadius, 35);
    const arcEnd = wheelPoint(wheelRadius, 74);
    const handle = wheelPoint(wheelRadius, 55);
    const arc = `M${arcStart.x} ${arcStart.y} A${wheelRadius} ${wheelRadius} 0 0 1 ${arcEnd.x} ${arcEnd.y}`;
    useLayoutEffect(() => subscribeLiveGrowth((liveRadii, activeBranch) => {
        const el = bulbRef.current;
        if (!el) return;
        el.setAttribute('data-radii', JSON.stringify(liveRadii));
        el.setAttribute('data-growth', growthPercent(liveRadii[activeBranch] ?? 0));
    }), []);

    return <>
        <div ref={bulbRef} id={id} className={`garden-map ${styles.bulb} ${className ?? ''}`} role="group"
            aria-label={`Grow: seed and ${count} pitch branches`} aria-disabled={disabled || undefined}
            data-growth={growthPercent(lengths[branch])} data-listening={listening || undefined}
            data-selected-branch={branch} data-hover-branch={hoverBranch ?? undefined}
            data-hover-sector={hoverSector ?? undefined}
            data-plant-seed={plantSeed} data-radii={JSON.stringify(lengths)} data-dragging={dragging || undefined}
            data-visual={visual}
            onPointerMove={senseRing}
            onPointerLeave={() => { if (!drag.current) { silenceProximity(); updateSectorHover(null); } }}>
            {visual === 'r3f'
                ? <div className={styles.sceneHost} data-garden-plant-scene="" data-renderer="webgl" data-engine="r3f" aria-hidden="true"/>
                : visual === 'booting'
                    ? <div className={styles.sceneHost} data-garden-plant-booting="" aria-hidden="true"/>
                    : <GardenPlantScene key={plantSeed} seedKey={plantSeed} radii={lengths} selectedBranch={branch} hoverBranch={hoverBranch} sounding={!!listening}/>}
            <svg viewBox="0 0 200 200" className={styles.surface} aria-hidden="true">
                <path ref={currentArc} data-proximity-arc="" className={styles.proximityArc}/>
                <circle data-grow-surface="" className={styles.dragSurface} cx="100" cy="100" r={GARDEN_PLANT_LIMIT + 4}
                    onPointerDown={startBranch} onPointerEnter={() => updateSectorHover(null)} onPointerMove={senseBranch}
                    onPointerLeave={() => { if (!drag.current) silenceProximity(); }}/>
                <g data-filter-wheel-handle="" className={styles.wheelArc} onPointerDown={startWheel}
                    onDoubleClick={() => { if (!disabled) setWheel(wheelNeutral); }}
                    onPointerEnter={() => { if (!drag.current) silenceProximity(); }}>
                    {wheelActive && <circle className={styles.wheelGuide} cx="100" cy="100" r={wheelRadius}/>}
                    <path className={styles.arcHit} d={arc}/>
                    <path className={styles.arcLine} d={arc}/>
                    <circle className={styles.arcKnob} cx={handle.x} cy={handle.y} r="2.1"/>
                </g>
            </svg>
            <svg ref={ringRef} viewBox="0 0 200 200" className={threeD ? `${styles.ring} ${styles.ring3d}` : styles.ring} onFocus={silenceProximity}
                onPointerDown={() => { if (!drag.current) silenceProximity(); }}>
                <defs>
                    <linearGradient id={scaleId} x2="0.7" y2="1">
                        {visual === 'booting'
                            ? <><stop stopColor="#263529"/><stop offset=".48" stopColor="#172219"/><stop offset="1" stopColor="#0f1711"/></>
                            : <><stop stopColor="#66736f"/><stop offset=".42" stopColor="#424c4a"/><stop offset="1" stopColor="#303b3c"/></>}
                    </linearGradient>
                </defs>
                <circle cx="100" cy="100" r="98" className={styles.rim} style={visual === 'booting' ? { stroke: '#c89b52', strokeWidth: 2.2, fill: '#0c130f' } : undefined}/>
                {sectors.map((sector, i) => {
                    const x = sector.label.left * 2;
                    const y = sector.label.top * 2;
                    return <g key={i} className={styles.sector} role="button" tabIndex={disabled ? -1 : (i === branch ? 0 : -1)}
                        aria-label={`${branchLabels[i]}, play at ${growthPercent(lengths[i])} growth`} aria-pressed={i === branch}
                        data-branch={i} data-tip-hover={i === hoverBranch || undefined} data-sector-hover={i === hoverSector || undefined}
                        onClick={() => playSector(i)} onKeyDown={e => onSectorKeyDown(e, i)} {...sectorPointer(i)}>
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
            {onSeed && <button type="button" className={`${styles.chip} optical-key optical-key--tab`} onClick={onSeed} disabled={disabled}
                aria-label="Edit parent seed DNA"><Sprout size={14}/>Seed</button>}
            <label className={styles.wheelControl}>
                <span>Mod wheel <b>· Filter +</b></span>
                <input ref={wheelInput} type="range" min="0" max="100" step="1" disabled={disabled}
                    aria-label="Mod wheel · Filter +" value={Math.round(value * 100)}
                    onPointerDown={event => {
                        if (!event.isPrimary || drag.current || wheelSounding.current || event.button !== 0) return;
                        silenceProximity();
                        sliderPointer.current = event.pointerId;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        auditionWheel(true);
                    }}
                    onPointerUp={endRangePointer} onPointerCancel={endRangePointer}
                    onLostPointerCapture={endRangePointer} onBlur={() => {
                        if (!wheelDrag.current) { sliderPointer.current = null; auditionWheel(false); }
                    }}
                    onKeyDown={event => {
                        if (!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(event.key)) return;
                        if (event.key === 'Home') { event.preventDefault(); setWheel(wheelNeutral); }
                        auditionWheel(true);
                    }} onKeyUp={() => auditionWheel(false)} onDoubleClick={() => setWheel(wheelNeutral)}
                    onChange={e => setWheel(Number(e.currentTarget.value) / 100)}/>
                <output>{Math.round(value * 100)}%</output>
            </label>
            {fine === undefined && <button type="button" className={`${styles.chip} optical-key optical-key--tab`} aria-pressed={fineToggle}
                aria-label="Fine growth steps" disabled={disabled} onClick={() => {
                    setFineToggle(!fineToggle);
                    onFineChange?.(!fineToggle);
                }}>Fine</button>}
        </div>
    </>;
}

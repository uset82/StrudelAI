'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import type { BotanicalTraits } from '@/lib/synplant/botanical/botanicalGenome';
import { GARDEN_DEPTH_SHEAR } from '@/lib/synplant/botanical/sectorGeometry';
import { toneValue01 } from '../GardenToneControls';
import type { GardenStageMapping } from './scene/ObliqueCamera';
import styles from './GardenInstrumentStage.module.css';

const loadGarden3D = () => import('./GardenInstrument3D');
const GardenInstrument3D = dynamic(loadGarden3D, { ssr: false });

let assetsPreloaded = false;
function preloadGardenAssets() {
    if (assetsPreloaded) return;
    assetsPreloaded = true;
    void loadGarden3D();
    if (typeof fetch === 'function') {
        void fetch('/models/garden/garden-specimen.glb').catch(() => {});
        void fetch('/models/garden/garden-hardware.glb').catch(() => {});
    }
}

let cachedWebGLSupport: boolean | null = null;
function probeWebGLSupport(): boolean {
    if (typeof document === 'undefined') return false;
    if (cachedWebGLSupport !== null) return cachedWebGLSupport;
    try {
        const probe = document.createElement('canvas');
        const ctx = probe.getContext('webgl2') || probe.getContext('webgl');
        cachedWebGLSupport = Boolean(ctx);
        ctx?.getExtension('WEBGL_lose_context')?.loseContext();
        return cachedWebGLSupport;
    } catch {
        cachedWebGLSupport = false;
        return false;
    }
}

export type GardenInstrumentVisual = 'booting' | 'r3f' | 'svg';

/** Knob art radius in world units (value arc outer edge), used to fit each 3D knob to its DOM dial. */
const KNOB_ART_RADIUS = 16;
const KNOB_FACE_Z = 10.4;

interface StageLayout {
    mapping: GardenStageMapping;
    knobs: Array<{ id: string; x: number; y: number; scale: number }>;
}

declare global {
    interface Window {
        __garden3dLayout?: {
            ringScreen: { cx: number; cy: number; r: number };
            knobs: Record<string, { cx: number; cy: number }>;
        };
    }
}

/**
 * Mounts the photoreal 3D instrument behind the live Garden DOM and keeps the two aligned.
 * - `#garden-radial-control` (200-unit frame) sets the camera mapping.
 * - Each `[data-tone-control] [data-tone-dial]` sets a knob position and scale.
 * - `onVisualChange('r3f')` fires only after the scene has rendered. If WebGL is missing or lost,
 *   the caller keeps the 2D renderer ('svg').
 */
export function GardenInstrumentStage({ active, seedKey, radii, selectedSector, controls, traits, onVisualChange }: {
    active: boolean;
    seedKey: string;
    radii: readonly number[];
    selectedSector: number;
    controls: GardenPatchControls;
    traits: BotanicalTraits;
    onVisualChange: (visual: GardenInstrumentVisual) => void;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const [layout, setLayout] = useState<StageLayout | null>(null);
    const [ready, setReady] = useState(false);
    const [webglLost, setWebglLost] = useState(false);
    const webglSupported = probeWebGLSupport() && !webglLost;

    useEffect(() => {
        if (active && webglSupported) {
            preloadGardenAssets();
        }
    }, [active, webglSupported]);

    useLayoutEffect(() => {
        if (!active) return;
        const host = hostRef.current;
        const frame = host?.parentElement;
        if (!host || !frame) return;
        let frameHandle = 0;
        const measure = () => {
            const ring = frame.querySelector<HTMLElement>('#garden-radial-control');
            const h = host.getBoundingClientRect();
            if (!ring || h.width < 2 || h.height < 2) return;
            const r = ring.getBoundingClientRect();
            if (r.width < 2) return;
            const unitPx = r.width / 200;
            const ringX = r.left + r.width / 2;
            const ringY = r.top + r.height / 2;
            const knobs: StageLayout['knobs'] = [];
            const knobScreens: Record<string, { cx: number; cy: number }> = {};
            frame.querySelectorAll<HTMLElement>('[data-tone-control]').forEach(control => {
                const dial = control.querySelector<HTMLElement>('[data-tone-dial]');
                const id = control.getAttribute('data-tone-control');
                if (!dial || !id || dial.getClientRects().length === 0) return; // dials are hidden on phones
                const d = dial.getBoundingClientRect();
                const cx = d.left + d.width / 2;
                const cy = d.top + d.height / 2;
                const radiusUnits = (Math.min(d.width, d.height) / 2) / unitPx;
                const scale = Math.min(1.5, Math.max(0.45, radiusUnits / KNOB_ART_RADIUS * 0.92));
                // The camera projects raised geometry upward. Anchor the cap face to the input.
                knobs.push({ id, x: (cx - ringX) / unitPx, y: (ringY - cy) / unitPx - GARDEN_DEPTH_SHEAR * KNOB_FACE_Z * scale, scale });
                knobScreens[id] = { cx, cy };
            });
            window.__garden3dLayout = { ringScreen: { cx: ringX, cy: ringY, r: r.width / 2 }, knobs: knobScreens };
            const next: StageLayout = { mapping: { centre: { x: (ringX - h.left) / h.width, y: (ringY - h.top) / h.height }, unitPx }, knobs };
            setLayout(previous => previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        };
        const schedule = () => {
            cancelAnimationFrame(frameHandle);
            frameHandle = requestAnimationFrame(measure);
        };
        // Measure synchronously on mount so GardenInstrument3D starts mounting on frame 1
        measure();
        schedule();
        const observer = new ResizeObserver(schedule);
        observer.observe(host);
        const ring = frame.querySelector('#garden-radial-control');
        if (ring) observer.observe(ring);
        for (const dial of frame.querySelectorAll('[data-tone-dial]')) observer.observe(dial);
        window.addEventListener('resize', schedule);
        return () => {
            cancelAnimationFrame(frameHandle);
            observer.disconnect();
            window.removeEventListener('resize', schedule);
            setReady(false);
        };
    }, [active]);

    const handleReady = useCallback(() => {
        setWebglLost(false);
        setReady(true);
    }, []);
    const handleLost = useCallback(() => {
        setReady(false);
        setWebglLost(true);
    }, []);
    const live = active && ready && layout !== null && webglSupported;
    const visualMode: GardenInstrumentVisual = !webglSupported ? 'svg' : live ? 'r3f' : 'booting';
    useLayoutEffect(() => { onVisualChange(visualMode); }, [visualMode, onVisualChange]);
    useEffect(() => () => onVisualChange(probeWebGLSupport() ? 'booting' : 'svg'), [onVisualChange]);

    const knobs = useMemo(() => layout?.knobs.map(knob => ({
        id: knob.id,
        x: knob.x,
        y: knob.y,
        scale: knob.scale,
        value01: toneValue01(knob.id as keyof GardenPatchControls, controls[knob.id as keyof GardenPatchControls]),
    })) ?? [], [layout, controls]);

    return (
        <div ref={hostRef} className={styles.stage} data-garden-3d-stage={live ? 'r3f' : 'waiting'} aria-hidden="true">
            {active && layout && webglSupported && (
                <GardenInstrument3D
                    className={styles.canvas}
                    mapping={layout.mapping}
                    seedKey={seedKey}
                    radii={radii}
                    selectedSector={selectedSector}
                    knobs={knobs}
                    traits={traits}
                    onReady={handleReady}
                    onLost={handleLost}
                />
            )}
        </div>
    );
}

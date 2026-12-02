'use client';

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { PerformanceMonitor } from '@react-three/drei';
import { ACESFilmicToneMapping, SRGBColorSpace } from 'three';
import { ObliqueCamera, type GardenStageMapping } from './scene/ObliqueCamera';
import { StudioLighting } from './scene/StudioLighting';
import { InstrumentHousing } from './scene/InstrumentHousing';
import { ChromaticRing } from './scene/ChromaticRing';
import { useGardenSpecimen } from './scene/useGardenSpecimen';
import { BotanicalPlant } from './scene/BotanicalPlant';
import { GlassChamber, SeedPod } from './scene/SeedAndGlass';
import { RotaryKnob3D, useKnobParts } from './scene/RotaryKnob3D';
import { createKnurlNormalTexture, createLeafTexture, createSpunMetalTexture, disposeTextures } from './materials/proceduralTextures';
import type { BotanicalTraits } from '@/lib/synplant/botanical/botanicalGenome';
import { useGardenStore } from '@/store/useGardenStore';

export interface GardenKnob3D {
    id: string;
    /** World position relative to the ring centre (y up, 200-unit frame). */
    x: number;
    y: number;
    value01: number;
    /** Fits the knob art to its DOM dial (1 = parts.json size). */
    scale?: number;
}

export interface GardenInstrument3DProps {
    mapping: GardenStageMapping;
    seedKey: string;
    radii: readonly number[];
    selectedSector: number;
    /** Overrides for static renders (the lab). The live Garden reads hover/press from useGardenStore.visual. */
    hoveredSector?: number | null;
    pressedSector?: number | null;
    knobs: readonly GardenKnob3D[];
    seedPulse?: number;
    /** Botanical DNA traits (botanicalTraits(genome, controls)). */
    traits?: BotanicalTraits;
    /** Called once the first frames have rendered. */
    onReady?: () => void;
    /** Called when the WebGL context is lost. */
    onLost?: () => void;
    className?: string;
}

declare global {
    interface Window {
        __garden3d?: {
            ready: boolean;
            renderer: 'r3f' | 'fallback';
            quality?: 'high' | 'low';
            specimen?: 'blender' | 'procedural';
            info?: { calls: number; triangles: number; geometries: number; textures: number };
        };
    }
}

function detectWebGL(): boolean {
    if (typeof document === 'undefined') return false;
    try {
        const probe = document.createElement('canvas');
        const ctx = probe.getContext('webgl2') || probe.getContext('webgl');
        const ok = Boolean(ctx);
        ctx?.getExtension('WEBGL_lose_context')?.loseContext();
        return ok;
    } catch {
        return false;
    }
}

/** Readiness, renderer.info and context-loss reporting (QA hook `window.__garden3d` plus the onReady/onLost callbacks). */
function SceneProbe({ onReady, onLost, specimen, quality }: {
    specimen: boolean;
    quality: 'high' | 'low';
    onReady?: () => void;
    onLost?: () => void;
}) {
    const gl = useThree(state => state.gl);
    const invalidate = useThree(state => state.invalidate);

    useEffect(() => {
        invalidate();
        const handle = requestAnimationFrame(() => {
            const info = gl.info;
            window.__garden3d = {
                ready: true,
                renderer: 'r3f',
                quality,
                specimen: specimen ? 'blender' : 'procedural',
                info: { calls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures },
            };
            onReady?.();
        });
        return () => { cancelAnimationFrame(handle); };
    }, [gl, invalidate, onReady, specimen, quality]);

    useEffect(() => {
        const canvas = gl.domElement;
        const lost = () => {
            window.__garden3d = { ready: false, renderer: 'fallback' };
            onLost?.();
        };
        canvas.addEventListener('webglcontextlost', lost);
        return () => {
            canvas.removeEventListener('webglcontextlost', lost);
            delete window.__garden3d;
        };
    }, [gl, onLost]);

    return null;
}

function InstrumentScene(props: GardenInstrument3DProps & { quality: 'high' | 'low' }) {
    const textures = useMemo(() => ({
        spun: createSpunMetalTexture('garden-brass'),
        knurl: createKnurlNormalTexture(),
        leaf: createLeafTexture('garden-leaf'),
    }), []);
    useEffect(() => () => disposeTextures([textures.spun, textures.knurl, textures.leaf]), [textures]);
    const specimen = useGardenSpecimen();
    const knobParts = useKnobParts(textures.spun, textures.knurl);
    const hoverSector = useGardenStore(state => state.visual.hoverSector);
    const pressedSector = useGardenStore(state => state.visual.pressedSector);

    return (
        <>
            <ObliqueCamera mapping={props.mapping} />
            <StudioLighting />
            <InstrumentHousing spun={textures.spun} />
            <ChromaticRing
                spun={textures.spun}
                selected={props.selectedSector}
                hovered={props.hoveredSector !== undefined ? props.hoveredSector : hoverSector}
                pressed={props.pressedSector !== undefined ? props.pressedSector : pressedSector}
            />
            <BotanicalPlant seedKey={props.seedKey} radii={props.radii} leafTexture={textures.leaf} specimen={specimen} traits={props.traits} />
            <SeedPod specimen={specimen} seedKey={props.seedKey} pulse={props.seedPulse ?? 0} />
            <GlassChamber />
            {props.knobs.map(knob => (
                <RotaryKnob3D key={knob.id} parts={knobParts} name={knob.id} x={knob.x} y={knob.y} value01={knob.value01} scale={knob.scale ?? 1} />
            ))}
            <SceneProbe specimen={!!specimen} quality={props.quality} onReady={props.onReady} onLost={props.onLost} />
        </>
    );
}

const compactScene = '(max-width: 767px)';
function subscribeCompactScene(notify: () => void) {
    const media = window.matchMedia(compactScene);
    media.addEventListener('change', notify);
    return () => media.removeEventListener('change', notify);
}

/**
 * The Garden's photoreal instrument layer. It is purely visual: every interaction, label and test
 * hook lives in the DOM above it. With no WebGL it renders a marker and the caller keeps the 2D
 * renderer.
 */
export default function GardenInstrument3D(props: GardenInstrument3DProps) {
    const [webgl] = useState(detectWebGL);
    const preference = useGardenStore(state => state.quality);
    const [slow, setSlow] = useState(false);
    const lowerQuality = useCallback(() => setSlow(true), []);
    const compact = useSyncExternalStore(subscribeCompactScene, () => window.matchMedia(compactScene).matches, () => false);
    const quality = preference === 'auto' ? compact || slow ? 'low' : 'high' : preference;
    if (!webgl) return <div className={props.className} data-garden-3d="fallback" />;
    return (
        <div className={props.className} data-garden-3d="r3f" aria-hidden="true">
            <Canvas
                frameloop="demand"
                dpr={quality === 'low' ? 1 : [1.25, 1.75]}
                gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
                onCreated={({ gl }) => {
                    gl.toneMapping = ACESFilmicToneMapping;
                    gl.toneMappingExposure = 1.08;
                    gl.outputColorSpace = SRGBColorSpace;
                }}
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
            >
                {preference === 'auto' && !compact && !slow &&
                    <PerformanceMonitor ms={360} iterations={6} onDecline={lowerQuality} />}
                <InstrumentScene {...props} quality={quality} />
            </Canvas>
        </div>
    );
}

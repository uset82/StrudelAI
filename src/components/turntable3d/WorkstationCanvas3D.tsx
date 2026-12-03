'use client';

import React, { Component, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { Environment, Lightformer, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { GROW } from '@/lib/studio/growThemeTokens';
import { hasStemPattern } from '@/lib/audio/workstationScore';
import { unlockStrudelAudioInGesture } from '@/lib/audio/mobileAudioUnlock';
import {
    knobToFilterHz,
    knobToLevelGain,
    useWorkstationStore,
    type WorkstationKnobKey,
} from '@/store/useWorkstationStore';
import type { InstrumentType } from '@/types/sonic';
import { TurntableOledScreen } from '@/components/oled/TurntableOledScreen';
import {
    OLED_HTML_HEIGHT,
    OLED_HTML_WIDTH,
    TurntableRig3D,
    type HardwareHudStatus,
    type OledCss3dTransform,
} from './TurntableRig3D';
import '@/styles/optical-key.css';
import styles from './WorkstationCanvas3D.module.css';

function detectWebGLSupport(): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const canvas = document.createElement('canvas');
        const ctx =
            canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ??
            canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false });
        return Boolean(ctx);
    } catch {
        return false;
    }
}

class CanvasErrorBoundary extends Component<
    { fallback: ReactNode; children: ReactNode },
    { failed: boolean }
> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

/**
 * 100% STATIC STUDIO PORTRAIT CAMERA RIG (Zero OrbitControls).
 * Frames the StrudelAI 3D Turntable heroically across ~82-86% of the stage width,
 * grounded firmly on the desk surface so ONLY the physical controls move.
 */
function StaticStudioCameraRig({ compact }: { compact: boolean }) {
    const camRef = useRef<THREE.PerspectiveCamera | null>(null);
    const { size } = useThree();
    const aspect = size.width / Math.max(1, size.height);
    const posY = compact || aspect < 1.15 ? 0.65 : aspect < 1.65 ? 0.57 : 0.525;
    const posZ = compact || aspect < 1.15 ? 1.04 : aspect < 1.65 ? 0.87 : 0.785;
    const fov = compact || aspect < 1.15 ? 32.5 : aspect < 1.65 ? 32.8 : 33.4;

    useEffect(() => {
        const cam = camRef.current;
        if (!cam) return;
        cam.aspect = size.width / Math.max(1, size.height);
        cam.lookAt(0, 0.132, -0.002);
        cam.updateProjectionMatrix();
    }, [fov, posY, posZ, size.height, size.width]);

    return <PerspectiveCamera ref={camRef} makeDefault position={[0, posY, posZ]} fov={fov} near={0.05} far={20} />;
}

const ACCESSIBLE_PADS: Array<{ stem: InstrumentType; label: string }> = [
    { stem: 'drums', label: 'DRUMS' },
    { stem: 'bass', label: 'BASS' },
    { stem: 'melody', label: 'MELODY' },
    { stem: 'voice', label: 'VOICE' },
    { stem: 'fx', label: 'FX' },
];

const ACCESSIBLE_KNOBS: Array<{
    key: WorkstationKnobKey;
    label: string;
    format: (v: number) => string;
}> = [
    { key: 'level', label: 'LEVEL', format: (v) => `${Math.round(knobToLevelGain(v) * 100)}%` },
    { key: 'filter', label: 'FILTER', format: (v) => `${knobToFilterHz(v)}Hz` },
    { key: 'resonance', label: 'RES', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'delay', label: 'DELAY', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'reverb', label: 'REVERB', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'room', label: 'ROOM', format: (v) => `${Math.round(v * 100)}%` },
];

function KeyboardAccessibleControls({ visibleFallback = false }: { visibleFallback?: boolean }) {
    const stemMuted = useWorkstationStore((s) => s.stemMuted);
    const launchStem = useWorkstationStore((s) => s.launchStem);
    const toggleStemSolo = useWorkstationStore((s) => s.toggleStemSolo);
    const isPlaying = useWorkstationStore((s) => s.isPlaying);
    const cueingStem = useWorkstationStore((s) => s.cueingStem);
    const tracks = useWorkstationStore((s) => s.tracks);
    const stemSolo = useWorkstationStore((s) => s.stemSolo);
    const knobs = useWorkstationStore((s) => s.knobs);
    const setKnob = useWorkstationStore((s) => s.setKnob);
    const pitchRatio = useWorkstationStore((s) => s.pitchRatio);
    const setPitchRatio = useWorkstationStore((s) => s.setPitchRatio);
    const resetControls = useWorkstationStore((s) => s.resetControls);
    const lastPadPointerRef = useRef<Partial<Record<InstrumentType, number>>>({});

    return (
        <div
            className={visibleFallback ? styles.knobGroup : styles.srOnlyHardware}
            role="group"
            aria-label="3D workstation hardware controls"
            data-testid="workstation-hardware-strip"
        >
            <div className={styles.padGroup} role="group" aria-label="Stem performance pads">
                {ACCESSIBLE_PADS.map((pad) => {
                    const active = isPlaying && hasStemPattern(tracks[pad.stem]) && !stemMuted[pad.stem]
                        && (!Object.values(stemSolo).some(Boolean) || stemSolo[pad.stem]);
                    const triggerPad = (shiftKey: boolean) => {
                        if (shiftKey) {
                            toggleStemSolo(pad.stem);
                            return;
                        }
                        unlockStrudelAudioInGesture({ previewStem: active ? undefined : pad.stem });
                        void launchStem(pad.stem);
                    };
                    return (
                        <button
                            key={pad.stem}
                            type="button"
                            className={`${styles.padBtn} optical-key optical-key--tab${active ? ' optical-key--alive' : ''}`}
                            data-pad-stem={pad.stem}
                            data-cueing={cueingStem === pad.stem ? 'true' : undefined}
                            aria-pressed={active}
                            aria-label={`${active ? 'Mute' : 'Launch'} ${pad.label}`}
                            onPointerDown={(event) => {
                                if (event.button !== 0 && event.pointerType === 'mouse') return;
                                lastPadPointerRef.current[pad.stem] = performance.now();
                                triggerPad(event.shiftKey);
                            }}
                            onClick={(event) => {
                                const lastTs = lastPadPointerRef.current[pad.stem] ?? 0;
                                if (event.detail !== 0 && performance.now() - lastTs < 600) return;
                                triggerPad(event.shiftKey);
                            }}
                        >
                            {pad.label}
                        </button>
                    );
                })}
            </div>

            <div className={styles.knobGroup}>
                {ACCESSIBLE_KNOBS.map((knob) => (
                    <label key={knob.key} className={styles.knobControl}>
                        <span>
                            {knob.label} <strong>{knob.format(knobs[knob.key])}</strong>
                        </span>
                        <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={knobs[knob.key]}
                            aria-label={`${knob.label} knob`}
                            data-knob={knob.key}
                            onChange={(e) => setKnob(knob.key, Number(e.target.value))}
                        />
                    </label>
                ))}

                <label className={styles.knobControl}>
                    <span>
                        PITCH <strong>{pitchRatio >= 0 ? '+' : ''}{(pitchRatio * 100).toFixed(1)}%</strong>
                    </span>
                    <input
                        type="range"
                        min={-0.08}
                        max={0.08}
                        step={0.005}
                        value={pitchRatio}
                        aria-label="PITCH fader"
                        data-control="pitch-fader"
                        onChange={(e) => setPitchRatio(Number(e.target.value))}
                    />
                </label>

                <button
                    type="button"
                    className={styles.resetBtn}
                    onClick={resetControls}
                    aria-label="Reset hardware controls"
                >
                    Reset
                </button>
            </div>
        </div>
    );
}

/**
 * Static Luxury 3D StrudelAI Turntable-Synthesizer Workstation (Client-only / SSR-safe).
 * Camera is 100% fixed so the chassis never orbits or wobbles — ONLY the physical knobs,
 * pitch fader, 5 mechanical pads, spinning 180g vinyl, and Champagne Silver-Gold tonearm move.
 */
export function WorkstationCanvas3D() {
    const [webglReady] = useState<boolean>(() => detectWebGLSupport());
    const [isCompact, setIsCompact] = useState<boolean>(() =>
        typeof window !== 'undefined' ? window.matchMedia('(max-width: 820px)').matches : false,
    );
    const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
        typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false,
    );
    const [activeHud, setActiveHud] = useState<HardwareHudStatus | null>(null);
    const oledViewportRef = useRef<HTMLDivElement>(null);
    const oledPlaneRef = useRef<HTMLDivElement>(null);
    const renderedGlass = useRef<{ plane: HTMLDivElement; transform: string } | null>(null);

    const applyOledTransform = useCallback((next: OledCss3dTransform) => {
        const vpEl = oledViewportRef.current;
        const planeEl = oledPlaneRef.current;
        if (!vpEl || !planeEl) return;
        if (renderedGlass.current?.plane === planeEl && renderedGlass.current.transform === next.planeTransform) return;
        planeEl.style.transform = next.planeTransform;
        vpEl.style.visibility = 'visible';
        vpEl.style.opacity = '1';
        renderedGlass.current = { plane: planeEl, transform: next.planeTransform };
    }, []);

    useEffect(() => {
        const compactQuery = window.matchMedia('(max-width: 820px)');
        const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        const onCompact = (e: MediaQueryListEvent) => setIsCompact(e.matches);
        const onMotion = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
        compactQuery.addEventListener('change', onCompact);
        motionQuery.addEventListener('change', onMotion);
        return () => {
            compactQuery.removeEventListener('change', onCompact);
            motionQuery.removeEventListener('change', onMotion);
        };
    }, []);

    const fallbackPanel = (
        <div className={styles.fallbackShell} data-testid="workstation-3d-fallback">
            <TurntableOledScreen compact={isCompact} />
            <KeyboardAccessibleControls visibleFallback />
        </div>
    );

    return (
        <div className={styles.stage} data-testid={webglReady ? 'workstation-3d-stage' : undefined}>
            {webglReady ? (
                <CanvasErrorBoundary fallback={fallbackPanel}>
                    <div className={styles.canvasShell} onContextMenu={(e) => e.preventDefault()}>
                        <Canvas
                            dpr={[1, 2]}
                            gl={{
                                antialias: true,
                                alpha: true,
                                powerPreference: 'high-performance',
                                toneMapping: THREE.ACESFilmicToneMapping,
                                toneMappingExposure: 1.06,
                            }}
                            camera={{ position: [0, 0.555, 0.825], fov: 33.2, near: 0.05, far: 20 }}
                        >
                            <StaticStudioCameraRig compact={isCompact} />

                            {/* Warm 18k Brushed-Gold Studio Lighting (matched 1:1 to Blender 4.5 EEVEE check, zero harsh wall shadows) */}
                            <ambientLight intensity={0.44} color="#edeae0" />
                            <hemisphereLight args={['#fff0d4', '#0b130e', 0.56]} />
                            <directionalLight
                                position={[0.95, 1.85, 1.15]}
                                intensity={1.75}
                                color="#fff2da"
                            />
                            {/* Left Warm Champagne-Gold Rim Light */}
                            <spotLight
                                position={[-1.65, 1.15, 0.55]}
                                angle={0.62}
                                penumbra={0.92}
                                intensity={1.95}
                                color="#ffe2b0"
                            />
                            {/* Right Warm 18k Gold Rim Light */}
                            <spotLight
                                position={[1.65, 1.10, 0.35]}
                                angle={0.62}
                                penumbra={0.92}
                                intensity={1.85}
                                color="#ffd692"
                            />
                            {/* Subtle Front Emerald/Gold Fill */}
                            <pointLight position={[0, 0.25, 0.55]} intensity={0.28} distance={1.5} color={GROW.emerald} />

                            {/* Warm Satin Gold Studio Environment (off-axis softboxes so spun gold caps & bevels gleam warmly) */}
                            <Environment resolution={256} frames={1}>
                                <Lightformer
                                    form="rect"
                                    intensity={2.1}
                                    color="#ffe6bd"
                                    position={[2.8, 1.4, 0.6]}
                                    rotation={[0, -Math.PI / 2.2, 0]}
                                    scale={[3.0, 1.1, 1]}
                                />
                                <Lightformer
                                    form="rect"
                                    intensity={2.0}
                                    color="#ffdfad"
                                    position={[-2.8, 1.4, 0.6]}
                                    rotation={[0, Math.PI / 2.2, 0]}
                                    scale={[3.0, 1.1, 1]}
                                />
                                <Lightformer
                                    form="rect"
                                    intensity={1.3}
                                    color="#fff1d6"
                                    position={[0, 2.6, -1.6]}
                                    rotation={[Math.PI / 3.0, 0, 0]}
                                    scale={[3.8, 0.85, 1]}
                                />
                                <Lightformer
                                    form="rect"
                                    intensity={0.85}
                                    color="#cfe8c6"
                                    position={[0, 1.0, -2.8]}
                                    rotation={[0, 0, 0]}
                                    scale={[3.6, 0.8, 1]}
                                />
                            </Environment>

                            <Suspense fallback={null}>
                                <TurntableRig3D
                                    onOledTransform={applyOledTransform}
                                    onHudChange={setActiveHud}
                                    reducedMotion={reducedMotion}
                                />
                            </Suspense>
                        </Canvas>

                        {activeHud && (
                            <div className={styles.liveControlHud} role="status" aria-live="polite">
                                <span>{activeHud.label}</span>
                                <strong>{activeHud.value}</strong>
                            </div>
                        )}
                    </div>

                    <KeyboardAccessibleControls />
                    <div ref={oledViewportRef} className={styles.oledCss3dViewport}>
                        <div ref={oledPlaneRef} className={styles.oledCss3dPlane}>
                            <div className={styles.oledHtmlWrapper}
                                style={{ width: OLED_HTML_WIDTH, height: OLED_HTML_HEIGHT }}
                                data-testid="workstation-oled-glass">
                                <TurntableOledScreen compact={isCompact}/>
                            </div>
                        </div>
                    </div>
                </CanvasErrorBoundary>
            ) : fallbackPanel}
        </div>
    );
}

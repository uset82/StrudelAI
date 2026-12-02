'use client';

import React, { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { PerspectiveCamera, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { subscribeScheduledHaps } from '@/lib/strudel/engine';
import { readStudioStemLevel } from '@/lib/audio/studioMeter';
import type { InstrumentType } from '@/types/sonic';

export type LivingStemId = 'drums' | 'bass' | 'melody' | 'fx';

export interface LivingCodeTree3DProps {
    selectedTrack: InstrumentType;
    playing: boolean;
    reducedMotion?: boolean;
    onSelectStem: (stem: LivingStemId) => void;
    onTelemetry?: (levels: Record<LivingStemId, number>) => void;
}

const MODEL_URL = '/models/code/living_code_tree.glb';

const NODE_TO_STEM: Record<string, LivingStemId> = {
    Branch_Drums: 'drums',
    Foliage_Drums: 'drums',
    Branch_Bass: 'bass',
    Foliage_Bass: 'bass',
    Branch_Melody: 'melody',
    Foliage_Melody: 'melody',
    Branch_FX: 'fx',
    Foliage_FX: 'fx',
    Seed_Core: 'bass',
    Root_Tendrils: 'bass',
};

const INTERACTIVE_NODES = new Set(Object.keys(NODE_TO_STEM));

function resolveInteractiveStem(obj: THREE.Object3D | null): LivingStemId | null {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
        if (INTERACTIVE_NODES.has(cur.name)) {
            return NODE_TO_STEM[cur.name];
        }
        cur = cur.parent;
    }
    return null;
}

function detectWebGL(): boolean {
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

class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

function LivingTreeCamera() {
    const camRef = useRef<THREE.PerspectiveCamera | null>(null);
    const { size } = useThree();
    const aspect = size.width / Math.max(1, size.height);
    const fov = aspect < 0.85 ? 40 : 35;
    const posZ = aspect < 0.85 ? 1.36 : 1.18;

    useEffect(() => {
        const cam = camRef.current;
        if (!cam) return;
        cam.aspect = aspect;
        cam.lookAt(0, 0.31, 0);
        cam.updateProjectionMatrix();
    }, [aspect, fov, posZ]);

    return <PerspectiveCamera ref={camRef} makeDefault position={[0, 0.36, posZ]} fov={fov} near={0.05} far={15} />;
}

function PollenSporeField({ reducedMotion }: { reducedMotion: boolean }) {
    const ref = useRef<THREE.Points>(null);
    const positions = useMemo(() => {
        const count = 42;
        const arr = new Float32Array(count * 3);
        // Deterministic Fibonacci/golden-angle cloud (fully repeatable)
        for (let i = 0; i < count; i++) {
            const frac = (i + 0.5) / count;
            const angle = i * 2.3999632297;
            const radius = 0.08 + 0.28 * Math.sqrt(frac);
            arr[i * 3] = Math.cos(angle) * radius;
            arr[i * 3 + 1] = 0.08 + ((i * 0.137) % 0.54);
            arr[i * 3 + 2] = Math.sin(angle) * radius * 0.65;
        }
        return arr;
    }, []);

    useFrame((_, delta) => {
        if (reducedMotion || !ref.current) return;
        const attr = ref.current.geometry.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < attr.count; i++) {
            let y = attr.getY(i) + delta * (0.016 + (i % 5) * 0.004);
            if (y > 0.64) y = 0.08;
            attr.setY(i, y);
        }
        attr.needsUpdate = true;
    });

    return (
        <points ref={ref}>
            <bufferGeometry>
                <bufferAttribute attach="attributes-position" args={[positions, 3]} />
            </bufferGeometry>
            <pointsMaterial
                color="#e8d682"
                size={0.012}
                transparent
                opacity={0.72}
                depthWrite={false}
                blending={THREE.AdditiveBlending}
                sizeAttenuation
            />
        </points>
    );
}

interface CachedTreeRig {
    foliageMats: Partial<Record<LivingStemId, THREE.MeshStandardMaterial>>;
    branchGroups: Partial<Record<LivingStemId, THREE.Object3D[]>>;
    coreMat: THREE.MeshStandardMaterial | null;
}

const RIG_CACHE = new WeakMap<THREE.Object3D, CachedTreeRig>();

function getOrBuildRigCache(root: THREE.Object3D): CachedTreeRig {
    const existing = RIG_CACHE.get(root);
    if (existing) return existing;
    const foliageMats: Partial<Record<LivingStemId, THREE.MeshStandardMaterial>> = {};
    const branchGroups: Partial<Record<LivingStemId, THREE.Object3D[]>> = {
        drums: [],
        bass: [],
        melody: [],
        fx: [],
    };
    let coreMat: THREE.MeshStandardMaterial | null = null;
    root.traverse((obj) => {
        const stem = NODE_TO_STEM[obj.name];
        if (stem && (obj.name.startsWith('Branch_') || obj.name.startsWith('Foliage_'))) {
            branchGroups[stem]?.push(obj);
        }
        if (!(obj instanceof THREE.Mesh)) return;
        const mat = obj.material;
        if (!(mat instanceof THREE.MeshStandardMaterial)) return;
        if (obj.name.startsWith('Foliage_') && stem) {
            foliageMats[stem] = mat;
        } else if (obj.name === 'Seed_Core') {
            coreMat = mat;
        }
    });
    const entry = { foliageMats, branchGroups, coreMat };
    RIG_CACHE.set(root, entry);
    return entry;
}

function updateBotanicalVisuals(
    root: THREE.Group,
    levels: Record<LivingStemId, number>,
    activeSelected: LivingStemId,
    hoveredStem: LivingStemId | null,
    t: number,
    totalEnergy: number,
    reducedMotion: boolean,
) {
    const handles = getOrBuildRigCache(root);
    const stems: LivingStemId[] = ['drums', 'bass', 'melody', 'fx'];
    for (const stem of stems) {
        const lvl = levels[stem];
        const mat = handles.foliageMats[stem];
        if (mat) {
            const isSel = activeSelected === stem;
            const isHov = hoveredStem === stem;
            const baseEmissive = isSel ? 0.62 : isHov ? 0.44 : 0.22;
            mat.emissiveIntensity = baseEmissive + lvl * 1.15;
        }
        const parts = handles.branchGroups[stem];
        if (parts && !reducedMotion) {
            const sign = stem === 'drums' || stem === 'melody' ? 1 : -1;
            const sway = Math.sin(t * 0.9 + (stem === 'bass' ? 1.4 : stem === 'fx' ? 2.6 : 0)) * 0.012;
            const kick = lvl * 0.032 * sign;
            for (const obj of parts) {
                obj.rotation.z = sway + kick;
            }
        }
    }
    const corePulse = 0.5 + 0.5 * Math.sin(t * 1.9);
    const coreEnergy = Math.min(1, totalEnergy * 0.45);
    if (handles.coreMat) {
        handles.coreMat.emissiveIntensity = 1.65 + (reducedMotion ? 0 : corePulse * 0.35) + coreEnergy * 1.65;
    }
    if (!reducedMotion) {
        root.rotation.y = Math.sin(t * 0.28) * 0.14;
    }
}

function BotanicalTreeRig({
    selectedTrack,
    playing,
    reducedMotion = false,
    onSelectStem,
    onTelemetry,
    onModelLoaded,
}: LivingCodeTree3DProps & { onModelLoaded: () => void }) {
    // Uncompressed GLB: false, false guarantees zero Draco/Meshopt browser Workers
    const gltf = useGLTF(MODEL_URL, false, false);
    const rootRef = useRef<THREE.Group>(null);
    const coreLightRef = useRef<THREE.PointLight>(null);
    const [hoveredStem, setHoveredStem] = useState<LivingStemId | null>(null);

    const hapEnergy = useRef<Record<LivingStemId, number>>({ drums: 0, bass: 0, melody: 0, fx: 0 });
    const smoothLevels = useRef<Record<LivingStemId, number>>({ drums: 0, bass: 0, melody: 0, fx: 0 });
    const lastTelemetryPush = useRef(0);

    // Clone scene + foliage/core materials so per-stem emissive modulation never mutates the global GLTF cache
    const clonedScene = useMemo(() => {
        const scene = gltf.scene.clone(true);
        scene.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            const mat = obj.material;
            if (!(mat instanceof THREE.MeshStandardMaterial)) return;
            if (obj.name.startsWith('Foliage_') || obj.name === 'Fern_Cluster') {
                const unique = mat.clone();
                unique.side = THREE.DoubleSide;
                obj.material = unique;
            } else if (obj.name === 'Seed_Core') {
                obj.material = mat.clone();
            }
        });
        return scene;
    }, [gltf.scene]);

    useEffect(() => {
        onModelLoaded();
    }, [onModelLoaded, clonedScene]);

    useEffect(() => {
        document.body.style.cursor = hoveredStem ? 'pointer' : '';
        return () => {
            document.body.style.cursor = '';
        };
    }, [hoveredStem]);

    // Real-time Strudel scheduler haps feed
    useEffect(() => {
        return subscribeScheduledHaps((event) => {
            const mapped: LivingStemId =
                event.track === 'drums' || event.track === 'bass' || event.track === 'melody' || event.track === 'fx'
                    ? event.track
                    : event.track === 'voice'
                        ? 'melody'
                        : 'fx';
            const boost = Math.min(1, Math.max(0.35, event.gain));
            hapEnergy.current[mapped] = Math.min(1, Math.max(hapEnergy.current[mapped], boost));
        });
    }, []);

    useFrame((state, delta) => {
        const dt = Math.min(0.08, delta);
        const t = state.clock.elapsedTime;
        const stems: LivingStemId[] = ['drums', 'bass', 'melody', 'fx'];
        const activeSelected: LivingStemId =
            selectedTrack === 'drums' || selectedTrack === 'bass' || selectedTrack === 'melody' || selectedTrack === 'fx'
                ? selectedTrack
                : 'melody';

        let totalEnergy = 0;

        for (const stem of stems) {
            hapEnergy.current[stem] = Math.max(0, hapEnergy.current[stem] - dt * 2.8);
            let audioLevel = 0;
            if (playing) {
                const reading = readStudioStemLevel(stem);
                if (reading) {
                    audioLevel = Math.min(1, Math.pow(10, reading.rmsDbfs / 20) * 3.4);
                }
            }
            const target = Math.max(audioLevel, hapEnergy.current[stem]);
            smoothLevels.current[stem] += (target - smoothLevels.current[stem]) * Math.min(1, dt * 10);
            totalEnergy += smoothLevels.current[stem];
        }

        if (rootRef.current) {
            updateBotanicalVisuals(
                rootRef.current,
                smoothLevels.current,
                activeSelected,
                hoveredStem,
                t,
                totalEnergy,
                Boolean(reducedMotion),
            );
        }

        const corePulse = 0.5 + 0.5 * Math.sin(t * 1.9);
        const coreEnergy = Math.min(1, totalEnergy * 0.45);
        if (coreLightRef.current) {
            coreLightRef.current.intensity = 1.25 + (reducedMotion ? 0 : corePulse * 0.25) + coreEnergy * 1.5;
        }

        // Throttle React HUD telemetry callbacks to ~20 Hz
        if (onTelemetry && t - lastTelemetryPush.current >= 0.05) {
            lastTelemetryPush.current = t;
            onTelemetry({ ...smoothLevels.current });
        }
    });

    const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
        const stem = resolveInteractiveStem(e.object);
        if (stem) {
            e.stopPropagation();
            if (hoveredStem !== stem) setHoveredStem(stem);
        } else if (hoveredStem !== null) {
            setHoveredStem(null);
        }
    };

    const handleClick = (e: ThreeEvent<MouseEvent>) => {
        const stem = resolveInteractiveStem(e.object);
        if (stem) {
            e.stopPropagation();
            onSelectStem(stem);
        }
    };

    return (
        <group
            ref={rootRef}
            onPointerMove={handlePointerMove}
            onPointerOut={() => setHoveredStem(null)}
            onClick={handleClick}
        >
            <primitive object={clonedScene} />
            <pointLight
                ref={coreLightRef}
                position={[0, 0.16, 0.06]}
                color="#f2a43b"
                intensity={1.35}
                distance={0.95}
                decay={2}
            />
        </group>
    );
}

function LivingCodeFallbackSvg({
    selectedTrack,
    onSelectStem,
}: {
    selectedTrack: InstrumentType;
    onSelectStem: (stem: LivingStemId) => void;
}) {
    const active: LivingStemId =
        selectedTrack === 'drums' || selectedTrack === 'bass' || selectedTrack === 'melody' || selectedTrack === 'fx'
            ? selectedTrack
            : 'melody';

    return (
        <div
            data-living-code-scene="true"
            data-renderer="fallback"
            style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}
        >
            <svg viewBox="0 0 360 360" width="100%" height="100%" role="img" aria-label="Living Code botanical tree visualization">
                <defs>
                    <radialGradient id="lcCoreGlow" cx="50%" cy="68%" r="36%">
                        <stop offset="0%" stopColor="#ffd77a" stopOpacity="0.95" />
                        <stop offset="45%" stopColor="#e6a652" stopOpacity="0.32" />
                        <stop offset="100%" stopColor="#0c130f" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="lcMoss" cx="50%" cy="40%" r="55%">
                        <stop offset="0%" stopColor="#3c6b24" />
                        <stop offset="100%" stopColor="#142214" />
                    </radialGradient>
                </defs>
                <circle cx="180" cy="242" r="115" fill="url(#lcCoreGlow)" />
                <ellipse cx="180" cy="272" rx="112" ry="26" fill="url(#lcMoss)" stroke="#355228" strokeWidth="1.5" />
                <path d="M180 245 C176 205 182 178 180 155" stroke="#5b482f" strokeWidth="14" strokeLinecap="round" fill="none" />
                {/* 4 interactive branches */}
                <g style={{ cursor: 'pointer' }} onClick={() => onSelectStem('drums')}>
                    <path d="M178 164 C150 132 115 104 86 82" stroke={active === 'drums' ? '#aee078' : '#6b5334'} strokeWidth="8" strokeLinecap="round" fill="none" />
                    <circle cx="92" cy="84" r="28" fill="#5da832" fillOpacity={active === 'drums' ? '0.62' : '0.38'} />
                </g>
                <g style={{ cursor: 'pointer' }} onClick={() => onSelectStem('bass')}>
                    <path d="M182 164 C210 132 246 104 274 82" stroke={active === 'bass' ? '#f6b765' : '#6b5334'} strokeWidth="8" strokeLinecap="round" fill="none" />
                    <circle cx="268" cy="84" r="30" fill="#9bc94a" fillOpacity={active === 'bass' ? '0.66' : '0.40'} />
                </g>
                <g style={{ cursor: 'pointer' }} onClick={() => onSelectStem('melody')}>
                    <path d="M176 178 C138 170 98 166 64 160" stroke={active === 'melody' ? '#aee078' : '#634c2f'} strokeWidth="7" strokeLinecap="round" fill="none" />
                    <circle cx="72" cy="160" r="24" fill="#63b539" fillOpacity={active === 'melody' ? '0.62' : '0.36'} />
                </g>
                <g style={{ cursor: 'pointer' }} onClick={() => onSelectStem('fx')}>
                    <path d="M184 178 C222 170 262 166 296 160" stroke={active === 'fx' ? '#aee078' : '#634c2f'} strokeWidth="7" strokeLinecap="round" fill="none" />
                    <circle cx="288" cy="160" r="24" fill="#77bf42" fillOpacity={active === 'fx' ? '0.62' : '0.36'} />
                </g>
                <circle cx="180" cy="244" r="16" fill="#ffcf66" />
                <circle cx="180" cy="244" r="9" fill="#fff1bd" />
            </svg>
        </div>
    );
}

export function LivingCodeTree3D(props: LivingCodeTree3DProps) {
    const [webglSupported] = useState<boolean>(() => detectWebGL());
    const [modelReady, setModelReady] = useState(false);

    if (!webglSupported) {
        return <LivingCodeFallbackSvg selectedTrack={props.selectedTrack} onSelectStem={props.onSelectStem} />;
    }

    const fallback = <LivingCodeFallbackSvg selectedTrack={props.selectedTrack} onSelectStem={props.onSelectStem} />;

    return (
        <SceneBoundary fallback={fallback}>
            <div
                data-living-code-scene="true"
                data-renderer="r3f"
                data-botanical-model={modelReady ? 'loaded' : 'loading'}
                style={{ width: '100%', height: '100%', position: 'relative' }}
            >
                <Canvas
                    dpr={[1, 2]}
                    gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
                    camera={{ position: [0, 0.34, 1.04], fov: 34, near: 0.05, far: 15 }}
                >
                    <LivingTreeCamera />
                    <ambientLight color="#cde4be" intensity={0.62} />
                    <hemisphereLight args={['#e5f7cc', '#121d13', 0.95]} />
                    <directionalLight position={[-1.4, 2.2, 1.8]} color="#ffe9c4" intensity={2.1} />
                    <directionalLight position={[1.8, 1.4, -1.6]} color="#f6b765" intensity={1.7} />
                    <directionalLight position={[0, -0.8, 1.4]} color="#7ee058" intensity={0.65} />
                    <Suspense fallback={null}>
                        <BotanicalTreeRig {...props} onModelLoaded={() => setModelReady(true)} />
                        <PollenSporeField reducedMotion={Boolean(props.reducedMotion)} />
                    </Suspense>
                </Canvas>
            </div>
        </SceneBoundary>
    );
}

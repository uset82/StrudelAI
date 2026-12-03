'use client';

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { OrbitControls } from '@react-three/drei/core/OrbitControls.js';
import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import { Environment } from '@react-three/drei/core/Environment.js';
import { Lightformer } from '@react-three/drei/core/Lightformer.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Color, Object3D, OrthographicCamera, type InstancedMesh } from 'three';
import { SSNN_NEURONS_PER_LAYER } from '@/lib/ssnn/engine';
import { specimenPath, type SpecimenAnchors, type SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';
import { GARDEN3D } from '@/lib/studio/gardenDesignTokens';
import LivingNeuralNetworkBurst from './LivingNeuralNetworkBurst';

type Selection = { layer: number; neuron?: number };

type SceneProps = {
    telemetry: RefObject<SsnnTelemetryFrame | null>;
    active: boolean;
    effects?: boolean;
    anchors?: SpecimenAnchors;
    selection: Selection;
    onSelect: (selection: Selection) => void;
    onUnavailable: () => void;
};

let webGlAvailable: boolean | undefined;

function supportsWebGl() {
    if (webGlAvailable !== undefined) return webGlAvailable;
    try {
        const context = document.createElement('canvas').getContext('webgl2');
        webGlAvailable = Boolean(context);
        context?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
        webGlAvailable = false;
    }
    return webGlAvailable;
}

function RoomControls({ onUnavailable, frame }: Pick<SceneProps, 'onUnavailable'> & { frame: SpecimenAnchors['camera'] }) {
    const { get, gl, size, invalidate } = useThree();
    const fitted = Math.min(size.width / frame.width, size.height / frame.height);

    useLayoutEffect(() => {
        const { camera } = get();
        if (!(camera instanceof OrthographicCamera) || fitted <= 0) return;
        camera.zoom = fitted;
        camera.updateProjectionMatrix();
        invalidate();
    }, [get, fitted, invalidate]);

    useEffect(() => {
        const canvas = gl.domElement;
        function handleContextLoss(event: Event) {
            event.preventDefault();
            onUnavailable();
        }
        canvas.addEventListener('webglcontextlost', handleContextLoss);
        return () => canvas.removeEventListener('webglcontextlost', handleContextLoss);
    }, [gl, onUnavailable]);

    return <OrbitControls makeDefault target={[...frame.target]} enablePan={false} enableDamping={false} minZoom={fitted * 0.68}
        maxZoom={fitted * 3} minPolarAngle={0.47} maxPolarAngle={Math.PI / 2 + 0.21} />;
}

function Specimen() {
    const { scene } = useLoader(GLTFLoader, specimenPath + '.glb');
    return <primitive object={scene} />;
}

function NetworkLights({ telemetry, active, selection, onSelect, anchors }: Omit<SceneProps, 'onUnavailable' | 'effects' | 'anchors'> & { anchors: SpecimenAnchors }) {
    const mesh = useRef<InstancedMesh>(null);
    const previous = useRef<SsnnTelemetryFrame | null | undefined>(undefined);
    const invalidate = useThree(state => state.invalidate);
    const scratch = useMemo(() => ({
        transform: new Object3D(),
        color: new Color(),
        inactive: new Color(GARDEN3D.bark),
        selected: new Color(GARDEN3D.lichenText),
        pulse: new Color(GARDEN3D.sprout),
        amber: new Color(GARDEN3D.amber),
    }), []);

    useLayoutEffect(() => {
        previous.current = undefined;
        invalidate();
    }, [invalidate, selection, anchors, active]);

    useEffect(() => {
        if (!active) return;
        const timer = window.setInterval(() => {
            if (telemetry.current !== previous.current) invalidate();
        }, 40);
        return () => window.clearInterval(timer);
    }, [active, invalidate, telemetry]);

    useFrame(() => {
        const target = mesh.current;
        const frame = active ? telemetry.current : null;
        if (!target || previous.current === frame) return;
        previous.current = frame;
        const fired = new Set(frame?.spikes);
        for (const [index, point] of anchors.points.entries()) {
            const layer = Math.floor(index / SSNN_NEURONS_PER_LAYER);
            const neuron = index % SSNN_NEURONS_PER_LAYER;
            const inLayer = selection.layer === layer;
            const highlighted = inLayer && selection.neuron === neuron;
            const lit = fired.has(index);
            const strength = frame?.activity[index] ?? 0;
            const { transform, color, inactive, selected, pulse, amber } = scratch;
            const scale = highlighted ? 2.8 : lit ? 1.4 : inLayer ? 0.78 : strength > 0.48 ? strength * 0.45 : 0;
            transform.position.set(...point);
            // A tiny finite scale avoids singular matrices in Three's raycaster.
            transform.scale.setScalar(scale || 0.0001);
            transform.updateMatrix();
            target.setMatrixAt(index, transform.matrix);
            if (highlighted) color.copy(amber);
            else if (lit) color.copy(pulse);
            else color.copy(inLayer ? selected : inactive).lerp(pulse, strength * 0.68);
            target.setColorAt(index, color);
        }
        target.instanceMatrix.needsUpdate = true;
        if (target.instanceColor) target.instanceColor.needsUpdate = true;
    });

    return (
        <instancedMesh ref={mesh} args={[undefined, undefined, anchors.points.length]} frustumCulled={false}
            onClick={event => {
                if (event.delta > 5 || event.instanceId === undefined) return;
                event.stopPropagation();
                onSelect({
                    layer: Math.floor(event.instanceId / SSNN_NEURONS_PER_LAYER),
                    neuron: event.instanceId % SSNN_NEURONS_PER_LAYER,
                });
            }}>
            <icosahedronGeometry args={[0.0014, 0]} />
            <meshBasicMaterial toneMapped={false} />
        </instancedMesh>
    );
}

export default function LivingNeuralNetworkScene({ onUnavailable, anchors, effects = true, ...model }: SceneProps) {
    const [ready, setReady] = useState(webGlAvailable === true);

    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            if (supportsWebGl()) setReady(true);
            else onUnavailable();
        });
        return () => cancelAnimationFrame(frame);
    }, [onUnavailable]);

    if (!ready || !anchors) return null;
    return (
        <Canvas aria-hidden="true" orthographic frameloop="demand" dpr={[1, 1.5]} gl={{ antialias: true, alpha: true }}
            camera={{ position: [...anchors.camera.position], zoom: 1000, near: 0.01, far: 5 }}
            style={{ touchAction: 'none', cursor: 'grab' }}>
            <hemisphereLight intensity={1.5} color="#fff0cd" groundColor="#394315" />
            <directionalLight position={[-0.4, 0.55, 0.45]} intensity={2.5} color="#ffe8bc" />
            <directionalLight position={[0.5, 0.3, 0.15]} intensity={1.0} color="#e8f2bd" />
            <directionalLight position={[0.28, 0.42, -0.45]} intensity={1.75} color="#ffb842" />
            <Suspense fallback={null}>
                <Environment resolution={128} frames={1}>
                    <color attach="background" args={['#43442a']} />
                    <Lightformer form="rect" intensity={4} color="#fff0d0" position={[-3.2, 4.2, 3.6]}
                        rotation={[0.5, 0.45, 0]} scale={[6, 2, 1]} />
                    <Lightformer form="rect" intensity={2} color="#fec35b" position={[3.2, 4.2, -3]} scale={[5, 1.8, 1]} />
                </Environment>
                <Specimen />
                <NetworkLights {...model} anchors={anchors} />
                {effects && model.active && <LivingNeuralNetworkBurst telemetry={model.telemetry} anchors={anchors} />}
            </Suspense>
            <RoomControls onUnavailable={onUnavailable} frame={anchors.camera} />
        </Canvas>
    );
}

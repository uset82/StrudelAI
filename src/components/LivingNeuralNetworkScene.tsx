'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { OrbitControls } from '@react-three/drei/core/OrbitControls.js';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { BufferGeometry, Color, CubicBezierCurve3, DoubleSide, Float32BufferAttribute, Object3D, OrthographicCamera, Vector3, type InstancedMesh, type MeshStandardMaterial } from 'three';
import { SSNN_NEURONS_PER_LAYER } from '@/lib/ssnn/engine';
import { layerCurves, neuronPositions, type SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';
import { GARDEN3D, GARDEN3D_MATERIALS } from '@/lib/studio/gardenDesignTokens';

type Selection = { layer: number; neuron?: number };

type SceneProps = {
    telemetry: RefObject<SsnnTelemetryFrame | null>;
    active: boolean;
    selection: Selection;
    onSelect: (selection: Selection) => void;
    onUnavailable: () => void;
};

const curves = layerCurves.map(([start, first, second, end]) => (
    new CubicBezierCurve3(new Vector3(...start), new Vector3(...first), new Vector3(...second), new Vector3(...end))
));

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

function RoomControls({ onUnavailable }: Pick<SceneProps, 'onUnavailable'>) {
    const { get, gl, size, invalidate } = useThree();
    const fitted = Math.min(size.width / 12.4, size.height / 8.5);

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

    return <OrbitControls makeDefault enablePan={false} enableDamping={false} minZoom={fitted * 0.68}
        maxZoom={fitted * 3} minPolarAngle={Math.PI / 2 - 0.52} maxPolarAngle={Math.PI / 2 + 0.52} />;
}

function LeafTips() {
    const blade = useMemo(() => {
        const geometry = new BufferGeometry();
        // A crease down the lifted centre and curved tip give each blade a warm rim.
        geometry.setAttribute('position', new Float32BufferAttribute([
            0, 0, 0, 0.18, 0.11, 0, 0.46, 0.07, -0.015, 0.68, 0, -0.08,
            0.18, -0.09, 0, 0.45, -0.06, -0.01, 0.32, 0, 0.075,
        ], 3));
        geometry.setIndex([0, 1, 6, 1, 2, 6, 2, 3, 6, 3, 5, 6, 5, 4, 6, 4, 0, 6]);
        geometry.computeVertexNormals();
        return geometry;
    }, []);

    useEffect(() => () => blade.dispose(), [blade]);

    return layerCurves.map(([, , , end], layer) => layer % 3 === 0 && (
        <mesh key={layer} position={[...end]} rotation={[layer * 1.6, 0.3 * (layer % 4), (end[0] < 0 ? Math.PI : 0) + 0.44 * Math.sin(layer)]}
            scale={0.65 + (layer % 5) * 0.085} geometry={blade}>
            <meshStandardMaterial color={layer % 2 === 0 ? GARDEN3D_MATERIALS.leaf.deep : GARDEN3D_MATERIALS.moss.dry}
                metalness={0.22} roughness={0.3} side={DoubleSide} />
        </mesh>
    ));
}

function NetworkModel({ telemetry, active, selection, onSelect }: Omit<SceneProps, 'onUnavailable'>) {
    const mesh = useRef<InstancedMesh>(null);
    const seed = useRef<MeshStandardMaterial>(null);
    const previous = useRef<SsnnTelemetryFrame | null | undefined>(undefined);
    const firedRef = useRef(new Uint8Array(neuronPositions.length));
    const invalidate = useThree(state => state.invalidate);
    const scratch = useMemo(() => ({
        transform: new Object3D(),
        tmpColor: new Color(),
        muted: new Color(GARDEN3D.seam),
        selected: new Color(GARDEN3D.lichenText),
        signal: new Color(GARDEN3D.chlorophyll),
        pulse: new Color(GARDEN3D.sprout),
        amber: new Color(GARDEN3D.amber),
    }), []);

    useLayoutEffect(() => {
        const target = mesh.current;
        if (!target) return;
        for (const [index, point] of neuronPositions.entries()) {
            const layer = Math.floor(index / SSNN_NEURONS_PER_LAYER);
            const neuron = index % SSNN_NEURONS_PER_LAYER;
            const selected = selection.layer === layer;
            scratch.transform.position.set(...point);
            scratch.transform.scale.setScalar(selected ? (selection.neuron === neuron ? 2.15 : 1.15) : 0.72);
            scratch.transform.updateMatrix();
            target.setMatrixAt(index, scratch.transform.matrix);
        }
        target.instanceMatrix.needsUpdate = true;
        target.computeBoundingSphere();
        previous.current = undefined;
        invalidate();
    }, [invalidate, scratch, selection]);

    useEffect(() => {
        invalidate();
        if (!active) return;
        const timer = window.setInterval(() => {
            if (telemetry.current !== previous.current) invalidate();
        }, 33);
        return () => window.clearInterval(timer);
    }, [active, invalidate, telemetry]);

    useFrame(() => {
        const target = mesh.current;
        const frame = active ? telemetry.current : null;
        if (!target || previous.current === frame) return;
        previous.current = frame;
        const { tmpColor, muted, selected, signal, pulse, amber } = scratch;
        const fired = firedRef.current;
        fired.fill(0);
        for (const index of frame?.spikes ?? []) fired[index] = 1;
        for (let index = 0; index < neuronPositions.length; index++) {
            const layer = Math.floor(index / SSNN_NEURONS_PER_LAYER);
            const neuron = index % SSNN_NEURONS_PER_LAYER;
            const inLayer = selection.layer === layer;
            const strength = frame?.activity[index] ?? 0;
            if (inLayer && selection.neuron === neuron) tmpColor.copy(amber);
            else if (fired[index]) tmpColor.copy(pulse);
            else tmpColor.copy(inLayer ? selected : muted).lerp(signal, Math.min(1, strength) * 0.75);
            target.setColorAt(index, tmpColor);
        }
        if (target.instanceColor) target.instanceColor.needsUpdate = true;
        if (seed.current) seed.current.emissiveIntensity = frame?.spikes.length ? 0.9 : 0;
    });

    return <>
        {curves.map((curve, layer) => (
            <mesh key={layer} onClick={event => {
                if (event.delta > 5) return;
                event.stopPropagation();
                onSelect({ layer });
            }}>
                <tubeGeometry args={[curve, 24, selection.layer === layer ? 0.041 : layer % 4 === 0 ? 0.031 : 0.019, 6, false]} />
                <meshStandardMaterial color={selection.layer === layer ? GARDEN3D.amber : GARDEN3D_MATERIALS.root.color}
                    metalness={0.55} roughness={0.47} emissive={GARDEN3D.brassShadow} emissiveIntensity={selection.layer === layer ? 0.4 : 0.12} />
            </mesh>
        ))}
        <LeafTips />
        <mesh position={[0, -0.22, 0]}>
            <sphereGeometry args={[0.27, 26, 18]} />
            <meshStandardMaterial ref={seed} color={GARDEN3D_MATERIALS.seed.color} metalness={0.35}
                roughness={0.31} emissive={GARDEN3D.brass} emissiveIntensity={0} />
        </mesh>
        <mesh position={[0, -0.22, 0]} rotation={[0.86, -0.3, 0.35]}>
            <torusGeometry args={[0.332, 0.013, 8, 52]} />
            <meshStandardMaterial color={GARDEN3D_MATERIALS.brass.color} metalness={0.62} roughness={0.32} />
        </mesh>
        <instancedMesh ref={mesh} args={[undefined, undefined, neuronPositions.length]} onClick={event => {
            if (event.delta > 5 || event.instanceId === undefined) return;
            event.stopPropagation();
            onSelect({ layer: Math.floor(event.instanceId / SSNN_NEURONS_PER_LAYER), neuron: event.instanceId % SSNN_NEURONS_PER_LAYER });
        }}>
            <icosahedronGeometry args={[0.055, 0]} />
            <meshBasicMaterial toneMapped={false} />
        </instancedMesh>
    </>;
}

export default function LivingNeuralNetworkScene({ onUnavailable, ...model }: SceneProps) {
    const [ready, setReady] = useState(webGlAvailable === true);

    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            if (supportsWebGl()) setReady(true);
            else onUnavailable();
        });
        return () => cancelAnimationFrame(frame);
    }, [onUnavailable]);

    if (!ready) return null;
    return (
        <Canvas aria-hidden="true" orthographic frameloop="demand" dpr={[1, 1.5]} gl={{ antialias: true, alpha: true }}
            camera={{ position: [0.75, 1.65, 10], zoom: 42, near: 0.1, far: 60 }}
            style={{ touchAction: 'none', cursor: 'grab' }}>
            <ambientLight intensity={0.88} color={GARDEN3D.sage} />
            <directionalLight position={[-4, 5, 6]} intensity={2.4} color={GARDEN3D.bone} />
            <directionalLight position={[4, 2, -5]} intensity={1.15} color={GARDEN3D.amber} />
            <NetworkModel {...model} />
            <RoomControls onUnavailable={onUnavailable} />
        </Canvas>
    );
}

'use client';

import { Component, Suspense, useEffect, useMemo, type ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';

type BranchProps = {
    radii: readonly number[];
    selectedBranch: number;
    hoverBranch?: number | null;
    onReady: () => void;
};

class CanvasErrorBoundary extends Component<{
    children: ReactNode;
    fallback: ReactNode;
    onFailure: () => void;
}, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch() { this.props.onFailure(); }
    render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

const pitchOrder = ['C', 'CSharp', 'D', 'DSharp', 'E', 'F', 'FSharp', 'G', 'GSharp', 'A', 'ASharp', 'B'];

function BotanicalBranches({ radii, selectedBranch, hoverBranch, onReady }: BranchProps) {
    const { scene } = useGLTF('/models/garden/garden-plant.glb');
    const plant = useMemo(() => {
        const copy = scene.clone(true);
        const bounds = new THREE.Box3().setFromObject(copy);
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        copy.position.sub(center);
        const fit = 4.35 / Math.max(size.x, size.y, size.z, 0.01);
        copy.scale.setScalar(fit);
        copy.traverse(object => {
            const node = object as THREE.Mesh;
            if (!node.isMesh || !node.material) return;
            node.material = Array.isArray(node.material)
                ? node.material.map(material => material.clone())
                : node.material.clone();
        });
        return copy;
    }, [scene]);

    useEffect(() => {
        plant.traverse(object => {
            const node = object as THREE.Mesh;
            const match = /^GardenBranch_(\d{2})$/.exec(node.name);
            const materials = Array.isArray(node.material) ? node.material : [node.material];
            if (match) {
                const index = Number(match[1]);
                const baseScale = (node.userData.baseScale as THREE.Vector3 | undefined) ?? node.scale.clone();
                node.userData.baseScale = baseScale;
                const growth = Math.max(0, Math.min(1, radii[index] ?? 0));
                const selected = index === selectedBranch;
                const scale = 0.56 + growth * 0.44 + (selected ? 0.045 : 0);
                node.scale.set(baseScale.x * scale, baseScale.y * scale, baseScale.z * scale);
                for (const material of materials) {
                    if (!(material instanceof THREE.MeshStandardMaterial)) continue;
                    material.emissive.set(index === hoverBranch ? '#92b34d' : selected ? '#526530' : '#000000');
                    material.emissiveIntensity = index === hoverBranch ? 0.28 : selected ? 0.12 : 0;
                }
                return;
            }
            const sector = /^GardenSector_(.+)$/.exec(node.name);
            const sectorIndex = sector ? pitchOrder.indexOf(sector[1]) : -1;
            if (sectorIndex < 0) return;
            for (const material of materials) {
                if (!(material instanceof THREE.MeshStandardMaterial)) continue;
                const selected = sectorIndex === selectedBranch;
                material.color.set(selected ? '#b47d3c' : '#37443c');
                material.emissive.set(selected ? '#70491d' : '#000000');
                material.emissiveIntensity = selected ? 0.12 : 0;
            }
        });
        onReady();
    }, [plant, radii, selectedBranch, hoverBranch, onReady]);

    return <primitive object={plant} dispose={null}/>;
}

function readyFallback() { return null; }

export function GardenBotanicalGLB({ radii, selectedBranch, hoverBranch, onReady, onFailure }: BranchProps & { onFailure: () => void }) {
    return <CanvasErrorBoundary fallback={<span data-garden-webgl-fallback=""/>} onFailure={onFailure}>
    <Canvas
        data-garden-botanical-renderer=""
        dpr={[1, 1.5]}
        frameloop="demand"
        gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}
        camera={{ position: [0, 0, 8], fov: 34, near: 0.1, far: 32 }}
        onCreated={({ gl }) => {
            gl.setClearColor(0x000000, 0);
            gl.toneMapping = THREE.ACESFilmicToneMapping;
            gl.toneMappingExposure = 1.12;
        }}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 2 }}
        aria-hidden="true"
    >
        <ambientLight intensity={1.0}/>
        <directionalLight position={[-4, 6, 6]} intensity={2.1} color="#f1e0ae"/>
        <directionalLight position={[4, 1, -5]} intensity={1.2} color="#a8bd70"/>
        <Suspense fallback={readyFallback()}>
            <BotanicalBranches radii={radii} selectedBranch={selectedBranch} hoverBranch={hoverBranch} onReady={onReady}/>
        </Suspense>
    </Canvas>
    </CanvasErrorBoundary>;
}

useGLTF.preload('/models/garden/garden-plant.glb');

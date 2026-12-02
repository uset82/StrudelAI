'use client';

import { useEffect, useState } from 'react';
import { BufferGeometry, Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const names = ['Brass_Rim', 'Inner_Brass_Ring', 'Knob_Cap'] as const;
type GardenHardware = Record<(typeof names)[number], BufferGeometry>;
type Entry = { users: number; ready: Promise<GardenHardware> };
let shared: Entry | undefined;

async function loadHardware(): Promise<GardenHardware> {
    const { scene } = await new GLTFLoader().loadAsync('/models/garden/garden-hardware.glb');
    scene.updateMatrixWorld(true);
    const parts = {} as GardenHardware;
    try {
        for (const name of names) {
            const node = scene.getObjectByName(name);
            if (!(node instanceof Mesh)) throw new Error('Missing Garden hardware part ' + name);
            const geometry = node.geometry.clone().applyMatrix4(node.matrixWorld);
            // The CAD master uses metres. The radial control uses 1.5 mm per Garden unit.
            parts[name] = geometry.scale(1 / 0.0015, 1 / 0.0015, 1 / 0.0015);
        }
        return parts;
    } catch (error) {
        Object.values(parts).forEach(part => part.dispose());
        throw error;
    } finally {
        scene.traverse(node => {
            if (!(node instanceof Mesh)) return;
            node.geometry.dispose();
            const materials = Array.isArray(node.material) ? node.material : [node.material];
            materials.forEach(material => material.dispose());
        });
    }
}

/** Ring and knobs share one fetch and one set of buffers for the lifetime of the instrument. */
export function useGardenHardware() {
    const [parts, setParts] = useState<GardenHardware | null>(null);
    useEffect(() => {
        const entry = shared ??= { users: 0, ready: loadHardware() };
        entry.users++;
        let mounted = true;
        void entry.ready.then(result => { if (mounted) setParts(result); }, () => {});
        return () => {
            mounted = false;
            entry.users--;
            queueMicrotask(() => {
                if (entry.users || shared !== entry) return;
                shared = undefined;
                void entry.ready.then(result => Object.values(result).forEach(part => part.dispose()), () => {});
            });
        };
    }, []);
    return parts;
}

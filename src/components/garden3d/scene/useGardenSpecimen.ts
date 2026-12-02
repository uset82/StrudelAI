'use client';

import { useEffect, useState } from 'react';
import { Mesh, MeshStandardMaterial, type BufferGeometry, type Texture } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface GardenSpecimen {
    blades: BufferGeometry[];
    bladeColor: Texture;
    bladeNormal: Texture;
    seed: BufferGeometry;
}

/** One embedded atlas and four local-space prototypes. Branch placement and growth stay procedural. */
export function useGardenSpecimen() {
    const [specimen, setSpecimen] = useState<GardenSpecimen | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        let dispose: (() => void) | undefined;
        async function load() {
            const response = await fetch('/models/garden/garden-specimen.glb', { signal: controller.signal });
            if (!response.ok) return;
            const source = await response.arrayBuffer();
            if (controller.signal.aborted) return;
            const { scene } = await new GLTFLoader().parseAsync(source, '');
            const geometries = new Set<BufferGeometry>();
            const materials = new Set<MeshStandardMaterial>();
            const textures = new Set<Texture>();
            scene.traverse(object => {
                if (!(object instanceof Mesh)) return;
                geometries.add(object.geometry);
                for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
                    materials.add(mat);
                    if (mat.map) textures.add(mat.map);
                    if (mat.normalMap) textures.add(mat.normalMap);
                }
            });
            dispose = () => {
                geometries.forEach(g => g.dispose());
                materials.forEach(m => m.dispose());
                textures.forEach(texture => {
                    texture.dispose();
                    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) texture.image.close();
                });
            };
            const blades = ['Leaf_Ovate', 'Leaf_Lanceolate', 'Leaf_Serrated'].map(name => scene.getObjectByName(name));
            const seed = scene.getObjectByName('Seed_Pod');
            const material = blades[0] instanceof Mesh ? blades[0].material : null;
            if (controller.signal.aborted || !blades.every(b => b instanceof Mesh) || !(seed instanceof Mesh)
                || !(material instanceof MeshStandardMaterial) || !material.map || !material.normalMap) {
                dispose();
                dispose = undefined;
                return;
            }
            // Blender exports in metres. Blades are instanced by length; the pod uses Garden's 1.5 mm unit.
            const bladeGeometry = (blades as Mesh[]).map(blade => blade.geometry.scale(40, 40, 40));
            seed.geometry.scale(1 / 0.0015, 1 / 0.0015, 1 / 0.0015);
            setSpecimen({ blades: bladeGeometry, bladeColor: material.map, bladeNormal: material.normalMap, seed: seed.geometry });
        }
        // The procedural plant remains playable if the bundle cannot load or decode.
        void load().catch(() => {});
        return () => { controller.abort(); dispose?.(); };
    }, []);
    return specimen;
}

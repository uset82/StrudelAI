/* eslint-disable react-hooks/immutability -- growth uniforms are mutated in a layout effect, the standard R3F uniform update (repo R3F convention). */
'use client';

import { memo, useEffect, useLayoutEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Color, DoubleSide, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3, type Texture } from 'three';
import { layoutLeaves } from '@/lib/synplant/botanical/leafLayout';
import { buildLeafGeometry, buildPlantRoots, buildPlantWoodFull, buildTendrilsFull, layoutMoss, leafInstanceData } from '@/lib/synplant/botanical/plantMeshes';
import type { BotanicalTraits } from '@/lib/synplant/botanical/botanicalGenome';
import { subscribeLiveGrowth } from '@/lib/synplant/liveGrowthBus';
import type { GardenSpecimen } from './useGardenSpecimen';
import { buildMossTuft } from '@/lib/synplant/botanical/plantMeshes';
import { applyLeafReveal, applyWoodReveal, createGrowthUniforms } from '../materials/growthReveal';

const MOSS_A = new Color('#3c4017');
const MOSS_B = new Color('#a2a63b');

export const DEFAULT_TRAITS: BotanicalTraits = {
    leafShape: 0, leafDensity: 0.85, leafSize: 1.9, rootDepth: 1, moss: 1, tendrilCurl: 0.5,
    glow: 0.5, asymmetry: 0.3, droop: 0.3, brightness: 0.5,
};

/**
 * Procedural plant from a Garden seed:
 * - wood and tendrils on the shared skeleton;
 * - instanced veined leaves;
 * - seeded roots;
 * - peat moss.
 * Growth is a uniform (growthReveal.ts), so changing `radii` never rebuilds geometry. Traits come
 * from the botanical genome. Deterministic for the same seed, traits and radii.
 */
export const BotanicalPlant = memo(function BotanicalPlant({ seedKey, radii, leafTexture, specimen, traits = DEFAULT_TRAITS }: {
    seedKey: string;
    radii: readonly number[];
    leafTexture: Texture;
    specimen: GardenSpecimen | null;
    traits?: BotanicalTraits;
}) {
    const invalidate = useThree(state => state.invalidate);
    const uniforms = useMemo(() => createGrowthUniforms(), []);
    const radiiKey = radii.map(r => Math.max(0, Math.min(1, r)).toFixed(4)).join(',');

    useLayoutEffect(() => {
        const values = radiiKey.split(',').map(Number);
        for (let i = 0; i < 12; i++) uniforms.uGrowth.value[i] = values[i] ?? 0;
        invalidate();
    }, [radiiKey, uniforms, invalidate]);

    useLayoutEffect(() => subscribeLiveGrowth(liveRadii => {
        for (let i = 0; i < 12; i++) {
            uniforms.uGrowth.value[i] = Math.max(0, Math.min(1, liveRadii[i] ?? 0));
        }
        invalidate();
    }), [uniforms, invalidate]);

    const wood = useMemo(() => buildPlantWoodFull(seedKey), [seedKey]);
    const tendrils = useMemo(() => buildTendrilsFull(seedKey, traits.tendrilCurl), [seedKey, traits.tendrilCurl]);
    const roots = useMemo(() => buildPlantRoots(seedKey, traits.rootDepth), [seedKey, traits.rootDepth]);
    const woodMaterial = useMemo(() => {
        const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.04, emissive: new Color('#0d1f08'), emissiveIntensity: 0.35 });
        applyWoodReveal(material, uniforms);
        return material;
    }, [uniforms]);
    const rootMaterial = useMemo(() => new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.18 }), []);

    const leafMaterial = useMemo(() => {
        const material = new MeshStandardMaterial({
            map: specimen?.bladeColor ?? leafTexture,
            ...(specimen?.bladeNormal ? { normalMap: specimen.bladeNormal } : {}),
            side: DoubleSide, roughness: 0.31, metalness: 0.02, envMapIntensity: 1.3,
            // Self-illumination stands in for leaf translucency against the glowing chamber (grow-subsoil: no plastic leaves).
            emissive: new Color('#1f2b07'), emissiveIntensity: 0.38,
        });
        applyLeafReveal(material, uniforms);
        return material;
    }, [leafTexture, specimen, uniforms]);

    const leaves = useMemo(() => {
        const placements = layoutLeaves(seedKey, {
            density: traits.leafDensity, size: traits.leafSize, shape: traits.leafShape, asymmetry: traits.asymmetry, droop: traits.droop,
        });
        const geometry = specimen?.blades[traits.leafShape].clone() ?? buildLeafGeometry(traits.leafShape);
        const { matrices, colors, reveal } = leafInstanceData(placements);
        geometry.setAttribute('aReveal', new InstancedBufferAttribute(reveal, 4));
        const mesh = new InstancedMesh(geometry, leafMaterial, Math.max(1, placements.length));
        mesh.instanceMatrix.array.set(matrices.subarray(0, mesh.instanceMatrix.array.length));
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
        mesh.count = placements.length;
        mesh.name = 'Plant_Leaves';
        mesh.frustumCulled = false;
        return mesh;
    }, [seedKey, traits.leafDensity, traits.leafSize, traits.leafShape, traits.asymmetry, traits.droop, specimen, leafMaterial]);

    const mossMesh = useMemo(() => {
        const clumps = layoutMoss(seedKey, traits.moss);
        const geometry = buildMossTuft();
        const material = new MeshStandardMaterial({ side: DoubleSide, roughness: 0.94, metalness: 0, emissive: new Color('#0b1806'), emissiveIntensity: 0.3 });
        const mesh = new InstancedMesh(geometry, material, Math.max(1, clumps.length));
        const matrix = new Matrix4();
        const quaternion = new Quaternion();
        const scale = new Vector3();
        const position = new Vector3();
        const colors = new Float32Array(Math.max(1, clumps.length) * 3);
        const color = new Color();
        clumps.forEach((clump, i) => {
            position.set(clump.x, clump.y, clump.z);
            quaternion.setFromAxisAngle(new Vector3(0, 0, 1), (clump.tone - 0.5) * 1.3);
            scale.set(clump.scale, clump.scale, clump.scale);
            matrix.compose(position, quaternion, scale);
            mesh.setMatrixAt(i, matrix);
            color.copy(MOSS_A).lerp(MOSS_B, clump.tone * 0.8);
            colors.set([color.r, color.g, color.b], i * 3);
        });
        mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
        mesh.count = clumps.length;
        mesh.name = 'Plant_Moss';
        mesh.frustumCulled = false;
        return mesh;
    }, [seedKey, traits.moss]);

    useEffect(() => () => { wood?.dispose(); }, [wood]);
    useEffect(() => () => { tendrils?.dispose(); }, [tendrils]);
    useEffect(() => () => { roots?.dispose(); }, [roots]);
    useEffect(() => () => { woodMaterial.dispose(); rootMaterial.dispose(); }, [woodMaterial, rootMaterial]);
    useEffect(() => () => { leafMaterial.dispose(); }, [leafMaterial]);
    useEffect(() => () => {
        leaves.geometry.dispose();
        leaves.dispose();
    }, [leaves]);
    useEffect(() => () => {
        mossMesh.geometry.dispose();
        (mossMesh.material as MeshStandardMaterial).dispose();
        mossMesh.dispose();
    }, [mossMesh]);

    return (
        <group name="Botanical_Plant">
            <primitive object={mossMesh} />
            {roots && <mesh name="Plant_Roots" geometry={roots} material={rootMaterial} />}
            {wood && <mesh name="Plant_Wood" geometry={wood} material={woodMaterial} frustumCulled={false} />}
            {tendrils && <mesh name="Plant_Tendrils" geometry={tendrils} material={woodMaterial} frustumCulled={false} />}
            <primitive object={leaves} />
        </group>
    );
});
'use client';

import { useEffect, useMemo } from 'react';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';

export const STRUDEL_TURNTABLE_GLB_URL = '/models/StrudelAI.glb';

export const REQUIRED_TURNTABLE_NODE_NAMES = [
    'Chassis',
    'OLED_Frame',
    'OLED_Display',
    'Platter',
    'Vinyl_Record',
    'Strobe_LED_Ring',
    'Center_Weight',
    'Tonearm',
    'Knob_Level',
    'Knob_Filter',
    'Knob_Resonance',
    'Knob_Delay',
    'Knob_Reverb',
    'Knob_Room',
    'Pitch_Fader',
    'Pad_Drums',
    'Pad_Bass',
    'Pad_Melody',
    'Pad_Voice',
    'Pad_FX',
    'Brass_Feet',
] as const;

export type TurntableNodeName = (typeof REQUIRED_TURNTABLE_NODE_NAMES)[number];

export interface StrudelTurntableNodes {
    Chassis?: THREE.Object3D;
    OLED_Frame?: THREE.Object3D;
    OLED_Display?: THREE.Object3D;
    Platter?: THREE.Object3D;
    Vinyl_Record?: THREE.Object3D;
    Strobe_LED_Ring?: THREE.Object3D;
    Center_Weight?: THREE.Object3D;
    Tonearm?: THREE.Object3D;
    Knob_Level?: THREE.Object3D;
    Knob_Filter?: THREE.Object3D;
    Knob_Resonance?: THREE.Object3D;
    Knob_Delay?: THREE.Object3D;
    Knob_Reverb?: THREE.Object3D;
    Knob_Room?: THREE.Object3D;
    Pitch_Fader?: THREE.Object3D;
    Pad_Drums?: THREE.Object3D;
    Pad_Bass?: THREE.Object3D;
    Pad_Melody?: THREE.Object3D;
    Pad_Voice?: THREE.Object3D;
    Pad_FX?: THREE.Object3D;
    Brass_Feet?: THREE.Object3D;
}

const PAD_NODE_NAMES = ['Pad_Drums', 'Pad_Bass', 'Pad_Melody', 'Pad_Voice', 'Pad_FX'] as const;
const LED_MAT_PREFIXES = ['Mat_LED_Emerald', 'Mat_LED_Amber', 'Mat_Pad_Cap_Emerald', 'Mat_Pad_Cap_Amber'];

/**
 * Loads `/models/StrudelAI.glb`, clones its scene cleanly per mount so multiple mounts
 * never fight over transforms, extracts all 21 named nodes, and gives each pad and strobe
 * ring an isolated emissive material clone so per-stem audio levels glow independently.
 */
export function useStrudelTurntableGLTF() {
    // The GLB is uncompressed, so drei's draco/meshopt decoders (and their
    // workers) stay off and a cold Home navigation remains worker-free.
    const gltf = useGLTF(STRUDEL_TURNTABLE_GLB_URL, false, false);

    const prepared = useMemo(() => {
        const root = gltf.scene.clone(true);
        const nodes: StrudelTurntableNodes = {};
        const padLedMaterials: Partial<Record<(typeof PAD_NODE_NAMES)[number], THREE.MeshStandardMaterial[]>> = {};
        const strobeMaterials: THREE.MeshStandardMaterial[] = [];
        const clonedMaterials: THREE.Material[] = [];

        root.traverse((obj) => {
            if (obj.name && (REQUIRED_TURNTABLE_NODE_NAMES as readonly string[]).includes(obj.name)) {
                nodes[obj.name as TurntableNodeName] = obj;
            }
            if (obj instanceof THREE.Mesh) {
                obj.castShadow = false;
                obj.receiveShadow = true;

                // Preserve embedded Blender 4.5 procedural spun-gold & brushed-olive PBR textures,
                // tuning only envMapIntensity so warm 18k gold gleams smoothly with zero white clipping.
                const rawMats = Array.isArray(obj.material) ? obj.material : [obj.material];
                const tunedMats = rawMats.map((mat) => {
                    if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
                    const mName = mat.name || '';
                    if (mName.startsWith('Mat_Vinyl')) {
                        const vMat = new THREE.MeshStandardMaterial({
                            name: mName,
                            color: new THREE.Color('#070a08'),
                            roughness: 0.56,
                            metalness: 0.10,
                            envMapIntensity: 0.16,
                        });
                        clonedMaterials.push(vMat);
                        return vMat;
                    }
                    if (mName.startsWith('Mat_Champagne') || mName.startsWith('Mat_Brass')) {
                        mat.envMapIntensity = 0.78;
                    } else if (mName.startsWith('Mat_Chassis') || mName.startsWith('Mat_Knob_Grip')) {
                        mat.envMapIntensity = 0.42;
                    }
                    return mat;
                });
                obj.material = Array.isArray(obj.material) ? tunedMats : tunedMats[0];
            }
        });

        // Clone pad LED materials per pad so each stem pulses & mutes independently
        for (const padName of PAD_NODE_NAMES) {
            const padObj = nodes[padName];
            if (!padObj) continue;
            const matsForPad: THREE.MeshStandardMaterial[] = [];
            padObj.traverse((child) => {
                if (!(child instanceof THREE.Mesh)) return;
                const matArray = Array.isArray(child.material) ? child.material : [child.material];
                const nextArray = matArray.map((mat) => {
                    if (
                        mat instanceof THREE.MeshStandardMaterial &&
                        LED_MAT_PREFIXES.some((prefix) => mat.name.startsWith(prefix))
                    ) {
                        const clone = mat.clone();
                        clone.userData = {
                            ...clone.userData,
                            isPadCap: mat.name.startsWith('Mat_Pad_Cap_'),
                            baseColor: clone.color.clone(),
                        };
                        clonedMaterials.push(clone);
                        matsForPad.push(clone);
                        return clone;
                    }
                    return mat;
                });
                child.material = Array.isArray(child.material) ? nextArray : nextArray[0];
            });
            padLedMaterials[padName] = matsForPad;
        }

        // Clone strobe ring material for beat-synced pulse
        const strobeObj = nodes.Strobe_LED_Ring;
        if (strobeObj) {
            strobeObj.traverse((child) => {
                if (!(child instanceof THREE.Mesh)) return;
                const matArray = Array.isArray(child.material) ? child.material : [child.material];
                const nextArray = matArray.map((mat) => {
                    if (mat instanceof THREE.MeshStandardMaterial) {
                        const clone = mat.clone();
                        clonedMaterials.push(clone);
                        strobeMaterials.push(clone);
                        return clone;
                    }
                    return mat;
                });
                child.material = Array.isArray(child.material) ? nextArray : nextArray[0];
            });
        }

        return { root, nodes, padLedMaterials, strobeMaterials, clonedMaterials };
    }, [gltf.scene]);

    useEffect(() => {
        return () => {
            for (const mat of prepared.clonedMaterials) {
                mat.dispose();
            }
        };
    }, [prepared.clonedMaterials]);

    return prepared;
}

useGLTF.preload(STRUDEL_TURNTABLE_GLB_URL, false, false);

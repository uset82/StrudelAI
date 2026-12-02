'use client';

import { memo, useEffect, useMemo } from 'react';
import { AdditiveBlending, CircleGeometry, Color, MeshBasicMaterial, MeshPhysicalMaterial, PlaneGeometry, ShaderMaterial, SphereGeometry } from 'three';
import { GARDEN_RING } from '@/lib/synplant/botanical/sectorGeometry';
import { seededRandom } from '@/lib/synplant/botanical/leafLayout';
import type { GardenSpecimen } from './useGardenSpecimen';
import { createRadialTexture } from '../materials/proceduralTextures';

/**
 * Onion-shaped seed bulb, as in the reference: an ovoid with meridional ribs around the vertical
 * axis, a drawn-out tip at the top and a flattened root plate at the bottom. Golden bronze with
 * clearcoat and sheen, and a warm halo behind it. The displacement is deterministic per seed.
 */
export const SeedPod = memo(function SeedPod({ seedKey, pulse = 0, specimen }: { seedKey: string; pulse?: number; specimen: GardenSpecimen | null }) {
    const parts = useMemo(() => {
        const geometry = new SphereGeometry(9.4, 52, 28);
        const position = geometry.getAttribute('position');
        const random = seededRandom(`${seedKey}/pod`);
        const phase = random() * Math.PI * 2;
        const ribs = 10 + Math.floor(random() * 4);
        for (let i = 0; i < position.count; i++) {
            const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
            const r = Math.hypot(x, y, z) || 1;
            const ny = y / r; // vertical (screen-up) component
            const around = Math.atan2(z, x); // longitude around the vertical axis
            const rib = 0.07 * Math.pow(Math.abs(Math.sin(ribs * around * 0.5 + phase)), 0.55) * Math.sqrt(Math.max(0, 1 - ny * ny));
            const vein = 0.018 * Math.sin(around * 31 + ny * 9 + phase);
            // Onion silhouette: widest a little below centre, pinched to a tip at the top, flat root plate below.
            const waist = 1 - 0.32 * Math.max(0, ny - 0.15) ** 1.4 - 0.12 * Math.max(0, -ny - 0.55);
            const s = (1 + rib + vein) * waist;
            const tip = ny > 0.82 ? (ny - 0.82) * 6.5 : 0;
            position.setXYZ(i, x * s, y * 1.12 + tip, z * s);
        }
        geometry.computeVertexNormals();
        const material = new MeshPhysicalMaterial({
            color: new Color('#ab752f'),
            metalness: 0.4,
            roughness: 0.32,
            clearcoat: 0.30,
            clearcoatRoughness: 0.22,
            sheen: 0.45,
            sheenColor: new Color('#f6b765'),
            sheenRoughness: 0.45,
            emissive: new Color('#3a2208'),
            emissiveIntensity: 0.24,
            envMapIntensity: 1.4,
        });
        const haloTexture = createRadialTexture([[0, 'rgba(255,214,140,0.8)'], [0.2, 'rgba(214,226,120,0.38)'], [0.55, 'rgba(126,224,88,0.12)'], [1, 'rgba(126,224,88,0)']]);
        const halo = new MeshBasicMaterial({ map: haloTexture, transparent: true, depthWrite: false, blending: AdditiveBlending });
        const coat = material.clone();
        coat.vertexColors = true;
        coat.color.set('#ce9a50');
        coat.roughness = 0.37;
        return { geometry, material, coat, phase, halo, haloTexture, haloGeometry: new PlaneGeometry(64, 64) };
    }, [seedKey]);

    useEffect(() => () => {
        parts.geometry.dispose();
        parts.material.dispose();
        parts.coat.dispose();
        parts.halo.dispose();
        parts.haloTexture.dispose();
        parts.haloGeometry.dispose();
    }, [parts]);

    const scale = 1 + 0.06 * pulse;
    return (
        <group name="Seed_Pod" position={[0, -2, 8.4]}>
            <mesh geometry={parts.haloGeometry} material={parts.halo} position-z={-4} renderOrder={1} />
            <mesh geometry={specimen?.seed ?? parts.geometry} material={specimen ? parts.coat : parts.material} rotation-y={parts.phase} scale={scale} />
        </group>
    );
});

const GLASS_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/**
 * Convex-lens read without a transmission pass:
 * - a bright fresnel rim;
 * - a crisp key-light window reflection upper-left;
 * - a soft counter-sheen lower-right;
 * - a faint warm body tint.
 * Glass takes the sheen and nothing else glints (grow-subsoil).
 */
const GLASS_FRAGMENT = /* glsl */ `
varying vec2 vUv;
void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float edge = smoothstep(0.93, 1.0, r);
    float key = max(0.0, dot(normalize(p + vec2(0.0001)), normalize(vec2(-0.58, 0.82))));
    float rim = edge * (0.06 + 0.32 * pow(key, 3.0));
    float band = exp(-pow((r - 0.925) / 0.038, 2.0));
    float window = 0.23 * band * pow(key, 18.0);
    vec2 spot = (p - vec2(-0.60, 0.65)) * vec2(1.6, 2.1);
    float glint = exp(-dot(spot, spot) * 83.0) * 0.26;
    float alpha = clamp(rim + window + glint, 0.0, 0.46);
    vec3 tint = vec3(1.0, 0.96, 0.80);
    gl_FragColor = vec4(tint, alpha);
}`;

/** Restrained curved glass: no transmission pass, and the mesh ignores raycasts. */
export const GlassChamber = memo(function GlassChamber() {
    const parts = useMemo(() => ({
        geometry: new CircleGeometry(GARDEN_RING.chamber, 128),
        material: new ShaderMaterial({ vertexShader: GLASS_VERTEX, fragmentShader: GLASS_FRAGMENT, transparent: true, depthWrite: false }),
    }), []);
    useEffect(() => () => { parts.geometry.dispose(); parts.material.dispose(); }, [parts]);
    return <mesh name="Chamber_Glass" geometry={parts.geometry} material={parts.material} position-z={1.4} renderOrder={5} raycast={() => null} />;
});

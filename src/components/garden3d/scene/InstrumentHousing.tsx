'use client';

import { memo, useEffect, useMemo } from 'react';
import { AdditiveBlending, BackSide, CircleGeometry, CylinderGeometry, LatheGeometry, MeshBasicMaterial, RingGeometry, Vector2, type Texture } from 'three';
import { GARDEN_RING } from '@/lib/synplant/botanical/sectorGeometry';
import { createAnodizedMaterial, createBrassMaterial } from '../materials/instrumentMaterials';
import { createRadialTexture, disposeTextures } from '../materials/proceduralTextures';

import { useGardenHardware } from '../useGardenHardware';

const HALF_PI = Math.PI / 2;

/** Lathe profiles are (radius, height) pairs, revolved around the instrument axis (+Z after rotation). */
function lathe(profile: Array<[number, number]>, segments = 160): LatheGeometry {
    return new LatheGeometry(profile.map(([r, h]) => new Vector2(r, h)), segments);
}

function bezelMaterial(spun: Texture, color: string, roughness: number) {
    const material = createBrassMaterial(spun, { color, roughness });
    material.metalness = 0.94;
    material.anisotropy = 0.18;
    material.envMapIntensity = 1.75;
    material.vertexColors = true;
    return material;
}

/**
 * Back plate, brass bezel, sector groove band, inner brass ring, and the recessed chamber
 * (wall, glowing floor, depth vignette). Dimensions come from GARDEN_RING / parts.json.
 */
export const InstrumentHousing = memo(function InstrumentHousing({ spun }: { spun: Texture }) {
    const hardware = useGardenHardware();
    const parts = useMemo(() => {
        const { rim, innerRing, chamber } = GARDEN_RING;
        // Profiles run counter-clockwise in (r, h): up the outer wall, across the top, down the inner wall.
        // LatheGeometry then derives outward-facing normals; clockwise profiles light the metal from inside.
        const rimGeometry = lathe([
            [rim.outer - 1.9, -6.5], [rim.outer - 0.15, -4.7], [rim.outer, -1.5],
            [rim.outer - 0.45, 0.8], [rim.outer - 1.3, 1.52], [rim.outer - 1.45, 1.28],
            [rim.outer - 2, 2.52], [rim.outer - 2.62, 3.47], [rim.outer - 3.96, 4.2],
            [rim.inner + 1.62, 3.55], [rim.inner + 0.65, 1.25], [rim.inner, 0.28], [rim.inner, -6.1],
        ]);
        const innerGeometry = lathe([
            [innerRing.outer - 0.4, -3.4], [innerRing.outer, -0.5], [innerRing.outer - 0.25, 0.95],
            [innerRing.outer - 0.65, 1.95], [innerRing.inner + 1.59, 2.85],
            [innerRing.inner + 0.78, 2.39], [innerRing.inner + 0.45, 1.58], [innerRing.inner, 0.25], [innerRing.inner, -2.9],
        ], 128);
        const floorTexture = createRadialTexture([[0, '#32410e'], [0.35, '#243309'], [0.72, '#101a06'], [1, '#040903']]);
        const vignetteTexture = createRadialTexture([[0, 'rgba(0,0,0,0)'], [0.74, 'rgba(0,0,0,0)'], [0.9, 'rgba(2,6,3,0.45)'], [1, 'rgba(2,6,3,0.82)']]);
        const glowTexture = createRadialTexture([[0, 'rgba(126,224,88,0.55)'], [0.4, 'rgba(126,224,88,0.16)'], [1, 'rgba(126,224,88,0)']]);
        return {
            rimGeometry,
            innerGeometry,
            backplate: new CircleGeometry(rim.outer, 160),
            band: new RingGeometry(innerRing.outer - 0.6, rim.inner + 0.6, 128, 1),
            wall: new CylinderGeometry(chamber, chamber, 12, 96, 1, true),
            floor: new CircleGeometry(chamber, 96),
            innerBrass: bezelMaterial(spun, '#d9aa63', 0.44),
            rimBrass: bezelMaterial(spun, '#e6b567', 0.42),
            backplateMaterial: createAnodizedMaterial('#141c16', 0.5),
            bandMaterial: createAnodizedMaterial('#0f1611', 0.6),
            wallMaterial: (() => { const m = createAnodizedMaterial('#0b120d', 0.7); m.side = BackSide; return m; })(),
            floorMaterial: new MeshBasicMaterial({ map: floorTexture, toneMapped: false }),
            vignetteMaterial: new MeshBasicMaterial({ map: vignetteTexture, transparent: true, depthWrite: false }),
            glowMaterial: new MeshBasicMaterial({ map: glowTexture, transparent: true, depthWrite: false, blending: AdditiveBlending }),
            textures: [floorTexture, vignetteTexture, glowTexture],
        };
    }, [spun]);

    useEffect(() => () => {
        for (const value of Object.values(parts)) {
            if (value && typeof value === 'object' && 'dispose' in value && typeof value.dispose === 'function') value.dispose();
        }
        disposeTextures(parts.textures);
    }, [parts]);

    return (
        <group name="Instrument_Housing">
            <mesh name="Instrument_Backplate" geometry={parts.backplate} material={parts.backplateMaterial} position-z={-6.5} />
            <mesh name="Brass_Rim" dispose={null} geometry={hardware?.Brass_Rim ?? parts.rimGeometry} material={parts.rimBrass} rotation-x={HALF_PI} />
            <mesh name="Sector_Band" geometry={parts.band} material={parts.bandMaterial} position-z={-1.8} />
            <mesh name="Inner_Brass_Ring" dispose={null} geometry={hardware?.Inner_Brass_Ring ?? parts.innerGeometry} material={parts.innerBrass} rotation-x={HALF_PI} />
            <mesh name="Chamber_Wall" geometry={parts.wall} material={parts.wallMaterial} rotation-x={HALF_PI} position-z={-6} />
            <mesh name="Chamber_Floor" geometry={parts.floor} material={parts.floorMaterial} position-z={-12} />
            <mesh name="Chamber_Glow" geometry={parts.floor} material={parts.glowMaterial} position-z={-11} scale={0.8} />
            <mesh name="Chamber_Vignette" geometry={parts.floor} material={parts.vignetteMaterial} position-z={-0.4} renderOrder={2} />
        </group>
    );
});

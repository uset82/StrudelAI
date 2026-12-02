'use client';

import { memo, useEffect, useMemo } from 'react';
import { BoxGeometry, CircleGeometry, Color, CylinderGeometry, LatheGeometry, MeshBasicMaterial, MeshStandardMaterial, RingGeometry, Vector2, type Texture } from 'three';
import { createBrassMaterial, createKnurlMaterial } from '../materials/instrumentMaterials';
import { createBrushedCapTexture, createRadialTexture } from '../materials/proceduralTextures';

import { useGardenHardware } from '../useGardenHardware';

const DEG = Math.PI / 180;
/** Same travel as GardenToneControls: −125° … +125° from 12 o'clock, clockwise. */
export const KNOB_START_DEG = -125;
export const KNOB_TRAVEL_DEG = 250;

/** Math-convention angle (CCW from +X) of a knob value in 0..1. */
export function knobAngle(value01: number): number {
    const fromTop = KNOB_START_DEG + Math.max(0, Math.min(1, value01)) * KNOB_TRAVEL_DEG;
    return (90 - fromTop) * DEG;
}

export interface KnobParts {
    skirt: CylinderGeometry;
    cap: LatheGeometry;
    collar: LatheGeometry;
    shadow: CircleGeometry;
    track: RingGeometry;
    pointer: BoxGeometry;
    brass: ReturnType<typeof createBrassMaterial>;
    capMaterial: ReturnType<typeof createBrassMaterial>;
    knurl: MeshStandardMaterial;
    trackMaterial: MeshBasicMaterial;
    arcMaterial: MeshBasicMaterial;
    pointerMaterial: MeshBasicMaterial;
    shadowMaterial: MeshBasicMaterial;
    dispose(): void;
}

/** One set of shared geometries and materials for all five knobs. */
export function useKnobParts(spun: Texture, knurlNormal: Texture): KnobParts {
    const parts = useMemo<KnobParts>(() => {
        const lathe = (profile: Array<[number, number]>) => new LatheGeometry(profile.map(([r, h]) => new Vector2(r, h)), 96);
        const shadowTexture = createRadialTexture([[0, 'rgba(0,0,0,0.65)'], [0.55, 'rgba(0,0,0,0.3)'], [1, 'rgba(0,0,0,0)']]);
        const capTexture = createBrushedCapTexture(256);
        const cap = lathe([[10.6, 7], [10.6, 7.8], [10.2, 8.6], [9.1, 9.35], [7.2, 9.95], [4.3, 10.32], [0.01, 10.45]]);
        const { position, uv } = cap.attributes;
        for (let vertex = 0; vertex < position.count; vertex++) {
            uv.setXY(vertex, 0.5 + position.getX(vertex) / 21.2, 0.5 - position.getZ(vertex) / 21.2);
        }
        const capMaterial = createBrassMaterial(spun, { roughness: 0.32, color: '#ffe0a0' });
        capMaterial.map = capTexture;
        capMaterial.roughnessMap = null;
        capMaterial.metalness = 0.74;
        capMaterial.envMapIntensity = 1.55;
        const knurl = createKnurlMaterial(knurlNormal);
        knurl.color.set('#252414');
        knurl.normalScale.set(1.15, 1);
        const items: Omit<KnobParts, 'dispose'> = {
            skirt: new CylinderGeometry(11.6, 12.4, 7, 72, 1),
            collar: lathe([[10.4, 6.6], [11.9, 6.6], [11.9, 7.3], [10.4, 7.3]]),
            cap,
            shadow: new CircleGeometry(16.5, 64),
            track: new RingGeometry(14.6, 15.8, 96, 1, -35 * DEG, KNOB_TRAVEL_DEG * DEG),
            pointer: new BoxGeometry(0.85, 3.5, 0.22),
            brass: createBrassMaterial(spun, { roughness: 0.32, color: '#b58342' }),
            capMaterial,
            knurl,
            trackMaterial: new MeshBasicMaterial({ color: new Color('#303b25'), toneMapped: false }),
            arcMaterial: new MeshBasicMaterial({ color: new Color('#849a53'), toneMapped: false }),
            pointerMaterial: new MeshBasicMaterial({ color: new Color('#302217'), toneMapped: false }),
            shadowMaterial: new MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }),
        };
        return {
            ...items,
            dispose() {
                for (const value of Object.values(items)) value.dispose();
                shadowTexture.dispose();
                capTexture.dispose();
            },
        };
    }, [spun, knurlNormal]);
    useEffect(() => () => parts.dispose(), [parts]);
    return parts;
}

/**
 * CNC brass knob with a knurled skirt and a green value arc. The pivot is its local origin on the
 * knob axis, and `value01` maps to −125°…+125° (anymachine 0..1). Interaction lives in the DOM.
 */
export const RotaryKnob3D = memo(function RotaryKnob3D({ parts, x, y, value01, name, scale = 1 }: { parts: KnobParts; x: number; y: number; value01: number; name: string; scale?: number }) {
    const hardware = useGardenHardware();
    const v = Math.max(0, Math.min(1, value01));
    const angle = knobAngle(v);
    const arc = useMemo(() => {
        if (v <= 0.002) return null;
        return new RingGeometry(14.6, 15.8, 96, 1, angle, KNOB_TRAVEL_DEG * DEG * v);
    }, [angle, v]);
    useEffect(() => () => arc?.dispose(), [arc]);

    return (
        <group name={`Knob_${name}`} position={[x, y, 0]} scale={scale}>
            <mesh geometry={parts.shadow} material={parts.shadowMaterial} position-z={-0.6} />
            <mesh geometry={parts.track} material={parts.trackMaterial} position-z={0.1} />
            {arc && <mesh geometry={arc} material={parts.arcMaterial} position-z={0.15} />}
            <mesh geometry={parts.skirt} material={parts.knurl} rotation-x={Math.PI / 2} position-z={3.5} />
            <mesh geometry={parts.collar} material={parts.brass} rotation-x={Math.PI / 2} />
            <mesh dispose={null} geometry={hardware?.Knob_Cap ?? parts.cap} material={parts.capMaterial} rotation-x={Math.PI / 2} />
            <group rotation-z={angle - Math.PI / 2}>
                <mesh geometry={parts.pointer} material={parts.pointerMaterial} position={[0, 6.7, 10.12]} rotation-x={-0.15} />
            </group>
        </group>
    );
});

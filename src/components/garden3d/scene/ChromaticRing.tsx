'use client';

import { memo, useEffect, useMemo } from 'react';
import { ExtrudeGeometry, Shape, type Texture } from 'three';
import { annularSectorOutline, GARDEN_RING, GARDEN_SECTOR_COUNT, GARDEN_SECTOR_SPAN, sectorHalfWidth } from '@/lib/synplant/botanical/sectorGeometry';
import { GARDEN_NOTE_RING, useGardenStore } from '@/store/useGardenStore';
import { createSectorMaterials } from '../materials/instrumentMaterials';

const BEVEL = 0.5;
const DEPTH = 2.2;

/**
 * Twelve individually addressable note sectors, sharing one extruded geometry rotated by i·30°.
 * C sits at 12 o'clock and the notes run clockwise. The outline is inset by the bevel, so the
 * finished faces span exactly r 68–96 with the SVG ring's 0.9° seams.
 */
export const ChromaticRing = memo(function ChromaticRing({ spun, selected, hovered, pressed }: {
    spun: Texture;
    selected: number;
    hovered?: number | null;
    pressed?: number | null;
}) {
    const storeHover = useGardenStore(state => state.visual.hoverSector);
    const storePressed = useGardenStore(state => state.visual.pressedSector);
    const activeHover = hovered !== undefined ? hovered : storeHover;
    const activePressed = pressed !== undefined ? pressed : storePressed;
    const geometry = useMemo(() => {
        const inner = GARDEN_RING.sectorInner + BEVEL;
        const outer = GARDEN_RING.sectorOuter - BEVEL;
        const halfWidth = sectorHalfWidth() - BEVEL / ((inner + outer) / 2);
        const outline = annularSectorOutline(inner, outer, halfWidth, 28);
        const shape = new Shape();
        outline.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
        shape.closePath();
        return new ExtrudeGeometry(shape, {
            depth: DEPTH, bevelEnabled: true, bevelThickness: 0.6, bevelSize: BEVEL, bevelSegments: 3, curveSegments: 28,
        });
    }, []);
    const materials = useMemo(() => createSectorMaterials(spun), [spun]);

    useEffect(() => () => {
        geometry.dispose();
        materials.idle.dispose();
        materials.hover.dispose();
        materials.selected.dispose();
    }, [geometry, materials]);

    return (
        <group name="Chromatic_Ring">
            {Array.from({ length: GARDEN_SECTOR_COUNT }, (_, i) => {
                const material = i === selected ? materials.selected : i === activeHover ? materials.hover : materials.idle;
                const travel = i === activePressed ? -1 : 0;
                return (
                    <mesh
                        key={GARDEN_NOTE_RING[i]}
                        name={`Sector_${GARDEN_NOTE_RING[i]}`}
                        geometry={geometry}
                        material={material}
                        rotation-z={-i * GARDEN_SECTOR_SPAN}
                        position-z={-1.6 + travel}
                        userData={{ note: GARDEN_NOTE_RING[i], index: i }}
                    />
                );
            })}
        </group>
    );
});

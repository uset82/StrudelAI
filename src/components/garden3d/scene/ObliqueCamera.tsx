/* eslint-disable react-hooks/immutability -- Three.js camera frustum is mutated in a layout effect (repo R3F convention). */
'use client';

import { memo, useLayoutEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { createObliqueCamera } from './obliqueProjection';

/** The camera math lives in the pure module, so Node tests can verify it against projectGardenPoint. */
export { GARDEN_CAMERA_Z, GARDEN_SHEAR_MATRIX, createObliqueCamera } from './obliqueProjection';

export interface GardenStageMapping {
    /** Ring centre inside the canvas, as fractions of the canvas width and height (y measured from the top). */
    centre: { x: number; y: number };
    /** Pixels per world unit. The DOM radial control box is 200 units wide. */
    unitPx: number;
}

/** Installs the oblique camera and fits its frustum to the canvas, so the 200-unit ring matches the DOM box. */
export const ObliqueCamera = memo(function ObliqueCamera({ mapping }: { mapping: GardenStageMapping }) {
    const set = useThree(state => state.set);
    const width = useThree(state => state.size.width);
    const height = useThree(state => state.size.height);
    const camera = useMemo(() => createObliqueCamera(), []);

    useLayoutEffect(() => {
        set({ camera });
    }, [camera, set]);

    useLayoutEffect(() => {
        const unit = Math.max(0.0001, mapping.unitPx);
        const cx = mapping.centre.x * width;
        const cy = mapping.centre.y * height;
        camera.left = -cx / unit;
        camera.right = (width - cx) / unit;
        camera.top = cy / unit;
        camera.bottom = -(height - cy) / unit;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
    }, [camera, mapping.centre.x, mapping.centre.y, mapping.unitPx, width, height]);

    return null;
});
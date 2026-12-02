'use client';

import { memo } from 'react';
import { Environment, Lightformer } from '@react-three/drei';

/**
 * `grow-subsoil` preset (tools/blender/style-presets/grow-subsoil.json), adapted for the frontal
 * oblique camera. One light direction:
 * - key #ffe9c4 upper-left (azimuth −52°, elevation 46°);
 * - fill #cfe0c8 opposite at about half;
 * - rim #ffb766 behind.
 * One specular moment per surface: brass takes the rim, glass the sheen. The Lightformers render once
 * into the environment map, with no HDR fetch and no worker. No cold blue.
 */
export const StudioLighting = memo(function StudioLighting() {
    return (
        <>
            <ambientLight intensity={0.22} color="#cfe0c8" />
            <directionalLight position={[-164, 216, 128]} intensity={1.7} color="#ffe9c4" />
            <directionalLight position={[240, 103, 150]} intensity={0.55} color="#cfe0c8" />
            <directionalLight position={[52, 168, -243]} intensity={1.35} color="#ffb766" />
            <pointLight position={[0, -4, 30]} intensity={1400} distance={170} decay={1.6} color="#8fd65a" />
            <Environment resolution={256} frames={1}>
                <color attach="background" args={['#18160f']} />
                <Lightformer form="rect" intensity={3.5} color="#ffe9c4" position={[-3.2, 4.2, 3]} rotation={[0.5, 0.45, 0]} scale={[8, 2.1, 1]} />
                <Lightformer form="rect" intensity={0.8} color="#cfe0c8" position={[5, 0.5, 2]} rotation={[0, -1.1, 0]} scale={[2.5, 9, 1]} />
                <Lightformer form="rect" intensity={0.22} color="#eadcc0" position={[0, 0, 8]} scale={[6, 8, 1]} />
                <Lightformer form="rect" intensity={1.7} color="#ffb766" position={[0, 4.5, -3]} rotation={[-2.3, 0, 0]} scale={[12, 2.2, 1]} />
                <Lightformer form="rect" intensity={0.45} color="#c89a5a" position={[0, -5, 2.5]} rotation={[-0.9, 0, 0]} scale={[12, 3.5, 1]} />
            </Environment>
        </>
    );
});

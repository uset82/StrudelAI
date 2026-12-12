'use client';

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { hasStemPattern } from '@/lib/audio/workstationScore';
import { useHomeVoiceSession } from '@/lib/studio/homeVoiceSession';
import * as THREE from 'three';
import { readStudioStemLevel } from '@/lib/audio/studioMeter';
import { GROW } from '@/lib/studio/growThemeTokens';
import {
    DEFAULT_WORKSTATION_KNOBS,
    effectiveWorkstationBpm,
    knobToFilterHz,
    knobToLevelGain,
    useWorkstationStore,
    type WorkstationKnobKey,
} from '@/store/useWorkstationStore';
import type { InstrumentType } from '@/types/sonic';
import { useStrudelTurntableGLTF } from './useStrudelTurntableGLTF';

const DEG2RAD = Math.PI / 180;
const DECK_TILT_RAD = 9.6 * DEG2RAD;
const OLED_TILT_RAD = -38.22 * DEG2RAD;
export const OLED_HTML_WIDTH = 860;
export const OLED_HTML_HEIGHT = 270;
const CSS3D_METER_SCALE = 400;

const _oledMetersToCss = new THREE.Matrix4().makeScale(
    CSS3D_METER_SCALE,
    -CSS3D_METER_SCALE,
    CSS3D_METER_SCALE,
);
const _oledCombinedMat = new THREE.Matrix4();

function readOledFace(display: THREE.Object3D | undefined) {
    if (!(display instanceof THREE.Mesh)) throw new Error('Turntable model is missing the LCD glass mesh.');
    const { position, uv } = display.geometry.attributes;
    if (!position || !uv || position.count !== uv.count) throw new Error('LCD glass is missing positions or UVs.');
    const corners = Array.from({ length: 4 }, () => new THREE.Vector3());
    let found = 0;

    // The glass mesh's top-origin UVs identify the LCD corners in DOM order.
    for (let index = 0; index < uv.count; index += 1) {
        const u = uv.getX(index);
        const v = uv.getY(index);
        if ((u !== 0 && u !== 1) || (v !== 0 && v !== 1)) continue;
        const corner = u + 2 * v;
        corners[corner].fromBufferAttribute(position, index);
        found |= 1 << corner;
    }
    if (found !== 0b1111) throw new Error('LCD glass is missing its four UV corners.');

    const [topLeft, topRight, bottomLeft] = corners;
    const right = topRight.clone().sub(topLeft).divideScalar(OLED_HTML_WIDTH);
    const down = bottomLeft.clone().sub(topLeft).divideScalar(OLED_HTML_HEIGHT);
    const normal = down.clone().cross(right).normalize();
    const pixelsToGlass = new THREE.Matrix4().makeBasis(right, down, normal).setPosition(topLeft);
    return { display, pixelsToGlass };
}

/** Find the visible part of the glass where the bezel or chassis passes in front of it. */
function fitVisibleOled(
    face: ReturnType<typeof readOledFace>,
    camera: THREE.Camera,
    occluders: THREE.Object3D[],
) {
    const glassToWorld = face.display.matrixWorld.clone().multiply(face.pixelsToGlass);
    const origin = camera.getWorldPosition(new THREE.Vector3());
    const raycaster = new THREE.Raycaster();
    const hits: THREE.Intersection[] = [];
    const direction = new THREE.Vector3();
    const glassPoint = new THREE.Vector3();
    for (const part of occluders) part.updateWorldMatrix(true, true);

    function isVisible(x: number, y: number) {
        const target = glassPoint.set(x * OLED_HTML_WIDTH, y * OLED_HTML_HEIGHT, 0).applyMatrix4(glassToWorld);
        direction.subVectors(target, origin);
        raycaster.far = direction.length() - 0.00001;
        raycaster.set(origin, direction.normalize());
        hits.length = 0;
        raycaster.intersectObjects(occluders, true, hits);
        return hits.length === 0;
    }

    function visibleEdge(edge: number, sample: (offset: number) => boolean) {
        if (sample(edge)) return edge;
        let blocked = edge;
        let visible = 0.5;
        for (let step = 0; step < 12; step += 1) {
            const middle = (visible + blocked) * 0.5;
            if (sample(middle)) visible = middle;
            else blocked = middle;
        }
        return visible;
    }

    // Sample both sides of the opening and its center. The tiny radius at each
    // corner is clipped in CSS instead of shrinking the entire rectangular face.
    const crossSection = [0.025, 0.5, 0.975];
    const top = Math.max(...crossSection.map(x => visibleEdge(0, y => isVisible(x, y))));
    const bottom = Math.min(...crossSection.map(x => visibleEdge(1, y => isVisible(x, y))));
    const heights = crossSection.map(y => THREE.MathUtils.lerp(top, bottom, y));
    const left = Math.max(...heights.map(y => visibleEdge(0, x => isVisible(x, y))));
    const right = Math.min(...heights.map(y => visibleEdge(1, x => isVisible(x, y))));

    return new THREE.Matrix4().makeScale(right - left, bottom - top, 1)
        .setPosition(left * OLED_HTML_WIDTH, top * OLED_HTML_HEIGHT, 0);
}

function eps(value: number): number {
    return Math.abs(value) < 1e-10 ? 0 : value;
}

function formatMatrix3d(matrix: THREE.Matrix4): string {
    const e = matrix.elements;
    let out = 'matrix3d(';
    for (let i = 0; i < 16; i++) {
        out += eps(e[i]) + (i < 15 ? ',' : ')');
    }
    return out;
}

/** Zero-worker laser-etched hardware label decal. */
function SilkscreenLabel({
    text,
    position,
    rotation,
    width,
    height,
    color,
    align = 'center',
}: {
    text: string;
    position: [number, number, number];
    rotation: [number, number, number];
    width: number;
    height: number;
    color: string;
    align?: CanvasTextAlign;
}) {
    const texture = useMemo(() => {
        if (typeof document === 'undefined') return null;
        const canvas = document.createElement('canvas');
        canvas.width = 288;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = color;
            ctx.font = '700 26px "Segoe UI", "Inter", system-ui, sans-serif';
            ctx.textAlign = align;
            ctx.textBaseline = 'middle';
            const x = align === 'left' ? 12 : canvas.width / 2;
            ctx.fillText(text, x, canvas.height / 2 + 1);
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        return tex;
    }, [align, color, text]);

    useEffect(() => () => { texture?.dispose(); }, [texture]);
    if (!texture) return null;

    return (
        <mesh position={position} rotation={rotation} raycast={() => null}>
            <planeGeometry args={[width, height]} />
            <meshBasicMaterial map={texture} transparent depthWrite={false} toneMapped={false} />
        </mesh>
    );
}

/** Embossed Champagne Silver-Gold hex-cube emblem + StrudelAI wordmark on top OLED bezel. */
function OledBezelBrandDecal({
    position,
    rotation,
}: {
    position: [number, number, number];
    rotation: [number, number, number];
}) {
    const texture = useMemo(() => {
        if (typeof document === 'undefined') return null;
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 96;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            // Warm 18k Gold hex emblem
            const cx = 158;
            const cy = 48;
            const r = 20;
            ctx.strokeStyle = '#f0be68';
            ctx.lineWidth = 3.4;
            ctx.beginPath();
            for (let i = 0; i < 6; i++) {
                const a = -Math.PI / 2 + (i * Math.PI) / 3;
                const px = cx + Math.cos(a) * r;
                const py = cy + Math.sin(a) * r;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.stroke();
            // S-wave inside hex
            ctx.strokeStyle = '#d89d46';
            ctx.lineWidth = 2.8;
            ctx.beginPath();
            ctx.moveTo(cx - 8, cy - 6);
            ctx.bezierCurveTo(cx + 9, cy - 10, cx - 9, cy + 10, cx + 8, cy + 6);
            ctx.stroke();

            // Wordmark
            ctx.fillStyle = '#f3f5ef';
            ctx.font = '700 38px "Segoe UI", "Inter", system-ui, sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText('StrudelAI', 190, 50);
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        return tex;
    }, []);

    useEffect(() => () => { texture?.dispose(); }, [texture]);
    if (!texture) return null;

    return (
        <mesh position={position} rotation={rotation} raycast={() => null}>
            <planeGeometry args={[0.145, 0.027]} />
            <meshBasicMaterial map={texture} transparent depthWrite={false} toneMapped={false} />
        </mesh>
    );
}

/** Vector-etched instrument icon + label decal rendered directly onto each 3D Performance Pad. */
function PadIconDecal({
    stem,
    label,
    accent,
    muted,
    solo,
    position,
}: {
    stem: InstrumentType;
    label: string;
    accent: 'emerald' | 'amber';
    muted: boolean;
    solo: boolean;
    position: [number, number, number];
}) {
    const texture = useMemo(() => {
        if (typeof document === 'undefined') return null;
        const canvas = document.createElement('canvas');
        canvas.width = 384;
        canvas.height = 208;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const iconColor = muted
                ? '#78887c'
                : accent === 'emerald'
                  ? '#edffdf'
                  : '#fff0cf';
            const textColor = muted ? '#7c8c80' : '#ffffff';

            ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
            ctx.shadowBlur = 9;
            ctx.shadowOffsetY = 2;
            ctx.strokeStyle = iconColor;
            ctx.fillStyle = iconColor;
            ctx.lineWidth = 5.6;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            const cx = 192;
            const cy = 66;

            if (stem === 'drums') {
                ctx.strokeRect(cx - 30, cy - 4, 60, 27);
                ctx.beginPath();
                ctx.moveTo(cx - 30, cy + 9);
                ctx.lineTo(cx + 30, cy + 9);
                ctx.moveTo(cx - 26, cy - 26);
                ctx.lineTo(cx + 20, cy - 7);
                ctx.moveTo(cx + 26, cy - 26);
                ctx.lineTo(cx - 20, cy - 7);
                ctx.stroke();
            } else if (stem === 'bass') {
                ctx.beginPath();
                ctx.ellipse(cx - 14, cy + 9, 19, 13, -0.55, 0, Math.PI * 2);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(cx - 1, cy - 1);
                ctx.lineTo(cx + 28, cy - 26);
                ctx.moveTo(cx + 23, cy - 29);
                ctx.lineTo(cx + 32, cy - 21);
                ctx.stroke();
            } else if (stem === 'melody') {
                const heights = [18, 34, 50, 32, 18];
                heights.forEach((h, idx) => {
                    const bx = cx - 28 + idx * 14;
                    ctx.beginPath();
                    ctx.moveTo(bx, cy - h / 2);
                    ctx.lineTo(bx, cy + h / 2);
                    ctx.stroke();
                });
            } else if (stem === 'voice') {
                ctx.beginPath();
                ctx.roundRect(cx - 11, cy - 27, 22, 32, 11);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(cx, cy - 6, 20, 0, Math.PI);
                ctx.moveTo(cx, cy + 14);
                ctx.lineTo(cx, cy + 25);
                ctx.moveTo(cx - 13, cy + 25);
                ctx.lineTo(cx + 13, cy + 25);
                ctx.stroke();
            } else {
                const xs = [-22, 0, 22];
                const caps = [-9, 9, -5];
                xs.forEach((dx, i) => {
                    ctx.beginPath();
                    ctx.moveTo(cx + dx, cy - 24);
                    ctx.lineTo(cx + dx, cy + 24);
                    ctx.stroke();
                    ctx.fillRect(cx + dx - 7, cy + caps[i] - 5, 14, 10);
                });
            }

            ctx.fillStyle = textColor;
            ctx.font = '800 38px "Segoe UI", "Inter", system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, cx, 148);

            if (solo || muted) {
                ctx.shadowBlur = 0;
                ctx.font = '700 20px "Segoe UI", monospace';
                ctx.fillStyle = solo ? '#ffe082' : '#9aa89d';
                ctx.fillText(solo ? '● SOLO' : 'MUTED', cx, 184);
            }
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        return tex;
    }, [accent, label, muted, solo, stem]);

    useEffect(() => () => { texture?.dispose(); }, [texture]);
    if (!texture) return null;

    return (
        <mesh position={position} rotation={[-Math.PI / 2 + DECK_TILT_RAD, 0, 0]} raycast={() => null}>
            <planeGeometry args={[0.096, 0.056]} />
            <meshBasicMaterial map={texture} transparent depthWrite={false} toneMapped={false} />
        </mesh>
    );
}

/**
 * Photorealistic stationary anisotropic "bowtie / V" light sheen hovering 0.4mm above
 * the black 180g vinyl grooves — replicates radial micro-groove reflections under studio softboxes.
 */
function VinylAnisotropicSheen({ position }: { position: [number, number, number] }) {
    const texture = useMemo(() => {
        if (typeof document === 'undefined') return null;
        const size = 512;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            const img = ctx.createImageData(size, size);
            const half = size / 2;
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    const dx = (x - half) / half;
                    const dy = (y - half) / half;
                    const r = Math.sqrt(dx * dx + dy * dy);
                    const idx = (y * size + x) * 4;
                    if (r < 0.31 || r > 0.985) {
                        img.data[idx + 3] = 0;
                        continue;
                    }
                    const angle = Math.atan2(dy, dx);
                    // Dual opposite specular fans at ~-38 deg and +142 deg (matching studio key light)
                    const fan1 = Math.pow(Math.max(0, Math.cos(angle + 0.68)), 8);
                    const fan2 = Math.pow(Math.max(0, Math.cos(angle - (Math.PI - 0.68))), 8);
                    const grooveRipple = 0.74 + 0.26 * Math.sin(r * 210);
                    const edgeFade = Math.sin(((r - 0.31) / 0.675) * Math.PI);
                    const intensity = (fan1 * 0.95 + fan2 * 0.85) * grooveRipple * edgeFade;
                    img.data[idx] = 242;
                    img.data[idx + 1] = 194;
                    img.data[idx + 2] = 112;
                    img.data[idx + 3] = Math.min(96, Math.round(intensity * 105));
                }
            }
            ctx.putImageData(img, 0, 0);
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        return tex;
    }, []);

    useEffect(() => () => { texture?.dispose(); }, [texture]);
    if (!texture) return null;

    return (
        <mesh position={position} rotation={[-Math.PI / 2 + DECK_TILT_RAD, 0, 0]} raycast={() => null}>
            <planeGeometry args={[0.228, 0.228]} />
            <meshBasicMaterial
                map={texture}
                transparent
                depthWrite={false}
                blending={THREE.AdditiveBlending}
                toneMapped={false}
            />
        </mesh>
    );
}

const PITCH_HALF_TRAVEL = 0.031;
const PAD_PRESS_TRAVEL = 0.0072;
const INTERACTIVE_NODE_SET = new Set<string>([
    'Knob_Level',
    'Knob_Filter',
    'Knob_Resonance',
    'Knob_Delay',
    'Knob_Reverb',
    'Knob_Room',
    'Pad_Drums',
    'Pad_Bass',
    'Pad_Melody',
    'Pad_Voice',
    'Pad_FX',
    'Pitch_Fader',
    'Tonearm',
    'Center_Weight',
    'Vinyl_Record',
    'Platter',
]);
const KNOB_META: Array<{
    key: WorkstationKnobKey;
    nodeName:
        | 'Knob_Level'
        | 'Knob_Filter'
        | 'Knob_Resonance'
        | 'Knob_Delay'
        | 'Knob_Reverb'
        | 'Knob_Room';
    label: string;
    knobThreeXYZ: [number, number, number];
    ledThreeXYZ: [number, number, number];
    labelThreeXYZ: [number, number, number];
    formatValue: (v: number) => string;
}> = [
    { key: 'level', nodeName: 'Knob_Level', label: 'LEVEL', knobThreeXYZ: [-0.28872, 0.10602, 0.01182], ledThreeXYZ: [-0.22472, 0.10917, 0.01982], labelThreeXYZ: [-0.22472, 0.11221, 0.00182], formatValue: (v) => `${Math.round(knobToLevelGain(v) * 100)}%` },
    { key: 'filter', nodeName: 'Knob_Filter', label: 'FILTER', knobThreeXYZ: [-0.28035, 0.09514, 0.07613], ledThreeXYZ: [-0.21635, 0.09829, 0.08413], labelThreeXYZ: [-0.21635, 0.10133, 0.06613], formatValue: (v) => `${knobToFilterHz(v)} Hz` },
    { key: 'resonance', nodeName: 'Knob_Resonance', label: 'RESONANCE', knobThreeXYZ: [-0.27948, 0.08498, 0.1362], ledThreeXYZ: [-0.21548, 0.08813, 0.1442], labelThreeXYZ: [-0.21548, 0.09117, 0.1262], formatValue: (v) => `Q ${(0.7 + v * 15.3).toFixed(1)}` },
    { key: 'delay', nodeName: 'Knob_Delay', label: 'DELAY', knobThreeXYZ: [0.25048, 0.10875, -0.00432], ledThreeXYZ: [0.30648, 0.1119, 0.00368], labelThreeXYZ: [0.30648, 0.11494, -0.01432], formatValue: (v) => `${Math.round(v * 100)}%` },
    { key: 'reverb', nodeName: 'Knob_Reverb', label: 'REVERB', knobThreeXYZ: [0.25048, 0.09644, 0.06845], ledThreeXYZ: [0.30648, 0.09959, 0.07645], labelThreeXYZ: [0.30648, 0.10263, 0.05845], formatValue: (v) => `${Math.round(v * 100)}%` },
    { key: 'room', nodeName: 'Knob_Room', label: 'ROOM', knobThreeXYZ: [0.25281, 0.08504, 0.13586], ledThreeXYZ: [0.30881, 0.08819, 0.14386], labelThreeXYZ: [0.30881, 0.09123, 0.12586], formatValue: (v) => `${Math.round(v * 100)}%` },
];

const PAD_META: Array<{
    stem: InstrumentType;
    nodeName: 'Pad_Drums' | 'Pad_Bass' | 'Pad_Melody' | 'Pad_Voice' | 'Pad_FX';
    label: string;
    accent: 'emerald' | 'amber';
    threeXYZ: [number, number, number];
    decalThreeXYZ: [number, number, number];
}> = [
    { stem: 'drums', nodeName: 'Pad_Drums', label: 'DRUMS', accent: 'emerald', threeXYZ: [-0.22718, 0.06857, 0.22735], decalThreeXYZ: [-0.22718, 0.07714, 0.2288] },
    { stem: 'bass', nodeName: 'Pad_Bass', label: 'BASS', accent: 'amber', threeXYZ: [-0.11178, 0.06857, 0.22735], decalThreeXYZ: [-0.11178, 0.07714, 0.2288] },
    { stem: 'melody', nodeName: 'Pad_Melody', label: 'MELODY', accent: 'emerald', threeXYZ: [0.00337, 0.06857, 0.22735], decalThreeXYZ: [0.00337, 0.07714, 0.2288] },
    { stem: 'voice', nodeName: 'Pad_Voice', label: 'VOICE', accent: 'amber', threeXYZ: [0.11661, 0.06857, 0.22735], decalThreeXYZ: [0.11661, 0.07714, 0.2288] },
    { stem: 'fx', nodeName: 'Pad_FX', label: 'FX', accent: 'emerald', threeXYZ: [0.23227, 0.06857, 0.22735], decalThreeXYZ: [0.23227, 0.07714, 0.2288] },
];

const TONEARM_REST_Y = 0.0;
const TONEARM_OUTER_GROOVE_Y = -0.42;
const TONEARM_INNER_GROOVE_Y = -0.56;

declare global {
    interface Window {
        __strudelWorkstation3D?: {
            ready: boolean;
            staticCamera: boolean;
            nodeCount: number;
            platterAngleRad: number;
            tonearmAngleRad: number;
            oledCornersPx: ReadonlyArray<readonly [number, number]>;
            pitchOffsetZ: number;
            knobAnglesRad: Record<WorkstationKnobKey, number>;
            padTravelY: Record<InstrumentType, number>;
            padCentersPx: Partial<Record<InstrumentType, readonly [number, number]>>;
        };
    }
}

export interface OledCss3dTransform {
    planeTransform: string;
}

export interface HardwareHudStatus {
    label: string;
    value: string;
}

export interface ProjectedControlPoint {
    leftPct: number;
    topPct: number;
}

export interface ProjectedHardwareControls {
    pads: Record<InstrumentType, ProjectedControlPoint>;
    knobs: Record<WorkstationKnobKey, ProjectedControlPoint>;
    pitch: ProjectedControlPoint;
}

interface TurntableRig3DProps {
    onOledTransform: (transform: OledCss3dTransform) => void;
    onHardwareProjection?: (controls: ProjectedHardwareControls) => void;
    onHudChange?: (hud: HardwareHudStatus | null) => void;
    pressPadRef?: React.MutableRefObject<((stem: InstrumentType) => void) | null>;
    reducedMotion: boolean;
}

export function TurntableRig3D({
    onOledTransform,
    onHardwareProjection,
    onHudChange,
    pressPadRef,
    reducedMotion,
}: TurntableRig3DProps) {
    const { root, nodes, padLedMaterials, strobeMaterials } = useStrudelTurntableGLTF();

    const knobs = useWorkstationStore((s) => s.knobs);
    const stemMuted = useWorkstationStore((s) => s.stemMuted);
    const stemSolo = useWorkstationStore((s) => s.stemSolo);
    const setKnob = useWorkstationStore((s) => s.setKnob);
    const setPitchRatio = useWorkstationStore((s) => s.setPitchRatio);
    const launchStem = useWorkstationStore((s) => s.launchStem);
    const toggleStemSolo = useWorkstationStore((s) => s.toggleStemSolo);
    const play = useWorkstationStore((s) => s.play);
    const stop = useWorkstationStore((s) => s.stop);

    const oledFace = useMemo(() => readOledFace(nodes.OLED_Display), [nodes.OLED_Display]);
    const oledOccluders = useMemo(
        () => [nodes.OLED_Frame, nodes.Chassis].filter((node): node is THREE.Object3D => !!node),
        [nodes.OLED_Frame, nodes.Chassis],
    );
    const oledProjection = useRef({ key: '', transform: '', corners: [] as Array<readonly [number, number]> });
    const padProjection = useRef(new THREE.Vector3());
    const padCentersPx = useRef<Partial<Record<InstrumentType, readonly [number, number]>>>({});
    const padDecalRefs = useRef<Record<InstrumentType, THREE.Group | null>>({
        drums: null,
        bass: null,
        melody: null,
        voice: null,
        fx: null,
    });
    const rigHandlesRef = useRef({ nodes, padLedMaterials, strobeMaterials });
    useEffect(() => {
        rigHandlesRef.current = { nodes, padLedMaterials, strobeMaterials };
    }, [nodes, padLedMaterials, strobeMaterials]);

    const spinVelocityRef = useRef(0);
    const platterAngleRef = useRef(0);
    const tonearmAngleRef = useRef(TONEARM_REST_Y);
    const tonearmLiftRef = useRef(0);
    const grooveDriftRef = useRef(0);
    const beatTimeRef = useRef(0);

    const basePositions = useMemo(() => {
        const pads: Partial<Record<InstrumentType, [number, number]>> = {};
        for (const pad of PAD_META) {
            const pNode = nodes[pad.nodeName];
            pads[pad.stem] = pNode ? [pNode.position.y, pNode.position.z] : [pad.threeXYZ[1], pad.threeXYZ[2]];
        }
        return {
            pitchBaseY: nodes.Pitch_Fader?.position.y ?? 0.095,
            pitchBaseZ: nodes.Pitch_Fader?.position.z ?? 0.097,
            padBaseYZ: pads,
            vinylSheenPos: [-0.02926, 0.12542, 0.04744] as [number, number, number],
        };
    }, [nodes]);

    const padPressSpringRef = useRef<Record<InstrumentType, number>>({
        drums: 0,
        bass: 0,
        melody: 0,
        voice: 0,
        fx: 0,
    });

    useEffect(() => {
        if (!pressPadRef) return;
        pressPadRef.current = (stem: InstrumentType) => {
            padPressSpringRef.current[stem] = 1.0;
        };
        return () => {
            pressPadRef.current = null;
        };
    }, [pressPadRef]);

    const dragRef = useRef<
        | { kind: 'knob'; key: WorkstationKnobKey; label: string; format: (v: number) => string; startY: number; startValue: number }
        | { kind: 'pitch'; startY: number; startRatio: number }
        | { kind: 'vinyl'; startY: number; startX: number; basePitch: number; moved: boolean }
        | null
    >(null);

    const setCursor = (cursor: string) => {
        if (typeof document !== 'undefined') document.body.style.cursor = cursor;
    };

    useEffect(() => {
        const onMove = (event: PointerEvent) => {
            const drag = dragRef.current;
            if (!drag) return;
            const dy = drag.startY - event.clientY;
            if (drag.kind === 'knob') {
                const sensitivity = event.shiftKey ? 0.0012 : 0.0052;
                const next = Math.max(0, Math.min(1, drag.startValue + dy * sensitivity));
                setKnob(drag.key, next);
                onHudChange?.({ label: drag.label, value: drag.format(next) });
            } else if (drag.kind === 'pitch') {
                const sensitivity = event.shiftKey ? 0.00025 : 0.00095;
                const next = Math.max(-0.08, Math.min(0.08, drag.startRatio + dy * sensitivity));
                setPitchRatio(next);
                const snapped = Math.abs(next) < 0.004 ? 0 : next;
                onHudChange?.({
                    label: 'PITCH',
                    value: `${snapped >= 0 ? '+' : ''}${(snapped * 100).toFixed(1)}%`,
                });
            } else if (drag.kind === 'vinyl') {
                const dx = event.clientX - drag.startX;
                if (Math.hypot(dx, dy) > 4) drag.moved = true;
                platterAngleRef.current -= (dy * 0.022 + dx * 0.014);
                const bend = Math.max(-0.08, Math.min(0.08, drag.basePitch + dy * 0.0008));
                setPitchRatio(bend);
                onHudChange?.({
                    label: 'VINYL NUDGE',
                    value: `${bend >= 0 ? '+' : ''}${(bend * 100).toFixed(1)}%`,
                });
            }
        };
        const onUp = (event: PointerEvent) => {
            const drag = dragRef.current;
            if (!drag) return;
            if (drag.kind === 'vinyl') {
                setPitchRatio(drag.basePitch);
                if (!drag.moved && event.type === 'pointerup') {
                    const st = useWorkstationStore.getState();
                    if (st.isPlaying || st.isCueing) stop();
                    else play();
                }
            }
            dragRef.current = null;
            onHudChange?.(null);
            setCursor('auto');
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        return () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            setCursor('auto');
        };
    }, [onHudChange, play, setKnob, setPitchRatio, stop]);

    const findInteractiveNode = useCallback((object: THREE.Object3D | null): string | null => {
        let cur: THREE.Object3D | null = object;
        while (cur) {
            if (INTERACTIVE_NODE_SET.has(cur.name)) {
                return cur.name;
            }
            cur = cur.parent;
        }
        return null;
    }, []);

    const handlePointerDown = useCallback(
        (event: ThreeEvent<PointerEvent>) => {
            const hit = findInteractiveNode(event.object);
            if (!hit) return;
            event.stopPropagation();

            const state = useWorkstationStore.getState();

            if (hit.startsWith('Pad_')) {
                const padMeta = PAD_META.find((p) => p.nodeName === hit);
                if (!padMeta) return;
                padPressSpringRef.current[padMeta.stem] = 1.0;
                if (event.shiftKey || event.button === 2) {
                    const willSolo = !state.stemSolo[padMeta.stem];
                    toggleStemSolo(padMeta.stem);
                    onHudChange?.({ label: padMeta.label, value: willSolo ? 'SOLOED ●' : 'UNSOLOED' });
                } else {
                    void launchStem(padMeta.stem);
                    const muted = useWorkstationStore.getState().stemMuted[padMeta.stem];
                    onHudChange?.({ label: padMeta.label, value: padMeta.stem === 'voice' ? 'VOICE' : muted ? 'MUTED' : 'LAUNCH' });
                }
                setTimeout(() => {
                    if (!dragRef.current) onHudChange?.(null);
                }, 850);
                return;
            }

            if (hit === 'Tonearm' || hit === 'Center_Weight') {
                if (state.isPlaying || state.isCueing) {
                    stop();
                    onHudChange?.({ label: hit === 'Tonearm' ? 'TONEARM' : 'SPINDLE', value: 'STOPPED ■' });
                } else {
                    play();
                    onHudChange?.({ label: hit === 'Tonearm' ? 'TONEARM' : 'SPINDLE', value: 'NEEDLE DROPPED ▶' });
                }
                setTimeout(() => {
                    if (!dragRef.current) onHudChange?.(null);
                }, 900);
                return;
            }

            if (hit === 'Vinyl_Record' || hit === 'Platter') {
                if (state.isCueing) {
                    stop();
                    onHudChange?.(null);
                    return;
                }
                dragRef.current = {
                    kind: 'vinyl',
                    startY: event.clientY,
                    startX: event.clientX,
                    basePitch: state.pitchRatio,
                    moved: false,
                };
                onHudChange?.({
                    label: 'VINYL 180G',
                    value: state.isPlaying ? 'DRAG TO NUDGE / CLICK STOP' : 'CLICK TO SPIN ▶',
                });
                setCursor('grabbing');
                return;
            }

            if (hit.startsWith('Knob_')) {
                const knobMeta = KNOB_META.find((k) => k.nodeName === hit);
                if (!knobMeta) return;
                const val = state.knobs[knobMeta.key];
                dragRef.current = {
                    kind: 'knob',
                    key: knobMeta.key,
                    label: knobMeta.label,
                    format: knobMeta.formatValue,
                    startY: event.clientY,
                    startValue: val,
                };
                onHudChange?.({ label: knobMeta.label, value: knobMeta.formatValue(val) });
                setCursor('ns-resize');
                return;
            }

            if (hit === 'Pitch_Fader') {
                dragRef.current = {
                    kind: 'pitch',
                    startY: event.clientY,
                    startRatio: state.pitchRatio,
                };
                onHudChange?.({
                    label: 'PITCH',
                    value: `${state.pitchRatio >= 0 ? '+' : ''}${(state.pitchRatio * 100).toFixed(1)}%`,
                });
                setCursor('ns-resize');
            }
        },
        [findInteractiveNode, launchStem, onHudChange, play, stop, toggleStemSolo],
    );

    const handleWheel = useCallback(
        (event: ThreeEvent<WheelEvent>) => {
            const hit = findInteractiveNode(event.object);
            if (!hit || hit.startsWith('Pad_')) return;
            event.stopPropagation();
            const state = useWorkstationStore.getState();
            const dir = event.deltaY < 0 ? 1 : -1;
            if (hit.startsWith('Knob_')) {
                const knobMeta = KNOB_META.find((k) => k.nodeName === hit);
                if (!knobMeta) return;
                const next = Math.max(0, Math.min(1, state.knobs[knobMeta.key] + dir * 0.03));
                setKnob(knobMeta.key, next);
                onHudChange?.({ label: knobMeta.label, value: knobMeta.formatValue(next) });
            } else if (hit === 'Pitch_Fader') {
                const next = Math.max(-0.08, Math.min(0.08, state.pitchRatio + dir * 0.005));
                setPitchRatio(next);
                onHudChange?.({ label: 'PITCH', value: `${next >= 0 ? '+' : ''}${(next * 100).toFixed(1)}%` });
            }
        },
        [findInteractiveNode, onHudChange, setKnob, setPitchRatio],
    );

    const handleDoubleClick = useCallback(
        (event: ThreeEvent<MouseEvent>) => {
            const hit = findInteractiveNode(event.object);
            if (!hit) return;
            event.stopPropagation();

            if (hit.startsWith('Knob_')) {
                const knobMeta = KNOB_META.find((k) => k.nodeName === hit);
                if (knobMeta) {
                    const def = DEFAULT_WORKSTATION_KNOBS[knobMeta.key];
                    setKnob(knobMeta.key, def);
                    onHudChange?.({ label: knobMeta.label, value: knobMeta.formatValue(def) });
                }
            } else if (hit === 'Pitch_Fader') {
                setPitchRatio(0);
                onHudChange?.({ label: 'PITCH', value: '+0.0%' });
            }
        },
        [findInteractiveNode, onHudChange, setKnob, setPitchRatio],
    );

    const handlePointerOver = useCallback(
        (event: ThreeEvent<PointerEvent>) => {
            if (dragRef.current) return;
            const hit = findInteractiveNode(event.object);
            if (!hit) return;
            event.stopPropagation();
            const state = useWorkstationStore.getState();
            if (hit.startsWith('Pad_')) {
                setCursor('pointer');
                const p = PAD_META.find((m) => m.nodeName === hit);
                if (p) {
                    const action = p.stem === 'voice' ? 'Voice recorder'
                        : state.isPlaying && hasStemPattern(state.tracks[p.stem]) && !state.stemMuted[p.stem]
                            ? 'Mute' : 'Launch';
                    onHudChange?.({ label: p.label, value: `${action} · Shift+Click Solo` });
                }
            } else if (hit.startsWith('Knob_')) {
                setCursor('ns-resize');
                const k = KNOB_META.find((m) => m.nodeName === hit);
                if (k) onHudChange?.({ label: k.label, value: `${k.formatValue(state.knobs[k.key])} · Drag / Scroll` });
            } else if (hit === 'Pitch_Fader') {
                setCursor('ns-resize');
                onHudChange?.({ label: 'PITCH', value: `${state.pitchRatio >= 0 ? '+' : ''}${(state.pitchRatio * 100).toFixed(1)}% · Drag / Dbl-Click Reset` });
            } else if (hit === 'Tonearm' || hit === 'Center_Weight') {
                setCursor('pointer');
                onHudChange?.({ label: hit === 'Tonearm' ? 'TONEARM' : 'SPINDLE', value: state.isCueing ? 'Click to Stop ■' : state.isPlaying ? 'Click to Lift Arm ■' : 'Click to Drop Needle ▶' });
            } else if (hit === 'Vinyl_Record' || hit === 'Platter') {
                setCursor(state.isCueing ? 'pointer' : 'grab');
                onHudChange?.({ label: 'VINYL 180G', value: state.isCueing ? 'Click to Stop ■' : state.isPlaying ? 'Drag to Nudge Tempo · Click Stop' : 'Click to Spin ▶' });
            }
        },
        [findInteractiveNode, onHudChange],
    );

    const handlePointerOut = useCallback(() => {
        if (!dragRef.current) {
            setCursor('auto');
            onHudChange?.(null);
        }
    }, [onHudChange]);

    useFrame(({ camera, size }, rawDelta) => {
        const delta = Math.min(rawDelta, 0.05);
        const state = useWorkstationStore.getState();
        const effBpm = effectiveWorkstationBpm(state.bpm, state.pitchRatio);
        const {
            nodes: rigNodes,
            padLedMaterials: rigPadMats,
            strobeMaterials: rigStrobeMats,
        } = rigHandlesRef.current;

        // Project the interactive DOM onto the same glass vertices as the renderer.
        if (size.width > 0 && size.height > 0) {
            const { display, pixelsToGlass } = oledFace;
            camera.updateMatrixWorld();
            display.updateWorldMatrix(true, false);
            const widthHalf = size.width * 0.5;
            const heightHalf = size.height * 0.5;
            const fov = camera.projectionMatrix.elements[5] * heightHalf;
            _oledCombinedMat
                .copy(_oledMetersToCss)
                .multiply(camera.matrixWorldInverse)
                .multiply(display.matrixWorld)
                .multiply(pixelsToGlass);
            const prefix = `translate(${widthHalf}px,${heightHalf}px) perspective(${fov}px) translateZ(${fov}px)`;
            const key = `${prefix} ${formatMatrix3d(_oledCombinedMat)}`;
            if (oledProjection.current.key !== key) {
                const crop = fitVisibleOled(oledFace, camera, oledOccluders);
                const croppedToWorld = display.matrixWorld.clone().multiply(pixelsToGlass).multiply(crop);
                const corners = [[0, 0], [OLED_HTML_WIDTH, 0], [0, OLED_HTML_HEIGHT], [OLED_HTML_WIDTH, OLED_HTML_HEIGHT]];
                oledProjection.current = {
                    key,
                    transform: `${prefix} ${formatMatrix3d(_oledCombinedMat.multiply(crop))}`,
                    corners: corners.map(([column, row]) => {
                        const { x, y } = new THREE.Vector3(column, row, 0).applyMatrix4(croppedToWorld).project(camera);
                        return [(x + 1) * widthHalf, (1 - y) * heightHalf];
                    }),
                };

                if (onHardwareProjection) {
                    const projectPoint = (node: THREE.Object3D | undefined, fallback: [number, number, number]): ProjectedControlPoint => {
                        const world = node
                            ? node.getWorldPosition(new THREE.Vector3())
                            : new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
                        const ndc = world.project(camera);
                        return {
                            leftPct: Number(((ndc.x + 1) * 50).toFixed(2)),
                            topPct: Number(((1 - ndc.y) * 50).toFixed(2)),
                        };
                    };
                    const pads = {} as Record<InstrumentType, ProjectedControlPoint>;
                    for (const pad of PAD_META) {
                        pads[pad.stem] = projectPoint(rigNodes[pad.nodeName], pad.threeXYZ);
                    }
                    const knobsProj = {} as Record<WorkstationKnobKey, ProjectedControlPoint>;
                    for (const knob of KNOB_META) {
                        knobsProj[knob.key] = projectPoint(rigNodes[knob.nodeName], knob.knobThreeXYZ);
                    }
                    const pitch = projectPoint(rigNodes.Pitch_Fader, [0.196, basePositions.pitchBaseY, basePositions.pitchBaseZ]);
                    onHardwareProjection({ pads, knobs: knobsProj, pitch });
                }
            }
            onOledTransform({ planeTransform: oledProjection.current.transform });
        }

        // 1. Direct-drive platter / vinyl / center-weight inertial spin around tilted +9.6 deg normal
        const motorRunning = state.isPlaying || state.isCueing;
        const targetOmega = motorRunning
            ? (33.33 / 60) * Math.PI * 2 * (effBpm / 120) * (reducedMotion ? 0.25 : 1)
            : 0;
        const accel = motorRunning ? 5.2 : 2.8;
        spinVelocityRef.current += (targetOmega - spinVelocityRef.current) * Math.min(1, delta * accel);
        if (Math.abs(spinVelocityRef.current) > 0.0004) {
            platterAngleRef.current -= spinVelocityRef.current * delta;
        }
        for (const spinNode of [rigNodes.Platter, rigNodes.Vinyl_Record, rigNodes.Center_Weight, rigNodes.Strobe_LED_Ring]) {
            if (spinNode) {
                spinNode.rotation.order = 'XYZ';
                spinNode.rotation.x = DECK_TILT_RAD;
                spinNode.rotation.y = platterAngleRef.current;
            }
        }

        // 2. Beat-synced strobe emerald LED ring intensity
        if (state.isPlaying) {
            beatTimeRef.current += delta * (effBpm / 60);
        }
        const beatPulse = state.isPlaying
            ? 2.1 + Math.pow(Math.max(0, 1 - (beatTimeRef.current % 1)), 2.2) * 2.3
            : 1.45;
        for (let i = 0; i < rigStrobeMats.length; i++) {
            rigStrobeMats[i].emissiveIntensity = beatPulse;
        }

        // 3. Articulated S-shaped Hunyuan Brass Tonearm cue lift & groove tracking on +9.6 deg tilted deck
        if (state.isPlaying) {
            grooveDriftRef.current = (grooveDriftRef.current + delta * 0.0045) % 1;
        } else {
            grooveDriftRef.current = Math.max(0, grooveDriftRef.current - delta * 0.5);
        }
        const targetArmY = state.isPlaying
            ? TONEARM_OUTER_GROOVE_Y + (TONEARM_INNER_GROOVE_Y - TONEARM_OUTER_GROOVE_Y) * grooveDriftRef.current
            : TONEARM_REST_Y;
        const armDiff = Math.abs(targetArmY - tonearmAngleRef.current);
        const targetLift = armDiff > 0.04 ? 0.058 : 0;
        tonearmLiftRef.current += (targetLift - tonearmLiftRef.current) * Math.min(1, delta * 9);
        tonearmAngleRef.current += (targetArmY - tonearmAngleRef.current) * Math.min(1, delta * 4.5);

        if (rigNodes.Tonearm) {
            rigNodes.Tonearm.rotation.order = 'XYZ';
            rigNodes.Tonearm.rotation.x = DECK_TILT_RAD + tonearmLiftRef.current;
            rigNodes.Tonearm.rotation.y = tonearmAngleRef.current;
        }

        // 4. 6 Rotary Encoders (-135 deg .. +135 deg around local +9.6 deg tilted axis; 0.5 points 12 o'clock)
        const knobAnglesRad: Record<WorkstationKnobKey, number> = {
            level: 0,
            filter: 0,
            resonance: 0,
            delay: 0,
            reverb: 0,
            room: 0,
        };
        for (let i = 0; i < KNOB_META.length; i++) {
            const meta = KNOB_META[i];
            const val = state.knobs[meta.key];
            const angle = Math.PI + (0.5 - val) * (270 * DEG2RAD);
            knobAnglesRad[meta.key] = angle;
            const node = rigNodes[meta.nodeName];
            if (node) {
                node.rotation.order = 'XYZ';
                node.rotation.x = DECK_TILT_RAD;
                node.rotation.y = angle;
            }
        }

        // 5. Pitch Fader smooth slide strictly along the +9.6 deg tilted deck slope
        const pitchOffsetZ = -(state.pitchRatio / 0.08) * PITCH_HALF_TRAVEL;
        if (rigNodes.Pitch_Fader) {
            rigNodes.Pitch_Fader.position.z = basePositions.pitchBaseZ + pitchOffsetZ * Math.cos(DECK_TILT_RAD);
            rigNodes.Pitch_Fader.position.y = basePositions.pitchBaseY - pitchOffsetZ * Math.sin(DECK_TILT_RAD);
        }

        // 6. 5 Mechanical Stem Pads (-4.8mm crisp key travel along +9.6 deg deck normal + real per-stem audio LED glow)
        const hasSolo = PAD_META.some((p) => state.stemSolo[p.stem]);
        const padTravelY: Record<InstrumentType, number> = {
            drums: 0,
            bass: 0,
            melody: 0,
            voice: 0,
            fx: 0,
        };
        const cosDeck = Math.cos(DECK_TILT_RAD);
        const sinDeck = Math.sin(DECK_TILT_RAD);
        for (let i = 0; i < PAD_META.length; i++) {
            const pad = PAD_META[i];
            const press = padPressSpringRef.current[pad.stem];
            const nextPress = press > 0.005 ? press * Math.exp(-delta * 13) : 0;
            padPressSpringRef.current[pad.stem] = nextPress;

            const muted = state.stemMuted[pad.stem] || (hasSolo && !state.stemSolo[pad.stem]);
            const travel = -(nextPress * PAD_PRESS_TRAVEL + (muted ? 0.0012 : 0));
            padTravelY[pad.stem] = travel;

            const [baseY, baseZ] = basePositions.padBaseYZ[pad.stem] ?? [pad.threeXYZ[1], pad.threeXYZ[2]];
            const padNode = rigNodes[pad.nodeName];
            if (padNode) {
                padNode.position.y = baseY + travel * cosDeck;
                padNode.position.z = baseZ + travel * sinDeck;
                const hit = padNode.getWorldPosition(padProjection.current).project(camera);
                padCentersPx.current[pad.stem] = [(hit.x + 1) * size.width / 2, (1 - hit.y) * size.height / 2];
            }
            const decalGrp = padDecalRefs.current[pad.stem];
            if (decalGrp) {
                decalGrp.position.y = pad.decalThreeXYZ[1] + travel * cosDeck;
                decalGrp.position.z = pad.decalThreeXYZ[2] + travel * sinDeck;
            }

            const playing = state.isPlaying && !muted && state.stemGain[pad.stem] > 0 && hasStemPattern(state.tracks[pad.stem]);
            const capturing = pad.stem === 'voice' && useHomeVoiceSession.getState().phase === 'recording';
            const measured = playing ? readStudioStemLevel(pad.stem) : null;
            const audioLift = measured
                ? Math.min(2.8, Math.pow(10, measured.rmsDbfs / 20) * 5.8)
                : 0;
            const pressFlash = nextPress * 1.8;
            const soloBoost = state.stemSolo[pad.stem] ? 0.9 : 0;
            const skirtEmissive = (playing || capturing ? 3.5 + audioLift + soloBoost : 0.12) + pressFlash;
            const capEmissive = (playing || capturing ? 0.32 + audioLift * 0.28 + soloBoost * 0.25 : 0.04) + pressFlash * 0.45;
            const mats = rigPadMats[pad.nodeName];
            if (mats) {
                for (let m = 0; m < mats.length; m++) {
                    const mat = mats[m];
                    mat.emissiveIntensity = mat.userData?.isPadCap ? capEmissive : skirtEmissive;
                    const baseColor = mat.userData?.baseColor as THREE.Color | undefined;
                    if (baseColor) {
                        if (muted) {
                            mat.color.copy(baseColor).multiplyScalar(0.32);
                        } else if (nextPress > 0.05) {
                            mat.color.copy(baseColor).multiplyScalar(1 + nextPress * 0.45);
                        } else {
                            mat.color.copy(baseColor);
                        }
                    }
                }
            }
        }

        if (typeof window !== 'undefined') {
            window.__strudelWorkstation3D = {
                ready: true,
                staticCamera: true,
                nodeCount: Object.keys(rigNodes).length,
                platterAngleRad: platterAngleRef.current,
                tonearmAngleRad: tonearmAngleRef.current,
                oledCornersPx: oledProjection.current.corners,
                pitchOffsetZ,
                knobAnglesRad,
                padTravelY,
                padCentersPx: padCentersPx.current,
            };
        }
    });

    const hasSolo = PAD_META.some((p) => stemSolo[p.stem]);

    return (
        <group
            name="StrudelAI_Interactive_Deck"
            onPointerDown={handlePointerDown}
            onWheel={handleWheel}
            onDoubleClick={handleDoubleClick}
            onPointerOver={handlePointerOver}
            onPointerOut={handlePointerOut}
        >
            {/* Modular 21-mesh Blender 4.5 Luxury Champagne Silver-Gold Hardware */}
            <primitive object={root} />

            {/* Stationary Anisotropic "Bowtie / V" Light Sheen across the 180g Vinyl Micro-Grooves */}
            <VinylAnisotropicSheen position={basePositions.vinylSheenPos} />

            {/* Embossed Warm 18k Gold Hex Emblem + StrudelAI Wordmark on Top 38.22-deg OLED Bezel */}
            <OledBezelBrandDecal
                position={[0, 0.2895, -0.2335]}
                rotation={[OLED_TILT_RAD, 0, 0]}
            />

            {/* 6 Knob Labels, Live Dynamic 270-deg Emerald Arc Rings & Real 5-Segment Hardware LED Bars (tilted +9.6 deg) */}
            {KNOB_META.map((meta) => {
                const value = knobs[meta.key];
                const litSegments = Math.max(0, Math.min(5, Math.round(value * 5)));
                const [lx, ly, lz] = meta.ledThreeXYZ;
                const [kx, ky, kz] = meta.knobThreeXYZ;
                const arcSweep = Math.max(0.04, value * Math.PI * 1.5);
                return (
                    <group key={meta.key}>
                        {/* Live dynamic 270-deg sweep arc flush on +9.6 deg sloped deck around knob base */}
                        <group position={[kx, ky + 0.0020, kz]} rotation={[DECK_TILT_RAD, 0, 0]}>
                            <mesh rotation={[-Math.PI / 2, 0, Math.PI * 1.25 - arcSweep]} raycast={() => null}>
                                <ringGeometry args={[0.0205, 0.0230, 28, 1, 0, arcSweep]} />
                                <meshBasicMaterial color="#60ea48" transparent opacity={0.86} side={THREE.DoubleSide} toneMapped={false} />
                            </mesh>
                        </group>
                        <SilkscreenLabel
                            text={meta.label}
                            position={meta.labelThreeXYZ}
                            rotation={[-Math.PI / 2 + DECK_TILT_RAD, 0, 0]}
                            width={0.072}
                            height={0.016}
                            color="#cfd8cf"
                        />
                        <group position={[lx, ly, lz]} rotation={[DECK_TILT_RAD, 0, 0]}>
                            {[0, 1, 2, 3, 4].map((seg) => {
                                const isLit = seg < litSegments;
                                const segColor = seg === 4 ? '#f3b861' : GROW.emerald;
                                const sx = -0.016 + seg * 0.008;
                                return (
                                    <mesh key={seg} position={[sx, 0, 0]}>
                                        <boxGeometry args={[0.0060, 0.0022, 0.0046]} />
                                        <meshStandardMaterial
                                            color={isLit ? segColor : '#16231c'}
                                            emissive={isLit ? segColor : '#000000'}
                                            emissiveIntensity={isLit ? 2.8 : 0}
                                            roughness={0.25}
                                        />
                                    </mesh>
                                );
                            })}
                        </group>
                    </group>
                );
            })}

            {/* PITCH Fader Etched Label */}
            <SilkscreenLabel
                text="PITCH"
                position={[0.196, 0.1072, 0.032]}
                rotation={[-Math.PI / 2 + DECK_TILT_RAD, 0, 0]}
                width={0.056}
                height={0.014}
                color="#cfd8cf"
            />

            {/* 5 Performance Pad Custom Vector Instrument Icons + Labels (move down along +9.6 deg deck normal!) */}
            {PAD_META.map((pad) => {
                const muted = stemMuted[pad.stem] || (hasSolo && !stemSolo[pad.stem]);
                return (
                    <group
                        key={pad.stem}
                        ref={(el) => {
                            padDecalRefs.current[pad.stem] = el;
                        }}
                        position={pad.decalThreeXYZ}
                    >
                        <PadIconDecal
                            stem={pad.stem}
                            label={pad.label}
                            accent={pad.accent}
                            muted={muted}
                            solo={Boolean(stemSolo[pad.stem])}
                            position={[0, 0, 0]}
                        />
                    </group>
                );
            })}
        </group>
    );
}

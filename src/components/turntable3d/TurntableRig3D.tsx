'use client';

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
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
const OLED_TILT_RAD = -36 * DEG2RAD;
export const OLED_HTML_WIDTH = 848;
export const OLED_HTML_HEIGHT = 290;
const OLED_WORLD_WIDTH = 0.624;
const OLED_WORLD_HEIGHT = 0.212;
const CSS3D_METER_SCALE = 400;

const _oledLocalPxToMeters = new THREE.Matrix4().compose(
    new THREE.Vector3(-OLED_WORLD_WIDTH * 0.5, OLED_WORLD_HEIGHT * 0.5, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(OLED_WORLD_WIDTH / OLED_HTML_WIDTH, -OLED_WORLD_HEIGHT / OLED_HTML_HEIGHT, 1),
);
const _oledMetersToCss = new THREE.Matrix4().makeScale(
    CSS3D_METER_SCALE,
    -CSS3D_METER_SCALE,
    CSS3D_METER_SCALE,
);
const _oledCombinedMat = new THREE.Matrix4();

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
    position,
}: {
    stem: InstrumentType;
    label: string;
    accent: 'emerald' | 'amber';
    muted: boolean;
    position: [number, number, number];
}) {
    const texture = useMemo(() => {
        if (typeof document === 'undefined') return null;
        const canvas = document.createElement('canvas');
        canvas.width = 384;
        canvas.height = 192;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const iconColor = muted
                ? '#6f7e73'
                : accent === 'emerald'
                  ? '#d8f8c8'
                  : '#f8e2b8';
            const textColor = muted ? '#738277' : '#f4f7f2';
            ctx.strokeStyle = iconColor;
            ctx.fillStyle = iconColor;
            ctx.lineWidth = 4.5;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            const cx = 192;
            const cy = 62;

            if (stem === 'drums') {
                // Snare drum cylinder + crossed drumsticks above
                ctx.strokeRect(cx - 26, cy - 4, 52, 24);
                ctx.beginPath();
                ctx.moveTo(cx - 26, cy + 8);
                ctx.lineTo(cx + 26, cy + 8);
                ctx.moveTo(cx - 22, cy - 22);
                ctx.lineTo(cx + 18, cy - 6);
                ctx.moveTo(cx + 22, cy - 22);
                ctx.lineTo(cx - 18, cy - 6);
                ctx.stroke();
            } else if (stem === 'bass') {
                // Angled electric bass body + neck + tuning pegs
                ctx.beginPath();
                ctx.ellipse(cx - 12, cy + 8, 16, 11, -0.55, 0, Math.PI * 2);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(cx - 1, cy - 1);
                ctx.lineTo(cx + 24, cy - 22);
                ctx.moveTo(cx + 20, cy - 25);
                ctx.lineTo(cx + 28, cy - 18);
                ctx.stroke();
            } else if (stem === 'melody') {
                // 5-bar symmetric harmonic audio waveform
                const heights = [14, 28, 42, 26, 14];
                heights.forEach((h, idx) => {
                    const bx = cx - 24 + idx * 12;
                    ctx.beginPath();
                    ctx.moveTo(bx, cy - h / 2);
                    ctx.lineTo(bx, cy + h / 2);
                    ctx.stroke();
                });
            } else if (stem === 'voice') {
                // Studio condenser microphone capsule + U-yoke + stand
                ctx.beginPath();
                ctx.roundRect(cx - 9, cy - 24, 18, 28, 9);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(cx, cy - 6, 17, 0, Math.PI);
                ctx.moveTo(cx, cy + 11);
                ctx.lineTo(cx, cy + 21);
                ctx.moveTo(cx - 11, cy + 21);
                ctx.lineTo(cx + 11, cy + 21);
                ctx.stroke();
            } else {
                // 3 vertical FX mixer faders with staggered caps
                const xs = [-18, 0, 18];
                const caps = [-8, 8, -4];
                xs.forEach((dx, i) => {
                    ctx.beginPath();
                    ctx.moveTo(cx + dx, cy - 20);
                    ctx.lineTo(cx + dx, cy + 20);
                    ctx.stroke();
                    ctx.fillRect(cx + dx - 6, cy + caps[i] - 4, 12, 8);
                });
            }

            ctx.fillStyle = textColor;
            ctx.font = '700 34px "Segoe UI", "Inter", system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, cx, 138);
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        return tex;
    }, [accent, label, muted, stem]);

    useEffect(() => () => { texture?.dispose(); }, [texture]);
    if (!texture) return null;

    return (
        <mesh position={position} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
            <planeGeometry args={[0.098, 0.054]} />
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
        <mesh position={position} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
            <planeGeometry args={[0.212, 0.212]} />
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
    ledThreeXYZ: [number, number, number];
    labelThreeXYZ: [number, number, number];
    formatValue: (v: number) => string;
}> = [
    { key: 'level', nodeName: 'Knob_Level', label: 'LEVEL', ledThreeXYZ: [-0.224, 0.0890, -0.044], labelThreeXYZ: [-0.224, 0.0886, -0.061], formatValue: (v) => `${Math.round(knobToLevelGain(v) * 100)}%` },
    { key: 'filter', nodeName: 'Knob_Filter', label: 'FILTER', ledThreeXYZ: [-0.224, 0.0890, 0.018], labelThreeXYZ: [-0.224, 0.0886, 0.001], formatValue: (v) => `${knobToFilterHz(v)} Hz` },
    { key: 'resonance', nodeName: 'Knob_Resonance', label: 'RESONANCE', ledThreeXYZ: [-0.224, 0.0890, 0.080], labelThreeXYZ: [-0.224, 0.0886, 0.063], formatValue: (v) => `Q ${(0.7 + v * 15.3).toFixed(1)}` },
    { key: 'delay', nodeName: 'Knob_Delay', label: 'DELAY', ledThreeXYZ: [0.290, 0.0890, -0.044], labelThreeXYZ: [0.290, 0.0886, -0.061], formatValue: (v) => `${Math.round(v * 100)}%` },
    { key: 'reverb', nodeName: 'Knob_Reverb', label: 'REVERB', ledThreeXYZ: [0.290, 0.0890, 0.018], labelThreeXYZ: [0.290, 0.0886, 0.001], formatValue: (v) => `${Math.round(v * 100)}%` },
    { key: 'room', nodeName: 'Knob_Room', label: 'ROOM', ledThreeXYZ: [0.290, 0.0890, 0.080], labelThreeXYZ: [0.290, 0.0886, 0.063], formatValue: (v) => `${Math.round(v * 100)}%` },
];

const PAD_META: Array<{
    stem: InstrumentType;
    nodeName: 'Pad_Drums' | 'Pad_Bass' | 'Pad_Melody' | 'Pad_Voice' | 'Pad_FX';
    label: string;
    accent: 'emerald' | 'amber';
    threeXYZ: [number, number, number];
}> = [
    { stem: 'drums', nodeName: 'Pad_Drums', label: 'DRUMS', accent: 'emerald', threeXYZ: [-0.256, 0.086, 0.158] },
    { stem: 'bass', nodeName: 'Pad_Bass', label: 'BASS', accent: 'amber', threeXYZ: [-0.128, 0.086, 0.158] },
    { stem: 'melody', nodeName: 'Pad_Melody', label: 'MELODY', accent: 'emerald', threeXYZ: [0.0, 0.086, 0.158] },
    { stem: 'voice', nodeName: 'Pad_Voice', label: 'VOICE', accent: 'amber', threeXYZ: [0.128, 0.086, 0.158] },
    { stem: 'fx', nodeName: 'Pad_FX', label: 'FX', accent: 'emerald', threeXYZ: [0.256, 0.086, 0.158] },
];

const PITCH_HALF_TRAVEL = 0.031;
const PAD_PRESS_TRAVEL = 0.0036;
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
            pitchOffsetZ: number;
            knobAnglesRad: Record<WorkstationKnobKey, number>;
            padTravelY: Record<InstrumentType, number>;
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

interface TurntableRig3DProps {
    onOledTransform: (transform: OledCss3dTransform) => void;
    onHudChange?: (hud: HardwareHudStatus | null) => void;
    reducedMotion: boolean;
}

export function TurntableRig3D({
    onOledTransform,
    onHudChange,
    reducedMotion,
}: TurntableRig3DProps) {
    const { root, nodes, padLedMaterials, strobeMaterials } = useStrudelTurntableGLTF();

    const knobs = useWorkstationStore((s) => s.knobs);
    const stemMuted = useWorkstationStore((s) => s.stemMuted);
    const stemSolo = useWorkstationStore((s) => s.stemSolo);
    const setKnob = useWorkstationStore((s) => s.setKnob);
    const setPitchRatio = useWorkstationStore((s) => s.setPitchRatio);
    const toggleStemMute = useWorkstationStore((s) => s.toggleStemMute);

    const oledAnchorRef = useRef<THREE.Group>(null);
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
        const pads: Partial<Record<InstrumentType, number>> = {};
        for (const pad of PAD_META) {
            pads[pad.stem] = nodes[pad.nodeName]?.position.y ?? 0.079;
        }
        return {
            pitchBaseZ: nodes.Pitch_Fader?.position.z ?? 0.054,
            padBaseY: pads,
            vinylSheenPos: nodes.Vinyl_Record
                ? ([
                      nodes.Vinyl_Record.position.x,
                      nodes.Vinyl_Record.position.y + 0.0041,
                      nodes.Vinyl_Record.position.z,
                  ] as [number, number, number])
                : ([-0.016, 0.0991, 0.014] as [number, number, number]),
            oledCenter: nodes.OLED_Display
                ? ([
                      nodes.OLED_Display.position.x,
                      nodes.OLED_Display.position.y + 0.0012,
                      nodes.OLED_Display.position.z + 0.0026,
                  ] as [number, number, number])
                : ([0, 0.1892, -0.1394] as [number, number, number]),
        };
    }, [nodes]);

    const padPressSpringRef = useRef<Record<InstrumentType, number>>({
        drums: 0,
        bass: 0,
        melody: 0,
        voice: 0,
        fx: 0,
    });

    const dragRef = useRef<
        | { kind: 'knob'; key: WorkstationKnobKey; label: string; format: (v: number) => string; startY: number; startValue: number }
        | { kind: 'pitch'; startY: number; startRatio: number }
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
            } else {
                const sensitivity = event.shiftKey ? 0.00025 : 0.00095;
                const next = Math.max(-0.08, Math.min(0.08, drag.startRatio + dy * sensitivity));
                setPitchRatio(next);
                const snapped = Math.abs(next) < 0.004 ? 0 : next;
                onHudChange?.({
                    label: 'PITCH',
                    value: `${snapped >= 0 ? '+' : ''}${(snapped * 100).toFixed(1)}%`,
                });
            }
        };
        const onUp = () => {
            if (!dragRef.current) return;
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
    }, [onHudChange, setKnob, setPitchRatio]);

    const findInteractiveNode = useCallback((object: THREE.Object3D | null): string | null => {
        let cur: THREE.Object3D | null = object;
        while (cur) {
            if (
                cur.name.startsWith('Knob_') ||
                cur.name.startsWith('Pad_') ||
                cur.name === 'Pitch_Fader'
            ) {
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
                const willMute = !state.stemMuted[padMeta.stem];
                toggleStemMute(padMeta.stem);
                onHudChange?.({ label: padMeta.label, value: willMute ? 'MUTED' : 'ACTIVE' });
                setTimeout(() => {
                    if (!dragRef.current) onHudChange?.(null);
                }, 700);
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
        [findInteractiveNode, onHudChange, toggleStemMute],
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
            setCursor(hit.startsWith('Pad_') ? 'pointer' : 'ns-resize');
        },
        [findInteractiveNode],
    );

    const handlePointerOut = useCallback(() => {
        if (!dragRef.current) setCursor('auto');
    }, []);

    useFrame(({ camera, size }, rawDelta) => {
        const delta = Math.min(rawDelta, 0.05);
        const state = useWorkstationStore.getState();
        const effBpm = effectiveWorkstationBpm(state.bpm, state.pitchRatio);
        const {
            nodes: rigNodes,
            padLedMaterials: rigPadMats,
            strobeMaterials: rigStrobeMats,
        } = rigHandlesRef.current;

        // 0. Exact single-matrix CSS3D projection of main-tree React 19 <TurntableOledScreen /> onto OLED_Display
        const anchor = oledAnchorRef.current;
        if (anchor && size.width > 0 && size.height > 0) {
            camera.updateMatrixWorld();
            anchor.updateWorldMatrix(true, false);
            const widthHalf = size.width * 0.5;
            const heightHalf = size.height * 0.5;
            const fov = camera.projectionMatrix.elements[5] * heightHalf;
            _oledCombinedMat
                .copy(_oledMetersToCss)
                .multiply(camera.matrixWorldInverse)
                .multiply(anchor.matrixWorld)
                .multiply(_oledLocalPxToMeters);
            onOledTransform({
                planeTransform: `translate(${widthHalf}px,${heightHalf}px) perspective(${fov}px) translateZ(${fov}px) ${formatMatrix3d(_oledCombinedMat)}`,
            });
        }

        // 1. Direct-drive platter / vinyl / center-weight inertial spin
        const targetOmega = state.isPlaying
            ? (33.33 / 60) * Math.PI * 2 * (effBpm / 120) * (reducedMotion ? 0.25 : 1)
            : 0;
        const accel = state.isPlaying ? 5.2 : 2.8;
        spinVelocityRef.current += (targetOmega - spinVelocityRef.current) * Math.min(1, delta * accel);
        if (Math.abs(spinVelocityRef.current) > 0.0004) {
            platterAngleRef.current -= spinVelocityRef.current * delta;
        }
        if (rigNodes.Platter) rigNodes.Platter.rotation.y = platterAngleRef.current;
        if (rigNodes.Vinyl_Record) rigNodes.Vinyl_Record.rotation.y = platterAngleRef.current;
        if (rigNodes.Center_Weight) rigNodes.Center_Weight.rotation.y = platterAngleRef.current;
        if (rigNodes.Strobe_LED_Ring) rigNodes.Strobe_LED_Ring.rotation.y = platterAngleRef.current;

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

        // 3. Articulated S-shaped Champagne Silver-Gold Tonearm cue lift & groove tracking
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
            rigNodes.Tonearm.rotation.y = tonearmAngleRef.current;
            rigNodes.Tonearm.rotation.x = tonearmLiftRef.current;
        }

        // 4. 6 Rotary Encoders (-135 deg .. +135 deg around local Y; 0.5 points 12 o'clock)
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
            if (node) node.rotation.y = angle;
        }

        // 5. Pitch Fader smooth Z-axis slide
        const pitchOffsetZ = -(state.pitchRatio / 0.08) * PITCH_HALF_TRAVEL;
        if (rigNodes.Pitch_Fader) {
            rigNodes.Pitch_Fader.position.z = basePositions.pitchBaseZ + pitchOffsetZ;
        }

        // 6. 5 Mechanical Stem Pads (-3.6mm crisp key travel + synced icon decal + real per-stem audio LED glow)
        const hasSolo = PAD_META.some((p) => state.stemSolo[p.stem]);
        const padTravelY: Record<InstrumentType, number> = {
            drums: 0,
            bass: 0,
            melody: 0,
            voice: 0,
            fx: 0,
        };
        for (let i = 0; i < PAD_META.length; i++) {
            const pad = PAD_META[i];
            const press = padPressSpringRef.current[pad.stem];
            const nextPress = press > 0.005 ? press * Math.exp(-delta * 13) : 0;
            padPressSpringRef.current[pad.stem] = nextPress;

            const muted = state.stemMuted[pad.stem] || (hasSolo && !state.stemSolo[pad.stem]);
            const travel = -(nextPress * PAD_PRESS_TRAVEL + (muted ? 0.0012 : 0));
            padTravelY[pad.stem] = travel;

            const baseY = basePositions.padBaseY[pad.stem] ?? 0.086;
            const padNode = rigNodes[pad.nodeName];
            if (padNode) {
                padNode.position.y = baseY + travel;
            }
            const decalGrp = padDecalRefs.current[pad.stem];
            if (decalGrp) {
                decalGrp.position.y = baseY + 0.0166 + travel;
            }

            const measured = state.isPlaying && !muted ? readStudioStemLevel(pad.stem) : null;
            const audioLift = measured
                ? Math.min(2.8, Math.pow(10, measured.rmsDbfs / 20) * 5.6)
                : 0;
            const pressFlash = nextPress * 1.4;
            const targetEmissive = muted ? 0.14 : (state.isPlaying ? 2.4 + audioLift + pressFlash : 2.15 + pressFlash);
            const mats = rigPadMats[pad.nodeName];
            if (mats) {
                for (let m = 0; m < mats.length; m++) {
                    mats[m].emissiveIntensity = targetEmissive;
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
                pitchOffsetZ,
                knobAnglesRad,
                padTravelY,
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

            {/* 3D Anchor locked flush to OLED_Display plane for live CSS3D HTML projection */}
            <group
                ref={oledAnchorRef}
                name="OLED_CSS3D_Anchor"
                position={basePositions.oledCenter}
                rotation={[OLED_TILT_RAD, 0, 0]}
            />

            {/* Embossed Warm 18k Gold Hex Emblem + StrudelAI Wordmark on Top 36-deg OLED Bezel */}
            <OledBezelBrandDecal
                position={[0, 0.2806, -0.2238]}
                rotation={[OLED_TILT_RAD, 0, 0]}
            />

            {/* 6 Knob Labels & Real 5-Segment Hardware LED Bars */}
            {KNOB_META.map((meta) => {
                const value = knobs[meta.key];
                const litSegments = Math.max(0, Math.min(5, Math.round(value * 5)));
                const [lx, ly, lz] = meta.ledThreeXYZ;
                return (
                    <group key={meta.key}>
                        <SilkscreenLabel
                            text={meta.label}
                            position={meta.labelThreeXYZ}
                            rotation={[-Math.PI / 2, 0, 0]}
                            width={0.072}
                            height={0.016}
                            color="#cfd8cf"
                        />
                        {[0, 1, 2, 3, 4].map((seg) => {
                            const isLit = seg < litSegments;
                            const segColor = seg === 4 ? '#f3b861' : GROW.emerald;
                            const sx = lx - 0.016 + seg * 0.008;
                            return (
                                <mesh key={seg} position={[sx, ly, lz]}>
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
                );
            })}

            {/* PITCH Fader Etched Label */}
            <SilkscreenLabel
                text="PITCH"
                position={[0.164, 0.0886, -0.002]}
                rotation={[-Math.PI / 2, 0, 0]}
                width={0.056}
                height={0.014}
                color="#cfd8cf"
            />

            {/* 5 Performance Pad Custom Vector Instrument Icons + Labels (move down with key travel!) */}
            {PAD_META.map((pad) => {
                const muted = stemMuted[pad.stem] || (hasSolo && !stemSolo[pad.stem]);
                return (
                    <group
                        key={pad.stem}
                        ref={(el) => {
                            padDecalRefs.current[pad.stem] = el;
                        }}
                        position={[pad.threeXYZ[0], pad.threeXYZ[1] + 0.0166, pad.threeXYZ[2]]}
                    >
                        <PadIconDecal
                            stem={pad.stem}
                            label={pad.label}
                            accent={pad.accent}
                            muted={muted}
                            position={[0, 0, 0]}
                        />
                    </group>
                );
            })}
        </group>
    );
}

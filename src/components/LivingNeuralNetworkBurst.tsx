'use client';

import { useMemo, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import {
    AdditiveBlending, Color, DynamicDrawUsage, OrthographicCamera, Vector3,
    type Points, type ShaderMaterial,
} from 'three';
import {
    NETWORK_BURST_COOLDOWN_MS,
    NETWORK_BURST_DURATION_MS,
    NETWORK_BURST_MAX_SPARKS,
    SPECIMEN_NUCLEUS,
    readNetworkBurst,
} from '@/lib/ssnn/networkBurst';
import type { SpecimenAnchors, SsnnTelemetryFrame } from '@/lib/ssnn/networkTelemetry';

const TRAIL_POINTS = 4;
const POINT_CAPACITY = 1 + NETWORK_BURST_MAX_SPARKS * TRAIL_POINTS;
const NUCLEUS = new Vector3(...SPECIMEN_NUCLEUS);

const vertexShader = /* glsl */ `
    attribute vec3 pulseStyle;
    varying vec2 vStyle;
    uniform float pixelScale;

    void main() {
        vStyle = pulseStyle.yz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        gl_PointSize = clamp(pulseStyle.x * pixelScale, 1., 200.);
    }
`;

const fragmentShader = /* glsl */ `
    varying vec2 vStyle;
    uniform vec3 amber;
    uniform vec3 spark;

    void main() {
        float r = length(gl_PointCoord * 2. - vec2(1.));
        if (r > 1.) discard;
        float glow = pow(max(0., 1. - r), 2.);
        float pin = 1. - smoothstep(.08, .35, r);
        float alpha = mix(glow, glow * .55 + pin * .45, vStyle.y) * vStyle.x;
        gl_FragColor = vec4(mix(amber, spark, vStyle.y * pin), alpha);
        #include <colorspace_fragment>
    }
`;

type Props = {
    telemetry: RefObject<SsnnTelemetryFrame | null>;
    anchors: SpecimenAnchors;
};

export default function LivingNeuralNetworkBurst({ telemetry, anchors }: Props) {
    const points = useRef<Points>(null);
    const material = useRef<ShaderMaterial>(null);
    const lastFrame = useRef<SsnnTelemetryFrame | null>(null);
    const lastBurstAt = useRef(-Infinity);
    const burst = useRef<ReturnType<typeof readNetworkBurst>>(null);
    const data = useMemo(() => ({
        position: new Float32Array(POINT_CAPACITY * 3),
        style: new Float32Array(POINT_CAPACITY * 3),
        view: new Vector3(),
        uniforms: {
            pixelScale: { value: 1 },
            amber: { value: new Color('#ffad36') },
            spark: { value: new Color('#fff1bf') },
        },
    }), []);

    useFrame(({ camera, gl, invalidate }) => {
        const cloud = points.current;
        const frame = telemetry.current;
        if (!cloud || !material.current || !(camera instanceof OrthographicCamera)) return;
        if (document.hidden || !frame) {
            lastFrame.current = null;
            burst.current = null;
            cloud.visible = false;
            return;
        }

        const now = performance.now();
        if (lastFrame.current !== frame) {
            lastFrame.current = frame;
            if (now - lastBurstAt.current >= NETWORK_BURST_COOLDOWN_MS) {
                const next = readNetworkBurst(frame);
                if (next) {
                    burst.current = next;
                    lastBurstAt.current = now;
                }
            }
        }

        const age = (now - lastBurstAt.current) / NETWORK_BURST_DURATION_MS;
        const event = burst.current;
        cloud.visible = Boolean(event && age < 1);
        if (!event || age >= 1) return;

        // The nucleus sits inside the mesh. Offset its soft halo toward the camera
        // so it reads over the front surface while the sparks still respect depth.
        camera.getWorldDirection(data.view).multiplyScalar(-0.034).add(NUCLEUS);
        const { geometry } = cloud;
        const positions = geometry.getAttribute('position');
        const styles = geometry.getAttribute('pulseStyle');
        positions.setXYZ(0, data.view.x, data.view.y, data.view.z);
        const pulse = Math.sin(Math.min(age * 8, Math.PI / 2)) * (1 - age) ** 2;
        styles.setXYZ(0, 0.07 + age * 0.026, pulse * (0.32 + event.energy * 0.48), 0);

        const sparks = event.neurons.length;
        for (let spark = 0; spark < sparks; spark++) {
            const index = event.neurons[spark];
            const anchor = anchors.points[index];
            const spread = 0.19 + (index % 7) * 0.023;
            const drift = ((index % 11) - 5) * 0.0018;
            for (let tail = 0; tail < TRAIL_POINTS; tail++) {
                const life = Math.max(0, age - tail * 0.064);
                const point = 1 + spark * TRAIL_POINTS + tail;
                const separation = life * (2 - life) * spread;
                positions.setXYZ(point,
                    anchor[0] + (anchor[0] - NUCLEUS.x) * separation,
                    anchor[1] + 0.068 * life - 0.047 * life ** 2,
                    anchor[2] + drift * life + 0.006,
                );
                styles.setXYZ(point,
                    (0.0055 - tail * 0.00065) * (1 - age * 0.38),
                    (1 - age) * (0.83 - tail * 0.17) * (0.7 + event.energy * 0.3),
                    tail === 0 ? 1 : 0.12,
                );
            }
        }

        geometry.setDrawRange(0, 1 + sparks * TRAIL_POINTS);
        positions.needsUpdate = true;
        styles.needsUpdate = true;
        material.current.uniforms.pixelScale.value = camera.zoom * gl.getPixelRatio();
        invalidate();
    });

    return (
        <points ref={points} visible={false} frustumCulled={false}>
            <bufferGeometry>
                <bufferAttribute attach="attributes-position" args={[data.position, 3]} usage={DynamicDrawUsage} />
                <bufferAttribute attach="attributes-pulseStyle" args={[data.style, 3]} usage={DynamicDrawUsage} />
            </bufferGeometry>
            <shaderMaterial
                ref={material}
                uniforms={data.uniforms}
                vertexShader={vertexShader}
                fragmentShader={fragmentShader}
                blending={AdditiveBlending}
                transparent
                depthWrite={false}
                toneMapped={false}
            />
        </points>
    );
}

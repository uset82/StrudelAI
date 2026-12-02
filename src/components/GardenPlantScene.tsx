'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GardenBotanicalGLB } from './GardenBotanicalGLB';
import {
    GARDEN_SEED_SIZE, getGardenPlantSkeleton, projectGardenPoint, twigProgress, visibleTwigPoints,
    type GardenPlantSkeleton, type GardenPoint3, type GardenTwig,
} from '@/lib/synplant/plantGeometry';

type SceneProps = {
    seedKey: string;
    radii: readonly number[];
    selectedBranch: number;
    sounding?: boolean;
    hoverBranch?: number | null;
};

type Color = [number, number, number];
type Scene = SceneProps & { skeleton: GardenPlantSkeleton; flex: number };
type Mesh = { vertices: number[]; triangles: number[] };
type Renderer = { paint: (scene: Scene, pixels: number) => void; dispose: () => void };

const floorY = 0.27; // Orthographic camera elevation, shared with projectGardenPoint.
const mixed = (a: Color, b: Color, t: number): Color => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const wood: Color = [0.29, 0.38, 0.16];
const green: Color = [0.46, 0.74, 0.26];
const tip: Color = [0.70, 0.81, 0.34];

// The rear wall and front dielectric surface are lit separately, with the plant between
// them. Fixed camera/light means both hemispheres can be rasterized once per pixel size.
// Sampling in sphere-normal space curves the reflected studio lights around the bulb.
let chamberCache: { size: number; rear: ImageData; front: ImageData } | null = null;
function paintChamber(rear: HTMLCanvasElement, front: HTMLCanvasElement, size: number) {
    if (rear.width === size && rear.dataset.painted) return;
    const back = rear.getContext('2d'), glass = front.getContext('2d');
    if (!back || !glass) return;
    rear.width = front.width = rear.height = front.height = size;
    if (!chamberCache || chamberCache.size !== size) {
        const ground = back.createImageData(size, size), reflections = glass.createImageData(size, size);
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
            const nx = (2 * x + 1) / size - 1, ny = (2 * y + 1) / size - 1;
            const rr = nx * nx + ny * ny;
            if (rr >= 1) continue;
            const nz = Math.sqrt(1 - rr);
            const r = Math.sqrt(rr), i = (y * size + x) * 4;
            // Light scattered through a smoke-tinted rear bowl, with a contact shadow at the seed.
            const rearLight = Math.max(0, nx * .38 + ny * .64 + nz * .64);
            const contact = Math.exp(-((nx - .024) ** 2 * 70 + (ny - .055) ** 2 * 180));
            const light = 7 + 15 * rearLight * nz + 4 * ny - 8 * contact;
            ground.data[i] = light * .86;
            ground.data[i + 1] = light * 1.22 + 2;
            ground.data[i + 2] = light * 1.13 + 1;
            ground.data[i + 3] = 255;
            const fresnel = (1 - nz) ** 2.15;
            const glint = Math.exp(-(((r - .969) / .009) ** 2));
            const rimLight = Math.max(0, -.72 * nx - .69 * ny);
            // Upper left softbox and an opposing narrow reflected strip. Let the center transmit.
            const u = .78 * nx - .62 * ny, v = .62 * nx + .78 * ny;
            const upper = Math.exp(-(((v + .74 + u*u*.45) / .133) ** 2 + ((u + .15) / .38) ** 4));
            const lower = Math.exp(-(((v - .81 + u*u*.30) / .026) ** 2 + ((u - .13) / .36) ** 4));
            const transmission = .014 + .18 * fresnel + .19 * upper + .09 * lower + glint * (.055 + .27 * rimLight);
            reflections.data[i] = 182 + 25 * rimLight;
            reflections.data[i + 1] = 200 + 16 * rimLight;
            reflections.data[i + 2] = 190 + 20 * rimLight;
            reflections.data[i + 3] = Math.round(255 * transmission);
        }
        chamberCache = { size, rear: ground, front: reflections };
    }
    back.putImageData(chamberCache.rear, 0, 0);
    glass.putImageData(chamberCache.front, 0, 0);
    rear.dataset.painted = 'true';
}

function twigColor(twig: GardenTwig, scene: Scene, fraction: number): Color {
    let color = mixed(mixed(wood, green, Math.min(1, 0.21 + twig.order * 0.22 + twig.hue * 0.36)),
        tip, (0.12 + 0.43 * twig.hue) * fraction);
    if (twig.branch === scene.selectedBranch) color = mixed(color, [0.67, 0.65, 0.27], 0.24);
    if (twig.branch === scene.hoverBranch) color = mixed(color, [0.82, 0.83, 0.53], 0.39);
    if (scene.sounding && twig.branch === scene.selectedBranch) color = mixed(color, [0.66, 0.85, 0.33], 0.52);
    return color;
}

function unit(x: number, y: number, z: number) {
    const l = Math.hypot(x, y, z) || 1;
    return { x: x / l, y: y / l, z: z / l };
}

function vertex(mesh: Mesh, p: GardenPoint3, n: GardenPoint3, tint: Color) {
    mesh.vertices.push(p.x, p.y, p.z, n.x, n.y, n.z, ...tint);
}

function connectRings(mesh: Mesh, start: number, sides: number) {
    for (let j = 0; j < sides; j++) {
        const a = start + j;
        const b = start + (j + 1) % sides;
        mesh.triangles.push(a, b, a + sides, b, b + sides, a + sides);
    }
}

function tubeRadius(twig: GardenTwig, fraction: number) {
    // Taper with growth so a newly extending segment ends in a fine growing point.
    return twig.width * (0.19 + 0.81 * Math.pow(1 - Math.min(1, fraction), 0.72));
}

function addTube(mesh: Mesh, twig: GardenTwig, growth: number, scene: Scene, sides: number) {
    const points = visibleTwigPoints(twig, growth);
    if (points.length < 2) return;
    const start = mesh.vertices.length / 9;
    const grownSegments = twigProgress(twig, growth) * (twig.points.length - 1);
    for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const fraction = Math.min(1, i / grownSegments);
        const a = points[Math.max(0, i - 1)];
        const b = points[Math.min(points.length - 1, i + 1)];
        const tangent = unit(b.x - a.x, b.y - a.y, b.z - a.z);
        const u = unit(-tangent.y, tangent.x, 0);
        const v = { x: -tangent.z * u.y, y: tangent.z * u.x, z: tangent.x * u.y - tangent.y * u.x };
        const radius = tubeRadius(twig, fraction);
        const tint = twigColor(twig, scene, fraction);
        for (let j = 0; j < sides; j++) {
            const t = 2 * Math.PI * j / sides;
            const c = Math.cos(t), s = Math.sin(t);
            const n = { x: u.x * c + v.x * s, y: u.y * c + v.y * s, z: u.z * c + v.z * s };
            vertex(mesh, { x: p.x + n.x * radius, y: p.y + n.y * radius, z: p.z + n.z * radius }, n, tint);
        }
        if (i > 0) connectRings(mesh, start + (i - 1) * sides, sides);
    }
}

function addSeed(mesh: Mesh) {
    const sides = 32, stacks = 20;
    const start = mesh.vertices.length / 9;
    const zCenter = 6;
    for (let i = 0; i <= stacks; i++) {
        const latitude = (i / stacks - 0.5) * Math.PI;
        const cos = Math.cos(latitude);
        for (let j = 0; j < sides; j++) {
            const longitude = Math.PI * 2 * j / sides;
            const n = { x: cos * Math.cos(longitude), y: cos * Math.sin(longitude), z: Math.sin(latitude) };
            // Narrow ridges converge like the ribs of a dry seed coat.
            const ridge = Math.sin(longitude * 11 + latitude * 3.4) * 0.55
                + Math.sin(longitude * 17 - latitude * 6.1) * 0.21;
            const radius = GARDEN_SEED_SIZE + ridge * cos * 0.19;
            const tint = mixed([0.32, 0.19, 0.11], [0.58, 0.39, 0.22], 0.44 + ridge * 0.32);
            vertex(mesh, { x: radius * n.x, y: zCenter * floorY + radius * n.y * 0.95, z: zCenter + radius * n.z * 0.85 }, n, tint);
        }
        if (i > 0) connectRings(mesh, start + (i - 1) * sides, sides);
    }
}

const vertexSource = `
precision mediump float;
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec3 aTint;
uniform float uShadow;
uniform float uFlex;
varying vec3 vNormal;
varying vec3 vTint;
void main() {
    vec2 projected = vec2(aPosition.x, aPosition.y - aPosition.z * 0.27);
    vec2 offset = vec2(-projected.y, projected.x) * uFlex * smoothstep(5., 32., length(projected)) * 0.038;
    vec2 shadow = aPosition.xy + vec2(0.13, 0.04) * aPosition.z;
    vec2 pixel = mix(projected, shadow, uShadow) + offset;
    gl_Position = vec4(pixel.x * 0.01, -pixel.y * 0.01, -aPosition.z * 0.022, 1.);
    vNormal = aNormal;
    vTint = aTint;
}`;

const fragmentSource = `
precision mediump float;
varying vec3 vNormal;
varying vec3 vTint;
uniform float uShadow;
void main() {
    vec3 n = normalize(vNormal);
    vec3 light = normalize(vec3(-0.48, -0.60, 0.72));
    float diffuse = max(dot(n,light), 0.0);
    float sheen = pow(max(dot(n,normalize(light + vec3(0.,-0.25,1.))),0.), 14.);
    vec3 color = vTint * (0.53 + 0.65 * diffuse) + vec3(0.13,0.13,0.08) * sheen;
    gl_FragColor = mix(vec4(color,1.), vec4(0.025,0.037,0.020,0.24), uShadow);
}`;

function webGlRenderer(canvas: HTMLCanvasElement): Renderer | null {
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true, depth: true, premultipliedAlpha: false, powerPreference: 'low-power' });
    if (!gl) return null;
    const program = gl.createProgram();
    if (!program) return null;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
        const shader = gl.createShader(type);
        if (!shader) { gl.deleteProgram(program); return null; }
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        const valid = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
        if (valid) gl.attachShader(program, shader);
        gl.deleteShader(shader);
        if (!valid) { gl.deleteProgram(program); return null; }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return null; }
    gl.useProgram(program);
    const attributes = ['aPosition', 'aNormal', 'aTint'].map(name => gl.getAttribLocation(program, name));
    attributes.forEach(location => gl.enableVertexAttribArray(location));
    const buffers = Array.from({ length: 13 }, () => ({
        vertices: gl.createBuffer(), triangles: gl.createBuffer(), count: 0, key: '',
    }));
    function release() {
        for (const item of buffers) {
            gl!.deleteBuffer(item.vertices); gl!.deleteBuffer(item.triangles);
        }
        gl!.deleteProgram(program);
    }
    if (buffers.some(item => !item.vertices || !item.triangles)) { release(); return null; }
    const shadow = gl.getUniformLocation(program, 'uShadow');
    const flex = gl.getUniformLocation(program, 'uFlex');
    gl.enable(gl.DEPTH_TEST);
    return {
        paint(scene, pixels) {
            if (gl.isContextLost()) return;
            const sides = pixels < 600 ? 5 : 7;
            // A drag only rebuilds the changing branch. The seed, the note ring
            // and all eleven neighboring branches are stationary.
            for (let b = 0; b < buffers.length; b++) {
                const item = buffers[b];
                const key = b === 12 ? 'seed' : [scene.seedKey, scene.radii[b] ?? 0, sides, scene.selectedBranch === b,
                    scene.hoverBranch === b, scene.sounding && scene.selectedBranch === b].join('/');
                if (item.key === key) continue;
                const mesh: Mesh = { vertices: [], triangles: [] };
                if (b === 12) addSeed(mesh);
                else for (const twig of scene.skeleton[b]) addTube(mesh, twig, scene.radii[b] ?? 0, scene, sides);
                gl.bindBuffer(gl.ARRAY_BUFFER, item.vertices);
                gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.vertices), gl.DYNAMIC_DRAW);
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.triangles);
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.triangles), gl.DYNAMIC_DRAW);
                item.count = mesh.triangles.length; item.key = key;
            }
            if (canvas.width !== pixels || canvas.height !== pixels) { canvas.width = pixels; canvas.height = pixels; }
            gl.viewport(0, 0, pixels, pixels);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            for (const pass of [1, 0]) {
                if (!pass) gl.clear(gl.DEPTH_BUFFER_BIT);
                gl.uniform1f(shadow, pass);
                for (let b = 0; b < buffers.length; b++) {
                    const item = buffers[b];
                    gl.uniform1f(flex, b === scene.hoverBranch ? scene.flex : 0);
                    gl.bindBuffer(gl.ARRAY_BUFFER, item.vertices);
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.triangles);
                    attributes.forEach((location, i) => gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 36, i * 12));
                    gl.drawElements(gl.TRIANGLES, item.count, gl.UNSIGNED_SHORT, 0);
                }
            }
        },
        dispose: release,
    };
}

type FlatSegment = { a: GardenPoint3; b: GardenPoint3; width: number; tint: Color };

function flexPoint(p: GardenPoint3, amount: number): GardenPoint3 {
    if (!amount) return p;
    const q = projectGardenPoint(p);
    const t = Math.max(0, Math.min(1, (Math.hypot(q.x, q.y) - 5) / 27));
    const bend = amount * t * t * (3 - 2 * t) * .038;
    return { x: p.x - q.y * bend, y: p.y + q.x * bend, z: p.z };
}

/** Draw the same projected 3D limbs when WebGL is unavailable or its context is lost. */
function canvasRenderer(canvas: HTMLCanvasElement): Renderer | null {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return {
        paint(scene, pixels) {
            if (canvas.width !== pixels || canvas.height !== pixels) { canvas.width = pixels; canvas.height = pixels; }
            ctx.setTransform(pixels / 200, 0, 0, pixels / 200, pixels / 2, pixels / 2);
            ctx.clearRect(-100, -100, 200, 200);
            const segments: FlatSegment[] = [];
            for (const branch of scene.skeleton) for (const twig of branch) {
                const growth = scene.radii[twig.branch] ?? 0;
                const points = visibleTwigPoints(twig, growth);
                const end = twigProgress(twig, growth) * (twig.points.length - 1);
                for (let i = 1; i < points.length; i++) {
                    const t = Math.min(1, (i - 0.5) / end);
                    const amount = twig.branch === scene.hoverBranch ? scene.flex : 0;
                    segments.push({ a: flexPoint(points[i - 1], amount), b: flexPoint(points[i], amount),
                        width: tubeRadius(twig, t) * 2, tint: twigColor(twig, scene, t) });
                }
            }
            segments.sort((a, b) => (a.a.z + a.b.z) - (b.a.z + b.b.z));
            ctx.lineCap = 'round';
            for (const shadow of [true, false]) {
                for (const { a, b, width, tint } of segments) {
                    const aa = shadow ? { x: a.x + a.z * 0.13, y: a.y + a.z * 0.04 } : projectGardenPoint(a);
                    const bb = shadow ? { x: b.x + b.z * 0.13, y: b.y + b.z * 0.04 } : projectGardenPoint(b);
                    const shade = 0.83 + 0.15 * Math.cos(Math.atan2(bb.y - aa.y, bb.x - aa.x) + 0.8);
                    ctx.strokeStyle = shadow ? 'rgba(5,9,4,.23)' : 'rgb(' + tint.map(v => Math.round(v * 255 * shade)).join(',') + ')';
                    ctx.lineWidth = width;
                    ctx.beginPath(); ctx.moveTo(aa.x, aa.y); ctx.lineTo(bb.x, bb.y); ctx.stroke();
                }
            }
            const seed = ctx.createRadialGradient(-2.1, -2.5, 0.4, 0, 0, GARDEN_SEED_SIZE);
            seed.addColorStop(0, '#b58758'); seed.addColorStop(0.48, '#8d623d'); seed.addColorStop(1, '#402c1c');
            ctx.fillStyle = seed;
            ctx.beginPath(); ctx.ellipse(0, 0, GARDEN_SEED_SIZE, GARDEN_SEED_SIZE * 0.95, -0.34, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = 'rgba(62,40,23,.35)'; ctx.lineWidth = 0.26;
            for (let i = -2; i <= 2; i++) {
                ctx.beginPath(); ctx.moveTo(i * 0.53, -5.8);
                ctx.bezierCurveTo(i * 1.25 - 1, -3, i * 2.3, 2.1, i * 0.7 + 0.3, 5.4); ctx.stroke();
            }
        },
        dispose() {},
    };
}

const surfaceStyle = { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' } as const;
const lensStyle = { position: 'absolute', inset: '16%', width: '68%', height: '68%', borderRadius: '50%', pointerEvents: 'none' } as const;

export function GardenPlantScene({ seedKey, radii, selectedBranch, sounding, hoverBranch }: SceneProps) {
    const host = useRef<HTMLDivElement>(null);
    const primary = useRef<HTMLCanvasElement>(null), fallback = useRef<HTMLCanvasElement>(null);
    const rearLayer = useRef<HTMLCanvasElement>(null), frontLayer = useRef<HTMLCanvasElement>(null);
    const schedule = useRef<(() => void) | null>(null);
    const [modelReady, setModelReady] = useState(false);
    const [webglAvailable, setWebglAvailable] = useState(false);
    const [botanicalStatus, setBotanicalStatus] = useState('checking');
    const onModelReady = useCallback(() => {
        setModelReady(true);
        if (host.current) {
            host.current.dataset.renderer = 'webgl';
            host.current.dataset.botanicalModel = 'loaded';
        }
        setBotanicalStatus('loaded');
    }, []);
    const onModelFailure = useCallback(() => {
        setModelReady(false);
        if (host.current) {
            host.current.dataset.renderer = 'canvas2d';
            delete host.current.dataset.botanicalModel;
        }
        setBotanicalStatus('failed');
    }, []);
    useEffect(() => {
        // The full instrument owns WebGL when the stage is present. Its first frame
        // replaces this inexpensive canvas, including on a slow network.
        const frame = requestAnimationFrame(() => {
            if (host.current?.parentElement?.closest('.garden-bulb-frame')?.querySelector('[data-garden-3d-stage]')) {
                setBotanicalStatus('fallback');
                return;
            }
            const probe = document.createElement('canvas');
            let context: WebGLRenderingContext | WebGL2RenderingContext | null = null;
            try { context = probe.getContext('webgl2') ?? probe.getContext('webgl'); }
            catch { context = null; }
            setWebglAvailable(Boolean(context));
            setBotanicalStatus(context ? 'loading' : 'unavailable');
            context?.getExtension('WEBGL_lose_context')?.loseContext();
        });
        return () => cancelAnimationFrame(frame);
    }, []);
    const skeleton = useMemo(() => getGardenPlantSkeleton(seedKey), [seedKey]);
    const scene = useRef<Scene>({ seedKey, radii, selectedBranch, sounding, hoverBranch, skeleton, flex: 0 });
    const motionStart = useRef(0);
    useEffect(() => {
        if (scene.current.hoverBranch !== hoverBranch) motionStart.current = performance.now();
        scene.current = { seedKey, radii, selectedBranch, sounding, hoverBranch, skeleton, flex: 0 };
        schedule.current?.();
    }, [seedKey, radii, selectedBranch, sounding, hoverBranch, skeleton]);

    useEffect(() => {
        const element = host.current, gpu = primary.current, cpu = fallback.current;
        const rear = rearLayer.current, front = frontLayer.current;
        if (!element || !gpu || !cpu || !rear || !front) return;
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
        let renderer: Renderer | null = null;
        let pending = 0;
        const draw = () => {
            pending = 0;
            const cssSize = element.getBoundingClientRect().width;
            if (cssSize > 0) {
                // Subpixel twigs benefit from modest supersampling on a 1× display.
                const density = Math.min(2, Math.max(1.5, window.devicePixelRatio || 1));
                const pixels = Math.max(1, Math.round(cssSize * density));
                paintChamber(rear, front, Math.min(420, Math.round(pixels * .68)));
                const current = scene.current;
                const age = (performance.now() - motionStart.current) / 1000;
                const moving = current.hoverBranch != null && !reduced.matches && !document.hidden && (age < .65 || current.sounding);
                const envelope = Math.exp(-5 * age) + (current.sounding ? .17 : 0);
                current.flex = moving ? Math.sin(age * 24) * envelope : 0;
                renderer?.paint(current, pixels);
                if (moving) queue();
            }
        };
        const queue = () => { if (!pending) pending = window.requestAnimationFrame(draw); };
        function choose(preferGpu: boolean) {
            renderer?.dispose();
            renderer = preferGpu ? webGlRenderer(gpu!) : null;
            const isGpu = !!renderer;
            if (!renderer) renderer = canvasRenderer(cpu!);
            gpu!.hidden = !isGpu; cpu!.hidden = isGpu;
            element!.dataset.renderer = isGpu ? 'webgl' : 'canvas2d';
            queue();
        }
        function lost(event: Event) { event.preventDefault(); choose(false); }
        const restored = () => choose(true);
        gpu.addEventListener('webglcontextlost', lost);
        gpu.addEventListener('webglcontextrestored', restored);
        schedule.current = queue;
        const resize = new ResizeObserver(queue);
        resize.observe(element);
        reduced.addEventListener('change', queue);
        document.addEventListener('visibilitychange', queue);
        // Keep the legacy raster as a genuine fallback. The Blender GLB owns the
        // primary WebGL layer, avoiding a second context for the same instrument.
        choose(false);
        return () => {
            resize.disconnect(); schedule.current = null;
            reduced.removeEventListener('change', queue);
            document.removeEventListener('visibilitychange', queue);
            gpu.removeEventListener('webglcontextlost', lost); gpu.removeEventListener('webglcontextrestored', restored);
            window.cancelAnimationFrame(pending); renderer?.dispose();
        };
    }, []);

    return <div ref={host} data-garden-plant-scene="" data-botanical-status={botanicalStatus} aria-hidden="true" style={surfaceStyle}>
        <canvas ref={rearLayer} data-chamber-wall="" style={{ ...lensStyle, zIndex: 0, display: modelReady ? 'none' : undefined }}/>
        <canvas ref={primary} style={{ ...surfaceStyle, zIndex: 1, display: modelReady ? 'none' : undefined }}/>
        <canvas ref={fallback} hidden style={{ ...surfaceStyle, display: modelReady ? 'none' : undefined }}/>
        {webglAvailable && <GardenBotanicalGLB radii={radii} selectedBranch={selectedBranch} hoverBranch={hoverBranch}
            onReady={onModelReady} onFailure={onModelFailure}/>}
        <canvas ref={frontLayer} data-chamber-glass="" style={{ ...lensStyle, zIndex: 3, display: modelReady ? 'none' : undefined }}/>
    </div>;
}

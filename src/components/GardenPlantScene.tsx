'use client';

import { useEffect, useMemo, useRef } from 'react';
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
type Scene = SceneProps & { skeleton: GardenPlantSkeleton };
type Mesh = { vertices: number[]; triangles: number[] };
type Renderer = { paint: (scene: Scene, pixels: number) => void; dispose: () => void };

const floorY = 0.27; // Orthographic camera elevation, shared with projectGardenPoint.
const mixed = (a: Color, b: Color, t: number): Color => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const wood: Color = [0.29, 0.38, 0.16];
const green: Color = [0.46, 0.74, 0.26];
const tip: Color = [0.70, 0.81, 0.34];

function twigColor(twig: GardenTwig, scene: Scene, fraction: number): Color {
    let color = mixed(mixed(wood, green, Math.min(1, 0.21 + twig.order * 0.22 + twig.hue * 0.36)),
        tip, (0.12 + 0.43 * twig.hue) * fraction);
    if (twig.branch === scene.selectedBranch || twig.branch === scene.hoverBranch) {
        color = mixed(color, [0.67, 0.65, 0.27], scene.sounding && twig.branch === scene.selectedBranch ? 0.16 : 0.24);
    }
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
varying vec3 vNormal;
varying vec3 vTint;
void main() {
    vec2 projected = vec2(aPosition.x, aPosition.y - aPosition.z * 0.27);
    vec2 shadow = aPosition.xy + vec2(0.13, 0.04) * aPosition.z;
    vec2 pixel = mix(projected, shadow, uShadow);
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
                for (const item of buffers) {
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
                    segments.push({ a: points[i - 1], b: points[i], width: tubeRadius(twig, t) * 2, tint: twigColor(twig, scene, t) });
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

export function GardenPlantScene({ seedKey, radii, selectedBranch, sounding, hoverBranch }: SceneProps) {
    const host = useRef<HTMLDivElement>(null);
    const primary = useRef<HTMLCanvasElement>(null), fallback = useRef<HTMLCanvasElement>(null);
    const schedule = useRef<(() => void) | null>(null);
    const skeleton = useMemo(() => getGardenPlantSkeleton(seedKey), [seedKey]);
    const scene = useRef<Scene>({ seedKey, radii, selectedBranch, sounding, hoverBranch, skeleton });
    useEffect(() => {
        scene.current = { seedKey, radii, selectedBranch, sounding, hoverBranch, skeleton };
        schedule.current?.();
    }, [seedKey, radii, selectedBranch, sounding, hoverBranch, skeleton]);

    useEffect(() => {
        const element = host.current, gpu = primary.current, cpu = fallback.current;
        if (!element || !gpu || !cpu) return;
        let renderer: Renderer | null = null;
        let pending = 0;
        const draw = () => {
            pending = 0;
            const cssSize = element.getBoundingClientRect().width;
            if (cssSize > 0) {
                // Subpixel twigs benefit from modest supersampling on a 1× display.
                const density = Math.min(2, Math.max(1.5, window.devicePixelRatio || 1));
                renderer?.paint(scene.current, Math.max(1, Math.round(cssSize * density)));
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
        choose(true);
        return () => {
            resize.disconnect(); schedule.current = null;
            gpu.removeEventListener('webglcontextlost', lost); gpu.removeEventListener('webglcontextrestored', restored);
            window.cancelAnimationFrame(pending); renderer?.dispose();
        };
    }, []);

    return <div ref={host} data-garden-plant-scene="" aria-hidden="true" style={{ ...surfaceStyle, clipPath: 'circle(34% at 50% 50%)' }}>
        <div style={{ position: 'absolute', inset: '16%', borderRadius: '50%', background:
            'radial-gradient(ellipse 18% 8% at 28% 14%, #82908934, transparent 100%), radial-gradient(ellipse 35% 18% at 72% 83%, #45514520, transparent), radial-gradient(circle at 44% 41%, #232b25 0%, #18201c 50%, #101715 81%, #080d0d 96%, #39423b 100%)',
            boxShadow: 'inset 0 1px 4px #040a08, inset 0 -2px 3px #4b55483b' }}/>
        <canvas ref={primary} style={surfaceStyle}/>
        <canvas ref={fallback} hidden style={surfaceStyle}/>
    </div>;
}

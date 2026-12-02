import { CanvasTexture, ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { seededRandom } from '@/lib/synplant/botanical/leafLayout';

/**
 * Procedural, deterministic canvas textures for the Garden instrument. They load nothing from the
 * network and spawn no workers. Client-only, because they need `document`.
 */

function canvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const element = document.createElement('canvas');
    element.width = width;
    element.height = height;
    const context = element.getContext('2d');
    if (!context) throw new Error('2D canvas unavailable');
    return [element, context];
}

function finish(texture: CanvasTexture, color: boolean): CanvasTexture {
    texture.colorSpace = color ? SRGBColorSpace : NoColorSpace;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return texture;
}

/**
 * Spun-metal roughness stripes along v. On lathe geometry (u around, v along the profile) these read
 * as the concentric turning marks of CNC-spun brass.
 */
export function createSpunMetalTexture(seed = 'brass', size = 512): CanvasTexture {
    const [element, context] = canvas(8, size);
    const random = seededRandom(seed);
    for (let y = 0; y < size; y++) {
        const base = 150 + random() * 60 + Math.sin(y * 0.9) * 10;
        const g = Math.max(0, Math.min(255, Math.round(base)));
        context.fillStyle = `rgb(${g},${g},${g})`;
        context.fillRect(0, y, 8, 1);
    }
    const texture = new CanvasTexture(element);
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
    return finish(texture, false);
}

/** Planar satin finish for a turned brass cap, whose UV origin is the rotation axis. */
export function createBrushedCapTexture(size = 128): CanvasTexture {
    const [element, context] = canvas(size, size);
    const image = context.createImageData(size, size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const dx = (x + 0.5) / size * 2 - 1;
            const dy = (y + 0.5) / size * 2 - 1;
            const radius = Math.hypot(dx, dy);
            const angle = Math.atan2(dy, dx) + Math.PI / 4;
            const fan = Math.pow(0.5 + 0.5 * Math.cos(angle * 2), 5) * Math.min(1, radius * 6);
            const grain = Math.sin(radius * 142 + Math.sin(radius * 73) * 0.6);
            const luminance = Math.min(255, Math.round(195 - (dx + dy) * 13 + fan * 45 + grain * 7));
            const offset = (y * size + x) * 4;
            image.data[offset] = luminance;
            image.data[offset + 1] = luminance;
            image.data[offset + 2] = luminance;
            image.data[offset + 3] = 255;
        }
    }
    context.putImageData(image, 0, 0);
    return finish(new CanvasTexture(element), true);
}

/** Tangent-space normal map of vertical knurl ridges (u around the skirt). */
export function createKnurlNormalTexture(ridges = 48, width = 512, height = 32): CanvasTexture {
    const [element, context] = canvas(width, height);
    const image = context.createImageData(width, height);
    for (let x = 0; x < width; x++) {
        const phase = (x / width) * ridges * Math.PI * 2;
        const nx = Math.sin(phase) * 0.75;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx));
        for (let y = 0; y < height; y++) {
            const i = (y * width + x) * 4;
            image.data[i] = Math.round((nx * 0.5 + 0.5) * 255);
            image.data[i + 1] = 128;
            image.data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
            image.data[i + 3] = 255;
        }
    }
    context.putImageData(image, 0, 0);
    const texture = new CanvasTexture(element);
    texture.wrapS = RepeatWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    return finish(texture, false);
}

/**
 * Leaf albedo: u runs along the blade (0 base → 1 tip) and v across it. The deep green base gives
 * way to fresher tips, with a bright midrib, curved lateral veins and a lighter margin. Instance
 * colour multiplies it for per-leaf variation.
 */
export function createLeafTexture(seed = 'leaf', width = 256, height = 128): CanvasTexture {
    const [element, context] = canvas(width, height);
    const random = seededRandom(seed);
    const body = context.createLinearGradient(0, 0, width, 0);
    body.addColorStop(0, '#3f7a26');
    body.addColorStop(0.45, '#63ad3b');
    body.addColorStop(1, '#8fd055');
    context.fillStyle = body;
    context.fillRect(0, 0, width, height);
    // Soft margin highlight (lighter edge, like back-lit leaf rims).
    const margin = context.createLinearGradient(0, 0, 0, height);
    margin.addColorStop(0, 'rgba(198, 236, 140, 0.55)');
    margin.addColorStop(0.18, 'rgba(198, 236, 140, 0)');
    margin.addColorStop(0.82, 'rgba(198, 236, 140, 0)');
    margin.addColorStop(1, 'rgba(198, 236, 140, 0.55)');
    context.fillStyle = margin;
    context.fillRect(0, 0, width, height);
    // Midrib
    context.strokeStyle = 'rgba(214, 240, 160, 0.9)';
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(0, height / 2);
    context.lineTo(width, height / 2);
    context.stroke();
    // Lateral veins
    context.lineWidth = 1.4;
    for (let k = 1; k < 9; k++) {
        const x = (k / 9) * width * 0.95;
        const reach = 0.42 * height * (0.85 + random() * 0.2);
        context.strokeStyle = `rgba(206, 236, 150, ${0.42 + random() * 0.2})`;
        for (const side of [-1, 1]) {
            context.beginPath();
            context.moveTo(x, height / 2);
            context.quadraticCurveTo(x + width * 0.06, height / 2 + side * reach * 0.55, x + width * 0.12, height / 2 + side * reach);
            context.stroke();
        }
    }
    // Fine mottling
    for (let i = 0; i < 900; i++) {
        const value = random();
        context.fillStyle = value > 0.5 ? 'rgba(20, 50, 10, 0.06)' : 'rgba(220, 245, 170, 0.05)';
        context.fillRect(random() * width, random() * height, 2, 2);
    }
    return finish(new CanvasTexture(element), true);
}

/** Radial gradient (centre → edge) for glows, contact shadows and the chamber floor. */
export function createRadialTexture(stops: Array<[number, string]>, size = 256): CanvasTexture {
    const [element, context] = canvas(size, size);
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [offset, color] of stops) gradient.addColorStop(offset, color);
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
    const texture = new CanvasTexture(element);
    texture.wrapS = ClampToEdgeWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    return finish(texture, true);
}

export function disposeTextures(textures: Array<Texture | null | undefined>): void {
    for (const texture of textures) texture?.dispose();
}

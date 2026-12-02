import { Color, DoubleSide, MeshPhysicalMaterial, MeshStandardMaterial, type Texture } from 'three';

/**
 * Shared material factories, with values from docs/design/garden-3d/parts.json.
 *
 * Brass follows the blender-3d-workflow fix for "white jagged edges on gold in WebGL": warm satin
 * #d89d46 at roughness 0.25–0.32, a spun-metal texture and off-axis strip lights.
 */
export function createBrassMaterial(spun: Texture, options: { roughness?: number; color?: string } = {}): MeshPhysicalMaterial {
    return new MeshPhysicalMaterial({
        color: new Color(options.color ?? '#d89d46'),
        metalness: 1,
        roughness: options.roughness ?? 0.3,
        roughnessMap: spun,
        anisotropy: 0.35,
        clearcoat: 0.08,
        clearcoatRoughness: 0.35,
        envMapIntensity: 1.45,
    });
}

export function createSectorMaterials(spun: Texture) {
    const idle = new MeshPhysicalMaterial({
        color: new Color('#354424'),
        metalness: 0.45,
        roughness: 0.5,
        clearcoat: 0.12,
        clearcoatRoughness: 0.6,
        envMapIntensity: 0.75,
    });
    const hover = idle.clone();
    hover.color = new Color('#2f3f2a');
    hover.emissive = new Color('#18240f');
    hover.emissiveIntensity = 0.6;
    const selected = new MeshPhysicalMaterial({
        color: new Color('#d6a050'),
        metalness: 0.6,
        roughness: 0.36,
        roughnessMap: spun,
        clearcoat: 0.25,
        clearcoatRoughness: 0.3,
        emissive: new Color('#6a3f12'),
        emissiveIntensity: 0.24,
        envMapIntensity: 1.3,
    });
    return { idle, hover, selected };
}

export function createAnodizedMaterial(color = '#141c16', roughness = 0.5): MeshPhysicalMaterial {
    return new MeshPhysicalMaterial({ color: new Color(color), metalness: 0.4, roughness, clearcoat: 0.2, clearcoatRoughness: 0.6 });
}

export function createKnurlMaterial(normal: Texture): MeshStandardMaterial {
    return new MeshStandardMaterial({
        color: new Color('#1a1a0c'),
        metalness: 0.35,
        roughness: 0.5,
        normalMap: normal,
        envMapIntensity: 0.8,
    });
}

export function createLeafMaterial(map: Texture): MeshStandardMaterial {
    return new MeshStandardMaterial({
        map,
        side: DoubleSide,
        roughness: 0.52,
        metalness: 0,
        // Faint self-illumination stands in for leaf translucency against the glowing chamber.
        emissive: new Color('#1d3d0f'),
        emissiveIntensity: 0.55,
    });
}

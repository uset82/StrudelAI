import { FORBIDDEN_COLD_HEXES, GROW, GROW_RIM, isForbiddenColdHex } from './growThemeTokens';

/**
 * Garden 3D design tokens (owned by Claude; consumed by every lane).
 *
 * They extend the Grow palette (`GROW`) with the reference's forest/brass/chlorophyll system.
 * `src/styles/garden3d-tokens.css` mirrors these values as `--g3d-*` CSS variables, and the living
 * sheet `docs/design/garden-3d/design-system.html` links that CSS. Zero cold blue anywhere.
 */
export const GARDEN3D = {
    // Ground → raised: matte forest surfaces. Hierarchy comes from material, not hue.
    subsoil: '#0c130f', // recessed wells, inputs, the instrument chamber floor
    loam: '#101814', // app background
    canopy: '#18231d', // panels (browser, chat, cards)
    moss: '#1d2922', // cards inside panels, segmented tracks
    lichen: '#223029', // raised controls, hover fills
    bark: '#2b3a30', // hairline borders on raised controls
    seam: '#35483e', // 1 px seams (same as GROW.border)
    // Brass and amber are touchable hardware and commit actions.
    brass: GROW.brass, // #e6a652
    amber: GROW.amber, // #f6b765
    brassDeep: '#b9823d',
    brassShadow: '#6b4a1f',
    // Chlorophyll is alive: sounding, growing, meters, the active tab.
    chlorophyll: GROW.emerald, // #7ee058
    sprout: '#aee078',
    chlorophyllDeep: '#4f9a32',
    // Type
    bone: GROW.text, // #eef2eb
    sage: GROW.muted, // #b9c8ba
    lichenText: '#8fa293', // tertiary text, inactive values
    // Status
    rust: '#f29789', // errors only
} as const;

export type Garden3dTone = keyof typeof GARDEN3D;

export const GARDEN3D_TYPE = {
    family: 'var(--font-geist-sans, "Segoe UI"), "Segoe UI", system-ui, sans-serif',
    /** Mono is reserved for real code (DNA source, Strudel snippets). Readouts use tabular figures. */
    mono: 'var(--font-geist-mono, Consolas), Consolas, monospace',
    scale: {
        display: { size: 24, weight: 600, line: 1.2, tracking: -0.01 }, // "Synplant Garden"
        title: { size: 18, weight: 600, line: 1.25, tracking: -0.005 }, // "Bass patches", "Strudel chat"
        body: { size: 15, weight: 500, line: 1.35, tracking: 0 }, // rows, buttons, messages
        small: { size: 13, weight: 450, line: 1.35, tracking: 0 }, // patterns, captions
        caps: { size: 12.5, weight: 600, line: 1.2, tracking: 0.1 }, // PROJECT / TUNING (reference only)
        readout: { size: 17, weight: 600, line: 1, tracking: 0.01 }, // 120 · 01 : 01 · +333 ct
    },
} as const;

export const GARDEN3D_RADII = { panel: 14, card: 11, control: 8, segment: 7, pill: 999 } as const;
export const GARDEN3D_SPACE = [4, 6, 8, 12, 16, 20, 24, 32] as const;

export const GARDEN3D_SHADOW = {
    panel: '0 18px 44px rgba(3, 8, 5, 0.46), inset 0 1px 0 rgba(196, 227, 138, 0.07)',
    raised: 'inset 0 1px 0 rgba(238, 242, 235, 0.06), 0 1px 0 rgba(0, 0, 0, 0.35)',
    pressed: 'inset 0 2px 6px rgba(0, 0, 0, 0.45)',
    brassGlow: '0 0 0 1px rgba(246, 183, 101, 0.55), 0 6px 18px rgba(230, 166, 82, 0.18)',
    rim: GROW_RIM,
} as const;

/** Reference layout measured on the 1672×941 target (shares of viewport width unless noted). */
export const GARDEN3D_LAYOUT = {
    reference: { width: 1672, height: 941 },
    topBarHeight: 56,
    gutter: 12,
    columns: { browser: 0.152, instrument: 0.378, library: 0.182, chat: 0.252 },
    /** The ring's outer diameter as a share of viewport width, and its centre in reference pixels. */
    ring: { diameterShare: 0.25, centre: { x: 612, y: 465 } },
    /** Knob centres in multiples of the ring's outer radius R (y up). */
    knobs: {
        tuningCents: { x: 0, y: 1.13 },
        atonality: { x: -1.2, y: 0.5 },
        releaseSeconds: { x: -1.23, y: -0.35 },
        effect: { x: 1.13, y: 0.52 },
        volumeDb: { x: 1.18, y: -0.35 },
    },
} as const;

/**
 * 3D material targets, in sRGB hex plus PBR parameters.
 * Brass and olive match `tools/blender/build_strudel_turntable.py`, so the Home turntable and the
 * Garden instrument share one hardware family.
 */
export const GARDEN3D_MATERIALS = {
    brass: { color: '#d89d46', metalness: 1, roughness: 0.3, anisotropy: 0.35, envMapIntensity: 1.45 },
    brassRim: { color: '#d89d46', metalness: 1, roughness: 0.26, envMapIntensity: 2.1 },
    brassSelected: { color: '#dca857', metalness: 0.6, roughness: 0.36, emissive: '#6a3f12', emissiveIntensity: 0.55 },
    olive: { color: '#141c16', metalness: 0.4, roughness: 0.5 },
    sector: { color: '#2c3b23', metalness: 0.5, roughness: 0.42, clearcoat: 0.4 },
    sectorHover: { color: '#34462a', metalness: 0.5, roughness: 0.42 },
    recess: { color: '#0b120d', metalness: 0.2, roughness: 0.7 },
    knurl: { color: '#1a1a0c', metalness: 0.35, roughness: 0.5 },
    leaf: { color: '#7fc24c', deep: '#265a1e' },
    vein: { color: '#d6f0a0' },
    seed: { color: '#ad7d33', metalness: 0.35, roughness: 0.36, clearcoat: 0.6 },
    root: { color: '#b88c46', tip: '#6b4a1f' },
    moss: { color: '#26481c', dry: '#55652a' },
    glassTint: '#0b140f',
    glow: GROW.emerald,
} as const;

/** `--g3d-*` CSS variables (mirrored statically in src/styles/garden3d-tokens.css). */
export function garden3dCssVars(): Record<`--g3d-${string}`, string> {
    const vars: Record<`--g3d-${string}`, string> = {};
    for (const [key, value] of Object.entries(GARDEN3D)) {
        vars[`--g3d-${key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`] = value;
    }
    return vars;
}

/** Every palette value must pass the Grow cold-blue check. */
export function garden3dPaletteIsWarm(): boolean {
    return Object.values(GARDEN3D).every(value => !isForbiddenColdHex(value)) && FORBIDDEN_COLD_HEXES.length > 0;
}

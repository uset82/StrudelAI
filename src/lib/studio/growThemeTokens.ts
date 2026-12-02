/**
 * Locked Grow & anodized-hardware palette.
 *
 * One source for the dark forest-olive aluminium + CNC brass + chlorophyll
 * emerald + tube-amber console. Every Home, chat and Grow surface reads these
 * so a hex never has to be retyped; `:root` variables are published from here
 * by `growThemeVars()`.
 *
 * No cold blue is allowed anywhere: the legacy `--studio-*` values in
 * `workstation.css` remain for the Studio panes, but Home, chat and Garden use
 * the tokens below.
 */

export const GROW = {
    /** Deepest OLED glass: recessed wells, LCD strips, code surface. */
    subsoil: '#0b110e',
    /** Home and chat floor. */
    ground: '#101814',
    /** Recessed containers and garden chambers. */
    well: '#16211b',
    /** Tactile cards and assistant bubbles. */
    surface: '#1d2b23',
    /** Beveled olive-aluminium headers, keycaps, toolbars. */
    raised: '#26372e',
    /** Olive canopy: user bubbles and active pills. */
    canopy: '#394a37',
    /** 1 px seams; pair with the specular top rim below. */
    border: '#35483e',
    /** Live LEDs, CODE tab, low/mid spectrum, assistant accent bar. */
    emerald: '#7ee058',
    /** Brass keycaps: primary send/apply, peaks, focus rings. */
    amber: '#f6b765',
    /** Machined brass: accents and active nav underlines. */
    brass: '#e6a652',
    /** Warm ivory primary type. */
    text: '#eef2eb',
    /** Botanical sage secondary type. */
    muted: '#b9c8ba',
} as const;

export type GrowTone = keyof typeof GROW;

/** Specular top rim that makes a raised edge read as brushed aluminium. */
export const GROW_RIM = 'inset 0 1px 0 rgba(196, 227, 138, 0.14)';

/** CSS custom properties for the whole palette, camelCase → kebab-case. */
export function growThemeVars(): Record<`--grow-${string}`, string> {
    const vars: Record<string, string> = { '--grow-rim': GROW_RIM };
    for (const [name, value] of Object.entries(GROW)) {
        vars[`--grow-${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`] = value;
    }
    return vars as Record<`--grow-${string}`, string>;
}

/** Legacy cold-blue hexes that must not appear on Home or chat. */
export const FORBIDDEN_COLD_HEXES = [
    '#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d',
    '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0',
] as const;

export function isForbiddenColdHex(value: string): boolean {
    return (FORBIDDEN_COLD_HEXES as readonly string[]).includes(value.trim().toLowerCase());
}

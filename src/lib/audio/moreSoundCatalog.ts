/** Drum breaks to loop or cut up, two bars each. `node tools/render-breaks.mjs` plays them on the studio's recorded rock kit. */
export const BREAKS = {
    break_jungle: { bpm: 165, about: 'fast, with ghost notes and a late last snare' },
    break_funk: { bpm: 104, about: 'busy sixteenth hats and ghost notes' },
    break_hiphop: { bpm: 90, about: 'slow, heavy and swung' },
    break_big: { bpm: 132, about: 'a loud, simple breakbeat' },
} as const;

/** Sounds of old game consoles. The browser works them out note by note. */
export const CONSOLE_SYNTHS = ['z_sine', 'z_triangle', 'z_sawtooth', 'z_square', 'z_tan', 'z_noise', 'zzfx'] as const;

export type BreakId = keyof typeof BREAKS;

export const isBreak = (name: string): name is BreakId => Object.prototype.hasOwnProperty.call(BREAKS, name);
export const breakUrl = (name: BreakId) => `/studio-sounds/breaks-v1/${name}.wav`;

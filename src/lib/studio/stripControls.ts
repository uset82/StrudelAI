import type { InstrumentType } from '@/types/sonic';

/**
 * What a channel of the Code mixer can do besides its fader, its mute and its solo.
 * One list for the mixer, the setlist, the AI tools and the screen. No audio code.
 */
export const STRIP_CONTROLS = {
    low: { label: 'Low', min: 0, max: 2, rest: 1, hint: 'Bass below 250 Hz. 0 cuts it, 1 leaves it alone, 2 adds 6 dB.' },
    mid: { label: 'Mid', min: 0, max: 2, rest: 1, hint: 'From 250 Hz to 2.5 kHz. 0 cuts it, 1 leaves it alone, 2 adds 6 dB.' },
    high: { label: 'High', min: 0, max: 2, rest: 1, hint: 'Above 2.5 kHz. 0 cuts it, 1 leaves it alone, 2 adds 6 dB.' },
    filter: { label: 'Filter', min: -1, max: 1, rest: 0, hint: '0 is off. Towards -1 it darkens the sound, towards 1 it thins it out.' },
    echo: { label: 'Echo', min: 0, max: 1, rest: 0, hint: 'How much goes into the echo. It repeats every three quarters of a beat and rings on.' },
    reverb: { label: 'Reverb', min: 0, max: 1, rest: 0, hint: 'How much goes into the room, which rings on.' },
    stutter: { label: 'Stutter', min: 0, max: 1, rest: 0, hint: 'Repeats a slice of 1, 0.5, 0.25 or 0.125 beats. 0 is off.' },
} as const;
export type StripControl = keyof typeof STRIP_CONTROLS;
export type StripTone = Record<StripControl, number>;
export const STRIP_CONTROL_NAMES = Object.keys(STRIP_CONTROLS) as [StripControl, ...StripControl[]];
export const STUTTER_SLICES = [1, .5, .25, .125] as const;
export const SLICE_NAMES: Record<number, string> = { 1: '1', .5: '½', .25: '¼', .125: '⅛' };

/** What a timed move can drive: the fader and every tone control. */
export type MixControl = 'volume' | StripControl;
export const MIX_CONTROLS: [MixControl, ...MixControl[]] = ['volume', ...STRIP_CONTROL_NAMES];
export const controlRange = (control: MixControl) => control === 'volume' ? { label: 'Fader', min: 0, max: 1, rest: 1 } : STRIP_CONTROLS[control];

/** The five stems and the sum of them all. */
export type CodeChannel = InstrumentType | 'master';
export const CODE_CHANNELS: [CodeChannel, ...CodeChannel[]] = ['drums', 'bass', 'melody', 'voice', 'fx', 'master'];

export function isMixValue(control: MixControl, value: unknown): value is number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (control === 'stutter') return value === 0 || (STUTTER_SLICES as readonly number[]).includes(value);
    const { min, max } = controlRange(control);
    return value >= min && value <= max;
}

/** The limits of a control in words, for a value that is outside them. */
export function mixValueHint(control: MixControl) {
    if (control === 'stutter') return `Stutter repeats a slice of ${STUTTER_SLICES.join(', ')} beats, or 0 for none.`;
    const { label, min, max } = controlRange(control);
    return `${label} goes from ${min} to ${max}.`;
}

/** What the assistant hears about the strips: for each channel, every control away from rest. */
export function mixTone(stripOf: (channel: CodeChannel) => Partial<StripTone> & { volume?: number } | undefined) {
    return Object.fromEntries(CODE_CHANNELS.flatMap(channel => {
        const strip = stripOf(channel);
        const moved = { ...(channel === 'master' && strip?.volume !== undefined && strip.volume !== 1 ? { volume: strip.volume } : {}), ...movedTone(strip) };
        return Object.keys(moved).length ? [[channel, moved]] : [];
    }));
}

/** Only what was moved away from rest, to keep reports short. */
export function movedTone(strip: Partial<StripTone> = {}): Partial<StripTone> {
    return Object.fromEntries(STRIP_CONTROL_NAMES.flatMap(name => {
        const value = strip[name];
        return value === undefined || value === STRIP_CONTROLS[name].rest ? [] : [[name, Number(value.toFixed(3))]];
    }));
}

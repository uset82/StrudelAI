import type { LiveMixOperation } from './liveMixMoves';

export const DJ_MACRO_IDS = [
    'pre_drop_cut_1b',
    'pre_drop_cut_2b',
    'dub_echo_throw',
    'bass_swap_cut',
    'bass_sub_slam',
    'drum_stutter_fill_2b',
    'master_lpf_riser_4b',
] as const;

export type DjMacroId = (typeof DJ_MACRO_IDS)[number];

export interface DjMacroSpec {
    id: DjMacroId;
    shortLabel: string;
    label: string;
    description: string;
    /** Number of beats from the end of a bar when placed automatically on a bar turnaround (e.g. 1 => beat 4 in 4/4). */
    turnaroundBeatsFromEnd?: number;
    /** Automatic hold duration in beats before controls snap back to their pre-macro state. */
    forBeats?: number;
    operations: readonly LiveMixOperation[];
}

export const DJ_MACROS: Readonly<Record<DjMacroId, DjMacroSpec>> = Object.freeze({
    pre_drop_cut_1b: {
        id: 'pre_drop_cut_1b',
        shortLabel: '1B Drum Cut',
        label: 'Macro: 1-Beat Pre-Drop Drum Cut',
        description: 'Mutes drums on the final beat of the bar and slams back on the next downbeat.',
        turnaroundBeatsFromEnd: 1,
        forBeats: 1,
        operations: [
            { type: 'set_mute', trackId: 'drums', muted: true },
        ],
    },
    pre_drop_cut_2b: {
        id: 'pre_drop_cut_2b',
        shortLabel: '2B Drop Cut',
        label: 'Macro: 2-Beat Drum & Bass Silence Cut',
        description: 'Cuts drums and bass for 2 beats into the turnaround and restores both on the downbeat.',
        turnaroundBeatsFromEnd: 2,
        forBeats: 2,
        operations: [
            { type: 'set_mute', trackId: 'drums', muted: true },
            { type: 'set_mute', trackId: 'bass', muted: true },
        ],
    },
    dub_echo_throw: {
        id: 'dub_echo_throw',
        shortLabel: 'Dub Echo Throw',
        label: 'Macro: Beat-4 Dub Echo Throw',
        description: 'Throws melody and vocal dub echo up for 1 beat so tails ring across the bar line.',
        turnaroundBeatsFromEnd: 1,
        forBeats: 1,
        operations: [
            { type: 'set_strip', trackId: 'melody', control: 'echo', value: 0.85 },
            { type: 'set_strip', trackId: 'voice', control: 'echo', value: 0.75 },
        ],
    },
    bass_swap_cut: {
        id: 'bass_swap_cut',
        shortLabel: 'Bass Low Kill',
        label: 'Macro: Bass Low-EQ Kill',
        description: 'Pulls bass low EQ band down to 0.15 to clear sub-bass headroom for a build or blend.',
        operations: [
            { type: 'set_strip', trackId: 'bass', control: 'low', value: 0.15 },
        ],
    },
    bass_sub_slam: {
        id: 'bass_sub_slam',
        shortLabel: 'Sub Bass Slam',
        label: 'Macro: Drop Sub Slam & Filter Open',
        description: 'Restores full sub-bass punch (1.08) and opens the master filter cleanly on the downbeat.',
        operations: [
            { type: 'set_strip', trackId: 'bass', control: 'low', value: 1.08 },
            { type: 'set_strip', trackId: 'master', control: 'filter', value: 0 },
        ],
    },
    drum_stutter_fill_2b: {
        id: 'drum_stutter_fill_2b',
        shortLabel: '1/4 Stutter Fill',
        label: 'Macro: 2-Beat 1/4 Drum Stutter Fill',
        description: 'Slices drums into quarter-beat stutters for 2 beats and releases cleanly on the downbeat.',
        turnaroundBeatsFromEnd: 2,
        forBeats: 2,
        operations: [
            { type: 'set_strip', trackId: 'drums', control: 'stutter', value: 0.25 },
        ],
    },
    master_lpf_riser_4b: {
        id: 'master_lpf_riser_4b',
        shortLabel: '4B Filter Open',
        label: 'Macro: 4-Bar Master Low-Pass Sweep',
        description: 'Sweeps the master filter smoothly from warm low-pass (-0.65) to wide open (0) over 4 bars.',
        operations: [
            { type: 'set_strip', trackId: 'master', control: 'filter', from: -0.65, value: 0, durationBars: 4 },
        ],
    },
});

export function isDjMacroId(value: unknown): value is DjMacroId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DJ_MACROS, value);
}

/**
 * Resolves the target bar, beat, hold length (`forBeats`), and mixer operations for a DJ macro.
 * When `targetBar` is omitted during a running take at `currentBar` / `currentBeatInBar`, turnaround
 * macros land on the current bar's turnaround beat if at least 0.5 beats remain before it, or on the next bar's turnaround beat.
 */
export function resolveDjMacroPlacement(
    macroId: DjMacroId,
    options: {
        barBeatsCount?: number;
        currentBar?: number;
        currentBeatInBar?: number;
        endBar?: number;
        targetBar?: number;
        beat?: number;
        forBeats?: number;
    } = {},
): {
    spec: DjMacroSpec;
    targetBar: number;
    beat: number;
    forBeats?: number;
    operations: LiveMixOperation[];
} {
    const spec = DJ_MACROS[macroId];
    const beatsInBar = Math.max(1, options.barBeatsCount ?? 4);
    const defaultBeat = spec.turnaroundBeatsFromEnd
        ? Math.max(1, beatsInBar - spec.turnaroundBeatsFromEnd + 1)
        : 1;
    const beat = options.beat ?? defaultBeat;
    const forBeats = options.forBeats ?? spec.forBeats;

    let targetBar = options.targetBar;
    if (targetBar === undefined) {
        const curBar = Math.max(1, options.currentBar ?? 1);
        const curBeat = options.currentBeatInBar ?? 1;
        if (spec.turnaroundBeatsFromEnd && curBeat + 0.5 <= beat) {
            targetBar = curBar;
        } else {
            targetBar = curBar + 1;
        }
        if (options.endBar && options.endBar > 0) {
            targetBar = Math.min(options.endBar, targetBar);
        }
    }

    return {
        spec,
        targetBar,
        beat,
        ...(forBeats !== undefined ? { forBeats } : {}),
        operations: spec.operations.map((op) => ({ ...op })),
    };
}

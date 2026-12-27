/**
 * Strudel deck performance (DJ4.35).
 *
 * A Strudel deck plays live code beside the two file decks. This is the arithmetic behind its
 * controls: four scenes a musician switches between on the grid, loop rolls cut from a bar, and
 * knob values in units a person reads. It is all pure, so the plans it returns can be tested
 * without an engine.
 *
 * One cycle is one bar and the tempo counts quarter notes, so a beat is a quarter whatever the
 * meter: 3.5 of them in 7/8. Nothing here writes `240 / bpm` or `* 4` for a bar.
 */

import { SLICE_NAMES } from '@/lib/studio/stripControls';
import { quartersIn } from '@/lib/strudel/meter';

// ── Scenes ───────────────────────────────────────────────────────────────────────────────────────

export const STRUDEL_DECK_SCENE_IDS = ['A', 'B', 'C', 'D'] as const;
export type StrudelDeckSceneId = (typeof STRUDEL_DECK_SCENE_IDS)[number];

export interface StrudelDeckScene {
    id: StrudelDeckSceneId;
    label: string;
    /** The code the deck plays in this scene. Empty until the scene is filled. */
    source: string;
}

export interface StrudelDeck {
    id: string;
    active: StrudelDeckSceneId;
    scenes: readonly StrudelDeckScene[];
}

/** A refusal says why, in a line a musician can act on. */
export type DeckRefusal = { ok: false; reason: string };
/** Every plan comes back as a result, so a caller narrows on `ok` alone. */
export type DeckResult<T> = { ok: true; value: T } | DeckRefusal;

/** Four scenes, always. A deck given any other number is refused rather than padded with silence. */
export function createStrudelDeck(
    id: string,
    scenes: readonly { label: string; source: string }[],
    active: StrudelDeckSceneId = 'A',
): DeckResult<StrudelDeck> {
    if (scenes.length !== STRUDEL_DECK_SCENE_IDS.length) {
        return { ok: false, reason: `A Strudel deck has ${STRUDEL_DECK_SCENE_IDS.length} scenes. ${scenes.length} were given.` };
    }
    return {
        ok: true,
        value: {
            id,
            active,
            scenes: Object.freeze(scenes.map((scene, index) => Object.freeze({
                id: STRUDEL_DECK_SCENE_IDS[index],
                label: scene.label.trim() || `Scene ${STRUDEL_DECK_SCENE_IDS[index]}`,
                source: scene.source,
            }))),
        },
    };
}

export function sceneOf(deck: StrudelDeck, id: StrudelDeckSceneId): StrudelDeckScene {
    return deck.scenes[STRUDEL_DECK_SCENE_IDS.indexOf(id)];
}

/**
 * Whether a scene has anything to play. A blank scene has not, and neither has one that holds only
 * a comment: a switch to either would drop the deck to silence.
 */
export function sceneHasPattern(source: string): boolean {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim() !== '';
}

/** The next scene round the deck: D comes back to A. */
export function nextStrudelDeckScene(current: StrudelDeckSceneId, step = 1): StrudelDeckSceneId {
    const count = STRUDEL_DECK_SCENE_IDS.length;
    const index = STRUDEL_DECK_SCENE_IDS.indexOf(current);
    return STRUDEL_DECK_SCENE_IDS[((index + step) % count + count) % count];
}

// ── Switching on the grid ───────────────────────────────────────────────────────────────────────

/** A bar and a beat in it. Both count from 1, and the beat may be a fraction: 4.5 is halfway through beat 4. */
export interface DeckPosition {
    bar: number;
    beat: number;
}

export type SwitchGrid = 'now' | 'beat' | 'bar';

/** Where a move lands from here. `now` is where it is; `beat` is the next whole beat; `bar` is the next bar line. */
export function quantizeDeckMove(position: DeckPosition, meter: string, grid: SwitchGrid): DeckPosition {
    if (grid === 'now') return { bar: position.bar, beat: position.beat };
    if (grid === 'beat') {
        const next = Math.floor(position.beat + 1e-9) + 1;
        return next > quartersIn(meter) ? { bar: position.bar + 1, beat: 1 } : { bar: position.bar, beat: next };
    }
    return { bar: position.bar + 1, beat: 1 };
}

export function beatsBetween(from: DeckPosition, to: DeckPosition, meter: string): number {
    return (to.bar - from.bar) * quartersIn(meter) + (to.beat - from.beat);
}

/** Seconds in one bar at a tempo that counts quarter notes. Null when there is no tempo to go by. */
export function secondsPerBar(bpm: number | null | undefined, meter: string): number | null {
    return typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0 ? (quartersIn(meter) * 60) / bpm : null;
}

/** The least lead a switch needs to be scheduled and still land on its bar. */
export const MIN_SWITCH_LEAD_BEATS = 0.5;

/** Where a switch lands and how long there is to get there. */
export interface SceneSwitchPlan {
    deck: StrudelDeck;
    to: StrudelDeckSceneId;
    target: DeckPosition;
    leadBeats: number;
    leadSeconds: number | null;
}

/**
 * Switches a deck to another scene. A switch on the grid lands on the next bar line, or the one
 * after it when that line is too close to reach in time, so it is never scheduled onto a bar that
 * has already begun. The deck that comes back already has the new scene as its active one.
 */
export function planStrudelDeckSceneSwitch(
    deck: StrudelDeck,
    to: StrudelDeckSceneId,
    position: DeckPosition,
    options: { meter?: string; grid?: SwitchGrid; bpm?: number | null } = {},
): DeckResult<SceneSwitchPlan> {
    const meter = options.meter ?? '4/4';
    if (to === deck.active) return { ok: false, reason: `Scene ${to} is already playing.` };
    if (!sceneHasPattern(sceneOf(deck, to).source)) return { ok: false, reason: `Scene ${to} has no pattern yet.` };

    const grid = options.grid ?? 'bar';
    let target = quantizeDeckMove(position, meter, grid);
    let leadBeats = beatsBetween(position, target, meter);
    if (grid !== 'now' && leadBeats < MIN_SWITCH_LEAD_BEATS) {
        target = { bar: position.bar + 2, beat: 1 };
        leadBeats = beatsBetween(position, target, meter);
    }
    // A beat is a quarter whatever the meter, so its length comes from the tempo alone.
    const leadSeconds = typeof options.bpm === 'number' && Number.isFinite(options.bpm) && options.bpm > 0
        ? Math.round(((leadBeats * 60) / options.bpm) * 1000) / 1000
        : null;
    return {
        ok: true,
        value: {
            deck: { ...deck, active: to },
            to,
            target,
            leadBeats,
            leadSeconds,
        },
    };
}

// ── Loop rolls ───────────────────────────────────────────────────────────────────────────────────

export const LOOP_ROLL_DIVISIONS = ['1/8', '1/4', '1/2', '1'] as const;
export type LoopRollDivision = (typeof LOOP_ROLL_DIVISIONS)[number];

/** How much of a bar one chop of the roll lasts. Every division cuts the bar exactly, in any meter. */
const ROLL_BARS: Record<LoopRollDivision, number> = { '1/8': 0.125, '1/4': 0.25, '1/2': 0.5, '1': 1 };
export const DEFAULT_ROLL_BARS_PER_STEP = 2;

const ROLL_NAMES: Record<LoopRollDivision, string> = { '1/8': '⅛ bar', '1/4': '¼ bar', '1/2': '½ bar', '1': '1 bar' };

export function loopRollBeats(division: LoopRollDivision, meter: string): number {
    return ROLL_BARS[division] * quartersIn(meter);
}

export function loopRollLabel(division: LoopRollDivision): string {
    return ROLL_NAMES[division];
}

export interface LoopRollStep {
    division: LoopRollDivision;
    /** The bar line the step starts on. */
    startBar: number;
    bars: number;
    beats: number;
    seconds: number | null;
}

export interface LoopRollPlan {
    /** `build` shortens the chop towards 1/8, `release` lengthens it back towards a bar. */
    direction: 'build' | 'release';
    steps: readonly LoopRollStep[];
    totalBars: number;
}

/**
 * A roll from one division to another, a whole number of bars each. Every step starts on a bar
 * line and every chop divides the bar, so the roll stays on the grid in any meter.
 */
export function planLoopRoll(input: {
    startBar: number;
    from: LoopRollDivision;
    to: LoopRollDivision;
    barsPerStep?: number;
    meter?: string;
    bpm?: number | null;
}): DeckResult<LoopRollPlan> {
    if (input.from === input.to) return { ok: false, reason: `The roll already cuts ${ROLL_NAMES[input.from]}.` };
    const barsPerStep = input.barsPerStep ?? DEFAULT_ROLL_BARS_PER_STEP;
    if (!Number.isInteger(barsPerStep) || barsPerStep < 1) return { ok: false, reason: 'Each step of a roll lasts a whole number of bars.' };
    const meter = input.meter ?? '4/4';
    const from = LOOP_ROLL_DIVISIONS.indexOf(input.from);
    const to = LOOP_ROLL_DIVISIONS.indexOf(input.to);
    const step = to < from ? -1 : 1;
    const steps: LoopRollStep[] = [];
    for (let index = from; index !== to + step; index += step) {
        const seconds = secondsPerBar(input.bpm, meter);
        steps.push(Object.freeze({
            division: LOOP_ROLL_DIVISIONS[index],
            startBar: input.startBar + steps.length * barsPerStep,
            bars: barsPerStep,
            beats: barsPerStep * quartersIn(meter),
            seconds: seconds === null ? null : Math.round(barsPerStep * seconds * 1000) / 1000,
        }));
    }
    return {
        ok: true,
        value: Object.freeze({ direction: to < from ? 'build' : 'release', steps: Object.freeze(steps), totalBars: steps.length * barsPerStep }),
    };
}

// ── Knob values in units a person reads ──────────────────────────────────────────────────────────

/** The knobs of a deck: its fader and gains, the three EQ bands, the filter, and the tempo controls. */
export type DeckKnob = 'fader' | 'gain' | 'low' | 'mid' | 'high' | 'filter' | 'echo' | 'reverb' | 'stutter' | 'pan' | 'tempo' | 'tuning';

const pct = (value: number) => `${Math.round(value * 100)}%`;

/** What a knob reads. A linear fader, gain or EQ band is shown in dB, as a mixer shows it. */
export function formatKnobValue(knob: DeckKnob, value: number | null | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
    switch (knob) {
        case 'fader':
        case 'gain':
            return value <= 0 ? 'muted' : signed(20 * Math.log10(value)) + ' dB';
        case 'low':
        case 'mid':
        case 'high':
            return value <= 0 ? 'cut' : signed(20 * Math.log10(value)) + ' dB';
        case 'filter':
            if (value === 0) return 'off';
            return value < 0 ? `low-pass ${pct(-value)}` : `high-pass ${pct(value)}`;
        case 'echo':
        case 'reverb':
            return value === 0 ? 'off' : pct(value);
        case 'stutter': {
            // The stutter knob holds the length of its slice in beats: 1, 1/2, 1/4 or 1/8. Zero is off.
            if (value === 0) return 'off';
            return `${SLICE_NAMES[value] ?? value}-beat slice`;
        }
        case 'pan':
            return value === 0 ? 'center' : value < 0 ? `left ${pct(-value)}` : `right ${pct(value)}`;
        case 'tempo':
            return `${value} BPM`;
        default: {
            // Whole cents read whole; a fraction keeps one decimal.
            return `${value > 0 ? '+' : ''}${Number(value.toFixed(1))} cents`;
        }
    }
}

function signed(value: number): string {
    return `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
}

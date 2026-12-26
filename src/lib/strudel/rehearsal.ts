import * as core from '@strudel/core';
import { getAudioContext, openStudioRehearsal } from 'superdough';
import type { InstrumentType } from '@/types/sonic';
import { CODE_ORBITS, CODE_STEMS } from '../studio/codeMixerRouting';
import { toScheduledHapEvent, type ScheduledHapEvent } from './scheduledHaps';

type Hap = {
    value: Record<string, unknown>; whole: { begin: { valueOf(): number } }; duration: { valueOf(): number };
    hasOnset(): boolean; ensureObjectValue(): void;
};
export type RehearsedPattern = { query(state: unknown): Hap[] };
export type RenderedScore = {
    rate: number;
    /** Left and right of every stem that plays a note. */
    stems: Partial<Record<InstrumentType, [Float32Array, Float32Array]>>;
    /** The notes, with their place in bars from the first one rendered. */
    notes: { event: ScheduledHapEvent; bar: number }[];
    /** What went wrong while the score was played, once per kind. */
    errors: string[];
};

/** Echoes and reverbs ring on after the last bar. This much of them still counts. */
const LEAD = .06, SLICE_MS = 6;
// A task of its own, so nothing the live music waits for shares the turn with a rehearsed note.
const nextTask = () => new Promise<void>(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(0);
});
/** Hands the page back whenever a slice of work took long enough. */
export function inSlices() {
    let until = 0;
    return async () => {
        if (performance.now() < until) return;
        await nextTask();
        until = performance.now() + SLICE_MS;
    };
}

/**
 * Plays bars of a score into memory, much faster than they last. The live music doesn't notice.
 * Load the sounds of the score first: a sound that is still on its way stays silent here.
 */
export async function renderScore(
    pattern: RehearsedPattern, { from, bars, secondsPerBar, prepare = value => value }:
    { from: number; bars: number; secondsPerBar: number; prepare?: (value: Record<string, unknown>) => Record<string, unknown> },
): Promise<RenderedScore> {
    const pause = inSlices(), errors = new Set<string>(), notes: RenderedScore['notes'] = [];
    const cps = 1 / secondsPerBar, haps: { value: Record<string, unknown>; bar: number; bars: number }[] = [];
    const fail = (error: unknown) => { errors.add(error instanceof Error ? error.message : String(error)); };
    for (let bar = 0; bar < bars; bar++) {
        await pause();
        try {
            for (const hap of pattern.query(new core.State(new core.TimeSpan(from + bar, from + bar + 1), { _cps: cps, cyclist: 'cyclist' }))) {
                if (!hap.hasOnset()) continue;
                hap.ensureObjectValue();
                haps.push({ value: prepare({ ...hap.value }), bar: Number(hap.whole.begin) - from, bars: Number(hap.duration) });
            }
        } catch (error) { fail(error); break; }
    }
    haps.sort((a, b) => a.bar - b.bar);
    const stems = CODE_STEMS.filter(stem => haps.some(({ value }) => Number(value.orbit) === CODE_ORBITS[stem]));
    if (!stems.length) return { rate: getAudioContext().sampleRate, stems: {}, notes, errors: [...errors] };
    const desk = await openStudioRehearsal(stems.map(stem => CODE_ORBITS[stem]), LEAD + bars * secondsPerBar);
    // Opening the desk ends in a turn that the live music may share.
    await nextTask();
    for (const { value, bar, bars: length } of haps) {
        await pause();
        const time = LEAD + bar * secondsPerBar, seconds = length * secondsPerBar;
        notes.push({ event: toScheduledHapEvent(value, time, seconds), bar });
        try { await desk.play(value, time, seconds, cps, from + bar); } catch (error) { fail(error); }
    }
    const sound = await desk.render() as AudioBuffer, skip = Math.round(LEAD * sound.sampleRate);
    return {
        rate: sound.sampleRate, notes, errors: [...errors],
        stems: Object.fromEntries(stems.map((stem, i) => [stem, [0, 1].map(side => sound.getChannelData(2 * i + side).subarray(skip))])),
    };
}

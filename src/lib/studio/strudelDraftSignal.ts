import { midiToFreq, sine, valueToMidi } from "@strudel/core";
import { transformGardenHit, type GardenEventPatch } from "./gardenEventPatch";
import type { StudioSineRange } from "./strudelDraft";

/** Shared by the audio engine, clip preview and phrase capture. The parser stays independent of Strudel. */
export function applyStudioSineRange<T>(pattern: T, method: "gain" | "lpf" | "hpf", { from, to, slow }: StudioSineRange): T {
    const voice = pattern as T & Record<typeof method, (control: unknown) => T>;
    return voice[method](sine.range(from, to).slow(slow));
}

export function gardenHitFrequency(hit: Record<string, unknown>): number {
    return midiToFreq(valueToMidi(hit, 36));
}

export function applyStudioGardenEvent<T>(pattern: T, patch: GardenEventPatch): T {
    const voice = pattern as T & {withValue: (edit: (hit: Record<string, unknown>) => Record<string, unknown>) => T};
    return voice.withValue(hit => transformGardenHit(hit, patch, gardenHitFrequency));
}

import { sine } from "@strudel/core";
import type { StudioSineRange } from "./strudelDraft";

/** Shared by the audio engine, clip preview and phrase capture. The parser stays independent of Strudel. */
export function applyStudioSineRange<T>(pattern: T, method: "gain" | "lpf" | "hpf", { from, to, slow }: StudioSineRange): T {
    const voice = pattern as T & Record<typeof method, (control: unknown) => T>;
    return voice[method](sine.range(from, to).slow(slow));
}

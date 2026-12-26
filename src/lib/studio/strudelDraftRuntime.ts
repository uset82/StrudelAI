import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import '../strudel/acidEnvelope';
import '../strudel/harmony';
import { rampSignals } from '../strudel/signals';
import { transformGardenHit } from './gardenEventPatch';
import { interpretStrudelDraft, type StudioDraftRuntime } from './strudelDraft';

type StrudelPattern = { [method: string]: (...args: unknown[]) => StrudelPattern };
const strudel = { ...core, ...rampSignals } as unknown as Record<string, StrudelPattern & ((...args: unknown[]) => StrudelPattern)>;

export function gardenHitFrequency(hit: Record<string, unknown>): number {
    return core.midiToFreq(core.valueToMidi(hit, 36));
}

/** Names reach Strudel only after `strudelDraft.ts` has found them in the vocabulary. */
const runtime: StudioDraftRuntime<StrudelPattern> = {
    text: m,
    start: (name, args) => args ? strudel[name](...args) : strudel[name],
    call: (pattern, name, args) => pattern[name](...args),
    garden: (pattern, patch) => pattern.withValue((hit: Record<string, unknown>) => transformGardenHit(hit, patch, gardenHitFrequency)),
};

/**
 * The pattern of a studio draft, for playing, previews and counting. Throws when the draft does not pass the check.
 * `T` is what the caller needs from the pattern.
 */
export const strudelDraftPattern = <T>(source: string): T => interpretStrudelDraft(source, runtime) as unknown as T;

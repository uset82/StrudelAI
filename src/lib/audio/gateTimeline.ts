import type { StripTone } from '../studio/stripControls';
import type { InstrumentType } from '@/types/sonic';

/** A mute or a solo on any beat, and what it puts back when it has a length. No audio code, so it can be tested alone. */
/** A tone control that isn't listed stands at rest. */
export type CodeMixerStrip = { volume: number; muted: boolean; solo: boolean } & Partial<StripTone>;
export type Gate = Pick<CodeMixerStrip, 'muted' | 'solo'>;
export type GateChanges = Partial<Record<InstrumentType, Partial<Gate>>>;
export type GateCue = {
    id: string; at: number; changes: GateChanges; cancelled: boolean;
    /** A move with a length ends here and puts back what it changed. */
    until?: number; started?: boolean; back?: GateChanges;
};

/**
 * Play the armed gates in time order and return the strips as they stand after `until`.
 * A move with a length puts its controls back at the end, unless another move has changed them since.
 */
export function playGates<Mix extends Record<InstrumentType, CodeMixerStrip>>(strips: Mix, gates: readonly GateCue[], until: number) {
    const back = new Map<GateCue, GateChanges>(gates.map(cue => [cue, structuredClone(cue.back ?? {})]));
    const events = gates.flatMap(cue => [
        ...(cue.started ? [] : [{ at: cue.at, cue, ends: false }]),
        ...(cue.until === undefined ? [] : [{ at: cue.until, cue, ends: true }]),
    ]).filter(event => event.at <= until).sort((a, b) => a.at - b.at || Number(b.ends) - Number(a.ends));
    for (const { cue, ends } of events) {
        for (const [name, change] of Object.entries(ends ? back.get(cue)! : cue.changes)) {
            const stem = name as InstrumentType;
            const keys = Object.keys(change) as (keyof Gate)[];
            if (!ends) {
                for (const held of back.values()) for (const key of keys) delete held[stem]?.[key];
                if (cue.until !== undefined) {
                    back.get(cue)![stem] = Object.fromEntries(keys.map(key => [key, strips[stem][key]]));
                }
            }
            strips = { ...strips, [stem]: { ...strips[stem], ...change } };
        }
        if (ends) back.set(cue, {});
    }
    return { strips, back };
}

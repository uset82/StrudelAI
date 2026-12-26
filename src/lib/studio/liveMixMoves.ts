import type { CodeMixerStrip } from '../audio/gateTimeline';
import type { InstrumentType } from '@/types/sonic';
import type { HostedSetlistCue } from './hostedLanes';
import type { LiveChange } from './liveTake';
import type { SetlistCue } from './liveSetlist';
import type { CodeChannel, MixControl } from './stripControls';

/** One mixer move. The take panel, approved setlists and the AI tools all speak in these. */
export type LiveMixOperation =
    | { type: 'set_gain'; trackId: InstrumentType; gain: number; from?: number; durationBars?: number }
    | { type: 'set_mute'; trackId: InstrumentType; muted: boolean }
    | { type: 'set_solo'; trackId: InstrumentType; solo: boolean }
    | { type: 'set_strip'; trackId: CodeChannel; control: MixControl; value: number; from?: number; durationBars?: number };
type Ramp = { trackId: InstrumentType; from: number; durationBars: number };

type Switch = Extract<LiveMixOperation, { type: 'set_mute' | 'set_solo' }>;
/** Mutes and solos switch. Every other move sets a control or lets it glide. */
export const isSwitch = (op: LiveMixOperation): op is Switch => op.type === 'set_mute' || op.type === 'set_solo';
export const switchOf = (op: Switch) => op.type === 'set_mute'
    ? { control: 'mute' as const, enabled: op.muted } : { control: 'solo' as const, enabled: op.solo };
export function movedControl(op: Exclude<LiveMixOperation, Switch>) {
    const { trackId: channel, from, durationBars } = op;
    return { channel, from, durationBars, ...(op.type === 'set_gain' ? { control: 'volume' as const, value: op.gain } : { control: op.control, value: op.value }) };
}

/** Let the faders in `ramps` glide: to the gain that an operation sets, or else to `gainOf` that track. */
export function withRamps(operations: readonly LiveMixOperation[], ramps: readonly Ramp[] = [], gainOf: (track: InstrumentType) => number): LiveMixOperation[] {
    const glides = (op: LiveMixOperation, ramp: Ramp) => op.type === 'set_gain' && op.trackId === ramp.trackId;
    return [
        ...operations.map(op => {
            const ramp = ramps.find(item => glides(op, item));
            return ramp ? { ...op, from: ramp.from, durationBars: ramp.durationBars } : op;
        }),
        ...ramps.filter(ramp => !operations.some(op => glides(op, ramp))).map(({ trackId, from, durationBars }) =>
            ({ type: 'set_gain' as const, trackId, gain: gainOf(trackId), from, durationBars })),
    ];
}

/** The moves of an approved ramp or mixer cue. */
export function cueOperations(cue: HostedSetlistCue, gainOf: (track: InstrumentType) => number): LiveMixOperation[] {
    if (cue.kind === 'mixer') return withRamps(cue.operations ?? [], cue.ramps, gainOf);
    if (cue.kind !== 'ramp') return [];
    const single: LiveMixOperation[] = cue.trackId && cue.to !== undefined
        ? [{ type: 'set_gain', trackId: cue.trackId, gain: cue.to, from: cue.from, durationBars: cue.durationBars ?? 4 }] : [];
    // A list of ramps names no target: they rise to full.
    return withRamps(single, cue.ramps, () => 1);
}

/** The same moves as cues for the setlist on screen. */
export function operationCues(cue: HostedSetlistCue, operations: readonly LiveMixOperation[], valueOf: (channel: CodeChannel, control: MixControl) => number): SetlistCue[] {
    const place = {
        bar: cue.bar, label: cue.label,
        ...(cue.beat !== undefined ? { beat: cue.beat } : {}), ...(cue.forBeats !== undefined ? { forBeats: cue.forBeats } : {}),
    };
    return operations.map((op): SetlistCue => {
        const id = (name: string) => cue.kind === 'ramp' && operations.length === 1 ? cue.id : `${cue.id}-${op.trackId}-${name}`;
        if (isSwitch(op)) return { ...place, ...switchOf(op), id: id(switchOf(op).control), kind: 'gate', track: op.trackId };
        const { channel, control, value, from, durationBars: bars = 0 } = movedControl(op);
        // Without a ramp the control moves at once, as it does with hosted_perform.
        return { ...place, id: id(control === 'volume' ? 'gain' : control), kind: 'ramp', track: channel,
            ...(control === 'volume' ? {} : { control }), from: from ?? (bars ? valueOf(channel, control) : value), to: value, bars };
    });
}

/** No ramp may run on after the last bar. */
export function trimRamps(operations: readonly LiveMixOperation[], bars: number): LiveMixOperation[] {
    return operations.map(op => 'durationBars' in op && op.durationBars && op.durationBars > bars ? { ...op, durationBars: bars } : op);
}

/** The moves as they go into the take log. */
export function operationChanges(operations: readonly LiveMixOperation[]): LiveChange[] {
    return operations.map(op => {
        if (isSwitch(op)) return { track: op.trackId, kind: switchOf(op).control, value: switchOf(op).enabled };
        const { channel, control, value } = movedControl(op);
        return { track: channel, kind: (control === 'volume' ? 'gain' : control) + 'To', value };
    });
}

/** What the mixer strips look like once the moves are made. */
export function operationStrips(operations: readonly LiveMixOperation[]) {
    const strips: Partial<Record<CodeChannel, Partial<CodeMixerStrip>>> = {};
    for (const op of operations) {
        const change = op.type === 'set_mute' ? { muted: op.muted } : op.type === 'set_solo' ? { solo: op.solo } : { [movedControl(op).control]: movedControl(op).value };
        strips[op.trackId] = { ...strips[op.trackId], ...change };
    }
    return strips;
}

import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import type { InstrumentType } from '@/types/sonic';
import type { GardenPhrase, GardenPhraseEvent } from './gardenComparison';
import { captureGardenControls } from './gardenSoundEdit';
import { interpretStrudelDraft, STUDIO_DRAFT_LIMITS, type StudioDraftRuntime } from './strudelDraft';
import { applyStudioGardenEvent, applyStudioSineRange } from './strudelDraftSignal';

const PHRASE_CYCLES = 2;
const EVENT_LIMIT = PHRASE_CYCLES * STUDIO_DRAFT_LIMITS.cycleEvents;

/** The already resolved musical values on a scheduled Strudel onset. */
export interface GardenHap {
    whole?: { begin: { valueOf(): number } } | null;
    duration: { valueOf(): number };
    value: Record<string, unknown>;
}

const rackTag = Symbol('Garden PAT source');
export type ScheduledGardenHap = GardenHap & {
    context: Record<PropertyKey, unknown>;
    setContext(context: Record<PropertyKey, unknown>): ScheduledGardenHap;
};
type RackPattern = { withHaps(map: (haps: ScheduledGardenHap[]) => ScheduledGardenHap[]): unknown };

/** Mark the PAT layer before it is stacked with other players, only while capture is armed. */
export function markGardenRack(rack: RackPattern, armed: () => boolean) {
    return rack.withHaps(haps => armed() ? haps.map(hap => hap.setContext({ ...hap.context, [rackTag]: true })) : haps);
}

/** An orbit number alone cannot distinguish a PAT instrument from a DJ or manual Code layer. */
export function isGardenRackOutput(hap: ScheduledGardenHap, orbit: number) {
    return hap.context[rackTag] === true && hap.value?.orbit === orbit &&
        !(hap.context.dominantTrigger && hap.context.onTrigger);
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function validTempo(bpm: number) {
    return finite(bpm) && bpm >= 40 && bpm <= 240;
}

/** Own one performance, including simultaneous hits and the silent gaps between onsets. */
export function createGardenTake(trackId: InstrumentType, bpm: number, start: number) {
    const end = start + PHRASE_CYCLES;
    const events: GardenPhraseEvent[] = [];
    let unusable = !validTempo(bpm) || !Number.isFinite(start);
    return {
        end,
        add(hap: GardenHap) {
            if (unusable || !hap.whole) return;
            const time = hap.whole.begin.valueOf();
            if (!Number.isFinite(time) || time < start || time >= end) return;
            const value = hap.value;
            const duration = hap.duration.valueOf();
            const note = value.note;
            const sound = typeof value.bank === 'string' && typeof value.s === 'string' ? `${value.bank}_${value.s}` : value.s;
            const sampleIndex = value.n;
            // Frequency-only and nonstandard outputs cannot be faithfully represented by this phrase.
            if ((!finite(note) && typeof note !== 'string' && typeof sound !== 'string' && !finite(sampleIndex)) ||
                (value.freq !== undefined && (!finite(value.freq) || (typeof note !== 'string' && !finite(note)))) ||
                (sampleIndex !== undefined && !finite(sampleIndex)) ||
                !finite(duration) || events.length >= EVENT_LIMIT) {
                unusable = true;
                return;
            }
            const gain = finite(value.gain) ? value.gain : 0.8; // superdough's default event gain
            const velocity = finite(value.velocity) ? value.velocity : 1;
            if (duration <= 0 || gain <= 0 || velocity <= 0) return;
            const controls = captureGardenControls(value);
            events.push(Object.freeze({
                onset: time - start,
                duration: Math.min(duration, end - time),
                ...(finite(note) || typeof note === 'string' ? { note } : {}),
                ...(typeof sound === 'string' ? { sound } : {}),
                ...(finite(sampleIndex) ? { sampleIndex } : {}),
                ...(controls ? {controls} : {}),
                gain, velocity,
            }));
        },
        finish(source: GardenPhrase['source']): GardenPhrase | null {
            if (unusable || !events.length) return null;
            return Object.freeze({
                source, trackId, bpm, cycles: PHRASE_CYCLES,
                events: Object.freeze(events.slice().sort((a, b) => a.onset - b.onset)),
            });
        },
    };
}

type QueryPattern = {
    queryArc(start: number, end: number): (GardenHap & { hasOnset(): boolean })[];
};
const miniValue = (value: number | string) => typeof value === 'string' ? m(value) : value;
const phraseRuntime: StudioDraftRuntime<QueryPattern> = {
    sound: value => core.s(m(value)),
    note: value => core.note(miniValue(value)),
    index: value => core.n(miniValue(value)),
    stack: patterns => core.stack(...patterns),
    slowcat: patterns => core.slowcat(...patterns),
    sineRange: applyStudioSineRange,
    gardenEvent: applyStudioGardenEvent,
    method(pattern, name, value) {
        const methods = pattern as unknown as Record<string, (input: unknown) => QueryPattern>;
        return methods[name].call(pattern, name === 's' || name === 'n' ? miniValue(value) : value);
    },
};

/** Query the bounded Studio grammar once. A live JavaScript expression must use the scheduler tap. */
export function readGardenTrackPhrase(trackId: InstrumentType, source: string, bpm: number): GardenPhrase | null {
    const raw = source.trim();
    if (!raw || raw.length > STUDIO_DRAFT_LIMITS.sourceLength || !validTempo(bpm)) return null;
    let expression = raw;
    if (!raw.startsWith('expr:') && !/[();]/.test(raw) && raw !== 'silence') {
        const synth = { drums: 'square', bass: 'triangle', melody: 'sawtooth', voice: 'sawtooth', fx: 'sine' }[trackId];
        expression = trackId === 'drums' && !/\b[a-g](?:#|b)?\d\b/i.test(raw)
            ? `s(${JSON.stringify(raw)})` : `note(${JSON.stringify(raw)}).s("${synth}")`;
    }
    try {
        const pattern = interpretStrudelDraft(expression, phraseRuntime);
        const take = createGardenTake(trackId, bpm, 0);
        for (const hap of pattern.queryArc(0, take.end)) {
            if (hap.hasOnset()) take.add(hap);
        }
        return take.finish('track');
    } catch {
        return null;
    }
}

/** Wait for two complete cycles, including rests. Reading the clock never starts a transport. */
export function recordGardenPhrase(
    trackId: InstrumentType, bpm: number, signal: AbortSignal,
    readClock: () => number | null,
    subscribe: (next: (hap: GardenHap) => void) => () => void,
): Promise<GardenPhrase | null> {
    const clock = readClock();
    if (signal.aborted || clock === null || !Number.isFinite(clock) || !validTempo(bpm)) return Promise.resolve(null);
    const take = createGardenTake(trackId, bpm, Math.ceil(clock));
    return new Promise(resolve => {
        const unsubscribe = subscribe(hap => take.add(hap));
        const started = performance.now();
        // Include the lead-in cycle and allow a stalled/tab-suspended clock to time out.
        const deadline = (PHRASE_CYCLES + 2) * 240000 / bpm + 1000;
        const poll = setInterval(() => {
            const current = readClock();
            if (current === null || !Number.isFinite(current) || current < clock || performance.now() - started > deadline) close(null);
            else if (current >= take.end) close(take.finish('capture'));
        }, 40);
        function close(result: GardenPhrase | null) {
            clearInterval(poll);
            unsubscribe();
            signal.removeEventListener('abort', cancel);
            resolve(result);
        }
        function cancel() { close(null); }
        signal.addEventListener('abort', cancel, { once: true });
    });
}

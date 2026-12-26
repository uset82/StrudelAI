import { STUDIO_ORBITS } from '../audio/studioMeter';
import { CODE_ORBITS } from '../studio/codeMixerRouting';

export type StudioTrackId = 'drums' | 'bass' | 'melody' | 'voice' | 'fx';

export interface ScheduledHapEvent {
    onset: number;
    duration: number;
    midi: number | null;
    pitchClass: number | null;
    sound: string | null;
    orbit: number | null;
    track: StudioTrackId | null;
    gain: number;
    /** Where the note stands in the score, in bars of the studio's clock. */
    cycle?: number;
}

type Listener = (event: ScheduledHapEvent) => void;
const notes: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const tracks = new Map([...Object.entries(STUDIO_ORBITS), ...Object.entries(CODE_ORBITS)]
    .map(([track, orbit]) => [orbit, track as StudioTrackId]));
const noteName = /^([a-g])([#b♯♭s]?)(-?\d+)?$/iu;

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function pitch(note: unknown, frequency: unknown): number | null {
    if (finite(note)) return note;
    if (typeof note === 'string') {
        const normalized = note.trim().toLowerCase();
        if (normalized && finite(Number(normalized))) return Number(normalized);
        // String operations avoid allocating a match array on the scheduler path.
        if (noteName.test(normalized)) {
            const accidental = normalized[1];
            const sharp = accidental === '#' || accidental === '♯' || accidental === 's';
            const flat = accidental === 'b' || accidental === '♭';
            const octave = normalized.slice(sharp || flat ? 2 : 1);
            return (Number(octave || 0) + 1) * 12 + notes[normalized[0]] + (sharp ? 1 : flat ? -1 : 0);
        }
    }
    return finite(frequency) && frequency > 0 ? 69 + 12 * (Math.log2(frequency) - Math.log2(440)) : null;
}

export function toScheduledHapEvent(value: Record<string, unknown>, onset: number, duration: number): ScheduledHapEvent {
    const midi = pitch(value.note, value.freq);
    const orbit = finite(value.orbit) ? value.orbit : null;
    return {
        onset,
        duration,
        midi,
        pitchClass: midi === null ? null : ((Math.round(midi) % 12) + 12) % 12,
        sound: typeof value.s === 'string' ? value.s : null,
        orbit,
        track: orbit === null ? null : tracks.get(orbit) ?? null,
        gain: finite(value.gain) ? value.gain : 1,
    };
}

/** This feed observes the scheduler. It never owns a transport or an audio context. */
export function createScheduledHapFeed() {
    let listeners: Listener[] = [];
    return {
        get active() { return listeners.length !== 0; },
        subscribe(listener: Listener) {
            // Independent registrations can be removed in either order.
            const registration: Listener = event => listener(event);
            listeners = [...listeners, registration];
            return () => { listeners = listeners.filter(entry => entry !== registration); };
        },
        publish(value: Record<string, unknown>, onset: number, duration: number, cycle?: number) {
            const snapshot = listeners;
            if (!snapshot.length) return;
            let event: ScheduledHapEvent;
            try { event = toScheduledHapEvent(value, onset, duration); }
            catch { return; }
            if (cycle !== undefined) event.cycle = cycle;
            for (let index = 0; index < snapshot.length; index++) {
                try { snapshot[index](event); } catch { /* A visual subscriber cannot interrupt audio. */ }
            }
        },
    };
}

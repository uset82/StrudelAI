import type { InstrumentType } from '@/types/sonic';
import { barBeats } from '../strudel/meter';
import { CODE_STEMS } from './codeMixerRouting';
import type { StudioDraftReach } from './strudelDraft';
import { livePlace, type LiveChange, type LiveTempo } from './liveTake';
import { CODE_CHANNELS, isMixValue, MIX_CONTROLS, type CodeChannel, type MixControl } from './stripControls';

export type SetlistSlotConstraints = {
    key?: string;
    scale?: string;
    maxGain?: number;
    sounds?: string[];
    maxEventsPerBar?: number;
};

/** The limit of a co-pilot slot that a checked pattern goes beyond, in words. The studio and the server share this. */
export function brokenSlotLimit({ loudness, notesPerBar, sounds }: StudioDraftReach, limits: SetlistSlotConstraints): string | null {
    if (limits.maxGain !== undefined && loudness > limits.maxGain + 1e-6) {
        return `Gain ${Number(loudness.toFixed(2))} exceeds the slot maximum of ${limits.maxGain}. Without a gain, a sound plays at 0.8.`;
    }
    const allowed = limits.sounds?.length ? new Set(limits.sounds.map(sound => sound.toLowerCase())) : null;
    const other = allowed && sounds.find(sound => !allowed.has(sound.toLowerCase()));
    if (other) return `Sound “${other}” is not in the slot's allowed sounds (${limits.sounds!.join(', ')}).`;
    if (limits.maxEventsPerBar !== undefined && notesPerBar > limits.maxEventsPerBar) {
        return `This plays up to ${notesPerBar} notes in one bar. The slot allows ${limits.maxEventsPerBar}.`;
    }
    return null;
}

/** `beat` is the place inside the bar (1 when left out). `forBeats` puts the control back after that many beats. */
export type SetlistCue = { beat?: number } & (
    | {
        id: string;
        bar: number;
        label: string;
        kind: 'score';
        source: string;
        origin?: 'user' | 'ai';
    }
    | {
        id: string;
        bar: number;
        label: string;
        kind: 'ramp';
        track: CodeChannel;
        /** The fader when left out. */
        control?: MixControl;
        from: number;
        to: number;
        /** 0 moves the control at once. */
        bars: number;
        forBeats?: number;
        origin?: 'user' | 'ai';
    }
    | {
        id: string;
        bar: number;
        label: string;
        kind: 'gate';
        track: InstrumentType;
        control: 'mute' | 'solo';
        enabled: boolean;
        forBeats?: number;
        origin?: 'user' | 'ai';
    }
    | {
        id: string;
        bar: number;
        label: string;
        kind: 'tempo';
        bpm: number;
        /** 0 jumps on the beat. */
        bars: number;
        origin?: 'user' | 'ai';
    }
    | {
        id: string;
        bar: number;
        label: string;
        kind: 'slot';
        trackId: InstrumentType;
        fillBy?: number;
        constraints?: SetlistSlotConstraints;
        filledSource?: string;
        origin?: 'user' | 'ai';
    }
);

/** "Bar 60, beat 4" */
export function cuePlace(bar: number, beat?: number) {
    return livePlace(bar, beat).replace('bar', 'Bar');
}

/** "for 1 beat", "for 2 bars" */
export function cueLength(beats: number) {
    const bars = beats / barBeats(), [count, unit] = Number.isInteger(bars) ? [bars, 'bar'] : [beats, 'beat'];
    return `for ${count} ${unit}${count === 1 ? '' : 's'}`;
}

const inSteps = (value: unknown, step: number, min: number, max: number) =>
    typeof value === 'number' && Number.isInteger(value / step) && value >= min && value <= max;
/** A place in the bar. The longest bar has 8 quarter notes. */
export const isCueBeat = (value: unknown, beats = 8) => inSteps(value, .25, 1, beats + .75);
export const isCueLength = (value: unknown) => inSteps(value, .25, .25, 64);
export const isRampLength = (value: unknown) => inSteps(value, .0625, 0, 256);
export const isTempo = (value: unknown) => inSteps(value, 1, 40, 240);

/** "Tempo to 174 BPM over 8 bars" */
export const tempoLabel = ({ bpm, bars = 0 }: LiveTempo) => `Tempo to ${bpm} BPM${bars ? ` over ${bars} bar${bars === 1 ? '' : 's'}` : ''}`;
/** A tempo change as it goes into the take log. */
export const tempoChanges = ({ bpm, bars = 0 }: LiveTempo): LiveChange[] => [
    { track: 'tempo', kind: 'bpm', value: bpm }, ...(bars ? [{ track: 'tempo', kind: 'durationBars', value: bars }] : []),
];

export type LiveSetlist = {
    bars: number;
    tailSeconds: number;
    sectionsText: string;
    checkTake?: boolean;
    startMix?: Partial<Record<InstrumentType, number>>;
    cues: SetlistCue[];
};

export const DEFAULT_LIVE_SETLIST: LiveSetlist = {
    bars: 208,
    tailSeconds: 2,
    sectionsText: '',
    checkTake: false,
    cues: [],
};

const VALID_STEMS = new Set<string>(CODE_STEMS);

export function isValidSetlistCue(value: unknown): value is SetlistCue {
    if (!value || typeof value !== 'object') return false;
    const raw = value as Record<string, unknown>;
    if (typeof raw.id !== 'string' || !raw.id.trim()) return false;
    if (typeof raw.bar !== 'number' || !Number.isInteger(raw.bar) || raw.bar < 1 || raw.bar > 4096) return false;
    if (typeof raw.label !== 'string' || !raw.label.trim()) return false;
    if (raw.beat !== undefined && !isCueBeat(raw.beat)) return false;
    if (raw.forBeats !== undefined && !(isCueLength(raw.forBeats) && (raw.kind === 'ramp' || raw.kind === 'gate'))) return false;
    if (raw.kind === 'score') {
        return typeof raw.source === 'string' && raw.source.trim().length > 0;
    }
    if (raw.kind === 'ramp') {
        const control = (raw.control ?? 'volume') as MixControl;
        return (CODE_CHANNELS as unknown[]).includes(raw.track) && MIX_CONTROLS.includes(control) &&
            isMixValue(control, raw.from) && isMixValue(control, raw.to) &&
            (control === 'stutter' ? raw.bars === 0 : isRampLength(raw.bars));
    }
    if (raw.kind === 'gate') {
        return typeof raw.track === 'string' && VALID_STEMS.has(raw.track) &&
            (raw.control === 'mute' || raw.control === 'solo') &&
            typeof raw.enabled === 'boolean';
    }
    if (raw.kind === 'tempo') return isTempo(raw.bpm) && isRampLength(raw.bars);
    if (raw.kind === 'slot') {
        return typeof raw.trackId === 'string' && VALID_STEMS.has(raw.trackId) &&
            (raw.fillBy === undefined || (typeof raw.fillBy === 'number' && Number.isInteger(raw.fillBy) && raw.fillBy >= 1 && raw.fillBy <= 4096));
    }
    return false;
}

export function sortSetlistCues(cues: readonly SetlistCue[]): SetlistCue[] {
    return [...cues].sort((a, b) => a.bar - b.bar || (a.beat ?? 1) - (b.beat ?? 1) || a.id.localeCompare(b.id));
}

export function parseStoredLiveSetlist(raw: string | null): LiveSetlist {
    if (!raw) return { ...DEFAULT_LIVE_SETLIST };
    try {
        const parsed = JSON.parse(raw) as Partial<LiveSetlist> | null;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_LIVE_SETLIST };
        const bars = typeof parsed.bars === 'number' && Number.isInteger(parsed.bars) && parsed.bars >= 1 && parsed.bars <= 4096
            ? parsed.bars : DEFAULT_LIVE_SETLIST.bars;
        const tailSeconds = typeof parsed.tailSeconds === 'number' && Number.isFinite(parsed.tailSeconds) && parsed.tailSeconds >= 0 && parsed.tailSeconds <= 60
            ? parsed.tailSeconds : DEFAULT_LIVE_SETLIST.tailSeconds;
        const sectionsText = typeof parsed.sectionsText === 'string' ? parsed.sectionsText : '';
        const checkTake = Boolean(parsed.checkTake);
        const startMix: Partial<Record<InstrumentType, number>> = {};
        if (parsed.startMix && typeof parsed.startMix === 'object') {
            for (const [k, v] of Object.entries(parsed.startMix)) {
                if (VALID_STEMS.has(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
                    startMix[k as InstrumentType] = v;
                }
            }
        }
        const cues = Array.isArray(parsed.cues) ? sortSetlistCues(parsed.cues.filter(isValidSetlistCue)) : [];
        return {
            bars,
            tailSeconds,
            sectionsText,
            checkTake,
            ...(Object.keys(startMix).length ? { startMix } : {}),
            cues,
        };
    } catch {
        return { ...DEFAULT_LIVE_SETLIST };
    }
}

export function isCheckTake(sections: readonly { bar: number; name: string }[], explicitCheckTake?: boolean): boolean {
    if (explicitCheckTake) return true;
    return sections.length > 0 && sections.every((s) => /^check\b/i.test(s.name.trim()));
}

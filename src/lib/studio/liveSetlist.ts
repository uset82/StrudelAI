import type { InstrumentType } from '@/types/sonic';
import { barBeats } from '../strudel/meter';
import { CODE_STEMS, replaceCodeMixerSections } from './codeMixerRouting';
import { validateStrudelDraft, type StudioDraftReach } from './strudelDraft';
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
    /** Optional locked Bar-1 opening score so staging Bar 9+ cues in the editor never overwrites Bar 1. */
    openingSource?: string;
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
        const openingSource = typeof parsed.openingSource === 'string' && parsed.openingSource.trim()
            ? parsed.openingSource
            : undefined;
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
            ...(openingSource ? { openingSource } : {}),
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

/**
 * Parses either a portable `LiveSetlist` JSON or an MCP `HostedSetlistPlan` JSON in 1 click,
 * validating every score expression with `validateStrudelDraft`.
 */
export function parseImportedSetlistJson(
    rawText: string,
    currentEditorSource: string,
): { ok: true; setlist: Partial<LiveSetlist> & { cues: SetlistCue[]; bpm?: number } } | { ok: false; error: string } {
    let raw: unknown;
    try {
        raw = JSON.parse(rawText);
    } catch {
        return { ok: false, error: 'Setlist JSON is not valid JSON.' };
    }
    if (!raw || typeof raw !== 'object') {
        return { ok: false, error: 'Setlist JSON must be an object.' };
    }
    const obj = raw as Record<string, unknown>;
    const rawPlan = (obj.plan && typeof obj.plan === 'object' ? obj.plan : obj) as Record<string, unknown>;
    if (!Array.isArray(rawPlan.cues)) {
        return { ok: false, error: 'Setlist JSON must contain a cues array.' };
    }

    const bars = typeof rawPlan.bars === 'number' && Number.isInteger(rawPlan.bars) && rawPlan.bars >= 1 && rawPlan.bars <= 4096
        ? rawPlan.bars
        : typeof rawPlan.endBar === 'number' && Number.isInteger(rawPlan.endBar) && rawPlan.endBar >= 1 && rawPlan.endBar <= 4096
            ? rawPlan.endBar
            : undefined;
    const tailSeconds = typeof rawPlan.tailSeconds === 'number' && Number.isFinite(rawPlan.tailSeconds) && rawPlan.tailSeconds >= 0 && rawPlan.tailSeconds <= 60
        ? rawPlan.tailSeconds
        : undefined;
    const bpm = typeof rawPlan.bpm === 'number' && isTempo(rawPlan.bpm) ? rawPlan.bpm : undefined;
    const sectionsText = typeof rawPlan.sectionsText === 'string' ? rawPlan.sectionsText : undefined;
    const openingSource = typeof rawPlan.openingSource === 'string' && rawPlan.openingSource.trim()
        ? rawPlan.openingSource.trim()
        : undefined;

    if (openingSource) {
        const checkedOpening = validateStrudelDraft(openingSource);
        if (!checkedOpening.ok) {
            return { ok: false, error: `Opening Bar 1 score invalid: ${checkedOpening.diagnostics[0].message}` };
        }
    }

    const startMix: Partial<Record<InstrumentType, number>> = {};
    if (rawPlan.startMix && typeof rawPlan.startMix === 'object') {
        for (const [k, v] of Object.entries(rawPlan.startMix as Record<string, unknown>)) {
            if (VALID_STEMS.has(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
                startMix[k as InstrumentType] = v;
            }
        }
    }

    let runningSource = openingSource ?? currentEditorSource;
    const converted: SetlistCue[] = [];
    for (let idx = 0; idx < rawPlan.cues.length; idx++) {
        const item = rawPlan.cues[idx];
        if (isValidSetlistCue(item)) {
            if (item.kind === 'score') {
                const check = validateStrudelDraft(item.source);
                if (!check.ok) return { ok: false, error: `Cue "${item.label}" invalid: ${check.diagnostics[0].message}` };
                runningSource = item.source;
            }
            converted.push(item);
            continue;
        }
        if (!item || typeof item !== 'object') {
            return { ok: false, error: `Cue #${idx + 1} is malformed.` };
        }
        const hc = item as Record<string, unknown>;
        const id = typeof hc.id === 'string' && hc.id.trim() ? hc.id.trim() : `imported-cue-${idx + 1}`;
        const bar = Number(hc.bar);
        const label = typeof hc.label === 'string' && hc.label.trim() ? hc.label.trim() : `Cue @ Bar ${bar}`;
        const beat = hc.beat !== undefined ? Number(hc.beat) : undefined;
        const forBeats = hc.forBeats !== undefined ? Number(hc.forBeats) : undefined;
        if (!Number.isInteger(bar) || bar < 1 || bar > 4096) {
            return { ok: false, error: `Cue "${label}" has invalid bar ${String(hc.bar)}.` };
        }
        if (hc.kind === 'score') {
            let nextSource = typeof hc.source === 'string' ? hc.source : undefined;
            if (!nextSource && Array.isArray(hc.edits)) {
                const spliced = replaceCodeMixerSections(
                    runningSource,
                    hc.edits.map((e: Record<string, unknown>) => ({
                        trackId: String(e.trackId) as InstrumentType,
                        body: String(e.source ?? ''),
                    })),
                );
                if (!spliced.ok) return { ok: false, error: `Cue "${label}" stem splice failed: ${spliced.reason}` };
                nextSource = spliced.source;
            }
            if (!nextSource) return { ok: false, error: `Score cue "${label}" needs source or edits.` };
            const check = validateStrudelDraft(nextSource);
            if (!check.ok) return { ok: false, error: `Cue "${label}" invalid: ${check.diagnostics[0].message}` };
            runningSource = nextSource;
            converted.push({ id, bar, ...(beat && beat !== 1 ? { beat } : {}), label, kind: 'score', source: nextSource, origin: 'user' });
        } else if (hc.kind === 'tempo') {
            const nextBpm = Number(hc.bpm);
            const dur = Number(hc.durationBars ?? hc.bars ?? 0);
            if (!isTempo(nextBpm) || !isRampLength(dur)) return { ok: false, error: `Tempo cue "${label}" has invalid bpm or duration.` };
            converted.push({ id, bar, ...(beat && beat !== 1 ? { beat } : {}), label, kind: 'tempo', bpm: nextBpm, bars: dur, origin: 'user' });
        } else if (hc.kind === 'ramp' && typeof hc.trackId === 'string') {
            const from = Number(hc.from ?? 0.5);
            const to = Number(hc.to ?? 1);
            const dur = Number(hc.durationBars ?? hc.bars ?? 4);
            const cueCandidate: SetlistCue = {
                id,
                bar,
                ...(beat && beat !== 1 ? { beat } : {}),
                ...(forBeats ? { forBeats } : {}),
                label,
                kind: 'ramp',
                track: hc.trackId as CodeChannel,
                from,
                to,
                bars: dur,
                origin: 'user',
            };
            if (!isValidSetlistCue(cueCandidate)) return { ok: false, error: `Ramp cue "${label}" is out of range.` };
            converted.push(cueCandidate);
        } else if (hc.kind === 'mixer' && Array.isArray(hc.operations)) {
            hc.operations.forEach((opRaw: Record<string, unknown>, opIdx: number) => {
                const subId = `${id}-op${opIdx + 1}`;
                const track = String(opRaw.trackId) as CodeChannel;
                if (opRaw.type === 'set_mute' || opRaw.type === 'set_solo') {
                    const control = opRaw.type === 'set_mute' ? 'mute' : 'solo';
                    const enabled = Boolean(opRaw.type === 'set_mute' ? opRaw.muted : opRaw.solo);
                    converted.push({
                        id: subId,
                        bar,
                        ...(beat && beat !== 1 ? { beat } : {}),
                        ...(forBeats ? { forBeats } : {}),
                        label,
                        kind: 'gate',
                        track: track as InstrumentType,
                        control,
                        enabled,
                        origin: 'user',
                    });
                } else if (opRaw.type === 'set_gain' || opRaw.type === 'set_strip') {
                    const control = opRaw.type === 'set_gain' ? 'volume' : (String(opRaw.control) as MixControl);
                    const to = Number(opRaw.type === 'set_gain' ? opRaw.gain : opRaw.value);
                    const dur = Number(opRaw.durationBars ?? 0);
                    const from = opRaw.from !== undefined ? Number(opRaw.from) : to;
                    converted.push({
                        id: subId,
                        bar,
                        ...(beat && beat !== 1 ? { beat } : {}),
                        ...(forBeats ? { forBeats } : {}),
                        label,
                        kind: 'ramp',
                        track,
                        ...(control === 'volume' ? {} : { control }),
                        from,
                        to,
                        bars: dur,
                        origin: 'user',
                    });
                }
            });
        } else {
            return { ok: false, error: `Unsupported cue kind "${String(hc.kind)}" on "${label}".` };
        }
    }

    return {
        ok: true,
        setlist: {
            ...(bars !== undefined ? { bars } : {}),
            ...(tailSeconds !== undefined ? { tailSeconds } : {}),
            ...(sectionsText !== undefined ? { sectionsText } : {}),
            ...(openingSource ? { openingSource } : {}),
            ...(Object.keys(startMix).length ? { startMix } : {}),
            ...(bpm !== undefined ? { bpm } : {}),
            cues: sortSetlistCues(converted),
        },
    };
}

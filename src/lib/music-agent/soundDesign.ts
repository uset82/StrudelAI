import { z } from 'zod';
import type { InstrumentType } from '@/types/sonic';
import type { TrackMap } from '@/lib/music/genreTemplates';

/**
 * Workstation-facing music design primitives.
 *
 * These helpers are pure and server-safe. They turn validated track maps into a
 * clean OLED preview, apply the OLED key/bars/macro context, refine one stem at a
 * time, strip unsafe JavaScript, and estimate headroom before playback.
 */

export const workstationContextSchema = z.object({
    musicalKey: z.string().trim().min(1).max(32).optional(),
    bars: z.number().int().min(1).max(64).optional(),
    knobs: z.record(z.string().max(32), z.number().min(0).max(1)).optional(),
}).strict();

export type WorkstationContext = z.infer<typeof workstationContextSchema>;
export type StemId = InstrumentType;

export const WORKSTATION_STEM_LABELS: Record<StemId, string> = {
    drums: 'Drums',
    bass: 'Bass',
    melody: 'Melody',
    voice: 'Voice',
    fx: 'FX',
};

export const WORKSTATION_STEM_ORDER: StemId[] = ['drums', 'bass', 'melody', 'voice', 'fx'];

const KEY_ROOTS: Record<string, number> = {
    c: 0, 'c#': 1, db: 1, d: 2, 'd#': 3, eb: 3, e: 4, f: 5,
    'f#': 6, gb: 6, g: 7, 'g#': 8, ab: 8, a: 9, 'a#': 10, bb: 10, b: 11,
};
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function normalizeWorkstationContext(raw: unknown): WorkstationContext | null {
    const parsed = workstationContextSchema.safeParse(raw);
    if (!parsed.success) return null;
    const musicalKey = parsed.data.musicalKey ? normalizeMusicalKey(parsed.data.musicalKey) : undefined;
    if (parsed.data.musicalKey && !musicalKey) return null;
    return {
        ...(musicalKey ? { musicalKey } : {}),
        ...(parsed.data.bars ? { bars: parsed.data.bars } : {}),
        ...(parsed.data.knobs ? { knobs: parsed.data.knobs } : {}),
    };
}

export function normalizeMusicalKey(value: string): string | null {
    const match = value.trim().match(/^([A-Ga-g])([#b]?)(?:\s+(major|minor|dorian|phrygian|lydian|mixolydian|locrian))?$/);
    if (!match) return null;
    const root = `${match[1].toUpperCase()}${match[2]}`;
    const mode = (match[3] || 'major').toLowerCase();
    return `${root} ${mode}`;
}

function keyRoot(key: string): { semitone: number; mode: string } | null {
    const normalized = normalizeMusicalKey(key);
    if (!normalized) return null;
    const [root, mode] = normalized.split(' ');
    return { semitone: KEY_ROOTS[root.toLowerCase()] ?? 0, mode: mode || 'major' };
}

export function keySemitoneShift(sourceKey: string, targetKey: string): number {
    const source = keyRoot(sourceKey);
    const target = keyRoot(targetKey);
    if (!source || !target) return 0;
    return target.semitone - source.semitone;
}

function noteToMidi(note: string): { name: string; octave: number; semitone: number } | null {
    const match = note.match(/^([a-g])([#b]?)(-?\d)$/i);
    if (!match) return null;
    const name = `${match[1].toLowerCase()}${match[2]}`;
    const semitone = KEY_ROOTS[name];
    if (semitone === undefined) return null;
    return { name, octave: Number(match[3]), semitone };
}

function midiToNote(semitone: number, octave: number) {
    const normalized = ((semitone % 12) + 12) % 12;
    return `${NOTE_NAMES[normalized].toLowerCase()}${octave}`;
}

export function transposeNote(note: string, semitones: number): string {
    const parsed = noteToMidi(note);
    if (!parsed) return note;
    const absolute = parsed.octave * 12 + parsed.semitone + semitones;
    const octave = Math.floor(absolute / 12);
    return midiToNote(absolute, octave);
}

/** Transpose a chord symbol such as Em, G5, Cmaj7 while keeping its quality suffix. */
export function transposeChordName(chord: string, semitones: number): string {
    const match = chord.match(/^([A-Ga-g])([#b]?)(.*)$/);
    if (!match) return chord;
    const root = `${match[1].toUpperCase()}${match[2]}`;
    const semitone = KEY_ROOTS[root.toLowerCase()];
    if (semitone === undefined) return chord;
    const normalized = ((semitone + semitones) % 12 + 12) % 12;
    return `${NOTE_NAMES[normalized]}${match[3]}`;
}

/** Transpose note tokens inside note(...) and m(...) strings; sample names are untouched. */
export function transposeNoteExpression(code: string, semitones: number): string {
    if (!semitones) return code;
    return code.replace(/\bnote\(\s*(?:m\(\s*)?(['"])(.*?)\1/g, (match, quote, body) => {
        const transposed = String(body).replace(/\b[a-g](?:#|b)?-?\d\b/gi, (token: string) => transposeNote(token, semitones));
        return match.replace(body, transposed);
    });
}

export function transposeTracksToKey(tracks: TrackMap, sourceKey: string, targetKey: string): TrackMap {
    const source = keyRoot(sourceKey);
    const target = keyRoot(targetKey);
    if (!source || !target) return tracks;
    const shift = target.semitone - source.semitone;
    if (shift === 0) return tracks;
    return {
        drums: tracks.drums,
        bass: tracks.bass ? transposeNoteExpression(tracks.bass, shift) : tracks.bass,
        melody: tracks.melody ? transposeNoteExpression(tracks.melody, shift) : tracks.melody,
        voice: tracks.voice ? transposeNoteExpression(tracks.voice, shift) : tracks.voice,
        fx: tracks.fx ? transposeNoteExpression(tracks.fx, shift) : tracks.fx,
    };
}

/** Add the selected macro state without altering structure or other stems. */
export function applyWorkstationKnobs(tracks: TrackMap, knobs: Record<string, number> | undefined): TrackMap {
    if (!knobs) return tracks;
    const append = (code: string | null, suffix: string) => {
        if (!code || code === 'silence' || code.includes(suffix.split('(')[0] + '(')) return code;
        return `${code}${suffix}`;
    };
    const next = { ...tracks };
    const reverb = knobs.reverb;
    const delay = knobs.delay;
    const filter = knobs.filter;
    if (reverb !== undefined && reverb > 0.5) next.melody = append(next.melody, `.room(${(0.12 + reverb * 0.55).toFixed(2)})`);
    if (delay !== undefined && delay > 0.5) next.melody = append(next.melody, `.delay(${(0.08 + delay * 0.32).toFixed(2)})`);
    if (filter !== undefined) {
        const cutoff = Math.round(420 + filter * 3800);
        next.bass = append(next.bass, `.lpf(${cutoff})`);
        next.drums = append(next.drums, `.lpf(${Math.round(180 + filter * 500)})`);
    }
    return next;
}

export function isUnsafeStrudelCode(code: string | null | undefined): boolean {
    if (!code) return false;
    return /(?:\bwindow\b|\bdocument\b|\bcookie\b|\bfetch\b|\beval\b|\bFunction\b|\bprocess\b|\bimport\b|\blocalStorage\b|\bsessionStorage\b|\bXMLHttpRequest\b|\bWebSocket\b|\brequire\b|\bglobalThis\b|<script\b|javascript:)/i.test(code);
}

export function sanitizeStrudelTrack(code: string | null): string | null {
    if (!code) return null;
    const trimmed = code.trim();
    if (!trimmed || trimmed === 'silence') return trimmed || null;
    if (isUnsafeStrudelCode(trimmed)) return null;
    return trimmed;
}

export function scrubUnsafeTracks(tracks: TrackMap): { tracks: TrackMap; removed: StemId[] } {
    const removed: StemId[] = [];
    const next = { ...tracks };
    for (const id of WORKSTATION_STEM_ORDER) {
        const original = next[id];
        if (original == null || !original.trim() || original === 'silence') {
            next[id] = original ?? null;
            continue;
        }
        const safe = sanitizeStrudelTrack(original);
        if (safe === null) {
            removed.push(id);
            next[id] = null;
        } else {
            next[id] = safe;
        }
    }
    return { tracks: next, removed };
}

export function estimateMixPeakDbfs(tracks: TrackMap): number {
    const gains = WORKSTATION_STEM_ORDER
        .map((id) => tracks[id] || '')
        .flatMap((code) => Array.from(code.matchAll(/\.gain\(\s*(\d*\.?\d+)\s*\)/g)).map((match) => Number(match[1])))
        .filter(Number.isFinite);
    const sum = gains.length ? gains.reduce((total, value) => total + value, 0) : 0.8;
    return Math.round(20 * Math.log10(Math.max(0.001, Math.min(16, sum))) * 10) / 10;
}

/** Keep the combined static gain estimate below the -1.0 dBFS release ceiling. */
export function stageHeadroom(tracks: TrackMap): TrackMap {
    const peak = estimateMixPeakDbfs(tracks);
    if (peak <= -1) return tracks;
    const factor = Math.pow(10, -1.15 / 20) / Math.pow(10, peak / 20);
    const scale = (code: string | null) => code
        ? code.replace(/\.gain\(\s*(\d*\.?\d+)\s*\)/g, (_match, raw) => `.gain(${Math.max(0.03, Number(raw) * factor).toFixed(3)})`)
        : code;
    return {
        drums: scale(tracks.drums),
        bass: scale(tracks.bass),
        melody: scale(tracks.melody),
        voice: scale(tracks.voice),
        fx: scale(tracks.fx),
    };
}

export function stemFromPrompt(prompt: string): StemId | null {
    const p = prompt.toLowerCase();
    if (/\b(vocal|voice|choir|singing)\b/.test(p)) return 'voice';
    if (/\b(guitar|riff|melody|lead|keys?|piano|rhodes|synth|chord|pad)\b/.test(p)) return 'melody';
    if (/\b(drums?|beats?|kick|snare|hats?|hi-?hats?|fill|groove|rhythm|percussion)\b/.test(p)) return 'drums';
    if (/\b(bass|sub|low end|bassline)\b/.test(p)) return 'bass';
    if (/\b(fx|effects?|reverb|delay|atmosphere|texture)\b/.test(p)) return 'fx';
    return null;
}

function addDistortion(code: string): string {
    if (/\.distort\(/i.test(code)) {
        return code.replace(/\.distort\(\s*(\d*\.?\d+)\s*\)/gi, () => '.distort(0.18)');
    }
    return `${code}.distort(0.18)`;
}

function addFill(code: string, family: 'aether_rock' | 'tr909' | 'tr808'): string {
    const snare = family === 'aether_rock' ? 'aether_rock_snare' : family === 'tr808' ? 'RolandTR808_sd' : 'RolandTR909_sd';
    const layer = `s('~ ~ ${snare}:2 ~ ~ ${snare}:3 ~ ~').hpf(480).gain(0.5)`;
    return code.trim().startsWith('stack(')
        ? `${code.trim().replace(/\)\s*$/, `, ${layer})`)}`
        : `stack(${code}, ${layer})`;
}

function addDelay(code: string): string {
    const withRoom = /\.room\(/i.test(code) ? code : `${code}.room(0.35)`;
    return /\.delay\(/i.test(withRoom) ? withRoom : `${withRoom}.delay(0.28)`;
}

/**
 * Apply one explicit stem edit from the current context. Every other stem is
 * returned byte-for-byte unchanged by the caller's merge policy.
 */
export function applyStemRefinement(tracks: TrackMap, prompt: string): TrackMap {
    const target = stemFromPrompt(prompt);
    if (!target) return tracks;
    const current = tracks[target];
    if (!current || current === 'silence') return tracks;
    let next = current;
    if (/\b(drop|lower|down)\b.{0,30}\boctave\b|\boctave\b.{0,30}\b(down|lower)\b/i.test(prompt)) {
        next = transposeNoteExpression(next, -12);
    }
    if (/\bmore\b.{0,20}\bdistort|distort(?:ed|ion)?\b/i.test(prompt) && target === 'melody') next = addDistortion(next);
    if (/\b(dub|more)\b.{0,20}\bdelay\b|\bdelay\b/i.test(prompt) && (target === 'melody' || target === 'fx')) next = addDelay(next);
    if (/\bfill\b/i.test(prompt) && target === 'drums') {
        const family = /aether_rock_/i.test(next) ? 'aether_rock' : /RolandTR808/i.test(next) ? 'tr808' : 'tr909';
        next = addFill(next, family);
    }
    return { ...tracks, [target]: next };
}

export function buildDisplayCode(
    tracks: TrackMap,
    options: { bpm?: number; musicalKey?: string; bars?: number } = {},
): string {
    const audible = WORKSTATION_STEM_ORDER
        .map((id) => ({ id, code: tracks[id]?.trim() }))
        .filter((entry): entry is { id: StemId; code: string } => Boolean(entry.code) && entry.code !== 'silence');
    if (audible.length === 0) return 'silence';
    const header = [
        options.bpm ? `${options.bpm} BPM` : null,
        options.musicalKey ? `Key: ${options.musicalKey}` : null,
        options.bars ? `Bars: ${options.bars}` : null,
    ].filter(Boolean).join(' · ');
    const title = header ? `// StrudelAI workstation · ${header}` : '// StrudelAI workstation';
    const body = audible.map((entry, index) => {
        const lines = entry.code.split('\n');
        const indented = lines.map((line) => `  ${line}`).join('\n');
        return `  // ${WORKSTATION_STEM_LABELS[entry.id]}\n${indented}${index < audible.length - 1 ? ',' : ''}`;
    }).join('\n');
    return `${title}\nstack(\n${body}\n)`;
}

export function fiveStemKeysSatisfied(tracks: TrackMap) {
    return WORKSTATION_STEM_ORDER.every((id) => Object.prototype.hasOwnProperty.call(tracks, id));
}

export function workstationResponseFields(
    tracks: TrackMap,
    bpm: number,
    context: WorkstationContext | null | undefined,
    fallbackKey?: string,
) {
    const musicalKey = context?.musicalKey || fallbackKey;
    return {
        displayCode: buildDisplayCode(tracks, { bpm, musicalKey, bars: context?.bars }),
        ...(musicalKey ? { musicalKey } : {}),
        ...(context?.bars ? { bars: context.bars } : {}),
    };
}

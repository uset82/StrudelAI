import type { InstrumentType, SonicSessionState } from '@/types/sonic';
import type { WorkstationStoreState } from '@/store/useWorkstationStore';
import { changeDrumRate, parseDrumRateEdit } from '@/lib/music/stemRate';
import { createDefaultTracks } from './defaultTracks';
import { cleanStrudelStem, extractTopLevelStackItems, repairOffByOneGridSteps } from './strudelCodeHygiene';

const suggestions = {
    hats: 'Add hi-hats', bass: 'Layer a sub bass', melody: 'Add warm chords', echo: 'Echo my voice',
} as const;

export function homeSoundSuggestions(selected: InstrumentType | null, voice: string) {
    const options = selected === 'bass'
        ? [suggestions.hats, suggestions.melody, suggestions.bass]
        : [suggestions.bass, suggestions.hats, suggestions.melody];
    return selected === 'voice' && cleanHomePattern(voice) ? [suggestions.echo, ...options.slice(0, 2)] : options;
}

export function cleanHomePattern(source?: string) {
    const code = source?.trim().replace(/^expr:\s*/i, '').replace(/;+$/, '').trim();
    return !code || /^(?:silence|null|s\(["']~["']\))$/.test(code) ? '' : code;
}

type HomeScore = Pick<WorkstationStoreState, 'code' | 'appliedCode' | 'tracks' | 'activeTakeId' | 'bpm' | 'musicalKey' | 'bars'>;
export function homeScoreMatches(base: HomeScore, current: HomeScore) {
    return base.code === current.code && base.appliedCode === current.appliedCode &&
        base.tracks === current.tracks && base.activeTakeId === current.activeTakeId &&
        base.bpm === current.bpm && base.musicalKey === current.musicalKey && base.bars === current.bars;
}

export function homeAgentContext(score: WorkstationStoreState) {
    const tracks = createDefaultTracks();
    for (const stem of Object.keys(tracks) as InstrumentType[]) {
        tracks[stem] = { ...tracks[stem], pattern: score.tracks[stem],
            muted: score.stemMuted[stem], solo: score.stemSolo[stem], volume: score.stemGain[stem] };
    }
    const state: SonicSessionState = { tracks, bpm: score.bpm, scale: score.musicalKey, isPlaying: score.isPlaying };
    return { source: score.code, state, bpm: score.bpm, workstationContext: {
        musicalKey: score.musicalKey, bars: score.bars, knobs: score.knobs,
    } };
}

const roleNames: Record<InstrumentType, RegExp> = {
    drums: /\b(drums?|beats?|grooves?|rhythm|kick|snare|claps?|hats?|hi[- ]?hats?|shakers?|percussion|bater[ií]a|ritmo)\b/i,
    bass: /\b(bass(?:line)?|sub|bajo)\b/i,
    melody: /\b(melod(?:y|[ií]a)|leads?|chords?|keys|piano|guitars?|guitarra|rhodes|arpeggios?|pads?|acordes)\b/i,
    voice: /\b(voice|vocals?|choir|recording|voz|voces)\b/i,
    fx: /\b(fx|effects?|texture|atmosphere|noise|efectos?)\b/i,
};

export function homeEditTargets(prompt: string, selected: InstrumentType | null): InstrumentType[] {
    const text = prompt.trim();
    if (parseDrumRateEdit(text)) return ['drums'];
    if (!/^(?:(?:please|can you|could you|please could you)\s+)?(?:add|apply|layer|echo|replace|change|humanize|brighten|deepen|make (?:the|my|our|this|these)|a[ñn]ade|agrega|cambia)\b/i.test(text)) return [];
    if (/\b(?:new|another|full|whole|entire|una nueva)\s+(?:song|song section|mix|track|beat|take|canci[oó]n)\b/i.test(text)) return [];
    const requested = text.split(/\b(?:while |but |and )?(?:keep(?:ing)?|preserv(?:e|ing)|leave|without changing)\b/i)[0];
    const targets = (Object.keys(roleNames) as InstrumentType[]).filter(stem => roleNames[stem].test(requested));
    return targets.length ? targets : selected && /\b(this|it|current|selected)\b/i.test(requested) ? [selected] : [];
}

export type HomeStemEdit = { stem: InstrumentType; pattern: string; sound: string };

function normalizeCompare(expr: string): string {
    return expr.replace(/'/g, '"').replace(/\s+/g, '');
}

function isSineSubLayer(expr: string): boolean {
    return /\.(?:s|sound)\(\s*["']sine["']\s*\)/.test(expr);
}

/** Derive a rhythm- and harmony-locked octave-below sine sub layer from an existing bass pattern when present. */
export function buildContextualSubBass(existingBass: string, tonic: string): string | null {
    const raw = cleanHomePattern(existingBass);
    if (!raw) {
        return `note("${tonic}2 ~ [~ ${tonic}2] ${tonic}1").s("sine").lpf(140).release(0.16).gain(0.34)`;
    }
    const items = extractTopLevelStackItems(cleanStrudelStem(raw));
    // Refuse duplicate sub-bass layering if a pure sine sub layer is already present in the bass stack.
    if (items.some(isSineSubLayer)) return null;

    const primary = items[0] ?? '';
    const repairedPrimary = repairOffByOneGridSteps(primary, '4/4');
    const noteMatch = /(?<!\.)\bnote\(\s*(?:m\(\s*)?(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)?\s*\)/.exec(repairedPrimary);
    if (noteMatch) {
        const originalMini = noteMatch[2];
        const hasPitches = /\b[a-g][#b]?-?\d\b/i.test(originalMini);
        if (hasPitches) {
            const subMini = originalMini.replace(/\b([a-g][#b]?)(-?\d)\b/gi, (_, noteName: string, octRaw: string) => {
                const oct = Number(octRaw);
                const subOct = Number.isFinite(oct) ? Math.max(1, Math.min(2, oct - 1)) : 1;
                return `${noteName.toLowerCase()}${subOct}`;
            });
            const timingMods = [...repairedPrimary.matchAll(/\.(?:slow|fast)\(\s*\d+(?:\.\d+)?\s*\)/g)]
                .map(m => m[0])
                .join('');
            return `note(${JSON.stringify(subMini)})${timingMods}.s("sine").lpf(140).release(0.16).gain(0.32)`;
        }
    }

    return `note("${tonic}2 ~ [~ ${tonic}2] ${tonic}1").s("sine").lpf(140).release(0.16).gain(0.34)`;
}

export function makeHomeStemEdit(stem: InstrumentType, source: string, previous: string, layer: boolean): HomeStemEdit | null {
    const sound = cleanHomePattern(source);
    const rawBase = cleanHomePattern(previous);
    if (!sound) return null;
    if (!layer) {
        if (rawBase === sound) return null;
        return { stem, pattern: sound, sound };
    }

    const cleanedBase = rawBase ? cleanStrudelStem(rawBase) : '';
    const baseItems = cleanedBase && cleanedBase !== 'silence' ? extractTopLevelStackItems(cleanedBase) : [];
    const normSound = normalizeCompare(sound);
    if (baseItems.some(item => normalizeCompare(item) === normSound)) return null;
    if (stem === 'bass' && isSineSubLayer(sound) && baseItems.some(isSineSubLayer)) return null;

    const pattern = baseItems.length === 0
        ? sound
        : `stack(\n  ${[...baseItems, sound].join(',\n  ')}\n)`;
    return { stem, pattern, sound };
}

export function suggestedHomeEdit(prompt: string, score: HomeScore): HomeStemEdit | null {
    const drumRate = parseDrumRateEdit(prompt);
    if (drumRate) {
        const pattern = changeDrumRate(score.tracks.drums, drumRate);
        return pattern ? makeHomeStemEdit('drums', pattern, score.tracks.drums, false) : null;
    }
    const tonic = /^([a-g][#b]?)/i.exec(score.musicalKey)?.[1].toLowerCase() ?? 'c';
    if (prompt === suggestions.hats) return makeHomeStemEdit('drums', 's("~ hh [hh ~] hh").gain(0.26)', score.tracks.drums, true);
    if (prompt === suggestions.bass) {
        const sub = buildContextualSubBass(score.tracks.bass, tonic);
        return sub ? makeHomeStemEdit('bass', sub, score.tracks.bass, true) : null;
    }
    if (prompt === suggestions.melody) {
        const key = score.musicalKey.trim();
        const scale = /^[a-g]/i.test(key) ? key.replace(/\s+/g, ':') : 'C:minor';
        return makeHomeStemEdit('melody', `n("[0,2,4] ~ ~ [2,4,6]").scale(${JSON.stringify(scale)}).s("triangle").lpf(1600).gain(0.14)`, score.tracks.melody, true);
    }
    if (/\b(?:echo|delay|reverb)\b/i.test(prompt) && /\b(?:my|the|this|recorded)\s+(?:voice|vocals?|recording)\b/i.test(prompt)) {
        const voice = cleanHomePattern(score.tracks.voice);
        const effect = /\breverb\b/i.test(prompt) ? '.room(0.38)' : '.delay(0.32).delaytime(0.25)';
        return voice && !voice.endsWith(effect) ? makeHomeStemEdit('voice', `(${voice})${effect}`, voice, false) : null;
    }
    return null;
}

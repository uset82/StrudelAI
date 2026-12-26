import type { InstrumentType, SonicSessionState } from '@/types/sonic';
import type { WorkstationStoreState } from '@/store/useWorkstationStore';
import { changeDrumRate, parseDrumRateEdit } from '@/lib/music/stemRate';
import { createDefaultTracks } from './defaultTracks';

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

export function makeHomeStemEdit(stem: InstrumentType, source: string, previous: string, layer: boolean): HomeStemEdit | null {
    const sound = cleanHomePattern(source);
    const base = cleanHomePattern(previous);
    if (!sound || base === sound || (layer && base.includes(sound))) return null;
    const pattern = layer && base && !sound.includes(base) ? `stack(\n  ${base},\n  ${sound}\n)` : sound;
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
    if (prompt === suggestions.bass) return makeHomeStemEdit('bass',
        `note("${tonic}2 ~ [~ ${tonic}2] ${tonic}1").s("sine").release(0.16).gain(0.34)`, score.tracks.bass, true);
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

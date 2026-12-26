import { hasStemPattern, printWorkstationScore, readWorkstationScore } from '@/lib/audio/workstationScore';
import type { InstrumentType } from '@/types/sonic';

const PITCH_NAMES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'] as const;
const ROOT_SEMITONE: Record<string, number> = {
    c: 0, 'c#': 1, db: 1, d: 2, 'd#': 3, eb: 3, e: 4,
    f: 5, 'f#': 6, gb: 6, g: 7, 'g#': 8, ab: 8, a: 9, 'a#': 10, bb: 10, b: 11,
};

function rootOfKey(keyName: string): number {
    const token = /^([a-gA-G][#b]?)/.exec(keyName.trim())?.[1]?.toLowerCase() ?? 'c';
    return ROOT_SEMITONE[token] ?? 0;
}

function shiftPatternPitchLiterals(pattern: string, semitoneDelta: number): string {
    if (!semitoneDelta) return pattern;
    return pattern.replace(
        /\b(note\(\s*(?:m\(\s*)?)(["'])([^"']+)\2/gi,
        (_full, prefix: string, quote: string, body: string) => {
            const shifted = body.replace(/\b([a-gA-G][#b]?)(-?\d)\b/g, (noteToken, pitch: string, octRaw: string) => {
                const pc = ROOT_SEMITONE[pitch.toLowerCase()];
                if (pc === undefined) return noteToken;
                const midi = Math.max(12, Math.min(108, (Number(octRaw) + 1) * 12 + pc + semitoneDelta));
                const nextPc = ((midi % 12) + 12) % 12;
                const nextOct = Math.floor(midi / 12) - 1;
                return `${PITCH_NAMES[nextPc]}${nextOct}`;
            });
            return `${prefix}${quote}${shifted}${quote}`;
        },
    );
}

/** Pure helper: safely apply a synth timbre seed to the targeted melodic/bass stem without touching drums. */
export function applyOledGardenTimbreSeed(
    code: string,
    synth: string,
    selectedStem: InstrumentType | null,
): string {
    const score = readWorkstationScore(code);
    const tonalCandidates: InstrumentType[] = ['melody', 'bass', 'voice', 'fx'];
    const targetStem =
        (selectedStem && selectedStem !== 'drums' && hasStemPattern(score.tracks[selectedStem]) ? selectedStem : null) ??
        tonalCandidates.find((role) => hasStemPattern(score.tracks[role])) ??
        null;

    if (targetStem) {
        const current = score.tracks[targetStem];
        const updated = /\.s\(\s*["'][^"']+["']\s*\)/.test(current)
            ? current.replace(/\.s\(\s*(["'])[^"']+\1\s*\)/, `.s("${synth}")`)
            : `(${current}).s("${synth}")`;
        return printWorkstationScore({ ...score.tracks, [targetStem]: updated }, score.customCode);
    }

    if (/\.s\(\s*["'][^"']+["']\s*\)/.test(code)) {
        return code.replace(/\.s\(\s*(["'])[^"']+\1\s*\)/, `.s("${synth}")`);
    }
    return `${code}\n// seed: ${synth}`;
}

/** Pure helper: transpose tonal stems (never drums) between root keys so rosette selections are audible. */
export function transposeOledScoreToKey(code: string, fromKey: string, toKey: string): string {
    let delta = rootOfKey(toKey) - rootOfKey(fromKey);
    if (delta > 6) delta -= 12;
    if (delta < -6) delta += 12;
    if (delta === 0) return code;

    const score = readWorkstationScore(code);
    const tonalRoles: InstrumentType[] = ['bass', 'melody', 'voice', 'fx'];
    let changed = false;
    const nextTracks = { ...score.tracks };
    for (const role of tonalRoles) {
        if (hasStemPattern(nextTracks[role])) {
            const nextPat = shiftPatternPitchLiterals(nextTracks[role], delta);
            if (nextPat !== nextTracks[role]) {
                nextTracks[role] = nextPat;
                changed = true;
            }
        }
    }
    if (changed) {
        return printWorkstationScore(nextTracks, shiftPatternPitchLiterals(score.customCode, delta));
    }
    return shiftPatternPitchLiterals(code, delta);
}

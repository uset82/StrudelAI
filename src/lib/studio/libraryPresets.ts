import type { TrackMap } from '@/lib/music/genreTemplates';

export interface StudioLibraryPreset {
    name: string;
    bpm: number;
    prompt: string;
    thought: string;
    tracks: TrackMap;
}

export const STUDIO_LIBRARY_TEMPLATES: readonly StudioLibraryPreset[] = [
    {
        name: 'Berlin Industrial Techno',
        bpm: 136,
        prompt: 'Dark Berlin techno with a 909 kick, rolling bass and filtered stabs at 136 BPM',
        thought: 'Loaded 136 BPM Berlin industrial techno with punchy 909 drums, rolling offbeat sub-bass, and dark filtered stabs.',
        tracks: {
            drums: 'stack(s("RolandTR909_bd*4").gain(0.88), s("~ RolandTR909_oh ~ RolandTR909_oh").gain(0.46), s("RolandTR909_hh*8").gain(0.32), s("~ RolandTR909_cp ~ RolandTR909_cp").room(0.28).gain(0.54))',
            bass: 'note("f1 f1 c2 f1 f1 ab1 g1 c2").s("sawtooth").lpf(360).lpq(6).lpenv(2.6).lpdecay(0.16).gain(0.74)',
            melody: 'slowcat(note("f3 ~ ~ ab3 ~ c4 ~ ~"), note("f3 ~ g3 ~ ab3 ~ ~ c4")).s("supersaw").lpf(sine.range(480, 1900).slow(4)).lpq(5).room(0.42).delay(0.28).delaytime(0.33).delayfeedback(0.38).gain(0.44)',
            voice: null,
            fx: 's("pink ~ ~ ~").hpf(2600).attack(0.04).decay(0.26).sustain(0).room(0.62).gain(0.22)',
        },
    },
    {
        name: 'Midnight Rhodes Chill',
        bpm: 86,
        prompt: 'Dusty lo-fi hip hop with warm Rhodes chords, vinyl texture and relaxed drums at 86 BPM',
        thought: 'Loaded 86 BPM dusty lo-fi chillhop with relaxed boom-bap drums, warm sub-bass, Rhodes-style piano voicings, and vinyl texture.',
        tracks: {
            drums: 'stack(s("bd ~ [~ bd] ~").gain(0.76), s("~ sd ~ sd").lpf(3400).gain(0.62), s("hh*8").lpf(5200).gain(0.28))',
            bass: 'slowcat(note("d2 ~ a1 ~"), note("g1 ~ a1 c2")).s("triangle").lpf(320).decay(0.36).sustain(0.45).gain(0.68)',
            melody: 'slowcat(note("d4 f4 a4 c5"), note("g3 bb3 d4 f4")).s("piano").lpf(2400).room(0.46).delay(0.22).delaytime(0.375).delayfeedback(0.26).gain(0.52)',
            voice: null,
            fx: 's("pink*4").hpf(3800).lpf(7200).decay(0.12).sustain(0.05).gain(0.11)',
        },
    },
    {
        name: 'Analog Outrun 1984',
        bpm: 124,
        prompt: 'Retro outrun synthwave with driving analog bass, gated snare and a bright lead at 124 BPM',
        thought: 'Loaded 124 BPM retro outrun synthwave with gated drums, driving eighth-note analog bass, and a bright arpeggiated lead.',
        tracks: {
            drums: 'stack(s("RolandTR808_bd ~ RolandTR808_bd ~").gain(0.84), s("~ RolandTR909_sd ~ RolandTR909_sd").room(0.55).decay(0.28).gain(0.7), s("RolandTR808_hh*8").gain(0.34))',
            bass: 'slowcat(note("a1 a2 a1 a2 a1 a2 a1 a2"), note("f1 f2 f1 f2 g1 g2 g1 g2")).s("square").lpf(620).lpq(4).lpenv(1.8).lpdecay(0.14).gain(0.7)',
            melody: 'slowcat(note("a4 c5 e5 a5 e5 c5 a4 e4"), note("f4 a4 c5 f5 g4 b4 d5 g5")).s("supersaw").lpf(3600).room(0.45).delay(0.3).delaytime(0.25).delayfeedback(0.35).gain(0.46)',
            voice: null,
            fx: 'note("a3 ~ ~ e4").s("triangle").attack(0.15).release(0.6).room(0.9).gain(0.24)',
        },
    },
    {
        name: 'Deep Space Drone',
        bpm: 72,
        prompt: 'Space ambient drone with slowly evolving pads, pitch shimmer and a subtle sub pulse at 72 BPM',
        thought: 'Loaded 72 BPM deep space ambient drone with slowly evolving pads, crystalline shimmer, and a gentle sub pulse.',
        tracks: {
            drums: null,
            bass: 'note("c1 ~ ~ g1").slow(2).s("sine").attack(0.45).decay(1.2).sustain(0.65).release(1.4).lpf(180).gain(0.52)',
            melody: 'slowcat(note("c3 g3 d4 eb4"), note("ab2 eb3 bb3 c4")).slow(2).s("supersaw").attack(0.8).release(1.8).lpf(sine.range(420, 1450).slow(8)).room(0.85).roomsize(4).gain(0.38)',
            voice: null,
            fx: 'note("g5 ~ d6 ~ c6 ~ eb6 ~").slow(2).s("triangle").attack(0.25).release(1.2).room(0.9).delay(0.55).delaytime(0.5).delayfeedback(0.48).gain(0.22)',
        },
    },
];

const EXTRA_QUICK_STYLE_PRESETS: readonly StudioLibraryPreset[] = [
    {
        name: 'Acid House 303',
        bpm: 126,
        prompt: 'Acid house with a resonant 303 bassline and 909 drums',
        thought: 'Loaded 126 BPM acid house with classic 909 four-on-the-floor drums and a squelchy resonant 303 bassline.',
        tracks: {
            drums: 'stack(s("RolandTR909_bd*4").gain(0.86), s("~ RolandTR909_oh ~ RolandTR909_oh").gain(0.45), s("~ RolandTR909_cp ~ RolandTR909_cp").room(0.25).gain(0.56), s("RolandTR909_hh*8").gain(0.3))',
            bass: 'note("e1 e2 e1 g1 a1 e1 bb1 b1").s("sawtooth").lpf(sine.range(280, 2400).slow(2)).lpq(11).lpenv(3.4).lpdecay(0.15).gain(0.74)',
            melody: 'note("~ e4 ~ g4 ~ b3 ~ d4").s("square").lpf(1800).delay(0.32).delaytime(0.375).delayfeedback(0.36).room(0.35).gain(0.36)',
            voice: null,
            fx: null,
        },
    },
    {
        name: 'Deep Melodic House',
        bpm: 122,
        prompt: 'Deep melodic house with a punchy kick, sub bass and warm chords',
        thought: 'Loaded 122 BPM deep melodic house with a punchy four-on-the-floor groove, rolling sub-bass, and warm lush chords.',
        tracks: {
            drums: 'stack(s("bd*4").gain(0.84), s("~ cp ~ cp").room(0.3).gain(0.52), s("~ oh ~ oh").gain(0.4), s("hh*8").gain(0.26))',
            bass: 'slowcat(note("a1 ~ a1 e2 ~ a1 g1 ~"), note("f1 ~ f1 c2 ~ g1 a1 ~")).s("triangle").lpf(340).decay(0.28).sustain(0.45).gain(0.74)',
            melody: 'slowcat(note("a3 c4 e4 g4"), note("f3 a3 c4 e4")).s("piano").lpf(2600).room(0.54).delay(0.26).delaytime(0.375).delayfeedback(0.32).gain(0.5)',
            voice: null,
            fx: 'note("e5 ~ ~ a5").slow(2).s("sine").attack(0.2).release(0.9).room(0.75).delay(0.4).gain(0.22)',
        },
    },
    {
        name: 'Liquid Drum & Bass',
        bpm: 174,
        prompt: 'Liquid drum and bass with rolling breaks and a deep Reese bass at 174 BPM',
        thought: 'Loaded 174 BPM liquid drum and bass with crisp rolling breakbeats, deep Reese bass, and atmospheric piano chords.',
        tracks: {
            drums: 'stack(s("bd ~ ~ ~ ~ bd ~ ~").gain(0.84), s("~ ~ sd ~ ~ ~ sd ~").gain(0.72), s("hh*8").gain(0.34), s("~ [~ hh] ~ [hh hh]").gain(0.26))',
            bass: 'slowcat(note("f1 ~ ~ c2"), note("db1 ~ eb1 ~")).s("supersaw").lpf(380).lpq(4).attack(0.04).sustain(0.75).release(0.35).gain(0.72)',
            melody: 'slowcat(note("f4 ab4 c5 eb5"), note("db4 f4 ab4 c5")).s("piano").lpf(3200).room(0.62).delay(0.34).delaytime(0.375).delayfeedback(0.36).gain(0.46)',
            voice: null,
            fx: 'note("c5 ~ eb5 ~").slow(2).s("triangle").attack(0.3).release(0.9).room(0.8).gain(0.24)',
        },
    },
];

export const STUDIO_QUICK_STYLES: ReadonlyArray<readonly [string, string]> = [
    ['Berlin Techno 909', STUDIO_LIBRARY_TEMPLATES[0].prompt],
    ['Acid House 303', EXTRA_QUICK_STYLE_PRESETS[0].prompt],
    ['Deep Melodic House', EXTRA_QUICK_STYLE_PRESETS[1].prompt],
    ['Lo-Fi Chillhop', STUDIO_LIBRARY_TEMPLATES[1].prompt],
    ['Liquid Drum & Bass', EXTRA_QUICK_STYLE_PRESETS[2].prompt],
    ['Ambient Drone', STUDIO_LIBRARY_TEMPLATES[3].prompt],
];

const ALL_STUDIO_PRESETS: readonly StudioLibraryPreset[] = [
    ...STUDIO_LIBRARY_TEMPLATES,
    ...EXTRA_QUICK_STYLE_PRESETS,
];

function normalizePromptKey(prompt: string): string {
    return prompt.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
}

const PRESET_BY_PROMPT = new Map<string, StudioLibraryPreset>(
    ALL_STUDIO_PRESETS.map((preset) => [normalizePromptKey(preset.prompt), preset]),
);

export function findStudioLibraryPreset(prompt: string): StudioLibraryPreset | undefined {
    return PRESET_BY_PROMPT.get(normalizePromptKey(prompt));
}

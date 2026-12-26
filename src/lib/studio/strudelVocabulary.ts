import { resolveGitHubDrumSample } from '../audio/githubDrumCatalog';
import { isInstrument } from '../audio/instrumentCatalog';
import { BREAKS, CONSOLE_SYNTHS, isBreak } from '../audio/moreSoundCatalog';
import { packSoundTakes } from '../audio/soundPackCatalog';
import { isStudioSoundId, STUDIO_SOUNDS } from '../audio/studioSoundCatalog';
import { WAVETABLES } from '../audio/wavetables';
import { TUNINGS } from './tunings';

/**
 * Every Strudel word that may appear in music written by an assistant, with the values it takes.
 *
 * All checks share this list: the draft parser (`strudelDraft.ts`), the editor bridge, the performer check, the track
 * validator and the assistant's own instructions. A word that is missing here does not play a role in the music, reaches
 * outside of it (files, network, MIDI, output routing) or does nothing in the studio.
 *
 * This file is data. It does not load Strudel, so the server can use it too.
 */

export type NumberRange = readonly [min: number, max: number];

/** A sound control such as `lpf`: a number in a range, or one of some words. */
export interface ControlSpec {
    range?: NumberRange;
    whole?: true;
    words?: readonly string[];
    /** The controls that further values set: `.lpf("800:5")` is a cutoff and a resonance. */
    then?: readonly string[];
}

export const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ae', 'aa', 'oe', 'ue', 'y', 'uh', 'un', 'en', 'an', 'on'] as const;
const WARPS = ('asym mirror bendp bendm bendmp sync quant fold pwm orbit spin chaos primes binary brownian reciprocal wormhole logistic sigmoid fractal flip').split(' ');
const SECONDS: NumberRange = [0, 16];
const SHARE: NumberRange = [0, 1];
const HERTZ: NumberRange = [20, 20000];

/** Names on the left are spellings of one control. */
const CONTROL_ROWS: ReadonlyArray<readonly [names: string, spec: ControlSpec]> = [
    // How loud. The three multiply, so a draft is also checked for their product.
    ['gain', { range: [0, 3] }],
    ['velocity', { range: [0, 2] }],
    ['postgain', { range: [0, 2] }],
    ['pan', { range: [-1, 1] }],
    // The shape of each note
    ['attack att', { range: SECONDS }],
    ['decay dec', { range: SECONDS }],
    ['sustain sus', { range: SHARE }],
    ['release rel', { range: SECONDS }],
    ['adsr', { range: SECONDS, then: ['decay', 'sustain', 'release'] }],
    ['ad', { range: SECONDS, then: ['decay'] }],
    ['ds', { range: SECONDS, then: ['sustain'] }],
    ['ar', { range: SECONDS, then: ['release'] }],
    ['clip legato', { range: [0.01, 8] }],
    // Filters and their envelopes
    ['lpf lp cutoff ctf', { range: HERTZ, then: ['lpq', 'lpenv'] }],
    ['hpf hp hcutoff', { range: HERTZ, then: ['hpq', 'hpenv'] }],
    ['bpf bp bandf', { range: HERTZ, then: ['bpq', 'bpenv'] }],
    ['lpq resonance hpq hresonance bpq bandq', { range: [0, 24] }],
    ['lpenv lpe hpenv hpe bpenv bpe', { range: [-8, 8] }],
    ['lpattack lpa hpattack hpa bpattack bpa', { range: SECONDS }],
    ['lpdecay lpd hpdecay hpd bpdecay bpd', { range: SECONDS }],
    ['lpsustain lps hpsustain hps bpsustain bps', { range: SHARE }],
    ['lprelease lpr hprelease hpr bprelease bpr', { range: SECONDS }],
    ['fanchor', { range: SHARE }],
    ['ftype', { range: [0, 2], whole: true, words: ['12db', '24db', 'ladder'] }],
    ['djf', { range: SHARE }],
    ['vowel', { words: VOWELS }],
    // Pitch movement
    ['penv', { range: [-48, 48] }],
    ['pattack patt pdecay pdec prelease prel', { range: SECONDS }],
    ['psustain psus pcurve panchor', { range: SHARE }],
    ['vib vibrato v', { range: [0, 40], then: ['vibmod'] }],
    ['vibmod vmod', { range: [0, 24] }],
    // Synths
    ['fm fmi', { range: [0, 16], then: ['fmh'] }],
    ['fmh', { range: [0.125, 16] }],
    ['fmattack fmdecay fmrelease', { range: SECONDS }],
    ['fmsustain', { range: SHARE }],
    ['fmenv', { words: ['lin', 'exp'] }],
    ['fmwave', { words: ['sine', 'square', 'sawtooth', 'triangle'] }],
    ['unison', { range: [1, 16], whole: true }],
    ['detune det', { range: [-24, 24] }],
    ['spread', { range: SHARE }],
    ['pw', { range: SHARE, then: ['pwrate', 'pwsweep'] }],
    ['pwrate', { range: [0, 20] }],
    ['pwsweep', { range: SHARE }],
    ['noise', { range: SHARE }],
    ['density', { range: SHARE }],
    // Wavetable synths: a place in the table, and the way each wave is bent
    ['wt wavetablePosition warp wavetableWarp', { range: SHARE }],
    ['wtenv warpenv', { range: [-1, 1] }],
    ['wtattack wtatt wtdecay wtdec wtrelease wtrel warpattack warpatt warpdecay warpdec warprelease warprel', { range: SECONDS }],
    ['wtsustain wtsus warpsustain warpsus wtdepth warpdepth wtskew warpskew wtphaserand', { range: SHARE }],
    ['wtrate warprate', { range: [0, 40] }],
    ['wtsync warpsync', { range: [0, 64] }],
    ['wtshape warpshape', { words: ['tri', 'sine', 'ramp', 'saw', 'square'] }],
    ['warpmode', { words: WARPS }],
    // Console synths. Slides and jumps are in Hz, one unit of a slide is 500 Hz a second.
    ['slide deltaSlide', { range: [-50, 50] }],
    ['pitchJump', { range: [-4000, 4000] }],
    ['pitchJumpTime lfo', { range: [0, 4] }],
    ['curve', { range: [0, 3] }],
    ['zrand zcrush zdelay', { range: SHARE }],
    ['znoise', { range: [0, 20] }],
    ['zmod', { range: [0, 1000] }],
    // Recordings
    ['speed', { range: [-8, 8] }],
    ['begin end loopBegin loopb loopEnd loope', { range: SHARE }],
    ['loop', { range: SHARE, whole: true }],
    ['cut', { range: [0, 64], whole: true }],
    ['stretch', { range: [0.25, 4] }],
    ['nudge', { range: [-0.05, 0.2] }],
    // Space
    ['room', { range: SHARE, then: ['roomsize'] }],
    ['roomsize rsize size sz', { range: [0, 10] }],
    ['roomfade rfade', { range: [0, 10] }],
    ['roomlp rlp roomdim rdim', { range: HERTZ }],
    ['delay', { range: SHARE, then: ['delaytime', 'delayfeedback'] }],
    ['delaytime delayt dt', { range: [0.01, 2] }],
    ['delaysync', { range: [0.01, 2] }],
    ['delayfeedback delayfb dfb', { range: [0, 0.85] }],
    ['dry', { range: SHARE }],
    // Dirt
    ['distort dist', { range: [0, 5], then: ['distortvol', 'distorttype'] }],
    ['distortvol distvol', { range: SHARE }],
    ['distorttype disttype', { words: ['scurve', 'soft', 'hard', 'cubic', 'diode', 'asym', 'fold', 'sinefold', 'chebyshev'] }],
    ['scurve soft hard cubic diode asym fold sinefold chebyshev', { range: [0, 5], then: ['distortvol'] }],
    ['shape', { range: [0, 0.95] }],
    ['crush', { range: [1, 16] }],
    ['coarse', { range: [1, 64] }],
    ['compressor', { range: [-60, 0], then: ['compressorRatio', 'compressorKnee', 'compressorAttack', 'compressorRelease'] }],
    ['compressorRatio', { range: [1, 20] }],
    ['compressorKnee', { range: [0, 40] }],
    ['compressorAttack compressorRelease', { range: SHARE }],
    // Movement
    ['phaser phaserrate ph', { range: [0.01, 20], then: ['phaserdepth', 'phasercenter', 'phasersweep'] }],
    ['phaserdepth phd phasdp', { range: SHARE }],
    ['phasercenter phc', { range: HERTZ }],
    ['phasersweep phs', { range: [0, 10000] }],
    ['tremolo trem', { range: [0, 40], then: ['tremolodepth', 'tremoloskew', 'tremolophase'] }],
    ['tremolosync tremsync', { range: [0.01, 64], then: ['tremolodepth', 'tremoloskew', 'tremolophase'] }],
    ['tremolodepth tremdepth tremoloskew tremskew tremolophase tremphase', { range: SHARE }],
    ['tremoloshape tremshape', { words: ['tri', 'square', 'sine', 'saw', 'ramp'] }],
    // Duck other stems, "bass" or "bass:melody". Their outputs are 96 drums, 97 bass, 98 melody, 99 voice and 100 fx.
    ['duck duckorbit', { range: [96, 100], whole: true, words: ['drums', 'bass', 'melody', 'voice', 'fx'], then: ['duck', 'duck', 'duck'] }],
    ['duckdepth duckonset duckons', { range: SHARE }],
    ['duckattack duckatt', { range: [0.001, 4] }],
];

const splitRows = <T>(rows: ReadonlyArray<readonly [string, T]>) =>
    new Map(rows.flatMap(([names, spec]) => names.split(' ').map(name => [name, spec] as const)));

/** `.lpf(800)`, `.lpf("<400 800>")`, `.lpf(sine.range(400, 800).slow(4))`: shape the sound. */
export const SOUND_CONTROLS: ReadonlyMap<string, ControlSpec> = splitRows(CONTROL_ROWS);

export type ArgSpec =
    /** A number or a text pattern of numbers. `moving`: a signal such as sine works too, without .segment(8). */
    | { kind: 'number'; range: NumberRange; whole?: true; moving?: true }
    /** One plain number. */
    | { kind: 'constant'; range: NumberRange }
    /** Where something happens: "x ~ x x" or "1 0 1 1". */
    | { kind: 'steps' }
    /** What to do to the pattern: `x => x.rev()`, or just `rev`. */
    | { kind: 'change' }
    | { kind: 'words'; words: readonly string[] }
    | { kind: 'scale' }
    | { kind: 'chord' }
    | { kind: 'notes' };

/** What a function does to the number of notes per cycle. `strudelDraft.ts` keeps an upper limit. */
export type Growth =
    | 'same'
    /** Only some of the time stays. */
    | 'masked'
    /** The first argument is a speed. */
    | 'faster' | 'slower'
    /** Every note becomes that many: inside its own time, or as copies at other times. */
    | 'times' | 'copies'
    /** A new rhythm: that many hits or steps, or the steps of the last argument. */
    | 'grid' | 'steps'
    /** The first argument picks single notes out of each chord. */
    | 'pick'
    /** A part of the pattern repeats, and it can be the busiest one. */
    | 'gathers'
    /** The pattern gets less room. */
    | 'squeezed'
    /** The changed pattern joins the original, replaces it, or takes over for some notes, some of the time or whole cycles. */
    | 'joins' | 'layers' | 'sometimes' | 'turns' | 'swaps'
    /** The change sees the pattern slower, or faster. */
    | 'inside' | 'outside'
    /** A chord symbol becomes several notes. */
    | 'chords';

export interface FunctionSpec {
    args: readonly ArgSpec[];
    /** The last argument may repeat: `superimpose(x => ..., x => ...)`. */
    many?: true;
    /** The first two arguments are a beginning and an end. */
    window?: true;
    growth?: Growth;
    /** When the result starts over: after so many times the pattern's own length, or when both have come round. */
    repeats?: 'times' | 'meets' | 2;
    /** For sounds only, not for numbers and signals. */
    sounds?: true;
}

const change: ArgSpec = { kind: 'change' };
const steps: ArgSpec = { kind: 'steps' };
const share: ArgSpec = { kind: 'number', range: SHARE };
/** Strudel divides by zero when nothing is left. */
const shift: ArgSpec = { kind: 'number', range: [0, 0.95] };
const chance: ArgSpec = { kind: 'number', range: SHARE, moving: true };
const time: ArgSpec = { kind: 'number', range: [-64, 64] };
const factor: ArgSpec = { kind: 'number', range: [0.0625, 64] };
const count: ArgSpec = { kind: 'number', range: [1, 64], whole: true };
const hits: ArgSpec = { kind: 'number', range: [-64, 64], whole: true };
const edge: ArgSpec = { kind: 'constant', range: SHARE };

const FUNCTION_ROWS: ReadonlyArray<readonly [names: string, spec: FunctionSpec]> = [
    // Speed and position
    ['fast', { args: [factor], growth: 'faster' }],
    ['hurry', { args: [factor], growth: 'faster', sounds: true }],
    ['slow', { args: [factor], growth: 'slower' }],
    ['early late', { args: [time] }],
    ['rev press', { args: [] }],
    ['palindrome', { args: [], repeats: 2 }],
    ['brak', { args: [], growth: 'squeezed', repeats: 2 }],
    ['pressBy', { args: [shift] }],
    ['swing', { args: [count] }],
    ['swingBy', { args: [shift, count] }],
    ['iter iterBack', { args: [count], repeats: 'times' }],
    ['ribbon rib', { args: [time, factor], growth: 'gathers' }],
    ['linger', { args: [{ kind: 'number', range: [0.0625, 1] }], growth: 'gathers' }],
    ['zoom', { args: [edge, edge], window: true }],
    ['compress', { args: [edge, edge], window: true, growth: 'squeezed' }],
    ['fastGap', { args: [factor], growth: 'squeezed' }],
    ['repeatCycles', { args: [count], repeats: 'times' }],
    // Rhythm
    ['struct', { args: [steps], growth: 'steps' }],
    ['mask', { args: [steps], growth: 'masked' }],
    ['euclid', { args: [hits, count], growth: 'grid' }],
    ['euclidRot', { args: [hits, count, hits], growth: 'grid' }],
    ['euclidLegato', { args: [count, count], growth: 'grid' }],
    ['segment seg', { args: [factor], growth: 'grid' }],
    ['ply', { args: [count], growth: 'times' }],
    ['chop striate', { args: [count], growth: 'times', sounds: true }],
    ['slice splice', { args: [count, { kind: 'number', range: [0, 63], whole: true }], growth: 'steps', sounds: true }],
    ['loopAt', { args: [factor], growth: 'slower', sounds: true }],
    ['fit', { args: [], sounds: true }],
    ['shuffle', { args: [count] }],
    ['scramble', { args: [count], growth: 'gathers' }],
    ['arp', { args: [{ kind: 'number', range: [0, 31], whole: true }], growth: 'pick' }],
    // A filter that snaps open on each note
    ['acidenv', { args: [chance], sounds: true }],
    // Chance
    ['degradeBy undegradeBy', { args: [chance] }],
    ['degrade undegrade', { args: [] }],
    ['sometimesBy someCyclesBy', { args: [chance, change], growth: 'sometimes' }],
    ['sometimes often rarely almostNever almostAlways always never someCycles', { args: [change], growth: 'sometimes' }],
    // Variation
    ['every firstOf lastOf', { args: [count, change], growth: 'swaps', repeats: 'meets' }],
    ['fastChunk', { args: [count, change], growth: 'turns', repeats: 'meets' }],
    ['chunk chunkBack', { args: [count, change], growth: 'turns', repeats: 'times' }],
    ['when', { args: [steps, change], growth: 'turns' }],
    ['within', { args: [edge, edge, change], window: true, growth: 'sometimes' }],
    ['inside', { args: [factor, change], growth: 'inside' }],
    ['outside', { args: [factor, change], growth: 'outside' }],
    ['apply', { args: [change], growth: 'layers' }],
    ['layer', { args: [change], many: true, growth: 'layers' }],
    ['superimpose', { args: [change], many: true, growth: 'joins' }],
    ['off', { args: [time, change], growth: 'joins' }],
    ['jux', { args: [change], growth: 'joins', sounds: true }],
    ['juxBy', { args: [chance, change], growth: 'joins', sounds: true }],
    ['echo', { args: [count, time, share], growth: 'copies', sounds: true }],
    ['stut', { args: [count, share, time], growth: 'copies', sounds: true }],
];

/** `.fast(2)`, `.every(4, x => x.rev())`: change when and how often things happen. */
export const PATTERN_FUNCTIONS: ReadonlyMap<string, FunctionSpec> = splitRows(FUNCTION_ROWS);

const HARMONY_ROWS: ReadonlyArray<readonly [names: string, spec: FunctionSpec]> = [
    ['scale', { args: [{ kind: 'scale' }] }],
    ['transpose trans', { args: [{ kind: 'number', range: [-48, 48], whole: true, moving: true }] }],
    ['scaleTranspose scaleTrans strans', { args: [{ kind: 'number', range: [-28, 28], whole: true, moving: true }] }],
    ['rootNotes', { args: [{ kind: 'number', range: [0, 8], whole: true }] }],
    ['voicing', { args: [], growth: 'chords' }],
    // How the next .voicing() places the chord. The smaller dictionaries know few chords and stay silent on the others.
    ['dict', { args: [{ kind: 'words', words: ['ireal', 'ireal-ext'] }] }],
    ['anchor', { args: [{ kind: 'notes' }] }],
    ['mode', { args: [{ kind: 'words', words: ['below', 'above', 'duck', 'root'] }] }],
    ['offset', { args: [{ kind: 'number', range: [-12, 12], whole: true }] }],
];

/** Harmony. These turn step numbers and chord symbols into notes. */
export const HARMONY_FUNCTIONS: ReadonlyMap<string, FunctionSpec> = splitRows(HARMONY_ROWS);

/** Arithmetic. On a sound it needs to know which value: `.add(note(12))`. */
export const ARITHMETIC = ['add', 'sub', 'mul', 'div'] as const;
/** On numbers and signals only: `sine.range(200, 800)`. */
export const VALUE_FUNCTIONS = ['range', 'rangex', 'range2', 'round', 'floor', 'ceil'] as const;

/** Moving numbers, with the values they pass through. */
export const SIGNALS: ReadonlyMap<string, NumberRange> = new Map<string, NumberRange>([
    ...['sine', 'cosine', 'saw', 'isaw', 'tri', 'itri', 'square', 'rand', 'perlin', 'berlin'].map(name => [name, [0, 1]] as const),
    ...['sine2', 'cosine2', 'saw2', 'isaw2', 'tri2', 'itri2', 'square2', 'rand2'].map(name => [name, [-1, 1]] as const),
]);
/** Signals that need a size: `irand(8)` gives whole numbers from 0 to 7, `run(8)` counts from 0 to 7 in each cycle. */
export const SIZED_SIGNALS = ['irand', 'run'] as const;

/** Where a pattern begins. */
export const SOURCES = ['s', 'sound', 'note', 'n', 'chord', 'freq'] as const;
/** Several patterns at once, one per cycle, squeezed into one cycle, or one picked at random. */
export const GROUPS = ['stack', 'slowcat', 'cat', 'fastcat', 'sequence', 'seq', 'randcat'] as const;
/** Patterns with a length: `arrange([8, a], [16, b])` in cycles, `timeCat([3, a], [1, b])` inside one cycle. */
export const TIMED_GROUPS = ['arrange', 'timeCat', 'timecat', 'stepcat'] as const;

/** Every function and method an assistant may write, for checks that only look at names. */
export const STUDIO_FUNCTION_NAMES: readonly string[] = [...new Set([
    ...SOURCES, ...GROUPS, ...TIMED_GROUPS, 'silence', 'm',
    ...SOUND_CONTROLS.keys(), ...PATTERN_FUNCTIONS.keys(), ...HARMONY_FUNCTIONS.keys(),
    ...ARITHMETIC, ...VALUE_FUNCTIONS, ...SIGNALS.keys(), ...SIZED_SIGNALS,
])];

const MIXER_HINT = 'The mixer gives every stem its own output.';
const TEMPO_HINT = 'The tempo belongs in the bpm field, not in the pattern.';
const PREFIX_HINT = 'Use it as a prefix function, such as stack(a, b) or slowcat(a, b).';
const DISPLAY_HINT = 'It shows or measures the sound and does not change the music.';
/** Strudel words that assistants often write, and what to write instead. */
const REFUSED: Readonly<Record<string, string>> = {
    bank: 'Write the full sound name, such as s("RolandTR909_bd").',
    orbit: MIXER_HINT, channels: MIXER_HINT, ch: MIXER_HINT,
    cpm: TEMPO_HINT, cps: TEMPO_HINT, setcpm: TEMPO_HINT, setcps: TEMPO_HINT, setCpm: TEMPO_HINT, setCps: TEMPO_HINT,
    stack: PREFIX_HINT, slowcat: PREFIX_HINT, cat: PREFIX_HINT, fastcat: PREFIX_HINT, seq: PREFIX_HINT, arrange: PREFIX_HINT,
    analyze: DISPLAY_HINT, scope: DISPLAY_HINT, pianoroll: DISPLAY_HINT, punchcard: DISPLAY_HINT, spectrum: DISPLAY_HINT,
    color: DISPLAY_HINT, log: DISPLAY_HINT,
    slider: 'Use a number or a signal such as sine.range(0, 1).slow(4).',
    samples: 'Use the sounds the studio already has.',
    reverb: 'Use room(0.4).', volume: 'Use gain(0.8).', amp: 'Use gain(0.8).',
    lowpass: 'Use lpf(800).', highpass: 'Use hpf(200).', bandpass: 'Use bpf(800).',
    chorus: 'Use unison(3) with s("supersaw"), or superimpose(x => x.add(note(0.1))).',
    voicings: 'Use chord("<C Am>").voicing().',
    range: 'It belongs on a signal, such as sine.range(200, 800).',
};

/** What to write instead of a word that is not in the vocabulary. Empty when there is nothing to suggest. */
export const adviceFor = (name: string): string => Object.prototype.hasOwnProperty.call(REFUSED, name) ? REFUSED[name] : '';

/** What to say about a word that is not in the vocabulary. */
export const refusalFor = (name: string): string => `“${name}” isn’t available in Studio drafts. ${adviceFor(name)}`.trimEnd();

// ---- The same list for an assistant to read ----

const describeControl = ([names, { range, words, then }]: readonly [string, ControlSpec]) => {
    const values = [range?.join('..'), words?.join('|')].filter(Boolean).join(' or ');
    return `${names.replaceAll(' ', '/')} ${values}${then ? ` (or "${[names.split(' ')[0], ...then].join(':')}")` : ''}`;
};
const describeArg = (spec: ArgSpec) => spec.kind === 'words' ? spec.words.join('|') : spec.kind === 'steps' ? '"x ~ x"'
    : spec.kind === 'number' || spec.kind === 'constant' ? `${spec.range.join('..')}` : spec.kind;
const describeFunction = ([names, { args, many }]: readonly [string, FunctionSpec]) =>
    `${names.replaceAll(' ', '/')}(${args.map(describeArg).join(', ')}${many ? ', …' : ''})`;

/** Everything a stem may contain, for the instructions of an assistant. */
export const STRUDEL_GUIDE = [
    'One cycle is one bar. It is in 4/4 unless the code begins with a line such as // METER 3/4 or // METER 7/8. Keep that line, and fill each bar with its beats.',
    'A stem is one Strudel expression. It begins with s("bd*4"), note("c2 ~ eb2 g2"), n("0 2 4").scale("C:minor"), chord("<Am7 Dm7>").voicing() or freq("220 330"), or it is silence.',
    'Combine up to eight parts: stack(a, b) together, slowcat(a, b) or cat(a, b) one per bar, fastcat(a, b) all inside one bar, randcat(a, b) one at random, arrange([4, a], [8, b]) for so many bars each, timeCat([3, a], [1, b]) by weight inside one bar. They are prefix functions, never methods.',
    'A value is a number, a text pattern such as "<400 800>*2 [1 2 3]" or "bd(3,8) hh*4 ~ cp?", or a signal such as sine.range(200, 800).slow(4). Signals from 0 to 1: sine, cosine, saw, tri, square, rand, perlin; with a 2, such as sine2, from -1 to 1; irand(8) gives whole numbers from 0 to 7, run(8) counts them in one bar.',
    `Sound controls and their values: ${CONTROL_ROWS.map(describeControl).join('; ')}.`,
    `Time, rhythm and variation, where change is a function such as x => x.fast(2): ${FUNCTION_ROWS.map(describeFunction).join(', ')}.`,
    `Harmony: ${HARMONY_ROWS.map(describeFunction).join(', ')}. A scale is a root and a name: "C:minor", "F#3:major:pentatonic", "D:dorian". Finer tunings: rast, bayati, saba, sikah, hijaz, slendro, yaman, bhairav, quarter:tones.`,
    'Calculate on a sound with .add(note(12)), .sub(note(12)) or .mul(gain(0.5)), and on numbers with .add(7), .range(200, 800), .round(), .floor() or .ceil().',
    `Synths: sine, triangle, sawtooth, square, pulse, supersaw, noise from pink, white, brown and crackle. .acidenv(0.8) on a sawtooth makes an acid bass. Wavetables, where .wt(sine.slow(4)) moves from the first sound to the last: ${Object.entries(WAVETABLES).map(([name, { about }]) => `${name} (${about})`).join(', ')}. Sounds of old consoles: ${CONSOLE_SYNTHS.join(', ')}.`,
    `Drum breaks of two bars: ${Object.entries(BREAKS).map(([name, { about }]) => `${name} (${about})`).join(', ')}. Loop one with s("break_jungle").loopAt(2), or play its sixteen eighth notes in any order with s("break_jungle").splice(16, "0 1 2 5 4 3 6 7").`,
    'A sound whose name begins with my_ is the musician\'s own recording. Use one only if the request, the code or ownSounds names it: s("my_loop").loopAt(2) fits a loop of two bars to the tempo.',
    'Limits per stem: 4096 characters, 128 notes in one bar, and gain × velocity × postgain up to 3. There is no JavaScript besides these functions, no .bank(), .orbit(), samples() or tempo call.',
].join('\n');

// ---- Sounds ----

const SYNTHS = new Set(['sine', 'square', 'triangle', 'sawtooth', 'supersaw', 'pulse', 'pink', 'white', 'brown', 'crackle', 'sbd', 'tri', 'saw', ...CONSOLE_SYNTHS, ...Object.keys(WAVETABLES)]);
const STUDIO_DRUMS = /^(?:bd|sd|sn|cp|hh|oh|rd|rim|crash|cr|cymbal|ride|tom|cb|cowbell|clave|perc|shaker|tamb|kick|snare|clap|hat|hihat|RolandTR(?:808|909)_(?:bd|sd|cp|hh|oh|rd|rim|cb|perc))$/i;

/** Whether the studio can play `s("name")`, and that recording of it. Extra numbers wrap around, except in the studio's own kits. */
/** A recording of the musician's own. Only their browser knows which ones there are. */
export const isOwnSound = (name: string) => /^my_[a-z0-9_]{1,36}$/.test(name);
export function isPlayableSound(name: string, index = 0): boolean {
    if (isStudioSoundId(name)) return index < STUDIO_SOUNDS[name].variants;
    return SYNTHS.has(name.toLowerCase()) || STUDIO_DRUMS.test(name) || isInstrument(name) || isBreak(name)
        || packSoundTakes(name) !== undefined || resolveGitHubDrumSample(name) !== null;
}

// ---- Harmony names ----

/** Everyday spellings of chord symbols, by the symbol in Strudel's chord dictionary. */
export const CHORD_SPELLINGS: Readonly<Record<string, string>> = {
    '^': 'maj', '^7': 'maj7', '^9': 'maj9', '^13': 'maj13', '^7#11': 'maj7#11', '^7#5': 'maj7#5', '^9#11': 'maj9#11',
    '-': 'min', '-6': 'min6', '-7': 'min7', '-9': 'min9', '-11': 'min11', '-7b5': 'min7b5', '-^7': 'mM7 mmaj7 mMaj7',
    o: 'dim', o7: 'dim7', '7#5': 'aug7', '2': 'sus2', sus: 'sus4', '7sus': '7sus4', '9sus': '9sus4', '13sus': '13sus4',
};
/** The symbols of that dictionary that text patterns can hold: a "+" or a "/" means something else there. */
const CHORD_SYMBOLS = new Set([
    ...'2 5 6 7 9 11 13 69 add9 o h sus ^ - ^7 -7 7sus h7 o7 ^9 ^13 ^7#11 ^9#11 ^7#5 -6 -69 -^7 -^9 -9 -add9 -11 -7b5 h9 -b6 -#5'.split(' '),
    ...'7b9 7#9 7#11 7b5 7#5 9#11 9b5 9#5 7b13 7#9#5 7#9b5 7#9#11 7b9#11 7b9b5 7b9#5 7b9#9 7b9b13 7alt 13#11 13b9 13#9'.split(' '),
    ...'7b9sus 7susadd3 9sus 13sus 7b13sus aug M m M7 m7 M9 M13 M7#11 M9#11 M7#5 m6 m69 m^7 -M7 m^9 -M9 m9 madd9 m11 m7b5 mb6 m#5'.split(' '),
    ...Object.values(CHORD_SPELLINGS).flatMap(names => names.split(' ')), '',
]);

export function isChordSymbol(text: string): boolean {
    const match = /^[A-G][b#]*(.*)$/.exec(text);
    return match !== null && CHORD_SYMBOLS.has(match[1]);
}

/** The scales Strudel knows, words joined by colons the way a text pattern needs them, and those the studio tunes itself. */
const SCALES = new Set([...Object.keys(TUNINGS), ...(`major minor dorian phrygian lydian mixolydian locrian ionian aeolian chromatic
    harmonic:minor melodic:minor harmonic:major double:harmonic:major double:harmonic:lydian
    pentatonic major:pentatonic minor:pentatonic ionian:pentatonic mixolydian:pentatonic lydian:pentatonic locrian:pentatonic
    lydian:dominant:pentatonic minor:six:pentatonic flat:three:pentatonic flat:six:pentatonic whole:tone:pentatonic
    super:locrian:pentatonic minor:hexatonic major:blues minor:blues blues composite:blues
    bebop bebop:major bebop:minor bebop:locrian minor:bebop whole:tone leading:whole:tone diminished half-whole:diminished
    augmented augmented:heptatonic major:augmented lydian:augmented lydian:dominant lydian:diminished lydian:minor lydian:#9
    altered ultralocrian locrian:major locrian:#2 locrian:6 mixolydian:b6 dorian:b2 dorian:#4 phrygian:dominant
    hungarian:minor hungarian:major neopolitan:major neopolitan:major:pentatonic spanish:heptatonic flamenco oriental persian
    enigmatic prometheus prometheus:neopolitan scriabin six:tone:symmetric minor:six:diminished
    ritusen egyptian pelog kumoijoshi hirajoshi iwato in-sen balinese ichikosucho piongio
    malkos:raga todi:raga purvi:raga kafi:raga vietnamese:1`).split(/\s+/)]);

/** `C:minor`, `F#3:major:pentatonic`: a root, an octave if you like, and the scale. */
export function isScaleName(parts: readonly string[]): boolean {
    return /^[A-Ga-g][b#]?[0-8]?$/.test(parts[0]) && SCALES.has(parts.slice(1).join(':'));
}

import { INSTRUMENT_NAMES, INSTRUMENTS } from '@/lib/audio/instrumentCatalog';
import { BREAKS, CONSOLE_SYNTHS } from '@/lib/audio/moreSoundCatalog';
import { PACK_SOUNDS } from '@/lib/audio/soundPackCatalog';
import { WAVETABLES } from '@/lib/audio/wavetables';
import { isPlayableSound } from './strudelVocabulary';

/** What people and AIs often write, and the studio's name for it. */
const HABITS: Record<string, string> = {
    bassdrum: 'bd', kickdrum: 'kick', snaredrum: 'snare', hats: 'hh', hihats: 'hihat', claps: 'clap',
    toms: 'tom', cymbals: 'cymbal', congas: 'conga', bongos: 'bongo', shakers: 'shaker', noise: 'white', whitenoise: 'white', pinknoise: 'pink',
    sub: 'sine', subbass: 'sine', bass: 'electric_bass', upright: 'upright_bass', pad: 'gm_pad_warm', warmpad: 'gm_pad_warm', lead: 'supersaw',
    pluck: 'triangle', bell: 'tubular_bells', bells: 'tubular_bells', vocal: 'choir', vocals: 'choir', vox: 'choir', string: 'strings',
    superpiano: 'piano', arpy: 'kalimba', casio: 'epiano', jvbass: 'synth_bass', wurlitzer: 'epiano', wurli: 'epiano', hammond: 'organ',
    amen: 'break_jungle', amencutup: 'break_jungle', breaks: 'break_jungle', breakbeat: 'break_big', drumbreak: 'break_funk', chiptune: 'z_square', nes: 'z_square',
    wavetable: 'wt_basic', growl: 'wt_growl', reese: 'supersaw', acid: 'sawtooth',
};
/** Names to suggest, the everyday ones first. */
export const EVERYDAY = [
    ...INSTRUMENT_NAMES, ...'kick snare clap hihat hat bd sd cp hh oh rim ride crash cymbal tom cowbell clave shaker perc'.split(' '),
    ...'sine square triangle sawtooth supersaw pulse pink white brown crackle'.split(' '), ...Object.keys(WAVETABLES), ...CONSOLE_SYNTHS, ...Object.keys(BREAKS),
];
/** The parts of a drum machine by their everyday names. */
const PARTS: Record<string, string> = {
    bassdrum: 'bd', kick: 'bd', snare: 'sd', clap: 'cp', openhihat: 'oh', openhat: 'oh', closedhihat: 'hh', closedhat: 'hh', hihat: 'hh', hat: 'hh',
    ride: 'rd', crash: 'cr', cowbell: 'cb', rimshot: 'rim', tambourine: 'tb', shaker: 'sh', tom: 'mt',
};
const plain = (name: string) => name.toLowerCase().replace(/[_-]/g, '');
const words = (name: string) => name.toLowerCase().split('_').sort().join();
let names: { name: string; text: string; everyday: boolean }[] | undefined;
const allNames = () => names ??= [...new Set([...EVERYDAY, ...INSTRUMENTS.keys(), ...PACK_SOUNDS])].filter(name => isPlayableSound(name))
    .map((name, i) => ({ name, text: plain(name), everyday: i < EVERYDAY.length }));

/** How many letters to add, drop, change or swap to get from one word to the other. */
function edits(a: string, b: string): number {
    let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
        }
        [before, last] = [last, row];
    }
    return last[b.length];
}

/** The studio's sound that was probably meant. */
export function closestSound(name: string): string | undefined {
    const text = plain(name).replace(/^gm/, ''), stem = text.replace(/\d+$/, ''), sounds = allNames();
    const part = Object.keys(PARTS).find(part => text.endsWith(part)), machine = part ? text.slice(0, -part.length) : text;
    if (HABITS[text] ?? HABITS[stem] ?? PARTS[text]) return HABITS[text] ?? HABITS[stem] ?? PARTS[text];
    const same = sounds.find(sound => sound.text === text || sound.text === stem || sound.text === stem.replace(/s$/, '') || words(sound.name) === words(name));
    if (same) return same.name;
    const ofMachine = machine.length > 2 && PACK_SOUNDS.find(sound => {
        const at = sound.lastIndexOf('_');
        return at > 0 && sound.slice(at + 1) === (part ? PARTS[part] : 'bd') && plain(sound.slice(0, at)).includes(machine);
    });
    if (ofMachine) return ofMachine;
    const started = (letters: number) => stem.length >= letters ? sounds.find(sound => sound.everyday && sound.text.startsWith(stem))?.name : undefined;
    if (started(4)) return started(4);
    const allowed = text.length < 5 ? 1 : text.length < 8 ? 2 : 3;
    let best: { name: string; distance: number } | undefined;
    for (const sound of sounds) {
        if (Math.abs(sound.text.length - text.length) > allowed) continue;
        const distance = edits(text, sound.text);
        if (distance <= allowed && distance < (best?.distance ?? Infinity)) best = { name: sound.name, distance };
    }
    const inside = sounds.filter(sound => sound.everyday && sound.text.length > 3 && text.includes(sound.text)).sort((a, b) => b.text.length - a.text.length);
    return best?.name ?? started(3) ?? inside[0]?.name;
}

/** "No sound called pianoo. Did you mean piano?" */
export function noSoundCalled(name: string): string {
    const closest = closestSound(name);
    return `No sound called ${name}.${closest ? ` Did you mean ${closest}?` : ''}`;
}

export type MissingSound = { name: string; from: number; to: number };

/** Every sound name in the code, with its place in it. */
function* namedSounds(code: string): Generator<MissingSound> {
    // Comments and other texts match first, so what they say is never taken for a sound.
    for (const match of code.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|\b(?:s|sound)\s*\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1|(["'`])(?:\\.|(?!\3)[\s\S])*\3/g)) {
        const [whole, , text] = match;
        if (text === undefined || text.includes('${')) continue;
        const start = match.index + whole.length - 1 - text.length;
        for (const word of text.matchAll(/[a-z]\w*/gi)) {
            if (!/\w/.test(text[word.index - 1] ?? '')) yield { name: word[0], from: start + word.index, to: start + word.index + word[0].length };
        }
    }
}

/** The sound name under the cursor. */
export function soundAt(code: string, caret: number): MissingSound | null {
    for (const sound of namedSounds(code)) if (caret >= sound.from && caret <= sound.to) return sound;
    return null;
}

/** Sound names in the code that nothing can play, with their place in it. `known` can add sounds that only the running studio knows. */
export function missingSounds(code: string, known: (name: string) => boolean = () => false): MissingSound[] {
    // A score that brings its own samples also brings its own names.
    if (/\b(?:samples|registerSound|soundAlias|aliasBank)\s*\(/.test(code)) return [];
    return [...namedSounds(code)].filter(({ name }) => !isPlayableSound(name) && !known(name));
}

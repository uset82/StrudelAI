import { BREAKS, CONSOLE_SYNTHS } from '@/lib/audio/moreSoundCatalog';
import { PACK_TUNING } from '@/lib/audio/packTuning';
import { PACK_SOUNDS } from '@/lib/audio/soundPackCatalog';
import { WAVETABLES } from '@/lib/audio/wavetables';
import { closestSound } from './soundNames';
import { isPlayableSound } from './strudelVocabulary';

/** Searches every sound the studio can play, by name, type or mood. No audio code here, so the hosted server can answer an AI with it too. */
export const SOUND_TYPES = ['drums', 'percussion', 'breaks', 'bass', 'keys', 'guitar', 'strings', 'brass', 'wind', 'bells', 'voice', 'synth', 'effects'] as const;
export type SoundType = typeof SOUND_TYPES[number];
export type FoundSound = {
    name: string; type: SoundType; about: string;
    /** The notes it plays well, from MIDI number to MIDI number. Sounds without one play as they were recorded. */
    range?: readonly [lowest: number, highest: number];
};

/** Name, type, range and what people would search for. The ranges are the instruments' own. */
const SOUNDS = `
bd drums - kick, bass drum, punchy
kick drums - bass drum, punchy
sd drums - snare, tight
snare drums - tight
cp drums - clap, handclap
clap drums - handclap
hh drums - closed hi-hat, hihat, hat, crisp
oh drums - open hi-hat, hihat, hat
rim drums - rimshot, dry, click
rd drums - ride cymbal, jazz
crash drums - crash cymbal, accent
tom drums - tom, fill
cb percussion - cowbell, latin, disco
clave percussion - latin, salsa, wooden
shaker percussion - latin, soft, groove
tamb percussion - tambourine, soul, pop
perc percussion - percussion, groove
sbd drums - synthetic kick, deep, long, techno
aether_rock_kick drums - recorded rock kick, acoustic, live
aether_rock_snare drums - recorded rock snare, acoustic, live
aether_rock_hat drums - recorded rock hi-hat, hihat, acoustic, live
aether_rock_bass bass 28-48 recorded electric bass, rock, growling, live
aether_rock_guitar guitar 40-64 recorded electric guitar, rock, clean, live
piano keys 21-108 acoustic grand, warm, classical, pop, jazz, ballad, sad
gm_piano keys 21-108 acoustic grand, bright, pop
epiano keys 28-103 electric piano, rhodes, warm, soft, soul, jazz, lofi, chill
gm_epiano2 keys 28-103 electric piano, fm, bright, glassy, 80s, ballad
harpsichord keys 41-89 baroque, bright, plucked, old
clavinet keys 36-96 funky, funk, percussive, bright
organ keys 36-96 electric, hammond, jazz, gospel, reggae, warm
gm_percussive_organ keys 36-96 electric, house, percussive, short
rock_organ keys 36-96 dirty, rock, loud
church_organ keys 21-108 pipe, big, dark, epic, gothic
gm_reed_organ keys 36-96 harmonium, old, soft
accordion keys 53-89 folk, french, cumbia, polka
bandoneon keys 53-89 tango, sad, accordion
celesta bells 60-108 soft, magic, sweet, dreamy
glockenspiel bells 72-108 bright, sparkling, small
music_box bells 60-84 delicate, sweet, childlike, dreamy
vibraphone bells 53-89 warm, mellow, jazz, soft
marimba bells 48-84 wooden, warm, african, latin, amapiano, soft
xylophone bells 65-96 wooden, bright, dry, short
tubular_bells bells 60-77 church, dark, big
gm_tinkle_bell bells 72-84 tiny, bright, christmas
steel_drums bells 52-76 caribbean, happy, summer, tropical
kalimba bells 48-79 thumb piano, african, soft, warm, lofi
woodblock percussion - wooden, dry, latin
agogo percussion - bell, samba, latin, african
taiko percussion - japanese, big, deep, epic, drum
gm_melodic_tom percussion - tom, drum, soft
gm_synth_drum percussion - electronic tom, 80s, disco
dulcimer strings 60-84 folk, hammered, bright
guitar guitar 40-84 acoustic, steel strings, folk, pop, bright
nylon_guitar guitar 40-84 acoustic, classical, spanish, flamenco, bossa nova, latin, warm, soft
jazz_guitar guitar 40-86 electric, clean, warm, mellow, jazz
electric_guitar guitar 40-86 clean, funk, pop, bright
muted_guitar guitar 40-86 funk, percussive, short, palm mute
overdriven_guitar guitar 40-86 rock, blues, dirty
dist_guitar guitar 40-86 distorted, rock, metal, heavy, aggressive
gm_guitar_harmonics guitar 40-86 glassy, airy, soft
double_bass bass 28-55 acoustic, upright, jazz, bossa nova, warm, plucked
bass_guitar bass 28-55 electric, fingered, pop, funk, warm
gm_electric_bass_pick bass 28-55 electric, picked, rock, punchy
fretless_bass bass 28-55 electric, smooth, jazz, sliding
slap_bass bass 28-55 funk, slap, percussive, bright
gm_slap_bass_2 bass 28-55 funk, slap, percussive
synth_bass bass 28-60 analog, electronic, house, techno, deep
gm_synth_bass_2 bass 28-60 rubber, electronic, dark
violin strings 55-103 bowed, classical, expressive, sad
fiddle strings 55-96 folk, country, irish, bowed
viola strings 48-91 bowed, classical, dark, warm
cello strings 36-76 bowed, classical, warm, deep, sad
contrabass strings 28-55 bowed, classical, deep, dark
strings strings 28-96 orchestra, ensemble, epic, film, warm
gm_string_ensemble_2 strings 28-96 orchestra, slow, soft, warm, pad
gm_synth_strings_1 strings 36-96 80s, disco, pad, warm
gm_synth_strings_2 strings 36-96 80s, pad, soft
tremolo_strings strings 28-96 orchestra, tense, film, dark
pizzicato strings 28-96 orchestra, plucked, short, playful
harp strings 23-103 orchestra, plucked, dreamy, soft
sitar strings 48-77 indian, plucked, psychedelic
banjo strings 48-84 country, bluegrass, plucked, bright
shamisen strings 50-79 japanese, plucked, sharp
koto strings 55-84 japanese, plucked, soft
timpani percussion 36-57 orchestra, kettle drum, epic, deep
choir voice 48-79 aah, epic, church, film, soft
gm_voice_oohs voice 48-79 ooh, soft, warm, vocal
gm_synth_choir voice 48-84 synthetic, pad, dreamy
trumpet brass 58-94 bright, jazz, salsa, mariachi, loud
muted_trumpet brass 58-82 jazz, noir, soft, muted
trombone brass 34-75 jazz, salsa, ska, warm
tuba brass 29-55 deep, march, banda, low
french_horn brass 41-77 orchestra, film, noble, epic, warm
horns brass 36-96 brass section, funk, salsa, soul, loud
gm_synth_brass_1 brass 36-96 synthetic, 80s, bright, loud
gm_synth_brass_2 brass 36-96 synthetic, 80s, soft, warm
soprano_sax wind 54-87 smooth, jazz, bright
sax wind 49-80 alto saxophone, jazz, soul, smooth
tenor_sax wind 42-75 saxophone, jazz, warm, smooth
baritone_sax wind 37-68 saxophone, deep, funk, low
oboe wind 58-91 orchestra, sad, reedy
english_horn wind 52-81 orchestra, dark, sad, reedy
bassoon wind 34-72 orchestra, low, playful, reedy
clarinet wind 50-91 orchestra, jazz, klezmer, warm, woody
piccolo wind 74-108 orchestra, high, bright, march
flute wind 60-96 orchestra, airy, soft, bossa nova
recorder wind 60-96 medieval, old, simple
pan_flute wind 60-96 andean, airy, soft
gm_blown_bottle wind 60-96 airy, hollow, soft
shakuhachi wind 55-84 japanese, airy, meditative
whistle wind 60-96 human, happy, simple
ocarina wind 60-84 round, soft, simple
harmonica wind 60-84 blues, folk, country
bagpipe wind 36-77 scottish, folk, loud, drone
gm_shanai wind 48-72 indian, oboe, sharp
sine synth 21-108 pure, sub bass, 808, soft, deep
triangle synth 21-108 soft, round, simple, mellow
square synth 21-108 hollow, chiptune, 8bit, retro
sawtooth synth 21-108 bright, buzzing, acid, analog
supersaw synth 21-108 wide, trance, edm, rave, big, lead
pulse synth 21-108 nasal, thin, analog
gm_lead_1_square synth 36-96 lead, hollow, retro
gm_lead_2_sawtooth synth 36-96 lead, bright, analog
gm_lead_3_calliope synth 36-96 lead, airy, organ, circus
gm_lead_4_chiff synth 36-96 lead, airy, breathy
gm_lead_5_charang synth 36-96 lead, distorted, guitar
gm_lead_6_voice synth 36-96 lead, vocal, soft
gm_lead_7_fifths synth 36-84 lead, fifths, big, rave
gm_lead_8_bass_lead synth 28-84 lead, bass, thick
gm_pad_new_age synth 36-96 pad, dreamy, bell, soft, ambient
gm_pad_warm synth 36-96 pad, warm, soft, analog, ambient
gm_pad_poly synth 36-96 pad, bright, analog, 80s
gm_pad_choir synth 36-96 pad, vocal, airy, ambient
gm_pad_bowed synth 36-96 pad, glass, cold, ambient, eerie
gm_pad_metallic synth 36-96 pad, metal, dark, ambient
gm_pad_halo synth 36-96 pad, airy, dreamy, ambient
gm_pad_sweep synth 36-96 pad, moving, sweep, ambient
gm_fx_rain synth 36-96 falling, dreamy, ambient, bell
gm_fx_soundtrack synth 36-96 film, dark, fifths, big
gm_fx_crystal synth 36-96 glassy, bell, bright
gm_fx_atmosphere synth 36-96 plucked, dreamy, ambient
gm_fx_brightness synth 36-96 bright, glassy, vocal
gm_fx_goblins synth 36-96 eerie, dark, moving
gm_fx_echoes synth 36-96 echo, soft, ambient
gm_fx_sci_fi synth 36-96 space, strange, bright
gm_orchestra_hit effects 48-72 orchestra stab, hip-hop, rave, loud
white effects - white noise, riser, hiss, bright
pink effects - pink noise, riser, sweep
brown effects - brown noise, rumble, dark
crackle effects - vinyl crackle, lofi, dust
gm_reverse_cymbal effects - reverse cymbal, riser, transition
gm_guitar_fret_noise effects - guitar squeak
gm_breath_noise effects - breath, airy
gm_seashore effects - sea, waves, nature, ambient
gm_bird_tweet effects - birds, nature
gm_telephone effects - phone ring
gm_helicopter effects - helicopter, war
gm_applause effects - applause, crowd
gm_gunshot effects - gunshot, hit`;

const PARTS: Record<string, string> = {
    bd: 'kick, bass drum', sd: 'snare', hh: 'closed hi-hat, hihat, hat', oh: 'open hi-hat, hihat, hat', cp: 'clap', rim: 'rimshot', cb: 'cowbell', cr: 'crash cymbal', rd: 'ride cymbal',
    lt: 'low tom', mt: 'mid tom', ht: 'high tom', sh: 'shaker', tb: 'tambourine', perc: 'percussion', misc: 'other sounds', fx: 'effects',
};
/** What famous drum machines are known for. */
const MACHINES: Record<string, string> = {
    RolandTR808: '808, trap, hip-hop, electro, deep', RolandTR909: '909, house, techno', RolandTR707: '707, house, acid', RolandTR606: '606, acid, minimal', RolandTR505: '505, 80s',
    RolandCompurhythm78: 'cr78, vintage, disco, soft', LinnDrum: '80s, pop, funk', LinnLM1: '80s, pop, funk', OberheimDMX: 'dmx, hip-hop, electro, 80s', EmuSP12: 'sp12, hip-hop, dusty',
    AkaiMPC60: 'mpc, hip-hop, punchy', KorgMinipops: 'vintage, soft, lofi', KorgKR55: 'vintage, soft', RhythmAce: 'vintage, soft', CasioRZ1: '80s, lofi', AlesisHR16: '90s', AlesisSR16: '90s, clean',
};
const PACK_TYPES: ReadonlyArray<readonly [RegExp, SoundType]> = [
    [/snare|bassdrum|hihat|^clash|cymbal|^tom/, 'drums'], [/organ|kawai|steinway|piano|clavi/, 'keys'], [/recorder|ocarina|harmonica|super64|sax|didgeridoo/, 'wind'],
    [/harp|strumstick|dantranh|psaltery/, 'strings'], [/kalimba|marimba|xylophone|vibraphone|glockenspiel|bells|balafon|handchimes|wineglass|belltree/, 'bells'], [/whistle|siren|oceandrum|flexatone|anvil/, 'effects'],
];
const PACK_WORDS: Record<string, string> = {
    stacc: 'short', vib: 'vibrato', sus: 'held', pp: 'quiet', ff: 'loud', hard: 'hard mallets', medium: 'medium mallets', soft: 'soft', bow: 'bowed', bowed: 'bowed', steinway: 'grand piano, classical', kawai: 'grand piano, bright',
    dantranh: 'vietnamese zither, plucked', didgeridoo: 'australian, drone, deep', balafon: 'african, wooden', cajon: 'flamenco, latin, wooden drum', conga: 'latin, salsa, hand drum', bongo: 'latin, salsa, hand drum', darbuka: 'arabic, hand drum',
    framedrum: 'folk, hand drum, deep', guiro: 'latin, cumbia, scraped', kalimba: 'thumb piano, african, soft', psaltery: 'medieval', folkharp: 'celtic, plucked', wineglass: 'glass, airy, eerie', gong: 'asian, big, dark', oceandrum: 'waves, sea, ambient',
    marktrees: 'chimes, sparkling, transition', vibraslap: 'latin, rattle', slitdrum: 'african, wooden, tuned', super64: 'chromatic harmonica', fmpiano: 'electric piano, 80s, glassy', handbells: 'church, christmas', sleighbells: 'christmas', tambourine: 'pop, soul',
};
/** Spanish words for the same things. */
const SPANISH: Record<string, string> = {
    bajo: 'bass', guitarra: 'guitar', bateria: 'drums', bombo: 'kick', caja: 'snare', tarola: 'snare', palmas: 'clap', platillo: 'cymbal', cuerdas: 'strings', metales: 'brass', trompeta: 'trumpet', flauta: 'flute', campana: 'bell', campanas: 'bells',
    teclado: 'keys', organo: 'organ', voz: 'voice', coro: 'choir', suave: 'soft', calido: 'warm', oscuro: 'dark', brillante: 'bright', triste: 'sad', alegre: 'happy', percusion: 'percussion', tambor: 'drum', arpa: 'harp', acordeon: 'accordion', saxofon: 'saxophone', ruido: 'noise',
};

type Entry = FoundSound & { words: readonly string[]; tags: readonly string[]; everyday: boolean };
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const split = (text: string) => plain(text).split(/[^a-z0-9]+/).filter(Boolean);
const entry = (name: string, type: SoundType, about: string, range?: FoundSound['range'], everyday = false, more = ''): Entry =>
    ({ name, type, about, range, everyday, words: [...split(name), plain(name).replace(/[^a-z0-9]/g, '')], tags: split(`${about} ${more} ${type}`) });

function readSounds(): Entry[] {
    const listed = SOUNDS.trim().split(/\r?\n/).map(line => {
        const [name, type, notes, ...about] = line.split(' '), [low, high] = notes.split('-').map(Number);
        return entry(name, type as SoundType, about.join(' '), high ? [low, high] : undefined, !name.startsWith('gm_'));
    });
    const tables = Object.entries(WAVETABLES).map(([name, { about }]) => entry(name, 'synth', `wavetable, ${about}`, [24, 96], true, name === 'wt_growl' ? 'dubstep bass aggressive' : 'moving'));
    const consoles = CONSOLE_SYNTHS.map(name => entry(name, 'synth', `game console ${name.replace('z_', '').replace('zzfx', 'sine')} wave`, [36, 96], true, 'chiptune 8bit retro nes'));
    const breaks = Object.entries(BREAKS).map(([name, { bpm, about }]) => entry(name, 'breaks', `drum loop of two bars at ${bpm} BPM, ${about}`, undefined, true, 'break breakbeat amen loop'));
    const measured = new Map(PACK_TUNING.trim().split(/\r?\n/).map(line => [line.split(' ')[0], [...line.matchAll(/=([\d.]+)/g)].map(([, pitch]) => Math.round(Number(pitch)))]));
    const pack = PACK_SOUNDS.map(raw => {
        const machine = /^([A-Z]\w*)_([a-z]+)$/.exec(raw);
        if (machine) return entry(raw, 'drums', `${machine[1].replace(/([a-z])(?=[A-Z])/g, '$1 ')} ${PARTS[machine[2]] ?? machine[2]}`, undefined, /^RolandTR[89]0/.test(raw), MACHINES[machine[1]] ?? '');
        const pitches = measured.get(raw) ?? [], type = PACK_TYPES.find(([names]) => names.test(raw))?.[1] ?? 'percussion';
        const words = raw.replace(/\d+$/, '').split('_').map(word => [word.replace(/\d+$/, ''), PACK_WORDS[word.replace(/\d+$/, '')]].filter(Boolean).join(', '));
        // Where a pack also has a marimba, the plain name belongs to the studio's own.
        return entry(listed.some(({ name }) => name === raw) ? 'vcsl_' + raw : raw, type, `recorded ${words.join(', ')}`, pitches.length > 1 ? [Math.min(...pitches), Math.max(...pitches)] : undefined);
    });
    const known = new Set<string>();
    return [...listed, ...tables, ...consoles, ...breaks, ...pack].filter(({ name }) => isPlayableSound(name) && !known.has(name) && known.add(name));
}
let all: Entry[] | undefined;
const sounds = () => all ??= readSounds();
export const allSounds = (): readonly FoundSound[] => sounds();

const score = (token: string, { words, tags }: Entry) => words.includes(token) ? 10 : tags.includes(token) ? 7
    : token.length > 2 && words.some(word => word.startsWith(token)) ? 6 : token.length > 2 && tags.some(tag => tag.startsWith(token) || token.length > 4 && token.startsWith(tag) && tag.length > 3) ? 4
        : token.length > 3 && words.some(word => word.includes(token)) ? 2 : 0;

/** The best matches first. Without a query, the everyday sounds of a type. */
export function findSounds(query: string, { type, limit = 12 }: { type?: SoundType; limit?: number } = {}): FoundSound[] {
    const tokens = split(query).map(token => SPANISH[token] ?? token).filter(token => !/^(?:a|an|the|for|with|and|or|of|in|sound|sounds|un|una|para|con|de|el|la)$/.test(token)).slice(0, 8);
    const typo = tokens.length ? closestSound(query.trim().replace(/\s+/g, '_')) : undefined;
    return sounds().filter(sound => !type || sound.type === type).map((sound, place) => {
        const scores = tokens.map(token => score(token, sound));
        const found = scores.filter(Boolean).length;
        return { sound, place, found, value: scores.reduce((sum, value) => sum + value, sound.name === typo ? 5 : 0) + (sound.everyday ? 1.5 : 0) };
    }).filter(({ sound, found }) => tokens.length ? found > 0 || sound.name === typo : sound.everyday)
        .sort((a, b) => b.found - a.found || b.value - a.value || a.place - b.place).slice(0, limit)
        .map(({ sound: { name, type, about, range } }) => ({ name, type, about, ...range && { range } }));
}

export const noteName = (midi: number) => ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'][midi % 12] + (Math.floor(midi / 12) - 1);

/** The notes to try a sound on: a chord, one after the other, in the middle of its range. */
export function sampleNotes({ range }: FoundSound): number[] {
    if (!range) return [];
    const [low, high] = range, middle = Math.min(60, (low + high) / 2 - 6);
    const root = [24, 36, 48, 60, 72, 84, 96].filter(c => c >= low && c + 12 <= high).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0] ?? low;
    return [0, 4, 7, 12].map(step => root + step).filter(note => note <= high);
}

/** One line of Strudel that plays it. */
export function soundExample(sound: FoundSound): string {
    const { name, type, about } = sound, notes = sampleNotes(sound).map(noteName).join(' ');
    if (type === 'breaks') return `s("${name}").loopAt(2)`;
    if (name.startsWith('wt_')) return `note("${notes}").s("${name}").wt(sine.slow(4))`;
    if (notes) return `note("${notes}").s("${name}")`;
    return /snare|clap/.test(about) ? `s("~ ${name} ~ ${name}")` : /hat|shaker/.test(about) ? `s("${name}*8")` : `s("${name}*${type === 'effects' ? 1 : 4}")`;
}

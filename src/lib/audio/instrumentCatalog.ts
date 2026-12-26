/**
 * Recorded instruments, played from sample files on the web.
 *
 * - FluidR3 GM by Frank Wen, MIT licence.
 * - GeneralUser GS by S. Christian Collins, GeneralUser GS licence 2.0: three instruments.
 * - Salamander Grand Piano by Alexander Holm, CC BY 3.0: the piano.
 *
 * The first two come as converted by WebAudioFont (github.com/surikov/webaudiofontdata).
 * tools/measure-instruments.mjs measured every level and tuning below.
 */
export const FONT_URL = 'https://felixroos.github.io/webaudiofontdata/sound/';
export const PIANO_URL = 'https://raw.githubusercontent.com/felixroos/dough-samples/main/piano/';
export const PIANO_NOTES = 'A0 C1 Ds1 Fs1 A1 C2 Ds2 Fs2 A2 C3 Ds3 Fs3 A3 C4 Ds4 Fs4 A4 C5 Fs5 A5 C6 Ds6 Fs6 A6 C7 Ds7 Fs7 A7 C8'.split(' ');

/** Recording, level in dB that makes it as loud as the others, and tuning in cents that puts it on the written note. */
type Recording = readonly [file: string, level: number, cents?: number];

const RECORDINGS = {
    piano: ['piano', 16],
    gm_piano: ['0000_FluidR3_GM', 4],
    gm_epiano1: ['0040_FluidR3_GM', 2],
    gm_epiano2: ['0050_FluidR3_GM', 4],
    gm_harpsichord: ['0060_FluidR3_GM', 3],
    gm_clavinet: ['0070_FluidR3_GM', 4],
    gm_celesta: ['0080_FluidR3_GM', 3],
    gm_glockenspiel: ['0090_FluidR3_GM', 2],
    gm_music_box: ['0100_FluidR3_GM', 4],
    gm_vibraphone: ['0110_FluidR3_GM', 2],
    gm_marimba: ['0120_FluidR3_GM', 2],
    gm_xylophone: ['0130_FluidR3_GM', 4],
    gm_tubular_bells: ['0140_FluidR3_GM', 4],
    gm_dulcimer: ['0150_FluidR3_GM', 4],
    gm_drawbar_organ: ['0160_FluidR3_GM', 7],
    gm_percussive_organ: ['0170_FluidR3_GM', 2],
    gm_rock_organ: ['0180_FluidR3_GM', 3],
    gm_church_organ: ['0190_FluidR3_GM', 4],
    gm_reed_organ: ['0200_FluidR3_GM', 0],
    gm_accordion: ['0210_FluidR3_GM', 4],
    gm_harmonica: ['0220_FluidR3_GM', 2],
    gm_bandoneon: ['0230_FluidR3_GM', 4],
    gm_acoustic_guitar_nylon: ['0240_FluidR3_GM', 5],
    gm_acoustic_guitar_steel: ['0250_FluidR3_GM', 4],
    gm_electric_guitar_jazz: ['0260_FluidR3_GM', 4],
    gm_electric_guitar_clean: ['0270_FluidR3_GM', 4],
    gm_electric_guitar_muted: ['0282_FluidR3_GM', 4],
    gm_overdriven_guitar: ['0290_FluidR3_GM', 0],
    gm_distortion_guitar: ['0300_FluidR3_GM', 0],
    gm_guitar_harmonics: ['0310_FluidR3_GM', -2, -1200],
    gm_acoustic_bass: ['0320_FluidR3_GM', 5],
    gm_electric_bass_finger: ['0330_FluidR3_GM', 5],
    gm_electric_bass_pick: ['0340_FluidR3_GM', 4],
    gm_fretless_bass: ['0350_FluidR3_GM', -3],
    gm_slap_bass_1: ['0360_FluidR3_GM', 0],
    gm_slap_bass_2: ['0370_FluidR3_GM', 4],
    gm_synth_bass_1: ['0380_FluidR3_GM', -3],
    gm_synth_bass_2: ['0390_FluidR3_GM', 2],
    gm_violin: ['0400_FluidR3_GM', 3],
    gm_viola: ['0410_FluidR3_GM', 4],
    gm_cello: ['0420_FluidR3_GM', 5],
    gm_contrabass: ['0430_FluidR3_GM', 5],
    gm_tremolo_strings: ['0440_GeneralUserGS', 4],
    gm_pizzicato_strings: ['0450_FluidR3_GM', 5],
    gm_orchestral_harp: ['0460_FluidR3_GM', 4],
    gm_timpani: ['0470_FluidR3_GM', 6],
    gm_string_ensemble_1: ['0480_FluidR3_GM', 5],
    gm_string_ensemble_2: ['0490_FluidR3_GM', 5],
    gm_synth_strings_1: ['0501_FluidR3_GM', 4],
    gm_synth_strings_2: ['0510_GeneralUserGS', 4],
    gm_choir_aahs: ['0521_FluidR3_GM', 5, 13],
    gm_voice_oohs: ['0530_FluidR3_GM', 3],
    gm_synth_choir: ['0540_FluidR3_GM', 2],
    gm_orchestra_hit: ['0550_FluidR3_GM', 3],
    gm_trumpet: ['0560_FluidR3_GM', 3],
    gm_trombone: ['0570_FluidR3_GM', 0],
    gm_tuba: ['0580_FluidR3_GM', 4],
    gm_muted_trumpet: ['0590_FluidR3_GM', 2],
    gm_french_horn: ['0600_FluidR3_GM', 4],
    gm_brass_section: ['0610_FluidR3_GM', 4],
    gm_synth_brass_1: ['0620_FluidR3_GM', 4],
    gm_synth_brass_2: ['0630_FluidR3_GM', 4],
    gm_soprano_sax: ['0640_FluidR3_GM', 0],
    gm_alto_sax: ['0650_FluidR3_GM', 2],
    gm_tenor_sax: ['0660_FluidR3_GM', 4],
    gm_baritone_sax: ['0670_FluidR3_GM', 3],
    gm_oboe: ['0680_FluidR3_GM', 1],
    gm_english_horn: ['0690_FluidR3_GM', 8],
    gm_bassoon: ['0700_FluidR3_GM', 2],
    gm_clarinet: ['0710_FluidR3_GM', 1],
    gm_piccolo: ['0720_FluidR3_GM', -4, -1200],
    gm_flute: ['0730_FluidR3_GM', 0],
    gm_recorder: ['0740_FluidR3_GM', -1],
    gm_pan_flute: ['0750_FluidR3_GM', 0],
    gm_blown_bottle: ['0760_FluidR3_GM', 3, -22],
    gm_shakuhachi: ['0771_FluidR3_GM', 0],
    gm_whistle: ['0780_FluidR3_GM', -1],
    gm_ocarina: ['0790_FluidR3_GM', 1],
    gm_lead_1_square: ['0800_FluidR3_GM', -4],
    gm_lead_2_sawtooth: ['0810_FluidR3_GM', 1],
    gm_lead_3_calliope: ['0820_FluidR3_GM', 8, -8],
    gm_lead_4_chiff: ['0830_FluidR3_GM', 1],
    gm_lead_5_charang: ['0840_FluidR3_GM', 1],
    gm_lead_6_voice: ['0850_FluidR3_GM', 3],
    gm_lead_7_fifths: ['0860_FluidR3_GM', -2],
    gm_lead_8_bass_lead: ['0870_FluidR3_GM', 1],
    gm_pad_new_age: ['0880_FluidR3_GM', 9],
    gm_pad_warm: ['0890_FluidR3_GM', 6],
    gm_pad_poly: ['0900_FluidR3_GM', 4],
    gm_pad_choir: ['0910_FluidR3_GM', 9],
    gm_pad_bowed: ['0920_FluidR3_GM', 2],
    gm_pad_metallic: ['0930_FluidR3_GM', 1, -1200],
    gm_pad_halo: ['0940_FluidR3_GM', 4],
    gm_pad_sweep: ['0950_FluidR3_GM', 4],
    gm_fx_rain: ['0960_FluidR3_GM', 5],
    gm_fx_soundtrack: ['0970_FluidR3_GM', 6],
    gm_fx_crystal: ['0981_FluidR3_GM', 3],
    gm_fx_atmosphere: ['0990_FluidR3_GM', 5],
    gm_fx_brightness: ['1000_FluidR3_GM', 5],
    gm_fx_goblins: ['1010_FluidR3_GM', 10],
    gm_fx_echoes: ['1020_FluidR3_GM', 2],
    gm_fx_sci_fi: ['1030_FluidR3_GM', 4],
    gm_sitar: ['1040_FluidR3_GM', 4],
    gm_banjo: ['1050_FluidR3_GM', 4],
    gm_shamisen: ['1060_FluidR3_GM', 3],
    gm_koto: ['1070_FluidR3_GM', 3],
    gm_kalimba: ['1080_FluidR3_GM', 4],
    gm_bagpipe: ['1090_FluidR3_GM', 4],
    gm_fiddle: ['1100_FluidR3_GM', 3],
    gm_shanai: ['1110_FluidR3_GM', 0],
    gm_tinkle_bell: ['1120_GeneralUserGS', 2],
    gm_agogo: ['1130_FluidR3_GM', 3],
    gm_steel_drums: ['1140_FluidR3_GM', 4],
    gm_woodblock: ['1150_FluidR3_GM', 3],
    gm_taiko_drum: ['1160_FluidR3_GM', 6],
    gm_melodic_tom: ['1170_FluidR3_GM', 3],
    gm_synth_drum: ['1180_FluidR3_GM', 4],
    gm_reverse_cymbal: ['1190_FluidR3_GM', 12],
    gm_guitar_fret_noise: ['1200_FluidR3_GM', 3],
    gm_breath_noise: ['1210_FluidR3_GM', 6],
    gm_seashore: ['1220_FluidR3_GM', 3],
    gm_bird_tweet: ['1230_FluidR3_GM', 2],
    gm_telephone: ['1240_FluidR3_GM', 1],
    gm_helicopter: ['1250_FluidR3_GM', 6],
    gm_applause: ['1260_FluidR3_GM', -1],
    gm_gunshot: ['1270_FluidR3_GM', 1],
} satisfies Record<string, Recording>;

export type InstrumentId = keyof typeof RECORDINGS;

/** Everyday names, so nobody has to know the General MIDI ones. */
const EVERYDAY_NAMES: Record<string, InstrumentId> = {
    grand_piano: 'piano', acoustic_grand_piano: 'piano',
    epiano: 'gm_epiano1', electric_piano: 'gm_epiano1', rhodes: 'gm_epiano1', keys: 'gm_epiano1', keyboard: 'gm_epiano1',
    harpsichord: 'gm_harpsichord', clavinet: 'gm_clavinet', celesta: 'gm_celesta', glockenspiel: 'gm_glockenspiel',
    music_box: 'gm_music_box', vibraphone: 'gm_vibraphone', vibes: 'gm_vibraphone', marimba: 'gm_marimba',
    xylophone: 'gm_xylophone', tubular_bells: 'gm_tubular_bells', dulcimer: 'gm_dulcimer',
    organ: 'gm_drawbar_organ', rock_organ: 'gm_rock_organ', church_organ: 'gm_church_organ', pipe_organ: 'gm_church_organ',
    accordion: 'gm_accordion', harmonica: 'gm_harmonica', bandoneon: 'gm_bandoneon',
    guitar: 'gm_acoustic_guitar_steel', acoustic_guitar: 'gm_acoustic_guitar_steel', nylon_guitar: 'gm_acoustic_guitar_nylon',
    classical_guitar: 'gm_acoustic_guitar_nylon', jazz_guitar: 'gm_electric_guitar_jazz', electric_guitar: 'gm_electric_guitar_clean',
    clean_guitar: 'gm_electric_guitar_clean', muted_guitar: 'gm_electric_guitar_muted', overdriven_guitar: 'gm_overdriven_guitar',
    dist_guitar: 'gm_distortion_guitar', distortion_guitar: 'gm_distortion_guitar',
    double_bass: 'gm_acoustic_bass', upright_bass: 'gm_acoustic_bass', acoustic_bass: 'gm_acoustic_bass',
    bass_guitar: 'gm_electric_bass_finger', electric_bass: 'gm_electric_bass_finger', fretless_bass: 'gm_fretless_bass',
    slap_bass: 'gm_slap_bass_1', synth_bass: 'gm_synth_bass_1',
    violin: 'gm_violin', viola: 'gm_viola', cello: 'gm_cello', contrabass: 'gm_contrabass', fiddle: 'gm_fiddle',
    strings: 'gm_string_ensemble_1', tremolo_strings: 'gm_tremolo_strings', pizzicato: 'gm_pizzicato_strings',
    harp: 'gm_orchestral_harp', timpani: 'gm_timpani', choir: 'gm_choir_aahs',
    trumpet: 'gm_trumpet', muted_trumpet: 'gm_muted_trumpet', trombone: 'gm_trombone', tuba: 'gm_tuba',
    french_horn: 'gm_french_horn', horn: 'gm_french_horn', horns: 'gm_brass_section', brass: 'gm_brass_section',
    sax: 'gm_alto_sax', saxophone: 'gm_alto_sax', soprano_sax: 'gm_soprano_sax', alto_sax: 'gm_alto_sax',
    tenor_sax: 'gm_tenor_sax', baritone_sax: 'gm_baritone_sax',
    oboe: 'gm_oboe', english_horn: 'gm_english_horn', bassoon: 'gm_bassoon', clarinet: 'gm_clarinet', piccolo: 'gm_piccolo',
    flute: 'gm_flute', recorder: 'gm_recorder', pan_flute: 'gm_pan_flute', shakuhachi: 'gm_shakuhachi', ocarina: 'gm_ocarina',
    whistle: 'gm_whistle',
    sitar: 'gm_sitar', banjo: 'gm_banjo', shamisen: 'gm_shamisen', koto: 'gm_koto', kalimba: 'gm_kalimba', bagpipe: 'gm_bagpipe',
    steel_drums: 'gm_steel_drums', taiko: 'gm_taiko_drum', agogo: 'gm_agogo', woodblock: 'gm_woodblock',
};

/** Struck and plucked instruments ring on after a note ends. The others stop with it. */
const RINGING = /celesta|glockenspiel|music_box|vibraphone|marimba|xylophone|bell|dulcimer|harp$|timpani|kalimba|steel_drums|agogo|woodblock|taiko|tom$|synth_drum|sitar|koto|banjo|shamisen/;
const release = (id: string) => id === 'piano' ? 0.3 : RINGING.test(id) ? 0.8 : /guitar/.test(id) ? 0.25 : 0.12;

export type Instrument = { file: string; level: number; semitones: number; release: number };
export const INSTRUMENTS: ReadonlyMap<string, Instrument> = new Map(
    [...Object.keys(RECORDINGS).map(id => [id, id]), ...Object.entries(EVERYDAY_NAMES)].map(([name, id]) => {
        const [file, level, cents = 0]: Recording = RECORDINGS[id as InstrumentId];
        return [name, { file, level: 10 ** (level / 20), semitones: cents / 100, release: release(id) }];
    }));

/** The names worth suggesting: each everyday instrument once. */
export const INSTRUMENT_NAMES: readonly string[] = ['piano', ...Object.entries(EVERYDAY_NAMES)
    .filter(([, id], i, all) => id !== 'piano' && all.findIndex(([, other]) => other === id) === i).map(([name]) => name)];

export const isInstrument = (name: string) => INSTRUMENTS.has(name.toLowerCase());

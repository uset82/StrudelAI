/**
 * Verified open-source GitHub drum machine & CC0 acoustic percussion catalog.
 *
 * Sources (all verified HTTP 200, CORS `*`):
 * - `ritchse/tidal-drum-machines` (via `felixroos/dough-samples/main/tidal-drum-machines.json`)
 * - `sgossner/VCSL` — CC0-1.0 Public Domain (via `felixroos/dough-samples/main/vcsl.json`)
 * - `sfzinstruments/karoryfer.big-rusty-drums` — CC0-1.0 Public Domain (local `/studio-sounds/rock-v1/`)
 *
 * All remote WAVs are loaded strictly lazily on user audio action (zero cold-load fetches).
 */

export const TIDAL_DRUM_MACHINES_BASE =
    'https://raw.githubusercontent.com/ritchse/tidal-drum-machines/main/machines/';
export const VCSL_BASE =
    'https://raw.githubusercontent.com/sgossner/VCSL/master/';
export const DOUGH_SAMPLES_BASE =
    'https://raw.githubusercontent.com/felixroos/dough-samples/main/';

const ROCK_LOCAL_BASE = '/studio-sounds/rock-v1/';

const tdm = (rel: string) => TIDAL_DRUM_MACHINES_BASE + encodeURI(rel);
/** Chrome and Edge refuse GitHub's answer for a path with a comma in it. jsDelivr serves the same files. */
export const browserUrl = (url: string) => /,|%2C/i.test(url)
    ? url.replace(/^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([^/]+)\//, 'https://cdn.jsdelivr.net/gh/$1@$2/') : url;

const vcsl = (rel: string) => browserUrl(VCSL_BASE + rel);
const localRock = (rel: string) => ROCK_LOCAL_BASE + rel;

/**
 * DJ4.18: The 22 VCSL pack banks whose sample paths contain a comma (e.g. "Kalimba, Kenya").
 * Chrome/Edge can refuse raw GitHub responses for those paths with
 * `ERR_RESPONSE_HEADERS_MULTIPLE_CONTENT_DISPOSITION`; `browserUrl` moves them to jsDelivr, which
 * serves clean headers. If that mirror also fails, the loader falls back to a CC0 recording whose
 * path has no comma at all (same instrument family where VCSL has one, otherwise the local CC0 kit).
 */
export const VCSL_COMMA_TOKENS = [
    'snare_modern', 'snare_hi', 'snare_low', 'snare_rim',
    'ocarina_small_stacc', 'ocarina_small', 'ocarina', 'ocarina_vib', 'trainwhistle',
    'kawai', 'steinway', 'psaltery_pluck', 'psaltery_spiccato', 'psaltery_bow',
    'handbells', 'kalimba', 'kalimba2', 'kalimba3', 'kalimba4', 'kalimba5',
    'shaker_large', 'shaker_small',
] as const;

const CLEAN_PIANO = vcsl('Electrophones/TX81Z/Piano%201/Piano%201_C0_vl3.wav');
const CLEAN_HARP = vcsl('Chordophones/Composite Chordophones/Concert Harp/KSHarp_A2_mf1.wav');
const CLEAN_STRUMSTICK = vcsl('Chordophones/Composite%20Chordophones/Strumstick/Finger/Strumstick_Finger_Str1_Main_D2_vl3_rr1.wav');
const CLEAN_FOLKHARP = vcsl('Chordophones/Composite%20Chordophones/Folk%20Harp/EWHarp_Normal_A%231_v3_RR1.wav');
const CLEAN_HANDCHIMES = vcsl('Idiophones/Struck%20Idiophones/Hand%20Chimes/sus_A%233_r01_main.wav');
const CLEAN_BALAFON = vcsl('Idiophones/Struck%20Idiophones/Balafon/Traditional%20Mallet/EthnicXylo_tradM_C%233_vl3_rr1_Mid.wav');
const CLEAN_SOPRANO = vcsl('Aerophones/Edge-blown%20Aerophones/Baroque%20Soprano%20Recorder/Sustain/SopRecorder_Sus_A%234_rr1_Main.wav');
const CLEAN_ALTO = vcsl('Aerophones/Edge-blown%20Aerophones/Baroque%20Alto%20Recorder/Sustain/AltRecorder_Sus_A%233_rr1_Main.wav');
const CLEAN_BALLWHISTLE = vcsl('Aerophones/Edge-blown%20Aerophones/Ball%20Whistle/Main_BallWhistle_Long-001.wav');
const CLEAN_CLAVE = vcsl('Idiophones/Struck%20Idiophones/Claves/Claves1_Hit_v1_rr1_Mid.wav');
const CLEAN_CABASA = vcsl('Idiophones/Struck%20Idiophones/Cabasa/Cabasa1_Hit_rr1_Mid.wav');

/** Clean-filename CC0 fallback recordings per comma-blocked VCSL bank (also used for `vcsl_sd` / `vcsl_rim`). */
export const CLEAN_FILENAME_FALLBACKS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    snare_modern: [localRock('snare-accent-1.wav'), localRock('snare-accent-2.wav')],
    snare_hi: [localRock('snare-soft-1.wav'), localRock('snare-accent-1.wav')],
    snare_low: [localRock('snare-soft-2.wav'), localRock('snare-soft-1.wav')],
    snare_rim: [CLEAN_CLAVE],
    ocarina_small_stacc: [CLEAN_SOPRANO],
    ocarina_small: [CLEAN_SOPRANO],
    ocarina: [CLEAN_ALTO],
    ocarina_vib: [CLEAN_ALTO],
    trainwhistle: [CLEAN_BALLWHISTLE],
    kawai: [CLEAN_PIANO],
    steinway: [CLEAN_PIANO],
    psaltery_pluck: [CLEAN_HARP],
    psaltery_spiccato: [CLEAN_STRUMSTICK],
    psaltery_bow: [CLEAN_FOLKHARP],
    handbells: [CLEAN_HANDCHIMES],
    kalimba: [CLEAN_BALAFON],
    kalimba2: [CLEAN_BALAFON],
    kalimba3: [CLEAN_BALAFON],
    kalimba4: [CLEAN_BALAFON],
    kalimba5: [CLEAN_BALAFON],
    shaker_large: [CLEAN_CABASA],
    shaker_small: [CLEAN_CABASA],
});

/**
 * Clean-path VCSL pack token of the same instrument family, used to build a pitch-matched
 * clean-filename fallback for tuned instruments (e.g. `steinway` -> `piano1`).
 */
export const CLEAN_FILENAME_FALLBACK_TOKEN: Readonly<Record<string, string>> = Object.freeze({
    snare_rim: 'clave',
    ocarina_small_stacc: 'recorder_soprano_sus',
    ocarina_small: 'recorder_soprano_sus',
    ocarina: 'recorder_alto_sus',
    ocarina_vib: 'recorder_alto_sus',
    trainwhistle: 'ballwhistle',
    kawai: 'piano1',
    steinway: 'piano1',
    psaltery_pluck: 'harp',
    psaltery_spiccato: 'strumstick',
    psaltery_bow: 'folkharp',
    handbells: 'handchimes',
    kalimba: 'balafon',
    kalimba2: 'balafon',
    kalimba3: 'balafon',
    kalimba4: 'balafon',
    kalimba5: 'balafon',
    shaker_large: 'cabasa',
    shaker_small: 'cabasa',
});

/** True when a URL path contains a comma (literal or percent-encoded). */
export const hasCommaPath = (url: string) => /,|%2C/i.test(url);

/** DJ4.18: clean-filename CC0 fallback recordings for a comma-blocked token (`vcsl_sd` / `vcsl_rim` included). */
export function cleanFilenameFallback(token: string): readonly string[] {
    const key = token.toLowerCase().replace(/^vcsl_/, '');
    const alias = key === 'sd' ? 'snare_modern' : key === 'rim' ? 'snare_rim' : key;
    return CLEAN_FILENAME_FALLBACKS[key] ?? CLEAN_FILENAME_FALLBACKS[alias] ?? [];
}

export type DrumVoiceSlot = 'bd' | 'sd' | 'cp' | 'hh' | 'oh' | 'rim' | 'lt' | 'mt' | 'ht' | 'cb' | 'rd' | 'perc';

export type DrumKitId =
    | 'AetherRock'
    | 'VCSLStudio'
    | 'RolandTR707'
    | 'LinnDrum'
    | 'RolandTR808'
    | 'RolandTR909'
    | 'AkaiMPC60'
    | 'OberheimDMX'
    | 'EmuSP12'
    | 'CasioRZ1'
    | 'BossDR110'
    | 'VCSLWorld';

export interface DrumKitDefinition {
    id: DrumKitId;
    label: string;
    shortLabel: string;
    character: string;
    sourceRepo: string;
    /** Strudel sample token registered for each canonical voice slot. */
    tokens: Record<DrumVoiceSlot, string>;
    /** Verified WAV URLs for each registered token owned by this kit. */
    samples: Record<string, readonly string[]>;
}

export const GITHUB_DRUM_KITS: Record<DrumKitId, DrumKitDefinition> = {
    AetherRock: {
        id: 'AetherRock',
        label: 'Studio Rock',
        shortLabel: 'Rock Kit',
        character: 'Acoustic close-mic rock kit (CC0 Karoryfer)',
        sourceRepo: 'sfzinstruments/karoryfer.big-rusty-drums',
        tokens: {
            bd: 'aether_rock_kick',
            sd: 'aether_rock_snare',
            cp: 'aether_rock_snare',
            hh: 'aether_rock_hat',
            oh: 'aether_rock_hat',
            rim: 'aether_rock_snare',
            lt: 'aether_rock_kick',
            mt: 'aether_rock_kick',
            ht: 'aether_rock_snare',
            cb: 'aether_rock_hat',
            rd: 'aether_rock_hat',
            perc: 'aether_rock_snare',
        },
        samples: {
            aether_rock_kick: [
                localRock('kick-accent-1.wav'),
                localRock('kick-accent-2.wav'),
                localRock('kick-soft-1.wav'),
                localRock('kick-soft-2.wav'),
            ],
            aether_rock_snare: [
                localRock('snare-accent-1.wav'),
                localRock('snare-accent-2.wav'),
                localRock('snare-soft-1.wav'),
                localRock('snare-soft-2.wav'),
            ],
            aether_rock_hat: [
                localRock('hat-soft-1.wav'),
                localRock('hat-soft-2.wav'),
                localRock('hat-accent-1.wav'),
                localRock('hat-accent-2.wav'),
            ],
        },
    },

    VCSLStudio: {
        id: 'VCSLStudio',
        label: 'VCSL Acoustic',
        shortLabel: 'VCSL Studio',
        character: 'Live acoustic concert & studio percussion (CC0 VCSL)',
        sourceRepo: 'sgossner/VCSL',
        tokens: {
            bd: 'vcsl_bd',
            sd: 'vcsl_sd',
            cp: 'vcsl_tamb',
            hh: 'vcsl_hh',
            oh: 'vcsl_tamb',
            rim: 'vcsl_rim',
            lt: 'vcsl_timpani',
            mt: 'vcsl_conga',
            ht: 'vcsl_bongo',
            cb: 'vcsl_wood',
            rd: 'vcsl_cabasa',
            perc: 'vcsl_conga',
        },
        samples: {
            vcsl_bd: [
                vcsl('Membranophones/Struck%20Membranophones/Bass%20Drum%201/BDrumNew_hit_v3_rr1_Sum.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Bass%20Drum%201/BDrumNew_hit_v2_rr1_Sum.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Bass%20Drum%201/BDrumNew_hit_v2_rr2_Sum.wav'),
            ],
            vcsl_sd: [
                vcsl('Membranophones/Struck%20Membranophones/Snare%20Drum%2C%20Modern%201/Snare2_HitNS_v4_rr1_Mid.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Snare%20Drum%2C%20Modern%201/Snare2_HitNS_v2_rr1_Mid.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Snare%20Drum%2C%20Rope%20Tension/Hi/RopeSnare_hi_sn_Main_vl2_rr1.wav'),
            ],
            vcsl_hh: [
                vcsl('Idiophones/Struck%20Idiophones/Hi-Hat%20Cymbal/HiHat_Close_rr1_Mid.wav'),
                vcsl('Idiophones/Struck%20Idiophones/Hi-Hat%20Cymbal/HiHat_Close_rr2_Mid.wav'),
                vcsl('Idiophones/Struck%20Idiophones/Hi-Hat%20Cymbal/HiHat_HitC_v1_rr1_Mid.wav'),
            ],
            vcsl_rim: [
                vcsl('Membranophones/Struck%20Membranophones/Snare%20Drum%2C%20Rope%20Tension/RopeSnare_sidestick_Main_vl2_rr1.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Snare%20Drum%2C%20Rope%20Tension/RopeSnare_sidestick_Main_vl2_rr2.wav'),
            ],
            vcsl_tamb: [
                vcsl('Idiophones/Struck%20Idiophones/Tambourine%201/Tamb1_Hit_v1_rr1_Mid.wav'),
                vcsl('Idiophones/Struck%20Idiophones/Tambourine%201/Tamb1_Hit_v2_rr1_Mid.wav'),
            ],
            vcsl_cabasa: [
                vcsl('Idiophones/Struck%20Idiophones/Cabasa/Cabasa1_Hit_rr1_Mid.wav'),
                vcsl('Idiophones/Struck%20Idiophones/Cabasa/Cabasa1_Hit_rr2_Mid.wav'),
            ],
            vcsl_wood: [
                vcsl('Idiophones/Struck%20Idiophones/Woodblock/wood_click2_mp.wav'),
                vcsl('Idiophones/Struck%20Idiophones/Woodblock/wood_click3_vl1.wav'),
            ],
            vcsl_conga: [
                vcsl('Membranophones/Struck%20Membranophones/Conga/Conga_HitFM_v2_rr1_Sum.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Conga/Conga_HitFM_v1_rr1_Sum.wav'),
            ],
            vcsl_bongo: [
                vcsl('Membranophones/Struck%20Membranophones/Bongos/BongoH_Hit1_v2_rr1_Mid.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Bongos/BongoH_Hit1_v1_rr1_Mid.wav'),
            ],
            vcsl_timpani: [
                vcsl('Membranophones/Struck%20Membranophones/Timpani%201/Hit/Timpani1_Hit_v3_rr3_Sum.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Timpani%201/Hit/Timpani1_Hit_v2_rr1_Sum.wav'),
            ],
        },
    },

    RolandTR707: {
        id: 'RolandTR707',
        label: 'Roland TR-707',
        shortLabel: 'TR-707',
        character: 'Crisp 1985 studio digital matrix drums',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'RolandTR707_bd',
            sd: 'RolandTR707_sd',
            cp: 'RolandTR707_cp',
            hh: 'RolandTR707_hh',
            oh: 'RolandTR707_oh',
            rim: 'RolandTR707_rim',
            lt: 'RolandTR707_lt',
            mt: 'RolandTR707_mt',
            ht: 'RolandTR707_ht',
            cb: 'RolandTR707_cb',
            rd: 'RolandTR707_cr',
            perc: 'RolandTR707_tb',
        },
        samples: {
            RolandTR707_bd: [tdm('RolandTR707/rolandtr707-bd/Bassdrum-01.wav'), tdm('RolandTR707/rolandtr707-bd/Bassdrum-02.wav')],
            RolandTR707_sd: [tdm('RolandTR707/rolandtr707-sd/Snaredrum-01.wav'), tdm('RolandTR707/rolandtr707-sd/Snaredrum-02.wav')],
            RolandTR707_cp: [tdm('RolandTR707/rolandtr707-cp/Clap.wav')],
            RolandTR707_hh: [tdm('RolandTR707/rolandtr707-hh/Hat Closed.wav')],
            RolandTR707_oh: [tdm('RolandTR707/rolandtr707-oh/Hat Open.wav')],
            RolandTR707_rim: [tdm('RolandTR707/rolandtr707-rim/Rimshot.wav')],
            RolandTR707_lt: [tdm('RolandTR707/rolandtr707-lt/Tom L.wav')],
            RolandTR707_mt: [tdm('RolandTR707/rolandtr707-mt/Tom M.wav')],
            RolandTR707_ht: [tdm('RolandTR707/rolandtr707-ht/Tom H.wav')],
            RolandTR707_cb: [tdm('RolandTR707/rolandtr707-cb/Cowbell.wav')],
            RolandTR707_cr: [tdm('RolandTR707/rolandtr707-cr/Crash.wav')],
            RolandTR707_tb: [tdm('RolandTR707/rolandtr707-tb/Tambourine.wav')],
        },
    },

    LinnDrum: {
        id: 'LinnDrum',
        label: 'LinnDrum',
        shortLabel: 'LinnDrum',
        character: 'Warm 80s studio EPROM drum machine',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'LinnDrum_bd',
            sd: 'LinnDrum_sd',
            cp: 'LinnDrum_cp',
            hh: 'LinnDrum_hh',
            oh: 'LinnDrum_oh',
            rim: 'LinnDrum_rim',
            lt: 'LinnDrum_lt',
            mt: 'LinnDrum_mt',
            ht: 'LinnDrum_ht',
            cb: 'LinnDrum_cb',
            rd: 'LinnDrum_rd',
            perc: 'LinnDrum_perc',
        },
        samples: {
            LinnDrum_bd: [tdm('LinnDrum/linndrum-bd/Bassdrum.wav')],
            LinnDrum_sd: [
                tdm('LinnDrum/linndrum-sd/0Snarderum-01.wav'),
                tdm('LinnDrum/linndrum-sd/0Snarderum-02.wav'),
                tdm('LinnDrum/linndrum-sd/0Snarderum-03.wav'),
            ],
            LinnDrum_cp: [tdm('LinnDrum/linndrum-cp/Clap.wav')],
            LinnDrum_hh: [
                tdm('LinnDrum/linndrum-hh/Hat Closed-01.wav'),
                tdm('LinnDrum/linndrum-hh/Hat Closed-02.wav'),
                tdm('LinnDrum/linndrum-hh/Hat Closed-03.wav'),
            ],
            LinnDrum_oh: [tdm('LinnDrum/linndrum-oh/Hat Open.wav')],
            LinnDrum_rim: [
                tdm('LinnDrum/linndrum-rim/Sidestick-01.wav'),
                tdm('LinnDrum/linndrum-rim/Sidestick-02.wav'),
            ],
            LinnDrum_lt: [tdm('LinnDrum/linndrum-lt/Tom L-01.wav'), tdm('LinnDrum/linndrum-lt/Tom L-02.wav')],
            LinnDrum_mt: [tdm('LinnDrum/linndrum-mt/Tom M-01.wav')],
            LinnDrum_ht: [tdm('LinnDrum/linndrum-ht/Tom H-01.wav'), tdm('LinnDrum/linndrum-ht/Tom H-02.wav')],
            LinnDrum_cb: [tdm('LinnDrum/linndrum-cb/Cowbell.wav')],
            LinnDrum_rd: [tdm('LinnDrum/linndrum-rd/Ride.wav')],
            LinnDrum_cr: [tdm('LinnDrum/linndrum-cr/Crash.wav')],
            LinnDrum_perc: [
                tdm('LinnDrum/linndrum-perc/Conga H-01.wav'),
                tdm('LinnDrum/linndrum-perc/Conga L-01.wav'),
                tdm('LinnDrum/linndrum-sh/Cabasa.wav'),
            ],
        },
    },

    RolandTR808: {
        id: 'RolandTR808',
        label: 'Roland TR-808',
        shortLabel: 'TR-808',
        character: 'Deep analog sub kick, snappy snare, cowbell & hats',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'RolandTR808_bd',
            sd: 'RolandTR808_sd',
            cp: 'RolandTR808_cp',
            hh: 'RolandTR808_hh',
            oh: 'RolandTR808_oh',
            rim: 'RolandTR808_rim',
            lt: 'RolandTR808_lt',
            mt: 'RolandTR808_mt',
            ht: 'RolandTR808_ht',
            cb: 'RolandTR808_cb',
            rd: 'RolandTR808_cr',
            perc: 'RolandTR808_perc',
        },
        samples: {
            RolandTR808_bd: [
                tdm('RolandTR808/rolandtr808-bd/BD0000.WAV'),
                tdm('RolandTR808/rolandtr808-bd/BD0010.WAV'),
                tdm('RolandTR808/rolandtr808-bd/BD0025.WAV'),
            ],
            RolandTR808_sd: [
                tdm('RolandTR808/rolandtr808-sd/SD0000.WAV'),
                tdm('RolandTR808/rolandtr808-sd/SD0010.WAV'),
                tdm('RolandTR808/rolandtr808-sd/SD0025.WAV'),
            ],
            RolandTR808_cp: [
                tdm('RolandTR808/rolandtr808-cp/cp0.wav'),
                tdm('RolandTR808/rolandtr808-cp/cp1.wav'),
                tdm('RolandTR808/rolandtr808-cp/cp2.wav'),
            ],
            RolandTR808_hh: [tdm('RolandTR808/rolandtr808-hh/CH.WAV')],
            RolandTR808_oh: [
                tdm('RolandTR808/rolandtr808-oh/OH00.WAV'),
                tdm('RolandTR808/rolandtr808-oh/OH10.WAV'),
                tdm('RolandTR808/rolandtr808-oh/OH25.WAV'),
            ],
            RolandTR808_rim: [tdm('RolandTR808/rolandtr808-rim/RS.WAV')],
            RolandTR808_lt: [tdm('RolandTR808/rolandtr808-lt/LT00.WAV'), tdm('RolandTR808/rolandtr808-lt/LT25.WAV')],
            RolandTR808_mt: [tdm('RolandTR808/rolandtr808-mt/MT00.WAV'), tdm('RolandTR808/rolandtr808-mt/MT25.WAV')],
            RolandTR808_ht: [tdm('RolandTR808/rolandtr808-ht/HT00.WAV'), tdm('RolandTR808/rolandtr808-ht/HT25.WAV')],
            RolandTR808_cb: [tdm('RolandTR808/rolandtr808-cb/CB.WAV'), tdm('RolandTR808/rolandtr808-cb/Cowbell.wav')],
            RolandTR808_cr: [tdm('RolandTR808/rolandtr808-cr/CY0000.WAV'), tdm('RolandTR808/rolandtr808-cr/CY0025.WAV')],
            RolandTR808_perc: [
                tdm('RolandTR808/rolandtr808-perc/CL.WAV'),
                tdm('RolandTR808/rolandtr808-perc/HC00.WAV'),
                tdm('RolandTR808/rolandtr808-sh/MA.WAV'),
            ],
        },
    },

    RolandTR909: {
        id: 'RolandTR909',
        label: 'Roland TR-909',
        shortLabel: 'TR-909',
        character: 'Punchy club/techno kick, clap, ride & crisp hats',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'RolandTR909_bd',
            sd: 'RolandTR909_sd',
            cp: 'RolandTR909_cp',
            hh: 'RolandTR909_hh',
            oh: 'RolandTR909_oh',
            rim: 'RolandTR909_rim',
            lt: 'RolandTR909_lt',
            mt: 'RolandTR909_mt',
            ht: 'RolandTR909_ht',
            cb: 'RolandTR909_rim',
            rd: 'RolandTR909_rd',
            perc: 'RolandTR909_perc',
        },
        samples: {
            RolandTR909_bd: [
                tdm('RolandTR909/rolandtr909-bd/Bassdrum-01.wav'),
                tdm('RolandTR909/rolandtr909-bd/Bassdrum-02.wav'),
                tdm('RolandTR909/rolandtr909-bd/Bassdrum-03.wav'),
            ],
            RolandTR909_sd: [
                tdm('RolandTR909/rolandtr909-sd/sd01.wav'),
                tdm('RolandTR909/rolandtr909-sd/sd02.wav'),
                tdm('RolandTR909/rolandtr909-sd/naredrum.wav'),
            ],
            RolandTR909_cp: [
                tdm('RolandTR909/rolandtr909-cp/Clap.wav'),
                tdm('RolandTR909/rolandtr909-cp/cp01.wav'),
                tdm('RolandTR909/rolandtr909-cp/cp02.wav'),
            ],
            RolandTR909_hh: [
                tdm('RolandTR909/rolandtr909-hh/hh01.wav'),
                tdm('RolandTR909/rolandtr909-hh/hh02.wav'),
                tdm('RolandTR909/rolandtr909-hh/hh03.wav'),
            ],
            RolandTR909_oh: [
                tdm('RolandTR909/rolandtr909-oh/Hat Open.wav'),
                tdm('RolandTR909/rolandtr909-oh/oh01.wav'),
                tdm('RolandTR909/rolandtr909-oh/oh02.wav'),
            ],
            RolandTR909_rim: [
                tdm('RolandTR909/rolandtr909-rim/Rimhot.wav'),
                tdm('RolandTR909/rolandtr909-rim/rs01.wav'),
                tdm('RolandTR909/rolandtr909-rim/rs02.wav'),
            ],
            RolandTR909_lt: [tdm('RolandTR909/rolandtr909-lt/Tom L.wav'), tdm('RolandTR909/rolandtr909-lt/lt01.wav')],
            RolandTR909_mt: [tdm('RolandTR909/rolandtr909-mt/Tom M.wav'), tdm('RolandTR909/rolandtr909-mt/mt01.wav')],
            RolandTR909_ht: [tdm('RolandTR909/rolandtr909-ht/Tom H.wav'), tdm('RolandTR909/rolandtr909-ht/ht01.wav')],
            RolandTR909_rd: [tdm('RolandTR909/rolandtr909-rd/Ride.wav'), tdm('RolandTR909/rolandtr909-rd/rd01.wav')],
            RolandTR909_cr: [tdm('RolandTR909/rolandtr909-cr/Crash.wav'), tdm('RolandTR909/rolandtr909-cr/cr01.wav')],
            RolandTR909_perc: [tdm('RolandTR909/rolandtr909-rim/rs01.wav'), tdm('RolandTR909/rolandtr909-ht/ht01.wav')],
        },
    },

    AkaiMPC60: {
        id: 'AkaiMPC60',
        label: 'Akai MPC-60',
        shortLabel: 'MPC-60',
        character: 'Dusty 12-bit boom-bap sampler drums',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'AkaiMPC60_bd',
            sd: 'AkaiMPC60_sd',
            cp: 'AkaiMPC60_cp',
            hh: 'AkaiMPC60_hh',
            oh: 'AkaiMPC60_oh',
            rim: 'AkaiMPC60_rim',
            lt: 'AkaiMPC60_lt',
            mt: 'AkaiMPC60_mt',
            ht: 'AkaiMPC60_ht',
            cb: 'AkaiMPC60_perc',
            rd: 'AkaiMPC60_rd',
            perc: 'AkaiMPC60_perc',
        },
        samples: {
            AkaiMPC60_bd: [tdm('AkaiMPC60/akaimpc60-bd/0 Bassdrum.wav'), tdm('AkaiMPC60/akaimpc60-bd/Bassdrum Gated.wav')],
            AkaiMPC60_sd: [
                tdm('AkaiMPC60/akaimpc60-sd/Snare 1.wav'),
                tdm('AkaiMPC60/akaimpc60-sd/Snare 2.wav'),
                tdm('AkaiMPC60/akaimpc60-sd/Snare 3.wav'),
            ],
            AkaiMPC60_cp: [tdm('AkaiMPC60/akaimpc60-cp/Clap.wav')],
            AkaiMPC60_hh: [tdm('AkaiMPC60/akaimpc60-hh/Closed Hat.wav')],
            AkaiMPC60_oh: [tdm('AkaiMPC60/akaimpc60-oh/Open Hat.wav')],
            AkaiMPC60_rim: [tdm('AkaiMPC60/akaimpc60-rim/Rim Gated.wav')],
            AkaiMPC60_lt: [tdm('AkaiMPC60/akaimpc60-lt/Tom L.wav')],
            AkaiMPC60_mt: [tdm('AkaiMPC60/akaimpc60-mt/Tom M.wav')],
            AkaiMPC60_ht: [tdm('AkaiMPC60/akaimpc60-ht/Tom H.wav')],
            AkaiMPC60_rd: [tdm('AkaiMPC60/akaimpc60-rd/Ride.wav')],
            AkaiMPC60_cr: [tdm('AkaiMPC60/akaimpc60-cr/Crash.wav')],
            AkaiMPC60_perc: [
                tdm('AkaiMPC60/akaimpc60-perc/Bongo.wav'),
                tdm('AkaiMPC60/akaimpc60-perc/Conga H.wav'),
                tdm('AkaiMPC60/akaimpc60-perc/Click.wav'),
            ],
        },
    },

    OberheimDMX: {
        id: 'OberheimDMX',
        label: 'Oberheim DMX',
        shortLabel: 'DMX',
        character: 'Fat 80s electro & hip-hop punch',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'OberheimDMX_bd',
            sd: 'OberheimDMX_sd',
            cp: 'OberheimDMX_cp',
            hh: 'OberheimDMX_hh',
            oh: 'OberheimDMX_oh',
            rim: 'OberheimDMX_rim',
            lt: 'OberheimDMX_lt',
            mt: 'OberheimDMX_mt',
            ht: 'OberheimDMX_ht',
            cb: 'OberheimDMX_rim',
            rd: 'OberheimDMX_rd',
            perc: 'OberheimDMX_sh',
        },
        samples: {
            OberheimDMX_bd: [
                tdm('OberheimDMX/oberheimdmx-bd/Bassdrum-01.wav'),
                tdm('OberheimDMX/oberheimdmx-bd/Bassdrum-02.wav'),
                tdm('OberheimDMX/oberheimdmx-bd/Bassdrum-03.wav'),
            ],
            OberheimDMX_sd: [
                tdm('OberheimDMX/oberheimdmx-sd/Snaredrum-01.wav'),
                tdm('OberheimDMX/oberheimdmx-sd/Snaredrum-02.wav'),
                tdm('OberheimDMX/oberheimdmx-sd/Snaredrum-03.wav'),
            ],
            OberheimDMX_cp: [tdm('OberheimDMX/oberheimdmx-cp/Clap.wav')],
            OberheimDMX_hh: [tdm('OberheimDMX/oberheimdmx-hh/Hat Closed.wav')],
            OberheimDMX_oh: [tdm('OberheimDMX/oberheimdmx-oh/Hat Open.wav')],
            OberheimDMX_rim: [tdm('OberheimDMX/oberheimdmx-rim/Rim Shot.wav')],
            OberheimDMX_lt: [tdm('OberheimDMX/oberheimdmx-lt/Tom L.wav')],
            OberheimDMX_mt: [tdm('OberheimDMX/oberheimdmx-mt/Tom M.wav')],
            OberheimDMX_ht: [tdm('OberheimDMX/oberheimdmx-ht/Tom H.wav')],
            OberheimDMX_rd: [tdm('OberheimDMX/oberheimdmx-rd/Ride.wav')],
            OberheimDMX_cr: [tdm('OberheimDMX/oberheimdmx-cr/Crash.wav')],
            OberheimDMX_sh: [tdm('OberheimDMX/oberheimdmx-sh/Cabasa.wav'), tdm('OberheimDMX/oberheimdmx-tb/Tamborine.wav')],
        },
    },

    EmuSP12: {
        id: 'EmuSP12',
        label: 'E-mu SP-12',
        shortLabel: 'SP-12',
        character: 'Gritty 12-bit 26 kHz hardware crunch',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'EmuSP12_bd',
            sd: 'EmuSP12_sd',
            cp: 'EmuSP12_cp',
            hh: 'EmuSP12_hh',
            oh: 'EmuSP12_oh',
            rim: 'EmuSP12_rim',
            lt: 'EmuSP12_lt',
            mt: 'EmuSP12_mt',
            ht: 'EmuSP12_ht',
            cb: 'EmuSP12_cb',
            rd: 'EmuSP12_rd',
            perc: 'EmuSP12_misc',
        },
        samples: {
            EmuSP12_bd: [
                tdm('EmuSP12/emusp12-bd/Bassdrum-01.wav'),
                tdm('EmuSP12/emusp12-bd/Bassdrum-02.wav'),
                tdm('EmuSP12/emusp12-bd/Bassdrum-03.wav'),
            ],
            EmuSP12_sd: [
                tdm('EmuSP12/emusp12-sd/Snaredrum-01.wav'),
                tdm('EmuSP12/emusp12-sd/Snaredrum-02.wav'),
                tdm('EmuSP12/emusp12-sd/Snaredrum-03.wav'),
            ],
            EmuSP12_cp: [tdm('EmuSP12/emusp12-cp/Clap.wav')],
            EmuSP12_hh: [tdm('EmuSP12/emusp12-hh/Hat Closed-01.wav'), tdm('EmuSP12/emusp12-hh/Hat Closed-02.wav')],
            EmuSP12_oh: [tdm('EmuSP12/emusp12-oh/Hhopen1.wav')],
            EmuSP12_rim: [tdm('EmuSP12/emusp12-rim/zRim Shot-01.wav'), tdm('EmuSP12/emusp12-rim/zRim Shot-02.wav')],
            EmuSP12_lt: [tdm('EmuSP12/emusp12-lt/Tom L-01.wav'), tdm('EmuSP12/emusp12-lt/Tom L-02.wav')],
            EmuSP12_mt: [tdm('EmuSP12/emusp12-mt/Tom M-01.wav'), tdm('EmuSP12/emusp12-mt/Tom M-02.wav')],
            EmuSP12_ht: [tdm('EmuSP12/emusp12-ht/Tom H-01.wav'), tdm('EmuSP12/emusp12-ht/Tom H-02.wav')],
            EmuSP12_cb: [tdm('EmuSP12/emusp12-cb/Cowbell.wav')],
            EmuSP12_rd: [tdm('EmuSP12/emusp12-rd/Ride.wav')],
            EmuSP12_misc: [
                tdm('EmuSP12/emusp12-misc/Metal-01.wav'),
                tdm('EmuSP12/emusp12-misc/Metal-02.wav'),
                tdm('EmuSP12/emusp12-perc/Blow1.wav'),
            ],
        },
    },

    CasioRZ1: {
        id: 'CasioRZ1',
        label: 'Casio RZ-1',
        shortLabel: 'RZ-1',
        character: 'Raw 8-bit PCM sampling drum machine',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'CasioRZ1_bd',
            sd: 'CasioRZ1_sd',
            cp: 'CasioRZ1_cp',
            hh: 'CasioRZ1_hh',
            oh: 'CasioRZ1_oh',
            rim: 'CasioRZ1_rim',
            lt: 'CasioRZ1_lt',
            mt: 'CasioRZ1_mt',
            ht: 'CasioRZ1_ht',
            cb: 'CasioRZ1_cb',
            rd: 'CasioRZ1_rd',
            perc: 'CasioRZ1_cb',
        },
        samples: {
            CasioRZ1_bd: [tdm('CasioRZ1/casiorz1-bd/Bassdrum.wav')],
            CasioRZ1_sd: [tdm('CasioRZ1/casiorz1-sd/0Snaredrum.wav')],
            CasioRZ1_cp: [tdm('CasioRZ1/casiorz1-cp/Clap.wav')],
            CasioRZ1_hh: [tdm('CasioRZ1/casiorz1-hh/Hat Closed.wav')],
            CasioRZ1_oh: [tdm('CasioRZ1/casiorz1-rd/Hat Open.wav')],
            CasioRZ1_rim: [tdm('CasioRZ1/casiorz1-rim/Rim Shot.wav')],
            CasioRZ1_lt: [tdm('CasioRZ1/casiorz1-lt/Tom L.wav')],
            CasioRZ1_mt: [tdm('CasioRZ1/casiorz1-mt/Tom M.wav')],
            CasioRZ1_ht: [tdm('CasioRZ1/casiorz1-ht/Tom H.wav')],
            CasioRZ1_cb: [tdm('CasioRZ1/casiorz1-cb/Cowbell.wav')],
            CasioRZ1_rd: [tdm('CasioRZ1/casiorz1-rd/Ride.wav'), tdm('CasioRZ1/casiorz1-cr/Crash.wav')],
        },
    },

    BossDR110: {
        id: 'BossDR110',
        label: 'Boss DR-110',
        shortLabel: 'DR-110',
        character: 'Snappy analog pocket drum machine',
        sourceRepo: 'ritchse/tidal-drum-machines',
        tokens: {
            bd: 'BossDR110_bd',
            sd: 'BossDR110_sd',
            cp: 'BossDR110_cp',
            hh: 'BossDR110_hh',
            oh: 'BossDR110_oh',
            rim: 'BossDR110_cp',
            lt: 'BossDR110_bd',
            mt: 'BossDR110_sd',
            ht: 'BossDR110_cp',
            cb: 'BossDR110_rd',
            rd: 'BossDR110_rd',
            perc: 'BossDR110_cr',
        },
        samples: {
            BossDR110_bd: [tdm('BossDR110/bossdr110-bd/Bassdrum.wav')],
            BossDR110_sd: [tdm('BossDR110/bossdr110-sd/Snaredrum.wav')],
            BossDR110_cp: [tdm('BossDR110/bossdr110-cp/Clap.wav')],
            BossDR110_hh: [tdm('BossDR110/bossdr110-hh/Hat Closed.wav')],
            BossDR110_oh: [tdm('BossDR110/bossdr110-oh/Hat Open.wav')],
            BossDR110_rd: [tdm('BossDR110/bossdr110-rd/Ride.wav')],
            BossDR110_cr: [tdm('BossDR110/bossdr110-cr/Crash.wav')],
        },
    },

    VCSLWorld: {
        id: 'VCSLWorld',
        label: 'VCSL World Perc',
        shortLabel: 'World Perc',
        character: 'Organic darbuka, frame drum, bongos & congas (CC0 VCSL)',
        sourceRepo: 'sgossner/VCSL',
        tokens: {
            bd: 'vcsl_framedrum',
            sd: 'vcsl_darbuka',
            cp: 'vcsl_bongo',
            hh: 'vcsl_cabasa',
            oh: 'vcsl_tamb',
            rim: 'vcsl_wood',
            lt: 'vcsl_timpani',
            mt: 'vcsl_conga',
            ht: 'vcsl_bongo',
            cb: 'vcsl_wood',
            rd: 'vcsl_tamb',
            perc: 'vcsl_darbuka',
        },
        samples: {
            vcsl_framedrum: [
                vcsl('Membranophones/Struck%20Membranophones/Frame%20Drum/HDrumL_Hand_rr1_Sum.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Frame%20Drum/HDrumL_HitMuted_v2_rr1_Sum.wav'),
            ],
            vcsl_darbuka: [
                vcsl('Membranophones/Struck%20Membranophones/Darbuka/Darbuka_1_hit_vl2_rr1.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Darbuka/Darbuka_1_hit_vl1_rr1.wav'),
                vcsl('Membranophones/Struck%20Membranophones/Darbuka/Darbuka_1_hit_vl1_rr2.wav'),
            ],
        },
    },
};

export const DRUM_KIT_IDS: readonly DrumKitId[] = Object.keys(GITHUB_DRUM_KITS) as DrumKitId[];

export function isDrumKitId(value: string | undefined | null): value is DrumKitId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(GITHUB_DRUM_KITS, value);
}

/** Flat lookup of every real drum sample token (lowercase) -> verified WAV URLs. */
const TOKEN_URL_MAP = new Map<string, readonly string[]>();

for (const kit of Object.values(GITHUB_DRUM_KITS)) {
    for (const [token, urls] of Object.entries(kit.samples)) {
        TOKEN_URL_MAP.set(token.toLowerCase(), urls);
    }
}

// Register canonical shorthand & legacy alias tokens against real recorded drums
// so `s("bd sd hh cp")`, `linn_bd`, `dmx_sd`, etc. play real audio instead of synthetic noise.
const ALIAS_TARGETS: ReadonlyArray<[string, string]> = [
    ['bd', 'RolandTR909_bd'],
    ['kick', 'RolandTR909_bd'],
    ['sd', 'RolandTR909_sd'],
    ['sn', 'RolandTR909_sd'],
    ['snare', 'RolandTR909_sd'],
    ['cp', 'RolandTR909_cp'],
    ['clap', 'RolandTR909_cp'],
    ['RolandTR808_clap', 'RolandTR808_cp'],
    ['hh', 'RolandTR909_hh'],
    ['hat', 'RolandTR909_hh'],
    ['hihat', 'RolandTR909_hh'],
    ['oh', 'RolandTR909_oh'],
    ['openhat', 'RolandTR909_oh'],
    ['rd', 'RolandTR909_rd'],
    ['ride', 'RolandTR909_rd'],
    ['cr', 'RolandTR909_cr'],
    ['crash', 'RolandTR909_cr'],
    ['cymbal', 'RolandTR909_cr'],
    ['rim', 'RolandTR909_rim'],
    ['rimshot', 'RolandTR909_rim'],
    ['rs', 'RolandTR909_rim'],
    ['cb', 'RolandTR808_cb'],
    ['cowbell', 'RolandTR808_cb'],
    ['clave', 'RolandTR808_perc'],
    ['RolandTR808_clave', 'RolandTR808_perc'],
    ['tom', 'RolandTR808_mt'],
    ['lt', 'RolandTR808_lt'],
    ['mt', 'RolandTR808_mt'],
    ['ht', 'RolandTR808_ht'],
    ['perc', 'LinnDrum_perc'],
    ['shaker', 'vcsl_cabasa'],
    ['tamb', 'vcsl_tamb'],
    ['linn_bd', 'LinnDrum_bd'],
    ['linn_sd', 'LinnDrum_sd'],
    ['linn_hh', 'LinnDrum_hh'],
    ['linn_oh', 'LinnDrum_oh'],
    ['linn_cp', 'LinnDrum_cp'],
    ['linn_rim', 'LinnDrum_rim'],
    ['linn_perc', 'LinnDrum_perc'],
    ['dmx_bd', 'OberheimDMX_bd'],
    ['dmx_sd', 'OberheimDMX_sd'],
    ['dmx_hh', 'OberheimDMX_hh'],
    ['dmx_oh', 'OberheimDMX_oh'],
    ['dmx_cp', 'OberheimDMX_cp'],
    ['dmx_cr', 'OberheimDMX_cr'],
];

for (const [alias, target] of ALIAS_TARGETS) {
    const urls = TOKEN_URL_MAP.get(target.toLowerCase());
    if (urls && !TOKEN_URL_MAP.has(alias.toLowerCase())) {
        TOKEN_URL_MAP.set(alias.toLowerCase(), urls);
    }
}

/** Returns all curated sample banks (canonical tokens + aliases) for Strudel superdough registration. */
export function getAllCuratedDrumSampleBanks(): Array<{ token: string; urls: readonly string[] }> {
    const out: Array<{ token: string; urls: readonly string[] }> = [];
    const seen = new Set<string>();
    for (const kit of Object.values(GITHUB_DRUM_KITS)) {
        for (const [token, urls] of Object.entries(kit.samples)) {
            if (token.startsWith('aether_rock_')) continue; // already registered by registerStudioSounds()
            const key = token.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ token, urls });
        }
    }
    for (const [alias, target] of ALIAS_TARGETS) {
        const urls = TOKEN_URL_MAP.get(target.toLowerCase());
        const key = alias.toLowerCase();
        if (!urls || seen.has(key)) continue;
        seen.add(key);
        out.push({ token: alias, urls });
    }
    return out;
}

/** Resolve any curated GitHub/local drum sample token (`RolandTR909_bd:1`, `AkaiMPC60_sd`, `bd`, etc.) to a WAV URL. */
export function resolveGitHubDrumSample(
    sound: string,
    sampleIndex?: number,
): { url: string; index: number; playbackRate: number; fallbackUrl?: string } | null {
    const match = /^([a-z][a-z\d_-]*)(?::(-?\d+))?$/i.exec(sound.trim());
    if (!match) return null;
    const id = match[1].toLowerCase();
    const urls = TOKEN_URL_MAP.get(id);
    if (!urls || urls.length === 0) return null;
    const rawN = sampleIndex ?? Number(match[2] ?? 0);
    const n = Number.isFinite(rawN) ? rawN : 0;
    const index = ((Math.round(n) % urls.length) + urls.length) % urls.length;
    const url = urls[index];
    // Provide local offline CC0 fallback for remote GitHub WAVs
    let fallbackUrl: string | undefined;
    if (url.startsWith('http')) {
        if (/(?:^|_)(?:bd|kick|lt|mt|framedrum|timpani)$/.test(id)) {
            fallbackUrl = localRock('kick-accent-1.wav');
        } else if (/(?:^|_)(?:hh|oh|hat|hihat|rd|ride|cr|crash|tamb|cabasa|sh)$/.test(id)) {
            fallbackUrl = localRock('hat-soft-1.wav');
        } else {
            fallbackUrl = localRock('snare-accent-1.wav');
        }
    }
    return { url, index, playbackRate: 1, fallbackUrl };
}

/** 12 chromatic ring branches (C..B) mapped to distinct kit voices & takes when editing Drums in Grow. */
export const DRUM_BRANCH_ARTICULATIONS: ReadonlyArray<{
    slot: DrumVoiceSlot;
    take: number;
    label: string;
}> = [
    { slot: 'bd', take: 0, label: 'Kick' },
    { slot: 'bd', take: 1, label: 'Kick Alt' },
    { slot: 'sd', take: 0, label: 'Snare' },
    { slot: 'sd', take: 1, label: 'Snare Alt' },
    { slot: 'cp', take: 0, label: 'Clap' },
    { slot: 'hh', take: 0, label: 'Closed Hat' },
    { slot: 'rim', take: 0, label: 'Rimshot' },
    { slot: 'oh', take: 0, label: 'Open Hat' },
    { slot: 'lt', take: 0, label: 'Low Tom' },
    { slot: 'mt', take: 0, label: 'Mid Tom' },
    { slot: 'ht', take: 0, label: 'High Tom' },
    { slot: 'rd', take: 0, label: 'Ride / Perc' },
];

export interface DrumGrooveStep {
    /** 16th-note step index (0..15) within a 1-bar groove. */
    step: number;
    voice: DrumVoiceSlot;
    velocity: number;
    take?: number;
}

export interface DrumGrooveTemplate {
    id: string;
    name: string;
    depth: 'gentle' | 'wild' | 'chaos';
    /** Compact readable mini-notation preview shown in the Mutation Library row. */
    preview: string;
    /** 16-step groove events played by GardenAuditionEngine on Play / Audition. */
    events: readonly DrumGrooveStep[];
}

export const DRUM_GROOVE_TEMPLATES: Record<'gentle' | 'wild' | 'chaos', readonly DrumGrooveTemplate[]> = {
    gentle: [
        {
            id: 'gentle-pocket',
            name: 'Pocket',
            depth: 'gentle',
            preview: 'bd ~ sd ~ · hh*8',
            events: [
                { step: 0, voice: 'bd', velocity: 0.96 },
                { step: 4, voice: 'sd', velocity: 0.82 },
                { step: 8, voice: 'bd', velocity: 0.92 },
                { step: 12, voice: 'sd', velocity: 0.85 },
                { step: 0, voice: 'hh', velocity: 0.42 },
                { step: 2, voice: 'hh', velocity: 0.36 },
                { step: 4, voice: 'hh', velocity: 0.45 },
                { step: 6, voice: 'hh', velocity: 0.34 },
                { step: 8, voice: 'hh', velocity: 0.42 },
                { step: 10, voice: 'hh', velocity: 0.36 },
                { step: 12, voice: 'hh', velocity: 0.45 },
                { step: 14, voice: 'hh', velocity: 0.38 },
            ],
        },
        {
            id: 'gentle-four',
            name: 'Four-Floor',
            depth: 'gentle',
            preview: 'bd*4 · ~ cp ~ cp · ~ hh',
            events: [
                { step: 0, voice: 'bd', velocity: 0.95 },
                { step: 4, voice: 'bd', velocity: 0.92 },
                { step: 8, voice: 'bd', velocity: 0.95 },
                { step: 12, voice: 'bd', velocity: 0.92 },
                { step: 4, voice: 'cp', velocity: 0.78 },
                { step: 12, voice: 'cp', velocity: 0.8 },
                { step: 2, voice: 'hh', velocity: 0.46 },
                { step: 6, voice: 'hh', velocity: 0.46 },
                { step: 10, voice: 'hh', velocity: 0.46 },
                { step: 14, voice: 'oh', velocity: 0.48 },
            ],
        },
        {
            id: 'gentle-rim',
            name: 'Rim Pulse',
            depth: 'gentle',
            preview: 'bd ~ ~ bd ~ rim · hh*4',
            events: [
                { step: 0, voice: 'bd', velocity: 0.92 },
                { step: 4, voice: 'rim', velocity: 0.76 },
                { step: 7, voice: 'bd', velocity: 0.72 },
                { step: 10, voice: 'bd', velocity: 0.88 },
                { step: 12, voice: 'rim', velocity: 0.8 },
                { step: 0, voice: 'hh', velocity: 0.38 },
                { step: 4, voice: 'hh', velocity: 0.42 },
                { step: 8, voice: 'hh', velocity: 0.38 },
                { step: 12, voice: 'hh', velocity: 0.42 },
            ],
        },
        {
            id: 'gentle-downtempo',
            name: 'Laidback',
            depth: 'gentle',
            preview: 'bd ~ ~ ~ sd ~ bd ~ · hh*8',
            events: [
                { step: 0, voice: 'bd', velocity: 0.95 },
                { step: 4, voice: 'sd', velocity: 0.84 },
                { step: 10, voice: 'bd', velocity: 0.88 },
                { step: 12, voice: 'sd', velocity: 0.82 },
                { step: 0, voice: 'hh', velocity: 0.4 },
                { step: 2, voice: 'hh', velocity: 0.32 },
                { step: 6, voice: 'hh', velocity: 0.38 },
                { step: 8, voice: 'hh', velocity: 0.4 },
                { step: 14, voice: 'oh', velocity: 0.42 },
            ],
        },
        {
            id: 'gentle-deep',
            name: 'Deep Pulse',
            depth: 'gentle',
            preview: 'bd*4 · ~ ~ oh ~ · ~ rim',
            events: [
                { step: 0, voice: 'bd', velocity: 0.96 },
                { step: 4, voice: 'bd', velocity: 0.9 },
                { step: 8, voice: 'bd', velocity: 0.94 },
                { step: 12, voice: 'bd', velocity: 0.9 },
                { step: 2, voice: 'oh', velocity: 0.44 },
                { step: 6, voice: 'rim', velocity: 0.7 },
                { step: 10, voice: 'oh', velocity: 0.46 },
                { step: 14, voice: 'rim', velocity: 0.72 },
            ],
        },
        {
            id: 'gentle-boombap',
            name: 'Warm Boom',
            depth: 'gentle',
            preview: 'bd ~ ~ bd sd ~ bd ~ · hh*8',
            events: [
                { step: 0, voice: 'bd', velocity: 0.96 },
                { step: 4, voice: 'sd', velocity: 0.86 },
                { step: 7, voice: 'bd', velocity: 0.78 },
                { step: 8, voice: 'bd', velocity: 0.9 },
                { step: 12, voice: 'sd', velocity: 0.88 },
                { step: 0, voice: 'hh', velocity: 0.42 },
                { step: 2, voice: 'hh', velocity: 0.35 },
                { step: 4, voice: 'hh', velocity: 0.44 },
                { step: 8, voice: 'hh', velocity: 0.42 },
                { step: 12, voice: 'hh', velocity: 0.44 },
                { step: 14, voice: 'hh', velocity: 0.38 },
            ],
        },
        {
            id: 'gentle-shuffle',
            name: 'Soft Swing',
            depth: 'gentle',
            preview: 'bd ~ sd ~ · rd*4 · perc',
            events: [
                { step: 0, voice: 'bd', velocity: 0.9 },
                { step: 4, voice: 'sd', velocity: 0.78 },
                { step: 8, voice: 'bd', velocity: 0.88 },
                { step: 12, voice: 'sd', velocity: 0.8 },
                { step: 0, voice: 'rd', velocity: 0.48 },
                { step: 3, voice: 'perc', velocity: 0.56 },
                { step: 6, voice: 'rd', velocity: 0.45 },
                { step: 10, voice: 'rd', velocity: 0.48 },
                { step: 14, voice: 'perc', velocity: 0.54 },
            ],
        },
        {
            id: 'gentle-minimal',
            name: 'Minimal Tap',
            depth: 'gentle',
            preview: 'bd ~ ~ bd ~ ~ bd ~ · cp',
            events: [
                { step: 0, voice: 'bd', velocity: 0.94 },
                { step: 6, voice: 'bd', velocity: 0.84 },
                { step: 12, voice: 'cp', velocity: 0.8 },
                { step: 4, voice: 'cp', velocity: 0.76 },
                { step: 2, voice: 'hh', velocity: 0.4 },
                { step: 8, voice: 'hh', velocity: 0.4 },
                { step: 10, voice: 'hh', velocity: 0.36 },
                { step: 14, voice: 'hh', velocity: 0.4 },
            ],
        },
        {
            id: 'gentle-organic',
            name: 'Organic',
            depth: 'gentle',
            preview: 'bd ~ mt ~ sd ~ lt ~ · perc',
            events: [
                { step: 0, voice: 'bd', velocity: 0.92 },
                { step: 3, voice: 'mt', velocity: 0.68 },
                { step: 4, voice: 'sd', velocity: 0.8 },
                { step: 8, voice: 'bd', velocity: 0.88 },
                { step: 10, voice: 'lt', velocity: 0.7 },
                { step: 12, voice: 'sd', velocity: 0.82 },
                { step: 14, voice: 'perc', velocity: 0.62 },
            ],
        },
    ],

    wild: [
        {
            id: 'wild-techno',
            name: 'Techno Drive',
            depth: 'wild',
            preview: 'bd*4 · ~ cp ~ cp · hh*16 · ~ oh',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 4, voice: 'bd', velocity: 0.98 },
                { step: 8, voice: 'bd', velocity: 1.0 },
                { step: 12, voice: 'bd', velocity: 0.98 },
                { step: 4, voice: 'cp', velocity: 0.86 },
                { step: 12, voice: 'cp', velocity: 0.88 },
                { step: 2, voice: 'oh', velocity: 0.56 },
                { step: 6, voice: 'oh', velocity: 0.54 },
                { step: 10, voice: 'oh', velocity: 0.56 },
                { step: 14, voice: 'oh', velocity: 0.58 },
                { step: 1, voice: 'hh', velocity: 0.34 },
                { step: 3, voice: 'hh', velocity: 0.38 },
                { step: 5, voice: 'hh', velocity: 0.34 },
                { step: 7, voice: 'hh', velocity: 0.38 },
                { step: 9, voice: 'hh', velocity: 0.34 },
                { step: 11, voice: 'hh', velocity: 0.38 },
                { step: 13, voice: 'hh', velocity: 0.34 },
                { step: 15, voice: 'hh', velocity: 0.42 },
            ],
        },
        {
            id: 'wild-808-bounce',
            name: '808 Bounce',
            depth: 'wild',
            preview: 'bd ~ ~ bd ~ sd ~ bd · cb · hh*8',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 4, voice: 'sd', velocity: 0.9 },
                { step: 6, voice: 'bd', velocity: 0.88 },
                { step: 10, voice: 'bd', velocity: 0.94 },
                { step: 12, voice: 'sd', velocity: 0.92 },
                { step: 12, voice: 'cp', velocity: 0.72 },
                { step: 3, voice: 'cb', velocity: 0.62 },
                { step: 11, voice: 'cb', velocity: 0.64 },
                { step: 0, voice: 'hh', velocity: 0.45 },
                { step: 2, voice: 'hh', velocity: 0.4 },
                { step: 4, voice: 'hh', velocity: 0.48 },
                { step: 6, voice: 'hh', velocity: 0.38 },
                { step: 8, voice: 'hh', velocity: 0.45 },
                { step: 10, voice: 'hh', velocity: 0.42 },
                { step: 14, voice: 'oh', velocity: 0.52 },
            ],
        },
        {
            id: 'wild-mpc-bap',
            name: 'MPC Crunch',
            depth: 'wild',
            preview: 'bd ~ ~ bd sd [~ sd] bd ~ · hh*8',
            events: [
                { step: 0, voice: 'bd', velocity: 0.98 },
                { step: 4, voice: 'sd', velocity: 0.92 },
                { step: 7, voice: 'sd', velocity: 0.56, take: 1 },
                { step: 9, voice: 'bd', velocity: 0.88 },
                { step: 10, voice: 'bd', velocity: 0.94, take: 1 },
                { step: 12, voice: 'sd', velocity: 0.94 },
                { step: 15, voice: 'rim', velocity: 0.62 },
                { step: 0, voice: 'hh', velocity: 0.46 },
                { step: 2, voice: 'hh', velocity: 0.38 },
                { step: 4, voice: 'hh', velocity: 0.5 },
                { step: 6, voice: 'hh', velocity: 0.36 },
                { step: 8, voice: 'hh', velocity: 0.46 },
                { step: 12, voice: 'hh', velocity: 0.5 },
                { step: 14, voice: 'oh', velocity: 0.5 },
            ],
        },
        {
            id: 'wild-electro',
            name: 'Electro Funk',
            depth: 'wild',
            preview: 'bd ~ ~ ~ sd ~ bd ~ ~ ~ bd ~ sd ~ · cp',
            events: [
                { step: 0, voice: 'bd', velocity: 0.98 },
                { step: 4, voice: 'sd', velocity: 0.9 },
                { step: 4, voice: 'cp', velocity: 0.72 },
                { step: 6, voice: 'bd', velocity: 0.92 },
                { step: 10, voice: 'bd', velocity: 0.88 },
                { step: 12, voice: 'sd', velocity: 0.94 },
                { step: 12, voice: 'cp', velocity: 0.76 },
                { step: 14, voice: 'mt', velocity: 0.7 },
                { step: 15, voice: 'lt', velocity: 0.74 },
                { step: 0, voice: 'hh', velocity: 0.48 },
                { step: 2, voice: 'hh', velocity: 0.42 },
                { step: 8, voice: 'oh', velocity: 0.54 },
                { step: 10, voice: 'hh', velocity: 0.46 },
            ],
        },
        {
            id: 'wild-breakbeat',
            name: 'Breakbeat',
            depth: 'wild',
            preview: 'bd ~ ~ ~ sd ~ ~ sd ~ bd bd ~ sd ~',
            events: [
                { step: 0, voice: 'bd', velocity: 0.98 },
                { step: 4, voice: 'sd', velocity: 0.92 },
                { step: 7, voice: 'sd', velocity: 0.62, take: 1 },
                { step: 9, voice: 'sd', velocity: 0.58, take: 1 },
                { step: 10, voice: 'bd', velocity: 0.94 },
                { step: 12, voice: 'sd', velocity: 0.94 },
                { step: 15, voice: 'bd', velocity: 0.78 },
                { step: 0, voice: 'hh', velocity: 0.48 },
                { step: 2, voice: 'hh', velocity: 0.42 },
                { step: 4, voice: 'hh', velocity: 0.5 },
                { step: 6, voice: 'oh', velocity: 0.52 },
                { step: 8, voice: 'hh', velocity: 0.46 },
                { step: 10, voice: 'hh', velocity: 0.42 },
                { step: 12, voice: 'hh', velocity: 0.5 },
                { step: 14, voice: 'hh', velocity: 0.44 },
            ],
        },
        {
            id: 'wild-garage',
            name: '2-Step Skip',
            depth: 'wild',
            preview: 'bd ~ ~ rim sd ~ ~ ~ ~ ~ bd ~ sd ~ rim',
            events: [
                { step: 0, voice: 'bd', velocity: 0.96 },
                { step: 3, voice: 'rim', velocity: 0.68 },
                { step: 4, voice: 'sd', velocity: 0.88 },
                { step: 6, voice: 'hh', velocity: 0.48 },
                { step: 10, voice: 'bd', velocity: 0.92 },
                { step: 12, voice: 'sd', velocity: 0.9 },
                { step: 14, voice: 'rim', velocity: 0.72 },
                { step: 2, voice: 'oh', velocity: 0.48 },
                { step: 8, voice: 'hh', velocity: 0.44 },
                { step: 11, voice: 'hh', velocity: 0.42 },
                { step: 15, voice: 'perc', velocity: 0.58 },
            ],
        },
        {
            id: 'wild-linn-pop',
            name: '80s Drive',
            depth: 'wild',
            preview: 'bd ~ ~ bd sd ~ bd ~ · perc · rd*4',
            events: [
                { step: 0, voice: 'bd', velocity: 0.96 },
                { step: 3, voice: 'perc', velocity: 0.66 },
                { step: 4, voice: 'sd', velocity: 0.92 },
                { step: 8, voice: 'bd', velocity: 0.94 },
                { step: 10, voice: 'bd', velocity: 0.82 },
                { step: 12, voice: 'sd', velocity: 0.92 },
                { step: 12, voice: 'cp', velocity: 0.68 },
                { step: 14, voice: 'perc', velocity: 0.7 },
                { step: 0, voice: 'rd', velocity: 0.48 },
                { step: 4, voice: 'rd', velocity: 0.5 },
                { step: 8, voice: 'rd', velocity: 0.48 },
                { step: 12, voice: 'rd', velocity: 0.5 },
            ],
        },
        {
            id: 'wild-rock-punch',
            name: 'Rock Drive',
            depth: 'wild',
            preview: 'bd ~ bd ~ sd ~ bd bd · hh*8',
            events: [
                { step: 0, voice: 'bd', velocity: 0.98 },
                { step: 2, voice: 'bd', velocity: 0.74, take: 1 },
                { step: 4, voice: 'sd', velocity: 0.94 },
                { step: 8, voice: 'bd', velocity: 0.96 },
                { step: 10, voice: 'bd', velocity: 0.88, take: 1 },
                { step: 12, voice: 'sd', velocity: 0.96 },
                { step: 14, voice: 'sd', velocity: 0.62, take: 2 },
                { step: 0, voice: 'hh', velocity: 0.52 },
                { step: 2, voice: 'hh', velocity: 0.44 },
                { step: 4, voice: 'hh', velocity: 0.54 },
                { step: 6, voice: 'hh', velocity: 0.44 },
                { step: 8, voice: 'hh', velocity: 0.52 },
                { step: 10, voice: 'hh', velocity: 0.44 },
                { step: 12, voice: 'hh', velocity: 0.54 },
                { step: 14, voice: 'hh', velocity: 0.48 },
            ],
        },
        {
            id: 'wild-tribal',
            name: 'Tribal Pulse',
            depth: 'wild',
            preview: 'bd*4 · ht mt lt perc · oh',
            events: [
                { step: 0, voice: 'bd', velocity: 0.96 },
                { step: 4, voice: 'bd', velocity: 0.92 },
                { step: 8, voice: 'bd', velocity: 0.96 },
                { step: 12, voice: 'bd', velocity: 0.92 },
                { step: 2, voice: 'ht', velocity: 0.72 },
                { step: 5, voice: 'mt', velocity: 0.76 },
                { step: 7, voice: 'perc', velocity: 0.68 },
                { step: 10, voice: 'lt', velocity: 0.8 },
                { step: 13, voice: 'mt', velocity: 0.74 },
                { step: 15, voice: 'ht', velocity: 0.76 },
                { step: 6, voice: 'oh', velocity: 0.48 },
                { step: 14, voice: 'oh', velocity: 0.5 },
            ],
        },
    ],

    chaos: [
        {
            id: 'chaos-jungle',
            name: 'Jungle Rush',
            depth: 'chaos',
            preview: 'bd ~ sd*2 ~ bd sd [sd*2 rim] · oh',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 2, voice: 'bd', velocity: 0.82 },
                { step: 4, voice: 'sd', velocity: 0.96 },
                { step: 5, voice: 'sd', velocity: 0.68, take: 1 },
                { step: 7, voice: 'sd', velocity: 0.82 },
                { step: 9, voice: 'bd', velocity: 0.94 },
                { step: 10, voice: 'bd', velocity: 0.88 },
                { step: 12, voice: 'sd', velocity: 0.98 },
                { step: 13, voice: 'rim', velocity: 0.74 },
                { step: 14, voice: 'sd', velocity: 0.8, take: 1 },
                { step: 15, voice: 'sd', velocity: 0.9 },
                { step: 0, voice: 'hh', velocity: 0.5 },
                { step: 3, voice: 'oh', velocity: 0.58 },
                { step: 6, voice: 'hh', velocity: 0.5 },
                { step: 8, voice: 'hh', velocity: 0.52 },
                { step: 11, voice: 'oh', velocity: 0.6 },
                { step: 14, voice: 'hh', velocity: 0.52 },
            ],
        },
        {
            id: 'chaos-industrial',
            name: 'Industrial',
            depth: 'chaos',
            preview: 'bd*4 · [cp sd]*2 · perc*4 · rd*8',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 3, voice: 'bd', velocity: 0.86 },
                { step: 4, voice: 'bd', velocity: 0.98 },
                { step: 8, voice: 'bd', velocity: 1.0 },
                { step: 11, voice: 'bd', velocity: 0.84 },
                { step: 12, voice: 'bd', velocity: 0.98 },
                { step: 4, voice: 'cp', velocity: 0.92 },
                { step: 4, voice: 'sd', velocity: 0.88 },
                { step: 12, voice: 'cp', velocity: 0.94 },
                { step: 12, voice: 'sd', velocity: 0.9 },
                { step: 2, voice: 'perc', velocity: 0.78 },
                { step: 6, voice: 'perc', velocity: 0.74 },
                { step: 10, voice: 'perc', velocity: 0.78 },
                { step: 14, voice: 'perc', velocity: 0.84 },
                { step: 0, voice: 'rd', velocity: 0.54 },
                { step: 4, voice: 'rd', velocity: 0.56 },
                { step: 8, voice: 'rd', velocity: 0.54 },
                { step: 12, voice: 'rd', velocity: 0.56 },
            ],
        },
        {
            id: 'chaos-polyrhythm',
            name: 'Polyrhythm',
            depth: 'chaos',
            preview: 'bd*3 · sd*5 · ht mt lt · rim*4',
            events: [
                { step: 0, voice: 'bd', velocity: 0.98 },
                { step: 5, voice: 'bd', velocity: 0.92 },
                { step: 10, voice: 'bd', velocity: 0.95 },
                { step: 3, voice: 'sd', velocity: 0.86 },
                { step: 6, voice: 'ht', velocity: 0.78 },
                { step: 9, voice: 'sd', velocity: 0.9 },
                { step: 12, voice: 'mt', velocity: 0.84 },
                { step: 14, voice: 'lt', velocity: 0.88 },
                { step: 15, voice: 'sd', velocity: 0.84 },
                { step: 1, voice: 'rim', velocity: 0.66 },
                { step: 4, voice: 'rim', velocity: 0.72 },
                { step: 7, voice: 'rim', velocity: 0.68 },
                { step: 11, voice: 'rim', velocity: 0.72 },
                { step: 13, voice: 'oh', velocity: 0.56 },
            ],
        },
        {
            id: 'chaos-glitch-8bit',
            name: '8-Bit Riot',
            depth: 'chaos',
            preview: 'bd [~ bd] cp [sd cb] · hh*16',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 2, voice: 'cb', velocity: 0.76 },
                { step: 3, voice: 'bd', velocity: 0.9 },
                { step: 4, voice: 'cp', velocity: 0.92 },
                { step: 6, voice: 'sd', velocity: 0.86 },
                { step: 7, voice: 'cb', velocity: 0.78 },
                { step: 8, voice: 'bd', velocity: 0.98 },
                { step: 9, voice: 'ht', velocity: 0.74 },
                { step: 11, voice: 'mt', velocity: 0.78 },
                { step: 12, voice: 'sd', velocity: 0.94 },
                { step: 13, voice: 'cp', velocity: 0.82 },
                { step: 14, voice: 'lt', velocity: 0.86 },
                { step: 15, voice: 'cb', velocity: 0.82 },
                { step: 1, voice: 'hh', velocity: 0.44 },
                { step: 5, voice: 'hh', velocity: 0.46 },
                { step: 10, voice: 'oh', velocity: 0.56 },
            ],
        },
        {
            id: 'chaos-footwork',
            name: 'Footwork 160',
            depth: 'chaos',
            preview: 'bd ~ ~ bd ~ ~ bd ~ bd ~ cp ~ sd*2',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 3, voice: 'bd', velocity: 0.92 },
                { step: 6, voice: 'bd', velocity: 0.94 },
                { step: 8, voice: 'bd', velocity: 0.88 },
                { step: 10, voice: 'cp', velocity: 0.86 },
                { step: 12, voice: 'sd', velocity: 0.92 },
                { step: 14, voice: 'sd', velocity: 0.86 },
                { step: 15, voice: 'rim', velocity: 0.78 },
                { step: 2, voice: 'hh', velocity: 0.48 },
                { step: 4, voice: 'oh', velocity: 0.54 },
                { step: 7, voice: 'hh', velocity: 0.46 },
                { step: 11, voice: 'hh', velocity: 0.5 },
                { step: 13, voice: 'oh', velocity: 0.54 },
            ],
        },
        {
            id: 'chaos-world-frenzy',
            name: 'Darbuka Storm',
            depth: 'chaos',
            preview: 'framedrum darbuka*4 bongo conga*2',
            events: [
                { step: 0, voice: 'bd', velocity: 0.98 },
                { step: 2, voice: 'sd', velocity: 0.82 },
                { step: 3, voice: 'sd', velocity: 0.72, take: 1 },
                { step: 4, voice: 'cp', velocity: 0.84 },
                { step: 6, voice: 'bd', velocity: 0.9 },
                { step: 7, voice: 'mt', velocity: 0.82 },
                { step: 8, voice: 'sd', velocity: 0.92 },
                { step: 10, voice: 'lt', velocity: 0.88 },
                { step: 11, voice: 'rim', velocity: 0.76 },
                { step: 12, voice: 'bd', velocity: 0.94 },
                { step: 13, voice: 'cp', velocity: 0.8 },
                { step: 14, voice: 'sd', velocity: 0.88 },
                { step: 15, voice: 'oh', velocity: 0.64 },
                { step: 1, voice: 'hh', velocity: 0.48 },
                { step: 5, voice: 'hh', velocity: 0.48 },
                { step: 9, voice: 'hh', velocity: 0.5 },
            ],
        },
        {
            id: 'chaos-acid-909',
            name: 'Acid 909 Roll',
            depth: 'chaos',
            preview: 'bd*4 · ~ cp · [oh hh]*8 · tom roll',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 4, voice: 'bd', velocity: 0.98 },
                { step: 8, voice: 'bd', velocity: 1.0 },
                { step: 12, voice: 'bd', velocity: 0.98 },
                { step: 14, voice: 'bd', velocity: 0.86, take: 1 },
                { step: 4, voice: 'cp', velocity: 0.9 },
                { step: 12, voice: 'cp', velocity: 0.92 },
                { step: 1, voice: 'rim', velocity: 0.68 },
                { step: 7, voice: 'rim', velocity: 0.72 },
                { step: 13, voice: 'ht', velocity: 0.8 },
                { step: 14, voice: 'mt', velocity: 0.84 },
                { step: 15, voice: 'lt', velocity: 0.88 },
                { step: 2, voice: 'oh', velocity: 0.6 },
                { step: 6, voice: 'oh', velocity: 0.6 },
                { step: 10, voice: 'oh', velocity: 0.6 },
                { step: 0, voice: 'rd', velocity: 0.48 },
                { step: 8, voice: 'rd', velocity: 0.48 },
            ],
        },
        {
            id: 'chaos-sp12-chop',
            name: 'SP-12 Chop',
            depth: 'chaos',
            preview: 'bd [~ bd] sd [rim sd] · metal · cb',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 3, voice: 'bd', velocity: 0.88, take: 1 },
                { step: 4, voice: 'sd', velocity: 0.96 },
                { step: 6, voice: 'perc', velocity: 0.78 },
                { step: 7, voice: 'rim', velocity: 0.74 },
                { step: 9, voice: 'sd', velocity: 0.82, take: 1 },
                { step: 10, voice: 'bd', velocity: 0.96, take: 2 },
                { step: 12, voice: 'sd', velocity: 0.98, take: 2 },
                { step: 14, voice: 'cb', velocity: 0.72 },
                { step: 15, voice: 'perc', velocity: 0.8 },
                { step: 2, voice: 'hh', velocity: 0.48 },
                { step: 5, voice: 'hh', velocity: 0.44 },
                { step: 8, voice: 'oh', velocity: 0.56 },
                { step: 11, voice: 'hh', velocity: 0.48 },
            ],
        },
        {
            id: 'chaos-dmx-clash',
            name: 'DMX Clash',
            depth: 'chaos',
            preview: 'bd*2 sd [bd cp] · tom fill · rd*8',
            events: [
                { step: 0, voice: 'bd', velocity: 1.0 },
                { step: 2, voice: 'bd', velocity: 0.9, take: 1 },
                { step: 4, voice: 'sd', velocity: 0.96 },
                { step: 6, voice: 'cp', velocity: 0.84 },
                { step: 8, voice: 'bd', velocity: 0.98 },
                { step: 10, voice: 'sd', velocity: 0.88, take: 1 },
                { step: 11, voice: 'bd', velocity: 0.86, take: 2 },
                { step: 12, voice: 'sd', velocity: 0.98 },
                { step: 12, voice: 'cp', velocity: 0.86 },
                { step: 13, voice: 'ht', velocity: 0.78 },
                { step: 14, voice: 'mt', velocity: 0.82 },
                { step: 15, voice: 'lt', velocity: 0.88 },
                { step: 0, voice: 'rd', velocity: 0.52 },
                { step: 4, voice: 'oh', velocity: 0.58 },
                { step: 8, voice: 'rd', velocity: 0.52 },
                { step: 12, voice: 'oh', velocity: 0.58 },
            ],
        },
    ],
};

/** 9 distinct curated kit assignments for each MutationDepth so no two rows in a forest ever share the same kit+groove. */
export const DEPTH_DRUM_KITS: Record<'gentle' | 'wild' | 'chaos', readonly DrumKitId[]> = {
    gentle: [
        'AetherRock',
        'RolandTR707',
        'LinnDrum',
        'VCSLStudio',
        'RolandTR808',
        'AkaiMPC60',
        'RolandTR909',
        'OberheimDMX',
        'VCSLWorld',
    ],
    wild: [
        'RolandTR909',
        'RolandTR808',
        'AkaiMPC60',
        'OberheimDMX',
        'EmuSP12',
        'LinnDrum',
        'RolandTR707',
        'AetherRock',
        'VCSLWorld',
    ],
    chaos: [
        'AkaiMPC60',
        'BossDR110',
        'VCSLStudio',
        'CasioRZ1',
        'RolandTR808',
        'VCSLWorld',
        'RolandTR909',
        'EmuSP12',
        'OberheimDMX',
    ],
};

export function getDrumKit(kitId?: string | null): DrumKitDefinition {
    if (isDrumKitId(kitId)) return GITHUB_DRUM_KITS[kitId];
    return GITHUB_DRUM_KITS.RolandTR909;
}

export function getDrumGroove(depth: 'gentle' | 'wild' | 'chaos', index = 0): DrumGrooveTemplate {
    const list = DRUM_GROOVE_TEMPLATES[depth] ?? DRUM_GROOVE_TEMPLATES.wild;
    const safe = ((Math.trunc(index) % list.length) + list.length) % list.length;
    return list[safe];
}

/**
 * Compile a 16-step groove template + curated drum kit into a clean, validator-compliant
 * Strudel `stack(s("..."), ...)` expression using real registered sample tokens.
 */
export function buildDrumKitStrudelExpression(
    kit: DrumKitDefinition,
    groove: DrumGrooveTemplate,
    options: { takeOffset?: number; hpfHat?: number } = {},
): string {
    const takeOffset = Math.max(0, Math.trunc(options.takeOffset ?? 0));
    type MixGroup = 'kick' | 'body' | 'hats';
    const groupFor = (voice: DrumVoiceSlot): MixGroup => {
        if (voice === 'bd') return 'kick';
        if (voice === 'hh' || voice === 'oh' || voice === 'rd') return 'hats';
        return 'body';
    };

    // Pack hits within each mix group into minimal non-colliding 16-step lanes
    // so stack() stays concise (3–5 layers, always well within Studio draft's 8-child limit).
    const groupedLanes: Record<MixGroup, string[][]> = { kick: [], body: [], hats: [] };

    for (const ev of groove.events) {
        const group = groupFor(ev.voice);
        const step = ev.step & 15;
        const token = kit.tokens[ev.voice];
        const sampleCount = kit.samples[token]?.length ?? 1;
        const takeIdx = ((ev.take ?? 0) + takeOffset) % Math.max(1, sampleCount);
        const stepToken = sampleCount > 1 && takeIdx > 0 ? `${token}:${takeIdx}` : token;

        const lanes = groupedLanes[group];
        let lane = lanes.find(candidate => candidate[step] === '~');
        if (!lane) {
            lane = Array<string>(16).fill('~');
            lanes.push(lane);
        }
        lane[step] = stepToken;
    }

    const layers: string[] = [];
    for (const group of ['kick', 'body', 'hats'] as const) {
        for (const slots of groupedLanes[group]) {
            // Compact 16 steps down to 8 steps if every odd step is silent (keeps code readable)
            const oddAllRest = slots.every((tok, idx) => idx % 2 === 0 || tok === '~');
            const pattern = (oddAllRest ? slots.filter((_, idx) => idx % 2 === 0) : slots).join(' ');
            const gain = group === 'kick' ? 0.94 : group === 'hats' ? 0.34 : 0.78;
            const eq = group === 'hats' ? `.hpf(${Math.round(options.hpfHat ?? 5200)})` : '';
            layers.push(`s("${pattern}").gain(${gain.toFixed(2)})${eq}`);
        }
    }

    if (layers.length === 0) {
        return `s("${kit.tokens.bd} ~ ${kit.tokens.sd} ~").gain(0.90)`;
    }
    return layers.length === 1 ? layers[0] : `stack(${layers.join(', ')})`;
}

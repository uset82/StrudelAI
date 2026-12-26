import { noteToMidi } from '@strudel/core';
import { getADSRValues, getAudioContext, getParamADSR, getPitchEnvelope, getSound, getVibratoOscillator, registerSound } from 'superdough';
import { FONT_URL, INSTRUMENTS, PIANO_NOTES, PIANO_URL, type Instrument } from './instrumentCatalog';

type Zone = {
    /** The MIDI notes this recording covers, and the note it plays at its own speed. */
    low: number; high: number; pitch: number;
    loop?: [start: number, end: number];
    read: () => Promise<ArrayBuffer>;
    loading?: Promise<void>;
    buffer?: AudioBuffer;
};
export type NoteValue = Record<string, unknown> & { note?: string | number; freq?: number };
type PlayingNote = NoteValue & { duration: number };
type Trigger = (time: number, value: PlayingNote, onended: () => void, cps?: number) => unknown;

/** As loud as SuperDough plays its own synths. */
const SYNTH_LEVEL = 0.3;
const LOOP_FADE_SECONDS = 0.01;
const FONT_FILE = '_sf2_file.js';

async function download(url: string) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
    return response;
}

/** These files are JavaScript. Read the numbers and recordings out of them; never run them. */
export function readFont(text: string): Zone[] {
    return [...text.matchAll(/\{([^{}]*?)\bfile\s*:\s*'([^']*)'/g)].map(([, fields, recording]) => {
        const field = (name: string) => Number(new RegExp(`\\b${name}\\s*:\\s*(-?[\\d.]+)`).exec(fields)?.[1] ?? 0);
        const start = field('loopStart') / field('sampleRate'), end = field('loopEnd') / field('sampleRate');
        return {
            low: field('keyRangeLow'), high: field('keyRangeHigh'),
            pitch: (field('originalPitch') - field('fineTune')) / 100 - field('coarseTune'),
            loop: field('loopStart') > 1 && start < end ? [start, end] : undefined,
            read: async () => Uint8Array.from(atob(recording), letter => letter.charCodeAt(0)).buffer,
        };
    });
}

async function openFile(file: string): Promise<Zone[]> {
    if (file === 'piano') return PIANO_NOTES.map(note => ({
        low: 0, high: -1, pitch: noteToMidi(note), read: async () => (await download(`${PIANO_URL}${note}v8.mp3`)).arrayBuffer(),
    }));
    const zones = readFont(await (await download(FONT_URL + file + FONT_FILE)).text());
    if (!zones.length) throw new Error(`No recordings in ${file}.`);
    return zones;
}

const opening = new Map<string, Promise<Zone[]>>();
const opened = new Map<string, Zone[]>();
function open(file: string) {
    let zones = opening.get(file);
    if (!zones) {
        zones = openFile(file).then(found => { opened.set(file, found); return found; });
        zones.catch(() => opening.delete(file));
        opening.set(file, zones);
    }
    return zones;
}

function midiOf({ note = 'c3', freq }: NoteValue): number {
    if (freq) return 69 + 12 * Math.log2(freq / 440);
    return typeof note === 'number' ? note : Number.isNaN(Number(note)) ? noteToMidi(note) : Number(note);
}

function zoneFor(zones: Zone[], midi: number) {
    return zones.find(zone => zone.low <= midi && midi < zone.high + 1)
        ?? zones.reduce((best, zone) => Math.abs(zone.pitch - midi) < Math.abs(best.pitch - midi) ? zone : best);
}

/** Blend the end of a loop into what comes before its start, so it repeats without a click. */
export function smoothLoop(samples: Float32Array, start: number, end: number, fade: number) {
    const length = Math.min(fade, start, (end - start) >> 1);
    for (let back = 1; back <= length; back++) {
        const mix = 1 - (back - 1) / length;
        samples[end - back] += (samples[start - back] - samples[end - back]) * mix;
    }
}

async function decode(zone: Zone) {
    const buffer: AudioBuffer = await getAudioContext().decodeAudioData(await zone.read());
    if (zone.loop) {
        const [start, end] = zone.loop.map(seconds => Math.min(buffer.length, Math.round(seconds * buffer.sampleRate)));
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
            smoothLoop(buffer.getChannelData(channel), start, end, Math.round(LOOP_FADE_SECONDS * buffer.sampleRate));
        }
    }
    zone.buffer = buffer;
}

/** Get the recording for this note ready. A failed download is tried again the next time. */
async function load(instrument: Instrument, value: NoteValue) {
    const zone = zoneFor(await open(instrument.file), midiOf(value) + instrument.semitones);
    zone.loading ??= decode(zone).catch(error => { zone.loading = undefined; throw error; });
    await zone.loading;
}

function play(instrument: Instrument, zone: Zone & { buffer: AudioBuffer }, midi: number, time: number, value: PlayingNote, onended: () => void) {
    const context: AudioContext = getAudioContext();
    const source = context.createBufferSource(), node = context.createGain();
    source.buffer = zone.buffer;
    source.playbackRate.value = 2 ** ((midi - zone.pitch) / 12);
    if (zone.loop) {
        source.loop = true;
        [source.loopStart, source.loopEnd] = zone.loop;
    }
    source.connect(node);
    const [attack, decay, sustain, release] = getADSRValues([value.attack, value.decay, value.sustain, value.release ?? instrument.release]);
    const holdEnd = time + value.duration;
    getParamADSR(node.gain, attack, decay, sustain, release, 0, SYNTH_LEVEL * instrument.level, time, holdEnd, 'linear');
    const vibrato: OscillatorNode | undefined = getVibratoOscillator(source.detune, value, time);
    getPitchEnvelope(source.detune, value, time, holdEnd);
    source.onended = () => {
        source.disconnect();
        node.disconnect();
        vibrato?.stop();
        onended();
    };
    source.start(time);
    source.stop(holdEnd + release + 0.01);
    return { node, stop: (at: number) => source.stop(at) };
}

/** Real instruments under their everyday and General MIDI names. A synth plays any note whose recording isn't here yet. */
export function registerInstruments() {
    for (const [name, instrument] of INSTRUMENTS) {
        const standIn: Trigger = (getSound(name) ?? getSound('triangle')).onTrigger;
        const trigger: Trigger = (time, value, onended, cps) => {
            const zones = opened.get(instrument.file), midi = midiOf(value) + instrument.semitones;
            const zone = zones && zoneFor(zones, midi);
            if (zone?.buffer) return play(instrument, zone as Zone & { buffer: AudioBuffer }, midi, time, value, onended);
            void load(instrument, value).catch(() => {});
            return standIn(time, value, onended, cps);
        };
        registerSound(name, trigger, { type: 'soundfont', load: (value: NoteValue) => load(instrument, value) });
    }
}

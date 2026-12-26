import { getAudioContext, getFrequencyFromValue, getZZFX, onTriggerSynth, registerSound } from 'superdough';
import { CONSOLE_SYNTHS } from './moreSoundCatalog';
import { bandOf, drawWavetable, FRAME_SIZE, wavOf, WAVETABLES } from './wavetables';

type Value = Record<string, unknown>;

export function registerWavetables() {
    for (const name of Object.keys(WAVETABLES)) {
        const urls: string[] = [], ready = new Map<number, Promise<unknown>>();
        const play = (time: number, value: Value, onended: () => void, cps: number) => {
            const band = bandOf(getFrequencyFromValue(value));
            return onTriggerSynth(time, value, onended, [urls[band] ??= URL.createObjectURL(wavOf(drawWavetable(name, band)))], cps, FRAME_SIZE);
        };
        // A note that nobody hears hands the table to the audio thread before the first real one.
        const load = ({ note, freq }: Value) => {
            const band = bandOf(getFrequencyFromValue({ note, freq }));
            const loading = ready.get(band) ?? Promise.resolve(play((getAudioContext() as AudioContext).currentTime + 1, { s: name, note, freq, duration: 0.01 }, () => {}, 0.5));
            ready.set(band, loading);
            return loading.catch((error: unknown) => { ready.delete(band); throw error; });
        };
        registerSound(name, play, { type: 'wavetable', load });
    }
}

export function registerConsoleSynths() {
    for (const name of CONSOLE_SYNTHS) registerSound(name, (time: number, value: Value, onended: () => void) => {
        // SuperDough adds the tremolo afterwards, as it does for every sound.
        const { node } = getZZFX({ ...value, s: name, tremolo: 0 }, time);
        node.onended = () => { node.disconnect(); onended(); };
        return { node, stop: (at: number) => node.stop(at) };
    }, { type: 'synth', prebake: true });
}

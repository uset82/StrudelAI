import { BasicPitch, outputToNotesPoly, noteFramesToTime } from '@spotify/basic-pitch';
import { setBackend, ready } from '@tensorflow/tfjs';
import { YIN } from 'pitchfinder';
import type { MelodyNote } from '../../src/lib/voice-synthesizer/melody';

const rate = 22050;
function detectHum(samples: Float32Array) {
    const yin = YIN({ sampleRate: rate, threshold: .15 });
    const notes: MelodyNote[] = [];
    let last: MelodyNote | undefined;
    for (let i = 0; i + 1024 <= samples.length; i += 256) {
        const frame = samples.subarray(i, i + 1024);
        const rms = Math.sqrt(frame.reduce((energy, value) => energy + value * value, 0) / frame.length);
        const hz = rms > .006 ? yin(frame) : null;
        if (!hz || hz < 65 || hz > 1600) { last = undefined; continue; }
        const pitchMidi = Math.round(69 + 12 * Math.log2(hz / 440));
        if (last && last.pitchMidi === pitchMidi) last.durationSeconds += 256 / rate;
        else {
            last = { pitchMidi, startTimeSeconds: i / rate, durationSeconds: 256 / rate, amplitude: rms };
            notes.push(last);
        }
    }
    return notes.filter(note => note.durationSeconds > .055);
}
self.onmessage = async ({ data }: MessageEvent<{ samples: Float32Array; method: string }>) => {
    try {
        const { samples, method } = data;
        if (!(samples instanceof Float32Array) || samples.length > rate * 33) throw Error('Choose a phrase up to four bars.');
        let notes: MelodyNote[];
        if (method === 'yin') notes = detectHum(samples);
        else {
            await setBackend('cpu');
            await ready();
            const model = new BasicPitch(new URL('basic-pitch/model.json', self.location.href).href);
            const frames: number[][] = [], onsets: number[][] = [];
            await model.evaluateModel(samples, (f, o) => { frames.push(...f); onsets.push(...o); },
                fraction => self.postMessage({ progress: Math.floor(fraction * 100) }));
            notes = noteFramesToTime(outputToNotesPoly(frames, onsets, .35, .25, 5, true, 1700, 65));
        }
        self.postMessage({ notes });
    } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : 'Pitch detection failed.' }); }
};

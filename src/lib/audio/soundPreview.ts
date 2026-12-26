import { connectToDestination, getAudioContext, getSound } from 'superdough';
import type { DjCueOutput } from '@/lib/dj/cueOutput';
import { initAudio } from '@/lib/strudel/engine';
import { sampleNotes, type FoundSound } from '@/lib/studio/soundFinder';
import { loadSounds } from './studioSampleLoader';

type Handle = { node: AudioNode; stop?: (time: number) => void } | undefined;
const STEP = 0.32, LONGEST = 6;

/** Plays a sound beside the music, on the headphones or on the main output. Resolves with its loudness in dB when it ends. */
export async function previewSound(sound: FoundSound, headphones: DjCueOutput | null, signal: AbortSignal, onPlaying: () => void): Promise<number | null> {
    await initAudio();
    const context = getAudioContext() as AudioContext, notes = sampleNotes(sound), hits = /drums|percussion/.test(sound.type) ? 2 : 1;
    const values = notes.length ? notes.map(note => ({ s: sound.name, note })) : Array.from({ length: hits }, () => ({ s: sound.name }));
    const { silent } = await loadSounds(values);
    if (silent.length) throw new Error('It could not be downloaded.');
    if (signal.aborted) return null;

    const out = new GainNode(context, { gain: 0.8 }), meter = new AnalyserNode(context, { fftSize: 2048 }), samples = new Float32Array(meter.fftSize);
    out.connect(meter);
    if (headphones?.active) out.connect(headphones.input);
    else connectToDestination(out);
    const start = context.currentTime + 0.06, handles: Handle[] = [];
    const ends = values.map(async (value, i) => {
        await new Promise<void>((resolve, reject) => {
            const step = notes.length ? STEP : STEP * 1.2, last = i === values.length - 1;
            Promise.resolve(getSound(sound.name).onTrigger(start + i * step, { ...value, duration: last ? step * 1.6 : step, release: 0.12, sustain: 0.7 }, resolve, 0.5))
                .then((handle: Handle) => { handles.push(handle); if (handle) handle.node.connect(out); else resolve(); }).catch(reject);
        });
    });
    onPlaying();
    let loudest = 0;
    const listen = setInterval(() => {
        meter.getFloatTimeDomainData(samples);
        loudest = Math.max(loudest, samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
    }, 25);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>(resolve => {
        timer = setTimeout(resolve, LONGEST * 1000);
        signal.addEventListener('abort', () => resolve(), { once: true });
    });
    try {
        await Promise.race([Promise.all(ends), enough]);
    } finally {
        clearTimeout(timer);
        clearInterval(listen);
        out.gain.setTargetAtTime(0, context.currentTime, 0.02);
        setTimeout(() => { for (const handle of handles) try { handle?.stop?.(context.currentTime); } catch { /* It has ended already. */ } out.disconnect(); }, 150);
    }
    return loudest > 0 ? 10 * Math.log10(loudest) : null;
}

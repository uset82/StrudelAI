import type { GardenTimbre } from '@/lib/studio/gardenComparison';
import { projectGardenEvent } from '@/lib/studio/gardenSoundEdit';
import type { ComparisonPhrase, ComparisonPhraseEvent } from './growVariations';
import type { loadGardenSample } from './gardenSamples';
import type { GardenFilterWheel } from './gardenFilterWheel';

type Decoded = NonNullable<Awaited<ReturnType<typeof loadGardenSample>>>;

const bounds = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
type Controls = Record<string, number | string>;
const numeric = (controls: Controls, key: string, fallback: number) =>
    typeof controls[key] === 'number' ? controls[key] : fallback;

function envelope(controls: Controls, duration: number) {
    const number = (key: string, fallback: number) => numeric(controls, key, fallback);
    const attack = bounds(number('attack', 0.001), 0.001, duration);
    const decay = bounds(number('decay', 0.001), 0.001, 10);
    const release = bounds(number('release', 0.01), 0.01, 2);
    const sustain = bounds(number('sustain', controls.decay === undefined ? 1 : 0.001), 0.001, 1);
    const decayUsed = Math.min(duration - attack, decay);
    const held = 1 - (1 - sustain) * decayUsed / decay;
    const energy = (attack + decayUsed * (1 + held + held * held) + release * held * held) / 3
        + Math.max(0, duration - attack - decay) * sustain * sustain;
    return {attack, decayUsed, release, held, energy};
}

const sampleMatch = new WeakMap<AudioBuffer, Map<string, number>>();

// Estimate the exact hit's dry energy through the same low-pass and envelope.
// Caching by buffer and settings avoids repeating the scan for every loop hit.
function sampleEnergy(buffer: AudioBuffer, start: number, rate: number, duration: number, controls: Controls) {
    const cutoff = numeric(controls, 'cutoff', buffer.sampleRate / 2);
    const resonance = numeric(controls, 'resonance', 0);
    const env = envelope(controls, duration);
    const key = JSON.stringify([start, rate, duration, cutoff, resonance, env]);
    let cache = sampleMatch.get(buffer);
    if (!cache) {
        cache = new Map();
        sampleMatch.set(buffer, cache);
    }
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const from = Math.round(start * buffer.length);
    const count = Math.min(buffer.length - from, Math.ceil((duration + env.release) * rate * buffer.sampleRate));
    const omega = 2 * Math.PI * bounds(cutoff / rate / buffer.sampleRate, 0.0001, 0.499);
    const cos = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * 10 ** (resonance / 20));
    const b0 = (1 - cos) / (2 * (1 + alpha));
    const a1 = -2 * cos / (1 + alpha);
    const a2 = (1 - alpha) / (1 + alpha);
    let energy = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const pcm = buffer.getChannelData(channel);
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (let i = 0; i < count; i++) {
            const x = pcm[from + i];
            const y = b0 * (x + 2 * x1 + x2) - a1 * y1 - a2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            const t = i / (buffer.sampleRate * rate);
            let amp = env.held;
            if (t < env.attack) amp = t / env.attack;
            else if (t < env.attack + env.decayUsed) amp = 1 + (env.held - 1) * (t - env.attack) / env.decayUsed;
            else if (t > duration) amp *= 1 - (t - duration) / env.release;
            energy += (y * amp) ** 2;
        }
    }
    if (cache.size >= 64) cache.clear();
    cache.set(key, energy);
    return energy;
}

function waveRms(sound: string) {
    if (sound === 'square') return 1;
    if (sound === 'triangle' || sound === 'sawtooth') return 1 / Math.sqrt(3);
    return Math.SQRT1_2;
}

/** Render one frozen event, with a per-voice trim on altered events only. */
export function scheduleGardenPhraseVoice(ctx: AudioContext, output: AudioNode, start: number, seconds: number,
    event: ComparisonPhraseEvent, phrase: ComparisonPhrase, patch: GardenTimbre | undefined,
    sample: Decoded | undefined, frequency: number, noise: AudioBuffer, ended: () => void, wheel: GardenFilterWheel) {
    const originalEvent = {onset:event.onsetBeats / 4, duration:event.durationBeats / 4, note:event.note,
        sound:event.sampleToken, sampleIndex:event.sampleIndex, velocity:event.velocity, gain:event.gain ?? 0.8,
        controls:event.controls};
    const target = { trackId:phrase.trackId, drumVoice:phrase.targetSampleToken };
    const original = projectGardenEvent(originalEvent, target);
    const controls = projectGardenEvent(originalEvent, target, patch);
    const number = (key: string, fallback: number) => numeric(controls, key, fallback);
    const originalSound = String(original.s ?? 'sine');
    const sound = String(controls.s ?? originalSound);
    const drumVoice = event.drumVoice;
    const isNoise = /^(pink|white|brown)$/.test(sound) || Boolean(drumVoice && drumVoice !== 'kick');
    const speed = bounds(Math.abs(number('speed', 1)), 0.05, 8);
    const rate = (sample?.playbackRate ?? 1) * speed;
    const begin = bounds(number('begin', 0), 0, 1);
    const end = bounds(number('end', 1), begin, 1);
    const sampleSeconds = sample ? (end - begin) * sample.buffer.duration / rate : Infinity;
    const duration = Math.min(seconds * bounds(number('clip', 1), 0.01, 8), sampleSeconds);
    if (!(duration > 0)) return null;

    let source: AudioScheduledSourceNode;
    if (sample && sound === originalSound) {
        const buffer = ctx.createBufferSource();
        buffer.buffer = sample.buffer;
        buffer.playbackRate.value = rate;
        buffer.start(start, begin * sample.buffer.duration, (end - begin) * sample.buffer.duration);
        source = buffer;
    } else if (isNoise) {
        const buffer = ctx.createBufferSource();
        buffer.buffer = noise;
        buffer.loop = true;
        buffer.start(start);
        source = buffer;
    } else {
        const oscillator = ctx.createOscillator();
        oscillator.type = sound === 'triangle' || sound === 'square' || sound === 'sawtooth' ? sound : 'sine';
        oscillator.frequency.setValueAtTime(drumVoice === 'kick' ? 135 : frequency, start);
        if (drumVoice === 'kick') oscillator.frequency.exponentialRampToValueAtTime(45, start + 0.075);
        oscillator.start(start);
        source = oscillator;
    }

    const env = envelope(controls, duration);
    const originalEnv = envelope(original, duration);
    const changed = controls.s !== original.s || controls.cutoff !== original.cutoff || controls.resonance !== original.resonance
        || controls.attack !== original.attack || controls.decay !== original.decay;
    let trim = 1;
    if (changed) {
        if (sample && sound === originalSound) {
            trim = Math.sqrt(sampleEnergy(sample.buffer, begin, rate, duration, original)
                / Math.max(1e-12, sampleEnergy(sample.buffer, begin, rate, duration, controls)));
        } else {
            const waveTrim = drumVoice || isNoise ? 1 : waveRms(originalSound) / waveRms(sound);
            trim = waveTrim * Math.sqrt(originalEnv.energy / env.energy);
        }
    }
    const peak = bounds(number('gain', 0.8), 0, 4) * bounds(number('velocity', 1), 0, 2)
        * bounds(number('postgain', 1), 0, 4) * bounds(trim, 0.25, 6) * (sample || drumVoice ? 0.8 : 0.3);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = bounds(number('cutoff', ctx.sampleRate / 2), 20, ctx.sampleRate / 2);
    lowpass.Q.value = bounds(number('resonance', 0), 0, 32);
    const targeted = phrase.trackId !== 'drums' || (phrase.targetSampleToken
        ? event.sampleToken === phrase.targetSampleToken
        : phrase.targetDrumVoice === undefined || event.drumVoice === phrase.targetDrumVoice);
    const releaseWheel = targeted ? wheel.attach(lowpass) : undefined;
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = bounds(number('hcutoff', 0), 0, ctx.sampleRate / 2);
    const panner = ctx.createStereoPanner();
    panner.pan.value = bounds(number('pan', 0.5) * 2 - 1, -1, 1);
    const level = ctx.createGain();
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(peak, start + env.attack);
    if (env.decayUsed > 0) level.gain.linearRampToValueAtTime(peak * env.held, start + env.attack + env.decayUsed);
    level.gain.setValueAtTime(peak * env.held, start + duration);
    level.gain.linearRampToValueAtTime(0, start + duration + env.release);
    source.connect(lowpass).connect(highpass).connect(level).connect(panner).connect(output);
    source.onended = () => {
        releaseWheel?.();
        for (const node of [source, lowpass, highpass, level, panner]) node.disconnect();
        ended();
    };
    source.stop(start + duration + env.release);

    return (now: number) => {
        if (now < start) level.gain.cancelScheduledValues(now);
        else if (typeof level.gain.cancelAndHoldAtTime === 'function') level.gain.cancelAndHoldAtTime(now);
        else level.gain.cancelScheduledValues(now);
        level.gain.linearRampToValueAtTime(0, now + 0.012);
        source.stop(now + 0.018);
    };
}

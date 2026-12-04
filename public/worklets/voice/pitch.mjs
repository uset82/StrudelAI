import createStretch from './vendor/stretch.mjs';

/** Normalized autocorrelation of a short, downsampled microphone frame. */
export function voicedMidi(samples, end, sampleRate) {
    const stride = Math.max(1, Math.round(sampleRate / 11025));
    const count = 192;
    const maxLag = Math.floor(sampleRate / stride / 66);
    const first = end - (count + maxLag + 1) * stride;
    if (first < 0) return null;
    let energy = 0;
    for (let n = 0; n < count; n++) energy += samples[first + n * stride] ** 2;
    if (energy / count < 0.000015) return null;
    let prev = 0, prevPrev = 0;
    for (let lag = Math.max(2, Math.floor(sampleRate / stride / 1050)); lag <= maxLag; lag++) {
        let cross = 0, otherEnergy = 0;
        for (let n = 0; n < count; n++) {
            const b = samples[first + (n + lag) * stride];
            cross += samples[first + n * stride] * b;
            otherEnergy += b * b;
        }
        const corr = cross / Math.sqrt(energy * otherEnergy + 1e-20);
        if (prev > 0.84 && prev > prevPrev && prev >= corr && prevPrev !== 0) {
            const offset = 0.5 * (prevPrev - corr) / (prevPrev - 2 * prev + corr);
            const hz = sampleRate / stride / (lag - 1 + offset);
            return 69 + 12 * Math.log2(hz / 440);
        }
        prevPrev = prev;
        prev = corr;
    }
    return null;
}

const scales = [Array.from({ length: 12 }, (_, i) => i), [0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10]];
export function correctionFor(midi, settings) {
    if (midi === null || !settings.correction) return 0;
    const scale = scales[settings.keyMode] ?? scales[0];
    let nearest = Infinity;
    for (let delta = -2; delta <= 2; delta++) {
        const note = Math.round(midi) + delta;
        if (scale.includes(((note - settings.keyRoot) % 12 + 12) % 12) && Math.abs(note - midi) < Math.abs(nearest)) nearest = note - midi;
    }
    return Number.isFinite(nearest) ? nearest * settings.correction : 0;
}

/** One isolated Signalsmith instance per voice. Offset and capacity are in sample frames. */
export async function makePitchVoice(channels, rate, block, live, speed = 1) {
    const wasm = await createStretch();
    wasm._main();
    if (live) wasm._configure(channels, Math.round(rate * 0.04), Math.round(rate * 0.01), true);
    else wasm._presetDefault(channels, rate);
    wasm._reset();
    const pointer = wasm._setBuffers(channels, block);
    const memory = wasm.HEAP8?.buffer ?? wasm.exports.memory.buffer;
    const input = Array.from({ length: channels }, (_, c) => new Float32Array(memory, pointer + 4 * block * c, block));
    const output = Array.from({ length: channels }, (_, c) => new Float32Array(memory, pointer + 4 * block * (channels + c), block));
    return {
        input, output, latency: Math.round(wasm._inputLatency() / speed + wasm._outputLatency()),
        run(inputFrames, outputFrames, semitones, formant) {
            wasm._setTransposeSemitones(semitones, 8000 / rate);
            wasm._setFormantSemitones(formant * 6, true);
            wasm._setFormantBase(0);
            wasm._process(inputFrames, outputFrames);
        },
    };
}

export async function renderPitch(channels, rate, settings) {
    const speed = settings.speed, gain = settings.harmony;
    const frames = Math.round(channels[0].length / speed);
    const output = channels.map(() => new Float32Array(frames));
    const quantum = 512;
    const voices = [await makePitchVoice(channels.length, rate, 1024, false, speed)];
    if (gain > 0) voices.push(await makePitchVoice(channels.length, rate, 1024, false, speed));
    const latency = voices[0].latency;
    let correction = 0;
    for (let t = 0; t < frames + latency; t += quantum) {
        const start = Math.round(t * speed);
        const inputFrames = Math.round((t + quantum) * speed) - start;
        const target = settings.correction ? correctionFor(voicedMidi(channels[0], Math.min(channels[0].length, start + inputFrames), rate), settings) : 0;
        correction += (target - correction) * 0.4;
        for (const [index, voice] of voices.entries()) {
            for (let ch = 0; ch < channels.length; ch++) {
                voice.input[ch].fill(0, 0, inputFrames);
                voice.input[ch].set(channels[ch].subarray(start, start + inputFrames));
            }
            voice.run(inputFrames, quantum, settings.pitch + correction + (index ? settings.harmonyInterval : 0), settings.formant);
            const mix = index ? gain / (1 + gain) : 1 / (1 + gain);
            for (let ch = 0; ch < channels.length; ch++) {
                const out = output[ch], src = voice.output[ch];
                for (let k = Math.max(0, latency - t); k < Math.min(quantum, frames + latency - t); k++) out[t + k - latency] += mix * src[k];
            }
        }
    }
    return output;
}

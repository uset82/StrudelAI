import { genomeCutoffHz, resolveTimbreGenes, type TrackGenome } from '../genome';
import { VOWEL_FORMANTS, branchNoteName, noteNameToHz, synthToOscType } from '../auditionEngine';
import { getDrumGroove, isDrumKitId } from '@/lib/audio/githubDrumCatalog';

/**
 * Computed (never random) waveform of a Garden patch for the mini waveforms in the mutation library,
 * the variations tray and the chat patch cards.
 *
 * It simulates the tonal path of `GardenAuditionEngine.applyGenomeToHold()` with the engine's own
 * mappings:
 * - band-limited carrier (frequency-modulated exactly like the engine's FM oscillator) + sub oscillator;
 * - Web Audio lowpass biquad (Q in dB, per the spec);
 * - peaking formant.
 *
 * The noise layer is left out because it is not periodic. No AudioContext is created, so this is
 * safe at render time and in Node tests.
 */
export interface GenomeWaveformOptions {
    /** Output samples for one period of the base note (default 96). */
    points?: number;
    /** Branch / pitch class of the note to render (default 0 = C, the track's reference note). */
    branch?: number;
    /** Simulation rate (default 24 kHz; enough for display, cutoff is capped below Nyquist). */
    sampleRate?: number;
}

const MAX_HARMONICS = 40;
const TWO_PI = Math.PI * 2;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** Fourier sine coefficients b_n (n = 1..MAX_HARMONICS) of the Web Audio standard waveforms. */
function harmonicSeries(type: OscillatorType): Float64Array {
    const b = new Float64Array(MAX_HARMONICS + 1);
    for (let n = 1; n <= MAX_HARMONICS; n++) {
        if (type === 'sine') b[n] = n === 1 ? 1 : 0;
        else if (type === 'square') b[n] = n % 2 ? 4 / (n * Math.PI) : 0;
        else if (type === 'sawtooth') b[n] = (n % 2 ? 2 : -2) / (n * Math.PI);
        else if (type === 'triangle') b[n] = n % 2 ? (((n - 1) / 2) % 2 ? -8 : 8) / (n * n * Math.PI * Math.PI) : 0;
    }
    return b;
}

interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number; x1: number; x2: number; y1: number; y2: number }

function biquad(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad {
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}

/** Web Audio lowpass: Q is interpreted in dB (alpha = sin(w0) / (2 * 10^(Q/20))). */
function lowpass(sampleRate: number, frequency: number, qDb: number): Biquad {
    const w0 = TWO_PI * frequency / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.pow(10, qDb / 20));
    const cos = Math.cos(w0);
    return biquad((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
}

/** Web Audio peaking: linear Q, gain in dB. */
function peaking(sampleRate: number, frequency: number, q: number, gainDb: number): Biquad {
    const w0 = TWO_PI * frequency / sampleRate;
    const a = Math.pow(10, gainDb / 40);
    const alpha = Math.sin(w0) / (2 * q);
    const cos = Math.cos(w0);
    return biquad(1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a);
}

function step(f: Biquad, x: number): number {
    const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
    f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
    return y;
}

const cache = new Map<string, Float32Array>();

function cacheKey(genome: TrackGenome, points: number, branch: number, sampleRate: number): string {
    return [genome.trackId, genome.drumKit ?? '', genome.drumDepth ?? '', genome.drumGroove ?? '', genome.drumTake ?? '',
        genome.synth, genome.vowel, genome.lpf, genome.spice, genome.resonance, genome.detune,
        genome.fmDepth, genome.fmRatio, points, branch, sampleRate].join('|');
}

export function renderGenomeWaveform(genome: TrackGenome, options: GenomeWaveformOptions = {}): Float32Array {
    const points = Math.max(8, Math.round(options.points ?? 96));
    const branch = options.branch ?? 0;
    const sampleRate = options.sampleRate ?? 24000;
    const key = cacheKey(genome, points, branch, sampleRate);
    const hit = cache.get(key);
    if (hit) return hit;

    if (genome.trackId === 'drums' && isDrumKitId(genome.drumKit)) {
        const groove = getDrumGroove(genome.drumDepth ?? 'wild', genome.drumGroove ?? 0);
        const out = new Float32Array(points);
        let peak = 1e-6;
        for (const ev of groove.events) {
            const center = (ev.step / 16) * points;
            const isKick = ev.voice === 'bd' || ev.voice === 'lt';
            const isHat = ev.voice === 'hh' || ev.voice === 'oh' || ev.voice === 'rd';
            const width = isKick ? points * 0.08 : isHat ? points * 0.028 : points * 0.052;
            const freq = isKick ? 0.55 : isHat ? 2.8 : 1.35;
            const sign = (ev.step + (genome.drumTake ?? 0)) % 2 === 0 ? 1 : -1;
            const start = Math.max(0, Math.floor(center));
            const end = Math.min(points - 1, Math.ceil(center + width));
            for (let k = start; k <= end; k++) {
                const dt = (k - center) / Math.max(1, width);
                const env = Math.exp(-dt * (isHat ? 5.2 : isKick ? 2.6 : 3.6));
                const sample = sign * ev.velocity * env * Math.sin(dt * Math.PI * freq * 3 + (ev.step * 0.7));
                out[k] += sample;
                peak = Math.max(peak, Math.abs(out[k]));
            }
        }
        for (let k = 0; k < points; k++) out[k] = clamp(out[k] / peak, -1, 1);
        if (cache.size > 256) cache.delete(cache.keys().next().value!);
        cache.set(key, out);
        return out;
    }

    const timbre = resolveTimbreGenes(genome);
    const baseHz = noteNameToHz(branchNoteName(branch, genome.trackId));
    const carrierType = synthToOscType(genome.synth);
    const subType: OscillatorType = genome.trackId === 'bass' ? 'sine' : carrierType === 'sine' ? 'triangle' : 'sawtooth';
    const cutoff = Math.min(clamp(genomeCutoffHz(genome), 180, 12000), sampleRate * 0.45);
    const q = clamp(timbre.resonance, 0.7, 14);
    const fmHz = clamp(baseHz * timbre.fmRatio, 20, 8000);
    const fmDev = baseHz * (0.04 + timbre.fmDepth * (genome.trackId === 'bass' ? 1.9 : 2.5));
    const subFreq = (genome.trackId === 'bass' ? baseHz : baseHz * 2) * Math.pow(2, timbre.detune / 1200);
    const subMix = genome.trackId === 'bass' ? 0.45 : clamp(0.18 + genome.spice * 0.35, 0.12, 0.55);
    const [f1, f2] = VOWEL_FORMANTS[genome.vowel] ?? VOWEL_FORMANTS.a;
    const voiced = genome.trackId === 'voice' || genome.trackId === 'fx';
    const formantFreq = voiced ? f2 : f1;
    const formantGainDb = voiced ? 8.5 : 2.5 + genome.spice * 3.5;

    const carrier = harmonicSeries(carrierType);
    const sub = harmonicSeries(subType);
    const nyquist = sampleRate / 2;
    const lp = lowpass(sampleRate, cutoff, q);
    const formant = peaking(sampleRate, formantFreq, 3.2, formantGainDb);
    const fmIndex = fmDev / fmHz;

    const period = sampleRate / baseHz;
    const total = Math.ceil(period * 7) + 2; // six periods to settle the filters, then one to read
    const signal = new Float64Array(total);
    for (let i = 0; i < total; i++) {
        const t = i / sampleRate;
        // Frequency modulation of the carrier: phase = 2π f t + (Δf / fm)(1 − cos 2π fm t).
        const phase = TWO_PI * baseHz * t + fmIndex * (1 - Math.cos(TWO_PI * fmHz * t));
        const instantaneous = baseHz + fmDev;
        let c = 0;
        for (let n = 1; n <= MAX_HARMONICS && n * instantaneous < nyquist; n++) if (carrier[n]) c += carrier[n] * Math.sin(n * phase);
        const subPhase = TWO_PI * subFreq * t;
        let s = 0;
        for (let n = 1; n <= MAX_HARMONICS && n * subFreq < nyquist; n++) if (sub[n]) s += sub[n] * Math.sin(n * subPhase);
        signal[i] = step(formant, step(lp, c + subMix * s));
    }

    const start = total - period - 1;
    const out = new Float32Array(points);
    let peak = 1e-9;
    for (let k = 0; k < points; k++) {
        const position = start + (k / points) * period;
        const i0 = Math.floor(position);
        const frac = position - i0;
        const value = signal[i0] * (1 - frac) + signal[Math.min(total - 1, i0 + 1)] * frac;
        out[k] = value;
        peak = Math.max(peak, Math.abs(value));
    }
    for (let k = 0; k < points; k++) out[k] /= peak;

    if (cache.size > 256) cache.delete(cache.keys().next().value!);
    cache.set(key, out);
    return out;
}

/** SVG polyline path for a waveform scaled into a width × height box (y = 0 at the top). */
export function waveformToSvgPath(data: ArrayLike<number>, width: number, height: number, padding = 1): string {
    if (!data.length) return '';
    const mid = height / 2;
    const amplitude = mid - padding;
    let path = '';
    for (let i = 0; i < data.length; i++) {
        const x = padding + (i / (data.length - 1)) * (width - padding * 2);
        const y = mid - clamp(data[i], -1, 1) * amplitude;
        path += (i ? ' L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2);
    }
    return path;
}

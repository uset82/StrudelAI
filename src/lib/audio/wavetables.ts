/**
 * Wavetable synths. The studio works the waves out itself, so there is nothing to download and nothing to license.
 * `.wt(0)` to `.wt(1)` walks through a table.
 */
export const FRAME_SIZE = 2048;
const FRAMES = 33, OVERTONES = 1000, LOWEST = 22, RATE = 44100;
const SINE = Float64Array.from({ length: FRAME_SIZE }, (_, i) => Math.sin(2 * Math.PI * i / FRAME_SIZE));

/** How strong harmonic `h` is at position `p`. Negative turns its phase around. */
type Spectrum = (h: number, p: number) => number;
/** The wave itself: `angle` goes once around, from 0 to 2π. */
type Shape = (angle: number, p: number) => number;

const odd = (h: number) => h % 2 === 1;
const BASIC: Array<(h: number) => number> = [
    h => h === 1 ? 1 : 0,
    h => odd(h) ? (h % 4 === 1 ? 1 : -1) / h ** 2 : 0,
    h => 0.6 / h,
    h => odd(h) ? 0.9 / h : 0,
];
const FORMANTS = [[700, 1150, 2600], [480, 1850, 2500], [280, 2300, 3000], [450, 800, 2600], [320, 700, 2400]];
const DRAWBARS = [1, 2, 3, 4, 6, 8, 10, 12, 16];
const GLASS = [1, 4, 7, 11, 16, 23, 31];
const between = (list: number, p: number) => { const at = Math.min(p * (list - 1), list - 1.000001), i = Math.floor(at); return [i, at - i] as const; };

export const WAVETABLES: Readonly<Record<string, { about: string; harmonics?: Spectrum; spread?: number; shape?: Shape }>> = {
    wt_basic: { about: 'sine, triangle, sawtooth, square', harmonics: (h, p) => { const [i, mix] = between(4, p); return BASIC[i](h) * (1 - mix) + BASIC[i + 1](h) * mix; } },
    // Harmonics that all start together add up to a spike. Spreading their phases lets the wave be louder.
    wt_pulse: { about: 'a square that gets thinner', spread: 6.5, harmonics: (h, p) => Math.sin(Math.PI * h * (0.5 - 0.46 * p)) / h },
    wt_bright: { about: 'a sawtooth that opens like a filter', harmonics: (h, p) => 1 / h / (1 + (h / (1 + 200 * p ** 3)) ** 4) },
    wt_vowel: { about: 'a, e, i, o, u, best on low notes', spread: 4, harmonics: (h, p) => {
        const [i, mix] = between(5, p);
        return FORMANTS[i].reduce((sum, low, n) => sum + 1 / (1 + ((110 * h - low * (1 - mix) - FORMANTS[i + 1][n] * mix) / 90) ** 2) / (n + 1), 0.03 / h);
    } },
    wt_organ: { about: 'one drawbar after the other', harmonics: (h, p) => { const n = DRAWBARS.indexOf(h); return n < 0 ? 0 : Math.min(1, Math.max(0, 1 + p * 8 - n)) / (1 + n * 0.25); } },
    wt_glass: { about: 'thin, bell-like overtones', harmonics: (h, p) => { const n = GLASS.indexOf(h); return n < 0 ? 0 : n ? Math.exp(-((n - p * 6) ** 2) / 2) * 0.7 : 1; } },
    wt_growl: { about: 'from a sine to a tearing bass', shape: (a, p) => Math.sin(a + 5 * p * Math.sin(2 * a) + 3 * p ** 2 * Math.sin(3 * a)) },
    wt_fold: { about: 'a sine folded into itself', shape: (a, p) => Math.sin(Math.PI / 2 * (1 + 8 * p) * Math.sin(a)) },
    wt_bits: { about: 'a sine in fewer and fewer steps', shape: (a, p) => { const steps = 16 * (1 - p) ** 2 + 1; return Math.round(Math.sin(a) * steps) / steps; } },
};

/** Radix-2 Fourier transform, in place. */
function transform(re: Float64Array, im: Float64Array) {
    for (let i = 1, j = 0; i < FRAME_SIZE; i++) {
        let bit = FRAME_SIZE >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let half = 1; half < FRAME_SIZE; half *= 2) for (let k = 0; k < half; k++) {
        const turn = k * FRAME_SIZE / half / 2, cos = SINE[turn + FRAME_SIZE / 4], sin = -SINE[turn];
        for (let a = k, b = k + half; b < FRAME_SIZE; a += 2 * half, b += 2 * half) {
            const x = re[b] * cos - im[b] * sin, y = re[b] * sin + im[b] * cos;
            re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
        }
    }
}

const spectra = new Map<string, Array<[cosines: Float64Array, sines: Float64Array]>>();
/** The harmonics of each frame. */
function spectrumOf(name: string) {
    const known = spectra.get(name);
    if (known) return known;
    const { harmonics, spread, shape } = WAVETABLES[name];
    const frames = Array.from({ length: FRAMES }, (_, frame): [Float64Array, Float64Array] => {
        const p = frame / (FRAMES - 1), cosines = new Float64Array(FRAME_SIZE), sines = new Float64Array(FRAME_SIZE);
        if (harmonics) for (let h = 1; h <= OVERTONES; h++) {
            const strength = harmonics(h, p), phase = spread ? Math.PI * h * h / spread : 0;
            sines[h] = strength * Math.cos(phase);
            cosines[h] = strength * Math.sin(phase);
        }
        if (shape) {
            for (let i = 0; i < FRAME_SIZE; i++) cosines[i] = shape(2 * Math.PI * i / FRAME_SIZE, p);
            transform(cosines, sines);
            for (let h = 0; h < FRAME_SIZE; h++) sines[h] = -sines[h];
        }
        return [cosines, sines];
    });
    spectra.set(name, frames);
    return frames;
}

/** Each half octave has its own drawing: overtones too high to hear would fold back down as noise. */
export const bandOf = (hz: number) => Math.min(20, Math.max(0, Math.ceil(2 * Math.log2(hz / LOWEST)) || 0));

/** All frames of a table, one after the other, each as loud as the next. */
export function drawWavetable(name: string, band: number): Float32Array {
    const table = new Float32Array(FRAME_SIZE * FRAMES), last = Math.max(1, Math.floor(OVERTONES / 2 ** (band / 2)));
    spectrumOf(name).forEach(([cosines, sines], frame) => {
        const wave = new Float64Array(FRAME_SIZE), rest = new Float64Array(FRAME_SIZE);
        for (let h = 1; h <= last; h++) { wave[h] = cosines[h]; rest[h] = sines[h]; }
        transform(wave, rest);
        let power = 0, peak = 1e-9;
        for (const v of wave) { power += v * v; peak = Math.max(peak, Math.abs(v)); }
        const level = Math.min(0.5 / Math.sqrt(power / FRAME_SIZE || 1), 0.98 / peak);
        for (let i = 0; i < FRAME_SIZE; i++) table[frame * FRAME_SIZE + i] = wave[i] * level;
    });
    return table;
}

/** The table as a WAV file, the only form SuperDough reads. */
export function wavOf(samples: Float32Array): Blob {
    const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const text = (at: number, word: string) => [...word].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
    text(0, 'RIFF'); view.setUint32(4, view.byteLength - 8, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, samples.length * 2, true);
    samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.round(v * 32767), true));
    return new Blob([view], { type: 'audio/wav' });
}

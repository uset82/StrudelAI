/** How some bars of music sound, in dB. The parts are the lows below 200 Hz, the mids, and the highs above 4 kHz. */
export type SoundReading = {
    /** How loud people hear it, in LUFS: 0 is the most a file can hold, a club track sits near -9, silence is -70. */
    loudness: number;
    /** The highest sample, in dBFS. The studio's limiter works on everything above -1. */
    peak: number;
    low: number; mid: number; high: number;
};

const SILENCE = -70, LOW_BELOW = 200, HIGH_ABOVE = 4000, CHUNK = 32_768;
type Filter = { b: readonly [number, number, number]; a: readonly [number, number] };

/** The ear hears highs louder and deep bass softer than a meter does (ITU-R BS.1770). */
function hearing(rate: number): Filter[] {
    const shelf = Math.tan(Math.PI * 1681.974450955533 / rate), q = .7071752369554196, top = 10 ** (3.999843853973347 / 20), knee = top ** .4996667741545416;
    const s = 1 + shelf / q + shelf * shelf;
    const cut = Math.tan(Math.PI * 38.13547087602444 / rate), w = .5003270373238773, c = 1 + cut / w + cut * cut;
    return [
        {
            b: [(top + knee * shelf / q + shelf * shelf) / s, 2 * (shelf * shelf - top) / s, (top - knee * shelf / q + shelf * shelf) / s],
            a: [2 * (shelf * shelf - 1) / s, (1 - shelf / q + shelf * shelf) / s],
        },
        { b: [1, -2, 1], a: [2 * (cut * cut - 1) / c, (1 - cut / w + cut * cut) / c] },
    ];
}
/** How much of the power at a frequency counts for the ear. */
export function earGain(rate: number, hz: number) {
    const w = 2 * Math.PI * hz / rate, size = (c0: number, c1: number, c2: number) =>
        (c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w)) ** 2 + (c1 * Math.sin(w) + c2 * Math.sin(2 * w)) ** 2;
    return hearing(rate).reduce((gain, { b, a }) => gain * size(...b) / size(1, ...a), 1);
}
/** Splits at a frequency, 24 dB per octave. */
function split(rate: number, hz: number, above: boolean): Filter[] {
    return [.5412, 1.3066].map(q => {
        const k = Math.tan(Math.PI * Math.min(hz, rate * .45) / rate), n = 1 + k / q + k * k, g = (above ? 1 : k * k) / n;
        return { b: [g, above ? -2 * g : 2 * g, g], a: [2 * (k * k - 1) / n, (1 - k / q + k * k) / n] };
    });
}
class Running {
    private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
    constructor(private readonly filter: Filter) {}
    run(input: Float64Array, output: Float64Array, length: number) {
        const [b0, b1, b2] = this.filter.b, [a1, a2] = this.filter.a;
        let { x1, x2, y1, y2 } = this;
        for (let i = 0; i < length; i++) {
            const x = input[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            output[i] = y;
        }
        this.x1 = x1; this.x2 = x2; this.y1 = y1; this.y2 = y2;
    }
}
const db = (power: number) => Math.max(SILENCE, 10 * Math.log10(power + 1e-12)), lufs = (power: number) => db(power * 10 ** -.0691);
const mean = (list: readonly number[]) => list.reduce((sum, power) => sum + power, 0) / (list.length || 1);
/**
 * Loudness from the power in each tenth of a second, as the ear weighs it and with both sides added.
 * It counts blocks of 400 ms and leaves out the quiet ones, so rests don't make music seem softer.
 */
export function gatedLoudness(tenths: ArrayLike<number>) {
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= Math.max(4, tenths.length); i++) blocks.push(((tenths[i] ?? 0) + (tenths[i + 1] ?? 0) + (tenths[i + 2] ?? 0) + (tenths[i + 3] ?? 0)) / 4);
    const audible = blocks.filter(power => lufs(power) > SILENCE), gate = lufs(mean(audible)) - 10;
    return audible.length ? lufs(mean(audible.filter(power => lufs(power) > gate))) : SILENCE;
}
export function toReading(loudness: number, peak: number, [low, mid, high]: readonly number[]): SoundReading {
    const round = (value: number) => Math.round(value * 10) / 10;
    return { loudness: round(loudness), peak: round(Math.max(SILENCE, 20 * Math.log10(peak + 1e-6))), low: round(db(low)), mid: round(db(mid)), high: round(db(high)) };
}

/**
 * Listens to the channels of a sound. A pause between chunks keeps the page and the live music running.
 * `parts` are mixed first, each at its own gain, so a whole desk can be read without building the mix.
 */
export async function readSound(
    parts: { channels: readonly Float32Array[]; gain?: number }[], rate: number, pause: () => Promise<void> | void = () => {},
): Promise<SoundReading> {
    const length = Math.max(0, ...parts.map(({ channels }) => channels[0]?.length ?? 0)), sides = Math.max(1, ...parts.map(({ channels }) => channels.length));
    const step = Math.round(rate / 10), steps = new Float64Array(Math.max(1, Math.ceil(length / step)));
    const buffer = new Float64Array(CHUNK), passed = new Float64Array(CHUNK);
    let top = 0, all = 0, low = 0, high = 0;
    for (let side = 0; side < sides; side++) {
        const [ear, below, above] = [hearing(rate), split(rate, LOW_BELOW, false), split(rate, HIGH_ABOVE, true)].map(filters => filters.map(filter => new Running(filter)));
        for (let at = 0; at < length; at += CHUNK) {
            const size = Math.min(CHUNK, length - at);
            buffer.fill(0);
            for (const { channels, gain = 1 } of parts) {
                const samples = channels[side] ?? channels[0];
                if (samples && gain) for (let i = 0; i < size; i++) buffer[i] += samples[at + i] * gain;
            }
            for (let i = 0; i < size; i++) {
                const v = buffer[i], size = v < 0 ? -v : v;
                if (size > top) top = size;
                all += v * v;
            }
            const through = ([first, second]: Running[]) => { first.run(buffer, passed, size); second.run(passed, passed, size); };
            through(below);
            for (let i = 0; i < size; i++) low += passed[i] * passed[i];
            through(above);
            for (let i = 0; i < size; i++) high += passed[i] * passed[i];
            through(ear);
            for (let i = 0; i < size; i++) steps[Math.floor((at + i) / step)] += passed[i] * passed[i];
            await pause();
        }
    }
    const samples = Math.max(1, length * sides);
    return toReading(gatedLoudness(steps.map(power => power / step)), top, [low / samples, Math.max(0, all - low - high) / samples, high / samples]);
}

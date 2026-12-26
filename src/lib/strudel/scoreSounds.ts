export type SoundRequest = Record<string, unknown> & { s: string };
type Hap = { value?: Record<string, unknown>; hasOnset(): boolean };
export type SoundScore = { queryArc(begin: number, end: number): Hap[] };

const RESTS = new Set(['', '~', '-', '_']);
// The scheduler shares this thread, so hand it back often.
const SLICE_MS = 8;

/** Every different sound, variant and pitch that a score plays from cycle `from` up to, not including, cycle `to`. */
export async function soundsBetween(score: SoundScore, from: number, to: number): Promise<SoundRequest[]> {
    const found = new Map<string, SoundRequest>();
    let sliceEnd = performance.now() + SLICE_MS;
    for (let cycle = from; cycle < to; cycle++) {
        for (const hap of score.queryArc(cycle, cycle + 1)) {
            const { value } = hap;
            if (typeof value?.s !== 'string' || RESTS.has(value.s) || !hap.hasOnset()) continue;
            const s = value.bank ? `${value.bank}_${value.s}` : value.s;
            const key = [s, value.n, value.note, value.freq].join('|');
            if (!found.has(key)) found.set(key, { ...value, s });
        }
        if (performance.now() > sliceEnd) {
            await new Promise(resolve => setTimeout(resolve, 0));
            sliceEnd = performance.now() + SLICE_MS;
        }
    }
    return [...found.values()];
}

import { noteToMidi } from '@strudel/core';
import { STUDIO_SAMPLE_BASE_URL, STUDIO_SAMPLE_MANIFEST } from '../audio/studioSoundCatalog';
import { resolveGitHubDrumSample } from '../audio/githubDrumCatalog';

interface GardenSample {
    url: string;
    index: number;
    playbackRate: number;
    fallbackUrl?: string;
}
type DecodedGardenSample = GardenSample & { buffer: AudioBuffer };
type Decoder = Pick<BaseAudioContext, 'decodeAudioData' | 'state'>;
const decoded = new WeakMap<Decoder, Map<string, Promise<AudioBuffer>>>();
const readyBuffers = new WeakMap<Decoder, Map<string, AudioBuffer>>();

/** Zero-latency synchronous lookup for an already-decoded sample buffer on this AudioContext. */
export function getCachedGardenSample(
    ctx: Decoder,
    sound: string,
    sampleIndex?: number,
    note?: string | number,
): DecodedGardenSample | null {
    if (ctx.state === 'closed') return null;
    const sample = resolveGardenSample(sound, sampleIndex, note);
    if (!sample) return null;
    const buffer = readyBuffers.get(ctx)?.get(sample.url);
    return buffer ? { ...sample, buffer } : null;
}

function sampleRequest(sound: string, index?: number) {
    const match = /^([a-z][a-z\d_-]*)(?::(-?\d+))?$/i.exec(sound.trim());
    const n = index ?? Number(match?.[2] ?? 0);
    return match && Number.isFinite(n) ? { id: match[1].toLowerCase(), n } : null;
}

/** Mirror Studio's registered bank order, modulo selection and closest note root. Reads no devices. */
export function resolveGardenSample(sound: string, sampleIndex?: number, note?: string | number): GardenSample | null {
    const req = sampleRequest(sound, sampleIndex);
    if (!req) return null;
    const bank = STUDIO_SAMPLE_MANIFEST.samples.filter(entry => entry.id === req.id);
    if (!bank.length) {
        return resolveGitHubDrumSample(sound, sampleIndex);
    }
    let midi = 36; // superdough getSampleInfo's unpitched reference
    try { if (note !== undefined) midi = typeof note === 'number' ? note : noteToMidi(note); }
    catch { return null; }
    if (!Number.isFinite(midi)) return null;
    const roots = [...new Set(bank.flatMap(entry => entry.root ? [entry.root] : []))];
    const root = roots.length ? roots.reduce((a, b) => Math.abs(noteToMidi(b) - midi) < Math.abs(noteToMidi(a) - midi) ? b : a) : null;
    const choices = root ? bank.filter(entry => entry.root === root) : bank;
    const index = ((Math.round(req.n) % choices.length) + choices.length) % choices.length;
    return { url: STUDIO_SAMPLE_BASE_URL + choices[index].file, index,
        playbackRate: 2 ** ((midi - (root ? noteToMidi(root) : 36)) / 12) };
}

async function registeredSample(sound: string, index?: number, note?: string | number): Promise<GardenSample | null> {
    const req = sampleRequest(sound, index);
    if (!req || typeof window === 'undefined') return null;
    const [{ getSound }, { sampleFor }] = await Promise.all([import('superdough'), import('../audio/studioSampleLoader')]);
    const data = getSound(req.id)?.data;
    if (data?.type !== 'sample' || !data.samples) return null; // Includes registered synth aliases such as bd.
    const info = sampleFor({s:req.id, n:req.n, note}, data);
    return typeof info?.url === 'string' && Number.isFinite(info.playbackRate)
        ? { url: info.url, index: info.index, playbackRate: info.playbackRate } : null;
}

function decodeForAudition(loading: Promise<AudioBuffer>, signal?: AbortSignal): Promise<AudioBuffer | null> {
    if (!signal) return loading;
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        const cancel = () => resolve(null);
        signal.addEventListener('abort', cancel, {once:true});
        loading.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
}

/** Call only from an explicit audition with its existing context. A failure can be retried on the next Play. */
export async function loadGardenSample(ctx: Decoder, sound: string, sampleIndex?: number, note?: string | number,
    signal?: AbortSignal): Promise<DecodedGardenSample | null> {
    if (signal?.aborted || ctx.state === 'closed') return null;
    try {
        const sample = resolveGardenSample(sound, sampleIndex, note) ?? await registeredSample(sound, sampleIndex, note);
        if (!sample || signal?.aborted) return null;
        let cache = decoded.get(ctx);
        if (!cache) { cache = new Map(); decoded.set(ctx, cache); }
        let loading = cache.get(sample.url);
        if (!loading) {
            // A decode belongs to the context, while the abort signal belongs to a single audition.
            // Switching slots never poisons a shared cached sample or returns a late hit to the cancelled voice.
            const key = sample.url;
            const fetchDecode = (url: string) =>
                fetch(url.replace('#', '%23'), { signal: AbortSignal.timeout(2500) })
                    .then(r => { if (!r.ok) throw Error('Sample unavailable'); return r.arrayBuffer(); })
                    .then(raw => ctx.decodeAudioData(raw));
            loading = fetchDecode(key).catch(err => {
                if (sample.fallbackUrl && sample.fallbackUrl !== key) {
                    return fetchDecode(sample.fallbackUrl);
                }
                throw err;
            }).then(buf => {
                let ready = readyBuffers.get(ctx);
                if (!ready) { ready = new Map(); readyBuffers.set(ctx, ready); }
                ready.set(key, buf);
                if (ready.size > 128) ready.delete(ready.keys().next().value!);
                return buf;
            });
            cache.set(key, loading);
            const held = loading;
            void loading.catch(() => { if (cache.get(key) === held) cache.delete(key); });
            if (cache.size > 128) cache.delete(cache.keys().next().value!);
        }
        const buffer = await decodeForAudition(loading, signal);
        return !buffer || signal?.aborted ? null : { ...sample, buffer };
    } catch {
        return null;
    }
}

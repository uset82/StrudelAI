import { getAudioContext, loadBuffer, onTriggerSample, registerSound } from 'superdough';
import { STUDIO_SAMPLE_BASE_URL, STUDIO_SAMPLE_MANIFEST, STUDIO_SOUNDS, isStudioSoundId } from './studioSoundCatalog';

type SampleBank = string[] | Record<string, string[]>;
type SampleValue = Record<string, unknown>;

const SAMPLE_TIMEOUT_MS = 10_000;
const files = new Map<string, Promise<unknown>>();
const retries = new Map<string, number>();

function sampleUrl(path: string): string {
    const retry = retries.get(path);
    return retry ? `${path}?retry=${retry}` : path;
}

export function registerStudioSounds() {
    for (const [id, sound] of Object.entries(STUDIO_SOUNDS)) {
        const entries = STUDIO_SAMPLE_MANIFEST.samples.filter((entry) => entry.id === id);
        const toUrl = (entry: typeof entries[number]) => STUDIO_SAMPLE_BASE_URL + entry.file;
        const roots = [...new Set(entries.flatMap(({ root }) => root ? [root] : []))];
        const bank: SampleBank = roots.length
            ? Object.fromEntries(roots.map((root) => [root, entries.filter((entry) => entry.root === root).map(toUrl)]))
            : entries.map(toUrl);

        registerSound(id,
            (time: number, value: SampleValue, onended: () => void) => onTriggerSample(time, value, onended, bank, sampleUrl),
            { type: 'sample', samples: bank, tag: sound.label });
    }
}

function prewarmFile(path: string, id: string, ctx: AudioContext): Promise<unknown> {
    const existing = files.get(path);
    if (existing) return existing;

    // SuperDough caches failed decodes by URL. Retry failed URLs separately so
    // a temporary network failure does not poison the sound for the session.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Sample decode timed out.')), SAMPLE_TIMEOUT_MS);
    });
    const decoded = Promise.race([Promise.resolve(loadBuffer(sampleUrl(path), ctx, id)), timeout]).catch((error: unknown) => {
        files.delete(path);
        retries.set(path, (retries.get(path) || 0) + 1);
        throw error;
    }).finally(() => clearTimeout(timer));
    files.set(path, decoded);
    return decoded;
}

export async function prepareStudioSamples(code: string): Promise<void> {
    if (typeof window === 'undefined') return;

    const names = [...new Set(code.toLowerCase().match(/\baether_rock_[a-z0-9_]+\b/g) || [])];
    if (!names.length) return;

    const ctx = getAudioContext() as AudioContext | undefined;
    if (!ctx) throw new Error('Enable audio before playing recorded studio instruments.');

    await Promise.all(names.map(async (id) => {
        if (!isStudioSoundId(id)) throw new Error(`Unknown studio instrument "${id}". Select a recorded instrument from the studio sound bank.`);
        try {
            await Promise.all(STUDIO_SAMPLE_MANIFEST.samples
                .filter((entry) => entry.id === id)
                .map((entry) => prewarmFile(STUDIO_SAMPLE_BASE_URL + entry.file, id, ctx)));
        } catch (error) {
            throw new Error(`${STUDIO_SOUNDS[id].label} samples could not load. Check your connection and retry playback.`, { cause: error });
        }
    }));
}

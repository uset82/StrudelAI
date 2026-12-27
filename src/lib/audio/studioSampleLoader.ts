import { getAudioContext, getSampleInfo, getSound, loadBuffer, onTriggerSample, processSampleMap, registerSound, soundMap } from 'superdough';
import { isInstrument } from './instrumentCatalog';
import { ownSounds } from './ownSounds';
import { readTuning, takeFor, takesOf, type Take } from './packInstruments';
import { STUDIO_SAMPLE_BASE_URL, STUDIO_SAMPLE_MANIFEST, STUDIO_SOUNDS, isStudioSoundId, type StudioSoundId } from './studioSoundCatalog';
import { BREAKS, breakUrl, type BreakId } from './moreSoundCatalog';
import { DOUGH_SAMPLES_BASE, GITHUB_DRUM_KITS, browserUrl, cleanFilenameFallback, CLEAN_FILENAME_FALLBACK_TOKEN, getAllCuratedDrumSampleBanks, hasCommaPath } from './githubDrumCatalog';

type SampleBank = string[] | Record<string, string[]>;
type SampleValue = Record<string, unknown>;

const SAMPLE_TIMEOUT_MS = 7_500;
const DRUM_PROBE_TIMEOUT_MS = 4_500;
const SCORE_TIMEOUT_MS = 20_000;
const files = new Map<string, Promise<unknown>>();
let drumSampleProbe: Promise<boolean> | null = null;
const retries = new Map<string, number>();
const synthFallbacksRegistered = new Set<StudioSoundId>();

function registerStudioSynthFallback(id: StudioSoundId, ctx: AudioContext): void {
    if (synthFallbacksRegistered.has(id)) return;
    synthFallbacksRegistered.add(id);
    const sound = STUDIO_SOUNDS[id];

    registerSound(
        id,
        (time: number, value: SampleValue, onended: () => void) => {
            const out = ctx.createGain();
            const rawGain = typeof value.gain === 'number' && Number.isFinite(value.gain) ? value.gain : 0.7;
            const start = Math.max(ctx.currentTime, Number.isFinite(time) ? time : ctx.currentTime);
            const duration = id === 'aether_rock_hat' ? 0.08 : id === 'aether_rock_snare' ? 0.18 : 0.24;
            out.gain.setValueAtTime(Math.max(0.05, Math.min(1, rawGain)), start);

            if (id === 'aether_rock_kick') {
                const osc = ctx.createOscillator();
                const env = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(140, start);
                osc.frequency.exponentialRampToValueAtTime(44, start + 0.14);
                env.gain.setValueAtTime(1, start);
                env.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
                osc.connect(env);
                env.connect(out);
                osc.onended = onended;
                osc.start(start);
                osc.stop(start + 0.24);
                return { node: out, stop: (t: number) => { try { osc.stop(t); } catch { /* ignore */ } } };
            }

            if (id === 'aether_rock_snare' || id === 'aether_rock_hat') {
                const len = Math.max(1, Math.floor((ctx.sampleRate || 44100) * duration));
                const buf = ctx.createBuffer(1, len, ctx.sampleRate || 44100);
                const ch = buf.getChannelData(0);
                for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
                const src = ctx.createBufferSource();
                src.buffer = buf;
                const flt = ctx.createBiquadFilter();
                flt.type = id === 'aether_rock_hat' ? 'highpass' : 'bandpass';
                flt.frequency.setValueAtTime(id === 'aether_rock_hat' ? 6800 : 1800, start);
                const env = ctx.createGain();
                env.gain.setValueAtTime(id === 'aether_rock_hat' ? 0.45 : 0.75, start);
                env.gain.exponentialRampToValueAtTime(0.001, start + duration);
                src.connect(flt);
                flt.connect(env);
                env.connect(out);
                src.onended = onended;
                src.start(start);
                src.stop(start + duration + 0.01);
                return { node: out, stop: (t: number) => { try { src.stop(t); } catch { /* ignore */ } } };
            }

            // Pitched bass / guitar fallback
            const freq = typeof value.freq === 'number' && Number.isFinite(value.freq)
                ? value.freq
                : id === 'aether_rock_bass' ? 82.41 : 220;
            const osc = ctx.createOscillator();
            const lpf = ctx.createBiquadFilter();
            const env = ctx.createGain();
            osc.type = id === 'aether_rock_bass' ? 'sawtooth' : 'triangle';
            osc.frequency.setValueAtTime(freq, start);
            lpf.type = 'lowpass';
            lpf.frequency.setValueAtTime(id === 'aether_rock_bass' ? 680 : 2800, start);
            env.gain.setValueAtTime(0.001, start);
            env.gain.linearRampToValueAtTime(0.75, start + 0.012);
            env.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
            osc.connect(lpf);
            lpf.connect(env);
            env.connect(out);
            osc.onended = onended;
            osc.start(start);
            osc.stop(start + 0.3);
            return { node: out, stop: (t: number) => { try { osc.stop(t); } catch { /* ignore */ } } };
        },
        { type: 'synth', tag: `${sound.label} (synth fallback)` },
    );
}

function sampleUrl(path: string): string {
    const retry = retries.get(path);
    // DJ4.18: once a comma-path sample failed, every later hit uses its clean-filename CC0 fallback.
    if (retry && fallbacks.has(path)) return fallbacks.get(path)!;
    return retry ? `${path}?retry=${retry}` : path;
}

/** DJ4.18: primary comma-path URL -> clean-filename CC0 fallback URL, filled at registration time. */
const fallbacks = new Map<string, string>();

function bankUrls(bank: SampleBank): string[] {
    return Array.isArray(bank) ? [...bank] : Object.values(bank).flat();
}

/**
 * DJ4.18: remember a clean-filename CC0 fallback for every URL that has a comma in its path.
 * Tuned banks map each take to the clean fallback bank's take for the same written note.
 */
function recordCleanFallbacks(
    token: string,
    bank: SampleBank,
    takes: Take[] | null,
    clean?: { bank: SampleBank; takes: Take[] | null } | null,
) {
    const cleanUrls = clean ? bankUrls(clean.bank) : cleanFilenameFallback(token);
    const single = cleanUrls[0];
    for (const url of bankUrls(bank)) {
        if (!hasCommaPath(url)) continue;
        let fallback = single;
        if (takes && clean?.takes) {
            const take = takes.find((entry) => entry.url === url);
            if (take) {
                try { fallback = takeFor(clean.takes, { note: take.pitch }).url; } catch { /* keep the single fallback */ }
            }
        }
        if (fallback && fallback !== url) fallbacks.set(url, fallback);
    }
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
    for (const name of Object.keys(BREAKS) as BreakId[]) registerBank(name, [breakUrl(name)]);
}

/** Studio banks look up each file through sampleUrl, so a failed download can be tried again. */
function registerBank(token: string, bank: SampleBank) {
    const trigger = (time: number, value: SampleValue, onended: () => void) =>
        onTriggerSample(time, value, onended, bank, sampleUrl);
    registerSound(token, trigger, { type: 'sample', samples: bank, tag: token });
}

/** Play each recording of a measured instrument on the written note, as loud as the others and without the silence before it. */
function registerTuned(token: string, bank: SampleBank, takes: Take[]) {
    const trigger = async (time: number, value: SampleValue, onended: () => void) => {
        const { url, shift, gain, begin } = takeFor(takes, value);
        const level = (getAudioContext() as AudioContext).createGain();
        level.gain.value = gain;
        // SuperDough takes a single recording to be a C2, MIDI note 36.
        const sound = await onTriggerSample(time, { ...value, n: 0, freq: undefined, note: 36 + shift, begin: value.begin ?? begin },
            () => { level.disconnect(); onended(); }, [url], sampleUrl);
        if (!sound) return;
        sound.node.connect(level);
        return { ...sound, node: level };
    };
    registerSound(token, trigger, { type: 'sample', samples: bank, tag: token, takes });
}

/** The file a sound plays for this value, and how fast. */
export function sampleFor(value: SampleValue, data: { samples: SampleBank; takes?: Take[] }): { url: string; index: number; playbackRate: number } {
    if (!data.takes) return getSampleInfo(value, data.samples);
    const { url, shift } = takeFor(data.takes, value);
    return { url, index: 0, playbackRate: 2 ** (shift / 12) };
}

async function registerPack(url: string) {
    const [response, { PACK_TUNING }] = await Promise.all([fetch(url), import('./packTuning')]);
    if (!response.ok) throw new Error(`The sound pack answered ${response.status}.`);
    const pack = await response.json(), tuning = readTuning(PACK_TUNING);
    const normalize = (files: SampleBank): SampleBank => Array.isArray(files)
        ? files.map(browserUrl)
        : Object.fromEntries(Object.entries(files).map(([note, urls]) => [
            note,
            (Array.isArray(urls) ? urls : [String(urls)]).map(browserUrl),
        ]));
    const processedByToken = new Map<string, { name: string; bank: SampleBank; takes: Take[] | null }>();
    processSampleMap(pack, (token: string, files: SampleBank) => {
        const bank = normalize(files);
        // Where a pack also has a marimba, the plain name keeps the studio's own.
        const name = isInstrument(token) ? 'vcsl_' + token : token, takes = takesOf(bank, tuning.get(token));
        processedByToken.set(token, { name, bank, takes });
        if (takes) registerTuned(name, bank, takes);
        else registerBank(name, bank);
    }, pack._base);
    // DJ4.18: wire pitch-matched clean-filename CC0 fallbacks after processSampleMap prepends pack._base.
    for (const [token, entry] of processedByToken) {
        const fallbackToken = CLEAN_FILENAME_FALLBACK_TOKEN[token];
        const clean = fallbackToken ? processedByToken.get(fallbackToken) : undefined;
        recordCleanFallbacks(entry.name, entry.bank, entry.takes, clean);
    }
}

let packs: Promise<unknown> | null = null;

/**
 * Register all curated GitHub drum machine & CC0 VCSL percussion banks in superdough,
 * overriding the legacy synthetic noise aliases with real recorded WAVs.
 * Called strictly inside audio init (never on cold load).
 */
export function registerGitHubDrumSounds() {
    for (const { token, urls } of getAllCuratedDrumSampleBanks()) {
        registerBank(token, [...urls]);
        recordCleanFallbacks(token, [...urls], null);
    }

    // Lazily warm the full 71-kit tidal-drum-machines & 128-bank VCSL catalogs in the background
    // so Code editor patterns using any classic Strudel drum machine also resolve to real audio.
    if (typeof window !== 'undefined') {
        // Curated banks and offline fallbacks stay active when a pack cannot be reached.
        packs ??= Promise.allSettled([
            registerPack(`${DOUGH_SAMPLES_BASE}tidal-drum-machines.json`),
            registerPack(`${DOUGH_SAMPLES_BASE}vcsl.json`),
        ]);
    }
}

function raceTimeout<T>(work: Promise<T>, ms: number | null): Promise<T> {
    if (ms === null) return work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Sample decode timed out.')), ms);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function prewarmFile(path: string, id: string, ctx: AudioContext, timeoutMs: number | null = SAMPLE_TIMEOUT_MS): Promise<unknown> {
    const existing = files.get(path);
    if (existing) return existing;

    // SuperDough caches failed decodes by URL. Retry failed URLs separately so
    // a temporary network failure does not poison the sound for the session.
    const decoded = raceTimeout(Promise.resolve(loadBuffer(sampleUrl(path), ctx, id)), timeoutMs).catch(async (error: unknown) => {
        // DJ4.18: the comma-path sample (or its mirror) failed — try the clean-filename CC0 fallback once.
        const fallback = fallbacks.get(path);
        if (fallback && fallback !== path && retries.get(path) === undefined) {
            retries.set(path, 1);
            try {
                return await raceTimeout(Promise.resolve(loadBuffer(fallback, ctx, id)), timeoutMs);
            } catch { /* fall through to the primary error */ }
        }
        files.delete(path);
        retries.set(path, (retries.get(path) || 0) + 1);
        throw error;
    });
    files.set(path, decoded);
    return decoded;
}

/**
 * Verify that the curated TR-909 drum sample bank can actually fetch and decode
 * at least its primary kick sample before disabling synth fallbacks (F-002).
 * Never invoked at cold load; only runs inside gesture-gated audio init.
 */
export async function probeGitHubDrumSamples(ctx: AudioContext): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    if (drumSampleProbe) return drumSampleProbe;
    const probeUrl = GITHUB_DRUM_KITS.RolandTR909.samples.RolandTR909_bd?.[0];
    if (!probeUrl) return false;
    const attempt = prewarmFile(probeUrl, 'RolandTR909_bd', ctx, DRUM_PROBE_TIMEOUT_MS)
        .then(() => true)
        .catch(() => {
            drumSampleProbe = null;
            return false;
        });
    drumSampleProbe = attempt;
    return attempt;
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
            console.warn(`[studioSampleLoader] Falling back to synthesized ${STUDIO_SOUNDS[id].label} after sample load failure:`, error);
            registerStudioSynthFallback(id, ctx);
        }
    }));
}

// The map answers unknown names with a synth until the packs arrive, so ask it which names it holds.
export const isRegisteredSound = (name: string) => name.toLowerCase() in soundMap.get();

/** Sounds whose recording can't play: a synth stands in for an instrument, any other sound stays silent. */
export type MissingSounds = { silent: string[]; standIn: string[] };

/**
 * Download and decode the recording behind each of these sounds. SuperDough skips a hit whose file is
 * still on its way, so this runs before the first one is due.
 */
export async function loadSounds(
    sounds: (SampleValue & { s: string })[],
    onProgress: (done: number, total: number) => void = () => {},
): Promise<MissingSounds> {
    if (sounds.some(({ s }) => s.startsWith('my_'))) await ownSounds.restore();
    if (!sounds.every(({ s }) => isRegisteredSound(s))) await withinTime(packs, SAMPLE_TIMEOUT_MS);
    const ctx = getAudioContext() as AudioContext;
    const silent = new Set<string>(), standIn = new Set<string>();
    const waiting = new Map<string, { name: string; missing: Set<string>; load: () => Promise<unknown> }>();
    for (const value of sounds) {
        const name = value.s, data = isRegisteredSound(name) ? getSound(name).data : null;
        if (!data) silent.add(name);
        else if (data.load) waiting.set([name, value.note, value.freq].join(' '), { name, missing: standIn, load: () => data.load(value) });
        else if (data.type === 'sample') {
            const { url } = sampleFor(value, data);
            waiting.set(url, { name, missing: silent, load: () => prewarmFile(url, name, ctx, null) });
        }
    }
    const total = waiting.size;
    let done = 0;
    const loads = [...waiting].map(([key, { load }]) => load()
        .then(() => { waiting.delete(key); }, () => {})
        .then(() => onProgress(++done, total)));
    await withinTime(Promise.all(loads), SCORE_TIMEOUT_MS);
    for (const { name, missing } of waiting.values()) missing.add(name);
    return { silent: [...silent], standIn: [...standIn] };
}

/** Wait for work that may go on after the time is up. */
export async function withinTime(work: Promise<unknown> | null, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise(resolve => { timer = setTimeout(resolve, ms); });
    await Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

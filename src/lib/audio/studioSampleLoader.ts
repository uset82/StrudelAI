import { getAudioContext, loadBuffer, onTriggerSample, registerSound, samples as registerSuperdoughSamples } from 'superdough';
import { STUDIO_SAMPLE_BASE_URL, STUDIO_SAMPLE_MANIFEST, STUDIO_SOUNDS, isStudioSoundId, type StudioSoundId } from './studioSoundCatalog';
import { DOUGH_SAMPLES_BASE, GITHUB_DRUM_KITS, getAllCuratedDrumSampleBanks } from './githubDrumCatalog';

type SampleBank = string[] | Record<string, string[]>;
type SampleValue = Record<string, unknown>;

const SAMPLE_TIMEOUT_MS = 7_500;
const DRUM_PROBE_TIMEOUT_MS = 4_500;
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

let remoteManifestsRequested = false;

/**
 * Register all curated GitHub drum machine & CC0 VCSL percussion banks in superdough,
 * overriding the legacy synthetic noise aliases with real recorded WAVs.
 * Called strictly inside audio init (never on cold load).
 */
export function registerGitHubDrumSounds() {
    for (const { token, urls } of getAllCuratedDrumSampleBanks()) {
        const bank = [...urls];
        const trigger = (time: number, value: SampleValue, onended: () => void) =>
            onTriggerSample(time, value, onended, bank, sampleUrl);
        registerSound(token, trigger, { type: 'sample', samples: bank, tag: token });
        const lower = token.toLowerCase();
        if (lower !== token) {
            registerSound(lower, trigger, { type: 'sample', samples: bank, tag: token });
        }
    }

    // Lazily warm the full 71-kit tidal-drum-machines & 128-bank VCSL catalogs in the background
    // so Code editor patterns using any classic Strudel drum machine also resolve to real audio.
    if (typeof window !== 'undefined' && !remoteManifestsRequested && typeof registerSuperdoughSamples === 'function') {
        remoteManifestsRequested = true;
        void Promise.allSettled([
            registerSuperdoughSamples(`${DOUGH_SAMPLES_BASE}tidal-drum-machines.json`),
            registerSuperdoughSamples(`${DOUGH_SAMPLES_BASE}vcsl.json`),
        ]).catch(() => { /* Curated banks and offline fallbacks stay active. */ });
    }
}

function prewarmFile(path: string, id: string, ctx: AudioContext, timeoutMs = SAMPLE_TIMEOUT_MS): Promise<unknown> {
    const existing = files.get(path);
    if (existing) return existing;

    // SuperDough caches failed decodes by URL. Retry failed URLs separately so
    // a temporary network failure does not poison the sound for the session.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Sample decode timed out.')), timeoutMs);
    });
    const decoded = Promise.race([Promise.resolve(loadBuffer(sampleUrl(path), ctx, id)), timeout]).catch((error: unknown) => {
        files.delete(path);
        retries.set(path, (retries.get(path) || 0) + 1);
        throw error;
    }).finally(() => clearTimeout(timer));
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

let curatedBankUrlMap: Map<string, readonly string[]> | null = null;

function getCuratedBankUrlMap(): Map<string, readonly string[]> {
    if (!curatedBankUrlMap) {
        curatedBankUrlMap = new Map();
        for (const { token, urls } of getAllCuratedDrumSampleBanks()) {
            curatedBankUrlMap.set(token.toLowerCase(), urls);
        }
    }
    return curatedBankUrlMap;
}

/**
 * Extract sound tokens from `s("...")` / `.s("...")` expressions in Strudel code
 * and asynchronously pre-fetch their curated WAV buffers so scheduled score cues
 * trigger with zero cold-fetch delay on beat 1 (DJB-010).
 */
export function extractReferencedSampleTokens(code: string): string[] {
    if (!code) return [];
    const tokens = new Set<string>();
    const soundCallPattern = /(?:^|[^a-zA-Z0-9_])s\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
    let match: RegExpExecArray | null;
    while ((match = soundCallPattern.exec(code)) !== null) {
        const raw = match[1];
        const parts = raw.split(/[\s,\[\]<>()*/!~]+/);
        for (const part of parts) {
            const cleaned = part.split(':')[0]?.trim().toLowerCase();
            if (cleaned && /^[a-z0-9_-]{2,48}$/.test(cleaned)) {
                tokens.add(cleaned);
            }
        }
    }
    return [...tokens];
}

export async function prewarmCuratedDrumSamples(code: string): Promise<void> {
    if (typeof window === 'undefined' || !code) return;
    const ctx = getAudioContext() as AudioContext | undefined;
    if (!ctx) return;
    const bankMap = getCuratedBankUrlMap();
    const tokens = extractReferencedSampleTokens(code);
    if (!tokens.length) return;
    const tasks: Promise<unknown>[] = [];
    for (const token of tokens) {
        const urls = bankMap.get(token);
        if (!urls?.length) continue;
        // Pre-warm the primary variants (up to 2) in the background without blocking playback.
        for (const url of urls.slice(0, 2)) {
            tasks.push(prewarmFile(url, token, ctx, DRUM_PROBE_TIMEOUT_MS).catch(() => undefined));
        }
    }
    if (tasks.length) {
        await Promise.allSettled(tasks);
    }
}

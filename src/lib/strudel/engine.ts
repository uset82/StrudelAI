import { getAudioContext, initAudio as initStrudelAudio, webaudioOutput, webaudioRepl } from '@strudel/webaudio';
import { AUDIO_RESUME_TIMEOUT_MS, resumeAudioContextBounded } from '@/lib/audio/audioStartupDiagnostics';
import * as core from '@strudel/core';
import * as mini from '@strudel/mini';
import { tonal } from './harmony';
import { createScheduledHapFeed, type ScheduledHapEvent } from './scheduledHaps';
import * as superdough from 'superdough';
import { registerSynthSounds, soundAlias, soundMap } from 'superdough';
import { workletUrl as supradoughWorkletUrl } from 'supradough';
import { getStudioMasterAnalyser, STUDIO_ORBITS } from '@/lib/audio/studioMeter';
import { compileAutomationPattern, dbToGain, getArrangementLaneOrbit, getLiveArrangementOrbit, isAutomationSend } from '@/lib/audio/arrangementAudioBus';
import { InstrumentType, SonicSessionState, ArrangementState, Lane, Clip } from '@/types/sonic';
import { registerInstruments } from '@/lib/audio/instruments';
import { registerConsoleSynths, registerWavetables } from '@/lib/audio/moreSynths';
import { loadSounds, prepareStudioSamples, probeGitHubDrumSamples, registerGitHubDrumSounds, registerStudioSounds, withinTime, type MissingSounds } from '@/lib/audio/studioSampleLoader';
import { strudelDraftPattern } from '@/lib/studio/strudelDraftRuntime';
import '@/lib/strudel/acidEnvelope';
import { rampSignals } from '@/lib/strudel/signals';
import { STUDIO_TRACKS } from '@/lib/studio/commands';
import type { StudioTransportStartGate } from '@/lib/studio/browser-transport';
import type { LiveClock } from '@/lib/studio/liveTake';
import { readDropouts, type DropoutReading } from '@/lib/studio/takeCheck';
import { isGardenRackOutput, markGardenRack, recordGardenPhrase, type GardenHap, type ScheduledGardenHap } from '@/lib/studio/gardenPhraseCapture';
import { soundsBetween, type SoundRequest, type SoundScore } from './scoreSounds';
import { renderScore, type RehearsedPattern } from './rehearsal';
import type { RenderedCheck } from '@/lib/studio/rehearse';
import { bpmToCps, cpsToBpm, TempoMap, type TempoStep } from './tempoMap';
import { ensureStudioWorkerTicker, isStudioWorkerClockActive, peekStudioWorkerTicker, readStudioTimingHealth, type StudioTimingHealth } from './workerTicker';

export { prepareStudioSamples, isStudioWorkerClockActive, peekStudioWorkerTicker, readStudioTimingHealth, type StudioTimingHealth };

/**
 * Superdough expects `.pan()` in [0, 1] (`0 = left`, `0.5 = center`, `1 = right`)
 * and maps `pan * 2 - 1` onto `StereoPannerNode.pan.value` ([-1, 1]).
 * Legacy bipolar values in [-1, 0) are normalized via `(pan + 1) / 2` and values
 * above 1 are clamped so `StereoPannerNode` never emits out-of-range warnings (DJB-011).
 */
export function normalizePanForSuperdough(pan: number): number {
    if (!Number.isFinite(pan)) return 0.5;
    if (pan < 0) return Math.max(0, Math.min(1, (pan + 1) / 2));
    if (pan > 1) return 1;
    return pan;
}

const scheduledHapFeed = createScheduledHapFeed();
let replState: { evalError?: unknown } | undefined;

export function subscribeScheduledHaps(listener: (event: ScheduledHapEvent) => void): () => void {
    return scheduledHapFeed.subscribe(listener);
}

const EXPR_PREFIX = 'expr:';

// const TRACK_DEFAULTS: Record<InstrumentType, string> = {
//     drums: 'expr:note(m("c3 ~ c3 ~")).s("square").decay(0.05).fast(2).gain(0.8)',
//     bass: 'expr:note(m("c2 g1 c2 g1")).s("triangle").sustain(0.2).gain(0.7)',
//     melody: 'expr:note(m("c4 e4 g4 b4")).s("sawtooth").slow(2).gain(0.6)',
//     fx: 'expr:note(m("<c5 g5> ~")).s("sine").slow(4).gain(0.4)',
//     voice: 'expr:note(m("c4 ~")).s("sine").vowel("a").slow(4).gain(0.5)',
// };

// ═══════════════════════════════════════════════════════════════════════════
// MUSICGEN SAMPLE CACHE - Store and reuse AI-generated samples
// ═══════════════════════════════════════════════════════════════════════════

export interface MusicGenSample {
    id: string;
    name: string;
    prompt: string;
    audioBuffer: AudioBuffer | null;
    base64: string;
    duration: number;
    createdAt: number;
}

// In-memory cache of generated samples
const musicGenCache = new Map<string, MusicGenSample>();

// Audio context for playing samples
let sampleAudioContext: AudioContext | null = null;

/**
 * Get or create the audio context for samples
 */
export async function getSampleAudioContext(): Promise<AudioContext> {
    if (sampleAudioContext && sampleAudioContext.state !== 'closed') {
        if (sampleAudioContext.state === 'suspended') {
            await resumeAudioContextBounded(sampleAudioContext, { timeoutMs: AUDIO_RESUME_TIMEOUT_MS });
        }
        return sampleAudioContext;
    }

    // Use statically imported Strudel audio context synchronously (no dynamic import delay).
    try {
        const ctx = getAudioContext();
        if (ctx) {
            sampleAudioContext = ctx;
            return ctx;
        }
        throw new Error('Strudel AudioContext not available');
    } catch {
        sampleAudioContext = new AudioContext();
        return sampleAudioContext;
    }
}

/**
 * Add a MusicGen sample to the cache
 */
export async function addMusicGenSample(
    name: string,
    prompt: string,
    base64Audio: string,
    duration: number
): Promise<MusicGenSample> {
    const ctx = await getSampleAudioContext();

    // Decode base64 to ArrayBuffer
    const binaryString = atob(base64Audio);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }

    // Decode audio data
    let audioBuffer: AudioBuffer | null = null;
    try {
        audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
    } catch (err) {
        console.error('[MusicGen] Failed to decode audio:', err);
    }

    const sample: MusicGenSample = {
        id: `musicgen_${Date.now()}`,
        name: name.toLowerCase().replace(/\s+/g, '_'),
        prompt,
        audioBuffer,
        base64: base64Audio,
        duration,
        createdAt: Date.now(),
    };

    musicGenCache.set(sample.name, sample);
    console.log(`[MusicGen] Cached sample: ${sample.name} (${duration}s)`);

    return sample;
}

/**
 * Get a cached MusicGen sample
 */
export function getMusicGenSample(name: string): MusicGenSample | undefined {
    return musicGenCache.get(name.toLowerCase().replace(/\s+/g, '_'));
}

/**
 * Get all cached MusicGen samples
 */
export function getAllMusicGenSamples(): MusicGenSample[] {
    return Array.from(musicGenCache.values());
}

/**
 * Play a MusicGen sample
 */
export async function playMusicGenSample(
    name: string,
    options: { loop?: boolean; gain?: number } = {}
): Promise<AudioBufferSourceNode | null> {
    const sample = getMusicGenSample(name);
    if (!sample || !sample.audioBuffer) {
        console.warn(`[MusicGen] Sample not found: ${name}`);
        return null;
    }

    const ctx = await getSampleAudioContext();
    const source = ctx.createBufferSource();
    source.buffer = sample.audioBuffer;
    source.loop = options.loop ?? false;

    // Create gain node for volume control
    const gainNode = ctx.createGain();
    gainNode.gain.value = options.gain ?? 1;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.start();

    console.log(`[MusicGen] Playing sample: ${name}`);
    return source;
}

/**
 * Stop all MusicGen samples
 */
let activeSources: AudioBufferSourceNode[] = [];

export function stopAllMusicGenSamples(): void {
    for (const source of activeSources) {
        try {
            source.stop();
        } catch { /* already stopped */ }
    }
    activeSources = [];
}

/**
 * Clear the MusicGen sample cache
 */
export function clearMusicGenCache(): void {
    musicGenCache.clear();
    console.log('[MusicGen] Cache cleared');
}

let isInitialized = false;
let transportAudioContext: AudioContext | null = null;
let transportStateListenerCtx: AudioContext | null = null;
const engineAudioReadyListeners = new Set<(ready: boolean) => void>();

function notifyEngineAudioReady() {
    const ready = isStudioTransportAudioRunning();
    for (const listener of engineAudioReadyListeners) {
        try {
            listener(ready);
        } catch {
            /* ignore listener error */
        }
    }
}

function attachTransportContextListener(ctx: AudioContext) {
    if (transportStateListenerCtx === ctx) return;
    transportStateListenerCtx = ctx;
    try {
        ctx.addEventListener('statechange', notifyEngineAudioReady);
    } catch {
        /* older WebKit fallback */
    }
}

/** Subscribe to real Web Audio running status across Code, Arrange, Garden, and DJ. */
export function subscribeEngineAudioReady(listener: (ready: boolean) => void): () => void {
    engineAudioReadyListeners.add(listener);
    listener(isStudioTransportAudioRunning());
    return () => {
        engineAudioReadyListeners.delete(listener);
    };
}

/** Check the main engine's existing context without creating or resuming one. */
export function isStudioTransportAudioRunning(): boolean {
    return isInitialized && transportAudioContext?.state === 'running';
}
export type DrumSampleStatus = 'idle' | 'samples' | 'fallback';

let synthsRegistered = false;
let drumSamplesLoaded = false;
let drumSampleStatus: DrumSampleStatus = 'idle';
const drumStatusListeners = new Set<() => void>();
let lastEvaluatedCode = '';
let tempoLockBpm: number | null = null;
let tempoLockTimer: number | null = null;

function setDrumSampleStatus(next: DrumSampleStatus) {
    if (drumSampleStatus === next) return;
    drumSampleStatus = next;
    drumStatusListeners.forEach((listener) => listener());
}

export function getDrumSampleStatus(): DrumSampleStatus {
    return drumSampleStatus;
}

export function subscribeDrumSampleStatus(listener: () => void): () => void {
    drumStatusListeners.add(listener);
    return () => { drumStatusListeners.delete(listener); };
}

export function getLastEvaluatedCode(): string {
    return lastEvaluatedCode;
}

/** Verbose audio diagnostics are opt-in; a live take must not flood the console (F-015). */
function debugAudio(...args: unknown[]) {
    if (typeof window === 'undefined') return;
    if (!(window as Window & { __AETHER_DEBUG_AUDIO__?: boolean }).__AETHER_DEBUG_AUDIO__) return;
    console.log(...args);
}

function escapePattern(pattern: string) {
    return pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function clampNumber(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

function getScheduler() {
    if (typeof window === 'undefined') return null;
    // Chromium exposes its own window.scheduler (the task scheduler), which
    // must not mask the Strudel audio clock.
    // @ts-expect-error - Strudel scheduler aliases are attached at runtime
    const scheduler = window.__strudelScheduler__ ?? window.__strudel__?.scheduler ?? window.scheduler;
    return scheduler && typeof scheduler.start === 'function' && typeof scheduler.stop === 'function' ? scheduler : null;
}

export function setTempoBpm(bpm: number) {
    const scheduler = getScheduler();
    if (!scheduler || typeof scheduler.setCps !== 'function') return;

    const clampedBpm = clampNumber(bpm, 40, 240);
    const cps = bpmToCps(clampedBpm);

    try {
        const current = typeof scheduler.cps === 'number' ? scheduler.cps : null;
        if (current !== null && Math.abs(current - cps) < 0.00001) return;
        scheduler.setCps(cps);
    } catch (err) {
        console.warn('[tempo] Failed to set CPS:', err);
    }
}

export function lockTempoBpm(bpm: number) {
    tempoLockBpm = bpm;
    setTempoBpm(bpm);

    if (typeof window === 'undefined') return;
    if (tempoLockTimer !== null) return;

    tempoLockTimer = window.setInterval(() => {
        if (tempoLockBpm == null) return;
        setTempoBpm(tempoLockBpm);
    }, 1000);
}

export function unlockTempoBpm() {
    tempoLockBpm = null;
    if (typeof window === 'undefined') return;
    if (tempoLockTimer !== null) {
        window.clearInterval(tempoLockTimer);
        tempoLockTimer = null;
    }
}

function formatTrack(track: SonicSessionState['tracks'][keyof SonicSessionState['tracks']], bpm: number, forPlayback: boolean, draftSlots?: ReadonlyMap<number, PatternQuery>): string {
    if (!track) return '';
    if (track.muted) return '';
    const raw = (track.pattern ?? '').trim();

    // If no pattern, return empty (will be filtered out)
    if (!raw) return '';
    const applyMix = (expr: string) => {
        let out = expr;
        const vol = typeof track.volume === 'number' ? track.volume : 1;
        if (!Number.isNaN(vol) && vol !== 1) {
            out = `(${out}).postgain(${vol.toFixed(3)})`;
        }

        // Apply FX if present
        if (track.fx) {
            if (track.fx.lpf && track.fx.lpf > 0) {
                const cutoff = 20000 - clampNumber(track.fx.lpf, 0, 1) * 19500;
                out = `(${out}).lpf(${cutoff.toFixed(0)})`;
            }
            if (track.fx.reverb && track.fx.reverb > 0) {
                out = `(${out}).room(${track.fx.reverb.toFixed(2)})`;
            }
            if (track.fx.delay && track.fx.delay > 0) {
                const eighthNoteSeconds = 30 / clampNumber(bpm, 40, 240);
                out = `(${out}).delay(${track.fx.delay.toFixed(2)}).delaytime(${eighthNoteSeconds.toFixed(4)}).delayfeedback(0.34)`;
            }
            if (track.fx.distortion && track.fx.distortion > 0) {
                const drive = clampNumber(track.fx.distortion, 0, 1);
                out = `(${out}).distort(${(drive * 4).toFixed(3)}).distortvol(${(1 / (1 + drive * 1.25)).toFixed(3)})`;
            }

            // Speed control: affects pattern tempo
            // Map 0-1 to 0.5x-2x (center 0.5 = normal speed)
            if (track.fx.speed !== undefined && track.fx.speed !== 0.5) {
                // speed slider: 0 = 0.5x, 0.5 = 1x, 1 = 2x
                const speedMultiplier = Math.pow(2, (track.fx.speed - 0.5) * 2);
                out = `(${out}).fast(${speedMultiplier.toFixed(3)})`;
            }

            // Pitch control: transpose notes up/down
            // Map 0-1 to -12..+12 semitones (center 0.5 = no transpose)
            if (track.fx.pitch !== undefined && track.fx.pitch !== 0.5) {
                // pitch slider: 0 = -12 semitones, 0.5 = 0, 1 = +12 semitones
                const semitones = Math.round((track.fx.pitch - 0.5) * 24);
                if (semitones !== 0) {
                    // Use .add(note(n)) to transpose - works with both samples and synths
                    out = `(${out}).add(note(${semitones}))`;
                }
            }
        }
        debugAudio(`[engine] formatTrack ${track.name}: ${out}`);
        return forPlayback ? `(${out}).orbit(${STUDIO_ORBITS[track.id]})` : out;
    };

    const draftSlot = STUDIO_TRACKS.indexOf(track.id);
    if (forPlayback && draftSlots?.has(draftSlot)) return applyMix(`studioDraftPattern(${draftSlot})`);

    if (raw.startsWith(EXPR_PREFIX)) {
        let expr = raw.slice(EXPR_PREFIX.length).trim();
        // If the expression is empty, return empty (will be filtered out)
        if (!expr) return '';

        // Fallback: Replace common sample calls with synthetic equivalents to ensure sound 
        // if samples fail to load (common in some network environments).
        // We use a more robust regex to handle whitespace and quotes.
        if (!drumSamplesLoaded) {
            expr = expr
                .replace(/\bs\s*\(\s*['"]bd['"]\s*\)/g, 's("triangle").lpf(200).decay(0.1).gain(1.5)')
                .replace(/\bs\s*\(\s*['"]sn['"]\s*\)/g, 's("square").hpf(500).decay(0.05).gain(0.8)')
                .replace(/\bs\s*\(\s*['"]hh['"]\s*\)/g, 's("pink").hpf(5000).decay(0.02).gain(0.6)');
        }

        // Return the raw (or modified) expression, making sure complex note literals get mini-wrapped
        return applyMix(wrapComplexNoteLiterals(expr));
    }

    if (raw.length > 0) {
        // Check if this is already Strudel code (contains function calls like s(), note(), stack(), etc.)
        // If so, treat it as an expression and don't wrap it
        if (/^(s\(|note\(|stack\(|silence|sound\(|sample\(|n\(|m\()/.test(raw)) {
            return applyMix(wrapComplexNoteLiterals(raw));
        }

        // For drums, prefer sample patterns (e.g., "RolandTR909_bd*4") when available.
        // If the user provided pitch-like notes (e.g., "c1*4"), fall back to a synth so it still works.
        if (track.id === 'drums') {
            const looksLikePitchNotes = /\b[a-g](?:#|b)?\d\b/i.test(raw);
            if (!looksLikePitchNotes) {
                return applyMix(`s("${escapePattern(raw)}")`);
            }
        }

        // Convert other plain patterns to synthetic sounds instead of trying to load samples
        // Determine the appropriate synth based on track type
        const synthMap: Record<InstrumentType, string> = {
            drums: 'square',
            bass: 'triangle',
            melody: 'sawtooth',
            voice: 'sawtooth',
            fx: 'sine',
        };
        const synth = synthMap[track.id as InstrumentType] || 'square';

        // Use note() with mini-notation and synthetic sound
        return applyMix(`note(m("${escapePattern(raw)}")).s("${synth}")`);
    }

    // No pattern supplied: return empty (will be filtered out)
    return '';
}

export function sanitizeCodeForEval(
    code: string,
    onTempo: (bpm: number) => void = setTempoBpm,
    options?: { drumSamplesLoaded?: boolean },
) {
    let cleaned = code;

    const looksLikeDrumMiniNotation = (body: string) => {
        const lowered = body.toLowerCase();
        return (
            /\brolandtr\d{3}_/.test(lowered) ||
            /\b(?:bd|kick|kd|sd|sn|snare|cp|clap|rim|rimshot|hh|hat|ch|oh|rd|ride|cr|cym|cymbal)\b/.test(lowered)
        );
    };

    // If the AI accidentally used note(...) for drum sample mini-notation, convert it to s("...") to avoid "not a note" errors.
    cleaned = cleaned.replace(
        /note\(\s*m\(\s*(['"])([^'"]+)\1\s*\)\s*\)\s*(?:\.s\(\s*(['"])[^'"]+\3\s*\))?/gi,
        (full, quote, body) => {
            if (!looksLikeDrumMiniNotation(body)) return full;
            return `s(${quote}${body}${quote})`;
        }
    );
    cleaned = cleaned.replace(
        /note\(\s*(['"])([^'"]+)\1\s*\)\s*(?:\.s\(\s*(['"])[^'"]+\3\s*\))?/gi,
        (full, quote, body) => {
            if (!looksLikeDrumMiniNotation(body)) return full;
            return `s(${quote}${body}${quote})`;
        }
    );

    // Extract CPM/BPM if present before stripping comments and helpers
    const cpmMatch = code.match(/setcpm\s*\(\s*([\d.]+)(?:\s*\/\s*4)?\s*\)/i) ||
                     code.match(/\bcpm\s*\(\s*([\d.]+)\s*\)/i) ||
                     code.match(/(?:tempo|bpm)\s*[:=]\s*([\d.]+)/i);
    if (cpmMatch && cpmMatch[1]) {
        const parsed = parseFloat(cpmMatch[1]);
        if (!isNaN(parsed) && parsed > 20 && parsed < 500) {
            const bpmVal = (parsed <= 100 && code.includes('/4')) ? parsed * 4 : parsed;
            onTempo(bpmVal);
        }
    }

    // Strip comments (both // and /* */)
    cleaned = cleaned.replace(/\/\*[\s\S]*?\*\//g, '');
    cleaned = cleaned.replace(/\/\/.*/g, '');

    // Drop markdown bullets or list markers that are not valid JS
    cleaned = cleaned.replace(/^\s*[-*]\s+/gm, '');

    // Remove stray leading return statements (common when copying function bodies)
    // We use a loop to handle cases where multiple returns or whitespace/comments existed
    // Use \b to match "return" keyword boundary, allowing for "return(" or "return "
    while (/^\s*return\b\s*/.test(cleaned)) {
        cleaned = cleaned.replace(/^\s*return\b\s*/, '');
    }

    // Strip forbidden / brittle helpers and optional semicolons
    cleaned = cleaned.replace(/\.analyze\([^)]*\)/gi, '');
    cleaned = cleaned.replace(/\banalyze\([^)]*\)\s*;?/gi, '');
    cleaned = cleaned.replace(/\.cpm\([^)]*\)/gi, '');
    cleaned = cleaned.replace(/\bcpm\([^)]*\)\s*;?/gi, '');
    cleaned = cleaned.replace(/setcpm\([^)]*\)\s*;?/gi, '');
    cleaned = cleaned.replace(/\.bank\([^)]*\)/gi, '');

    // Clean leading/trailing semicolons and commas
    cleaned = cleaned.replace(/^[\s;,]+/, '').replace(/[\s;,]+$/, '');

    // Remove dangling commas that can be left behind after stripping functions
    cleaned = cleaned.replace(/,\s*$/, '');

    // Balance parentheses - common AI generation issue
    let openCount = 0;
    for (const ch of cleaned) {
        if (ch === '(') openCount++;
        if (ch === ')') openCount--;
    }
    // If extra closing parens, strip them from the end
    while (openCount < 0 && cleaned.endsWith(')')) {
        cleaned = cleaned.slice(0, -1);
        openCount++;
    }
    // If extra opening parens, append closing parens
    while (openCount > 0) {
        cleaned += ')';
        openCount--;
    }

    // Clean leading/trailing semicolons again after balancing
    cleaned = cleaned.replace(/^[\s;,]+/, '').replace(/[\s;,]+$/, '');

    // Replace missing-sample calls with synth fallbacks only when sample libraries are unavailable.
    const samplesReady = options?.drumSamplesLoaded ?? drumSamplesLoaded;
    if (!samplesReady) {
        cleaned = replaceSampleCalls(cleaned);
    }

    return wrapPatternTexts(cleaned.trim());
}

/**
 * "0 2".add(7): strudel.cc reads a text as a pattern wherever it stands. JavaScript has its own methods for texts, so a
 * text at the head of a call needs m() here. "a b".split(" ") and the like stay as they are.
 */
function wrapPatternTexts(code: string) {
    return code.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1(?:\s*\.\s*([A-Za-z_$][\w$]*)\s*\()?/g, (found, quote, method) => {
        if (!method || quote === '`' || method in String.prototype && method !== 'sub' && method !== 'anchor') return found;
        const end = found.lastIndexOf(quote) + 1;
        return `m(${found.slice(0, end)})${found.slice(end)}`;
    });
}

// Wrap note("c3*4") or note("c7") into note(m("...")) so mini-notation gets parsed safely.
// ALL note string literals should use m() wrapper for proper parsing.
function wrapComplexNoteLiterals(src: string) {
    const percFallback: Record<string, string> = {
        bd: 's("square").decay(0.1).lpf(150)',
        kick: 's("square").decay(0.12).lpf(120)',
        sd: 's("square").hpf(500).decay(0.08)',
        sn: 's("square").hpf(500).decay(0.08)',
        snare: 's("square").hpf(500).decay(0.08)',
        hh: 's("pink").hpf(6000).decay(0.02).gain(0.6)',
        hat: 's("pink").hpf(6000).decay(0.02).gain(0.6)',
    };

    return src.replace(/note\(\s*(['"])([^'"]+)\1\s*\)/gi, (full, quote, body) => {
        debugAudio(`[wrapComplexNoteLiterals] Found: ${full}`);
        const trimmed = body.trim().toLowerCase();
        if (percFallback[trimmed]) {
            return percFallback[trimmed];
        }
        // Skip if it already calls m(...)
        if (/^\s*m\(/.test(body)) {
            debugAudio(`[wrapComplexNoteLiterals] Skipping m(): ${full}`);
            return full;
        }
        // Wrap ALL note literals with m() - not just complex ones
        const escaped = body.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const wrapped = `note(m("${escaped}"))`;
        debugAudio(`[wrapComplexNoteLiterals] Wrapped: ${wrapped}`);
        return wrapped;
    });
}

// Replace sample-style calls like s("bd*4") with synth fallbacks so we never hit missing samples.
function replaceSampleCalls(src: string) {
    type Flavor = 'kick' | 'snare' | 'hat' | 'mixed' | 'none';

    const classifyToken = (token: string): Exclude<Flavor, 'mixed' | 'none'> | 'other' => {
        const lowered = token.toLowerCase();
        const stripped = lowered.replace(/^rolandtr\d{3}_/, '');

        if (['bd', 'kick', 'kd'].includes(stripped) || stripped.endsWith('_bd')) return 'kick';
        if (
            ['sd', 'sn', 'snare', 'cp', 'clap', 'rim', 'rimshot'].includes(stripped) ||
            stripped.endsWith('_sd') ||
            stripped.endsWith('_sn') ||
            stripped.endsWith('_cp')
        ) {
            return 'snare';
        }
        if (
            ['hh', 'hat', 'ch', 'oh', 'rd', 'ride', 'cr', 'cym', 'cymbal'].includes(stripped) ||
            stripped.endsWith('_hh') ||
            stripped.endsWith('_oh') ||
            stripped.endsWith('_rd')
        ) {
            return 'hat';
        }
        return 'other';
    };

    const mapMiniBodyToSynth = (body: string): { mapped: string; flavor: Flavor } => {
        let kickCount = 0;
        let snareCount = 0;
        let hatCount = 0;

        const mapped = body.replace(/[A-Za-z][A-Za-z0-9_]*/g, (token) => {
            const kind = classifyToken(token);
            if (kind === 'kick') {
                kickCount++;
                return 'square';
            }
            if (kind === 'snare') {
                snareCount++;
                return 'noise';
            }
            if (kind === 'hat') {
                hatCount++;
                return 'pink';
            }
            return token;
        });

        const kindsPresent = (kickCount > 0 ? 1 : 0) + (snareCount > 0 ? 1 : 0) + (hatCount > 0 ? 1 : 0);
        if (kindsPresent === 0) return { mapped, flavor: 'none' };
        if (kindsPresent > 1) return { mapped, flavor: 'mixed' };
        if (kickCount > 0) return { mapped, flavor: 'kick' };
        if (snareCount > 0) return { mapped, flavor: 'snare' };
        return { mapped, flavor: 'hat' };
    };

    return src.replace(/s\(\s*(['"])([^'"]+)\1\s*\)/gi, (full, quote, body, offset, whole) => {
        // Don't rewrite chained synth selector calls like note(...).s("square")
        if (offset > 0 && whole[offset - 1] === '.') return full;

        const bodyStr = String(body);
        const { mapped, flavor } = mapMiniBodyToSynth(bodyStr);
        if (mapped === bodyStr || flavor === 'none') return full;

        const perTypeBody = (want: Exclude<Flavor, 'mixed' | 'none'>) => {
            let hit = false;
            const outBody = bodyStr.replace(/[A-Za-z][A-Za-z0-9_]*/g, (token: string) => {
                const kind = classifyToken(token);
                if (kind === want) {
                    hit = true;
                    if (want === 'kick') return 'square';
                    if (want === 'snare') return 'noise';
                    return 'pink';
                }
                if (kind === 'kick' || kind === 'snare' || kind === 'hat') return '~';
                return token;
            });
            return hit ? outBody : null;
        };

        const shape = (expr: string, want: Exclude<Flavor, 'mixed' | 'none'>) => {
            if (want === 'kick') return `${expr}.decay(0.12).lpf(180)`;
            if (want === 'snare') return `${expr}.decay(0.06).hpf(600)`;
            return `${expr}.decay(0.02).hpf(6000).gain(0.6)`;
        };

        if (flavor === 'mixed') {
            const layers: string[] = [];
            const kickBody = perTypeBody('kick');
            const snareBody = perTypeBody('snare');
            const hatBody = perTypeBody('hat');
            if (kickBody) layers.push(shape(`s(${quote}${kickBody}${quote})`, 'kick'));
            if (snareBody) layers.push(shape(`s(${quote}${snareBody}${quote})`, 'snare'));
            if (hatBody) layers.push(shape(`s(${quote}${hatBody}${quote})`, 'hat'));
            if (layers.length === 0) return full;
            return layers.length === 1 ? layers[0] : `stack(${layers.join(', ')})`;
        }

        let out = `s(${quote}${mapped}${quote})`;
        out = shape(out, flavor);
        return out;
    });
}

function splitTopLevelStackArgs(expr: string): string[] | null {
    const trimmed = expr.trim();
    if (!trimmed.startsWith('stack(') || !trimmed.endsWith(')')) {
        return null;
    }

    const inner = trimmed.slice(6, -1);
    const args: string[] = [];
    let currentArg = '';
    let depth = 0;
    let inSingleQuote = false;
    let inDoubleQuote = false;

    for (let i = 0; i < inner.length; i++) {
        const char = inner[i];

        if (char === "'" && inner[i - 1] !== '\\' && !inDoubleQuote) {
            inSingleQuote = !inSingleQuote;
        } else if (char === '"' && inner[i - 1] !== '\\' && !inSingleQuote) {
            inDoubleQuote = !inDoubleQuote;
        }

        if (!inSingleQuote && !inDoubleQuote) {
            if (char === '(' || char === '[' || char === '{') {
                depth++;
            } else if (char === ')' || char === ']' || char === '}') {
                depth--;
            }
        }

        if (char === ',' && depth === 0 && !inSingleQuote && !inDoubleQuote) {
            args.push(currentArg.trim());
            currentArg = '';
        } else {
            currentArg += char;
        }
    }
    if (currentArg.trim()) {
        args.push(currentArg.trim());
    }

    return args;
}

function breakTopLevelMethodChain(expr: string) {
    const trimmed = expr.trim();
    const shouldBreak = trimmed.startsWith('note(') || trimmed.length > 88;
    if (!shouldBreak) return trimmed;

    const parts: string[] = [];
    let current = '';
    let depth = 0;
    let inSingleQuote = false;
    let inDoubleQuote = false;

    for (let i = 0; i < trimmed.length; i++) {
        const char = trimmed[i];

        if (char === "'" && trimmed[i - 1] !== '\\' && !inDoubleQuote) {
            inSingleQuote = !inSingleQuote;
        } else if (char === '"' && trimmed[i - 1] !== '\\' && !inSingleQuote) {
            inDoubleQuote = !inDoubleQuote;
        }

        if (!inSingleQuote && !inDoubleQuote) {
            if (char === '(' || char === '[' || char === '{') {
                depth++;
            } else if (char === ')' || char === ']' || char === '}') {
                depth--;
            }
        }

        if (char === '.' && depth === 0 && !inSingleQuote && !inDoubleQuote && current.trim()) {
            parts.push(current.trim());
            current = '.';
            continue;
        }

        current += char;
    }

    if (current.trim()) {
        parts.push(current.trim());
    }

    if (parts.length <= 1) return trimmed;
    return parts.map((part, index) => index === 0 ? part : `  ${part}`).join('\n');
}

function prettifyNestedStack(expr: string, indent: string = '  '): string {
    const trimmed = expr.trim();
    const args = splitTopLevelStackArgs(trimmed);
    if (!args) {
        return expr;
    }

    const childIndent = indent + '  ';
    const formattedTracks = args.map((arg) => {
        if (arg.startsWith('stack(')) {
            return prettifyNestedStack(arg, childIndent);
        }
        return breakTopLevelMethodChain(arg);
    });

    return `stack(\n${childIndent}${formattedTracks.join(',\n' + childIndent)}\n${indent})`;
}

const DISPLAY_TRACK_ORDER: InstrumentType[] = ['drums', 'bass', 'melody', 'voice', 'fx'];

const DISPLAY_TRACK_LABELS: Record<InstrumentType, string> = {
    drums: 'Drums',
    bass: 'Bass',
    melody: 'Melody',
    voice: 'Voice',
    fx: 'FX',
};

function isAudibleDisplayCode(code: string) {
    const trimmed = code.trim();
    return Boolean(trimmed) && trimmed !== 'silence' && trimmed !== 's("~")' && trimmed !== "s('~')";
}

function indentCodeBlock(code: string, indent: string) {
    return code.split('\n').map((line) => `${indent}${line}`).join('\n');
}

function formatDisplayTrackExpression(code: string) {
    const trimmed = code.trim();
    if (trimmed.startsWith('stack(')) {
        return prettifyNestedStack(trimmed, '');
    }
    return breakTopLevelMethodChain(trimmed);
}

function inferRawStackSectionLabel(code: string) {
    const lowered = code.toLowerCase();
    const hasDrumSamples = /rolandtr\d{3}_(?:bd|sd|sn|cp|hh|oh|rd|rim)|\b(?:bd|sd|snare|cp|clap|hh|hat|kick|rim|ride|cymbal)\b/.test(lowered);
    if (hasDrumSamples) return 'Drums';
    if (/\.vowel\(|\bchoir\b|\bvocal\b|\bvoice\b/.test(lowered)) return 'Voice';

    const lowNotes = (lowered.match(/\b[a-g](?:#|b)?[0-2]\b/g) || []).length;
    const midHighNotes = (lowered.match(/\b[a-g](?:#|b)?[3-7]\b/g) || []).length;
    if (lowNotes > 0 && lowNotes >= midHighNotes) return 'Bass';

    const fxSignals = /\bpink\b|\bnoise\b|sine\.range|\.hpf\(sine\.range|\.lpf\(sine\.range|riser|sweep|downlifter/.test(lowered);
    if (fxSignals && !/\bnote\(\s*m\(/.test(lowered)) return 'FX';
    if (/\bnote\(\s*m\(|\bs\(['"](?:sawtooth|square|sine|triangle|piano|supersaw)/.test(lowered)) return 'Melody';
    return 'Layer';
}

export function formatStrudelDisplayCode(code: string) {
    const trimmed = code.trim();
    if (!trimmed || trimmed.startsWith('//')) return code;
    if (/^\s*stack\(\s*\n\s*\/\/\s*\d+\./.test(trimmed)) return code;
    if (!trimmed.startsWith('stack(')) return formatDisplayTrackExpression(trimmed);

    const args = splitTopLevelStackArgs(trimmed);
    if (!args || args.length === 0) return formatDisplayTrackExpression(trimmed);

    const lines: string[] = [];
    args.forEach((arg, index) => {
        const label = inferRawStackSectionLabel(arg);
        lines.push(`  // ${index + 1}. ${label}`);

        const expressionLines = indentCodeBlock(formatDisplayTrackExpression(arg), '  ').split('\n');
        if (index < args.length - 1) {
            expressionLines[expressionLines.length - 1] += ',';
        }
        lines.push(...expressionLines);
    });

    return `stack(\n${lines.join('\n')}\n)`;
}

export function buildStrudelCode(state: SonicSessionState, forPlayback = false, draftSlots?: ReadonlyMap<number, PatternQuery>) {
    // If arrangement mode is enabled, use the arrangement builder
    if (state.useArrangement && state.arrangement) {
        return buildArrangementCode(state.arrangement);
    }

    const hasSolo = Object.values(state.tracks).some(track => track.solo);
    const sections = DISPLAY_TRACK_ORDER
        .filter(trackId => !hasSolo || state.tracks[trackId]?.solo === true)
        .map((trackId) => {
            const code = formatTrack(state.tracks[trackId], state.bpm, forPlayback, draftSlots);
            if (!isAudibleDisplayCode(code)) return null;
            return {
                trackId,
                code: formatDisplayTrackExpression(code),
            };
        })
        .filter((section): section is { trackId: InstrumentType; code: string } => Boolean(section));

    if (sections.length === 0) {
        return 'silence';
    }

    const lines: string[] = [];
    sections.forEach((section, index) => {
        lines.push(`  // ${index + 1}. ${DISPLAY_TRACK_LABELS[section.trackId]}`);

        const expressionLines = indentCodeBlock(section.code, '  ').split('\n');
        if (index < sections.length - 1) {
            expressionLines[expressionLines.length - 1] += ',';
        }
        lines.push(...expressionLines);
    });

    return `stack(\n${lines.join('\n')}\n)`;
}

// ═══════════════════════════════════════════════════════════════════════════
// ARRANGEMENT MODE: Build Strudel code from layered clips
// ═══════════════════════════════════════════════════════════════════════════

function stripExprPrefix(pattern: string): string {
    const trimmed = pattern.trim();
    return trimmed.startsWith(EXPR_PREFIX) ? trimmed.slice(EXPR_PREFIX.length) : trimmed;
}

function applyLaneMix(
    pattern: string,
    lane: Lane,
    laneGain: number,
    lanePan: number,
    clip: Clip,
    totalBars: number,
    globalFxSend?: { method: string; expr: string } | null,
): string {
    let mixed = pattern;
    const vol = laneGain * (clip.gain ?? 1) * (clip.phaseInverted ? -1 : 1);
    if (Math.abs(vol - 1) > 0.0005) {
        mixed = `(${mixed}).postgain(${vol.toFixed(3)})`;
    }
    if (lanePan !== 0) {
        mixed = `(${mixed}).pan(${((lanePan + 1) / 2).toFixed(3)})`;
    }
    if (lane.fx?.reverb && lane.fx.reverb > 0) {
        mixed = `(${mixed}).room(${lane.fx.reverb.toFixed(2)})`;
    }
    if (lane.fx?.delay && lane.fx.delay > 0) {
        mixed = `(${mixed}).delay(${lane.fx.delay.toFixed(2)})`;
    }
    if (lane.fx?.filter) {
        const f = lane.fx.filter;
        mixed = `(${mixed}).${f.type}(${f.cutoff})`;
    }
    const ownAuto = compileAutomationPattern(lane.automation, totalBars);
    if (ownAuto) {
        mixed = `(${mixed}).${ownAuto.method}(${ownAuto.expr})`;
    } else if (globalFxSend && lane.type !== 'fx') {
        mixed = `(${mixed}).${globalFxSend.method}(${globalFxSend.expr})`;
    }
    return mixed;
}

function buildTimedClipCode(
    clip: Clip,
    lane: Lane,
    laneGain: number,
    lanePan: number,
    totalBars: number,
    globalFxSend?: { method: string; expr: string } | null,
): string | null {
    if (clip.muted || clip.gain === 0) {
        return null;
    }

    const raw = stripExprPrefix(clip.pattern);
    if (!raw || /^silence\s*;?$/i.test(raw)) return null;

    const startBar = Math.max(0, Math.round(clip.startBar));
    const lengthBars = Math.max(1, Math.round(clip.lengthBars));
    const mixed = applyLaneMix(raw, lane, laneGain, lanePan, clip, totalBars, globalFxSend);
    // Angle brackets advance by one item per cycle. All lanes share the same song length.
    const mask = Array.from({ length: totalBars }, (_, bar) => bar >= startBar && bar < startBar + lengthBars ? 1 : 0);
    return `(${mixed}).mask(m("<${mask.join(' ')}>"))`;
}

/**
 * Build a Strudel expression for a single lane with all its clips on the timeline.
 * Routes each lane to its deterministic Superdough orbit so SONG mode drives real per-channel meters.
 */
function buildLaneCode(
    lane: Lane,
    orbit: number,
    laneGain: number,
    lanePan: number,
    totalBars: number,
    globalFxSend?: { method: string; expr: string } | null,
): string | null {
    const clipPatterns = lane.clips
        .map((clip) => buildTimedClipCode(clip, lane, laneGain, lanePan, totalBars, globalFxSend))
        .filter((pattern): pattern is string => pattern !== null);

    if (clipPatterns.length === 0) {
        return null;
    }

    const combined = clipPatterns.length === 1 ? clipPatterns[0] : `stack(${clipPatterns.join(', ')})`;
    return `(${combined}).orbit(${orbit})`;
}

/**
 * Build complete arrangement Strudel code with per-clip timeline placement,
 * per-lane Superdough orbits, FX sends, and lane spline automation curves.
 * Call setTempoBpm(arrangement.bpm) before eval for correct bar timing.
 */
export function buildArrangementCode(arrangement: ArrangementState, cycleOrigin = 0, liveMixer = false): string {
    const { groups } = arrangement;
    const allLanePatterns: string[] = [];

    // If a dedicated FX / Reverb send lane has an enabled automation curve and no clips,
    // route its automation envelope across the arrangement mix so curve edits are immediately audible.
    const fxBus = groups.filter(group => !group.muted).flatMap(group => group.lanes.map(lane => ({ lane, group }))).find(
        ({ lane }) => lane.type === 'fx' && !lane.muted && lane.volume > 0 && lane.clips.length === 0 && lane.automation?.enabled,
    );
    const globalFxSend = fxBus
        ? compileAutomationPattern(
            {
                ...fxBus.lane.automation!,
                points: fxBus.lane.automation!.points.map((pt) => ({
                    ...pt,
                    value: Math.max(0, Math.min(1, pt.value * fxBus.lane.volume * fxBus.group.volume * dbToGain(fxBus.lane.trimDb ?? 0))),
                })),
            },
            arrangement.totalBars,
        )
        : null;

    let globalLaneIndex = 0;
    const hasGroupSolo = groups.some(group => group.solo);
    const hasLaneSolo = groups.some(group => group.lanes.some(lane => lane.solo && !isAutomationSend(lane)));
    for (const group of groups) {
        for (const lane of group.lanes) {
            const index = globalLaneIndex++;
            const silenced = group.muted || lane.muted || !group.volume || !lane.volume
                || (hasGroupSolo && !group.solo) || (hasLaneSolo && !group.solo && !lane.solo);
            if (!liveMixer && silenced) continue;
            // Live mix controls act after each lane's instruments and effects, including sustained notes.
            // An exported Strudel score carries the same levels and panning in the patterns themselves.
            const orbit = liveMixer ? getLiveArrangementOrbit(index) : getArrangementLaneOrbit(lane, index);
            const gain = liveMixer ? 1 : lane.volume * group.volume * dbToGain(lane.trimDb ?? 0);
            const laneCode = buildLaneCode(lane, orbit, gain, liveMixer ? 0 : lane.pan, arrangement.totalBars, globalFxSend);
            if (laneCode !== null) {
                allLanePatterns.push(laneCode);
            }
        }
    }

    if (allLanePatterns.length === 0) {
        return 'silence';
    }

    const start = arrangement.loopEnabled ? arrangement.loopStart : 0;
    const end = arrangement.loopEnabled ? arrangement.loopEnd : arrangement.totalBars;
    const phrase = `stack(\n  ${allLanePatterns.join(',\n  ')}\n).ribbon(${start}, ${Math.max(1, end - start)})`;
    return cycleOrigin ? `${phrase}.late(${cycleOrigin.toFixed(5)})` : phrase;
}

/** Shared audio-clock position, also when another layer has already started it. */
export function getPlaylistSchedulerCycle(): number {
    const scheduler = getScheduler();
    return scheduler?.started && typeof scheduler.now === 'function' ? Math.max(0, scheduler.now()) : 0;
}

async function ensureSynths(ctx?: AudioContext) {
    if (synthsRegistered) return;
    try {
        // Register all available sounds and synths
        await registerSynthSounds();

        const safeAlias = (target: string, alias: string) => {
            try {
                soundAlias(target, alias);
            } catch {
                // Ignore if duplicate or unsupported
            }
        };

        // Until its recording arrives, each instrument plays on one of these synths.
        // Keyboards, Piano, and Tonal Keys
        safeAlias('triangle', 'piano');
        safeAlias('triangle', 'grand_piano');
        safeAlias('triangle', 'acoustic_grand_piano');
        safeAlias('triangle', 'rhodes');
        safeAlias('triangle', 'keys');
        safeAlias('triangle', 'keyboard');
        safeAlias('triangle', 'electric_piano');
        safeAlias('triangle', 'epiano');
        safeAlias('triangle', 'vibes');
        safeAlias('triangle', 'vibraphone');
        safeAlias('triangle', 'marimba');
        safeAlias('triangle', 'glockenspiel');

        // Plucked, Strings, Guitars, and Leads
        safeAlias('sawtooth', 'guitar');
        safeAlias('sawtooth', 'acoustic_guitar');
        safeAlias('sawtooth', 'clean_guitar');
        safeAlias('sawtooth', 'dist_guitar');
        safeAlias('sawtooth', 'lead');
        safeAlias('sawtooth', 'synth');
        safeAlias('sawtooth', 'violin');
        safeAlias('sawtooth', 'cello');
        safeAlias('sawtooth', 'strings');
        safeAlias('sawtooth', 'brass');
        safeAlias('sawtooth', 'trumpet');
        safeAlias('sawtooth', 'horns');
        safeAlias('sawtooth', 'sax');
        safeAlias('sawtooth', 'saxophone');

        // Pads, Flutes, Bells, Vocals, and Bass
        safeAlias('sine', 'pad');
        safeAlias('sine', 'flute');
        safeAlias('sine', 'bell');
        safeAlias('sine', 'sub');
        safeAlias('sine', 'subbass');
        safeAlias('sine', 'sine_bass');
        safeAlias('sawtooth', 'voice');
        safeAlias('sawtooth', 'choir');
        safeAlias('sawtooth', 'vocal');
        safeAlias('square', 'bass');
        safeAlias('square', 'organ');
        safeAlias('sawtooth', 'acid_bass');

        // Noise & Texture
        safeAlias('pink', 'noise');
        safeAlias('white', 'whitenoise');
        safeAlias('pink', 'crackle');
        safeAlias('pink', 'vinyl');
        safeAlias('pink', 'starfield');

        // Drums & Percussion (Kick, Snare, Hi-Hat, Open Hat, Crash, Ride, Clap, Rim, Cowbell, Toms)
        safeAlias('sbd', 'bd');
        safeAlias('sbd', 'kick');
        safeAlias('sbd', 'RolandTR909_bd');
        safeAlias('sbd', 'RolandTR808_bd');
        safeAlias('sbd', 'LinnDrum_bd');
        safeAlias('sbd', 'linn_bd');
        safeAlias('sbd', 'dmx_bd');

        safeAlias('pink', 'sd');
        safeAlias('pink', 'snare');
        safeAlias('pink', 'sn');
        safeAlias('pink', 'RolandTR909_sd');
        safeAlias('pink', 'RolandTR808_sd');
        safeAlias('pink', 'LinnDrum_sd');
        safeAlias('pink', 'linn_sd');
        safeAlias('pink', 'dmx_sd');

        safeAlias('white', 'hh');
        safeAlias('white', 'hat');
        safeAlias('white', 'hihat');
        safeAlias('white', 'RolandTR909_hh');
        safeAlias('white', 'RolandTR808_hh');
        safeAlias('white', 'LinnDrum_hh');
        safeAlias('white', 'linn_hh');
        safeAlias('white', 'dmx_hh');

        safeAlias('white', 'oh');
        safeAlias('white', 'openhat');
        safeAlias('white', 'RolandTR909_oh');
        safeAlias('white', 'RolandTR808_oh');
        safeAlias('white', 'LinnDrum_oh');
        safeAlias('white', 'linn_oh');
        safeAlias('white', 'dmx_oh');

        safeAlias('white', 'crash');
        safeAlias('white', 'cr');
        safeAlias('white', 'cymbal');
        safeAlias('white', 'ride');
        safeAlias('white', 'rd');
        safeAlias('white', 'RolandTR909_rd');
        safeAlias('white', 'LinnDrum_cr');
        safeAlias('white', 'dmx_cr');

        safeAlias('pink', 'cp');
        safeAlias('pink', 'clap');
        safeAlias('pink', 'RolandTR909_cp');
        safeAlias('pink', 'RolandTR808_cp');
        safeAlias('pink', 'RolandTR808_clap');
        safeAlias('pink', 'LinnDrum_cp');
        safeAlias('pink', 'linn_cp');
        safeAlias('pink', 'dmx_cp');

        safeAlias('pink', 'rim');
        safeAlias('pink', 'rimshot');
        safeAlias('pink', 'rs');
        safeAlias('pink', 'RolandTR909_rim');
        safeAlias('pink', 'LinnDrum_rim');

        safeAlias('triangle', 'cb');
        safeAlias('triangle', 'cowbell');
        safeAlias('triangle', 'clave');
        safeAlias('triangle', 'RolandTR808_cb');
        safeAlias('triangle', 'RolandTR808_clave');

        safeAlias('sbd', 'tom');
        safeAlias('sbd', 'lt');
        safeAlias('sbd', 'mt');
        safeAlias('sbd', 'ht');
        safeAlias('sbd', 'RolandTR808_lt');
        safeAlias('sbd', 'RolandTR808_mt');
        safeAlias('sbd', 'RolandTR808_ht');

        safeAlias('pink', 'perc');
        safeAlias('pink', 'shaker');
        safeAlias('pink', 'tamb');
        safeAlias('pink', 'RolandTR909_perc');
        safeAlias('pink', 'LinnDrum_perc');

        // Common shorthand/syntax aliases
        safeAlias('square', 'square*2');
        safeAlias('supersaw', 'supersawtooth');
        safeAlias('sawtooth', 'saw');
        safeAlias('triangle', 'tri');
        safeAlias('sine', 'sin');

        registerInstruments();
        registerWavetables();
        registerConsoleSynths();
        registerStudioSounds();
        registerGitHubDrumSounds();

        // Global fallback proxy on soundMap so any unknown sound never crashes
        if (soundMap && typeof soundMap.get === 'function') {
            const currentMap = soundMap.get() || {};
            const proxyMap = new Proxy(currentMap, {
                get(target, prop, receiver) {
                    if (typeof prop === 'string') {
                        if (prop in target) return target[prop];
                        const key = prop.toLowerCase();
                        if (key in target) return target[key];
                        if (key.startsWith('aether_rock_')) return undefined;
                        if (/crash|cymbal|ride|hat|hh|oh|\bcr\b|\brd\b/i.test(key)) {
                            return target['white'] || target['pink'] || target['triangle'];
                        }
                        if (/kick|bd|tom|sub/i.test(key)) {
                            return target['sbd'] || target['sine'] || target['triangle'];
                        }
                        if (/snare|sd|clap|cp|rim|perc|noise/i.test(key)) {
                            return target['pink'] || target['white'] || target['triangle'];
                        }
                        return target['triangle'] || target['sine'] || target['sawtooth'];
                    }
                    return Reflect.get(target, prop, receiver);
                }
            });
            soundMap.set(proxyMap);
        }

        const audioCtx = ctx ?? (superdough.getAudioContext() as AudioContext | undefined);
        const loaded = audioCtx ? await probeGitHubDrumSamples(audioCtx) : false;
        drumSamplesLoaded = loaded;
        setDrumSampleStatus(loaded ? 'samples' : 'fallback');

        synthsRegistered = true;
        console.log(`[strudel] Synths and studio instruments registered (drums: ${loaded ? 'samples' : 'synth fallback'})`);
    } catch (err) {
        console.error('[strudel] Failed to register synth waveforms:', err);
        drumSamplesLoaded = false;
        setDrumSampleStatus('fallback');
        // Don't throw - continue with fallback synths
        synthsRegistered = true;
    }
}

export async function initAudio() {
    if (typeof window === 'undefined') return;
    // Obtain and resume the shared AudioContext SYNCHRONOUSLY before any await so
    // transient user activation is preserved in strict embedded side panes and iframes.
    const ctx = getAudioContext();
    attachTransportContextListener(ctx);
    let initialResume: Promise<void> | null = null;
    if (ctx.state !== 'running' && ctx.state !== 'closed') {
        const resumePromise = ctx.resume();
        initialResume = resumePromise;
        void resumePromise.catch(() => {});
        try {
            const unlockBuf = ctx.createBuffer(1, 1, Math.max(8000, ctx.sampleRate || 44100));
            const unlockSrc = ctx.createBufferSource();
            unlockSrc.buffer = unlockBuf;
            unlockSrc.connect(ctx.destination);
            unlockSrc.start(0);
        } catch {
            /* non-fatal unlock hint */
        }
    }

    if (isInitialized) {
        transportAudioContext = ctx;
        if (ctx.state !== 'running') {
            const resumed = await resumeAudioContextBounded(ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                existingResume: initialResume,
            });
            notifyEngineAudioReady();
            if (resumed.state !== 'running') {
                throw new Error(resumed.error ?? `Audio context stayed "${resumed.state}".`);
            }
        }
        notifyEngineAudioReady();
        return;
    }

    console.log('[initAudio] Starting initialization...');

    try {
        // Initialize Strudel libraries
        Object.assign(window, core);
        Object.assign(window, mini);
        Object.assign(window, tonal);
        Object.assign(window, superdough);

        // Enable mini-notation parsing for strings (so s("bd ~ hh") works as expected).
        // This matches Strudel's typical REPL behavior.
        try {
            if (typeof mini.miniAllStrings === 'function') {
                mini.miniAllStrings();
                console.log('[initAudio] miniAllStrings enabled');
            }
        } catch (err) {
            console.warn('[initAudio] Failed to enable miniAllStrings (continuing):', err);
        }

        // alias m for mini-notation if missing
        // @ts-expect-error - polyfill for m
        if (!window.m && mini.m) {
            // @ts-expect-error - polyfill for m
            window.m = mini.m;
        }

        console.log('[initAudio] Libraries loaded');

        // Verify the gesture-initiated AudioContext.resume() completes within our bounded timeout
        // BEFORE calling initStrudelAudio() so blocked embedded panes fail fast (~2.5s) instead of hanging.
        if (ctx.state !== 'running') {
            console.log('[initAudio] Resuming audio context (bounded)...');
            const resumedEarly = await resumeAudioContextBounded(ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
                existingResume: initialResume,
            });
            if (resumedEarly.state !== 'running') {
                throw new Error(resumedEarly.error ?? `Audio context stayed "${resumedEarly.state}".`);
            }
        }

        // Proactively load the bundled superdough worklets. Some bundlers (Turbopack) can skip the default loader,
        // which later causes AudioWorkletNode() to throw InvalidStateError. Explicitly adding the module here keeps it safe.
        if (ctx.audioWorklet?.addModule && supradoughWorkletUrl) {
            try {
                await ctx.audioWorklet.addModule(supradoughWorkletUrl);
                console.log('[initAudio] Worklet module loaded via supradough URL');
            } catch (err) {
                console.warn('[initAudio] Failed to preload worklet module (will rely on superdough init):', err);
            }
        }

        // Load AudioWorklet modules before any AudioWorkletNode is created.
        // Calling the real superdough init here ensures audioWorklet.addModule() runs inside the user gesture.
        await initStrudelAudio();

        console.log('[initAudio] Audio context state:', ctx.state);

        // Re-check audio context state after worklet setup in case the host suspended it mid-init.
        if (ctx.state !== 'running') {
            console.log('[initAudio] Re-resuming audio context...');
            const resumed = await resumeAudioContextBounded(ctx, {
                timeoutMs: AUDIO_RESUME_TIMEOUT_MS,
            });
            console.log('[initAudio] Audio context state after resume:', resumed.state);
            if (resumed.state !== 'running') {
                throw new Error(resumed.error ?? `Audio context stayed "${resumed.state}".`);
            }
        }

        await ensureSynths(ctx);

        // F-027: Back Cyclist's zyklus clock with a lazy dedicated Web Worker (25-40ms tick)
        // created only after the user gesture so hidden tabs never drop score cues.
        const workerTicker = ensureStudioWorkerTicker();
        const { scheduler, evaluate: replEvaluate, state } = webaudioRepl({
            getTime: () => ctx.currentTime,
            editPattern: switchAtStudioBar,
            setInterval: (fn: () => void, ms?: number) => workerTicker.setInterval(fn, Math.min(Math.max(25, Math.round(ms ?? 25)), 25)),
            clearInterval: (id: number) => workerTicker.clearInterval(id),
            defaultOutput: (hap: ScheduledGardenHap, deadline: number, duration: number, cps: number, time: number) => {
                const rawVal = hap?.value as Record<string, unknown> | undefined;
                const rawPan = rawVal && typeof rawVal.pan === 'number' && Number.isFinite(rawVal.pan) ? rawVal.pan : undefined;
                const safeHap = rawPan !== undefined && (rawPan < 0 || rawPan > 1)
                    ? Object.assign(Object.create(Object.getPrototypeOf(hap)), hap, {
                          value: { ...rawVal, pan: normalizePanForSuperdough(rawPan) },
                      })
                    : hap;
                if (scheduledHapFeed.active) scheduledHapFeed.publish(safeHap.value, time, duration, safeHap.whole?.begin.valueOf());
                if (gardenCapture && isGardenRackOutput(safeHap, gardenCapture.orbit)) {
                    gardenCapture.onEvent(safeHap);
                }
                return webaudioOutput(safeHap, deadline, duration, cps, time);
            },
        });
        replState = state;
        // These bindings contain compiled musical patterns, not draft JavaScript.
        // Only engine-generated fixed slot numbers enter the legacy layer expression.
        await core.evalScope(rampSignals, {
            studioDraftPattern: (slot: number) => activeDraftSlots.get(slot) ?? core.silence,
            studioGardenPAT: (rack: Parameters<typeof markGardenRack>[0]) => markGardenRack(rack, () => gardenCapture !== null),
            studioCodeCycle: switchCodeAtCycle,
            studioCodeCycleList: switchCodeAtCycleList,
        });

        // @ts-expect-error - attaching to window
        window.__strudelScheduler__ = scheduler;
        // @ts-expect-error - attaching to window
        window.__strudelEvaluate__ = replEvaluate;

        // The analyser taps the actual post-effects output.
        await getAnalyser();
        console.log('[initAudio] Analyser registered for spectrum visualization');
        if (process.env.NODE_ENV !== 'production' && new URLSearchParams(window.location.search).get('audioQA') === '1') {
            const { attachStudioAudioQa } = await import('@/lib/audio/studioAudioQa');
            attachStudioAudioQa();
        }

        console.log('[initAudio] REPL initialized, testing with simple sound...');
        await replEvaluate('s("~")', false);

        transportAudioContext = ctx;
        isInitialized = true;
        notifyEngineAudioReady();
        console.log('[initAudio] ✅ SUCCESS - Strudel fully initialized');

    } catch (e) {
        console.error('[initAudio] ❌ FAILED at initialization:', e);
        transportAudioContext = null;
        isInitialized = false;
        notifyEngineAudioReady();
        throw e;
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// GLOBAL AUDIO LAYER SYSTEM
// Allows different views (DJ, Garden, Code) to play simultaneously
// ═══════════════════════════════════════════════════════════════════════════

const audioLayers = new Map<string, string>();
let gardenCapture: { orbit: number; onEvent: (hap: GardenHap) => void; cancel: () => void } | null = null;
let mainLayerIsPAT = false;

export async function captureGardenPhrase(trackId: InstrumentType, bpm: number, signal: AbortSignal) {
    gardenCapture?.cancel();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal.aborted) return null;
    signal.addEventListener('abort', cancel, { once: true });
    try {
        return await recordGardenPhrase(trackId, bpm, controller.signal, () => {
            const scheduler = getScheduler();
            return mainLayerIsPAT && scheduler?.started && !scheduler.tempo && Math.abs(scheduler.cps - bpmToCps(bpm)) < 0.00001
                ? scheduler.lastEnd : null;
        }, onEvent => {
            const capture = { orbit: STUDIO_ORBITS[trackId], onEvent, cancel };
            gardenCapture = capture;
            return () => { if (gardenCapture === capture) gardenCapture = null; };
        });
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}

const pendingAudioLayers = new Map<string, symbol>();
const layerResetGenerations = new Map<string, number>();
let globalStopGeneration = 0;
let activeDraftSlots: ReadonlyMap<number, PatternQuery> = new Map();
let layerUpdateQueue: Promise<unknown> = Promise.resolve();
let studioUpdateGeneration = 0;
export function readLiveTakeClock(): LiveClock | null {
    const scheduler = getScheduler();
    if (!scheduler?.started || !Number.isFinite(scheduler.seconds_at_cps_change) || !scheduler.cps) return null;
    const context: AudioContext = superdough.getAudioContext();
    if (!context || context.state !== 'running') return null;
    const audioTime = context.currentTime;
    // When setCps() just ran (num_ticks_since_cps_change === 0), Cyclist will anchor its
    // next tick at (lastEnd, clock.getPhase()). Using that anchor avoids tempo-change phase drift.
    const nextPhase = typeof scheduler.clock?.getPhase === 'function' ? scheduler.clock.getPhase() : 0;
    const pendingCpsAnchor =
        scheduler.num_ticks_since_cps_change === 0 &&
        Number.isFinite(scheduler.lastEnd) &&
        Number.isFinite(nextPhase) &&
        nextPhase > 0;
    const anchorCycles = pendingCpsAnchor ? scheduler.lastEnd : scheduler.num_cycles_at_cps_change;
    const anchorSeconds = pendingCpsAnchor ? nextPhase : scheduler.seconds_at_cps_change;
    // Cyclist adds its latency to every hap.
    const planned: TempoMap = scheduler.tempo ?? TempoMap.steady(anchorCycles, anchorSeconds, scheduler.cps);
    const map = planned.later(scheduler.latency), cycle = map.cycleAt(audioTime);
    return { cycle, scheduledThrough:scheduler.lastEnd, audioTime, secondsPerBar:1 / map.cpsAt(cycle), map,
        alarm: (when, fn) => {
            const source = context.createBufferSource();
            source.buffer = context.createBuffer(1,1,context.sampleRate);
            source.connect(context.destination);
            source.onended = () => { source.disconnect(); fn(); };
            source.start(when);
            return () => {
                source.onended = null;
                try { source.stop(); } catch { /* A completed source has already ended. */ }
                source.disconnect();
            };
        },
    };
}

/**
 * Let the tempo jump and glide at cycles whose notes aren't planned yet. Every bar keeps its number.
 * Returns where each moment on the audio clock moves to, or null when nothing plays.
 */
export function planTempo(steps: readonly TempoStep[]) {
    const scheduler = getScheduler(), before = readLiveTakeClock()?.map;
    if (!before) return null;
    const plan = before.plan(scheduler.lastEnd, steps);
    scheduler.tempo = plan.later(-scheduler.latency);
    return (audioTime: number) => plan.timeAt(before.cycleAt(audioTime));
}

/** The one tempo of the studio again, from the notes that aren't planned yet. */
export function endTempoPlan() {
    const scheduler = getScheduler();
    if (!scheduler?.tempo) return;
    scheduler.tempo = null;
    // The scheduler counts on from where it is.
    scheduler.num_ticks_since_cps_change = 0;
}

/** Null until audio has started: asking SuperDough for its context would open one. */
export function readStudioDropouts(): DropoutReading | null {
    return isInitialized ? readDropouts(superdough.getAudioContext()) : null;
}

type CycleChange = {
    current: () => boolean; committed: () => void; boundary?: number; requestId?: string;
    /** Play the score from its own cycle 0 at the boundary. Later changes keep that count. */
    fromBeginning?: boolean;
    /** Cycles per second from the boundary on, for a score with another tempo or meter. `committed` then makes it the studio's own. */
    cps?: number;
};
type QueuedCodeCycle = { id: string; code: string; boundary: number; change: CycleChange; applied: boolean };
let queuedCodeCycles: QueuedCodeCycle[] = [];
/** The scheduler cycle that the sounding Code score counts as its cycle 0: bar 1 of a recorded take. */
let codeCycleOrigin = 0;
let pendingCodeCycleUpdates = 0;

export function cancelQueuedCodeCycle(requestId?: string) {
    queuedCodeCycles = requestId ? queuedCodeCycles.filter((item) => item.id !== requestId) : [];
    planQueuedTempo();
}

export function hasActiveAudioLayer(layerId: string): boolean {
    return audioLayers.has(layerId);
}

let tempoIsQueued = false;
/**
 * A score that brings another tempo or meter gets it exactly on its bar line. Changed in the middle of the scheduler's
 * step instead, the first note would be placed with the old count and the new speed, many seconds away.
 */
function planQueuedTempo() {
    const steps = queuedCodeCycles.flatMap(({ boundary, change, applied }) => change.cps && !applied && change.current() ? [{ cycle: boundary, bpm: cpsToBpm(change.cps) }] : []);
    if (steps.length) planTempo(steps);
    else if (tempoIsQueued) endTempoPlan();
    tempoIsQueued = steps.length > 0;
}

/** Score cycles to search for sounds, from `from` up to, not including, `to`. */
export type ScorePart = { code: string | SoundScore; from: number; to: number };
const MAX_SEARCH_CYCLES = 128;
const FIRST_SOUNDS_MS = 1_500;
const PHRASE_SEARCH_DELAY_MS = 300;
const PHRASE_CYCLES = 64;
const phraseSearches = new Map<string, symbol>();

/** Load every recording these scores will play, so no first hit is skipped. */
export async function loadScoreSounds(parts: ScorePart[], onProgress?: (done: number, total: number) => void): Promise<MissingSounds> {
    if (!isInitialized) return { silent: [], standIn: [] };
    const sounds: SoundRequest[] = [];
    for (const { code, from, to } of parts) {
        try {
            const score = typeof code === 'string' ? core.reify((await core.evaluate(prepareExpression(code, () => {}))).pattern) as SoundScore : code;
            sounds.push(...await soundsBetween(score, from, Math.min(to, from + MAX_SEARCH_CYCLES)));
        } catch { /* Playing or arming this score reports what is wrong with it. */ }
    }
    return loadSounds(sounds, onProgress);
}

/** What went wrong while a pattern was compiled, in words a musician can use. */
function patternProblem(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    const method = /\.([A-Za-z_$][\w$]*) is not a function\b/.exec(text)?.[1];
    if (method) return `This pattern does not support the method ${method}().`;
    const name = /^([A-Za-z_$][\w$]*) is not defined\b/.exec(text)?.[1];
    return name ? `Strudel has no ${name}.` : text.split('\n')[0];
}

/** Play bars of a score into memory, without a sound. The live music goes on. */
export async function rehearseCode({ code, from, bars, secondsPerBar }: { code: string; from: number; bars: number; secondsPerBar: number }): Promise<RenderedCheck> {
    if (!isInitialized) throw new Error('Run the mix once before rehearsing a score.');
    const nothing = { rate: superdough.getAudioContext().sampleRate, stems: {}, notes: [], missing: { silent: [], standIn: [] } };
    let pattern: RehearsedPattern & SoundScore;
    try { pattern = core.reify((await core.evaluate(prepareExpression(code, () => {}))).pattern); }
    catch (error) { return { ...nothing, errors: [patternProblem(error)] }; }
    const missing = await loadScoreSounds([{ code: pattern, from, to: from + bars }]);
    const rendered = await renderScore(pattern, {
        from, bars, secondsPerBar,
        prepare: value => typeof value.pan === 'number' && (value.pan < 0 || value.pan > 1) ? { ...value, pan: normalizePanForSuperdough(value.pan) } : value,
    });
    return { ...rendered, errors: rendered.errors.map(patternProblem), missing };
}

/** Give a layer's first bars a moment to download. The rest of the phrase follows behind the music. */
async function loadFirstSounds(layerId: string, scores: (string | SoundScore)[]) {
    const from = Math.max(0, Math.floor(getPlaylistSchedulerCycle()) - (layerId === 'code-editor' ? codeCycleOrigin : 0));
    const load = (start: number, end: number) => loadScoreSounds(scores.map(code => ({ code, from: start, to: end })));
    const first = load(from, from + 2), search = Symbol(layerId);
    // A fader drag updates its layer many times a second. Only the last update searches the whole phrase.
    phraseSearches.set(layerId, search);
    void first.then(() => setTimeout(() => {
        if (phraseSearches.get(layerId) === search) void load(from + 2, from + PHRASE_CYCLES).catch(() => {});
    }, PHRASE_SEARCH_DELAY_MS), () => {});
    // An update to music that is already playing doesn't wait. Run mix does, because it is a deliberate start.
    if (layerId === 'code-editor' || !audioLayers.has(layerId)) await withinTime(first, FIRST_SOUNDS_MS);
}

/**
 * Update a specific audio layer.
 * System automatically stacks all active layers and evaluates the result.
 */
export async function updateAudioLayer(layerId: string, code: string, { atBarBoundary = false, draftSlots, transportStart, isPAT = false, cycleChange }: {
    atBarBoundary?: boolean; draftSlots?: ReadonlyMap<number, PatternQuery>;
    transportStart?: StudioTransportStartGate; isPAT?: boolean;
    cycleChange?: CycleChange;
} = {}) {
    if (typeof window === 'undefined') return;
    if (transportStart && !transportStart.canStart()) return;

    // Full-layer updates supersede earlier pending full-layer updates via pendingAudioLayers.
    // Additive cycleChange cues (F-011 / F-027) must NEVER cancel each other when multiple
    // setlist score cues are armed back-to-back; they only yield to a layer reset or cue cancel.
    const pending = cycleChange ? null : Symbol(layerId);
    const expectedResetGen = cycleChange
        ? (layerResetGenerations.get(layerId) ?? 0)
        : (layerResetGenerations.get(layerId) ?? 0) + 1;
    const expectedStopGen = globalStopGeneration;
    if (pending) {
        pendingAudioLayers.set(layerId, pending);
        layerResetGenerations.set(layerId, expectedResetGen);
    }
    try {
        if (!isInitialized) {
            if (transportStart) return; // A remote start must never initialize the audio graph.
            await initAudio();
        }
        await prepareStudioSamples(code);
        if (!cycleChange && code.trim() && code !== 'silence') {
            await loadFirstSounds(layerId, [code, ...(draftSlots?.values() ?? []) as Iterable<PatternQuery & SoundScore>]);
        }

        const isCodeCycleChange = Boolean(cycleChange && layerId === 'code-editor');
        if (isCodeCycleChange) pendingCodeCycleUpdates += 1;
        const update = layerUpdateQueue.then(async () => {
            if (isCodeCycleChange) pendingCodeCycleUpdates = Math.max(0, pendingCodeCycleUpdates - 1);
            if (pending) {
                if (pendingAudioLayers.get(layerId) !== pending) return;
            } else if (
                globalStopGeneration !== expectedStopGen ||
                (layerResetGenerations.get(layerId) ?? 0) !== expectedResetGen ||
                !cycleChange?.current()
            ) {
                return;
            }
            if (transportStart && !transportStart.canStart()) return;

            const previous = audioLayers.get(layerId);
            const scheduler = getScheduler();
            if (layerId === 'code-editor' && !cycleChange) cancelQueuedCodeCycle();
            if (cycleChange && layerId === 'code-editor') {
                if (!previous || !scheduler?.started || !Number.isFinite(scheduler.lastEnd)) {
                    throw Error('The audio scheduler is not running. Run the Code mix before arming changes.');
                }
                // Keep the old source in audioLayers until the scheduler actually crosses each boundary.
                // Multiple distinct bars can be armed simultaneously without overwriting each other (F-011).
                const boundary = cycleChange.boundary ?? Math.ceil(scheduler.lastEnd);
                if (boundary < scheduler.lastEnd) throw Error('The requested cycle has already been scheduled.');
                queuedCodeCycles = queuedCodeCycles.filter((item) => !item.applied && item.change.current());
                if (queuedCodeCycles.some((item) => item.boundary === boundary)) {
                    throw Error('Another editor change is already armed for that bar.');
                }
                const staged: QueuedCodeCycle = {
                    id: cycleChange.requestId ?? String(boundary),
                    code,
                    boundary,
                    change: cycleChange.cps && Math.abs(cycleChange.cps - scheduler.cps) < 0.00001 ? { ...cycleChange, cps: undefined } : cycleChange,
                    applied: false,
                };
                queuedCodeCycles = [...queuedCodeCycles, staged].sort((a, b) => a.boundary - b.boundary);
                planQueuedTempo();
                try {
                    // Batch back-to-back setlist cue armings into a single replEvaluate once the queue drains.
                    if (pendingCodeCycleUpdates === 0) {
                        await evaluateLayers();
                    }
                    if (boundary < (getScheduler()?.lastEnd ?? -Infinity)) {
                        queuedCodeCycles = queuedCodeCycles.filter((item) => item !== staged);
                        planQueuedTempo();
                        await evaluateLayers();
                        throw Error('The requested cycle has already been scheduled.');
                    }
                    transportStart?.committed();
                } catch (error) {
                    queuedCodeCycles = queuedCodeCycles.filter((item) => item !== staged);
                    planQueuedTempo();
                    throw error;
                }
                return;
            }
            const previousDraftSlots = activeDraftSlots;
            const previousIsPAT = mainLayerIsPAT;
            if (layerId === 'main') {
                activeDraftSlots = draftSlots ?? new Map();
                mainLayerIsPAT = isPAT && Boolean(code.trim()) && code !== 'silence';
                if (!mainLayerIsPAT) gardenCapture?.cancel();
            }
            if (!code.trim() || code === 'silence') {
                audioLayers.delete(layerId);
                if (layerId === 'code-editor') codeCycleOrigin = 0;
            } else audioLayers.set(layerId, code);

            try {
                if (atBarBoundary) requestBarBoundaryTransition();
                if (!scheduler?.started) transportStart?.starting?.();
                await evaluateLayers();
                transportStart?.committed();
            } catch (error) {
                if (pendingAudioLayers.has(layerId)) {
                    if (previous === undefined) audioLayers.delete(layerId);
                    else audioLayers.set(layerId, previous);
                    if (layerId === 'main') {
                        activeDraftSlots = previousDraftSlots;
                        mainLayerIsPAT = previousIsPAT;
                    }
                }
                throw error;
            } finally {
                studioBarRequested = false;
            }
        });
        layerUpdateQueue = update.catch(() => {});
        await update;
    } finally {
        if (pending && pendingAudioLayers.get(layerId) === pending) pendingAudioLayers.delete(layerId);
    }
}

/**
 * Internal function to combine and run all active layers
 */
async function evaluateLayers() {
    if (typeof window === 'undefined') return;
    if (!isInitialized) {
        try {
            await initAudio();
        } catch (e) {
            console.warn('[evaluateLayers] Auto-init audio failed:', e);
        }
    }
    if (!isInitialized) return;

    // Combine all layers using stack(), applying transition sweep if active
    const layerEntries = Array.from(audioLayers.entries());
    let masterCode = 'silence';

    if (layerEntries.length > 0) {
        // Apply transition sweep to the target layer if active
        const processedLayers = layerEntries.map(([id, code]) => {
            if (id === 'code-editor' && queuedCodeCycles.length > 0) {
                queuedCodeCycles = queuedCodeCycles.filter((stage) => !stage.applied && stage.change.current());
                if (queuedCodeCycles.length === 1) {
                    const stage = queuedCodeCycles[0];
                    const before = sanitizeCodeForEval(code, () => {});
                    const after = sanitizeCodeForEval(stage.code, () => {});
                    return `studioCodeCycle(\n${before}\n,\n${after}\n)`;
                }
                if (queuedCodeCycles.length > 1) {
                    const before = sanitizeCodeForEval(code, () => {});
                    const stages = queuedCodeCycles.map((stage) => sanitizeCodeForEval(stage.code, () => {}));
                    return `studioCodeCycleList([\n${[before, ...stages].join('\n,\n')}\n])`;
                }
            }
            if (id === 'code-editor' && codeCycleOrigin) {
                return `studioCodeCycleList([\n${sanitizeCodeForEval(code)}\n])`;
            }
            if (transitionSweep?.active && transitionSweep.layerId === id) {
                const hpf = getTransitionSweepHpf();
                if (hpf > 50) {
                    return `(${code}).hpf(${Math.round(hpf)})`;
                }
            }
            return id === 'main' && mainLayerIsPAT ? `studioGardenPAT(${code})` : code;
        });

        if (processedLayers.length === 1) {
            masterCode = processedLayers[0];
        } else {
            // Stack all layers to play together
            masterCode = `stack(
                ${processedLayers.join(',\n')}
            )`;
        }
    }

    // With nothing left to play the clock stops, so the next music begins on its own first beat.
    const playing = layerEntries.length > 0;
    if (!playing) getScheduler()?.stop();

    // Use internal evaluation that bypasses the layer update loop
    await internalEvaluate(masterCode, playing);
}

/**
 * Clear all layers and stop audio (Global Stop)
 */
export function stopAudio() {
    studioUpdateGeneration++;
    globalStopGeneration++;
    cancelQueuedCodeCycle();
    codeCycleOrigin = 0;
    mainLayerIsPAT = false;
    gardenCapture?.cancel();
    pendingAudioLayers.clear();
    audioLayers.clear();
    activeDraftSlots = new Map();
    if (typeof window !== 'undefined') {
        // @ts-expect-error - accessing window
        const scheduler = window.__strudelScheduler__;
        if (scheduler) scheduler.stop();

        // Also explicitly evaluate silence
        internalEvaluate('silence', false);
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// DJ TRANSITION SWEEP SYSTEM
// Gradually applies HPF sweep to remove bass, creating tension before a drop
// ═══════════════════════════════════════════════════════════════════════════

interface TransitionSweepState {
    active: boolean;
    startTime: number;
    duration: number; // in seconds
    startHpf: number; // starting HPF frequency (usually 20-50 Hz)
    endHpf: number;   // ending HPF frequency (usually 2000-8000 Hz)
    layerId: string;  // which layer to apply the sweep to
}

let transitionSweep: TransitionSweepState | null = null;
let sweepIntervalId: ReturnType<typeof setInterval> | null = null;

/**
 * Start a DJ-style high-pass filter sweep transition
 * This gradually removes the low end from the specified layer to create tension
 * 
 * @param layerId - Which audio layer to apply the sweep to (default: 'main')
 * @param durationBars - How many bars the sweep should take (default: 8)
 * @param bpm - Current BPM to calculate sweep duration (default: 128)
 */
export function startTransitionSweep(layerId: string = 'main', durationBars: number = 8, bpm: number = 128) {
    // Calculate duration in seconds based on BPM
    const beatsPerBar = 4;
    const durationSeconds = (durationBars * beatsPerBar * 60) / bpm;

    transitionSweep = {
        active: true,
        startTime: Date.now(),
        duration: durationSeconds * 1000, // convert to ms
        startHpf: 30,
        endHpf: 6000,
        layerId,
    };

    console.log(`[TransitionSweep] Started: ${durationBars} bars (${durationSeconds.toFixed(1)}s) at ${bpm} BPM`);

    // Update the sweep progress every 100ms
    if (sweepIntervalId) {
        clearInterval(sweepIntervalId);
    }

    sweepIntervalId = setInterval(() => {
        if (!transitionSweep || !transitionSweep.active) {
            if (sweepIntervalId) clearInterval(sweepIntervalId);
            sweepIntervalId = null;
            return;
        }

        const progress = getTransitionSweepProgress();

        // Re-evaluate layers to update the HPF frequency
        void evaluateLayers().catch(console.warn);

        if (progress >= 1) {
            console.log('[TransitionSweep] Sweep complete - bass fully removed, ready for drop!');
            // Don't clear interval - keep re-evaluating to maintain the maximum HPF
            // The sweep will only stop when cancelTransitionSweep() is called
        }
    }, 200); // Update every 200ms for smooth sweep

    return transitionSweep;
}

/**
 * Cancel/release the transition sweep (the "DROP" moment)
 * This instantly removes the HPF, letting the full bass punch through
 */
export function cancelTransitionSweep() {
    if (sweepIntervalId) {
        clearInterval(sweepIntervalId);
        sweepIntervalId = null;
    }

    const wasActive = transitionSweep?.active || false;
    transitionSweep = null;

    if (wasActive) {
        console.log('[TransitionSweep] 💥 DROPPED! Bass is back!');
    }

    // Force re-evaluation of layers to remove the HPF
    void evaluateLayers().catch(console.warn);

    return wasActive;
}

/**
 * Get the current progress of the transition sweep (0 to 1)
 */
export function getTransitionSweepProgress(): number {
    if (!transitionSweep || !transitionSweep.active) return 0;

    const elapsed = Date.now() - transitionSweep.startTime;
    return Math.min(1, elapsed / transitionSweep.duration);
}

/**
 * Get the current HPF frequency based on sweep progress
 */
export function getTransitionSweepHpf(): number {
    if (!transitionSweep || !transitionSweep.active) return 0;

    const progress = getTransitionSweepProgress();
    // Exponential curve for more natural-sounding sweep
    const expProgress = Math.pow(progress, 0.7);
    return transitionSweep.startHpf + (transitionSweep.endHpf - transitionSweep.startHpf) * expProgress;
}

/**
 * Check if a transition sweep is currently active
 */
export function isTransitionSweepActive(): boolean {
    return transitionSweep?.active || false;
}

type PatternQuery = { query(state: PatternQueryState): unknown[] };
type PatternQueryState = {
    span: { begin: { valueOf(): number }; end: { valueOf(): number } };
    withSpan(fn: (span: PatternQueryState['span']) => PatternQueryState['span']): PatternQueryState;
};

let studioBarRequested = false;

function requestBarBoundaryTransition() {
    studioBarRequested = true;
}

function switchAtStudioBar(next: PatternQuery): PatternQuery {
    if (!studioBarRequested) return next;
    studioBarRequested = false;
    const scheduler = getScheduler();
    const previous: PatternQuery | undefined = scheduler?.pattern;
    if (!scheduler?.started || !previous || !Number.isFinite(scheduler.lastEnd)) return next;
    // Use the scheduler's query position, including events already queued.
    const boundary = Math.ceil(scheduler.lastEnd);
    let prior: PatternQuery | undefined = previous;
    return new core.Pattern((query: PatternQueryState) => {
        const { begin, end } = query.span;
        if (begin.valueOf() >= boundary) prior = undefined;
        if (!prior) return next.query(query);
        if (end.valueOf() <= boundary) return prior.query(query);
        return [
            ...prior.query(query.withSpan(() => new core.TimeSpan(begin, boundary))),
            ...next.query(query.withSpan(() => new core.TimeSpan(boundary, end))),
        ];
    });
}

/** Called by the compiled Code layer. Unrelated PAT, playlist and DJ updates retain their own timing. */
function switchCodeAtCycle(previous: PatternQuery, next: PatternQuery): PatternQuery {
    const stage = queuedCodeCycles[0];
    if (!stage) return previous;
    return switchCodeAtCycleList([previous, next], [stage]);
}

function switchCodeAtCycleList(scores: PatternQuery[], explicitStages?: QueuedCodeCycle[]): PatternQuery {
    const stages = (explicitStages ?? queuedCodeCycles).slice();
    const origins = [codeCycleOrigin];
    for (const stage of stages) origins.push(stage.change.fromBeginning ? stage.boundary : origins[origins.length - 1]);
    const patterns = scores.map((score, i) => origins[i] ? core.reify(score).late(origins[i]) as PatternQuery : score);
    if (!stages.length || patterns.length < 2) return patterns[0];
    return new core.Pattern((query: PatternQueryState) => {
        const { begin, end } = query.span;
        const beginVal = begin.valueOf();
        const endVal = end.valueOf();
        const schedulerLastEnd = getScheduler()?.lastEnd ?? -Infinity;

        // Build active transition points in ascending cycle order.
        const active: Array<{ stage: QueuedCodeCycle; pattern: PatternQuery }> = [];
        for (let i = 0; i < stages.length && i + 1 < patterns.length; i++) {
            const stage = stages[i];
            if (!stage.applied && (!queuedCodeCycles.includes(stage) || !stage.change.current())) {
                // A change that is no longer wanted takes its tempo with it.
                if (tempoIsQueued) queueMicrotask(planQueuedTempo);
                continue;
            }
            if (!stage.applied && endVal > stage.boundary && schedulerLastEnd >= stage.boundary) {
                stage.applied = true;
                queuedCodeCycles = queuedCodeCycles.filter((item) => item !== stage);
                audioLayers.set('code-editor', stage.code);
                codeCycleOrigin = origins[i + 1];
                stage.change.committed();
                // After this step of the scheduler the new tempo is the only one.
                if (stage.change.cps) queueMicrotask(planQueuedTempo);
            }
            active.push({ stage, pattern: patterns[i + 1] });
        }

        // Partition [begin, end) across any boundaries falling inside this query span.
        let cursor = beginVal;
        let currentPattern = patterns[0];
        const out: unknown[] = [];
        for (const item of active) {
            if (item.stage.boundary <= cursor) {
                currentPattern = item.pattern;
                continue;
            }
            if (item.stage.boundary >= endVal) break;
            out.push(...currentPattern.query(query.withSpan(() => new core.TimeSpan(cursor, item.stage.boundary))));
            cursor = item.stage.boundary;
            currentPattern = item.pattern;
        }
        if (cursor < endVal) {
            if (cursor === beginVal) return currentPattern.query(query);
            out.push(...currentPattern.query(query.withSpan(() => new core.TimeSpan(cursor, endVal))));
        }
        return out;
    });
}

export async function updateStrudel(
    state: SonicSessionState, onCodeUpdate?: (code: string) => void, atBarBoundary = false,
    draftTracks: Partial<Record<InstrumentType, string>> = {}, transportStart?: StudioTransportStartGate,
) {
    if (typeof window === 'undefined') return;
    if (transportStart && !transportStart.canStart()) return false;
    const updateGeneration = ++studioUpdateGeneration;
    lockTempoBpm(state.bpm);
    const draftSlots = new Map<number, PatternQuery>();
    if (state.isPlaying && !state.useArrangement) {
        const hasSolo = Object.values(state.tracks).some(track => track.solo);
        for (const [slot, trackId] of STUDIO_TRACKS.entries()) {
            const source = draftTracks[trackId];
            const track = state.tracks[trackId];
            if (!source || source !== track.pattern || track.muted || (hasSolo && !track.solo)) continue;
            const pattern = strudelDraftPattern<PatternQuery>(source);
            await prepareStudioSamples(source);
            if (updateGeneration !== studioUpdateGeneration) return;
            draftSlots.set(slot, pattern);
        }
    }
    const code = state.isPlaying ? buildStrudelCode(state, true, draftSlots) : 'silence';
    if (transportStart && !transportStart.canStart()) return false;
    const context: AudioContext = superdough.getAudioContext();
    if (code !== 'silence' && context.state !== 'running') {
        throw new Error('Audio is suspended. Select Start audio to hear the current take.');
    }
    await updateAudioLayer('main', code, { atBarBoundary, draftSlots, transportStart, isPAT: !state.useArrangement });
    onCodeUpdate?.(state.isPlaying ? buildStrudelCode(state) : '// Audio Paused');
    return code !== 'silence' && Boolean(getScheduler()?.started);
}

// Wrapper for manual code evaluation: Redirects to 'main' layer
export async function evalStrudelCode(code: string) {
    studioUpdateGeneration++;
    // Use 'main' layer for manual code evaluation to coexist with DJ layer
    await updateAudioLayer('main', code);
}

/** Editor text as the one-line expression the evaluator expects. Empty when nothing is left to play. */
function prepareExpression(code: string, onTempo?: (bpm: number) => void) {
    let trimmed = code.trim();
    // Strip expr: prefix if someone passed a raw genome/track string.
    if (trimmed.startsWith(EXPR_PREFIX)) {
        trimmed = trimmed.slice(EXPR_PREFIX.length).trim();
    }
    // Clean common issues and wrap mini-notation note literals safely.
    const sanitized = sanitizeCodeForEval(trimmed.replace(/^\)\s*/, ''), onTempo);
    return wrapComplexNoteLiterals(sanitized).replace(/\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

// INTERNAL EVALUATION (The actual heavy lifting, formerly evalStrudelCode)
async function internalEvaluate(code: string, start = true) {
    if (typeof window === 'undefined') return;
    if (!isInitialized) return;

    // @ts-expect-error - accessing window
    const replEvaluate = window.__strudelEvaluate__;
    if (!replEvaluate) return;

    const flatPrepared = prepareExpression(code);
    if (!flatPrepared) {
        return replEvaluate('s("~")', start);
    }
    const startsWithDeclaration = /^(const|let|var|function)\s/.test(flatPrepared);

    // Wrap declarations so evaluation doesn't choke on top-level const/let.
    const codeToEval = startsWithDeclaration ? `(() => { ${flatPrepared}; })()` : flatPrepared;

    lastEvaluatedCode = codeToEval;
    (window as Window & { __aetherLastEvaluatedCode__?: string }).__aetherLastEvaluatedCode__ = codeToEval;
    debugAudio('[AudioEngine] Evaluating Combined Stack:', codeToEval);

    let result = await replEvaluate(codeToEval, start);
    if (!result && flatPrepared !== codeToEval) {
        result = await replEvaluate(flatPrepared, start);
    }
    if (!result) {
        const error = replState?.evalError;
        if (error instanceof Error && error.message.includes('is not a function')) throw new Error(patternProblem(error));
        throw new Error('The studio could not play this pattern. Check the Strudel code and retry.');
    }

    // Ensure scheduler is running
    const scheduler = getScheduler();
    if (start && scheduler && !scheduler.started && typeof scheduler.start === 'function') {
        console.log('[AudioEngine] Starting scheduler...');
        scheduler.start();
    }
}

export async function getAnalyser(): Promise<AnalyserNode | null> {
    return getStudioMasterAnalyser();
}

export async function refreshAnalyser(): Promise<AnalyserNode | null> {
    return getStudioMasterAnalyser();
}

export function getAnalyserForPattern() {
    return getStudioMasterAnalyser();
}

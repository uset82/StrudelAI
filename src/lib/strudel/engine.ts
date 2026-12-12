import { initAudio as initStrudelAudio, webaudioOutput, webaudioRepl } from '@strudel/webaudio';
import * as core from '@strudel/core';
import * as mini from '@strudel/mini';
import { createScheduledHapFeed, type ScheduledHapEvent } from './scheduledHaps';
import * as superdough from 'superdough';
import { registerSynthSounds, soundAlias, soundMap } from 'superdough';
import { workletUrl as supradoughWorkletUrl } from 'supradough';
import { getStudioMasterAnalyser, STUDIO_ORBITS } from '@/lib/audio/studioMeter';
import { compileAutomationPattern, dbToGain, getArrangementLaneOrbit, getLiveArrangementOrbit, isAutomationSend } from '@/lib/audio/arrangementAudioBus';
import { InstrumentType, SonicSessionState, ArrangementState, Lane, Clip } from '@/types/sonic';
import { prepareStudioSamples, registerGitHubDrumSounds, registerStudioSounds } from '@/lib/audio/studioSampleLoader';
import { interpretStrudelDraft } from '@/lib/studio/strudelDraft';
import { applyStudioGardenEvent, applyStudioSineRange } from '@/lib/studio/strudelDraftSignal';
import { STUDIO_TRACKS } from '@/lib/studio/commands';
import type { StudioTransportStartGate } from '@/lib/studio/browser-transport';
import { isGardenRackOutput, markGardenRack, recordGardenPhrase, type GardenHap, type ScheduledGardenHap } from '@/lib/studio/gardenPhraseCapture';

export { prepareStudioSamples };

const scheduledHapFeed = createScheduledHapFeed();

export function subscribeScheduledHaps(listener: (event: ScheduledHapEvent) => void): () => void {
    return scheduledHapFeed.subscribe(listener);
}

const EXPR_PREFIX = 'expr:';
const DEFAULT_BEATS_PER_CYCLE = 4;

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
            await sampleAudioContext.resume();
        }
        return sampleAudioContext;
    }

    // Try to use Strudel's audio context
    try {
        const { getAudioContext } = await import('@strudel/webaudio');
        const ctx = getAudioContext();
        if (ctx) {
            sampleAudioContext = ctx;
            return ctx;  // Return ctx directly since we just verified it's not null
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

/** Check the main engine's existing context without creating or resuming one. */
export function isStudioTransportAudioRunning(): boolean {
    return isInitialized && transportAudioContext?.state === 'running';
}
let synthsRegistered = false;
let drumSamplesLoaded = false;
let tempoLockBpm: number | null = null;
let tempoLockTimer: number | null = null;

function escapePattern(pattern: string) {
    return pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function clampNumber(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

function bpmToCps(bpm: number, beatsPerCycle = DEFAULT_BEATS_PER_CYCLE) {
    return bpm / 60 / beatsPerCycle;
}

function getScheduler() {
    if (typeof window === 'undefined') return null;
    // Chromium exposes its own window.scheduler (the task scheduler), which
    // must not mask the Strudel audio clock.
    // @ts-expect-error - Strudel scheduler aliases are attached at runtime
    const scheduler = window.__strudelScheduler__ ?? window.__strudel__?.scheduler ?? window.scheduler;
    return scheduler && typeof scheduler.start === 'function' && typeof scheduler.stop === 'function' ? scheduler : null;
}

export function setTempoBpm(bpm: number, beatsPerCycle = DEFAULT_BEATS_PER_CYCLE) {
    const scheduler = getScheduler();
    if (!scheduler || typeof scheduler.setCps !== 'function') return;

    const clampedBpm = clampNumber(bpm, 40, 240);
    const cps = bpmToCps(clampedBpm, beatsPerCycle);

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
        console.log(`[engine] formatTrack ${track.name}: ${out}`);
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

function sanitizeCodeForEval(code: string, onTempo: (bpm: number) => void = setTempoBpm) {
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
    if (!drumSamplesLoaded) {
        cleaned = replaceSampleCalls(cleaned);
    }

    return cleaned.trim();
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
        console.log(`[wrapComplexNoteLiterals] Found: ${full}`);
        const trimmed = body.trim().toLowerCase();
        if (percFallback[trimmed]) {
            return percFallback[trimmed];
        }
        // Skip if it already calls m(...)
        if (/^\s*m\(/.test(body)) {
            console.log(`[wrapComplexNoteLiterals] Skipping m(): ${full}`);
            return full;
        }
        // Wrap ALL note literals with m() - not just complex ones
        const escaped = body.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const wrapped = `note(m("${escaped}"))`;
        console.log(`[wrapComplexNoteLiterals] Wrapped: ${wrapped}`);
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
    barSeconds: number,
    globalFxSend?: { method: string; expr: string } | null,
): string | null {
    if (clip.muted || clip.gain === 0) {
        return null;
    }

    let raw = stripExprPrefix(clip.pattern);
    // Each bar enters the correct contiguous source interval, including a transport start or loop inside the take.
    if (clip.audioDurationSeconds && /^vocal_[a-f0-9]{32}$/.test(clip.audioAssetId ?? '')) {
        const duration = clip.audioDurationSeconds;
        const offset = clip.sourceOffsetSeconds ?? 0;
        const begin = [], end = [], events = [];
        for (let bar = 0; bar < totalBars; bar++) {
            const seconds = offset + (bar - clip.startBar) * barSeconds;
            const audible = bar >= clip.startBar && bar < clip.startBar + clip.lengthBars && seconds < duration;
            events.push(audible ? clip.audioAssetId : '~');
            begin.push(audible ? Math.min(1, Math.max(0, seconds / duration)).toFixed(8) : '0');
            end.push(audible ? Math.min(1, (seconds + barSeconds) / duration).toFixed(8) : '1');
        }
        raw = `s(m("<${events.join(' ')}>")).begin(m("<${begin.join(' ')}>")).end(m("<${end.join(' ')}>")).attack(0).release(0)`;
    }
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
    barSeconds: number,
    globalFxSend?: { method: string; expr: string } | null,
): string | null {
    const clipPatterns = lane.clips
        .map((clip) => buildTimedClipCode(clip, lane, laneGain, lanePan, totalBars, barSeconds, globalFxSend))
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
            const barSeconds = 60 * arrangement.timeSignature.beats * 4 / (arrangement.timeSignature.noteValue * arrangement.bpm);
            const laneCode = buildLaneCode(lane, orbit, gain, liveMixer ? 0 : lane.pan, arrangement.totalBars, barSeconds, globalFxSend);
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

async function ensureSynths() {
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

        registerStudioSounds();
        registerGitHubDrumSounds();

        // Global fallback proxy on soundMap so any unknown sound never crashes
        if (soundMap && typeof soundMap.get === 'function') {
            const currentMap = soundMap.get() || {};
            const proxyMap = new Proxy(currentMap, {
                get(target, prop, receiver) {
                    if (typeof prop === 'string') {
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

        drumSamplesLoaded = false;

        synthsRegistered = true;
        console.log('[strudel] Synths, compatibility aliases, and recorded studio instruments registered');
    } catch (err) {
        console.error('[strudel] Failed to register synth waveforms:', err);
        // Don't throw - continue with fallback synths
        synthsRegistered = true;
    }
}

export async function initAudio() {
    if (typeof window === 'undefined') return;
    if (isInitialized) {
        console.log('[initAudio] Already initialized');
        return;
    }

    console.log('[initAudio] Starting initialization...');

    try {
        // Initialize Strudel libraries
        Object.assign(window, core);
        Object.assign(window, mini);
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

        // Polyfill .scale() if missing (@strudel/tonal is not bundled) so scale-degree and pitch patterns quantize musically.
        if (core.Pattern && !core.Pattern.prototype.scale) {
            const NOTE_NAMES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'] as const;
            const ROOT_OFFSETS: Record<string, number> = {
                c: 0, 'c#': 1, db: 1, d: 2, 'd#': 3, eb: 3, e: 4, fb: 4, 'e#': 5,
                f: 5, 'f#': 6, gb: 6, g: 7, 'g#': 8, ab: 8, a: 9, 'a#': 10, bb: 10, b: 11, cb: 11,
            };
            const SCALE_INTERVALS: Record<string, readonly number[]> = {
                major: [0, 2, 4, 5, 7, 9, 11],
                ionian: [0, 2, 4, 5, 7, 9, 11],
                minor: [0, 2, 3, 5, 7, 8, 10],
                aeolian: [0, 2, 3, 5, 7, 8, 10],
                dorian: [0, 2, 3, 5, 7, 9, 10],
                phrygian: [0, 1, 3, 5, 7, 8, 10],
                lydian: [0, 2, 4, 6, 7, 9, 11],
                mixolydian: [0, 2, 4, 5, 7, 9, 10],
                locrian: [0, 1, 3, 5, 6, 8, 10],
                'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
                'melodic minor': [0, 2, 3, 5, 7, 9, 11],
                pentatonic: [0, 2, 4, 7, 9],
                'major pentatonic': [0, 2, 4, 7, 9],
                'minor pentatonic': [0, 3, 5, 7, 10],
                blues: [0, 3, 5, 6, 7, 10],
                chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
            };
            const parseScaleSpec = (spec: unknown) => {
                const raw = typeof spec === 'string' ? spec.trim() : 'C:minor';
                const m = /^([a-gA-G][#b]?)(\d)?(?:\s*[:\s]\s*(.+))?$/.exec(raw);
                const rootKey = (m?.[1] ?? 'c').toLowerCase();
                const root = ROOT_OFFSETS[rootKey] ?? 0;
                const baseOctave = m?.[2] !== undefined ? Number(m[2]) : 3;
                const modeRaw = (m?.[3] ?? (raw.endsWith('m') && raw.length <= 3 ? 'minor' : 'minor'))
                    .toLowerCase()
                    .replace(/[_-]+/g, ' ')
                    .trim();
                const intervals = SCALE_INTERVALS[modeRaw] ?? SCALE_INTERVALS.minor;
                return { root, baseOctave, intervals };
            };
            const degreeToNote = (deg: number, root: number, baseOctave: number, intervals: readonly number[]) => {
                const len = intervals.length;
                const idx = ((Math.trunc(deg) % len) + len) % len;
                const octShift = Math.floor(Math.trunc(deg) / len);
                const midi = (baseOctave + 1 + octShift) * 12 + root + intervals[idx];
                const clampedMidi = clampNumber(midi, 12, 108);
                const pitchClass = ((clampedMidi % 12) + 12) % 12;
                const oct = Math.floor(clampedMidi / 12) - 1;
                return `${NOTE_NAMES[pitchClass]}${oct}`;
            };
            const snapNoteString = (noteStr: string, root: number, intervals: readonly number[]) => {
                const nm = /^([a-gA-G][#b]?)(-?\d)$/.exec(noteStr.trim());
                if (!nm) return noteStr;
                const pc = ROOT_OFFSETS[nm[1].toLowerCase()];
                if (pc === undefined) return noteStr;
                const oct = Number(nm[2]);
                const midi = (oct + 1) * 12 + pc;
                const rel = (((midi - root) % 12) + 12) % 12;
                if (intervals.includes(rel)) return noteStr;
                let bestOffset = 0;
                let bestDist = 99;
                for (const iv of intervals) {
                    for (const candidate of [iv - 12, iv, iv + 12]) {
                        const dist = Math.abs(candidate - rel);
                        if (dist < bestDist) {
                            bestDist = dist;
                            bestOffset = candidate - rel;
                        }
                    }
                }
                const snapped = clampNumber(midi + bestOffset, 12, 108);
                return `${NOTE_NAMES[((snapped % 12) + 12) % 12]}${Math.floor(snapped / 12) - 1}`;
            };
            core.Pattern.prototype.scale = function (scaleArg: unknown) {
                if (typeof this.withValue !== 'function') return this;
                if (scaleArg && typeof scaleArg === 'object' && typeof (scaleArg as { _Pattern?: unknown })._Pattern !== 'undefined') {
                    // Dynamic Pattern scale arguments: resolve per event when inner string is available
                }
                const { root, baseOctave, intervals } = parseScaleSpec(scaleArg);
                return this.withValue((val: unknown) => {
                    if (typeof val === 'number' && Number.isFinite(val)) {
                        return degreeToNote(val, root, baseOctave, intervals);
                    }
                    if (typeof val === 'string') {
                        if (/^-?\d+$/.test(val.trim())) {
                            return degreeToNote(Number(val.trim()), root, baseOctave, intervals);
                        }
                        return snapNoteString(val, root, intervals);
                    }
                    if (val && typeof val === 'object') {
                        const rec = val as Record<string, unknown>;
                        if (typeof rec.note === 'number' && Number.isFinite(rec.note)) {
                            return { ...rec, note: degreeToNote(rec.note, root, baseOctave, intervals) };
                        }
                        if (typeof rec.note === 'string') {
                            const trimmed = rec.note.trim();
                            return {
                                ...rec,
                                note: /^-?\d+$/.test(trimmed)
                                    ? degreeToNote(Number(trimmed), root, baseOctave, intervals)
                                    : snapNoteString(trimmed, root, intervals),
                            };
                        }
                        if (rec.note === undefined && typeof rec.n === 'number' && Number.isFinite(rec.n) && rec.s === undefined) {
                            const next: Record<string, unknown> = { ...rec, note: degreeToNote(rec.n, root, baseOctave, intervals) };
                            delete next.n;
                            return next;
                        }
                    }
                    return val;
                });
            };
        }
        // Provide a real SuperDough filter-envelope implementation for .acidenv() so 303 acid chains squelch audibly.
        if (core.Pattern && !core.Pattern.prototype.acidenv) {
            type FilterEnvelopeChain = {
                lpenv?: (v: unknown) => FilterEnvelopeChain;
                lps?: (v: number) => FilterEnvelopeChain;
                lpd?: (v: number) => FilterEnvelopeChain;
                lpattack?: (v: number) => FilterEnvelopeChain;
            };
            const applyAcidEnvelope = (base: FilterEnvelopeChain, depth: unknown): FilterEnvelopeChain => {
                let next = base;
                if (depth && typeof depth === 'object' && typeof (depth as { mul?: unknown }).mul === 'function') {
                    if (typeof next.lpenv === 'function') next = next.lpenv((depth as { mul: (n: number) => unknown }).mul(7.5));
                } else {
                    const parsed = typeof depth === 'string' ? Number(depth) : typeof depth === 'number' ? depth : 0.7;
                    const amount = clampNumber(Number.isFinite(parsed) ? parsed : 0.7, 0, 1);
                    if (typeof next.lpenv === 'function') next = next.lpenv(Number((amount * 7.5).toFixed(2)));
                }
                if (typeof next.lps === 'function') next = next.lps(0.04);
                if (typeof next.lpd === 'function') next = next.lpd(0.16);
                if (typeof next.lpattack === 'function') next = next.lpattack(0.004);
                return next;
            };
            core.Pattern.prototype.acidenv = function (depth: unknown = 0.7) {
                try {
                    return applyAcidEnvelope(this as unknown as FilterEnvelopeChain, depth);
                } catch {
                    return this;
                }
            };
        }

        console.log('[initAudio] Libraries loaded');

        const { getAudioContext } = await import('@strudel/webaudio');
        const ctx = getAudioContext();

        // Request AudioContext resume and schedule a 1-frame silent unlock buffer BEFORE
        // async worklet/module awaits so iOS Safari and WKWebView retain the user gesture.
        if (ctx.state !== 'running' && ctx.state !== 'closed') {
            void ctx.resume().catch(() => {});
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

        // Ensure audio context is running (required for user interaction)
        if (ctx.state !== 'running') {
            console.log('[initAudio] Resuming audio context...');
            await ctx.resume();
            console.log('[initAudio] Audio context state after resume:', ctx.state);
        }

        await ensureSynths();

        const { scheduler, evaluate: replEvaluate } = webaudioRepl({
            getTime: () => ctx.currentTime,
            editPattern: switchAtStudioBar,
            defaultOutput: (hap: ScheduledGardenHap, deadline: number, duration: number, cps: number, time: number) => {
                if (scheduledHapFeed.active) scheduledHapFeed.publish(hap.value, time, duration);
                if (gardenCapture && isGardenRackOutput(hap, gardenCapture.orbit)) {
                    gardenCapture.onEvent(hap);
                }
                return webaudioOutput(hap, deadline, duration, cps, time);
            },
        });
        // These bindings contain compiled musical patterns, not draft JavaScript.
        // Only engine-generated fixed slot numbers enter the legacy layer expression.
        await core.evalScope({
            studioDraftPattern: (slot: number) => activeDraftSlots.get(slot) ?? core.silence,
            studioGardenPAT: (rack: Parameters<typeof markGardenRack>[0]) => markGardenRack(rack, () => gardenCapture !== null),
            studioCodeCycle: switchCodeAtCycle,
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
        await replEvaluate('s("~")');

        transportAudioContext = ctx;
        isInitialized = true;
        console.log('[initAudio] ✅ SUCCESS - Strudel fully initialized');

    } catch (e) {
        console.error('[initAudio] ❌ FAILED at initialization:', e);
        transportAudioContext = null;
        isInitialized = false;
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
            return mainLayerIsPAT && scheduler?.started && Math.abs(scheduler.cps - bpmToCps(bpm)) < 0.00001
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
let activeDraftSlots: ReadonlyMap<number, PatternQuery> = new Map();
let layerUpdateQueue: Promise<unknown> = Promise.resolve();
let studioUpdateGeneration = 0;
type CycleChange = { current: () => boolean; committed: () => void };
type QueuedCodeCycle = { code: string; boundary: number; change: CycleChange; applied: boolean; sourceBpm?: number };
let queuedCodeCycle: QueuedCodeCycle | null = null;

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

    const pending = Symbol(layerId);
    pendingAudioLayers.set(layerId, pending);
    try {
        if (!isInitialized) {
            if (transportStart) return; // A remote start must never initialize the audio graph.
            await initAudio();
        }
        await prepareStudioSamples(code);

        const update = layerUpdateQueue.then(async () => {
            if (pendingAudioLayers.get(layerId) !== pending) return;
            if (transportStart && !transportStart.canStart()) return;

            const previous = audioLayers.get(layerId);
            const scheduler = getScheduler();
            if (layerId === 'code-editor') queuedCodeCycle = null;
            if (cycleChange && layerId === 'code-editor') {
                if (!previous || !scheduler?.started || !Number.isFinite(scheduler.lastEnd)) return;
                // Keep the old source in audioLayers until the scheduler actually crosses the cycle.
                // Other layer refreshes must include the same pending switch, never its uncommitted source.
                const staged: QueuedCodeCycle = { code, boundary: Math.ceil(scheduler.lastEnd), change: cycleChange, applied: false };
                queuedCodeCycle = staged;
                try {
                    await evaluateLayers();
                    transportStart?.committed();
                } catch (error) {
                    if (queuedCodeCycle === staged) queuedCodeCycle = null;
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
            if (!code.trim() || code === 'silence') audioLayers.delete(layerId);
            else audioLayers.set(layerId, code);

            try {
                if (atBarBoundary) requestBarBoundaryTransition();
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
        if (pendingAudioLayers.get(layerId) === pending) pendingAudioLayers.delete(layerId);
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
            if (id === 'code-editor' && queuedCodeCycle) {
                const stage = queuedCodeCycle;
                if (stage.change.current()) {
                    const before = sanitizeCodeForEval(code, () => {});
                    const after = sanitizeCodeForEval(stage.code, bpm => { stage.sourceBpm = bpm; });
                    return `studioCodeCycle(\n${before}\n,\n${after}\n)`;
                }
                queuedCodeCycle = null;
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

    // Use internal evaluation that bypasses the layer update loop
    await internalEvaluate(masterCode);
}

/**
 * Clear all layers and stop audio (Global Stop)
 */
export function stopAudio() {
    studioUpdateGeneration++;
    queuedCodeCycle = null;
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
        internalEvaluate('silence');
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
    const stage = queuedCodeCycle;
    if (!stage) return previous;
    return new core.Pattern((query: PatternQueryState) => {
        const { begin, end } = query.span;
        const { boundary } = stage;
        if (end.valueOf() <= boundary) return previous.query(query);
        if (!stage.applied) {
            if (queuedCodeCycle !== stage || !stage.change.current()) return previous.query(query);
            // Preview queries may look ahead. Only the transport clock can commit the source and BPM.
            if (getScheduler()?.lastEnd >= boundary) {
                stage.applied = true;
                queuedCodeCycle = null;
                audioLayers.set('code-editor', stage.code);
                if (stage.sourceBpm) lockTempoBpm(stage.sourceBpm);
                stage.change.committed();
            }
        }
        if (begin.valueOf() >= boundary) return next.query(query);
        return [
            ...previous.query(query.withSpan(() => new core.TimeSpan(begin, boundary))),
            ...next.query(query.withSpan(() => new core.TimeSpan(boundary, end))),
        ];
    });
}

type DraftAudioPattern = PatternQuery & Record<string, (value: unknown) => DraftAudioPattern>;
const miniValue = (value: string | number) => typeof value === 'string' ? mini.m(value) : value;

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
            const pattern = interpretStrudelDraft<DraftAudioPattern>(source, {
                sound: (value) => core.s(mini.m(value)),
                note: (value) => core.note(miniValue(value)),
                index: (value) => core.n(miniValue(value)),
                stack: (patterns) => core.stack(...patterns),
                slowcat: (patterns) => core.slowcat(...patterns),
                sineRange: applyStudioSineRange,
                gardenEvent: applyStudioGardenEvent,
                method: (pattern, name, value) => {
                    if (typeof pattern[name] !== 'function') throw new Error(`The audio engine does not support ${name} on this track.`);
                    return pattern[name](name === 's' || name === 'n' ? miniValue(value) : value);
                },
            });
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

// INTERNAL EVALUATION (The actual heavy lifting, formerly evalStrudelCode)
// INTERNAL EVALUATION (The actual heavy lifting, formerly evalStrudelCode)
async function internalEvaluate(code: string) {
    if (typeof window === 'undefined') return;
    if (!isInitialized) return;

    // @ts-expect-error - accessing window
    const replEvaluate = window.__strudelEvaluate__;
    if (!replEvaluate) return;

    let trimmed = code.trim();
    if (!trimmed) {
        return replEvaluate('s("~")');
    }

    // Strip expr: prefix if someone passed a raw genome/track string.
    if (trimmed.startsWith(EXPR_PREFIX)) {
        trimmed = trimmed.slice(EXPR_PREFIX.length).trim();
    }

    // Clean common issues and wrap mini-notation note literals safely.
    const normalized = trimmed.replace(/^\)\s*/, '');
    const sanitized = sanitizeCodeForEval(normalized);
    const prepared = wrapComplexNoteLiterals(sanitized);
    if (!prepared) {
        return replEvaluate('s("~")');
    }

    const startsWithDeclaration = /^(const|let|var|function)\s/.test(prepared);

    const flattenCode = (src: string) =>
        src.replace(/\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
    const flatPrepared = flattenCode(prepared);

    // Wrap declarations so evaluation doesn't choke on top-level const/let.
    const codeToEval = startsWithDeclaration ? `(() => { ${flatPrepared}; })()` : flatPrepared;

    console.log('[AudioEngine] Evaluating Combined Stack:', codeToEval);

    let result = await replEvaluate(codeToEval);
    if (!result && flatPrepared !== codeToEval) {
        result = await replEvaluate(flatPrepared);
    }
    if (!result) throw new Error('The studio could not play this pattern. Check the Strudel code and retry.');

    // Ensure scheduler is running
    const scheduler = getScheduler();
    if (scheduler && !scheduler.started && typeof scheduler.start === 'function') {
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

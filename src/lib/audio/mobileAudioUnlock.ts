'use client';

import { getAudioContext } from '@strudel/webaudio';
import type { InstrumentType } from '@/types/sonic';

export interface AudioUnlockReport {
    state: AudioContextState | 'unavailable';
    sampleRate: number;
    silentSwitchSuspected: boolean;
    rms: number;
    error?: string;
}

type AudioStateListener = (state: AudioContextState | 'unavailable') => void;

const stateListeners = new Set<AudioStateListener>();
let attachedContext: AudioContext | null = null;
let lastKnownState: AudioContextState | 'unavailable' = 'suspended';

function notifyState(next: AudioContextState | 'unavailable') {
    lastKnownState = next;
    for (const listener of stateListeners) {
        try {
            listener(next);
        } catch {
            /* ignore listener failures */
        }
    }
}

function attachStateListener(ctx: AudioContext) {
    if (attachedContext === ctx) return;
    attachedContext = ctx;
    notifyState(ctx.state);
    try {
        ctx.addEventListener('statechange', () => {
            notifyState(ctx.state);
        });
    } catch {
        // Older WebKit implementations may only support onstatechange.
        const prev = ctx.onstatechange;
        ctx.onstatechange = (event) => {
            notifyState(ctx.state);
            if (typeof prev === 'function') prev.call(ctx, event);
        };
    }
}

export function getKnownAudioContextState(): AudioContextState | 'unavailable' {
    if (attachedContext) return attachedContext.state;
    return lastKnownState;
}

export function subscribeAudioContextState(listener: AudioStateListener): () => void {
    stateListeners.add(listener);
    listener(getKnownAudioContextState());
    return () => {
        stateListeners.delete(listener);
    };
}

export function isLikelyIosDevice(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    const isIosUa = /iPad|iPhone|iPod/i.test(ua);
    const isIpadOs = navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
    return isIosUa || isIpadOs;
}

export interface SyncAudioUnlockAttempt {
    ctx: AudioContext | null;
    stateBefore: AudioContextState | 'unavailable';
    resumePromise: Promise<void> | null;
    error: string | null;
}

/**
 * Synchronously obtains the shared Strudel AudioContext and initiates
 * `ctx.resume()` + a 1-frame silent buffer inside the active user-gesture stack
 * BEFORE any `await`, returning the in-flight resume promise so callers can
 * bound and diagnose unlock completion without losing transient user activation.
 *
 * ZERO COLD AUDIO INVARIANT: Never call this on mount or effect; invoke only
 * inside explicit user interactions.
 */
export function syncUnlockAudioContextWithPromise(): SyncAudioUnlockAttempt {
    if (typeof window === 'undefined') {
        return { ctx: null, stateBefore: 'unavailable', resumePromise: null, error: 'Window is unavailable.' };
    }
    try {
        const ctx = getAudioContext() as AudioContext | undefined;
        if (!ctx || ctx.state === 'closed') {
            notifyState('unavailable');
            return {
                ctx: null,
                stateBefore: ctx?.state ?? 'unavailable',
                resumePromise: null,
                error: ctx?.state === 'closed' ? 'AudioContext is closed.' : 'Web Audio API is unavailable.',
            };
        }
        const stateBefore = ctx.state;
        attachStateListener(ctx);
        let resumePromise: Promise<void> | null = null;
        if (ctx.state !== 'running') {
            resumePromise = ctx.resume().then(
                () => { notifyState(ctx.state); },
                (err) => {
                    notifyState(ctx.state);
                    throw err;
                },
            );
            // Attach a no-op rejection observer so fire-and-forget callers do not emit unhandledrejection.
            void resumePromise.catch(() => {});
        }
        // Schedule a 1-frame silent buffer inside the exact gesture stack so
        // iOS Safari, WKWebView, and strict embedded panes lift the WebAudio gate.
        try {
            const silentBuffer = ctx.createBuffer(1, 1, Math.max(8000, ctx.sampleRate || 44100));
            const source = ctx.createBufferSource();
            source.buffer = silentBuffer;
            source.connect(ctx.destination);
            source.start(0);
            source.stop(ctx.currentTime + 0.005);
        } catch {
            /* ignore benign unlock buffer errors */
        }
        return { ctx, stateBefore, resumePromise, error: null };
    } catch (err) {
        notifyState('unavailable');
        return {
            ctx: null,
            stateBefore: 'unavailable',
            resumePromise: null,
            error: err instanceof Error ? err.message : 'Unable to create Web Audio context.',
        };
    }
}

/**
 * Synchronously unlocks the shared Strudel AudioContext inside the active
 * user-gesture stack (pointerdown / touchstart / click).
 *
 * ZERO COLD AUDIO INVARIANT: Never call this on mount or effect; invoke only
 * inside explicit user interactions.
 */
export function syncUnlockAudioContext(): AudioContext | null {
    return syncUnlockAudioContextWithPromise().ctx;
}

function createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleRate = Math.max(8000, ctx.sampleRate || 44100);
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 1.4));
    }
    return buffer;
}

/**
 * Plays an immediate (<15 ms) musical Web Audio preview for the tapped stem
 * directly inside the user gesture so phones never feel dead while AudioWorklets
 * or WAV banks warm up.
 */
export function playInstantStemPreview(stem: InstrumentType, ctxArg?: AudioContext | null): void {
    const ctx = ctxArg ?? syncUnlockAudioContext();
    if (!ctx || ctx.state === 'closed') return;
    try {
        const now = ctx.currentTime + 0.003;
        const master = ctx.createGain();
        master.gain.setValueAtTime(0.32, now);
        master.connect(ctx.destination);

        if (stem === 'drums') {
            // Punchy 909-style kick transient
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(145, now);
            osc.frequency.exponentialRampToValueAtTime(44, now + 0.13);
            gain.gain.setValueAtTime(0.95, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
            osc.connect(gain);
            gain.connect(master);
            osc.start(now);
            osc.stop(now + 0.2);

            // Crisp hi-hat tick
            const noise = ctx.createBufferSource();
            noise.buffer = createNoiseBuffer(ctx, 0.06);
            const hpf = ctx.createBiquadFilter();
            hpf.type = 'highpass';
            hpf.frequency.setValueAtTime(6800, now);
            const hatGain = ctx.createGain();
            hatGain.gain.setValueAtTime(0.28, now);
            hatGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
            noise.connect(hpf);
            hpf.connect(hatGain);
            hatGain.connect(master);
            noise.start(now);
            noise.stop(now + 0.06);
            return;
        }

        if (stem === 'bass') {
            const osc = ctx.createOscillator();
            const sub = ctx.createOscillator();
            const lpf = ctx.createBiquadFilter();
            const gain = ctx.createGain();
            osc.type = 'sawtooth';
            sub.type = 'sine';
            osc.frequency.setValueAtTime(65.41, now); // C2
            sub.frequency.setValueAtTime(65.41, now);
            lpf.type = 'lowpass';
            lpf.frequency.setValueAtTime(860, now);
            lpf.frequency.exponentialRampToValueAtTime(220, now + 0.24);
            lpf.Q.setValueAtTime(2.6, now);
            gain.gain.setValueAtTime(0.001, now);
            gain.gain.linearRampToValueAtTime(0.8, now + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
            osc.connect(lpf);
            sub.connect(lpf);
            lpf.connect(gain);
            gain.connect(master);
            osc.start(now);
            sub.start(now);
            osc.stop(now + 0.3);
            sub.stop(now + 0.3);
            return;
        }

        if (stem === 'melody') {
            // Warm Rhodes C minor triad ping
            const notes = [261.63, 311.13, 392.0];
            for (const freq of notes) {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(freq, now);
                gain.gain.setValueAtTime(0.001, now);
                gain.gain.linearRampToValueAtTime(0.32, now + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
                osc.connect(gain);
                gain.connect(master);
                osc.start(now);
                osc.stop(now + 0.32);
            }
            return;
        }

        if (stem === 'voice') {
            // Formant-filtered warm vocal chord ("ah")
            const source = ctx.createOscillator();
            source.type = 'sawtooth';
            source.frequency.setValueAtTime(261.63, now);
            const f1 = ctx.createBiquadFilter();
            f1.type = 'bandpass';
            f1.frequency.setValueAtTime(720, now);
            f1.Q.setValueAtTime(4.5, now);
            const f2 = ctx.createBiquadFilter();
            f2.type = 'bandpass';
            f2.frequency.setValueAtTime(1240, now);
            f2.Q.setValueAtTime(5.0, now);
            const gain = ctx.createGain();
            gain.gain.setValueAtTime(0.001, now);
            gain.gain.linearRampToValueAtTime(0.9, now + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
            source.connect(f1);
            source.connect(f2);
            f1.connect(gain);
            f2.connect(gain);
            gain.connect(master);
            source.start(now);
            source.stop(now + 0.34);
            return;
        }

        // FX air shimmer sweep
        const noise = ctx.createBufferSource();
        noise.buffer = createNoiseBuffer(ctx, 0.28);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1400, now);
        filter.frequency.exponentialRampToValueAtTime(4600, now + 0.24);
        filter.Q.setValueAtTime(2.2, now);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.5, now + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
        noise.connect(filter);
        filter.connect(gain);
        gain.connect(master);
        noise.start(now);
        noise.stop(now + 0.28);
    } catch {
        /* non-fatal tactile preview failure */
    }
}

export function unlockStrudelAudioInGesture(options?: {
    previewStem?: InstrumentType;
}): AudioContext | null {
    const ctx = syncUnlockAudioContext();
    if (ctx && options?.previewStem) {
        playInstantStemPreview(options.previewStem, ctx);
    }
    return ctx;
}

/**
 * Unlocks AudioContext, plays a short warm two-note confirmation chime, and
 * verifies live PCM frames via an AnalyserNode.
 */
export async function playAudioUnlockTestTone(): Promise<AudioUnlockReport> {
    const ctx = syncUnlockAudioContext();
    if (!ctx) {
        return {
            state: 'unavailable',
            sampleRate: 0,
            silentSwitchSuspected: false,
            rms: 0,
            error: 'Web Audio API is unavailable in this browser.',
        };
    }

    try {
        if (ctx.state !== 'running') {
            await ctx.resume();
        }
        notifyState(ctx.state);

        const now = ctx.currentTime + 0.008;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.24, now + 0.015);
        gain.gain.setValueAtTime(0.22, now + 0.16);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

        const oscA = ctx.createOscillator();
        oscA.type = 'triangle';
        oscA.frequency.setValueAtTime(523.25, now); // C5
        oscA.frequency.setValueAtTime(659.25, now + 0.12); // E5

        oscA.connect(gain);
        gain.connect(analyser);
        analyser.connect(ctx.destination);
        oscA.start(now);
        oscA.stop(now + 0.36);

        await new Promise((resolve) => setTimeout(resolve, 140));
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
        const rms = Math.sqrt(sumSq / samples.length);
        setTimeout(() => {
            try {
                analyser.disconnect();
            } catch {
                /* ignore disconnect */
            }
        }, 260);

        return {
            state: ctx.state,
            sampleRate: ctx.sampleRate || 44100,
            silentSwitchSuspected: ctx.state === 'running' && isLikelyIosDevice(),
            rms,
        };
    } catch (err) {
        return {
            state: ctx.state,
            sampleRate: ctx.sampleRate || 0,
            silentSwitchSuspected: false,
            rms: 0,
            error: err instanceof Error ? err.message : 'Unable to start browser audio.',
        };
    }
}

'use client';

import { getAudioContext } from '@strudel/webaudio';
import { create } from 'zustand';
import { useWorkstationStore } from '@/store/useWorkstationStore';
import { audioBufferToWav, decodeVoiceClip, renderVoiceBuffer } from '@/lib/voice-synthesizer/audioExport';
import { captureMicrophone } from '@/lib/voice-synthesizer/captureMicrophone';
import { registerLocalVoiceSample } from '@/lib/voice-synthesizer/registerLocalSample';
import { DEFAULT_EFFECT_SETTINGS, type VoiceEffectSettings } from '@/lib/voice-synthesizer/types';

export type HomeVoiceEffects = Pick<VoiceEffectSettings, 'pitch' | 'delay' | 'reverb'>;
const dry: HomeVoiceEffects = { pitch: 0, delay: 0, reverb: 0 };
export const HOME_VOICE_SAMPLE = 'voice_home';
type VoiceTake = { original: Blob; wavUrl: string; effects: HomeVoiceEffects; pattern: string };

export const useHomeVoiceSession = create<{
    phase: 'idle' | 'requesting' | 'recording' | 'processing';
    started: number;
    take: VoiceTake | null;
    error: string | null;
}>(() => ({ phase: 'idle', started: 0, take: null, error: null }));

let recording: AbortController | null = null;
let finishRecording: (() => void) | null = null;
let revision = 0;

async function applyRecording(blob: Blob, effects: HomeVoiceEffects, replacing: boolean, id: number) {
    const session = useHomeVoiceSession;
    const previous = session.getState().take;
    session.setState({ phase: 'processing', error: null });
    const buffer = effects.pitch || effects.delay || effects.reverb
        ? await renderVoiceBuffer(blob, { ...DEFAULT_EFFECT_SETTINGS, ...effects })
        : await decodeVoiceClip(blob);
    if (id !== revision) return;

    const store = useWorkstationStore.getState();
    const bars = Math.max(1, Math.ceil(buffer.duration * store.bpm / 240));
    const pattern = `s("${HOME_VOICE_SAMPLE}")${bars > 1 ? `.slow(${bars})` : ''}`;
    const wavUrl = registerLocalVoiceSample(HOME_VOICE_SAMPLE, audioBufferToWav(buffer));
    session.setState({ phase: 'idle', take: { original: blob, effects, wavUrl, pattern } });
    if (previous) URL.revokeObjectURL(previous.wavUrl);
    // Re-rendering FX replaces the sample behind the existing pattern. Keep edits, mute and transport.
    if (replacing) await store.setStemPattern('voice', pattern, true);
}

export async function recordHomeVoice() {
    if (useHomeVoiceSession.getState().phase !== 'idle') return;
    const id = ++revision;
    const abort = new AbortController();
    recording = abort;
    useHomeVoiceSession.setState({ phase: 'requesting', error: null });
    try {
        // Resume inside the original pad gesture, before the browser permission prompt.
        const context = getAudioContext() as AudioContext;
        if (context.state === 'suspended') void context.resume().catch(() => {});
        const capture = await captureMicrophone(abort.signal);
        if (id !== revision) { await capture.result; return; }
        finishRecording = capture.stop;
        useHomeVoiceSession.setState({ phase: 'recording', started: performance.now() });
        const original = await capture.result;
        if (id !== revision) return;
        finishRecording = null;
        recording = null;
        await applyRecording(original, dry, true, id);
    } catch (error) {
        if (id !== revision) return;
        const message = error instanceof Error && error.name !== 'NotAllowedError'
            ? error.message : 'Microphone access denied. Allow the microphone and try again.';
        useHomeVoiceSession.setState({ phase: 'idle', error: message });
    } finally {
        if (recording === abort) { recording = null; finishRecording = null; }
    }
}

export function stopHomeVoiceRecording() {
    finishRecording?.();
}

export function leaveHomeVoice() {
    ++revision;
    recording?.abort();
    recording = null;
    finishRecording = null;
    useHomeVoiceSession.setState({ phase: 'idle', error: null });
}

export async function applyHomeVoiceEffects(effects: HomeVoiceEffects) {
    const { phase, take } = useHomeVoiceSession.getState();
    if (phase !== 'idle' || !take) return;
    const id = ++revision;
    try {
        await applyRecording(take.original, effects, false, id);
    } catch {
        if (id === revision) useHomeVoiceSession.setState({ phase: 'idle', error: 'Could not render these effects. Your previous take is available.' });
    }
}

export function pressHomeVoicePad() {
    const { phase, take } = useHomeVoiceSession.getState();
    if (phase === 'recording') return stopHomeVoiceRecording();
    if (phase !== 'idle') return;
    if (!take) { void recordHomeVoice(); return; }
    const store = useWorkstationStore.getState();
    if (store.tracks.voice.includes(HOME_VOICE_SAMPLE)) void store.launchStem('voice', true);
    else void store.setStemPattern('voice', take.pattern, true);
}

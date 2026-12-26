import { createBrickwallShaperCurve, getStudioMasterOutput, getStudioStemOutput, MASTER_LIMITER_CEILING_LINEAR, peekStudioMasterOutput, registerStudioPostMasterNode, STUDIO_ORBITS } from '@/lib/audio/studioMeter';
import * as superdough from 'superdough';
import {
    knobToDelaySend,
    knobToFilterHz,
    knobToLevelGain,
    knobToResonanceQ,
    knobToReverbSend,
    knobToRoomSize,
    WORKSTATION_STEMS,
    DEFAULT_STEM_GAIN,
    type WorkstationKnobs,
    type WorkstationStemFlags,
    type WorkstationStemGain,
    type WorkstationStemPatterns,
} from '@/store/useWorkstationStore';
import type { InstrumentType } from '@/types/sonic';
import { checkWorkstationCodeSandbox } from '@/lib/studio/codeSandbox';

export { checkWorkstationCodeSandbox, UNSAFE_CODE_PATTERN } from '@/lib/studio/codeSandbox';

export interface WorkstationMasterBusNodes {
    context: AudioContext;
    source: GainNode;
    filter: BiquadFilterNode;
    delaySendGain: GainNode | null;
    delayNode: DelayNode | null;
    delayDamp: BiquadFilterNode | null;
    delayFeedbackGain: GainNode | null;
    reverbSendGain: GainNode | null;
    reverbTone: BiquadFilterNode | null;
    fxReturnGain: GainNode | null;
    trimGain: GainNode;
    limiter: DynamicsCompressorNode;
    analyser: AnalyserNode;
    leftAnalyser: AnalyserNode;
    rightAnalyser: AnalyserNode;
    recordDestination: MediaStreamAudioDestinationNode | null;
}

/** Tempo-synced dotted-eighth dub delay time in seconds, clamped to [0.08, 1.2]. */
export function dottedEighthDelaySec(effectiveBpm = 120): number {
    const safeBpm = Number.isFinite(effectiveBpm) && effectiveBpm > 0 ? Math.max(36, Math.min(260, effectiveBpm)) : 120;
    return Number(Math.max(0.08, Math.min(1.2, (60 / safeBpm) * 0.75)).toFixed(4));
}

let activeTempoBpm = 90;
let delayTimeOverrideActive = false;
let pendingDelayRestoreTimer: ReturnType<typeof setTimeout> | null = null;

function clearPendingDelayRestore(): void {
    if (pendingDelayRestoreTimer) {
        clearTimeout(pendingDelayRestoreTimer);
        pendingDelayRestoreTimer = null;
    }
}

const attachedBuses = new WeakMap<GainNode, WorkstationMasterBusNodes>();

export const SPECTRUM_16_BANDS_HZ = [
    32, 45, 63, 90, 125, 180, 250, 355, 500, 710, 1000, 1400, 2000, 4000, 8000, 16000,
] as const;

function createPostAnalyser(context: AudioContext): AnalyserNode {
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.52;
    analyser.minDecibels = -90;
    analyser.maxDecibels = 0;
    return analyser;
}

/** Deterministic warm stereo room impulse response (zero Math.random, repeatable across renders). */
function createDeterministicRoomImpulse(context: AudioContext, durationSec = 1.85): AudioBuffer | null {
    if (typeof context.createBuffer !== 'function') return null;
    const rate = context.sampleRate || 48000;
    const length = Math.max(1, Math.floor(rate * durationSec));
    const buffer = context.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch += 1) {
        const data = buffer.getChannelData(ch);
        let seed = ch === 0 ? 0x9e3779b9 : 0x85ebca6b;
        for (let i = 0; i < length; i += 1) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const white = (seed / 0x80000000) - 1;
            const t = i / length;
            const envelope = Math.pow(1 - t, 2.65) * (i < 96 ? i / 96 : 1);
            data[i] = white * envelope * 0.48;
        }
    }
    return buffer;
}

/**
 * Lazily attach the zipper-free workstation master DSP chain between Superdough's
 * master GainNode and `AudioContext.destination`.
 *
 * ZERO COLD AUDIO INVARIANT: Never constructs an AudioContext. Returns `null`
 * until Strudel's audio engine has been explicitly unlocked by a user gesture.
 */
export function ensureWorkstationMasterBus(initialKnobs?: WorkstationKnobs): WorkstationMasterBusNodes | null {
    if (typeof window === 'undefined') return null;
    const source = getStudioMasterOutput();
    if (!source || source.context.state === 'closed') return null;

    const existing = attachedBuses.get(source);
    if (existing) return existing;

    const context = source.context as AudioContext;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = knobToFilterHz(initialKnobs?.filter ?? 0.88);
    filter.Q.value = knobToResonanceQ(initialKnobs?.resonance ?? 0.14);

    const trimGain = context.createGain();
    trimGain.gain.value = knobToLevelGain(initialKnobs?.level ?? 0.78);

    // Master brickwall limiter + waveshaper ceiling guaranteeing peaks remain <= -1.0 dBFS even on gain(5)
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -2.2;
    limiter.knee.value = 1.5;
    limiter.ratio.value = 20.0;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.06;

    const brickwall = context.createWaveShaper();
    brickwall.curve = createBrickwallShaperCurve(MASTER_LIMITER_CEILING_LINEAR);
    brickwall.oversample = 'none';

    const analyser = createPostAnalyser(context);
    const splitter = context.createChannelSplitter(2);
    const leftAnalyser = createPostAnalyser(context);
    const rightAnalyser = createPostAnalyser(context);

    let recordDestination: MediaStreamAudioDestinationNode | null = null;
    try {
        if (typeof context.createMediaStreamDestination === 'function') {
            recordDestination = context.createMediaStreamDestination();
        }
    } catch {
        recordDestination = null;
    }

    registerStudioPostMasterNode(source, brickwall);
    try {
        // Disconnect only the direct path to speakers; keep studioMeter's analyser taps intact.
        source.disconnect(context.destination);
    } catch {
        // Already disconnected or running inside a test harness without direct destination edge.
    }

    source.connect(filter);
    filter.connect(trimGain);

    // Parallel zipper-free Stereo Dub Delay + deterministic Convolver Room Reverb sends.
    // Both wet returns sum into trimGain BEFORE limiter -> brickwall so peaks stay <= -1.0 dBFS.
    let delaySendGain: GainNode | null = null;
    let delayNode: DelayNode | null = null;
    let delayDamp: BiquadFilterNode | null = null;
    let delayFeedbackGain: GainNode | null = null;
    let reverbSendGain: GainNode | null = null;
    let reverbTone: BiquadFilterNode | null = null;
    let fxReturnGain: GainNode | null = null;
    const initialRoom = knobToRoomSize(initialKnobs?.room ?? 0.42);
    try {
        fxReturnGain = context.createGain();
        fxReturnGain.gain.value = 1;
        fxReturnGain.connect(trimGain);

        if (typeof context.createDelay === 'function') {
            delaySendGain = context.createGain();
            delaySendGain.gain.value = knobToDelaySend(initialKnobs?.delay ?? 0.18) * 0.72;
            delayNode = context.createDelay(1.5);
            delayNode.delayTime.value = dottedEighthDelaySec(activeTempoBpm);
            delayDamp = context.createBiquadFilter();
            delayDamp.type = 'lowpass';
            delayDamp.frequency.value = 1800 + initialRoom * 2800;
            const delayHp = context.createBiquadFilter();
            delayHp.type = 'highpass';
            delayHp.frequency.value = 150;
            delayFeedbackGain = context.createGain();
            delayFeedbackGain.gain.value = Math.min(0.68, 0.14 + initialRoom * 0.52);

            filter.connect(delaySendGain);
            delaySendGain.connect(delayHp);
            delayHp.connect(delayNode);
            delayNode.connect(delayDamp);
            delayDamp.connect(fxReturnGain);
            delayDamp.connect(delayFeedbackGain);
            delayFeedbackGain.connect(delayNode);
        }
        if (typeof context.createConvolver === 'function') {
            const impulse = createDeterministicRoomImpulse(context, 1.85);
            if (impulse) {
                reverbSendGain = context.createGain();
                const roomScale = 0.28 + initialRoom * 0.92;
                reverbSendGain.gain.value = knobToReverbSend(initialKnobs?.reverb ?? 0.24) * 0.78 * roomScale;
                const reverbHp = context.createBiquadFilter();
                reverbHp.type = 'highpass';
                reverbHp.frequency.value = 140;
                const convolver = context.createConvolver();
                convolver.buffer = impulse;
                reverbTone = context.createBiquadFilter();
                reverbTone.type = 'lowpass';
                reverbTone.frequency.value = 1200 + initialRoom * 6800;

                filter.connect(reverbSendGain);
                reverbSendGain.connect(reverbHp);
                reverbHp.connect(convolver);
                convolver.connect(reverbTone);
                reverbTone.connect(fxReturnGain);
            }
        }
    } catch {
        delaySendGain = null;
        delayNode = null;
        delayDamp = null;
        delayFeedbackGain = null;
        reverbSendGain = null;
        reverbTone = null;
        fxReturnGain = null;
    }

    trimGain.connect(limiter);
    limiter.connect(brickwall);
    brickwall.connect(context.destination);
    brickwall.connect(analyser);
    brickwall.connect(splitter);
    splitter.connect(leftAnalyser, 0);
    splitter.connect(rightAnalyser, 1);
    if (recordDestination) {
        brickwall.connect(recordDestination);
    }

    const bus: WorkstationMasterBusNodes = {
        context,
        source,
        filter,
        delaySendGain,
        delayNode,
        delayDamp,
        delayFeedbackGain,
        reverbSendGain,
        reverbTone,
        fxReturnGain,
        trimGain,
        limiter,
        analyser,
        leftAnalyser,
        rightAnalyser,
        recordDestination,
    };
    attachedBuses.set(source, bus);
    return bus;
}

/** Read the attached post-DSP analyser without creating an AudioContext. */
export function getWorkstationPostBusAnalyser(): AnalyserNode | null {
    if (typeof window === 'undefined') return null;
    const source = peekStudioMasterOutput();
    if (!source) return null;
    return attachedBuses.get(source)?.analyser ?? null;
}

/** Read the attached stereo post-DSP analysers without creating an AudioContext. */
export function getWorkstationStereoAnalysers(): readonly [AnalyserNode, AnalyserNode] | null {
    if (typeof window === 'undefined') return null;
    const source = peekStudioMasterOutput();
    if (!source) return null;
    const bus = attachedBuses.get(source);
    return bus ? [bus.leftAnalyser, bus.rightAnalyser] : null;
}

/** Zipper-free Web Audio master parameter update (LEVEL, FILTER, RESONANCE, DELAY, REVERB, ROOM). */
export function applyWorkstationBusParams(knobs: WorkstationKnobs): boolean {
    const bus = ensureWorkstationMasterBus(knobs);
    if (!bus) return false;
    const now = bus.context.currentTime;
    const timeConstant = 0.015;
    bus.filter.frequency.setTargetAtTime(knobToFilterHz(knobs.filter), now, timeConstant);
    bus.filter.Q.setTargetAtTime(knobToResonanceQ(knobs.resonance), now, timeConstant);
    bus.trimGain.gain.setTargetAtTime(knobToLevelGain(knobs.level), now, timeConstant);
    bus.fxReturnGain?.gain.setTargetAtTime(1, now, 0.02);
    const roomSize = knobToRoomSize(knobs.room);
    if (bus.delaySendGain) {
        bus.delaySendGain.gain.setTargetAtTime(knobToDelaySend(knobs.delay) * 0.72, now, 0.02);
    }
    if (bus.delayFeedbackGain) {
        bus.delayFeedbackGain.gain.setTargetAtTime(Math.min(0.68, 0.14 + roomSize * 0.52), now, 0.025);
    }
    if (bus.delayDamp) {
        bus.delayDamp.frequency.setTargetAtTime(1800 + roomSize * 2800, now, 0.025);
    }
    if (bus.reverbSendGain) {
        const roomScale = 0.28 + roomSize * 0.92;
        bus.reverbSendGain.gain.setTargetAtTime(knobToReverbSend(knobs.reverb) * 0.78 * roomScale, now, 0.025);
    }
    if (bus.reverbTone) {
        bus.reverbTone.frequency.setTargetAtTime(1200 + roomSize * 6800, now, 0.025);
    }
    return true;
}

/**
 * Sync the master dub delay time to a dotted-eighth of the current effective BPM
 * unless a momentary beat-repeat override (e.g. 1/16 Build) is currently active.
 * Never creates or resumes a cold AudioContext.
 */
export function syncWorkstationTempo(effectiveBpm: number): void {
    if (Number.isFinite(effectiveBpm) && effectiveBpm > 0) {
        activeTempoBpm = Math.max(36, Math.min(260, effectiveBpm));
    }
    if (delayTimeOverrideActive || pendingDelayRestoreTimer) return;
    if (typeof window === 'undefined') return;
    const source = peekStudioMasterOutput();
    if (!source) return;
    const bus = attachedBuses.get(source);
    if (!bus?.delayNode || bus.context.state === 'closed') return;
    bus.delayNode.delayTime.setTargetAtTime(dottedEighthDelaySec(activeTempoBpm), bus.context.currentTime, 0.025);
}

/**
 * Smoothly adjust the master dub delay time on an already-active bus (e.g. 1/16 build stutter).
 * Passing `null` restores the tempo-synced dotted-eighth delay; when `waitForEchoFade` is true,
 * waits for ringing echoes to decay before shifting `delayTime` so tails do not pitch-jump.
 * Never creates or resumes a cold AudioContext.
 */
export function setWorkstationDelayTime(seconds: number | null, options?: { waitForEchoFade?: boolean }): boolean {
    clearPendingDelayRestore();
    if (seconds === null) {
        delayTimeOverrideActive = false;
        const applyDefault = () => {
            pendingDelayRestoreTimer = null;
            if (delayTimeOverrideActive || typeof window === 'undefined') return;
            const src = peekStudioMasterOutput();
            const activeBus = src ? attachedBuses.get(src) : undefined;
            if (!activeBus?.delayNode || activeBus.context.state === 'closed') return;
            activeBus.delayNode.delayTime.setTargetAtTime(dottedEighthDelaySec(activeTempoBpm), activeBus.context.currentTime, 0.03);
        };
        if (options?.waitForEchoFade && typeof window !== 'undefined') {
            pendingDelayRestoreTimer = setTimeout(applyDefault, 620);
            return true;
        }
        applyDefault();
        return true;
    }

    delayTimeOverrideActive = true;
    if (typeof window === 'undefined') return false;
    const source = peekStudioMasterOutput();
    if (!source) return false;
    const bus = attachedBuses.get(source);
    if (!bus?.delayNode || bus.context.state === 'closed') return false;
    const target = Math.max(0.04, Math.min(1.4, seconds));
    bus.delayNode.delayTime.setTargetAtTime(target, bus.context.currentTime, 0.015);
    return true;
}

/**
 * Smoothly ramp down master delay/reverb send, feedback, and wet return tails on transport Stop
 * without creating a cold AudioContext. `applyWorkstationBusParams` restores them on Play.
 */
export function silenceWorkstationBusFx(): void {
    clearPendingDelayRestore();
    delayTimeOverrideActive = false;
    if (typeof window === 'undefined') return;
    const source = peekStudioMasterOutput();
    if (!source) return;
    const bus = attachedBuses.get(source);
    if (!bus || bus.context.state === 'closed') return;
    const now = bus.context.currentTime;
    bus.delaySendGain?.gain.setTargetAtTime(0, now, 0.02);
    bus.delayFeedbackGain?.gain.setTargetAtTime(0, now, 0.02);
    bus.reverbSendGain?.gain.setTargetAtTime(0, now, 0.02);
    bus.fxReturnGain?.gain.setTargetAtTime(0, now, 0.025);
    bus.delayNode?.delayTime.setTargetAtTime(dottedEighthDelaySec(activeTempoBpm), now, 0.02);
}

/**
 * Restore unity-gain dry passthrough (keeping the -1 dBFS brickwall limiter active)
 * when leaving Home for Studio workspaces so Home knobs never color Code/Arrange/DJ audio.
 */
export function bypassWorkstationBusForStudio(): void {
    if (typeof window === 'undefined') return;
    const source = peekStudioMasterOutput();
    if (!source) return;
    const bus = attachedBuses.get(source);
    if (!bus || bus.context.state === 'closed') return;
    const now = bus.context.currentTime;
    bus.filter.frequency.setTargetAtTime(20000, now, 0.015);
    bus.filter.Q.setTargetAtTime(0.7, now, 0.015);
    bus.trimGain.gain.setTargetAtTime(1, now, 0.015);
    silenceWorkstationBusFx();
}

/**
 * Low-latency per-orbit Superdough gain muting/soloing for all 5 stem pads.
 * When `atAudioTime` is provided in the future, schedules the transition sample-accurately
 * on the Web Audio clock so main-thread UI pauses never delay a 1-bar quantized mute.
 */
export function applyWorkstationStemMutes(
    stemMuted: WorkstationStemFlags,
    stemSolo: WorkstationStemFlags,
    stemGain: WorkstationStemGain = DEFAULT_STEM_GAIN,
    create = false,
    atAudioTime?: number,
): boolean {
    if (typeof window === 'undefined') return false;
    const hasSolo = WORKSTATION_STEMS.some(stem => stemSolo[stem]);
    const ensureOutput = Reflect.get(superdough, 'ensureWorkstationOrbitOutput') as
        ((orbit: number) => GainNode | null) | undefined;
    let touched = false;
    for (const stem of WORKSTATION_STEMS) {
        const orbitGain = getStudioStemOutput(stem)
            ?? (create ? ensureOutput?.(STUDIO_ORBITS[stem]) : null);
        if (!orbitGain || orbitGain.context.state === 'closed') continue;
        const audible = !stemMuted[stem] && (!hasSolo || stemSolo[stem]);
        const now = orbitGain.context.currentTime;
        const gain = audible ? stemGain[stem] : 0;
        if (typeof atAudioTime === 'number' && Number.isFinite(atAudioTime) && atAudioTime > now + 0.005) {
            orbitGain.gain.cancelScheduledValues(atAudioTime);
            orbitGain.gain.setTargetAtTime(gain, atAudioTime, 0.008);
        } else {
            orbitGain.gain.cancelScheduledValues(now);
            if (create) orbitGain.gain.setValueAtTime(gain, now);
            else orbitGain.gain.setTargetAtTime(gain, now, 0.012);
        }
        touched = true;
    }
    return touched;
}

const fftScratch = new Uint8Array(1024);

/** Compute 16 real logarithmic frequency bins (0..1) from the live post-DSP analyser. */
export function readWorkstation16BandSpectrum(out?: Float32Array): Float32Array {
    const target = out && out.length === 16 ? out : new Float32Array(16);
    const analyser = getWorkstationPostBusAnalyser();
    if (!analyser || analyser.context.state !== 'running') {
        target.fill(0);
        return target;
    }
    const binCount = Math.min(fftScratch.length, analyser.frequencyBinCount);
    analyser.getByteFrequencyData(fftScratch.subarray(0, binCount));
    const binHz = analyser.context.sampleRate / (analyser.frequencyBinCount * 2);

    for (let i = 0; i < SPECTRUM_16_BANDS_HZ.length; i++) {
        const hz = SPECTRUM_16_BANDS_HZ[i];
        const low = Math.max(1, Math.min(binCount - 1, Math.round((hz * 0.84) / binHz)));
        const high = Math.max(low + 1, Math.min(binCount, Math.round((hz * 1.19) / binHz)));
        let sum = 0;
        for (let b = low; b < high; b++) sum += fftScratch[b];
        target[i] = Math.min(1, sum / ((high - low) * 215));
    }
    return target;
}

function isSilentStem(code: string | undefined): boolean {
    if (!code) return true;
    const trimmed = code.trim();
    return !trimmed || trimmed === 'silence' || trimmed === 's("~")';
}

function appendGlobalFxTail(expr: string, knobs: WorkstationKnobs, pitchRatio: number, useBusFxSends = false): string {
    const chains: string[] = [];
    if (!useBusFxSends) {
        const delayMix = knobToDelaySend(knobs.delay);
        const reverbMix = knobToReverbSend(knobs.reverb);
        const roomSize = knobToRoomSize(knobs.room);

        if (delayMix >= 0.02) {
            chains.push(`.delay(${delayMix.toFixed(2)}).delaytime(0.25).delayfeedback(0.32)`);
        }
        if (reverbMix >= 0.02) {
            chains.push(`.room(${reverbMix.toFixed(2)}).size(${roomSize.toFixed(2)})`);
        }
    }
    if (Math.abs(pitchRatio) >= 0.005) {
        chains.push(`.speed(${(1 + pitchRatio).toFixed(3)})`);
    }
    if (chains.length === 0) return expr;
    return `(${expr})${chains.join('')}`;
}

/**
 * Compile either the active 5-stem track map (with per-stem Superdough orbits 11..15)
 * or direct custom OLED Strudel code into a sandbox-checked playable expression with
 * real DELAY, REVERB, ROOM, and PITCH macro chains.
 */
export function buildWorkstationPlaybackCode(params: {
    code: string;
    customCode?: string;
    tracks: WorkstationStemPatterns;
    useTracks: boolean;
    knobs: WorkstationKnobs;
    pitchRatio: number;
    stemMuted: WorkstationStemFlags;
    stemSolo: WorkstationStemFlags;
    useBusFxSends?: boolean;
}): { ok: true; code: string } | { ok: false; error: string } {
    const { code, tracks, useTracks, knobs, pitchRatio, useBusFxSends = false } = params;
    if (useTracks) {
        const layers: string[] = [];
        if (params.customCode && !isSilentStem(params.customCode)) {
            const guard = checkWorkstationCodeSandbox(params.customCode);
            if (!guard.ok) return guard;
            layers.push(params.customCode.trim().replace(/;+$/, ''));
        }
        for (const stem of WORKSTATION_STEMS) {
            const raw = tracks[stem];
            if (isSilentStem(raw)) continue;
            const guard = checkWorkstationCodeSandbox(raw);
            if (!guard.ok) return guard;
            const orbit = STUDIO_ORBITS[stem];
            const clean = raw.trim().replace(/^expr:\s*/, '').replace(/;+$/, '');
            layers.push(`(${clean}).orbit(${orbit})`);
        }
        if (layers.length === 0) {
            return { ok: true, code: 'silence' };
        }
        const stacked = layers.length === 1 ? layers[0] : `stack(\n  ${layers.join(',\n  ')}\n)`;
        return { ok: true, code: appendGlobalFxTail(stacked, knobs, pitchRatio, useBusFxSends) };
    }

    const guard = checkWorkstationCodeSandbox(code);
    if (!guard.ok) return guard;
    const clean = code.trim().replace(/^expr:\s*/, '').replace(/;+$/, '');
    return { ok: true, code: appendGlobalFxTail(clean, knobs, pitchRatio, useBusFxSends) };
}

// ---------------------------------------------------------------------------
// Live Master Audio Recording (MediaStreamAudioDestinationNode + MediaRecorder)
// ---------------------------------------------------------------------------

interface ActiveRecordingSession {
    recorder: MediaRecorder;
    chunks: Blob[];
    mimeType: string;
    stopPromise: Promise<string | null>;
}

let activeRecording: ActiveRecordingSession | null = null;

function selectRecorderMimeType(): string {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    for (const candidate of candidates) {
        if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(candidate)) {
            return candidate;
        }
    }
    return '';
}

export function isWorkstationRecording(): boolean {
    return activeRecording !== null && activeRecording.recorder.state === 'recording';
}

export function startWorkstationRecording(knobs?: WorkstationKnobs): boolean {
    if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false;
    if (activeRecording && activeRecording.recorder.state === 'recording') return true;

    const bus = ensureWorkstationMasterBus(knobs);
    if (!bus?.recordDestination) return false;

    const mimeType = selectRecorderMimeType();
    const recorder = mimeType
        ? new MediaRecorder(bus.recordDestination.stream, { mimeType })
        : new MediaRecorder(bus.recordDestination.stream);

    const chunks: Blob[] = [];
    recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
    };

    const stopPromise = new Promise<string | null>((resolve) => {
        recorder.onstop = () => {
            activeRecording = null;
            if (chunks.length === 0) {
                resolve(null);
                return;
            }
            const blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
            resolve(URL.createObjectURL(blob));
        };
        recorder.onerror = () => {
            activeRecording = null;
            resolve(null);
        };
    });

    recorder.start(250);
    activeRecording = { recorder, chunks, mimeType, stopPromise };
    return true;
}

export async function stopWorkstationRecording(): Promise<string | null> {
    if (!activeRecording) return null;
    const session = activeRecording;
    if (session.recorder.state !== 'inactive') {
        try {
            session.recorder.stop();
        } catch {
            activeRecording = null;
            return null;
        }
    }
    return session.stopPromise;
}

export function getStemOrbitId(stem: InstrumentType): number {
    return STUDIO_ORBITS[stem];
}

import bundledDemos from './demo-tracks.json';
import { getDjDownload, type DjDownloadEntry } from './downloadCatalog';
import type { DjFileOrigin } from './media';
import { TRACK_LIBRARY } from './patternLibrary';

export const DJ_MIX_MAX_SECONDS = 120;
export const DJ_MIX_MAX_PCM_BYTES = 24 * 1024 * 1024;
/** DJ4.49: streaming chunked capture supports 20-minute sets without holding the WAV in memory. */
export const DJ_CHUNKED_MAX_SECONDS = 1200;
export const DJ_CHUNK_MIN_STREAM_SECONDS = 901;
const FRAME_BYTES = 4; // interleaved stereo 16-bit little-endian PCM
const MAX_MARKS = 2048;
export const DJ_MIX_CUE_TYPES = [
    'play',
    'pause',
    'crossfade',
    'cue',
    'loop',
    'sync',
    'play_requested',
    'play_scheduled',
    'source_started',
    'master_signal',
    'muted_signal',
    'play_failed',
    'transition_scheduled',
    'transition_started',
    'transition_completed',
    'transition_cancelled',
    'transition_recovery',
    'pad',
    'eq',
    'fx',
    'deck_hot_swap',
] as const;
const cueTypes = DJ_MIX_CUE_TYPES;
const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/';
const unknownCatalogCredit = 'The selected catalog credit is unavailable. Reimport the file with a current catalog credit or without a catalog credit.';

type Deck = 'A' | 'B';
export type DjMixCueOutcome = 'ok' | 'delayed' | 'muted' | 'failed';
export type DjRecordingAsset = { id: string; title: string; origin: DjFileOrigin | { kind: 'studio-pattern' }; deck?: Deck };
export type DjMixCueEvent = {
    type: typeof cueTypes[number];
    deck?: Deck;
    assetId?: string;
    value?: number;
    trackOffsetSeconds?: number;
    scheduledOffsetSeconds?: number;
    delayMs?: number;
    peakDbfs?: number;
    outcome?: DjMixCueOutcome;
    style?: string;
    bars?: number;
    control?: string;
    padMode?: string;
    padIndex?: number;
    label?: string;
    reason?: string;
    recovery?: 'hold' | 'restore';
};
export type DjMixCueMark = DjMixCueEvent & {
    eventId?: string;
    offsetSeconds: number;
};
type RecordingAssetCredit = {
    id: string;
    title: string;
    deck?: Deck;
    source: 'cc0-demo' | 'local' | 'studio-pattern';
    catalogId?: string;
    artist?: string;
    sourcePage?: string;
    license?: DjDownloadEntry['license'];
    licenseUrl?: string;
    changes?: string;
    permission?: 'user-confirmed-record-export';
};
export type DjMixCueSheet = {
    version: 1;
    sampleRate: number;
    frames: number;
    durationSeconds: number;
    stopReason: 'user' | 'limit';
    assets: RecordingAssetCredit[];
    marks: DjMixCueMark[];
    /** DJ4.49: present on streamed >15 min captures. */
    chunkCount?: number;
    streamed?: boolean;
};
export type DjMixExport = { wav: ArrayBuffer; cueSheet: DjMixCueSheet };
/** DJ4.49: linear PCM byte sink; each chunk is 8192 stereo 16-bit frames (64 KiB). */
export type DjChunkSink = {
    write(chunk: ArrayBuffer, index: number, frames: number): void | Promise<void>;
    complete?(meta: { chunks: number; frames: number; durationSeconds: number }): void | Promise<void>;
};
type DjMixState = 'recording' | 'stopping' | 'done' | 'cancelled' | 'failed';
export type DjMixRecorder = {
    readonly state: DjMixState;
    /** Same clock as transition scheduling; the first captured frame is known at completion. */
    readonly audioStartTime: number;
    readonly maxDurationSeconds: number;
    readonly finished: Promise<DjMixExport>;
    mark: (event: DjMixCueEvent, atAudioTime?: number) => void;
    stop: () => Promise<DjMixExport>;
    cancel: () => void;
};
type DjMixRecordingOptions = {
    source: AudioNode;
    assets: readonly DjRecordingAsset[];
    confirmLocalRecordExport: boolean;
    maxSeconds?: number;
    signal?: AbortSignal;
    /** DJ4.49: when provided, PCM chunks are streamed out instead of buffered into one ArrayBuffer. */
    chunkSink?: DjChunkSink;
};

export function getDjRecordingBlocker(assets: readonly DjRecordingAsset[], confirmLocalRecordExport: boolean) {
    if (assets.length < 1 || assets.length > 2) return 'Choose one or two authorized decks to record.';
    for (const asset of assets) {
        if (asset.origin?.kind === 'cc0-demo') {
            const origin = asset.origin;
            if (bundledDemos.some((demo) =>
                demo.id === asset.id && demo.title === asset.title && demo.artist === origin.artist &&
                demo.sourcePage === origin.sourcePage && demo.license === origin.license
            )) continue;
        } else if (asset.origin?.kind === 'studio-pattern') {
            if (TRACK_LIBRARY.some(({ name }, index) => asset.id === `synth_${index}` && asset.title === name)) continue;
        } else if (asset.origin?.kind === 'local' && asset.origin.permission === 'user-confirmed-mix') {
            if (confirmLocalRecordExport !== true) {
                return 'Confirm that you have permission to record and export mixes using these local files.';
            }
            const { catalogId } = asset.origin;
            if (catalogId !== undefined && (typeof catalogId !== 'string' || !getDjDownload(catalogId))) return unknownCatalogCredit;
            continue;
        }
        return 'Only built-in DJ patterns, included CC0 demos and explicitly authorized local recordings can be exported.';
    }
    return null;
}

function credits(assets: readonly DjRecordingAsset[]): RecordingAssetCredit[] {
    return assets.map(({ id, title, deck, origin }) => {
        const base = { id: id.slice(0, 120), title: title.slice(0, 160), ...(deck ? { deck } : {}) };
        if (origin.kind === 'cc0-demo') {
            return {
                ...base, source: 'cc0-demo', artist: origin.artist, sourcePage: origin.sourcePage,
                license: origin.license, licenseUrl: cc0Url,
            };
        }
        if (origin.kind === 'studio-pattern') return { ...base, source: 'studio-pattern', artist: 'StrudelAI Studio' };
        const local = { ...base, source: 'local', permission: 'user-confirmed-record-export' } as const;
        if (origin.catalogId === undefined) return local;
        const entry = getDjDownload(origin.catalogId);
        if (!entry) throw new Error(unknownCatalogCredit);
        return {
            ...local, catalogId: entry.id, title: entry.title, artist: entry.artist,
            sourcePage: entry.sourcePage, license: entry.license, licenseUrl: entry.licenseUrl,
            changes: 'Recorded as part of a DJ mix; timing, levels, or effects may differ from the original.',
        };
    });
}

export function djMixFrameLimit(
    sampleRate: number,
    requestedSeconds = DJ_MIX_MAX_SECONDS,
    maxSeconds = DJ_MIX_MAX_SECONDS,
    maxBytes = DJ_MIX_MAX_PCM_BYTES,
) {
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
        throw new Error('This audio sample rate is not supported for DJ recording.');
    }
    if (!Number.isFinite(requestedSeconds) || requestedSeconds < 0.25 || requestedSeconds > maxSeconds) {
        throw new Error(`Choose a DJ recording limit from 0.25 to ${maxSeconds} seconds.`);
    }
    return Math.min(Math.floor(requestedSeconds * sampleRate), maxBytes / FRAME_BYTES);
}

/** PCM is produced by the audio thread in WAV byte order. No extra float copies. */
export function djMixPcmToWav(chunks: readonly ArrayBuffer[], frames: number, sampleRate: number): ArrayBuffer {
    const pcmBytes = frames * FRAME_BYTES;
    if (!Number.isInteger(frames) || frames <= 0 || frames > djMixFrameLimit(sampleRate) ||
        chunks.reduce((bytes, chunk) => bytes + chunk.byteLength, 0) !== pcmBytes) {
        throw new Error('The DJ recording is empty, incomplete or exceeds the mix limit.');
    }
    const wav = new ArrayBuffer(44 + pcmBytes);
    const header = new DataView(wav);
    const tag = (at: number, value: string) => {
        for (let i = 0; i < value.length; i++) header.setUint8(at + i, value.charCodeAt(i));
    };
    tag(0, 'RIFF');
    header.setUint32(4, wav.byteLength - 8, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 2, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * FRAME_BYTES, true);
    header.setUint16(32, FRAME_BYTES, true);
    header.setUint16(34, 16, true);
    tag(36, 'data');
    header.setUint32(40, pcmBytes, true);
    const bytes = new Uint8Array(wav);
    let offset = 44;
    for (const chunk of chunks) {
        bytes.set(new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
    }
    return wav;
}

const loadedWorklets = new WeakMap<AudioContext, Promise<void>>();
function loadDjWorklet(context: AudioContext) {
    const existing = loadedWorklets.get(context);
    if (existing) return existing;
    const loaded = context.audioWorklet.addModule('/worklets/dj-mix-recording.js').catch((error: unknown) => {
        loadedWorklets.delete(context);
        throw error;
    });
    loadedWorklets.set(context, loaded);
    return loaded;
}

function cancelledError() { return new DOMException('DJ recording was cancelled.', 'AbortError'); }

async function loadUntilAbort(context: AudioContext, signal?: AbortSignal) {
    if (signal?.aborted) throw cancelledError();
    const loading = loadDjWorklet(context);
    if (!signal) return loading;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(cancelledError());
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        await Promise.race([loading, aborted]);
    } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
    }
}

type WorkletMessage =
    | { type: 'start'; frame: number }
    | { type: 'pcm'; buffer: ArrayBuffer; frames: number }
    | { type: 'done'; frames: number; reason: 'user' | 'limit' };

/**
 * Capture only the decoded-file mixer output supplied by the DJ. The tap's own
 * output is silent; it cannot add audio to the master or capture a device/iframe.
 */
export async function startDjMixRecording({
    source, assets, confirmLocalRecordExport, maxSeconds, signal, chunkSink,
}: DjMixRecordingOptions): Promise<DjMixRecorder> {
    const blocker = getDjRecordingBlocker(assets, confirmLocalRecordExport);
    if (blocker) throw new Error(blocker);
    const assetCredits = credits(assets);
    const context = source.context as AudioContext;
    if (!context.audioWorklet || typeof AudioWorkletNode !== 'function' || context.state !== 'running') {
        throw new Error('Start the DJ audio engine in a browser that supports audio recording.');
    }
    const { sampleRate } = context;
    const limitFrames = chunkSink
        ? djMixFrameLimit(sampleRate, maxSeconds ?? DJ_CHUNKED_MAX_SECONDS, DJ_CHUNKED_MAX_SECONDS, Number.MAX_SAFE_INTEGER)
        : djMixFrameLimit(sampleRate, maxSeconds);
    await loadUntilAbort(context, signal);
    if (signal?.aborted) throw cancelledError();
    if (context.state !== 'running') throw new Error('The DJ audio engine stopped before recording started.');
    const requestedFrame = Math.round((context.currentTime + 0.05) * sampleRate);
    const sink = context.createGain();
    sink.gain.value = 0;
    const node = new AudioWorkletNode(context, 'aether-dj-mix-recording', {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit',
        outputChannelCount: [1], processorOptions: { startFrame: requestedFrame, limitFrames },
    });

    const chunks: ArrayBuffer[] = [];
    const marks: (DjMixCueEvent & { frame: number; scheduledAudioTime?: number })[] = [];
    const pendingWrites: Promise<void>[] = [];
    let chunkCount = 0;
    let frames = 0;
    let firstFrame: number | undefined;
    let state: DjMixState = 'recording';
    let stopTimeout: ReturnType<typeof setTimeout> | undefined;
    let resolve!: (value: DjMixExport) => void;
    let reject!: (error: Error) => void;
    const finished = new Promise<DjMixExport>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
    // Consumers can subscribe to automatic completion or await only stop().
    // Failures must not become unhandled promise rejections when cancelling.
    void finished.catch(() => {});
    const active = () => state === 'recording' || state === 'stopping';
    const cancel = () => fail(cancelledError(), 'cancelled');
    const onContextState = () => {
        if (context.state !== 'running') fail(new Error('DJ audio stopped, so the incomplete recording was discarded.'));
    };
    const timeout = setTimeout(() => fail(new Error('DJ audio recording timed out.')), 6000 + Math.ceil(limitFrames / sampleRate * 1000));
    function cleanup() {
        clearTimeout(timeout);
        clearTimeout(stopTimeout);
        signal?.removeEventListener('abort', cancel);
        context.removeEventListener('statechange', onContextState);
        node.onprocessorerror = null;
        node.port.onmessage = null;
        for (const dispose of [() => source.disconnect(node), () => node.disconnect(), () => sink.disconnect(), () => node.port.close()]) {
            try { dispose(); } catch { /* Already disconnected or the context closed. */ }
        }
        chunks.length = 0;
        marks.length = 0;
        pendingWrites.length = 0;
    }
    function fail(error: Error, terminalState: 'failed' | 'cancelled' = 'failed') {
        if (!active()) return;
        state = terminalState;
        cleanup();
        reject(error);
    }
    async function finish(message: Extract<WorkletMessage, { type: 'done' }>) {
        if (firstFrame === undefined || frames !== message.frames || frames === 0) {
            return fail(new Error('No complete DJ audio was captured.'));
        }
        const start = firstFrame;
        try {
            await Promise.all(pendingWrites);
            if (chunkSink) await chunkSink.complete?.({ chunks: chunkCount, frames, durationSeconds: frames / sampleRate });
            const wav = chunkSink ? new ArrayBuffer(0) : djMixPcmToWav(chunks, frames, sampleRate);
            const cueSheet: DjMixCueSheet = {
                version: 1, sampleRate, frames, durationSeconds: frames / sampleRate,
                stopReason: message.reason, assets: assetCredits,
                marks: marks.filter(({ frame }) => frame <= start + frames).map(({ frame, scheduledAudioTime, ...event }, index) => ({
                    eventId: `ev-${String(index + 1).padStart(4, '0')}`,
                    ...event,
                    ...(scheduledAudioTime !== undefined ? { scheduledOffsetSeconds: Math.max(0, (Math.round(scheduledAudioTime * sampleRate) - start) / sampleRate) } : {}),
                    offsetSeconds: Math.max(0, frame - start) / sampleRate,
                })),
                ...(chunkSink ? { chunkCount, streamed: true } : {}),
            };
            state = 'done';
            cleanup();
            resolve({ wav, cueSheet });
        } catch {
            fail(new Error('The DJ recording could not be encoded as WAV.'));
        }
    }

    node.onprocessorerror = () => fail(new Error('The DJ audio capture stopped unexpectedly.'));
    node.port.onmessage = ({ data }: MessageEvent<WorkletMessage>) => {
        if (!active()) return;
        if (data?.type === 'start' && firstFrame === undefined && Number.isSafeInteger(data.frame) && data.frame >= requestedFrame) {
            firstFrame = data.frame;
        } else if (data?.type === 'pcm' && firstFrame !== undefined && data.buffer instanceof ArrayBuffer &&
            Number.isInteger(data.frames) && data.frames > 0 && frames + data.frames <= limitFrames &&
            data.buffer.byteLength === data.frames * FRAME_BYTES) {
            if (chunkSink) {
                const index = chunkCount++;
                try {
                    const written = chunkSink.write(data.buffer, index, data.frames);
                    if (written && typeof (written as Promise<void>).then === 'function') {
                        pendingWrites.push(Promise.resolve(written).catch(() => fail(new Error('The DJ recording chunk could not be stored.'))));
                    }
                } catch {
                    return fail(new Error('The DJ recording chunk could not be stored.'));
                }
            } else {
                chunks.push(data.buffer);
            }
            frames += data.frames;
        } else if (data?.type === 'done' && (data.reason === 'user' || data.reason === 'limit')) {
            void finish(data);
        } else {
            fail(new Error('The DJ recording returned an invalid audio block.'));
        }
    };
    signal?.addEventListener('abort', cancel, { once: true });
    context.addEventListener('statechange', onContextState);
    try {
        source.connect(node);
        node.connect(sink);
        sink.connect(context.destination);
    } catch {
        const error = new Error('The DJ master could not be connected to the recorder.');
        fail(error);
        throw error;
    }

    return {
        get state() { return state; },
        get audioStartTime() { return (firstFrame ?? requestedFrame) / sampleRate; },
        maxDurationSeconds: limitFrames / sampleRate,
        finished,
        mark(event, atAudioTime) {
            if (state !== 'recording' || marks.length >= MAX_MARKS || !cueTypes.includes(event.type)) return;
            if (event.deck !== undefined && event.deck !== 'A' && event.deck !== 'B') return;
            if (event.assetId !== undefined && !assetCredits.some(({ id }) => id === event.assetId)) return;
            const audioTime = typeof atAudioTime === 'number' && Number.isFinite(atAudioTime) && atAudioTime >= 0
                ? atAudioTime
                : context.currentTime;
            const frame = Math.round(audioTime * sampleRate);
            const cue: DjMixCueEvent & { frame: number; scheduledAudioTime?: number } = { type: event.type, frame };
            const cleanText = (val: unknown, maxLen: number) =>
                typeof val === 'string' && val.trim() ? val.trim().slice(0, maxLen) : undefined;
            if (event.deck !== undefined) cue.deck = event.deck;
            if (event.assetId !== undefined) cue.assetId = event.assetId;
            if (event.value !== undefined && Number.isFinite(event.value)) cue.value = event.value;
            if (event.trackOffsetSeconds !== undefined && Number.isFinite(event.trackOffsetSeconds) && event.trackOffsetSeconds >= 0) {
                cue.trackOffsetSeconds = event.trackOffsetSeconds;
            }
            if (event.scheduledOffsetSeconds !== undefined && Number.isFinite(event.scheduledOffsetSeconds) && event.scheduledOffsetSeconds >= 0) {
                cue.scheduledOffsetSeconds = event.scheduledOffsetSeconds;
            }
            if (event.delayMs !== undefined && Number.isFinite(event.delayMs)) {
                cue.delayMs = Math.round(event.delayMs);
            }
            if (event.peakDbfs !== undefined && Number.isFinite(event.peakDbfs)) {
                cue.peakDbfs = Math.round(event.peakDbfs * 10) / 10;
            }
            if (event.outcome === 'ok' || event.outcome === 'delayed' || event.outcome === 'muted' || event.outcome === 'failed') {
                cue.outcome = event.outcome;
            }
            const style = cleanText(event.style, 40);
            if (style) cue.style = style;
            if (event.bars !== undefined && Number.isInteger(event.bars) && event.bars > 0 && event.bars <= 64) {
                cue.bars = event.bars;
            }
            const control = cleanText(event.control, 40);
            if (control) cue.control = control;
            const padMode = cleanText(event.padMode, 24);
            if (padMode) cue.padMode = padMode;
            if (event.padIndex !== undefined && Number.isInteger(event.padIndex) && event.padIndex >= 0 && event.padIndex <= 15) {
                cue.padIndex = event.padIndex;
            }
            const label = cleanText(event.label, 64);
            if (label) cue.label = label;
            const reason = cleanText(event.reason, 180);
            if (reason) cue.reason = reason;
            if (event.recovery === 'hold' || event.recovery === 'restore') {
                cue.recovery = event.recovery;
            }
            const previous = marks.at(-1);
            // Keep an exact endpoint even when the prior ramp sample is close.
            // It tells the exported cue sheet which deck finally held the master.
            const reachedEndpoint = (cue.value === -1 || cue.value === 1) && previous?.value !== cue.value;
            if (previous?.type === 'crossfade' && cue.type === 'crossfade' && !reachedEndpoint &&
                cue.frame - previous.frame < sampleRate / 20 && Math.abs((cue.value ?? 0) - (previous.value ?? 0)) < 0.03) return;
            marks.push(cue);
        },
        stop() {
            if (state === 'recording') {
                state = 'stopping';
                stopTimeout = setTimeout(() => fail(new Error('The DJ recorder did not finish saving audio.')), 3000);
                try { node.port.postMessage({ type: 'stop' }); }
                catch { fail(new Error('The DJ recorder could not stop cleanly.')); }
            }
            return finished;
        },
        cancel,
    };
}

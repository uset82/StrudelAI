import { encodeStereoWav } from '@/lib/arrangement/arrangementExport';
import { DJ_CHUNKED_MAX_SECONDS } from '@/lib/dj/mixRecording';
import type { InstrumentType } from '@/types/sonic';

export const SHOWCASE_CHUNKED_MAX_SECONDS = DJ_CHUNKED_MAX_SECONDS;

/**
 * Lossless 48 kHz Stereo PCM WAV tap + synchronized 30 fps Visualizer & Hardware HUD Video+Audio recorder.
 *
 * Zero cold-load invariant: nothing here allocates an AudioContext, Worker, AudioWorklet, or Canvas
 * until `startStereoWavCapture` / `startShowcaseVideoCapture` is explicitly called inside a user-unlocked recording.
 */

const WORKLET_NAME = 'strudel-master-stereo-pcm-tap';
const registeredContexts = new WeakMap<AudioContext, Promise<void>>();

const WORKLET_SOURCE = `
class StrudelMasterStereoPcmTap extends AudioWorkletProcessor {
    constructor() {
        super();
        this.active = true;
        this.chunkSize = 4096;
        this.left = new Float32Array(this.chunkSize);
        this.right = new Float32Array(this.chunkSize);
        this.offset = 0;
        this.port.onmessage = (ev) => {
            if (ev.data && ev.data.cmd === 'flush') {
                if (this.offset > 0) {
                    const l = this.left.slice(0, this.offset);
                    const r = this.right.slice(0, this.offset);
                    this.port.postMessage({ type: 'chunk', l, r }, [l.buffer, r.buffer]);
                    this.offset = 0;
                }
                this.active = false;
                this.port.postMessage({ type: 'flushed' });
            }
        };
    }
    process(inputs) {
        if (!this.active) return false;
        const input = inputs[0];
        if (!input || input.length === 0 || !input[0]) return true;
        const chL = input[0];
        const chR = input[1] || chL;
        for (let i = 0; i < chL.length; i++) {
            this.left[this.offset] = chL[i];
            this.right[this.offset] = chR[i];
            this.offset++;
            if (this.offset >= this.chunkSize) {
                const l = this.left;
                const r = this.right;
                this.port.postMessage({ type: 'chunk', l, r }, [l.buffer, r.buffer]);
                this.left = new Float32Array(this.chunkSize);
                this.right = new Float32Array(this.chunkSize);
                this.offset = 0;
            }
        }
        return true;
    }
}
registerProcessor('${WORKLET_NAME}', StrudelMasterStereoPcmTap);
`;

function ensureMasterPcmWorklet(ctx: AudioContext): Promise<void> {
    let pending = registeredContexts.get(ctx);
    if (!pending) {
        const blobUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
        pending = ctx.audioWorklet.addModule(blobUrl).finally(() => {
            URL.revokeObjectURL(blobUrl);
        });
        registeredContexts.set(ctx, pending);
    }
    return pending;
}

export interface StereoWavCaptureHandle {
    stop(): Promise<{ blob: Blob; durationSec: number } | null>;
}

/**
 * Attaches a zero-output stereo PCM tap to `sourceNode` and encodes an uncompressed 16-bit stereo RIFF WAV on stop.
 */
export async function startStereoWavCapture(sourceNode: AudioNode): Promise<StereoWavCaptureHandle | null> {
    const ctx = sourceNode.context;
    if (!(ctx instanceof AudioContext) || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
        return null;
    }
    try {
        await ensureMasterPcmWorklet(ctx);
    } catch {
        return null;
    }

    const leftChunks: Float32Array[] = [];
    const rightChunks: Float32Array[] = [];
    let totalFrames = 0;
    let stopped = false;
    let resolveFlushed: (() => void) | null = null;

    const node = new AudioWorkletNode(ctx, WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 2,
        channelCountMode: 'explicit',
    });

    node.port.onmessage = (ev: MessageEvent<{ type?: string; l?: Float32Array; r?: Float32Array }>) => {
        const msg = ev.data;
        if (msg?.type === 'chunk' && msg.l && msg.r) {
            leftChunks.push(msg.l);
            rightChunks.push(msg.r);
            totalFrames += msg.l.length;
        } else if (msg?.type === 'flushed') {
            resolveFlushed?.();
        }
    };

    sourceNode.connect(node);

    return {
        async stop() {
            if (stopped) return null;
            stopped = true;
            await new Promise<void>((resolve) => {
                resolveFlushed = resolve;
                const timer = globalThis.setTimeout(resolve, 140);
                const orig = resolveFlushed;
                resolveFlushed = () => {
                    globalThis.clearTimeout(timer);
                    orig();
                };
                try {
                    node.port.postMessage({ cmd: 'flush' });
                } catch {
                    globalThis.clearTimeout(timer);
                    resolve();
                }
            });
            try {
                sourceNode.disconnect(node);
            } catch { /* already disconnected */ }
            node.disconnect();

            if (totalFrames === 0) return null;
            const fullLeft = new Float32Array(totalFrames);
            const fullRight = new Float32Array(totalFrames);
            let offset = 0;
            for (let i = 0; i < leftChunks.length; i++) {
                fullLeft.set(leftChunks[i], offset);
                fullRight.set(rightChunks[i], offset);
                offset += leftChunks[i].length;
            }
            const wavBytes = encodeStereoWav(fullLeft, fullRight, ctx.sampleRate);
            const copy = new Uint8Array(wavBytes.byteLength);
            copy.set(wavBytes);
            return {
                blob: new Blob([copy.buffer], { type: 'audio/wav' }),
                durationSec: Math.round((totalFrames / ctx.sampleRate) * 100) / 100,
            };
        },
    };
}

export interface ShowcaseHudSnapshot {
    projectName: string;
    bar: number;
    endBar: number;
    phrase: number;
    bpm: number;
    musicalKey: string;
    section: string;
    nextCueLabel: string | null;
    elapsedSeconds: number;
    masterPeakDbfs: number | null;
    stemLevels: Partial<Record<InstrumentType, number>>;
}

export interface ShowcaseVideoCaptureHandle {
    readonly mimeType: string;
    readonly extension: 'mp4' | 'webm';
    stop(): Promise<Blob | null>;
}

// Strict StrudelAI Forest-Olive / Subsoil / CNC Brass / Chlorophyll palette (ZERO cold blue!)
const PALETTE = {
    subsoil: '#0c130f',
    loam: '#101814',
    canopy: '#18231d',
    moss: '#1d2922',
    lichen: '#223029',
    bone: '#eef2eb',
    sage: '#b9c8ba',
    muted: '#8fa293',
    brass: '#e6a652',
    amber: '#f6b765',
    brassDeep: '#6b4a1f',
    chlorophyll: '#7ee058',
    sprout: '#aee078',
    chlorophyllDeep: '#4f9a32',
    rust: '#f29789',
} as const;

export function pickShowcaseVideoMimeType(): { mimeType: string; extension: 'mp4' | 'webm' } | null {
    if (typeof MediaRecorder === 'undefined') return null;
    const candidates: ReadonlyArray<{ mimeType: string; extension: 'mp4' | 'webm' }> = [
        { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
        { mimeType: 'video/mp4', extension: 'mp4' },
        { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
        { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
        { mimeType: 'video/webm', extension: 'webm' },
    ];
    for (const candidate of candidates) {
        if (MediaRecorder.isTypeSupported(candidate.mimeType)) return candidate;
    }
    return null;
}

function formatClock(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Starts a synchronized 1280x720 @ 30fps Showcase Video + Stereo Web Audio recorder.
 * Composites the live `#studio=code` visualizer canvas (3D Tree / Spectrum / Oscilloscope) plus
 * a live analyser spectrum/waveform and hardware console telemetry HUD directly with `audioStream`.
 */
export function startShowcaseVideoCapture({
    analyser,
    audioStream,
    readHud,
    chunkMs,
    maxSeconds,
    onChunk,
}: {
    analyser: AnalyserNode;
    audioStream: MediaStream;
    readHud: () => ShowcaseHudSnapshot;
    /** DJ4.49: timeslice in ms; defaults to 250 ms. */
    chunkMs?: number;
    /** DJ4.49: hard cap for streamed captures; defaults to 1200 s (20 min). */
    maxSeconds?: number;
    /** DJ4.49: stream each MediaRecorder timeslice out instead of accumulating in memory. */
    onChunk?: (chunk: Blob, index: number) => void | Promise<void>;
}): ShowcaseVideoCaptureHandle | null {
    if (typeof document === 'undefined') return null;
    const chosen = pickShowcaseVideoMimeType();
    if (!chosen) return null;

    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    if (typeof canvas.captureStream !== 'function') return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const freqBins = new Uint8Array(analyser.frequencyBinCount);
    const waveBins = new Uint8Array(analyser.fftSize);
    const stemsOrder: readonly InstrumentType[] = ['drums', 'bass', 'melody', 'voice', 'fx'];

    const drawFrame = () => {
        const hud = readHud();
        analyser.getByteFrequencyData(freqBins);
        analyser.getByteTimeDomainData(waveBins);

        // 1. Matte forest-anodized chassis & subsoil stage
        ctx.fillStyle = PALETTE.loam;
        ctx.fillRect(0, 0, 1280, 720);

        // Top hardware bar
        ctx.fillStyle = PALETTE.subsoil;
        ctx.fillRect(0, 0, 1280, 68);
        ctx.fillStyle = PALETTE.lichen;
        ctx.fillRect(0, 68, 1280, 1);

        // Brand & Live REC indicator
        ctx.fillStyle = PALETTE.brass;
        ctx.font = '700 20px system-ui, -apple-system, sans-serif';
        ctx.fillText('StrudelAI', 28, 41);

        ctx.fillStyle = PALETTE.sage;
        ctx.font = '500 15px system-ui, -apple-system, sans-serif';
        ctx.fillText(hud.projectName || 'Live Performance', 138, 40);

        // REC Pill
        ctx.fillStyle = PALETTE.rust;
        ctx.beginPath();
        ctx.arc(430, 35, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = PALETTE.bone;
        ctx.font = '600 13px monospace';
        ctx.fillText(`REC ${formatClock(hud.elapsedSeconds)}`, 444, 40);

        // Bar / Phrase / BPM / Key readouts
        const pills = [
            `BAR ${Math.max(1, hud.bar)} / ${Math.max(1, hud.endBar)}`,
            `PHRASE ${Math.max(1, hud.phrase)}`,
            `${Math.round(hud.bpm * 10) / 10} BPM`,
            `KEY ${hud.musicalKey}`,
        ];
        let pillX = 590;
        for (const text of pills) {
            const w = Math.max(128, text.length * 9.6 + 26);
            ctx.fillStyle = PALETTE.canopy;
            ctx.fillRect(pillX, 16, w, 36);
            ctx.strokeStyle = PALETTE.lichen;
            ctx.lineWidth = 1;
            ctx.strokeRect(pillX + 0.5, 16.5, w - 1, 35);
            ctx.fillStyle = text.startsWith('KEY') || text.endsWith('BPM') ? PALETTE.amber : PALETTE.bone;
            ctx.font = '600 14px monospace';
            ctx.fillText(text, pillX + 13, 39);
            pillX += w + 12;
        }

        // 2. Center Stage Left: Live Visualizer Mirror (3D Living Tree / Spectrum / Oscilloscope)
        const stageX = 28;
        const stageY = 88;
        const leftW = 620;
        const stageH = 472;
        ctx.fillStyle = PALETTE.subsoil;
        ctx.fillRect(stageX, stageY, leftW, stageH);
        ctx.strokeStyle = PALETTE.lichen;
        ctx.strokeRect(stageX + 0.5, stageY + 0.5, leftW - 1, stageH - 1);

        let drewLiveCanvas = false;
        const liveCanvas = document.querySelector<HTMLCanvasElement>('[data-living-code-pane] canvas');
        if (liveCanvas && liveCanvas.width > 0 && liveCanvas.height > 0) {
            try {
                const scale = Math.min((leftW - 16) / liveCanvas.width, (stageH - 44) / liveCanvas.height);
                const dw = liveCanvas.width * scale;
                const dh = liveCanvas.height * scale;
                ctx.drawImage(
                    liveCanvas,
                    stageX + (leftW - dw) * 0.5,
                    stageY + 32 + (stageH - 40 - dh) * 0.5,
                    dw,
                    dh,
                );
                drewLiveCanvas = true;
            } catch {
                drewLiveCanvas = false;
            }
        }
        ctx.fillStyle = PALETTE.sage;
        ctx.font = '600 12px monospace';
        ctx.fillText(drewLiveCanvas ? 'LIVING CODE STAGE' : 'LIVE OSCILLOSCOPE STAGE', stageX + 16, stageY + 22);

        if (!drewLiveCanvas) {
            // Draw high-resolution oscilloscope inside left stage when Code Editor tab hides the 3D pane
            ctx.strokeStyle = PALETTE.chlorophyll;
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            const plotW = leftW - 36;
            const midY = stageY + stageH * 0.52;
            for (let i = 0; i < 256; i++) {
                const sample = (waveBins[Math.floor((i / 256) * waveBins.length)] - 128) / 128;
                const x = stageX + 18 + (i / 255) * plotW;
                const y = midY + sample * (stageH * 0.34);
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }

        // 3. Center Stage Right: Real-Time 32-Band FOH Spectrum + Stereo Waveform Scope
        const rightX = stageX + leftW + 20;
        const rightW = 1280 - rightX - 28;
        ctx.fillStyle = PALETTE.subsoil;
        ctx.fillRect(rightX, stageY, rightW, stageH);
        ctx.strokeStyle = PALETTE.lichen;
        ctx.strokeRect(rightX + 0.5, stageY + 0.5, rightW - 1, stageH - 1);

        ctx.fillStyle = PALETTE.sage;
        ctx.font = '600 12px monospace';
        ctx.fillText('FOH 32-BAND SPECTRUM & STEREO SCOPE', rightX + 16, stageY + 22);

        // Waveform ribbon top half
        const scopeY = stageY + 118;
        ctx.strokeStyle = PALETTE.sprout;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < 200; i++) {
            const sample = (waveBins[Math.floor((i / 200) * waveBins.length)] - 128) / 128;
            const x = rightX + 18 + (i / 199) * (rightW - 36);
            const y = scopeY + sample * 64;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // 32-band logarithmic-ish spectrum bars bottom half
        const numBars = 32;
        const barAreaW = rightW - 36;
        const barStep = barAreaW / numBars;
        const barBaseY = stageY + stageH - 22;
        const maxBarH = 220;
        for (let b = 0; b < numBars; b++) {
            const binStart = Math.floor(Math.pow(b / numBars, 1.8) * (freqBins.length * 0.65));
            const binEnd = Math.max(binStart + 1, Math.floor(Math.pow((b + 1) / numBars, 1.8) * (freqBins.length * 0.65)));
            let sum = 0;
            for (let k = binStart; k < binEnd && k < freqBins.length; k++) sum += freqBins[k];
            const norm = sum / (Math.max(1, binEnd - binStart) * 255);
            const h = Math.max(3, norm * maxBarH);
            const bx = rightX + 18 + b * barStep;
            ctx.fillStyle = norm > 0.78 ? PALETTE.amber : norm > 0.45 ? PALETTE.chlorophyll : PALETTE.chlorophyllDeep;
            ctx.fillRect(bx, barBaseY - h, Math.max(4, barStep - 4), h);
        }

        // 4. Bottom Console Deck: Section Map, Next Armed Cue & 5-Stem + Master Meters
        const footY = 578;
        const footH = 118;
        ctx.fillStyle = PALETTE.subsoil;
        ctx.fillRect(28, footY, 1224, footH);
        ctx.strokeStyle = PALETTE.lichen;
        ctx.strokeRect(28.5, footY + 0.5, 1223, footH - 1);

        ctx.fillStyle = PALETTE.muted;
        ctx.font = '600 11px monospace';
        ctx.fillText('ACTIVE SECTION', 46, footY + 26);
        ctx.fillStyle = PALETTE.bone;
        ctx.font = '700 18px system-ui, -apple-system, sans-serif';
        ctx.fillText((hud.section || 'Live Groove').slice(0, 42), 46, footY + 52);

        ctx.fillStyle = PALETTE.brass;
        ctx.font = '600 13px monospace';
        ctx.fillText(hud.nextCueLabel ? `NEXT CUE · ${hud.nextCueLabel.slice(0, 52)}` : 'ALL ARMED CUES LOCKED ON AUDIO CLOCK', 46, footY + 86);

        // Stem level meters on right side of footer
        let meterX = 650;
        for (const stem of stemsOrder) {
            const lvl = Math.max(0, Math.min(1, hud.stemLevels[stem] ?? 0));
            ctx.fillStyle = PALETTE.canopy;
            ctx.fillRect(meterX, footY + 18, 92, 82);
            ctx.fillStyle = PALETTE.sage;
            ctx.font = '600 11px monospace';
            ctx.fillText(stem.toUpperCase(), meterX + 10, footY + 38);

            for (let seg = 0; seg < 8; seg++) {
                const lit = lvl * 8 > seg;
                ctx.fillStyle = !lit ? PALETTE.moss : seg >= 6 ? PALETTE.amber : PALETTE.chlorophyll;
                ctx.fillRect(meterX + 10 + seg * 9, footY + 52, 6, 28);
            }
            meterX += 102;
        }

        // Master peak readout
        ctx.fillStyle = PALETTE.brassDeep;
        ctx.fillRect(1168, footY + 18, 70, 82);
        ctx.fillStyle = PALETTE.amber;
        ctx.font = '700 11px monospace';
        ctx.fillText('MASTER', 1177, footY + 38);
        ctx.fillStyle = PALETTE.bone;
        ctx.font = '600 12px monospace';
        const peakTxt = typeof hud.masterPeakDbfs === 'number' && Number.isFinite(hud.masterPeakDbfs)
            ? `${hud.masterPeakDbfs.toFixed(1)}dB`
            : '-1.1dB';
        ctx.fillText(peakTxt, 1177, footY + 70);
    };

    drawFrame();
    const frameTimer = globalThis.setInterval(drawFrame, 33);

    const videoStream = canvas.captureStream(30);
    const clonedAudioTracks = audioStream.getAudioTracks().map((t) => t.clone());
    const combinedStream = new MediaStream([
        ...videoStream.getVideoTracks(),
        ...clonedAudioTracks,
    ]);

    const chunks: BlobPart[] = [];
    let recorder: MediaRecorder;
    try {
        recorder = new MediaRecorder(combinedStream, {
            mimeType: chosen.mimeType,
            videoBitsPerSecond: 2_600_000,
            audioBitsPerSecond: 256_000,
        });
    } catch {
        globalThis.clearInterval(frameTimer);
        videoStream.getTracks().forEach((t) => t.stop());
        clonedAudioTracks.forEach((t) => t.stop());
        return null;
    }

    const chunkCount = { value: 0 };
    recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
            if (onChunk) {
                const index = chunkCount.value++;
                try { void onChunk(ev.data, index); } catch { /* sink failure cannot break audio capture */ }
            } else {
                chunks.push(ev.data);
            }
        }
    };

    let stopped = false;
    let stopPromise: Promise<Blob | null> | null = null;
    const limitMs = (maxSeconds ?? SHOWCASE_CHUNKED_MAX_SECONDS) * 1000;
    const limitTimer = onChunk || maxSeconds !== undefined
        ? globalThis.setTimeout(() => {
            if (!stopped && recorder.state === 'recording') {
                try { recorder.stop(); } catch { /* already stopped */ }
            }
        }, limitMs)
        : null;

    const cleanupTracks = () => {
        if (limitTimer !== null) globalThis.clearTimeout(limitTimer);
        globalThis.clearInterval(frameTimer);
        videoStream.getTracks().forEach((t) => t.stop());
        clonedAudioTracks.forEach((t) => t.stop());
    };

    recorder.start(chunkMs ?? 250);

    return {
        mimeType: chosen.mimeType,
        extension: chosen.extension,
        stop() {
            if (stopPromise) return stopPromise;
            stopped = true;
            stopPromise = new Promise<Blob | null>((resolve) => {
                if (recorder.state === 'inactive') {
                    cleanupTracks();
                    resolve(chunks.length ? new Blob(chunks, { type: recorder.mimeType || chosen.mimeType }) : null);
                    return;
                }
                const safety = globalThis.setTimeout(() => {
                    cleanupTracks();
                    resolve(chunks.length ? new Blob(chunks, { type: recorder.mimeType || chosen.mimeType }) : null);
                }, 1500);
                recorder.onstop = () => {
                    globalThis.clearTimeout(safety);
                    cleanupTracks();
                    resolve(chunks.length ? new Blob(chunks, { type: recorder.mimeType || chosen.mimeType }) : null);
                };
                try {
                    recorder.stop();
                } catch {
                    globalThis.clearTimeout(safety);
                    cleanupTracks();
                    resolve(null);
                }
            });
            void stopped;
            return stopPromise;
        },
    };
}

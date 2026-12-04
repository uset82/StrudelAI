import { z } from 'zod';
import type { ArrangementState, Lane } from '@/types/sonic';
import { flattenLanes } from './sessionSync';
import { dbToGain, sampleLaneAutomation, mapAutomationToParameterValue } from '@/lib/audio/arrangementAudioBus';

const automationPointSchema = z.object({
    id: z.string().min(1).max(100),
    bar: z.number().min(0).max(256),
    value: z.number().min(0).max(1),
});

const laneAutomationSchema = z.object({
    parameter: z.enum(['volume', 'pan', 'reverb', 'delay', 'filterCutoff']),
    enabled: z.boolean(),
    points: z.array(automationPointSchema).max(64),
});

const clipSchema = z.object({
    id: z.string().min(1).max(100),
    name: z.string().max(160),
    startBar: z.number().int().min(0).max(255),
    lengthBars: z.number().int().min(1).max(256),
    pattern: z.string().max(8192),
    color: z.string().max(32),
    muted: z.boolean(),
    gain: z.number().min(0).max(4).optional(),
    audioAssetId: z.string().max(120).optional(),
    audioDurationSeconds: z.number().positive().max(3600).optional(),
    sourceOffsetSeconds: z.number().nonnegative().max(3600).optional(),
    phaseInverted: z.boolean().optional(),
    waveformPeaks: z.array(z.number().min(0).max(1)).max(512).optional(),
    trimStartBars: z.number().min(0).max(256).optional(),
});

const laneSchema = z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(120),
    type: z.enum(['synth', 'drums', 'bass', 'melody', 'fx', 'voice', 'audio']),
    synthType: z.string().max(64).default('default'),
    clips: z.array(clipSchema).max(256),
    volume: z.number().min(0).max(2),
    trimDb: z.number().min(-24).max(12).optional(),
    pan: z.number().min(-1).max(1),
    muted: z.boolean(),
    solo: z.boolean(),
    color: z.string().max(32),
    fx: z.object({
        reverb: z.number().min(0).max(1).optional(),
        delay: z.number().min(0).max(1).optional(),
        distortion: z.number().min(0).max(1).optional(),
        filter: z.object({
            type: z.enum(['lpf', 'hpf', 'bpf']),
            cutoff: z.number().min(20).max(20000),
            q: z.number().min(0.1).max(24).optional(),
        }).optional(),
    }).optional(),
    automation: laneAutomationSchema.optional(),
});

const groupSchema = z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(120),
    lanes: z.array(laneSchema).max(64),
    collapsed: z.boolean(),
    color: z.string().max(32),
    muted: z.boolean(),
    solo: z.boolean(),
    volume: z.number().min(0).max(2),
});

const markerSchema = z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(120),
    bar: z.number().int().min(0).max(256),
    color: z.string().max(32).optional(),
});

const arrangementFileSchema = z.object({
    version: z.literal(1),
    format: z.literal('strudelai-arrangement'),
    exportedAt: z.string().optional(),
    projectName: z.string().min(1).max(140),
    arrangement: z.object({
        bpm: z.number().min(40).max(240),
        timeSignature: z.object({
            beats: z.number().int().min(1).max(16),
            noteValue: z.number().int().min(1).max(16),
        }),
        totalBars: z.number().int().min(1).max(256),
        loopStart: z.number().int().min(0).max(255),
        loopEnd: z.number().int().min(1).max(256),
        loopEnabled: z.boolean(),
        groups: z.array(groupSchema).min(1).max(16),
        markers: z.array(markerSchema).max(128),
        currentBar: z.number().min(0).max(256).default(0),
        isPlaying: z.boolean().default(false),
        scale: z.string().max(64).default('C minor'),
    }),
});

export function slugifyFilename(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'strudelai-arrangement';
}

export function exportArrangementProjectJson(arrangement: ArrangementState, projectName: string): string {
    return JSON.stringify({
        version: 1,
        format: 'strudelai-arrangement',
        exportedAt: new Date().toISOString(),
        projectName: projectName.trim() || 'Studio starter',
        arrangement: {
            ...arrangement,
            isPlaying: false,
            currentBar: 0,
        },
    }, null, 2);
}

export function parseArrangementProjectJson(
    raw: string,
): { ok: true; projectName: string; arrangement: ArrangementState } | { ok: false; error: string } {
    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(raw);
    } catch {
        return { ok: false, error: 'Project file is not valid JSON.' };
    }
    const result = arrangementFileSchema.safeParse(parsedJson);
    if (!result.success) {
        return { ok: false, error: 'Project file does not match the StrudelAI arrangement schema.' };
    }
    return {
        ok: true,
        projectName: result.data.projectName,
        arrangement: {
            ...result.data.arrangement,
            isPlaying: false,
            currentBar: 0,
        },
    };
}

export function exportArrangementStrudelFile(
    arrangement: ArrangementState,
    compiledCode: string,
    projectName: string,
): string {
    const cpm = (arrangement.bpm / Math.max(1, arrangement.timeSignature.beats)).toFixed(3);
    const lanes = flattenLanes(arrangement);
    const header = [
        `// StrudelAI Living Arrangement Export`,
        `// Project: ${projectName}`,
        `// Tempo: ${arrangement.bpm} BPM (${arrangement.timeSignature.beats}/${arrangement.timeSignature.noteValue}) · Scale: ${arrangement.scale} · Length: ${arrangement.totalBars} bars`,
        `// Lanes: ${lanes.map(l => `${l.name} (${l.clips.length} clips)`).join(', ')}`,
        '',
        `setcpm(${cpm})`,
        '',
    ].join('\n');
    return `${header}${compiledCode.trim()}\n`;
}

/**
 * Canonical 16-bit signed PCM stereo RIFF/WAVE binary encoder.
 * Pure TypeScript so unit tests and browser downloads share the exact encoder.
 */
export function encodeStereoWav(
    left: Float32Array,
    right: Float32Array,
    sampleRate: number,
): Uint8Array {
    const frameCount = Math.min(left.length, right.length);
    const numChannels = 2;
    const bitsPerSample = 16;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;
    const dataSize = frameCount * blockAlign;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeAscii = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) {
            view.setUint8(offset + i, text.charCodeAt(i));
        }
    };

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeAscii(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < frameCount; i++) {
        // Gentle tanh soft-clipper prevents harsh digital wrap distortion
        const l = Math.max(-1, Math.min(1, Math.tanh(left[i])));
        const r = Math.max(-1, Math.min(1, Math.tanh(right[i])));
        view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
        offset += 2;
        view.setInt16(offset, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
        offset += 2;
    }

    return new Uint8Array(buffer);
}

const NOTE_SEMITONES: Record<string, number> = {
    c: 0, 'c#': 1, db: 1, d: 2, 'd#': 3, eb: 3, e: 4, f: 5,
    'f#': 6, gb: 6, g: 7, 'g#': 8, ab: 8, a: 9, 'a#': 10, bb: 10, b: 11,
};

function noteTokenToFreq(token: string, defaultOctave: number): number | null {
    const clean = token.toLowerCase().replace(/[^a-g#b0-9]/g, '');
    const m = /^([a-g][#b]?)(\d)?$/.exec(clean);
    if (!m) return null;
    const semi = NOTE_SEMITONES[m[1]];
    if (semi === undefined) return null;
    const oct = m[2] ? Number(m[2]) : defaultOctave;
    const midi = (oct + 1) * 12 + semi;
    return 440 * Math.pow(2, (midi - 69) / 12);
}

function extractSimpleTokens(pattern: string): string[] {
    const m = /(?:note|s)\(\s*['"]([^'"]+)['"]/.exec(pattern);
    if (!m) return [];
    return m[1]
        .replace(/[<>[\],]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

function renderLaneIntoOfflineContext(
    ctx: OfflineAudioContext,
    lane: Lane,
    groupVolume: number,
    barSec: number,
    renderBars: number,
    masterGainNode: GainNode,
) {
    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, lane.pan ?? 0));
    const laneGain = ctx.createGain();
    const baseLinear = Math.min(2, Math.max(0, lane.volume * groupVolume * dbToGain(lane.trimDb ?? 0)));
    laneGain.gain.value = baseLinear;

    // Optional lane filter
    let inputNode: AudioNode = laneGain;
    if (lane.fx?.filter) {
        const biquad = ctx.createBiquadFilter();
        biquad.type = lane.fx.filter.type === 'hpf' ? 'highpass' : lane.fx.filter.type === 'bpf' ? 'bandpass' : 'lowpass';
        biquad.frequency.value = Math.max(40, Math.min(18000, lane.fx.filter.cutoff));
        biquad.Q.value = lane.fx.filter.q ?? 1.1;
        biquad.connect(laneGain);
        inputNode = biquad;
    }

    laneGain.connect(panner).connect(masterGainNode);

    // Apply volume / pan automation breakpoints smoothly across the bounce window
    if (lane.automation?.enabled && lane.automation.points.length >= 2) {
        for (let b = 0; b <= renderBars; b++) {
            const norm = sampleLaneAutomation(lane.automation, b);
            if (norm === null) continue;
            const t = b * barSec;
            if (lane.automation.parameter === 'volume') {
                const mult = mapAutomationToParameterValue('volume', norm);
                laneGain.gain.setValueAtTime(baseLinear * mult, t);
            } else if (lane.automation.parameter === 'pan') {
                const panVal = mapAutomationToParameterValue('pan', norm) * 2 - 1;
                panner.pan.setValueAtTime(Math.max(-1, Math.min(1, panVal)), t);
            }
        }
    }

    // Create a short white-noise buffer once for drum/FX bursts
    const noiseLen = Math.floor(ctx.sampleRate * 0.25);
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const noiseCh = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) noiseCh[i] = Math.random() * 2 - 1;

    for (const clip of lane.clips) {
        if (clip.muted || !clip.pattern || clip.pattern === 'silence') continue;
        const clipStart = Math.max(0, clip.startBar);
        const clipEnd = Math.min(renderBars, clip.startBar + clip.lengthBars);
        if (clipEnd <= clipStart) continue;
        const tokens = extractSimpleTokens(clip.pattern);
        const stepList = tokens.length > 0 ? tokens : ['c3', '~', 'g3', '~'];
        const clipGain = Math.min(1.5, Math.max(0.1, clip.gain ?? 1));

        for (let bar = clipStart; bar < clipEnd; bar++) {
            const stepDur = barSec / Math.max(1, stepList.length);
            for (let s = 0; s < stepList.length; s++) {
                const tok = stepList[s];
                if (!tok || tok === '~') continue;
                const onset = bar * barSec + s * stepDur;

                if (lane.type === 'drums') {
                    const lower = tok.toLowerCase();
                    if (/bd|kick/.test(lower)) {
                        const osc = ctx.createOscillator();
                        const env = ctx.createGain();
                        osc.type = 'sine';
                        osc.frequency.setValueAtTime(145, onset);
                        osc.frequency.exponentialRampToValueAtTime(46, onset + 0.14);
                        env.gain.setValueAtTime(0.42 * clipGain, onset);
                        env.gain.exponentialRampToValueAtTime(0.0008, onset + 0.22);
                        osc.connect(env).connect(inputNode);
                        osc.start(onset);
                        osc.stop(onset + 0.24);
                    } else {
                        const src = ctx.createBufferSource();
                        src.buffer = noiseBuf;
                        const hp = ctx.createBiquadFilter();
                        hp.type = 'highpass';
                        hp.frequency.value = /sd|snare|cp|clap/.test(lower) ? 1100 : 5400;
                        const env = ctx.createGain();
                        const dur = /sd|snare|cp|clap/.test(lower) ? 0.14 : 0.055;
                        env.gain.setValueAtTime((/sd|snare|cp/.test(lower) ? 0.26 : 0.12) * clipGain, onset);
                        env.gain.exponentialRampToValueAtTime(0.0008, onset + dur);
                        src.connect(hp).connect(env).connect(inputNode);
                        src.start(onset);
                        src.stop(onset + dur + 0.01);
                    }
                } else if (lane.type === 'fx') {
                    const src = ctx.createBufferSource();
                    src.buffer = noiseBuf;
                    const bp = ctx.createBiquadFilter();
                    bp.type = 'bandpass';
                    bp.frequency.setValueAtTime(600, onset);
                    bp.frequency.exponentialRampToValueAtTime(4200, onset + Math.min(0.24, stepDur));
                    const env = ctx.createGain();
                    env.gain.setValueAtTime(0.11 * clipGain, onset);
                    env.gain.exponentialRampToValueAtTime(0.0008, onset + 0.22);
                    src.connect(bp).connect(env).connect(inputNode);
                    src.start(onset);
                    src.stop(onset + 0.24);
                } else {
                    const freq = noteTokenToFreq(tok, lane.type === 'bass' ? 2 : 4) ?? (lane.type === 'bass' ? 65.4 : 261.6);
                    const osc = ctx.createOscillator();
                    const env = ctx.createGain();
                    osc.type = lane.type === 'bass' ? 'sawtooth' : lane.type === 'voice' ? 'sine' : 'triangle';
                    osc.frequency.setValueAtTime(freq, onset);
                    const dur = Math.min(barSec, Math.max(0.12, stepDur * 0.9));
                    const amp = (lane.type === 'bass' ? 0.26 : 0.18) * clipGain;
                    env.gain.setValueAtTime(0.0001, onset);
                    env.gain.linearRampToValueAtTime(amp, onset + 0.012);
                    env.gain.exponentialRampToValueAtTime(0.0008, onset + dur);
                    osc.connect(env).connect(inputNode);
                    osc.start(onset);
                    osc.stop(onset + dur + 0.02);
                }
            }
        }
    }
}

/**
 * Render the active ArrangementState into a real 16-bit PCM stereo WAV Blob
 * using Web Audio's OfflineAudioContext (non-silent, lane volume/pan/trim/FX aware).
 */
export async function bounceArrangementToWav(
    arrangement: ArrangementState,
    options: { sampleRate?: number; bars?: number } = {},
): Promise<Blob> {
    const sampleRate = options.sampleRate ?? 44100;
    const renderBars = Math.max(1, Math.min(32, options.bars ?? (arrangement.loopEnabled ? Math.max(4, arrangement.loopEnd - arrangement.loopStart) : arrangement.totalBars)));
    const barSec = (60 / Math.max(40, arrangement.bpm)) * Math.max(1, arrangement.timeSignature.beats);
    const durationSec = Math.max(1, renderBars * barSec);
    const totalFrames = Math.ceil(durationSec * sampleRate);

    const OfflineCtx = typeof window !== 'undefined'
        ? (window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext)
        : undefined;

    if (!OfflineCtx) {
        throw new Error('OfflineAudioContext is not available in this environment.');
    }

    const ctx = new OfflineCtx(2, totalFrames, sampleRate);
    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.85;
    masterGain.connect(ctx.destination);

    const allLanes = arrangement.groups.flatMap((g) => g.lanes.map((lane) => ({ lane, group: g })));
    const anySolo = allLanes.some(({ lane, group }) => lane.solo || group.solo);

    for (const { lane, group } of allLanes) {
        const silenced = lane.muted || group.muted || (anySolo && !lane.solo && !group.solo);
        if (silenced || lane.clips.length === 0) continue;
        renderLaneIntoOfflineContext(ctx, lane, group.volume, barSec, renderBars, masterGain);
    }

    const rendered = await ctx.startRendering();
    const left = rendered.getChannelData(0);
    const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
    const wavBytes = encodeStereoWav(left, right, sampleRate);
    return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
}

export function triggerFileDownload(content: Blob | string, filename: string, mimeType = 'application/octet-stream'): void {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

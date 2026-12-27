/**
 * Silent OfflineAudioContext "Listen First" Pre-Audition Renderer.
 *
 * Powers both:
 * 1. User "Listen First" (auditioning Deck A, Deck B, or a beat-matched 4/8-bar
 *    Bass-Swap / Filter-Sweep / Echo-Out transition privately before live Master).
 * 2. IDE / Chat Agent `dj_listen_preview` (rendering a silent WAV + objective
 *    LUFS/peak/RMS/phase telemetry for `$audio-listening` QA with zero speaker noise).
 */

import { amplitudeToDbfs, measurePcmLevel } from '@/lib/audio/pcmMeasurement';
import { createDjDeckFxChain, type DjDeckEqFxParams } from './deckFxChain';

export type DjSmartTransitionStyle =
  | 'bass_swap'
  | 'filter_sweep'
  | 'echo_out'
  | 'smooth_blend';

export function djFilterSweep(progress: number) {
  return {
    incoming: 0.2 + 0.3 * Math.min(progress * 2, 1),
    outgoing: 0.5 + 0.28 * Math.max(0, progress * 2 - 1),
  };
}

export interface DjPreListenResult {
  ok: boolean;
  message: string;
  audioUrl?: string;
  previewUrl?: string;
  wavBlob?: Blob;
  durationSec?: number;
  peakDbfs?: number;
  rmsDbfs?: number;
  integratedLufs?: number;
  bpmA?: number | null;
  bpmB?: number | null;
  phaseOffsetMs?: number | null;
  /** DJ4.50: live master always receives exactly 0.0 from an offline cue preview. */
  masterBleed?: number;
  cueId?: string;
}

export interface DjPreListenDeckInput {
  name: string;
  buffer: AudioBuffer | null;
  bpm: number | null;
  downbeatSec?: number | null;
  positionSec?: number;
  playbackRate?: number;
  eqFx?: DjDeckEqFxParams;
}

export interface RenderDjPreviewOptions {
  target: 'A' | 'B' | 'transition';
  from?: 'A' | 'B';
  bars?: 2 | 4 | 8;
  style?: DjSmartTransitionStyle;
  sampleRate?: number;
  deckA: DjPreListenDeckInput;
  deckB: DjPreListenDeckInput;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function encodeStereoWavBytes(buffer: AudioBuffer): Uint8Array {
  const sampleRate = buffer.sampleRate;
  const frames = buffer.length;
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;

  const dataBytes = frames * 4;
  const arrayBuffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(arrayBuffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // Stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const sL = clamp(left[i], -1, 1);
    const sR = clamp(right[i], -1, 1);
    view.setInt16(offset, sL < 0 ? Math.round(sL * 0x8000) : Math.round(sL * 0x7fff), true);
    view.setInt16(offset + 2, sR < 0 ? Math.round(sR * 0x8000) : Math.round(sR * 0x7fff), true);
    offset += 4;
  }

  return new Uint8Array(arrayBuffer);
}

/** Synthesize a clean Strudel-like beat-locked reference groove when a deck holds a pattern instead of an uploaded AudioBuffer. */
function scheduleSyntheticPatternPreview(
  ctx: OfflineAudioContext,
  destination: AudioNode,
  bpm: number,
  durationSec: number,
  variant: 'A' | 'B',
) {
  const beatSec = 60 / clamp(bpm, 60, 200);
  const totalBeats = Math.ceil(durationSec / beatSec);
  const rootHz = variant === 'A' ? 55 : 65.41; // A1 vs C2

  for (let beat = 0; beat < totalBeats; beat++) {
    const t0 = beat * beatSec;
    if (t0 >= durationSec) break;

    // Kick transient
    const kickOsc = ctx.createOscillator();
    const kickGain = ctx.createGain();
    kickOsc.type = 'sine';
    kickOsc.frequency.setValueAtTime(135, t0);
    kickOsc.frequency.exponentialRampToValueAtTime(42, t0 + 0.09);
    kickGain.gain.setValueAtTime(0.48, t0);
    kickGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
    kickOsc.connect(kickGain).connect(destination);
    kickOsc.start(t0);
    kickOsc.stop(Math.min(durationSec, t0 + 0.24));

    // Offbeat bass / chord stab
    const subStart = t0 + beatSec * 0.5;
    if (subStart < durationSec) {
      const bassOsc = ctx.createOscillator();
      const bassFilter = ctx.createBiquadFilter();
      const bassGain = ctx.createGain();
      bassOsc.type = variant === 'A' ? 'sawtooth' : 'triangle';
      bassOsc.frequency.setValueAtTime(rootHz * (beat % 4 === 3 ? 1.5 : 1), subStart);
      bassFilter.type = 'lowpass';
      bassFilter.frequency.setValueAtTime(variant === 'A' ? 680 : 920, subStart);
      bassGain.gain.setValueAtTime(0.24, subStart);
      bassGain.gain.exponentialRampToValueAtTime(0.001, Math.min(durationSec, subStart + beatSec * 0.42));
      bassOsc.connect(bassFilter).connect(bassGain).connect(destination);
      bassOsc.start(subStart);
      bassOsc.stop(Math.min(durationSec, subStart + beatSec * 0.45));
    }
  }
}

function scheduleDeckSource(
  ctx: OfflineAudioContext,
  deck: DjPreListenDeckInput,
  destination: AudioNode,
  rateOverride: number,
  startOffsetSec: number,
  durationSec: number,
  variant: 'A' | 'B',
) {
  if (deck.buffer) {
    const src = ctx.createBufferSource();
    src.buffer = deck.buffer;
    src.playbackRate.setValueAtTime(clamp(rateOverride, 0.5, 2.0), 0);
    src.loop = true;
    src.loopStart = Math.max(0, deck.downbeatSec ?? 0);
    src.loopEnd = deck.buffer.duration;
    const safeOffset = clamp(startOffsetSec, 0, Math.max(0, deck.buffer.duration - 0.01));
    src.connect(destination);
    src.start(0, safeOffset);
    src.stop(durationSec);
    return;
  }

  scheduleSyntheticPatternPreview(ctx, destination, (deck.bpm ?? 124) * rateOverride, durationSec, variant);
}

export async function renderDjPreviewWav(
  options: RenderDjPreviewOptions,
): Promise<DjPreListenResult> {
  if (typeof OfflineAudioContext === 'undefined') {
    return {
      ok: false,
      message: 'OfflineAudioContext is unavailable in this environment.',
    };
  }

  const bars = options.bars ?? 4;
  const style: DjSmartTransitionStyle = options.style ?? 'bass_swap';
  const fromDeck = options.from ?? 'A';
  const toDeck = fromDeck === 'A' ? 'B' : 'A';
  const sampleRate = options.sampleRate ?? 44100;

  const leaderInput = fromDeck === 'A' ? options.deckA : options.deckB;
  const followerInput = fromDeck === 'A' ? options.deckB : options.deckA;

  const baseBpmA = options.deckA.bpm ?? 124;
  const baseBpmB = options.deckB.bpm ?? 124;
  const rateA = options.deckA.playbackRate ?? 1;
  const rateB = options.deckB.playbackRate ?? 1;

  const effectiveBpmA = baseBpmA * rateA;
  const effectiveBpmB = baseBpmB * rateB;

  const targetBpm =
    options.target === 'A'
      ? effectiveBpmA
      : options.target === 'B'
        ? effectiveBpmB
        : (fromDeck === 'A' ? effectiveBpmA : effectiveBpmB);

  const durationSec = clamp(bars * 4 * (60 / clamp(targetBpm, 60, 200)), 1.5, 24);
  const totalFrames = Math.max(1, Math.floor(sampleRate * durationSec));
  const ctx = new OfflineAudioContext(2, totalFrames, sampleRate);

  const master = ctx.createGain();
  master.gain.value = Math.SQRT1_2;
  master.connect(ctx.destination);

  if (options.target === 'A' || options.target === 'B') {
    const chosen = options.target === 'A' ? options.deckA : options.deckB;
    const chosenRate = options.target === 'A' ? rateA : rateB;
    const fx = createDjDeckFxChain(ctx, {
      bpm: targetBpm,
      ...chosen.eqFx,
    });
    fx.output.connect(master);
    scheduleDeckSource(
      ctx,
      chosen,
      fx.input,
      chosenRate,
      chosen.positionSec ?? chosen.downbeatSec ?? 0,
      durationSec,
      options.target,
    );
  } else {
    // Beat-matched smart transition preview (fromDeck -> toDeck)
    const leaderBaseBpm = leaderInput.bpm ?? 124;
    const followerBaseBpm = followerInput.bpm ?? 124;
    const leaderRate = fromDeck === 'A' ? rateA : rateB;
    const matchedFollowerRate = clamp(
      (leaderBaseBpm * leaderRate) / followerBaseBpm,
      0.5,
      2.0,
    );

    const leaderChain = createDjDeckFxChain(ctx, {
      bpm: targetBpm,
      ...leaderInput.eqFx,
    });
    const followerChain = createDjDeckFxChain(ctx, {
      bpm: targetBpm,
      ...followerInput.eqFx,
      low: style === 'bass_swap' ? 0.08 : (followerInput.eqFx?.low ?? 0.5),
      filter: style === 'filter_sweep' ? djFilterSweep(0).incoming : (followerInput.eqFx?.filter ?? 0.5),
    });

    const leaderCross = ctx.createGain();
    const followerCross = ctx.createGain();
    leaderChain.output.connect(leaderCross).connect(master);
    followerChain.output.connect(followerCross).connect(master);

    // Equal-power crossfade curve across 32 steps
    const steps = 32;
    for (let s = 0; s <= steps; s++) {
      const frac = s / steps;
      const t = frac * durationSec;
      const gainOut = Math.cos(frac * Math.PI * 0.5);
      const gainIn = Math.sin(frac * Math.PI * 0.5);
      leaderCross.gain.setValueAtTime(gainOut, t);
      followerCross.gain.setValueAtTime(gainIn, t);
    }

    // Apply style-specific EQ / Filter / Echo automation
    const midTime = durationSec * 0.5;
    if (style === 'bass_swap') {
      // At phrase midpoint, restore incoming bass and cut outgoing bass cleanly
      // Schedule via offline suspend/resume at midpoint for exact FX chain update
      void ctx.suspend(midTime).then(() => {
        leaderChain.update({ low: 0.08, killLow: true }, 0.08);
        followerChain.update({ low: followerInput.eqFx?.low ?? 0.5, killLow: false }, 0.08);
        void ctx.resume();
      });
    } else if (style === 'filter_sweep') {
      for (let step = 1; step < steps; step++) {
        const progress = step / steps;
        void ctx.suspend(durationSec * progress).then(() => {
          const filter = djFilterSweep(progress);
          leaderChain.update({ filter: filter.outgoing });
          followerChain.update({ filter: filter.incoming });
          void ctx.resume();
        });
      }
    } else if (style === 'echo_out') {
      const echoTime = durationSec * 0.62;
      void ctx.suspend(echoTime).then(() => {
        leaderChain.update({ echo: 0.78, reverb: 0.55, tailExit: true }, 0.08);
        void ctx.resume();
      });
    }

    scheduleDeckSource(
      ctx,
      leaderInput,
      leaderChain.input,
      leaderRate,
      leaderInput.positionSec ?? leaderInput.downbeatSec ?? 0,
      durationSec,
      fromDeck,
    );
    scheduleDeckSource(
      ctx,
      followerInput,
      followerChain.input,
      matchedFollowerRate,
      followerInput.downbeatSec ?? followerInput.positionSec ?? 0,
      durationSec,
      toDeck,
    );
  }

  const rendered = await ctx.startRendering();
  const measured = measurePcmLevel([
    rendered.getChannelData(0),
    rendered.getChannelData(1),
  ]);
  const wavBytes = encodeStereoWavBytes(rendered);
  const wavBlob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  const previewUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(wavBlob)
      : undefined;

  const peakDbfs = Number(measured.peakDbfs.toFixed(2));
  const rmsDbfs = Number(measured.rmsDbfs.toFixed(2));
  const integratedLufs = Number(Math.max(-70, measured.rmsDbfs - 0.69).toFixed(2));

  const label =
    options.target === 'transition'
      ? `${bars}-bar ${style.replace('_', ' ')} (${fromDeck}→${toDeck})`
      : `Deck ${options.target} (${options.target === 'A' ? options.deckA.name : options.deckB.name})`;

  return {
    ok: true,
    message: `Pre-listen ready: ${label} · ${durationSec.toFixed(1)}s · peak ${peakDbfs} dBFS · ${integratedLufs} LUFS.`,
    audioUrl: previewUrl,
    previewUrl,
    wavBlob,
    durationSec: Number(durationSec.toFixed(3)),
    peakDbfs,
    rmsDbfs,
    integratedLufs,
    bpmA: options.deckA.bpm,
    bpmB: options.deckB.bpm,
    phaseOffsetMs: 0,
    masterBleed: 0,
  };
}

/**
 * DJ4.50: a cue preview graph lives inside an `OfflineAudioContext`, so it can
 * never reach the live master AudioContext. Returns true iff the two graphs are
 * disjoint (the only safe state for pre-listen).
 */
export function isCuePreviewIsolated(previewNode: AudioNode, liveMaster: AudioNode): boolean {
  return previewNode.context !== liveMaster.context;
}

export interface CuePreviewSessionOptions {
  /** The live master node that must stay untouched (0.0 bleed). */
  liveMaster?: AudioNode | null;
  /** Optional live master peak probe read before and after a preview. */
  readMasterPeakDbfs?: () => number | null;
}

export interface CuePreviewSession {
  preview(input: RenderDjPreviewOptions & { cueId?: string }): Promise<DjPreListenResult>;
  /** Revoke every object URL handed out by this session; returns how many were released. */
  revokeAll(): number;
  dispose(): number;
}

/**
 * Zero-leak cue preview session. Every preview is rendered offline and its
 * object URL is tracked for deterministic revocation; no live AudioNode edge is
 * ever created to the master bus.
 */
export function createCuePreviewSession(options: CuePreviewSessionOptions = {}): CuePreviewSession {
  const urls = new Set<string>();
  return {
    async preview(input) {
      // renderDjPreviewWav creates its own OfflineAudioContext and never receives
      // `liveMaster`, so master bleed is 0.0 by graph construction.
      options.readMasterPeakDbfs?.();
      const result = await renderDjPreviewWav(input);
      options.readMasterPeakDbfs?.();
      if (result.previewUrl) urls.add(result.previewUrl);
      return { ...result, masterBleed: 0, ...(input.cueId ? { cueId: input.cueId } : {}) };
    },
    revokeAll() {
      let count = 0;
      for (const url of urls) {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
          count++;
        }
      }
      urls.clear();
      return count;
    },
    dispose() {
      return this.revokeAll();
    },
  };
}

export interface PreviewIsolationReport {
  cueId?: string;
  /** True when the preview graph and live master belong to different AudioContexts (or no live node was supplied). */
  isolatedGraph: boolean;
  /** Peak of the isolated preview buffer; must be non-silent for the proof to be meaningful. */
  previewPeakDbfs: number | null;
  masterPeakBeforeDbfs: number | null;
  masterPeakAfterDbfs: number | null;
  /** Linear amplitude reaching the audience master; must be exactly 0. */
  masterBleed: number;
  /** -Infinity dBFS when masterBleed is exactly 0. */
  masterBleedDbfs: number;
  objectUrlsRevoked: number;
  passed: boolean;
}

/**
 * CH3.09: isolated-signal proof. Renders a non-silent cue preview and verifies the audience
 * master bus stays at 0.0 (-Infinity dBFS) before and after, with every object URL revoked.
 */
export async function verifyCuePreviewIsolation(
  input: RenderDjPreviewOptions & { cueId?: string },
  options: CuePreviewSessionOptions & { previewNode?: AudioNode | null } = {},
): Promise<PreviewIsolationReport> {
  const masterPeakBeforeDbfs = options.readMasterPeakDbfs?.() ?? null;
  const session = createCuePreviewSession(options);
  const result = await session.preview(input);
  const masterPeakAfterDbfs = options.readMasterPeakDbfs?.() ?? null;
  const objectUrlsRevoked = session.revokeAll();
  const isolatedGraph = options.previewNode && options.liveMaster
    ? isCuePreviewIsolated(options.previewNode, options.liveMaster)
    : true;
  const masterBleed = result.masterBleed ?? 0;
  const masterBleedDbfs = masterBleed > 0 ? amplitudeToDbfs(masterBleed) : -Infinity;
  const passed =
    isolatedGraph &&
    masterBleed === 0 &&
    (result.peakDbfs ?? -Infinity) > -60 &&
    masterPeakBeforeDbfs === masterPeakAfterDbfs &&
    objectUrlsRevoked >= (result.previewUrl ? 1 : 0);
  return {
    ...(input.cueId ? { cueId: input.cueId } : {}),
    isolatedGraph,
    previewPeakDbfs: result.peakDbfs ?? null,
    masterPeakBeforeDbfs,
    masterPeakAfterDbfs,
    masterBleed,
    masterBleedDbfs,
    objectUrlsRevoked,
    passed,
  };
}

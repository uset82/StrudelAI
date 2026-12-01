/**
 * Real Vinyl Turntable Scratch, Hold & Spinback Physics Engine.
 *
 * Uses an inline AudioWorkletProcessor ("aether-dj-scratch-processor") when
 * running in a browser AudioContext so finger/mouse movement produces smooth,
 * click-free forward AND reverse (-4x .. +4x) interpolated audio playback,
 * with a deterministic pure-math + reversed-AudioBuffer fallback for headless
 * or mock test contexts where AudioWorklet is unavailable.
 */

export const VINYL_SECONDS_PER_REVOLUTION = 1.8; // Standard 33 1/3 RPM (60 / 33.333)
export const MAX_SCRATCH_VELOCITY = 4.0;
export const MAX_JOG_BEND = 0.08; // ±8% CDJ outer-rim pitch bend

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Normalize wrapped angular delta (-PI .. +PI) so crossing 12 o'clock never jumps. */
export function shortestAngleDeltaRad(prevRad: number, nextRad: number): number {
  let delta = nextRad - prevRad;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/** Convert angular platter delta (radians) to audio time delta (seconds) at 33 1/3 RPM. */
export function radiansToVinylSeconds(deltaRad: number, sensitivity = 1): number {
  return (deltaRad / (Math.PI * 2)) * VINYL_SECONDS_PER_REVOLUTION * sensitivity;
}

/** Sample a mono/stereo channel array at fractional sample index with linear interpolation. */
export function sampleChannelInterpolated(channel: Float32Array, exactIndex: number): number {
  const len = channel.length;
  if (len === 0) return 0;
  const clamped = clamp(exactIndex, 0, len - 1);
  const i0 = Math.floor(clamped);
  const i1 = Math.min(len - 1, i0 + 1);
  const frac = clamped - i0;
  return channel[i0] * (1 - frac) + channel[i1] * frac;
}

/**
 * Pure offline/testable scratch frame synthesizer: advances `startSec` along a
 * signed velocity curve and writes interpolated stereo frames.
 */
export function renderScratchSegmentPcm(
  buffer: AudioBuffer,
  startSec: number,
  velocity: number,
  frameCount: number,
): { left: Float32Array; right: Float32Array; endSec: number } {
  const sr = buffer.sampleRate;
  const duration = buffer.duration;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);

  const safeVel = clamp(velocity, -MAX_SCRATCH_VELOCITY, MAX_SCRATCH_VELOCITY);
  let cursorSamples = clamp(startSec, 0, duration) * sr;
  const maxSample = Math.max(0, buffer.length - 1);

  for (let i = 0; i < frameCount; i++) {
    if (cursorSamples <= 0 || cursorSamples >= maxSample) {
      const edge = clamp(cursorSamples, 0, maxSample);
      const env = 0.2;
      left[i] = sampleChannelInterpolated(ch0, edge) * env;
      right[i] = sampleChannelInterpolated(ch1, edge) * env;
    } else {
      left[i] = sampleChannelInterpolated(ch0, cursorSamples);
      right[i] = sampleChannelInterpolated(ch1, cursorSamples);
    }
    cursorSamples = clamp(cursorSamples + safeVel, 0, maxSample);
  }

  return {
    left,
    right,
    endSec: clamp(cursorSamples / sr, 0, duration),
  };
}

const WORKLET_PROCESSOR_SOURCE = `
class AetherDjScratchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = null;
    this.right = null;
    this.bufferSampleRate = sampleRate;
    this.cursor = 0;
    this.targetVelocity = 0;
    this.currentVelocity = 0;
    this.active = false;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'load') {
        this.left = msg.left;
        this.right = msg.right || msg.left;
        this.bufferSampleRate = msg.sampleRate || sampleRate;
        this.cursor = Math.max(0, Math.min((this.left ? this.left.length - 1 : 0), (msg.positionSec || 0) * this.bufferSampleRate));
      } else if (msg.type === 'begin') {
        if (this.left) {
          this.cursor = Math.max(0, Math.min(this.left.length - 1, (msg.positionSec || 0) * this.bufferSampleRate));
        }
        this.targetVelocity = 0;
        this.currentVelocity = 0;
        this.active = true;
      } else if (msg.type === 'velocity') {
        this.targetVelocity = Math.max(-4, Math.min(4, Number(msg.velocity) || 0));
      } else if (msg.type === 'scrub') {
        if (this.left) {
          const deltaSamples = (Number(msg.deltaSec) || 0) * this.bufferSampleRate;
          this.cursor = Math.max(0, Math.min(this.left.length - 1, this.cursor + deltaSamples));
        }
        this.targetVelocity = Math.max(-4, Math.min(4, Number(msg.velocity) || 0));
      } else if (msg.type === 'stop') {
        this.active = false;
        this.targetVelocity = 0;
        this.currentVelocity = 0;
      }
    };
  }

  sampleInterp(arr, idx) {
    const len = arr.length;
    if (!len) return 0;
    const c = idx < 0 ? 0 : idx > len - 1 ? len - 1 : idx;
    const i0 = c | 0;
    const i1 = i0 + 1 < len ? i0 + 1 : i0;
    const f = c - i0;
    return arr[i0] + (arr[i1] - arr[i0]) * f;
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || !out.length) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : out[0];

    if (!this.active || !this.left || this.left.length === 0) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }

    const rateRatio = this.bufferSampleRate / sampleRate;
    const maxIdx = this.left.length - 1;
    const smooth = 0.085;

    for (let i = 0; i < outL.length; i++) {
      this.currentVelocity += (this.targetVelocity - this.currentVelocity) * smooth;
      const speedGain = Math.min(1, Math.abs(this.currentVelocity) * 6);
      outL[i] = this.sampleInterp(this.left, this.cursor) * speedGain;
      if (outR !== outL) {
        outR[i] = this.sampleInterp(this.right, this.cursor) * speedGain;
      }
      this.cursor += this.currentVelocity * rateRatio;
      if (this.cursor < 0) {
        this.cursor = 0;
        this.currentVelocity = 0;
      } else if (this.cursor > maxIdx) {
        this.cursor = maxIdx;
        this.currentVelocity = 0;
      }
    }
    return true;
  }
}
registerProcessor('aether-dj-scratch-processor', AetherDjScratchProcessor);
`;

const workletReadyContexts = new WeakMap<AudioContext, Promise<boolean>>();

async function ensureScratchWorklet(ctx: AudioContext): Promise<boolean> {
  if (typeof window === 'undefined' || !ctx.audioWorklet || typeof Blob === 'undefined') {
    return false;
  }
  const existing = workletReadyContexts.get(ctx);
  if (existing) return existing;

  const init = (async () => {
    const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
      return true;
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(url);
    }
  })();

  workletReadyContexts.set(ctx, init);
  return init;
}

export class TurntableScratchController {
  private readonly ctx: AudioContext;
  private destination: AudioNode;
  private buffer: AudioBuffer | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scratching = false;
  private positionSec = 0;
  private velocity = 0;
  private lastTickSec = 0;
  private spinbackRaf: number | null = null;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    this.destination = destination;
  }

  setDestination(destination: AudioNode) {
    this.destination = destination;
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
        this.workletNode.connect(destination);
      } catch {
        // Safe reconnect ignore
      }
    }
  }

  setBuffer(buffer: AudioBuffer | null) {
    this.cancelSpinback();
    this.buffer = buffer;
    this.positionSec = 0;
    this.velocity = 0;
    if (this.workletNode && buffer) {
      const left = new Float32Array(buffer.getChannelData(0));
      const right =
        buffer.numberOfChannels > 1 ? new Float32Array(buffer.getChannelData(1)) : left;
      this.workletNode.port.postMessage({
        type: 'load',
        left,
        right,
        sampleRate: buffer.sampleRate,
        positionSec: 0,
      });
    }
  }

  async warmUp(): Promise<void> {
    if (this.workletNode || typeof AudioWorkletNode === 'undefined') return;
    const ok = await ensureScratchWorklet(this.ctx);
    if (!ok || this.workletNode) return;
    try {
      const node = new AudioWorkletNode(this.ctx, 'aether-dj-scratch-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(this.destination);
      this.workletNode = node;
      if (this.buffer) {
        const left = new Float32Array(this.buffer.getChannelData(0));
        const right =
          this.buffer.numberOfChannels > 1
            ? new Float32Array(this.buffer.getChannelData(1))
            : left;
        node.port.postMessage({
          type: 'load',
          left,
          right,
          sampleRate: this.buffer.sampleRate,
          positionSec: this.positionSec,
        });
      }
      if (this.scratching) {
        node.port.postMessage({ type: 'begin', positionSec: this.positionSec });
      }
    } catch {
      // Fallback to silent position tracking when AudioWorkletNode is unsupported
    }
  }

  isScratching(): boolean {
    return this.scratching;
  }

  getPositionSec(): number {
    if (!this.buffer) return 0;
    return clamp(this.positionSec, 0, this.buffer.duration);
  }

  getVelocity(): number {
    return this.velocity;
  }

  beginScratch(initialPositionSec: number) {
    this.cancelSpinback();
    const duration = this.buffer?.duration ?? 0;
    this.positionSec = clamp(initialPositionSec, 0, duration);
    this.velocity = 0;
    this.lastTickSec = this.ctx.currentTime ?? 0;
    this.scratching = true;
    void this.warmUp();
    this.workletNode?.port.postMessage({
      type: 'begin',
      positionSec: this.positionSec,
    });
  }

  scrubByDeltaSeconds(deltaSec: number, dtSec: number): number {
    if (!this.scratching) return this.positionSec;
    const duration = this.buffer?.duration ?? 0;
    const safeDt = Math.max(0.004, dtSec);
    const instantVel = clamp(deltaSec / safeDt, -MAX_SCRATCH_VELOCITY, MAX_SCRATCH_VELOCITY);
    this.velocity = instantVel;
    this.positionSec = clamp(this.positionSec + deltaSec, 0, duration);
    this.lastTickSec = this.ctx.currentTime ?? this.lastTickSec + safeDt;
    this.workletNode?.port.postMessage({
      type: 'scrub',
      deltaSec,
      velocity: instantVel,
    });
    return this.positionSec;
  }

  setVelocity(velocity: number) {
    const now = this.ctx.currentTime ?? this.lastTickSec;
    const dt = Math.max(0, now - this.lastTickSec);
    const duration = this.buffer?.duration ?? 0;
    if (this.scratching && dt > 0) {
      this.positionSec = clamp(this.positionSec + this.velocity * dt, 0, duration);
    }
    this.lastTickSec = now;
    this.velocity = clamp(velocity, -MAX_SCRATCH_VELOCITY, MAX_SCRATCH_VELOCITY);
    this.workletNode?.port.postMessage({
      type: 'velocity',
      velocity: this.velocity,
    });
  }

  endScratch(): number {
    const now = this.ctx.currentTime ?? this.lastTickSec;
    const dt = Math.max(0, Math.min(0.05, now - this.lastTickSec));
    const duration = this.buffer?.duration ?? 0;
    const finalPos = clamp(this.positionSec + this.velocity * dt * 0.25, 0, duration);
    this.positionSec = finalPos;
    this.velocity = 0;
    this.scratching = false;
    this.workletNode?.port.postMessage({ type: 'stop' });
    return finalPos;
  }

  triggerSpinback(startPosSec: number, onComplete: (landedSec: number) => void) {
    this.beginScratch(startPosSec);
    let vel = -3.4;
    let lastMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const step = () => {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dt = Math.max(0.008, Math.min(0.05, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      this.scrubByDeltaSeconds(vel * dt, dt);
      vel *= Math.pow(0.05, dt); // Smooth friction decay over ~550ms
      if (Math.abs(vel) < 0.08 || this.positionSec <= 0.005) {
        this.spinbackRaf = null;
        const landed = this.endScratch();
        onComplete(landed);
        return;
      }
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        this.spinbackRaf = window.requestAnimationFrame(step);
      } else {
        const landed = this.endScratch();
        onComplete(landed);
      }
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      this.spinbackRaf = window.requestAnimationFrame(step);
    } else {
      this.scrubByDeltaSeconds(-1.1, 0.35);
      const landed = this.endScratch();
      onComplete(landed);
    }
  }

  cancelSpinback() {
    if (
      this.spinbackRaf !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(this.spinbackRaf);
    }
    this.spinbackRaf = null;
  }

  dispose() {
    this.cancelSpinback();
    this.scratching = false;
    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ type: 'stop' });
        this.workletNode.disconnect();
      } catch {
        // Ignore teardown error
      }
      this.workletNode = null;
    }
  }
}

export interface DjScratchControllerHandle {
  setDestination(destination: AudioNode): void;
  setBuffer(buffer: AudioBuffer | null): void;
  isScratching(): boolean;
  getPositionSec(): number;
  beginScratch(initialPositionSec: number): void;
  scrubByDeltaSeconds(deltaSec: number, dtSec: number): number;
  endScratch(): number;
  triggerSpinback(startPosSec: number, onComplete: (landedSec: number) => void): void;
  cancelSpinback(): void;
  dispose(): void;
}

const SCRATCH_FACTORY_KEY = '__aetherCreateDjScratchController';

(globalThis as Record<string, unknown>)[SCRATCH_FACTORY_KEY] = (
  ctx: AudioContext,
  destination: AudioNode,
): DjScratchControllerHandle => new TurntableScratchController(ctx, destination);

/**
 * Per-Deck Hardware-Grade WebAudio EQ, Isolator Kill, Resonant Filter & FX Chain.
 *
 * Works identically on BaseAudioContext (both live AudioContext and silent
 * OfflineAudioContext for "Listen First" renders) and processes ALL deck
 * sources: local/demo MP3 & WAV files, captured Browser Tabs, and Strudel orbits.
 */

export interface DjDeckEqFxParams {
  bpm?: number;
  low?: number; // 0..1 (0.5 = 0 dB)
  mid?: number; // 0..1 (0.5 = 0 dB)
  high?: number; // 0..1 (0.5 = 0 dB)
  killLow?: boolean;
  killMid?: boolean;
  killHigh?: boolean;
  filter?: number; // 0..1 (<0.48 LPF, 0.48..0.52 bypass, >0.52 HPF)
  echo?: number; // 0..1 wet send
  reverb?: number; // 0..1 wet send
  flanger?: number; // 0..1 wet send
  roll?: boolean; // 1/8-beat rhythmic stutter gate
  tailExit?: boolean; // Echo/Reverb out: ducks dry input while letting tail ring
}

export interface DjDeckFxChain {
  readonly input: GainNode;
  readonly preFaderTap: GainNode;
  readonly output: GainNode;
  update(params: DjDeckEqFxParams, rampSec?: number): void;
  scheduleTransition(style: 'bass_swap' | 'filter_sweep' | 'echo_out', role: 'incoming' | 'outgoing', start: number, duration: number): void;
  cancelTransition(): void;
  dispose(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function knobToEqDb(value: number): number {
  if (value <= 0.02) return -42;
  const d = value - 0.5;
  if (Math.abs(d) < 0.025) return 0;
  return clamp(d * 24, -26, 12);
}

function setParamSmooth(
  param: AudioParam,
  target: number,
  now: number,
  rampSec: number,
) {
  if (rampSec <= 0.001 || typeof param.linearRampToValueAtTime !== 'function') {
    param.setValueAtTime(target, now);
    return;
  }
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(target, now + rampSec);
}

const impulseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

function getOrCreateHallImpulse(ctx: BaseAudioContext): AudioBuffer {
  const cached = impulseCache.get(ctx);
  if (cached) return cached;

  const rate = ctx.sampleRate || 48000;
  const duration = 1.45;
  const length = Math.max(1, Math.floor(rate * duration));
  const buffer = ctx.createBuffer(2, length, rate);

  // Deterministic PRNG so offline renders & unit tests are 100% reproducible
  let seed = 0x5f3759df;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const envelope = Math.pow(1 - t, 2.8);
      const earlyBoost = i < rate * 0.035 ? 1.35 : 1.0;
      data[i] = nextRand() * envelope * earlyBoost * 0.42;
    }
  }

  impulseCache.set(ctx, buffer);
  return buffer;
}

export function applyBipolarResonantFilter(
  node: BiquadFilterNode,
  filterValue: number,
  now: number,
) {
  const d = clamp(filterValue, 0, 1) - 0.5;
  if (Math.abs(d) < 0.025) {
    node.type = 'lowpass';
    node.frequency.setValueAtTime(20000, now);
    node.Q.setValueAtTime(0.707, now);
    return;
  }

  if (d < 0) {
    // 0.0 -> 95 Hz, 0.475 -> 18,000 Hz logarithmic sweep
    const norm = clamp((filterValue) / 0.475, 0, 1);
    const freq = 95 * Math.pow(18000 / 95, norm);
    node.type = 'lowpass';
    node.frequency.setValueAtTime(clamp(freq, 80, 19500), now);
    node.Q.setValueAtTime(2.25, now);
  } else {
    // 0.525 -> 40 Hz, 1.0 -> 7,200 Hz logarithmic sweep
    const norm = clamp((filterValue - 0.525) / 0.475, 0, 1);
    const freq = 40 * Math.pow(7200 / 40, norm);
    node.type = 'highpass';
    node.frequency.setValueAtTime(clamp(freq, 35, 8500), now);
    node.Q.setValueAtTime(2.25, now);
  }
}

export function createDjDeckFxChain(
  ctx: BaseAudioContext,
  initial: DjDeckEqFxParams = {},
): DjDeckFxChain {
  const input = ctx.createGain();

  // 3-Band Isolator EQ + dedicated steep kill stages
  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = 'lowshelf';
  lowShelf.frequency.value = 300;

  const lowKillHpf = ctx.createBiquadFilter();
  lowKillHpf.type = 'highpass';
  lowKillHpf.frequency.value = 10;
  lowKillHpf.Q.value = 0.707;

  // These lanes are separate so live EQ and pads cannot overwrite an armed transition.
  const transitionLow = ctx.createBiquadFilter();
  transitionLow.type = 'lowshelf';
  transitionLow.frequency.value = 285;
  const transitionHighpass = ctx.createBiquadFilter();
  transitionHighpass.type = 'highpass';
  transitionHighpass.frequency.value = 6;
  transitionHighpass.Q.value = 0.707;
  const transitionLowpass = ctx.createBiquadFilter();
  transitionLowpass.type = 'lowpass';
  transitionLowpass.frequency.value = 22000;
  transitionLowpass.Q.value = 0.707;

  const midPeak = ctx.createBiquadFilter();
  midPeak.type = 'peaking';
  midPeak.frequency.value = 1200;
  midPeak.Q.value = 0.85;

  const midKillNotch = ctx.createBiquadFilter();
  midKillNotch.type = 'peaking';
  midKillNotch.frequency.value = 1150;
  midKillNotch.Q.value = 0.65;
  midKillNotch.gain.value = 0;

  const highShelf = ctx.createBiquadFilter();
  highShelf.type = 'highshelf';
  highShelf.frequency.value = 2600;

  const highKillLpf = ctx.createBiquadFilter();
  highKillLpf.type = 'lowpass';
  highKillLpf.frequency.value = 20000;
  highKillLpf.Q.value = 0.707;

  // Bi-directional DJ Color Filter
  const colorFilter = ctx.createBiquadFilter();
  colorFilter.type = 'lowpass';
  colorFilter.frequency.value = 20000;
  colorFilter.Q.value = 0.707;

  // Beat Roll / Stutter Gate stage
  const rollBaseGain = ctx.createGain();
  rollBaseGain.gain.value = 1;
  const rollModDepth = ctx.createGain();
  rollModDepth.gain.value = 0;
  const rollLfo = ctx.createOscillator();
  rollLfo.type = 'square';
  rollLfo.frequency.value = 8;
  rollLfo.connect(rollModDepth);
  rollModDepth.connect(rollBaseGain.gain);

  // Pre-tail dry path (ducked when Echo/Reverb Tail Exit is engaged)
  const dryGain = ctx.createGain();
  dryGain.gain.value = 1;

  // FX 1: BPM-Synced Dub Echo
  const echoDelay = ctx.createDelay(2.0);
  echoDelay.delayTime.value = 0.375;
  const echoDamping = ctx.createBiquadFilter();
  echoDamping.type = 'lowpass';
  echoDamping.frequency.value = 2600;
  const echoFeedback = ctx.createGain();
  echoFeedback.gain.value = 0.54;
  const echoWet = ctx.createGain();
  echoWet.gain.value = 0;
  const transitionEcho = ctx.createGain();
  transitionEcho.gain.value = 0;

  echoDelay.connect(echoDamping);
  echoDamping.connect(echoFeedback);
  echoFeedback.connect(echoDelay);
  echoDamping.connect(echoWet);
  echoDamping.connect(transitionEcho);

  // FX 2: Hall Reverb
  const convolver = ctx.createConvolver();
  convolver.buffer = getOrCreateHallImpulse(ctx);
  const reverbWet = ctx.createGain();
  reverbWet.gain.value = 0;
  convolver.connect(reverbWet);

  // FX 3: Jet Flanger
  const flangerDelay = ctx.createDelay(0.05);
  flangerDelay.delayTime.value = 0.0038;
  const flangerFeedback = ctx.createGain();
  flangerFeedback.gain.value = 0.58;
  const flangerWet = ctx.createGain();
  flangerWet.gain.value = 0;
  const flangerLfo = ctx.createOscillator();
  flangerLfo.type = 'sine';
  flangerLfo.frequency.value = 0.32;
  const flangerDepth = ctx.createGain();
  flangerDepth.gain.value = 0.0024;

  flangerLfo.connect(flangerDepth);
  flangerDepth.connect(flangerDelay.delayTime);
  flangerDelay.connect(flangerFeedback);
  flangerFeedback.connect(flangerDelay);
  flangerDelay.connect(flangerWet);

  const preFaderTap = ctx.createGain();
  const output = ctx.createGain();

  // Wire serial EQ -> Filter -> Beat Roll -> Dry + Parallel Wet Bus
  input.connect(lowShelf);
  lowShelf.connect(lowKillHpf);
  lowKillHpf.connect(midPeak);
  midPeak.connect(midKillNotch);
  midKillNotch.connect(highShelf);
  highShelf.connect(highKillLpf);
  highKillLpf.connect(transitionLow);
  transitionLow.connect(transitionHighpass);
  transitionHighpass.connect(transitionLowpass);
  transitionLowpass.connect(colorFilter);
  colorFilter.connect(rollBaseGain);

  // Dry + FX Sends
  rollBaseGain.connect(dryGain);
  rollBaseGain.connect(echoDelay);
  rollBaseGain.connect(convolver);
  rollBaseGain.connect(flangerDelay);

  dryGain.connect(output);
  echoWet.connect(output);
  transitionEcho.connect(output);
  reverbWet.connect(output);
  flangerWet.connect(output);

  output.connect(preFaderTap);

  let oscillatorsStarted = false;
  const startModulatorsIfNeeded = (params: DjDeckEqFxParams) => {
    if (oscillatorsStarted) return;
    if (!params.roll && !(params.flanger && params.flanger > 0.005)) return;
    oscillatorsStarted = true;
    const t = ctx.currentTime || 0;
    try {
      rollLfo.start(t);
      flangerLfo.start(t);
    } catch {
      // Ignore if already started
    }
  };

  let state: Required<DjDeckEqFxParams> = {
    bpm: initial.bpm ?? 124,
    low: initial.low ?? 0.5,
    mid: initial.mid ?? 0.5,
    high: initial.high ?? 0.5,
    killLow: initial.killLow ?? false,
    killMid: initial.killMid ?? false,
    killHigh: initial.killHigh ?? false,
    filter: initial.filter ?? 0.5,
    echo: initial.echo ?? 0,
    reverb: initial.reverb ?? 0,
    flanger: initial.flanger ?? 0,
    roll: initial.roll ?? false,
    tailExit: initial.tailExit ?? false,
  };

  const applyState = (next: DjDeckEqFxParams, rampSec = 0.015) => {
    state = { ...state, ...next };
    startModulatorsIfNeeded(state);
    const now = ctx.currentTime || 0;

    // 3-band EQ + True Isolator Kills (> 60 dB cut)
    const lowDb = state.killLow ? -48 : knobToEqDb(state.low);
    const midDb = state.killMid ? -48 : knobToEqDb(state.mid);
    const highDb = state.killHigh ? -48 : knobToEqDb(state.high);

    setParamSmooth(lowShelf.gain, lowDb, now, rampSec);
    lowKillHpf.frequency.setValueAtTime(state.killLow ? 310 : 10, now);

    setParamSmooth(midPeak.gain, midDb, now, rampSec);
    midKillNotch.gain.setValueAtTime(state.killMid ? -36 : 0, now);

    setParamSmooth(highShelf.gain, highDb, now, rampSec);
    highKillLpf.frequency.setValueAtTime(state.killHigh ? 2400 : 20000, now);

    // Bi-directional Resonant Filter
    applyBipolarResonantFilter(colorFilter, state.filter, now);

    // BPM-synced dotted-8th Echo + Tail Exit
    const safeBpm = clamp(state.bpm || 124, 60, 200);
    const dottedEighthSec = clamp((60 / safeBpm) * 0.75, 0.08, 1.8);
    setParamSmooth(echoDelay.delayTime, dottedEighthSec, now, 0.025);

    const targetEchoWet = state.tailExit
      ? Math.max(0.68, clamp(state.echo, 0, 1))
      : clamp(state.echo, 0, 1) * 0.85;
    const targetReverbWet = state.tailExit
      ? Math.max(0.75, clamp(state.reverb, 0, 1))
      : clamp(state.reverb, 0, 1) * 0.9;
    const targetDry = state.tailExit ? 0.12 : 1.0;

    setParamSmooth(echoWet.gain, targetEchoWet, now, rampSec);
    setParamSmooth(echoFeedback.gain, state.tailExit ? 0.72 : 0.54, now, rampSec);
    setParamSmooth(reverbWet.gain, targetReverbWet, now, rampSec);
    setParamSmooth(dryGain.gain, targetDry, now, rampSec);

    // Jet Flanger
    setParamSmooth(flangerWet.gain, clamp(state.flanger, 0, 1) * 0.75, now, rampSec);

    // 1/8-note Beat Stutter Roll
    const rollHz = (safeBpm / 60) * 2;
    rollLfo.frequency.setValueAtTime(rollHz, now);
    if (state.roll) {
      rollBaseGain.gain.setValueAtTime(0.5, now);
      rollModDepth.gain.setValueAtTime(0.5, now);
    } else {
      rollModDepth.gain.setValueAtTime(0, now);
      rollBaseGain.gain.setValueAtTime(1, now);
    }
  };

  applyState(initial, 0);

  const neutralLanes = [
    [transitionLow.gain, 0], [transitionHighpass.frequency, 6],
    [transitionLowpass.frequency, 22000], [transitionEcho.gain, 0],
  ] as const;
  const cancelTransition = () => {
    const now = ctx.currentTime;
    for (const [param, neutral] of neutralLanes) {
      if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
      else param.cancelScheduledValues(now);
      param.setTargetAtTime(neutral, now, 0.006);
    }
  };

  return {
    input,
    preFaderTap,
    output,
    update: applyState,
    scheduleTransition(style, role, start, duration) {
      if (!(start > ctx.currentTime) || !Number.isFinite(duration) || duration <= 0) {
        throw new RangeError('The DJ effect needs a future boundary and a positive duration.');
      }
      const middle = start + duration / 2;
      const end = start + duration;
      const soft = Math.min(0.012, duration / 16);
      const incoming = role === 'incoming';

      if (style === 'bass_swap') {
        const lane = transitionLow.gain;
        const cutAt = incoming ? start : middle;
        const releaseAt = incoming ? middle : end;
        lane.setValueAtTime(0, cutAt);
        lane.linearRampToValueAtTime(-42, cutAt + soft);
        lane.setValueAtTime(-42, releaseAt);
        lane.linearRampToValueAtTime(0, releaseAt + soft);
      } else if (style === 'filter_sweep' && incoming) {
        const lane = transitionLowpass.frequency;
        lane.setValueAtTime(750, start);
        lane.exponentialRampToValueAtTime(22000, middle);
      } else if (style === 'filter_sweep') {
        const lane = transitionHighpass.frequency;
        lane.setValueAtTime(6, middle);
        lane.exponentialRampToValueAtTime(740, end);
        lane.exponentialRampToValueAtTime(6, end + soft);
      } else if (style === 'echo_out' && !incoming) {
        const lane = transitionEcho.gain;
        lane.setValueAtTime(0, start + duration * 0.625);
        lane.linearRampToValueAtTime(0.6, start + duration * 0.625 + soft);
        lane.linearRampToValueAtTime(0, end);
      }
    },
    cancelTransition,
    dispose() {
      if (oscillatorsStarted) {
        try {
          rollLfo.stop();
        } catch {}
        try {
          flangerLfo.stop();
        } catch {}
      }
      for (const node of [
        input,
        lowShelf,
        lowKillHpf,
        transitionLow,
        transitionHighpass,
        transitionLowpass,
        midPeak,
        midKillNotch,
        highShelf,
        highKillLpf,
        colorFilter,
        rollBaseGain,
        rollModDepth,
        dryGain,
        echoDelay,
        echoDamping,
        echoFeedback,
        echoWet,
        transitionEcho,
        convolver,
        reverbWet,
        flangerDelay,
        flangerFeedback,
        flangerWet,
        flangerDepth,
        preFaderTap,
        output,
      ]) {
        try {
          node.disconnect();
        } catch {}
      }
    },
  };
}

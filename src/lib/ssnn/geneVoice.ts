import { SSNN_GENE_ROOT_MAX, SSNN_GENE_ROOT_MIN, type SsnnGenePatch } from './genes';

const TAU = Math.PI * 2;
const MIN_RATE = 8000;
const MAX_RATE = 192000;
const MAX_DURATION = 2;

export const SSNN_GENE_PREVIEW_VELOCITY = 0.85;

interface RenderOptions {
    sampleRate: number;
    duration: number;
    frequency?: number;
    velocity?: number;
    spike?: number;
}

export function getSsnnGeneEnvelope(patch: SsnnGenePatch) {
    const { attack, decay, sustain, release } = patch.genes;
    const drum = patch.kind === 'drum';
    const attackSeconds = 0.001 * 200 ** attack;
    const decaySeconds = drum ? 0.012 * 100 ** decay : 0.016 * 38 ** decay;
    return {
        attackSeconds,
        decaySeconds,
        holdSeconds: drum ? 0 : 0.16,
        sustain: drum ? sustain * 0.38 : sustain,
        releaseSeconds: 0.006 * 100 ** release,
    };
}

function echoSeconds(spread: number) {
    return 0.016 + spread * 0.094;
}

export function getSsnnGeneVoiceDuration(patch: SsnnGenePatch) {
    const envelope = getSsnnGeneEnvelope(patch);
    const note = envelope.attackSeconds + envelope.decaySeconds + envelope.holdSeconds + envelope.releaseSeconds;
    const tail = patch.genes.wet > 0 ? echoSeconds(patch.genes.spread) * 4 : 0;
    return Math.min(MAX_DURATION, note + tail);
}

function smoothStepAtWrap(phase: number, step: number) {
    if (phase < step) {
        const t = phase / step;
        return 2 * t - t * t - 1;
    }
    if (phase > 1 - step) {
        const t = (phase - 1) / step;
        return 2 * t + t * t + 1;
    }
    return 0;
}

function oscillator(phase: number, step: number, shape: number) {
    const triangle = 1 - 4 * Math.abs(phase - 0.5);
    if (shape <= 1 / 3) {
        const weight = shape * 3;
        return Math.sin(TAU * phase) * (1 - weight) + triangle * weight;
    }
    const wrap = smoothStepAtWrap(phase, step);
    const saw = 2 * phase - 1 - wrap;
    if (shape <= 2 / 3) {
        const weight = shape * 3 - 1;
        return triangle * (1 - weight) + saw * weight;
    }
    const pulsePhase = phase < 0.5 ? phase + 0.5 : phase - 0.5;
    const pulse = (phase < 0.5 ? -1 : 1) - wrap + smoothStepAtWrap(pulsePhase, step);
    const weight = shape * 3 - 2;
    return saw * (1 - weight) + pulse * weight;
}

/** The same bounded, seeded mono voice is used for search, audition and live playback. */
export function renderSsnnGene(patch: SsnnGenePatch, options: RenderOptions) {
    const sampleRate = Math.round(Math.min(MAX_RATE, Math.max(MIN_RATE, Number.isFinite(options.sampleRate) ? options.sampleRate : 44100)));
    const seconds = Number.isFinite(options.duration) ? Math.min(MAX_DURATION, options.duration) : getSsnnGeneVoiceDuration(patch);
    const buffer = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
    const gene = patch.genes;
    const drum = patch.kind === 'drum';
    const envelope = getSsnnGeneEnvelope(patch);
    const attack = Math.max(1, Math.round(envelope.attackSeconds * sampleRate));
    const decay = Math.max(1, Math.round(envelope.decaySeconds * sampleRate));
    const hold = Math.round(envelope.holdSeconds * sampleRate);
    const release = Math.max(1, Math.round(envelope.releaseSeconds * sampleRate));
    const decayEnd = attack + decay;
    const releaseStart = decayEnd + hold;
    const noteEnd = releaseStart + release;
    const requestedFrequency = options.frequency ?? patch.rootHz;
    const frequency = Math.min(SSNN_GENE_ROOT_MAX, Math.max(SSNN_GENE_ROOT_MIN, Number.isFinite(requestedFrequency) ? requestedFrequency : patch.rootHz));
    const step = frequency / sampleRate;
    const requestedVelocity = options.velocity ?? SSNN_GENE_PREVIEW_VELOCITY;
    const velocity = Number.isFinite(requestedVelocity) ? Math.max(0, Math.min(1, requestedVelocity)) : SSNN_GENE_PREVIEW_VELOCITY;
    const strength = options.spike ?? 0.5;
    const spikeOffset = Number.isFinite(strength) ? (Math.min(1, Math.max(0, strength)) - 0.5) * gene.neural : 0;
    const cutoff = Math.min(0.43 * sampleRate, 100 * 150 ** gene.cutoff * 2 ** (spikeOffset * 1.5));
    const angle = TAU * cutoff / sampleRate;
    const cosine = Math.cos(angle);
    const q = 0.65 + gene.resonance * gene.resonance * 3.45;
    const alpha = Math.sin(angle) / (2 * q);
    const denominator = 1 + alpha;
    const b0 = (1 - cosine) * 0.5 / denominator;
    const a1 = -2 * cosine / denominator;
    const a2 = (1 - alpha) / denominator;
    const drive = 1 + gene.drive * 2.4;
    const carrierMix = 1 - gene.mix;
    const feedback = gene.wet * 0.4;
    const dryMix = 1 - gene.wet * 0.28;
    const echo = Math.max(1, Math.round(echoSeconds(gene.spread) * sampleRate));
    const fade = Math.max(1, Math.round(0.004 * sampleRate));
    const fadeStart = Math.max(0, buffer.length - fade);
    const fmRatio = 0.5 * 16 ** gene.fmRatio;
    const fmDepth = gene.fm * (2.6 + spikeOffset);
    const sweepDecay = Math.exp(-1 / (sampleRate * (drum ? 0.024 : 0.037)));
    let sweep = 2 ** ((drum ? 30 : 7) * gene.pitchSweep ** 2 / 12) - 1;
    let phase = 0, modPhase = 0, secondPhase = 0;
    let previousNoise = 0, filterA = 0, filterB = 0;
    let random = patch.seed >>> 0;

    for (let i = 0; i < buffer.length; i++) {
        let shaped = 0;
        if (i < noteEnd) {
            let amplitude: number;
            if (i < attack) {
                amplitude = i / attack;
            } else if (i < decayEnd) {
                const tail = 1 - (i - attack) / decay;
                amplitude = envelope.sustain + (1 - envelope.sustain) * (drum ? tail * tail * tail : tail * tail);
            } else if (i < releaseStart) {
                amplitude = envelope.sustain;
            } else {
                const tail = 1 - (i - releaseStart) / release;
                amplitude = envelope.sustain * tail * tail;
            }

            const jump = Math.min(0.44, step * (1 + sweep));
            phase += jump;
            phase -= Math.floor(phase);
            modPhase += Math.min(0.45, jump * fmRatio);
            modPhase -= Math.floor(modPhase);
            secondPhase += Math.min(0.44, jump * 2);
            secondPhase -= Math.floor(secondPhase);
            sweep *= sweepDecay;

            const offset = fmDepth * Math.sin(TAU * modPhase) / TAU;
            const warped = phase + offset;
            const carrier = oscillator(warped - Math.floor(warped), jump, gene.shape);
            const second = Math.sin(TAU * secondPhase);
            random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
            const noise = random / 0x80000000 - 1;
            const coloredNoise = drum ? (noise - 0.6 * previousNoise) * 0.93 : noise;
            previousNoise = noise;
            const tone = carrier * carrierMix + second * gene.mix;
            const input = (tone * (1 - gene.noise) + coloredNoise * gene.noise) * amplitude;
            const filtered = b0 * input + filterA;
            filterA = 2 * b0 * input - a1 * filtered + filterB;
            filterB = b0 * input - a2 * filtered;
            shaped = drive * filtered / (1 + gene.drive * 2.0 * Math.abs(filtered));
        }
        const delayed = i >= echo ? feedback * buffer[i - echo] : 0;
        const sample = Math.max(-0.98, Math.min(0.98, shaped * 0.62 * velocity * dryMix + delayed));
        buffer[i] = i < fadeStart ? sample : sample * Math.max(0, (buffer.length - i - 1) / fade);
    }
    return buffer;
}

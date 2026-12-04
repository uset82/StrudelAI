import type { AmbienceType, VoiceEffectSettings } from './types';

export type RenderAmbience = { type: AmbienceType; volume: number };

function randomSource(seed: number) {
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2147483648 - 1;
    };
}

/** Stable noise and envelopes make a rendered take repeatable across previews and exports. */
function ambienceLoop(ctx: BaseAudioContext, kind: AmbienceType | 'noise') {
    const rate = ctx.sampleRate;
    const buffer = ctx.createBuffer(1, 4 * rate, rate);
    const data = buffer.getChannelData(0);
    const noise = randomSource(0x2048);
    let low = 0;
    for (let i = 0; i < data.length; i++) {
        const t = i / rate, white = noise();
        low += 0.035 * (white - low);
        const wave = (hz: number) => Math.sin(2 * Math.PI * hz * t);
        switch (kind) {
            case 'electronic_hum': data[i] = 0.2 * wave(60) + 0.06 * wave(120); break;
            case 'space_ambience': data[i] = (wave(82.5) + wave(83.25)) * 0.1; break;
            case 'siren': data[i] = 0.2 * Math.sin(2 * Math.PI * 650 * t + 220 * wave(0.5)); break;
            case 'alarm': data[i] = (t % 0.8 < 0.31 ? 0.18 : 0) * wave(950); break;
            case 'relay_clicks': data[i] = white * 0.7 * Math.exp(-180 * (t % 0.8)); break;
            case 'glitch_particles': data[i] = white * 0.6 * Math.exp(-120 * (t % 0.25)); break;
            case 'robotic_servo': data[i] = 0.15 * Math.sin(2 * Math.PI * 180 * t + 14 * wave(4)); break;
            case 'capacitor_charge': data[i] = 0.12 * Math.sin(2 * Math.PI * (180 * t + 42 * t * t)); break;
            case 'thunder': data[i] = low * Math.exp(-1.6 * (t % 2)); break;
            case 'fire': data[i] = low * 0.7 + (white > 0.997 ? 0.35 : 0); break;
            case 'forest': data[i] = low * 0.6 + Math.max(0, wave(0.5)) ** 12 * wave(2400) * 0.06; break;
            case 'wind': data[i] = low * (0.5 + 0.4 * wave(0.25)); break;
            case 'cave': data[i] = low * 0.3 + wave(46) * 0.06; break;
            case 'mechanical_noise': data[i] = low * 0.65 + wave(85) * 0.06; break;
            case 'rain': data[i] = 0.22 * white + 0.4 * low; break;
            default: data[i] = white * 0.18;
        }
    }
    // Avoid a discontinuity on repeat.
    const fade = Math.round(0.008 * rate);
    for (let i = 0; i < fade; i++) {
        data[i] *= i / fade;
        data[data.length - 1 - i] *= i / fade;
    }
    return buffer;
}

export function voiceTailSeconds(s: VoiceEffectSettings) {
    const delay = s.delay > 0 ? 0.25 * Math.ceil(Math.log(0.001 / s.delay) / Math.log(0.3)) : 0;
    return Math.max(0, delay) + (s.reverb > 0 ? 1.55 : 0) + (s.chorus || s.vibrato ? 0.025 : 0);
}

const registered = new WeakMap<BaseAudioContext, Promise<void>>();
/** Build the same native DSP topology in real-time and offline contexts. */
export async function createVoiceEffects(ctx: BaseAudioContext, s: VoiceEffectSettings, destination: AudioNode, ambience?: RenderAmbience) {
    if (!registered.has(ctx)) registered.set(ctx, ctx.audioWorklet.addModule('/worklets/voice/dynamics.js'));
    await registered.get(ctx);
    const sources: (AudioBufferSourceNode | OscillatorNode)[] = [];
    const nodes: AudioNode[] = [];
    const keep = <T extends AudioNode>(node: T): T => { nodes.push(node); return node; };
    const gain = (value: number) => { const g = keep(ctx.createGain()); g.gain.value = value; return g; };
    const filter = (type: BiquadFilterType, hz: number, q: number, db = 0) => {
        const f = keep(ctx.createBiquadFilter()); f.type = type; f.frequency.value = hz; f.Q.value = q; f.gain.value = db; return f;
    };
    const input = gain(1), mix = gain(s.gain);
    input.connect(gain(1 - s.wetDry)).connect(mix);
    let last: AudioNode = input.connect(filter('highpass', s.lowCut, 0.707)).connect(filter('lowpass', s.highCut, 0.707));
    if (s.eqDb) last = last.connect(filter('peaking', s.eqHz, s.eqQ, s.eqDb));
    const saturate = s.distortion || s.bitcrusher;
    if (saturate) {
        const shaper = keep(ctx.createWaveShaper());
        const curve = new Float32Array(8193);
        const drive = 1 + 10 * s.distortion;
        const levels = Math.pow(2, 15 - 12 * s.bitcrusher);
        for (let i = 0; i < curve.length; i++) {
            const x = 2 * i / (curve.length - 1) - 1;
            const driven = x + s.distortion * (Math.tanh(x * drive) / Math.tanh(drive) - x);
            curve[i] = driven + s.bitcrusher * (Math.round(driven * levels) / levels - driven);
        }
        shaper.curve = curve;
        last = last.connect(shaper);
    }
    const lfo = (hz: number, depth: number, param: AudioParam) => {
        const osc = keep(ctx.createOscillator());
        osc.frequency.value = hz; osc.connect(gain(depth)).connect(param); sources.push(osc);
    };
    if (s.chorus || s.vibrato) {
        const delay = keep(ctx.createDelay(0.05)); delay.delayTime.value = 0.009;
        lfo(1.5, s.chorus * 0.003, delay.delayTime); lfo(5.4, s.vibrato * 0.004, delay.delayTime);
        const blend = gain(1); last.connect(gain(1 - Math.max(s.chorus, s.vibrato))).connect(blend);
        last.connect(delay).connect(gain(Math.max(s.chorus, s.vibrato))).connect(blend); last = blend;
    }
    if (s.tremolo) {
        const trem = gain(1 - s.tremolo / 2); lfo(5, s.tremolo / 2, trem.gain); last = last.connect(trem);
    }
    if (s.delay) {
        const echo = keep(ctx.createDelay(1)); echo.delayTime.value = 0.25;
        const blend = gain(1); last.connect(blend); last.connect(echo).connect(gain(s.delay)).connect(blend);
        echo.connect(gain(0.3)).connect(echo); last = blend;
    }
    if (s.reverb) {
        const convolver = keep(ctx.createConvolver());
        const impulse = ctx.createBuffer(2, Math.round(ctx.sampleRate * 1.5), ctx.sampleRate);
        const noise = randomSource(137);
        for (let ch = 0; ch < 2; ch++) {
            const ir = impulse.getChannelData(ch);
            for (let i = 0; i < ir.length; i++) ir[i] = noise() * (1 - i / ir.length) ** 3;
        }
        convolver.buffer = impulse;
        const blend = gain(1); last.connect(blend); last.connect(convolver).connect(gain(s.reverb)).connect(blend); last = blend;
    }
    last.connect(gain(s.wetDry)).connect(mix);
    function bed(kind: AmbienceType | 'noise', level: number) {
        const player = keep(ctx.createBufferSource()); player.buffer = ambienceLoop(ctx, kind); player.loop = true;
        player.connect(gain(level)).connect(mix); sources.push(player);
    }
    if (s.noiseLayer) bed('noise', s.noiseLayer * s.wetDry);
    if (ambience && ambience.type !== 'none' && ambience.volume > 0) bed(ambience.type, ambience.volume);
    const dynamics = keep(new AudioWorkletNode(ctx, 'voice-dynamics', {
        numberOfOutputs: 1, outputChannelCount: [2],
        processorOptions: { compression: s.compression, deEss: s.deEss, ceilingDb: s.ceilingDb, width: s.stereoWidth },
    }));
    mix.connect(dynamics).connect(destination);
    return {
        input,
        start(when: number, duration?: number) {
            for (const source of sources) {
                source.start(when);
                if (duration !== undefined) source.stop(when + duration);
            }
        },
        dispose() {
            for (const source of sources) { try { source.stop(); } catch {} }
            dynamics.port.postMessage('dispose');
            for (const node of nodes) node.disconnect();
        },
    };
}

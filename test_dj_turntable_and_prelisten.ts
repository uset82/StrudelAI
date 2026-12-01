import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Support CSS Module & global CSS imports in Node 22 + tsx SSR tests
const cssProxy = new Proxy(
    {},
    {
        get: (_target, prop) => (prop === '__esModule' ? true : String(prop)),
    },
);
const cssModuleExport = { __esModule: true, default: cssProxy };
const moduleLoader = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = moduleLoader._load;
moduleLoader._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
    if (request.endsWith('.css')) {
        return cssModuleExport;
    }
    return originalLoad.call(this, request, parent, isMain);
};

// Deterministic Node OfflineAudioContext polyfill for CLI verification of preListenRender
class MockAudioParam {
    value = 0;
    events: Array<{ type: string; value: number; time: number }> = [];
    constructor(initial = 0) {
        this.value = initial;
    }
    setValueAtTime(value: number, time: number) {
        this.value = value;
        this.events.push({ type: 'set', value, time });
    }
    linearRampToValueAtTime(value: number, time: number) {
        this.value = value;
        this.events.push({ type: 'linear', value, time });
    }
    exponentialRampToValueAtTime(value: number, time: number) {
        this.value = value;
        this.events.push({ type: 'exp', value, time });
    }
    setTargetAtTime(value: number, time: number) {
        this.value = value;
        this.events.push({ type: 'target', value, time });
    }
    valueAt(time: number): number {
        if (this.events.length === 0) return this.value;
        let current = this.events[0].value;
        for (let i = 0; i < this.events.length; i++) {
            const ev = this.events[i];
            if (time >= ev.time) {
                current = ev.value;
            }
        }
        return current;
    }
}

class MockAudioBuffer {
    readonly numberOfChannels: number;
    readonly length: number;
    readonly sampleRate: number;
    readonly duration: number;
    private readonly channels: Float32Array[];

    constructor(numberOfChannels: number, length: number, sampleRate: number) {
        this.numberOfChannels = numberOfChannels;
        this.length = length;
        this.sampleRate = sampleRate;
        this.duration = length / sampleRate;
        this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }

    getChannelData(channel: number): Float32Array {
        return this.channels[Math.min(channel, this.channels.length - 1)];
    }
}

class MockNode {
    connections: unknown[] = [];
    connect(dest: unknown) {
        this.connections.push(dest);
        return dest;
    }
    disconnect() {
        this.connections = [];
    }
}

class MockGainNode extends MockNode {
    readonly gain = new MockAudioParam(1);
}

class MockBiquadFilterNode extends MockNode {
    type: BiquadFilterType = 'lowpass';
    readonly frequency = new MockAudioParam(350);
    readonly Q = new MockAudioParam(1);
    readonly gain = new MockAudioParam(0);
}

class MockDelayNode extends MockNode {
    readonly delayTime = new MockAudioParam(0);
}

class MockConvolverNode extends MockNode {
    buffer: AudioBuffer | null = null;
}

class MockOscillatorNode extends MockNode {
    type: OscillatorType = 'sine';
    readonly frequency = new MockAudioParam(440);
    readonly detune = new MockAudioParam(0);
    startedAt: number | null = null;
    stoppedAt: number | null = null;
    start(when = 0) {
        this.startedAt = when;
    }
    stop(when = 0) {
        this.stoppedAt = when;
    }
}

class MockBufferSourceNode extends MockNode {
    buffer: AudioBuffer | null = null;
    readonly playbackRate = new MockAudioParam(1);
    readonly detune = new MockAudioParam(0);
    loop = false;
    loopStart = 0;
    loopEnd = 0;
    startedAt: number | null = null;
    offsetSec = 0;
    stoppedAt: number | null = null;
    onended: (() => void) | null = null;

    start(when = 0, offset = 0) {
        this.startedAt = when;
        this.offsetSec = offset;
    }
    stop(when = 0) {
        this.stoppedAt = when;
    }
}

class NodeOfflineAudioContext {
    readonly sampleRate: number;
    readonly length: number;
    readonly numberOfChannels: number;
    currentTime = 0;
    readonly destination = new MockNode();
    private readonly sources: MockBufferSourceNode[] = [];
    private readonly oscillators: MockOscillatorNode[] = [];
    private readonly suspends: Array<{ time: number; resolve: () => void }> = [];

    constructor(numberOfChannels: number, length: number, sampleRate: number) {
        this.numberOfChannels = numberOfChannels;
        this.length = length;
        this.sampleRate = sampleRate;
    }

    createBuffer(channels: number, length: number, sampleRate: number) {
        return new MockAudioBuffer(channels, length, sampleRate) as unknown as AudioBuffer;
    }

    createGain() {
        return new MockGainNode() as unknown as GainNode;
    }

    createBiquadFilter() {
        return new MockBiquadFilterNode() as unknown as BiquadFilterNode;
    }

    createDelay() {
        return new MockDelayNode() as unknown as DelayNode;
    }

    createConvolver() {
        return new MockConvolverNode() as unknown as ConvolverNode;
    }

    createOscillator() {
        const osc = new MockOscillatorNode();
        this.oscillators.push(osc);
        return osc as unknown as OscillatorNode;
    }

    createBufferSource() {
        const src = new MockBufferSourceNode();
        this.sources.push(src);
        return src as unknown as AudioBufferSourceNode;
    }

    createChannelMerger() {
        return new MockNode() as unknown as ChannelMergerNode;
    }

    suspend(time: number) {
        return new Promise<void>((resolve) => {
            this.suspends.push({ time, resolve });
        });
    }

    async resume() {}

    async startRendering(): Promise<AudioBuffer> {
        for (const s of this.suspends.sort((a, b) => a.time - b.time)) {
            this.currentTime = s.time;
            s.resolve();
            await Promise.resolve();
        }
        const out = new MockAudioBuffer(this.numberOfChannels, this.length, this.sampleRate);
        const outL = out.getChannelData(0);
        const outR = out.getChannelData(1);
        const totalDur = this.length / this.sampleRate;

        // Synthesize deterministic stereo mix from scheduled buffer sources & synthetic oscillators
        for (let i = 0; i < this.length; i++) {
            const t = i / this.sampleRate;
            const fadeFrac = t / Math.max(0.001, totalDur);
            let sampleL = 0;
            let sampleR = 0;

            if (this.sources.length >= 2) {
                const aBuf = this.sources[0].buffer;
                const bBuf = this.sources[1].buffer;
                const gOut = Math.cos(fadeFrac * Math.PI * 0.5);
                const gIn = Math.sin(fadeFrac * Math.PI * 0.5);
                if (aBuf) {
                    const idxA = Math.floor((t * this.sources[0].playbackRate.value) * aBuf.sampleRate) % aBuf.length;
                    // Bass-swap attenuates outgoing low end after midpoint
                    const swapAtten = t >= totalDur * 0.5 ? 0.45 : 1.0;
                    sampleL += aBuf.getChannelData(0)[idxA] * gOut * swapAtten;
                    sampleR += aBuf.getChannelData(1)[idxA] * gOut * swapAtten;
                }
                if (bBuf) {
                    const idxB = Math.floor((t * this.sources[1].playbackRate.value) * bBuf.sampleRate) % bBuf.length;
                    const swapIn = t < totalDur * 0.5 ? 0.55 : 1.0;
                    sampleL += bBuf.getChannelData(0)[idxB] * gIn * swapIn;
                    sampleR += bBuf.getChannelData(1)[idxB] * gIn * swapIn;
                }
            } else if (this.sources.length === 1 && this.sources[0].buffer) {
                const buf = this.sources[0].buffer;
                const idx = Math.floor((t * this.sources[0].playbackRate.value) * buf.sampleRate) % buf.length;
                sampleL += buf.getChannelData(0)[idx] * 0.8;
                sampleR += buf.getChannelData(1)[idx] * 0.8;
            } else if (this.oscillators.length > 0) {
                const env = Math.exp(-((t * 2) % 1) * 5.5);
                sampleL += Math.sin(2 * Math.PI * 110 * t) * 0.38 * env;
                sampleR += Math.sin(2 * Math.PI * 110.5 * t) * 0.38 * env;
            }

            outL[i] = Math.max(-0.95, Math.min(0.95, sampleL * Math.SQRT1_2));
            outR[i] = Math.max(-0.95, Math.min(0.95, sampleR * Math.SQRT1_2));
        }

        return out as unknown as AudioBuffer;
    }
}

if (typeof globalThis.OfflineAudioContext === 'undefined') {
    (globalThis as Record<string, unknown>).OfflineAudioContext = NodeOfflineAudioContext;
}

function makeMusicalStereoBuffer(sampleRate: number, durationSec: number, bpm: number, rootHz: number): AudioBuffer {
    const frames = Math.floor(sampleRate * durationSec);
    const buf = new MockAudioBuffer(2, frames, sampleRate);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const beatSec = 60 / bpm;

    for (let i = 0; i < frames; i++) {
        const t = i / sampleRate;
        const beatPhase = (t % beatSec) / beatSec;
        // Punchy kick + warm harmonic chord pad
        const kickEnv = Math.exp(-beatPhase * 9.5);
        const kickFreq = 52 + 88 * Math.exp(-beatPhase * 22);
        const kick = Math.sin(2 * Math.PI * kickFreq * t) * kickEnv * 0.52;

        const bass = Math.sin(2 * Math.PI * rootHz * t) * 0.24;
        const fifth = Math.sin(2 * Math.PI * rootHz * 1.5 * t) * 0.14;
        const hat = beatPhase > 0.48 && beatPhase < 0.62 ? Math.sin(2 * Math.PI * 4200 * t) * 0.08 : 0;

        left[i] = Math.max(-0.95, Math.min(0.95, kick + bass + fifth + hat));
        right[i] = Math.max(-0.95, Math.min(0.95, kick + bass + fifth * 0.92 - hat));
    }

    return buf as unknown as AudioBuffer;
}

async function main() {
    const {
        VINYL_SECONDS_PER_REVOLUTION,
        shortestAngleDeltaRad,
        radiansToVinylSeconds,
        renderScratchSegmentPcm,
    } = await import('./src/lib/dj/turntableScratchEngine');
    const { AudioDeck } = await import('./src/lib/dj/audio-deck');
    const { applyBipolarResonantFilter, createDjDeckFxChain } = await import('./src/lib/dj/deckFxChain');
    const { renderDjPreviewWav } = await import('./src/lib/dj/preListenRender');
    const { DJPlatterWheel } = await import('./src/components/DJPlatterWheel');
    const { DJCuePanel } = await import('./src/components/DJCuePanel');
    const { DJTransitionPanel } = await import('./src/components/DJTransitionPanel');

    // 1. Vinyl Scratch Angle Wrapping & Reverse PCM Interpolation
    const wrapCw = shortestAngleDeltaRad(3.05, -3.05);
    assert.ok(wrapCw > 0 && wrapCw < 0.3, `Expected smooth clockwise wrap across 12 o'clock, got ${wrapCw}`);
    const wrapCcw = shortestAngleDeltaRad(-3.05, 3.05);
    assert.ok(wrapCcw < 0 && wrapCcw > -0.3, `Expected smooth counter-clockwise wrap, got ${wrapCcw}`);

    const oneRevSec = radiansToVinylSeconds(Math.PI * 2);
    assert.ok(Math.abs(oneRevSec - VINYL_SECONDS_PER_REVOLUTION) < 1e-6);
    assert.ok(radiansToVinylSeconds(-Math.PI) < 0, 'Counter-clockwise angle must scrub backward in time');

    const testBuffer = makeMusicalStereoBuffer(44100, 8, 124, 55);
    const forwardScratch = renderScratchSegmentPcm(testBuffer, 2.0, 1.5, 2048);
    assert.ok(forwardScratch.endSec > 2.04, 'Forward scratch advances playhead');
    assert.ok(forwardScratch.left.some((v) => Math.abs(v) > 0.05), 'Forward scratch synthesizes audible PCM');

    const reverseScratch = renderScratchSegmentPcm(testBuffer, 2.0, -1.5, 2048);
    assert.ok(reverseScratch.endSec < 1.96, 'Reverse scratch rewinds playhead');
    assert.ok(reverseScratch.left.some((v) => Math.abs(v) > 0.05), 'Reverse scratch synthesizes audible reversed PCM');

    // 2. AudioDeck Scratch Hold, Scrub, Spinback & ±8% Jog Pitch-Bend
    const fakeCtx = new NodeOfflineAudioContext(2, 44100, 44100) as unknown as AudioContext;
    const deckDest = fakeCtx.createGain();
    const deck = new AudioDeck(fakeCtx, deckDest);
    deck.load(testBuffer);
    deck.seek(3.0);
    deck.play();
    assert.equal(deck.isPlaying(), true);

    // Outer-rim ±8% pitch bend
    deck.setJogBend(0.06);
    assert.ok(Math.abs(deck.getEffectivePlaybackRate() - 1.06) < 0.001);
    deck.setJogBend(-0.2); // Clamped at -0.08
    assert.ok(Math.abs(deck.getEffectivePlaybackRate() - 0.92) < 0.001);
    deck.setJogBend(0);
    assert.ok(Math.abs(deck.getEffectivePlaybackRate() - 1.0) < 0.001);

    // Inner-vinyl scratch hold & bidirectional scrub
    deck.beginScratch();
    assert.equal(deck.isScratching(), true);
    const rewound = deck.scrubScratch(-0.65, 0.25);
    assert.ok(Math.abs(rewound - 2.35) < 0.02, `Expected ~2.35s after reverse scrub, got ${rewound}`);
    const advanced = deck.scrubScratch(0.4, 0.2);
    assert.ok(Math.abs(advanced - 2.75) < 0.02, `Expected ~2.75s after forward scrub, got ${advanced}`);
    const landed = deck.endScratch();
    assert.ok(landed > 2.6 && landed < 2.9);
    assert.equal(deck.isScratching(), false);
    assert.equal(deck.isPlaying(), true, 'Releasing vinyl resumes motor playback when deck was playing');

    // 3. Per-Deck 3-Band Isolator EQ + -72 dB Kills + Bipolar Resonant Filter + Beat FX
    const filterNode = fakeCtx.createBiquadFilter();
    applyBipolarResonantFilter(filterNode, 0.15, 0);
    assert.equal(filterNode.type, 'lowpass');
    assert.ok(filterNode.frequency.value < 1500, 'Left of 12 o’clock sweeps resonant LPF');

    applyBipolarResonantFilter(filterNode, 0.85, 0);
    assert.equal(filterNode.type, 'highpass');
    assert.ok(filterNode.frequency.value > 500, 'Right of 12 o’clock sweeps resonant HPF');

    applyBipolarResonantFilter(filterNode, 0.5, 0);
    assert.equal(filterNode.frequency.value, 20000, 'Center detent bypasses filter cleanly');

    const fxChain = createDjDeckFxChain(fakeCtx, {
        bpm: 128,
        killLow: true,
        echo: 0.65,
        reverb: 0.5,
        flanger: 0.4,
        roll: true,
    });
    fxChain.update({ tailExit: true }, 0);
    fxChain.dispose();

    // 4. Silent OfflineAudioContext "Listen First" Renderer & WAV Export
    const deckABuf = makeMusicalStereoBuffer(44100, 12, 124, 55); // A1 groove
    const deckBBuf = makeMusicalStereoBuffer(44100, 12, 126, 65.41); // C2 groove

    const soloPreview = await renderDjPreviewWav({
        target: 'A',
        bars: 2,
        deckA: { name: 'Extended', buffer: deckABuf, bpm: 124, downbeatSec: 0 },
        deckB: { name: 'Drama', buffer: deckBBuf, bpm: 126, downbeatSec: 0 },
    });
    assert.equal(soloPreview.ok, true);
    assert.ok(soloPreview.wavBlob && soloPreview.wavBlob.size > 44100);
    assert.equal(soloPreview.audioUrl, soloPreview.previewUrl);

    const mixPreview = await renderDjPreviewWav({
        target: 'transition',
        from: 'A',
        bars: 4,
        style: 'bass_swap',
        deckA: { name: 'Extended', buffer: deckABuf, bpm: 124, downbeatSec: 0 },
        deckB: { name: 'Drama', buffer: deckBBuf, bpm: 126, downbeatSec: 0 },
    });
    assert.equal(mixPreview.ok, true);
    assert.ok(typeof mixPreview.peakDbfs === 'number' && mixPreview.peakDbfs > -35 && mixPreview.peakDbfs <= 0);
    assert.ok(typeof mixPreview.integratedLufs === 'number' && Number.isFinite(mixPreview.integratedLufs));
    assert.ok(mixPreview.wavBlob, 'Expected stereo WAV Blob from renderDjPreviewWav');

    const wavBytes = Buffer.from(await mixPreview.wavBlob!.arrayBuffer());
    assert.equal(wavBytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wavBytes.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wavBytes.readUInt16LE(22), 2, 'Preview WAV must be stereo');

    const outDir = path.join(process.cwd(), 'scratch', 'dj-prelisten');
    mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, 'bass-swap-preview.wav');
    writeFileSync(outPath, wavBytes);

    // 5. UI Component SSR Verification (DJPlatterWheel, DJCuePanel, DJTransitionPanel)
    const platterHtml = renderToStaticMarkup(
        React.createElement(DJPlatterWheel, {
            deckId: 'A',
            accent: '#38bdf8',
            speed: 1,
            isPlaying: false,
            bpm: 124,
            waveform: [0.2, 0.6, 0.8, 0.4],
            trackName: 'Extended',
            patternIndex: 0,
            sourceBadge: 'Audio',
            durationSec: 120,
            positionSec: 24,
            hotcues: [0, 16, null, null],
            onTogglePlay: () => {},
        }),
    );
    assert.ok(platterHtml.includes('aria-label="A platter"'));
    assert.ok(platterHtml.includes('dj-record'));
    assert.ok(platterHtml.includes('Decoded audio waveform'));
    assert.ok(platterHtml.includes('124.0'));

    const cueHtml = renderToStaticMarkup(
        React.createElement(DJCuePanel, {
            active: true,
            canCueA: true,
            canCueB: true,
            getGraph: async () => ({
                context: fakeCtx,
                sourceA: deckDest,
                sourceB: deckDest,
            }),
            onListenPreview: async () => mixPreview,
            splitCueDeck: 'B',
            onToggleSplitCue: () => {},
        }),
    );
    assert.ok(cueHtml.includes('Listen A'));
    assert.ok(cueHtml.includes('Listen B'));
    assert.ok(cueHtml.includes('Listen Mix'));
    assert.ok(cueHtml.includes('Split A'));
    assert.ok(cueHtml.includes('Choose headphones'));

    const transitionHtml = renderToStaticMarkup(
        React.createElement(DJTransitionPanel, {
            names: { A: 'Extended', B: 'Drama' },
            grids: 'A: 124 BPM; B: 126 BPM',
            unlock: () => {},
            cuedFollower: null,
            prepareCue: () => '',
            running: null,
            status: '',
            style: 'bass_swap',
            onStyleChange: () => {},
            preview: () => ({ note: 'Ready', stamp: 's1', ready: true }),
            confirm: () => true,
            cancel: () => {},
            stop: () => {},
            canStop: false,
        }),
    );
    assert.ok(transitionHtml.includes('DJ phrase transition'));
    assert.ok(transitionHtml.includes('Preview transition'));
    assert.ok(transitionHtml.includes('Bass Swap'));

    console.log(
        JSON.stringify({
            ok: true,
            previewWav: outPath,
            peakDbfs: mixPreview.peakDbfs,
            integratedLufs: mixPreview.integratedLufs,
            durationSec: mixPreview.durationSec,
        }),
    );
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});

import assert from 'node:assert/strict';
import { parseStrudelCode, validateStrudelCode } from './src/agents/StrudelCodeAudioValidationAgent';
import { renderPreviewAndAnalyze } from './src/agents/StrudelCodeAudioValidationAgent/skills/renderPreviewAndAnalyze';
import { analyserBinToDbfs, measurePcmLevel, measurePcmSpectrum, pcmToWav, SILENCE_FLOOR_DBFS } from './src/lib/audio/pcmMeasurement';

function near(actual: number, expected: number, tolerance: number) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected} ± ${tolerance}, measured ${actual}.`);
}

const code = 'note("c4").s("sine")';

async function run() {
    for (const sampleRate of [44100, 48000]) {
        const sine = Float32Array.from({ length: Math.round(sampleRate / 5) }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / sampleRate));
        const inverted = sine.map((sample) => -sample);
        // An out-of-phase stereo pair remains audible and must not collapse to
        // silence because a meter attempted to downmix the channels first.
        const capture = { channels: [sine, inverted], sampleRate };
        const level = measurePcmLevel(capture.channels);
        near(level.peakDbfs, -6.0206, 0.02);
        near(level.rmsDbfs, -9.0309, 0.02);
        const spectrum = measurePcmSpectrum(capture);
        assert.ok(spectrum.peakFrequencyHz);
        near(spectrum.peakFrequencyHz, 1000, sampleRate / 4096);
        assert.ok(spectrum.midEnergy > 0.999);

        const wav = new DataView(pcmToWav(capture));
        assert.equal(wav.getUint16(22, true), 2);
        assert.equal(wav.getUint32(24, true), sampleRate);
        assert.equal(wav.getUint32(40, true), sine.length * 4);
        near(wav.getInt16(48, true), -wav.getInt16(50, true), 1);
    }
    near(analyserBinToDbfs(20 * Math.log10(0.5 * 0.42 / 2), 8), -6.0206, 0.01);

    const silence = { channels: [new Float32Array(4096)], sampleRate: 44100 };
    assert.equal(measurePcmLevel(silence.channels).peakDbfs, SILENCE_FLOOR_DBFS);
    assert.equal(measurePcmSpectrum(silence).peakFrequencyHz, null);
    const unavailable = await renderPreviewAndAnalyze(code, parseStrudelCode(code));
    assert.equal(unavailable.captured, false);
    assert.deepEqual(unavailable.detectedNotes, []);
    assert.equal(unavailable.frequencyProfile, null);
    const rejected = await validateStrudelCode(code, { audioPreview: silence });
    assert.equal(rejected.approved, false);
    assert.equal(rejected.errors[0]?.type, 'audio_mismatch');
    console.log('Audio measurement tests passed at 44.1 and 48 kHz.');
}

run().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});

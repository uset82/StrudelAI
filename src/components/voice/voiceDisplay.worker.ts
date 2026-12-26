import { analyzeVoiceDisplay } from '../../lib/voice-synthesizer/displayAnalysis';

self.onmessage = ({ data }: MessageEvent<{ pcm: Float32Array; sampleRate: number }>) => {
    const result = analyzeVoiceDisplay(data.pcm, data.sampleRate);
    self.postMessage(result, { transfer: [result.spectrum.buffer, result.formants.buffer, result.peaks.buffer] });
};

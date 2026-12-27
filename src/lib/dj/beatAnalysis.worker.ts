import { analyseDjAudio, analyseDjPulse, type DjAnalysisResult, type DjBeatAnalysis } from './beatAnalysis';

interface WorkerRequest {
    sampleRate: number;
    channels: Float32Array[];
    /** DJ4.44: when true, reply with both pulse and 12-bin chroma key analysis. */
    keys?: boolean;
}

export type DjAnalysisWorkerResponse = DjBeatAnalysis | DjAnalysisResult;

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
    const response: DjAnalysisWorkerResponse = data.keys
        ? analyseDjAudio(data.channels, data.sampleRate)
        : analyseDjPulse(data.channels, data.sampleRate);
    self.postMessage(response);
};

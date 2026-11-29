import { analyseDjPulse } from './beatAnalysis';

interface WorkerRequest {
    sampleRate: number;
    channels: Float32Array[];
}

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
    self.postMessage(analyseDjPulse(data.channels, data.sampleRate));
};

import { SSNN_TOTAL_NEURONS } from './engine';
import type { SsnnTelemetryFrame } from './networkTelemetry';

export const NETWORK_BURST_COOLDOWN_MS = 650;
export const NETWORK_BURST_DURATION_MS = 480;
export const NETWORK_BURST_MAX_SPARKS = 24;
export const SPECIMEN_NUCLEUS = [0, 0.078, 0.02] as const;
export const SPECIMEN_NUCLEUS_UV = [0.502, 0.534] as const;

const MIN_BURST_NEURONS = 8;

export function readNetworkBurst(frame: SsnnTelemetryFrame) {
    if (frame.spikes.length < MIN_BURST_NEURONS) return null;
    const unique = new Set<number>();
    for (const index of frame.spikes) {
        if (Number.isInteger(index) && index >= 0 && index < SSNN_TOTAL_NEURONS) unique.add(index);
    }
    if (unique.size < MIN_BURST_NEURONS) return null;

    // Sample the whole cohort so early layers don't take every spark.
    const indices = Array.from(unique).sort((left, right) => left - right);
    const sparkCount = Math.min(NETWORK_BURST_MAX_SPARKS, indices.length);
    const neurons = Array.from({ length: sparkCount }, (_, index) =>
        indices[Math.round(index * (indices.length - 1) / (sparkCount - 1))]);
    return { energy: Math.min(1, unique.size / 80), neurons };
}

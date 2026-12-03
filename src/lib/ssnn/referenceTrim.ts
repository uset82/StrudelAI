export const SSNN_TRIM_MIN_SECONDS = 0.03;
export const SSNN_TRIM_MAX_SECONDS = 2;

export type SsnnReferenceTrim = { start: number; end: number };

const MIN_RMS = 0.00003;
const CONFIRM_SECONDS = 0.024;
const QUIET_GAP_SECONDS = 0.085;
const ATTACK_LOOKBACK_SECONDS = 0.11;
const BEFORE_ATTACK_SECONDS = 0.014;
const AFTER_TAIL_SECONDS = 0.032;

/**
 * Pick the first appreciable sound in the reference envelope. When provided, `from`
 * skips earlier events. The range is in source seconds with an exclusive end.
 */
export function autoTrimSsnnReference(
    activity: Float32Array, activityStep: number, duration: number, from = 0,
): SsnnReferenceTrim {
    const length = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    const minimum = Math.min(SSNN_TRIM_MIN_SECONDS, length);
    const firstTime = Math.max(0, Math.min(Number.isFinite(from) ? from : 0, length - minimum));
    const defaultRange = { start: firstTime, end: Math.min(length, firstTime + SSNN_TRIM_MAX_SECONDS) };
    if (!Number.isFinite(activityStep) || activityStep <= 0 || length <= minimum) return defaultRange;

    const lastBin = Math.min(activity.length, Math.ceil(length / activityStep));
    const firstBin = Math.floor(firstTime / activityStep);
    if (firstBin >= lastBin) return defaultRange;
    const levelAt = (bin: number) => {
        const level = activity[bin];
        return level > 0 && Number.isFinite(level) ? Math.min(1, level) : 0;
    };

    // Sample the quiet portion of the envelope to estimate a floor even on long files.
    const floorSamples: number[] = [];
    const stride = Math.max(1, Math.ceil((lastBin - firstBin) / 2048));
    let rawPeak = 0;
    let peakBin = firstBin;
    let sustainedPeak = 0;
    let previous = 0;
    for (let bin = firstBin; bin < lastBin; bin++) {
        const level = levelAt(bin);
        if ((bin - firstBin) % stride === 0) floorSamples.push(level);
        sustainedPeak = Math.max(sustainedPeak, Math.min(level, previous));
        previous = level;
        if (level > rawPeak) {
            rawPeak = level;
            peakBin = bin;
        }
    }
    if (rawPeak < MIN_RMS) return defaultRange;
    floorSamples.sort((a, b) => a - b);
    const noise = floorSamples[Math.floor((floorSamples.length - 1) * 0.16)];
    const peak = sustainedPeak >= MIN_RMS ? sustainedPeak : rawPeak;
    const onsetGate = Math.max(MIN_RMS, peak * 0.002, Math.min(peak * 0.5, noise * 3));
    const tailGate = Math.max(MIN_RMS, onsetGate * 0.2, Math.min(peak * 0.22, noise * 1.5));

    const confirmBins = Math.max(1, Math.ceil(CONFIRM_SECONDS / activityStep));
    let run = 0;
    let onset = peakBin; // A single very short hit still gets a usable selection.
    for (let bin = firstBin; bin < lastBin; bin++) {
        run = levelAt(bin) >= onsetGate ? run + 1 : 0;
        if (run >= confirmBins) {
            onset = bin - run + 1;
            break;
        }
    }

    const attackLimit = Math.max(firstBin, onset - Math.floor(ATTACK_LOOKBACK_SECONDS / activityStep));
    while (onset > attackLimit && levelAt(onset - 1) >= tailGate) onset--;
    const start = Math.max(firstTime, Math.min(length - minimum, onset * activityStep - BEFORE_ATTACK_SECONDS));
    const limit = Math.min(length, start + SSNN_TRIM_MAX_SECONDS);
    const lastTailBin = Math.min(lastBin, Math.ceil(limit / activityStep));
    const quietBins = Math.max(1, Math.ceil(QUIET_GAP_SECONDS / activityStep));
    let tail = onset;
    for (let bin = onset; bin < lastTailBin && bin - tail <= quietBins; bin++) {
        if (levelAt(bin) >= tailGate) tail = bin;
    }
    const end = Math.min(limit, Math.max(start + minimum, (tail + 1) * activityStep + AFTER_TAIL_SECONDS));
    return { start, end };
}

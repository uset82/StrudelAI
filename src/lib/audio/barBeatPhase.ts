import { barBeats } from '@/lib/strudel/meter';

export interface BarBeatPhase {
    cycle: number;
    bar: number;
    beat: number;
    msToNextBar: number;
    label: string;
}

/** Pure helper: compute 1-indexed BAR : BEAT and milliseconds to the next bar downbeat. */
export function computeBarBeatPhase(
    cycle: number,
    loopBars = 16,
    effectiveBpm = 120,
    beatsPerBar = barBeats(),
): BarBeatPhase {
    const safeCycle = Number.isFinite(cycle) && cycle > 0 ? cycle : 0;
    const safeBars = Math.max(1, Math.round(loopBars) || 16);
    const safeBpm = Math.max(36, Math.min(260, Number.isFinite(effectiveBpm) ? effectiveBpm : 120));
    const safeBeats = Math.max(1, Number.isFinite(beatsPerBar) ? beatsPerBar : 4);
    const beatSteps = Math.max(1, Math.round(safeBeats));
    const wholeCycles = Math.floor(safeCycle);
    const bar = (wholeCycles % safeBars) + 1;
    const beat = (Math.floor(safeCycle * beatSteps) % beatSteps) + 1;
    const frac = safeCycle - wholeCycles;
    const remainingCycles = frac < 0.001 ? 0 : 1 - frac;
    const secondsPerBar = (60 / safeBpm) * safeBeats;
    const msToNextBar = Math.round(remainingCycles * secondsPerBar * 1000);
    const label = `${String(bar).padStart(2, '0')} : ${String(beat).padStart(2, '0')}`;
    return { cycle: safeCycle, bar, beat, msToNextBar, label };
}

/**
 * Read the live Strudel cycle without ever creating or resuming a cold AudioContext.
 * Falls back to wall-clock elapsed time since playback started when headless.
 */
export function readLiveWorkstationPhase(
    loopBars: number,
    effectiveBpm: number,
    startedAtMs: number | null,
): BarBeatPhase {
    if (typeof window !== 'undefined') {
        const win = window as unknown as {
            __strudelScheduler__?: { started?: boolean; now?: () => number; lastEnd?: number };
        };
        const scheduler = win.__strudelScheduler__;
        if (scheduler?.started) {
            const nowCycle = typeof scheduler.now === 'function' ? scheduler.now() : scheduler.lastEnd;
            if (typeof nowCycle === 'number' && Number.isFinite(nowCycle) && nowCycle >= 0) {
                return computeBarBeatPhase(nowCycle, loopBars, effectiveBpm);
            }
        }
    }
    if (startedAtMs !== null && typeof performance !== 'undefined') {
        const beats = Math.max(1, barBeats());
        const elapsedSec = Math.max(0, (performance.now() - startedAtMs) / 1000);
        const secondsPerBar = (60 / Math.max(36, effectiveBpm)) * beats;
        const cycle = elapsedSec / secondsPerBar;
        return computeBarBeatPhase(cycle, loopBars, effectiveBpm, beats);
    }
    return computeBarBeatPhase(0, loopBars, effectiveBpm);
}

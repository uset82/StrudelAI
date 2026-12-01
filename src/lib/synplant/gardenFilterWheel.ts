/** A source without a useful upward sweep starts with an open wheel. */
export function gardenWheelRestPosition(cutoffHz?: number): number {
    return cutoffHz === undefined || cutoffHz >= 12_000 ? 1 : 0;
}

/** Performance modulation in cents, independent of each voice's cutoff envelope. */
export class GardenFilterWheel {
    private position: number | undefined;
    private filters = new Map<BiquadFilterNode, number>();

    private cents(position: number, rest: number) {
        return rest === 1 ? (position - 1) * 6000 : position * 3600;
    }

    set(value: number) {
        if (!Number.isFinite(value)) return;
        const position = Math.min(1, Math.max(0, value));
        if (position === this.position) return;
        this.position = position;
        for (const [filter, rest] of this.filters) {
            filter.detune.setTargetAtTime(this.cents(position, rest), filter.context.currentTime, 0.018);
        }
    }

    attach(filter: BiquadFilterNode, rest = 0) {
        filter.detune.setValueAtTime(this.cents(this.position ?? rest, rest), filter.context.currentTime);
        this.filters.set(filter, rest);
        return () => { this.filters.delete(filter); };
    }

    clearVoices() {
        this.filters.clear();
    }
}

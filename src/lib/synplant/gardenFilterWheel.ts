/** Performance modulation in cents, independent of each voice's cutoff envelope. */
export class GardenFilterWheel {
    private position = 0;
    private filters = new Set<BiquadFilterNode>();

    set(value: number) {
        if (!Number.isFinite(value)) return;
        const position = Math.min(1, Math.max(0, value));
        if (position === this.position) return;
        this.position = position;
        for (const filter of this.filters) {
            filter.detune.setTargetAtTime(position * 3600, filter.context.currentTime, 0.018);
        }
    }

    attach(filter: BiquadFilterNode) {
        filter.detune.setValueAtTime(this.position * 3600, filter.context.currentTime);
        this.filters.add(filter);
        return () => { this.filters.delete(filter); };
    }

    clearVoices() {
        this.filters.clear();
    }
}

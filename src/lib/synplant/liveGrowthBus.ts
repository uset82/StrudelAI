/**
 * Direct zero-React-overhead channel for live branch growth during pointer drags.
 * `BotanicalPlant` subscribes to update its `uGrowth` Float32Array uniform and call R3F
 * `invalidate()` directly without re-rendering the 2,500-line `SynplantGarden` DOM tree
 * on every high-frequency `pointermove` event.
 */
type LiveGrowthListener = (radii: readonly number[], branch: number) => void;

const listeners = new Set<LiveGrowthListener>();

export function publishLiveGrowth(radii: readonly number[], branch: number): void {
    for (const listener of listeners) listener(radii, branch);
}

export function subscribeLiveGrowth(listener: LiveGrowthListener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

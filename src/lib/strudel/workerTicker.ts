// Dedicated Blob-URL Web Worker ticker so Strudel's Cyclist clock, LiveTake
// reconciliation, and paired status sync keep running on time in hidden tabs (F-027).
// Created lazily ONLY after a user gesture so cold load keeps 0 Workers.

export interface StudioWorkerTicker {
    setInterval(fn: () => void, ms?: number): number;
    clearInterval(id: number): void;
    isWorkerBacked(): boolean;
    dispose(): void;
}

export interface LateQueryTelemetry {
    lateQueriesLastSec: number;
    lateQueriesLast2Sec: number;
    totalLateQueries: number;
}

export interface StudioTimingHealth {
    pageVisible: boolean;
    workerClockActive: boolean;
    lateQueriesLastSec: number;
    timingRisk: boolean;
}

const WORKER_SOURCE = `
const timers = new Map();
self.onmessage = function (event) {
  const msg = event && event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'start') {
    const existing = timers.get(msg.id);
    if (existing !== undefined) clearInterval(existing);
    const ms = Math.max(10, Number(msg.intervalMs) || 35);
    const handle = setInterval(function () {
      self.postMessage({ type: 'tick', id: msg.id });
    }, ms);
    timers.set(msg.id, handle);
  } else if (msg.type === 'stop') {
    const existing = timers.get(msg.id);
    if (existing !== undefined) {
      clearInterval(existing);
      timers.delete(msg.id);
    }
  } else if (msg.type === 'clearAll') {
    timers.forEach(function (handle) { clearInterval(handle); });
    timers.clear();
  }
};
`;

let warnedFallback = false;

export function createWorkerTicker(): StudioWorkerTicker {
    let nextId = 1;
    let disposed = false;
    let workerBacked = false;
    let worker: Worker | null = null;
    let blobUrl: string | null = null;

    const callbacks = new Map<number, { fn: () => void; ms: number }>();
    const fallbackHandles = new Map<number, ReturnType<typeof globalThis.setInterval>>();

    const warnFallbackOnce = (reason?: unknown) => {
        if (warnedFallback) return;
        warnedFallback = true;
        console.warn('[workerTicker] Web Worker clock unavailable; falling back to main-thread timer.', reason ?? '');
    };

    const migrateToFallback = (reason?: unknown) => {
        warnFallbackOnce(reason);
        workerBacked = false;
        if (worker) {
            try { worker.terminate(); } catch { /* ignore */ }
            worker = null;
        }
        if (blobUrl) {
            try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
            blobUrl = null;
        }
        for (const [id, entry] of callbacks) {
            if (!fallbackHandles.has(id)) {
                fallbackHandles.set(id, globalThis.setInterval(entry.fn, entry.ms));
            }
        }
    };

    if (
        typeof Worker !== 'undefined' &&
        typeof Blob !== 'undefined' &&
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function'
    ) {
        try {
            blobUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'application/javascript' }));
            worker = new Worker(blobUrl);
            workerBacked = true;
            worker.onmessage = (event: MessageEvent<{ type?: string; id?: number }>) => {
                if (disposed) return;
                const msg = event.data;
                if (msg?.type === 'tick' && typeof msg.id === 'number') {
                    const entry = callbacks.get(msg.id);
                    if (entry) {
                        try {
                            entry.fn();
                        } catch (err) {
                            console.error('[workerTicker] Timer callback error:', err);
                        }
                    }
                }
            };
            worker.onerror = (err) => {
                if (!disposed) migrateToFallback(err.message || err);
            };
        } catch (err) {
            migrateToFallback(err);
        }
    } else {
        warnFallbackOnce('Worker API unavailable');
    }

    return {
        setInterval(fn: () => void, ms = 35): number {
            const id = nextId++;
            if (disposed) return id;
            const intervalMs = Math.max(10, Math.round(Number.isFinite(ms) ? ms : 35));
            callbacks.set(id, { fn, ms: intervalMs });
            if (worker && workerBacked) {
                try {
                    worker.postMessage({ type: 'start', id, intervalMs });
                    return id;
                } catch (err) {
                    migrateToFallback(err);
                }
            }
            fallbackHandles.set(id, globalThis.setInterval(fn, intervalMs));
            return id;
        },
        clearInterval(id: number): void {
            callbacks.delete(id);
            const fallback = fallbackHandles.get(id);
            if (fallback !== undefined) {
                globalThis.clearInterval(fallback);
                fallbackHandles.delete(id);
            }
            if (worker && workerBacked) {
                try {
                    worker.postMessage({ type: 'stop', id });
                } catch {
                    // Ignore stop failures during teardown.
                }
            }
        },
        isWorkerBacked(): boolean {
            return workerBacked && !disposed;
        },
        dispose(): void {
            if (disposed) return;
            disposed = true;
            callbacks.clear();
            for (const handle of fallbackHandles.values()) {
                globalThis.clearInterval(handle);
            }
            fallbackHandles.clear();
            if (worker) {
                try { worker.postMessage({ type: 'clearAll' }); } catch { /* ignore */ }
                try { worker.terminate(); } catch { /* ignore */ }
                worker = null;
            }
            if (blobUrl) {
                try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
                blobUrl = null;
            }
            workerBacked = false;
        },
    };
}

let sharedTicker: StudioWorkerTicker | null = null;

/** Lazily create or return the shared Studio Worker ticker. Call only after a user gesture. */
export function ensureStudioWorkerTicker(): StudioWorkerTicker {
    if (!sharedTicker) {
        sharedTicker = createWorkerTicker();
    }
    return sharedTicker;
}

/** Return the shared Worker ticker if already created, without spawning a Worker on cold load. */
export function peekStudioWorkerTicker(): StudioWorkerTicker | null {
    return sharedTicker;
}

/** Whether the shared Studio clock is currently backed by a live dedicated Web Worker. */
export function isStudioWorkerClockActive(): boolean {
    return Boolean(sharedTicker?.isWorkerBacked());
}

type LateQueryGlobal = typeof globalThis & {
    __aetherLateQueryLog?: number[];
    __aetherLateQueryTotal?: number;
};

/** Read rolling Cyclist late-query counts populated by tools/patch-superdough.mjs. */
export function readLateQueryTelemetry(now = Date.now()): LateQueryTelemetry {
    const g = globalThis as LateQueryGlobal;
    const log = Array.isArray(g.__aetherLateQueryLog) ? g.__aetherLateQueryLog : [];
    const cutoff2s = now - 2000;
    const cutoff1s = now - 1000;
    let lateQueriesLastSec = 0;
    let lateQueriesLast2Sec = 0;
    for (let i = log.length - 1; i >= 0; i--) {
        const ts = log[i];
        if (ts < cutoff2s) break;
        lateQueriesLast2Sec += 1;
        if (ts >= cutoff1s) lateQueriesLastSec += 1;
    }
    return {
        lateQueriesLastSec,
        lateQueriesLast2Sec,
        totalLateQueries: typeof g.__aetherLateQueryTotal === 'number' ? g.__aetherLateQueryTotal : lateQueriesLast2Sec,
    };
}

/** Compute live timing visibility for the UI summary and hosted_take_status. */
export function readStudioTimingHealth(now = Date.now()): StudioTimingHealth {
    const pageVisible = typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';
    const workerClockActive = isStudioWorkerClockActive();
    const { lateQueriesLastSec, lateQueriesLast2Sec } = readLateQueryTelemetry(now);
    const timingRisk = lateQueriesLast2Sec > 0 || (!pageVisible && !workerClockActive);
    return {
        pageVisible,
        workerClockActive,
        lateQueriesLastSec,
        timingRisk,
    };
}

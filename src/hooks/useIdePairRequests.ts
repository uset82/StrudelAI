'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { discoverHostedPairing, resolveBrowserPairingRelay, type BrowserPairingRelay } from '@/lib/studio/browser-pairing-relay';
import type { HostedPairingStatus } from '@/lib/studio/discovery';
import type { HostedPendingPairRequestView } from '@/lib/studio/hosted/types';
import { peekStudioWorkerTicker } from '@/lib/strudel/workerTicker';

const development = process.env.NODE_ENV === 'development';
const qaPairingOrigin = process.env.NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN;

async function postPairRelay<T>(config: BrowserPairingRelay, path: string, body: object, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${config.origin}${config.prefix}${path}`, {
        method: 'POST',
        mode: config.origin ? 'cors' : 'same-origin',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const payload = (await response.json()) as { ok: true; result: T } | { ok: false; error: { message: string } };
    if (!response.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : 'Pairing relay request failed.');
    }
    return payload.result;
}

export interface IdePairRequestsState {
    hostedPairing: HostedPairingStatus | null;
    relayConfig: BrowserPairingRelay;
    requests: HostedPendingPairRequestView[];
    activeRoom: string | null;
    nowMs: number;
    refresh: () => void;
    removeLocal: (requestId: string) => void;
}

const VALID_ROOM_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

function readActiveStudioRoom(): string | null {
    if (typeof window === 'undefined') return null;
    try {
        const raw = new URLSearchParams(window.location.search).get('room')?.trim() ?? '';
        return VALID_ROOM_PATTERN.test(raw) ? raw : null;
    } catch {
        return null;
    }
}

/**
 * F-024 & F-030: App-root polling hook for IDE-initiated pairing requests.
 *
 * - Runs outside the wrench popover so approvals surface immediately on any view.
 * - Filters expired requests client-side on every tick so stale banners never linger.
 * - Polls immediately on `visibilitychange`, `focus`, and `online`.
 * - Zero cold Workers: uses `peekStudioWorkerTicker()` only if a worker already exists.
 */
export function useIdePairRequests(enabled = true): IdePairRequestsState {
    const [hostedPairing, setHostedPairing] = useState<HostedPairingStatus | null>(null);
    const [requests, setRequests] = useState<HostedPendingPairRequestView[]>([]);
    const [activeRoom, setActiveRoom] = useState<string | null>(() => readActiveStudioRoom());
    const [nowMs, setNowMs] = useState(() => Date.now());
    const triggerPollRef = useRef<(() => void) | null>(null);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const syncRoom = () => setActiveRoom(readActiveStudioRoom());
        syncRoom();
        window.addEventListener('popstate', syncRoom);
        return () => window.removeEventListener('popstate', syncRoom);
    }, []);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        void discoverHostedPairing(AbortSignal.any([controller.signal, AbortSignal.timeout(3000)])).then((status) => {
            if (!controller.signal.aborted) setHostedPairing(status);
        });
        return () => controller.abort();
    }, [enabled]);

    const relayConfig = resolveBrowserPairingRelay(development, qaPairingOrigin, hostedPairing ?? 'disabled');
    const relayOriginKey = relayConfig.origin;
    const relayPrefixKey = relayConfig.prefix;
    const relayHostedFixtureKey = relayConfig.hostedFixture;

    useEffect(() => {
        if (!enabled || !relayPrefixKey || hostedPairing !== 'enabled') {
            setRequests([]);
            triggerPollRef.current = null;
            return;
        }
        const stableRelay: BrowserPairingRelay = {
            origin: relayOriginKey,
            prefix: relayPrefixKey,
            hostedFixture: relayHostedFixtureKey,
        } as BrowserPairingRelay;

        let cancelled = false;
        let timerId: number | undefined;
        let usingWorker = false;
        let delayMs = 1500;
        let inFlight = false;

        const clearScheduled = () => {
            if (timerId === undefined) return;
            const ticker = peekStudioWorkerTicker();
            if (usingWorker && ticker) ticker.clearInterval(timerId);
            else window.clearTimeout(timerId);
            timerId = undefined;
            usingWorker = false;
        };

        const schedule = (ms: number) => {
            if (cancelled) return;
            clearScheduled();
            const ticker = peekStudioWorkerTicker();
            if (ticker?.isWorkerBacked()) {
                usingWorker = true;
                timerId = ticker.setInterval(() => {
                    clearScheduled();
                    void poll();
                }, ms);
            } else {
                usingWorker = false;
                timerId = window.setTimeout(() => {
                    timerId = undefined;
                    void poll();
                }, ms);
            }
        };

        const sameRequests = (a: HostedPendingPairRequestView[], b: HostedPendingPairRequestView[]) =>
            a.length === b.length && a.every((item, i) => item.requestId === b[i]?.requestId && item.expiresAt === b[i]?.expiresAt);

        const poll = async () => {
            if (cancelled || inFlight) return;
            const now = Date.now();
            setRequests((prev) => {
                if (prev.length === 0) return prev;
                const live = prev.filter((item) => item.expiresAt > now);
                if (live.length > 0) setNowMs(now);
                return live.length === prev.length ? prev : live;
            });
            if (navigator.onLine === false) {
                schedule(4000);
                return;
            }
            if (document.visibilityState === 'hidden' && !peekStudioWorkerTicker()?.isWorkerBacked()) {
                schedule(8000);
                return;
            }
            inFlight = true;
            let liveCount = 0;
            try {
                const room = readActiveStudioRoom();
                const res = await postPairRelay<{ requests: HostedPendingPairRequestView[] }>(
                    stableRelay,
                    '/v1/owner/pair-requests',
                    room ? { room } : {},
                    AbortSignal.timeout(3000),
                );
                if (!cancelled && Array.isArray(res?.requests)) {
                    const freshNow = Date.now();
                    const live = res.requests.filter((item) => item.expiresAt > freshNow);
                    liveCount = live.length;
                    if (live.length > 0) setNowMs(freshNow);
                    setRequests((prev) => (sameRequests(prev, live) ? prev : live));
                }
                // Fast polling while a pairing request is active; gentle exponential backoff while idle (up to 8 s).
                delayMs = liveCount > 0 ? 1500 : Math.min(8000, Math.max(2500, Math.round(delayMs * 1.6)));
            } catch {
                delayMs = Math.min(10_000, Math.round(delayMs * 1.7));
            } finally {
                inFlight = false;
            }
            schedule(delayMs);
        };

        const kickNow = () => {
            delayMs = 1500;
            schedule(80);
        };
        triggerPollRef.current = kickNow;

        const onVisibility = () => {
            if (document.visibilityState === 'visible') kickNow();
        };
        window.addEventListener('online', kickNow);
        window.addEventListener('focus', kickNow);
        document.addEventListener('visibilitychange', onVisibility);

        void poll();
        return () => {
            cancelled = true;
            triggerPollRef.current = null;
            clearScheduled();
            window.removeEventListener('online', kickNow);
            window.removeEventListener('focus', kickNow);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [enabled, hostedPairing, relayOriginKey, relayPrefixKey, relayHostedFixtureKey]);

    // Local 1-second countdown and automatic expiry eviction while any request is visible.
    useEffect(() => {
        if (requests.length === 0) return;
        const timer = window.setInterval(() => {
            const now = Date.now();
            setNowMs(now);
            setRequests((prev) => {
                const live = prev.filter((item) => item.expiresAt > now);
                return live.length === prev.length ? prev : live;
            });
        }, 1000);
        return () => window.clearInterval(timer);
    }, [requests.length]);

    const refresh = useCallback(() => {
        triggerPollRef.current?.();
    }, []);

    const removeLocal = useCallback((requestId: string) => {
        setRequests((prev) => prev.filter((item) => item.requestId !== requestId));
    }, []);

    return {
        hostedPairing,
        relayConfig,
        requests,
        activeRoom,
        nowMs,
        refresh,
        removeLocal,
    };
}

import assert from 'node:assert/strict';
import { HostedPairingService } from './service';
import type { HostedPairingStore } from './store';
import { HostedPairingError, type HostedPairingSnapshot, type HostedRedeemResult } from './types';

export type HostedStoreConformanceCaseId =
    | 'concurrent_redeem_single_winner'
    | 'restart_retry_deduplicates'
    | 'stale_revision_conflict'
    | 'revoke_erases_code_tokens_and_drafts'
    | 'prune_expired_sessions'
    | 'corrupt_storage_fails_closed';

export const HOSTED_STORE_CONFORMANCE_CASES: readonly HostedStoreConformanceCaseId[] = Object.freeze([
    'concurrent_redeem_single_winner',
    'restart_retry_deduplicates',
    'stale_revision_conflict',
    'revoke_erases_code_tokens_and_drafts',
    'prune_expired_sessions',
    'corrupt_storage_fails_closed',
]);

export type TwoProcessRedeemOutcome =
    | { ok: true; result: HostedRedeemResult }
    | { ok: false; code: string; status: number };

export type CorruptStorageMode = 'malformed_json' | 'invalid_schema';

/**
 * Backend-agnostic harness passed to `runHostedStoreConformance`.
 *
 * Implement `openStore()` to return a fresh store handle pointed at the same durable test
 * resource (database, Redis namespace, or local file) so the suite can verify state across
 * cold restarts. Provide `raceTwoProcessRedeem` and `corruptStorage` to exercise true
 * cross-process racing and storage corruption fail-closed behavior.
 */
export interface HostedStoreConformanceHarness {
    /** Return a fresh `HostedPairingStore` instance pointed at the same underlying backend. */
    openStore(): Promise<HostedPairingStore> | HostedPairingStore;
    /**
     * Optional: run two concurrent redeem attempts from two separate OS processes against
     * the exact same backing store and pairing code.
     */
    raceTwoProcessRedeem?: (input: {
        code: string;
        now: number;
    }) => Promise<[TwoProcessRedeemOutcome, TwoProcessRedeemOutcome]>;
    /**
     * Optional: corrupt the underlying stored state for `sessionId` (or the backend file/record)
     * so the suite can assert fail-closed error handling instead of silent fallback.
     */
    corruptStorage?: (input: { sessionId: string; mode: CorruptStorageMode }) => Promise<void>;
    /** Optional cleanup executed after each conformance case finishes. */
    cleanup?: () => Promise<void>;
}

export type HostedStoreConformanceFactory = () =>
    | Promise<HostedStoreConformanceHarness | HostedPairingStore>
    | HostedStoreConformanceHarness
    | HostedPairingStore;

export interface HostedStoreConformanceCaseResult {
    id: HostedStoreConformanceCaseId;
    ok: true;
    mode: string;
    skipped?: boolean;
    skipReason?: string;
}

export interface HostedStoreConformanceReport {
    ok: true;
    cases: HostedStoreConformanceCaseResult[];
}

const CONFORMANCE_ORIGIN = 'https://studio.conformance.example';

function makeSnapshot(revision: number, bass: string): HostedPairingSnapshot {
    return {
        revision,
        tracks: {
            drums: 's("bd sd bd sd")',
            bass,
            melody: 'note("e4 g4 b4").s("sine")',
            voice: '',
            fx: '',
        },
    };
}

function isHarness(candidate: HostedStoreConformanceHarness | HostedPairingStore): candidate is HostedStoreConformanceHarness {
    return typeof (candidate as HostedStoreConformanceHarness).openStore === 'function';
}

function expectError(code: string, status: number) {
    return (error: unknown): boolean =>
        error instanceof HostedPairingError && error.code === code && error.status === status;
}

async function withCaseHarness<T>(
    createStore: HostedStoreConformanceFactory,
    run: (harness: HostedStoreConformanceHarness) => Promise<T>,
): Promise<T> {
    const raw = await createStore();
    const harness: HostedStoreConformanceHarness = isHarness(raw)
        ? raw
        : {
              openStore: () => raw,
          };
    try {
        return await run(harness);
    } finally {
        await harness.cleanup?.();
    }
}

/**
 * Reusable conformance suite for any `HostedPairingStore` backend (local file store,
 * PostgreSQL/Neon, Upstash Redis, or Netlify Blobs).
 *
 * Verifies:
 * 1. Two concurrent processes redeeming the same pairing code produce strictly one winner.
 * 2. Identical draft retries after a service/store restart deduplicate without duplicates.
 * 3. Stale revisions are rejected with `409 revision_conflict`.
 * 4. Revocation erases the pairing code, owner/client tokens, and queued/staged drafts.
 * 5. Expired sessions (code TTL, browser lease, session TTL) are purged while live ones survive.
 * 6. Corrupt persisted data fails closed (`HostedPairingError`, status `500`) instead of wiping state.
 */
export async function runHostedStoreConformance(
    createStore: HostedStoreConformanceFactory,
    options?: {
        /** Require the harness to provide a real two-process redeem race runner (default `false`). */
        requireTwoProcessRace?: boolean;
        /** Require the harness to provide a storage corruption hook (default `false`). */
        requireCorruptionCheck?: boolean;
        /** Optional reason explaining why cross-process racing is skipped for this backend (still runs in-process race). */
        skipTwoProcessRaceReason?: string;
    },
): Promise<HostedStoreConformanceReport> {
    const results: HostedStoreConformanceCaseResult[] = [];

    // Case 1: Two processes redeem the same code concurrently -> strictly one winner.
    await withCaseHarness(createStore, async (harness) => {
        const now = 1_700_000_000_000;
        const snap3 = makeSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")');
        const store0 = await harness.openStore();
        const service0 = new HostedPairingService({ store: store0, now: () => now });
        const owner = await service0.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'conformance-race',
            scopes: ['read', 'draft'],
            snapshot: snap3,
        });

        let outcomes: TwoProcessRedeemOutcome[];
        let mode: string;

        if (harness.raceTwoProcessRedeem) {
            outcomes = await harness.raceTwoProcessRedeem({ code: owner.code, now });
            mode = 'two_processes';
        } else {
            if (options?.requireTwoProcessRace) {
                throw new Error('Conformance harness must supply raceTwoProcessRedeem when requireTwoProcessRace is true.');
            }
            const [handleA, handleB] = await Promise.all([harness.openStore(), harness.openStore()]);
            const serviceA = new HostedPairingService({ store: handleA, now: () => now });
            const serviceB = new HostedPairingService({ store: handleB, now: () => now });
            const settled = await Promise.allSettled([
                serviceA.redeemPairing({ code: owner.code }),
                serviceB.redeemPairing({ code: owner.code }),
            ]);
            outcomes = settled.map((entry): TwoProcessRedeemOutcome => {
                if (entry.status === 'fulfilled') return { ok: true, result: entry.value };
                const err = entry.reason;
                return {
                    ok: false,
                    code: err instanceof HostedPairingError ? err.code : 'unexpected_error',
                    status: err instanceof HostedPairingError ? err.status : 500,
                };
            });
            mode = 'two_handles';
        }

        const winners = outcomes.filter((item): item is { ok: true; result: HostedRedeemResult } => item.ok);
        const losers = outcomes.filter((item): item is { ok: false; code: string; status: number } => !item.ok);

        assert.equal(winners.length, 1, 'Exactly one concurrent redeem must succeed.');
        assert.equal(losers.length, 1, 'The losing concurrent redeem must be rejected.');
        assert.equal(losers[0].code, 'invalid_pair_code');
        assert.equal(losers[0].status, 401);

        // Verify post-restart state: winner works, pairing code is gone and cannot be replayed.
        const reopenedStore = await harness.openStore();
        const stored = await reopenedStore.getSession(owner.sessionId);
        assert.ok(stored);
        assert.equal(stored.pairCodeHash, undefined, 'Single-use pairCodeHash must be cleared on redeem.');

        const reopenedService = new HostedPairingService({ store: reopenedStore, now: () => now });
        assert.deepEqual(await reopenedService.getProject(owner.sessionId, winners[0].result.token), snap3);
        await assert.rejects(
            () => reopenedService.redeemPairing({ code: owner.code }),
            expectError('invalid_pair_code', 401),
        );

        results.push({
            id: 'concurrent_redeem_single_winner',
            ok: true,
            mode,
            ...(mode !== 'two_processes' && options?.skipTwoProcessRaceReason
                ? { skipped: true, skipReason: options.skipTwoProcessRaceReason }
                : {}),
        });
    });

    // Case 2: Identical retry after restart -> no duplicate, preserves status & expiresAt.
    await withCaseHarness(createStore, async (harness) => {
        const now = 1_700_000_100_000;
        const snap3 = makeSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")');
        const snap4 = makeSnapshot(4, 'expr:note("e2 g2").s("triangle")');
        const draft = {
            requestId: 'bass-01',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };

        const service1 = new HostedPairingService({ store: await harness.openStore(), now: () => now });
        const owner = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'conformance-restart',
            scopes: ['read', 'draft'],
            snapshot: snap3,
        });
        const client = await service1.redeemPairing({ code: owner.code });
        const receipt1 = await service1.submitDraft(owner.sessionId, client.token, draft);
        assert.equal(receipt1.status, 'pending');

        // Restart #1: identical retry returns exact receipt without duplicate; conflicting payload -> 409 request_conflict.
        const store2 = await harness.openStore();
        const service2 = new HostedPairingService({ store: store2, now: () => now });
        const retry1 = await service2.submitDraft(owner.sessionId, client.token, draft);
        assert.deepEqual(retry1, receipt1);
        await assert.rejects(
            () => service2.submitDraft(owner.sessionId, client.token, { ...draft, source: 'note("e2 b2").s("triangle")' }),
            expectError('request_conflict', 409),
        );
        const storedAfterRetry = await store2.getSession(owner.sessionId);
        assert.ok(storedAfterRetry);
        assert.deepEqual(Object.keys(storedAfterRetry.requests), ['bass-01']);

        // Deliver draft, then restart #2 before browser ack.
        const syncDeliver = await service2.syncBrowser(owner.sessionId, CONFORMANCE_ORIGIN, owner.ownerToken, {
            snapshot: snap3,
        });
        assert.equal(syncDeliver.pending?.requestId, 'bass-01');

        const service3 = new HostedPairingService({ store: await harness.openStore(), now: () => now });
        const syncAck = await service3.syncBrowser(owner.sessionId, CONFORMANCE_ORIGIN, owner.ownerToken, {
            snapshot: snap4,
            ack: { requestId: 'bass-01', status: 'staged' },
        });
        assert.equal(syncAck.paired, true);
        assert.equal(syncAck.pending, null);
        assert.equal(typeof syncAck.expiresAt, 'number');
        assert.ok(syncAck.expiresAt > now);

        // Restart #3: revision 4 persisted; retrying original bass-01 still deduplicates to `staged`.
        const store4 = await harness.openStore();
        const service4 = new HostedPairingService({ store: store4, now: () => now });
        assert.deepEqual(await service4.getProject(owner.sessionId, client.token), snap4);
        assert.deepEqual(await service4.submitDraft(owner.sessionId, client.token, draft), {
            requestId: 'bass-01',
            status: 'staged',
            expiresAt: receipt1.expiresAt,
        });
        const finalStored = await store4.getSession(owner.sessionId);
        assert.ok(finalStored);
        assert.deepEqual(Object.keys(finalStored.requests), ['bass-01']);

        results.push({ id: 'restart_retry_deduplicates', ok: true, mode: 'multi_restart' });
    });

    // Case 3: Stale revision -> 409 revision_conflict (both IDE draft and browser sync rollback).
    await withCaseHarness(createStore, async (harness) => {
        const now = 1_700_000_200_000;
        const snap3 = makeSnapshot(3, 'note("e2").s("triangle")');
        const snap4 = makeSnapshot(4, 'note("g2").s("triangle")');
        const service1 = new HostedPairingService({ store: await harness.openStore(), now: () => now });
        const owner = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'conformance-rev',
            scopes: ['read', 'draft'],
            snapshot: snap3,
        });
        const client = await service1.redeemPairing({ code: owner.code });

        await assert.rejects(
            () =>
                service1.submitDraft(owner.sessionId, client.token, {
                    requestId: 'stale-before-sync',
                    trackId: 'bass',
                    baseRevision: 2,
                    source: 'note("e2 g2").s("triangle")',
                }),
            expectError('revision_conflict', 409),
        );

        await service1.syncBrowser(owner.sessionId, CONFORMANCE_ORIGIN, owner.ownerToken, { snapshot: snap4 });

        const service2 = new HostedPairingService({ store: await harness.openStore(), now: () => now });
        await assert.rejects(
            () =>
                service2.submitDraft(owner.sessionId, client.token, {
                    requestId: 'stale-after-restart',
                    trackId: 'bass',
                    baseRevision: 3,
                    source: 'note("e2 g2").s("triangle")',
                }),
            expectError('revision_conflict', 409),
        );
        await assert.rejects(
            () => service2.syncBrowser(owner.sessionId, CONFORMANCE_ORIGIN, owner.ownerToken, { snapshot: snap3 }),
            expectError('revision_conflict', 409),
        );
        await assert.rejects(
            () =>
                service2.syncBrowser(owner.sessionId, CONFORMANCE_ORIGIN, owner.ownerToken, {
                    snapshot: makeSnapshot(4, 'note("a2").s("triangle")'),
                }),
            expectError('revision_conflict', 409),
        );

        results.push({ id: 'stale_revision_conflict', ok: true, mode: 'ide_and_owner' });
    });

    // Case 4: Revoke erases pairing code, owner/client tokens, and queued/staged drafts.
    await withCaseHarness(createStore, async (harness) => {
        const now = 1_700_000_300_000;
        const snap3 = makeSnapshot(3, 'note("e2").s("triangle")');
        const service1 = new HostedPairingService({ store: await harness.openStore(), now: () => now });

        // 4a. Unredeemed session revoked before redeem.
        const unredeemed = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'revoke-unredeemed',
            scopes: ['read'],
            snapshot: snap3,
        });
        assert.deepEqual(
            await service1.revokeSession(unredeemed.sessionId, CONFORMANCE_ORIGIN, unredeemed.ownerToken),
            { revoked: true },
        );

        // 4b. Redeemed session with both a staged draft and a queued pending draft.
        const active = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'revoke-active',
            scopes: ['read', 'draft'],
            snapshot: snap3,
        });
        const client = await service1.redeemPairing({ code: active.code });
        await service1.submitDraft(active.sessionId, client.token, {
            requestId: 'bass-staged',
            trackId: 'bass',
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        });
        await service1.syncBrowser(active.sessionId, CONFORMANCE_ORIGIN, active.ownerToken, { snapshot: snap3 });
        await service1.syncBrowser(active.sessionId, CONFORMANCE_ORIGIN, active.ownerToken, {
            snapshot: snap3,
            ack: { requestId: 'bass-staged', status: 'staged' },
        });
        await service1.submitDraft(active.sessionId, client.token, {
            requestId: 'bass-queued',
            trackId: 'bass',
            baseRevision: 3,
            source: 'note("e2 b2").s("triangle")',
        });

        assert.deepEqual(
            await service1.revokeSession(active.sessionId, CONFORMANCE_ORIGIN, active.ownerToken),
            { revoked: true },
        );

        // Verify post-restart: both records completely erased; codes, tokens, and drafts all rejected.
        const store2 = await harness.openStore();
        assert.equal(await store2.getSession(unredeemed.sessionId), null);
        assert.equal(await store2.getSession(active.sessionId), null);

        const service2 = new HostedPairingService({ store: store2, now: () => now });
        await assert.rejects(
            () => service2.redeemPairing({ code: unredeemed.code }),
            expectError('invalid_pair_code', 401),
        );
        await assert.rejects(
            () => service2.redeemPairing({ code: active.code }),
            expectError('invalid_pair_code', 401),
        );
        await assert.rejects(
            () => service2.getProject(active.sessionId, client.token),
            expectError('unauthorized', 401),
        );
        await assert.rejects(
            () => service2.getRequestStatus(active.sessionId, client.token, 'bass-queued'),
            expectError('unauthorized', 401),
        );
        await assert.rejects(
            () => service2.getRequestStatus(active.sessionId, client.token, 'bass-staged'),
            expectError('unauthorized', 401),
        );
        await assert.rejects(
            () => service2.syncBrowser(active.sessionId, CONFORMANCE_ORIGIN, active.ownerToken, { snapshot: snap3 }),
            expectError('unauthorized', 401),
        );
        await assert.rejects(
            () => service2.revokeSession(active.sessionId, CONFORMANCE_ORIGIN, active.ownerToken),
            expectError('unauthorized', 401),
        );

        results.push({ id: 'revoke_erases_code_tokens_and_drafts', ok: true, mode: 'post_restart_erasure' });
    });

    // Case 5: Expired sessions are purged while active sessions survive.
    await withCaseHarness(createStore, async (harness) => {
        let now = 1_700_000_400_000;
        const snap3 = makeSnapshot(3, 'note("e2").s("triangle")');
        const ttlOpts = { sessionTtlMs: 500, pairTtlMs: 100, commandTtlMs: 50, browserLeaseMs: 200 };
        const service1 = new HostedPairingService({ store: await harness.openStore(), now: () => now, ...ttlOpts });

        // 5a. Unredeemed pair code expires at +100.
        const expiredCode = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'exp-code',
            scopes: ['read'],
            snapshot: snap3,
        });
        // 5b. Redeemed session loses browser lease at +200.
        const expiredLease = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'exp-lease',
            scopes: ['read'],
            snapshot: snap3,
        });
        await service1.redeemPairing({ code: expiredLease.code });
        // 5c. Redeemed session kept alive until absolute session TTL at +500.
        const expiredTtl = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'exp-ttl',
            scopes: ['read'],
            snapshot: snap3,
        });
        await service1.redeemPairing({ code: expiredTtl.code });

        // 5d. Create survivor at +50 (before any earlier session expires) so pruneExpired() removes all 3 at +500.
        now += 50; // t = +50 (survivor expires at +550)
        const survivor = await service1.startPairing(CONFORMANCE_ORIGIN, {
            projectId: 'survivor',
            scopes: ['read'],
            snapshot: snap3,
        });
        const survivorClient = await service1.redeemPairing({ code: survivor.code });

        now += 100; // t = +150
        await service1.syncBrowser(expiredTtl.sessionId, CONFORMANCE_ORIGIN, expiredTtl.ownerToken, { snapshot: snap3 });
        await service1.syncBrowser(survivor.sessionId, CONFORMANCE_ORIGIN, survivor.ownerToken, { snapshot: snap3 });
        now += 150; // t = +300
        await service1.syncBrowser(expiredTtl.sessionId, CONFORMANCE_ORIGIN, expiredTtl.ownerToken, { snapshot: snap3 });
        await service1.syncBrowser(survivor.sessionId, CONFORMANCE_ORIGIN, survivor.ownerToken, { snapshot: snap3 });
        now += 150; // t = +450
        await service1.syncBrowser(expiredTtl.sessionId, CONFORMANCE_ORIGIN, expiredTtl.ownerToken, { snapshot: snap3 });
        await service1.syncBrowser(survivor.sessionId, CONFORMANCE_ORIGIN, survivor.ownerToken, { snapshot: snap3 });

        now += 50; // t = +500: all three earlier sessions expired, survivor still live until +550.
        const store2 = await harness.openStore();
        const service2 = new HostedPairingService({ store: store2, now: () => now, ...ttlOpts });
        const removed = await service2.pruneExpired();
        assert.equal(removed, 3, 'All three expired sessions must be purged.');

        const store3 = await harness.openStore();
        assert.equal(await store3.getSession(expiredCode.sessionId), null);
        assert.equal(await store3.getSession(expiredLease.sessionId), null);
        assert.equal(await store3.getSession(expiredTtl.sessionId), null);
        assert.ok(await store3.getSession(survivor.sessionId));

        const service3 = new HostedPairingService({ store: store3, now: () => now, ...ttlOpts });
        assert.deepEqual(await service3.getProject(survivor.sessionId, survivorClient.token), snap3);

        results.push({ id: 'prune_expired_sessions', ok: true, mode: 'code_lease_and_ttl' });
    });

    // Case 6: Corrupt persisted data fails closed instead of silently wiping state.
    if (options?.requireCorruptionCheck) {
        for (const mode of ['malformed_json', 'invalid_schema'] as const) {
            await withCaseHarness(createStore, async (harness) => {
                if (!harness.corruptStorage) {
                    throw new Error('Conformance harness must supply corruptStorage when requireCorruptionCheck is true.');
                }
                const now = 1_700_000_500_000;
                const snap3 = makeSnapshot(3, 'note("e2").s("triangle")');
                const store1 = await harness.openStore();
                const service1 = new HostedPairingService({ store: store1, now: () => now });
                const owner = await service1.startPairing(CONFORMANCE_ORIGIN, {
                    projectId: `corrupt-${mode}`,
                    scopes: ['read', 'draft'],
                    snapshot: snap3,
                });
                const client = await service1.redeemPairing({ code: owner.code });

                await harness.corruptStorage({ sessionId: owner.sessionId, mode });

                const store2 = await harness.openStore();
                const service2 = new HostedPairingService({ store: store2, now: () => now });
                const isFailClosed = (error: unknown) => error instanceof HostedPairingError && error.status === 500;
                await assert.rejects(() => store2.getSession(owner.sessionId), isFailClosed);
                await assert.rejects(() => service2.getProject(owner.sessionId, client.token), isFailClosed);
                await assert.rejects(
                    () =>
                        service2.submitDraft(owner.sessionId, client.token, {
                            requestId: 'after-corrupt',
                            trackId: 'bass',
                            baseRevision: 3,
                            source: 'note("e2 g2").s("triangle")',
                        }),
                    isFailClosed,
                );
            });
        }
        results.push({ id: 'corrupt_storage_fails_closed', ok: true, mode: 'malformed_json_and_invalid_schema' });
    } else {
        await withCaseHarness(createStore, async (harness) => {
            if (!harness.corruptStorage) {
                results.push({ id: 'corrupt_storage_fails_closed', ok: true, mode: 'skipped_no_hook' });
                return;
            }
            const now = 1_700_000_500_000;
            const snap3 = makeSnapshot(3, 'note("e2").s("triangle")');
            const store1 = await harness.openStore();
            const service1 = new HostedPairingService({ store: store1, now: () => now });
            const owner = await service1.startPairing(CONFORMANCE_ORIGIN, {
                projectId: 'corrupt-check',
                scopes: ['read', 'draft'],
                snapshot: snap3,
            });
            const client = await service1.redeemPairing({ code: owner.code });
            await harness.corruptStorage({ sessionId: owner.sessionId, mode: 'malformed_json' });
            const store2 = await harness.openStore();
            const service2 = new HostedPairingService({ store: store2, now: () => now });
            const isFailClosed = (error: unknown) => error instanceof HostedPairingError && error.status === 500;
            await assert.rejects(() => store2.getSession(owner.sessionId), isFailClosed);
            await assert.rejects(() => service2.getProject(owner.sessionId, client.token), isFailClosed);
            results.push({ id: 'corrupt_storage_fails_closed', ok: true, mode: 'malformed_json' });
        });
    }

    return { ok: true, cases: results };
}

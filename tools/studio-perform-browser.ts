import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

type Action = 'start' | 'stop';
type ReceiptStatus = 'pending' | 'scheduled' | 'rejected' | 'expired';
type Pairing = { sessionId: string; token: string };
type Receipt = { requestId: string; status: ReceiptStatus; expiresAt: number; reason?: string };
class PerformAcceptanceError extends Error {}

export interface StudioPerformBrowserDriver {
    read(expression: string, signal?: AbortSignal): Promise<unknown>;
    click(locator: string, signal: AbortSignal): Promise<void>;
    insertText(text: string, signal: AbortSignal): Promise<void>;
    /** Toggle real Chromium loss of connectivity without offlining the Node IDE client. */
    setOffline(offline: boolean): Promise<void>;
    /** Stop new owner sync requests but leave the owner revoke route reachable. Drain an already sent sync. */
    setSyncBlocked(blocked: boolean): Promise<void>;
}

const trackIds = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
const fixtureSource = 'note("c2*4").s("triangle").gain(0.5).release(0.08)';
const remotePanel = "document.querySelector('[data-studio-pairing-panel]')";
const performOption = `${remotePanel}?.querySelector('[data-studio-pairing-perform]')`;
const section = `document.querySelector('section[aria-label="Track drafts in Code"]')`;
const textarea = `${section}?.querySelector('textarea[aria-label="bass Strudel draft"]')`;
const transportPlaying = `Boolean(document.querySelector('[data-studio-main-transport="playing"]'))`;

function record(value: unknown) {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function literal(value: string) { return JSON.stringify(value); }

function within(scope: string, label: string) {
    return `Array.from((${scope})?.querySelectorAll('button') ?? []).find(el => !el.disabled && el.textContent.trim() === ${literal(label)})`;
}

function sessionPath(pairing: Pairing, tail: string) {
    return `/sessions/${encodeURIComponent(pairing.sessionId)}${tail}`;
}

/** Run with a disposable browser profile and an actual development Studio using the same-origin hosted API. */
export async function runHostedPerformBrowserAcceptance({ appOrigin, driver, localOnly = false }: {
    appOrigin: string; driver: StudioPerformBrowserDriver; localOnly?: boolean;
}) {
    const local = new URL(appOrigin);
    assert.ok(local.origin === appOrigin && local.protocol === 'http:' && local.hostname === '127.0.0.1' && local.port,
        'Perform acceptance requires an exact HTTP loopback Studio origin with a dedicated port.');
    const originGuard = (expression: string) => `location.origin === ${literal(appOrigin)} ? (${expression}) : null`;
    const read = (expression: string, signal?: AbortSignal) => driver.read(originGuard(expression), signal);
    const click = (expression: string, signal: AbortSignal) => driver.click(originGuard(expression), signal);
    const control = async <T>(step: string, work: () => Promise<T>) => {
        try { return await work(); }
        catch (error) {
            const detail = error instanceof PerformAcceptanceError ? ` ${error.message}` : '';
            throw new PerformAcceptanceError(`Perform Chromium acceptance did not complete: ${step}.${detail}`);
        }
    };
    async function wait<T>(check: () => Promise<T | false>, signal: AbortSignal) {
        for (;;) {
            signal.throwIfAborted();
            const result = await check();
            if (result !== false) return result;
            await delay(160, undefined, { signal });
        }
    }
    const show = (predicate: string, signal: AbortSignal) => wait(async () => (await read(predicate, signal)) === true, signal);
    async function ide(path: string, { pairing, body }: { pairing?: Pairing; body?: object } = {}) {
        const response = await fetch(`${appOrigin}/api/studio/v1${path}`, {
            method: body ? 'POST' : 'GET',
            headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(pairing ? { Authorization: `Bearer ${pairing.token}` } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4000),
        });
        const envelope = record(await response.json());
        assert.ok(envelope, 'The relay must return its JSON envelope.');
        return { status: response.status, ok: response.ok && envelope.ok === true, result: record(envelope.result), code: record(envelope.error)?.code };
    }

    async function connect(perform: boolean) {
        const signal = AbortSignal.timeout(25_000);
        await control('wait for the initially unchecked perform option', () => show(`(${performOption})?.checked === false`, signal));
        if (perform) await click(performOption, signal);
        assert.equal(await read(`(${performOption})?.checked`, signal), perform);
        await control('click Create pairing code', () => click(within(remotePanel, 'Create pairing code'), signal));
        const code = await control('wait for the one-time challenge', () => wait(async () => {
            const value = await read(`${remotePanel}?.querySelector('[aria-label="IDE pairing code"]')?.textContent?.trim()`, signal);
            return typeof value === 'string' && /^[A-Za-z0-9_-]{24}$/.test(value) ? value : false;
        }, signal));
        const { ok, result, status } = await control('redeem the challenge on the real route', () => ide('/pair/redeem', { body: { code } }));
        if (!(ok && typeof result?.sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(result.sessionId) &&
            typeof result?.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(result.token))) throw new PerformAcceptanceError(`Unexpected redeem response (HTTP ${status}).`);
        if (!Array.isArray(result.scopes) || [...result.scopes].sort().join(',') !== (perform ? 'perform,read' : 'read')) {
            throw new PerformAcceptanceError('The redeemed pairing returned unexpected scopes.');
        }
        await control('wait for the owner to observe the redeemed pairing', () => show(`Boolean((${remotePanel})?.textContent.includes('IDE paired'))`, signal));
        return { sessionId: result.sessionId, token: result.token };
    }

    async function disconnect(pairing?: Pairing) {
        const signal = AbortSignal.timeout(12_000);
        await click(within(remotePanel, 'Disconnect IDE'), signal);
        await show(`(${remotePanel})?.querySelector('[role="status"]')?.textContent === 'The IDE pairing was revoked.'`, signal);
        if (pairing) {
            const response = await ide(sessionPath(pairing, '/project'), { pairing });
            assert.ok(!response.ok && response.status === 401 && response.code === 'unauthorized');
        }
    }

    async function snapshot(pairing: Pairing) {
        const { ok, result } = await ide(sessionPath(pairing, '/project'), { pairing });
        const tracks = record(result?.tracks);
        assert.ok(ok && Number.isSafeInteger(result?.revision) && tracks && trackIds.every(id => typeof tracks[id] === 'string'));
        return { revision: result?.revision as number, tracks: trackIds.map(id => tracks[id] as string) };
    }

    function receipt(result: Record<string, unknown> | undefined, requestId: string): Receipt {
        assert.ok(result?.requestId === requestId && typeof result.expiresAt === 'number' && Number.isFinite(result.expiresAt));
        assert.ok(result.status === 'pending' || result.status === 'scheduled' || result.status === 'rejected' || result.status === 'expired');
        return { requestId, expiresAt: result.expiresAt, status: result.status, ...(typeof result.reason === 'string' ? { reason: result.reason } : {}) };
    }

    async function enqueue(pairing: Pairing, action: Action) {
        const requestId = randomUUID();
        const response = await ide(sessionPath(pairing, '/commands'), { pairing, body: { requestId, command: { type: 'transport', action } } });
        assert.ok(response.ok && response.result?.status === 'pending', `Expected 2xx and a pending receipt; received HTTP ${response.status}.`);
        return receipt(response.result, requestId);
    }

    async function status(pairing: Pairing, requestId: string) {
        const response = await ide(sessionPath(pairing, `/commands/${encodeURIComponent(requestId)}`), { pairing });
        assert.ok(response.ok);
        return receipt(response.result, requestId);
    }

    const terminal = (pairing: Pairing, requestId: string, signal = AbortSignal.timeout(15_000)) => wait(async () => {
        const result = await status(pairing, requestId);
        return result.status === 'pending' ? false : result;
    }, signal);
    const activitySelector = (action: Action, state: string, reason?: string) =>
        `[aria-label="Recent remote actions"] [data-remote-transport="${action}"][data-remote-result="${state}"]${reason ? `[data-remote-reason="${reason}"]` : ''}`;
    const history = (action: Action, state: string, reason?: string) => show(
        `Array.from((${remotePanel})?.querySelectorAll(${literal(activitySelector(action, state, reason))}) ?? []).some(row => Number.isFinite(Date.parse(row.querySelector('time')?.dateTime)))`,
        AbortSignal.timeout(6000),
    );
    const executedStarts = () => read(`(${remotePanel})?.querySelectorAll(${literal(activitySelector('start', 'executed'))}).length`);
    async function peak(seconds: number) {
        const value = await read(`window.aetherAudioQA.report(${seconds}, ['master']).then(result => result.master?.status === 'measured' ? result.master.peakDbfs : null)`);
        assert.ok(typeof value === 'number' && Number.isFinite(value));
        return value;
    }
    async function quiet() {
        await show(`!${transportPlaying}`, AbortSignal.timeout(8000));
        await delay(450); // Let the engine's already rendered release tail decay after Stop.
        const level = await peak(1.2);
        assert.ok(level <= -75 && await read(transportPlaying) === false);
        return level;
    }

    async function unlockAudio() {
        const signal = AbortSignal.timeout(25_000);
        await click(within(`document.querySelector('nav[aria-label="Studio workspaces"]')`, 'Hub'), signal);
        await click(`Array.from(document.querySelectorAll('button')).find(el => ['START AUDIO', 'INITIALIZE AUDIO'].includes(el.textContent.trim().toUpperCase()) && el.getClientRects().length)`, signal);
        await show('Boolean(window.aetherAudioQA && window.__strudelScheduler__)', signal);
        await click(within(`document.querySelector('nav[aria-label="Studio workspaces"]')`, 'Code'), signal);
    }

    let needsDisconnect = false;
    try {
        await control('open Code, apply the bass fixture without unlocking audio, and open the hosted pairing panel', async () => {
            const signal = AbortSignal.timeout(25_000);
            await click(within(`document.querySelector('nav[aria-label="Studio workspaces"]')`, 'Code'), signal);
            await click(`${section}?.querySelector('[aria-label="Select Bass source"]')`, signal);
            await click(within(section, 'Edit Bass source'), signal);
            await click(textarea, signal);
            assert.equal(await read(`document.activeElement === (${textarea})`, signal), true);
            await driver.insertText(fixtureSource, signal);
            await click(within(section, 'Apply draft'), signal);
            await show(`(${section}) != null && (${textarea}) == null`, signal);
            if (!localOnly) await click(`${remotePanel}?.querySelector('summary')`, signal);
            assert.equal(await read('Boolean(window.aetherAudioQA)'), false);
        });
        if (localOnly) {
            await control('native local audio unlock and worklet readiness', unlockAudio);
            const initial = await control('quiet master PCM after native audio unlock', quiet);
            const signal = AbortSignal.timeout(20_000);
            await read(`(() => {
                window.qaLocalTransportClicks = 0;
                document.querySelector('[aria-label="Live session transport"] button[aria-label="Play"]').addEventListener('click', () => { window.qaLocalTransportClicks++; });
                return true;
            })()`);
            await control('click the native local Start playback button', () => click(`document.querySelector('[aria-label="Live session transport"] button[aria-label="Play"]')`, signal));
            await control('native local Start enters playing state', () => show(transportPlaying, signal)).catch(async () => {
                const phase = await read(`document.querySelector('[data-studio-main-transport]')?.getAttribute('data-studio-main-transport')`);
                const active = await read(`/\\b1 ACTIVE\\b/.test(document.body.innerText)`);
                const clickReceived = await read('window.qaLocalTransportClicks > 0');
                const contextRunning = await read('window.getStudioAudioOutput?.()?.context?.state === "running"');
                const armed = await read(`Boolean(document.querySelector('[data-studio-transport-armed="true"]'))`);
                const audible = await peak(1.2).catch(() => null);
                throw new Error(`Local Start did not enter playing state (phase: ${['idle','loading','locked','error'].includes(String(phase)) ? phase : 'unavailable'}; armed: ${armed === true}; bass fixture active: ${active === true}; native click received: ${clickReceived === true}; context running: ${contextRunning === true}; master peak: ${audible ?? 'unavailable'} dBFS).`);
            });
            const start = await control('native local Start produces master PCM', async () => {
                const level = await peak(1.5);
                assert.ok(level > -55);
                return level;
            });
            await control('native Stop control is clickable', () => click(`document.querySelector('[aria-label="Live session transport"] button[aria-label="Stop"]')`, signal));
            const stop = await control('native Stop silences master PCM', quiet);
            return { ok: true, mode: 'local_only', peakMasterDbfs: { initial, start, stop } };
        }
        await control('default unchecked grant cannot enqueue a transport command (403), then revoke', async () => {
            needsDisconnect = true;
            const pairing = await connect(false);
            const response = await ide(sessionPath(pairing, '/commands'), {
                pairing, body: { requestId: randomUUID(), command: { type: 'transport', action: 'start' } },
            });
            if (response.ok || response.status !== 403 || response.code !== 'insufficient_scope') {
                throw new PerformAcceptanceError(`Expected missing-perform denial (403); received HTTP ${response.status}.`);
            }
            await control('confirm native Disconnect revoked the read-only pairing', () => disconnect(pairing));
            needsDisconnect = false;
        });
        const pairing = await control('explicitly opt in and redeem a new perform pairing', async () => {
            needsDisconnect = true;
            return connect(true);
        });
        const baseline = await control('read the five-track baseline and nonempty bass from the real relay', async () => {
            const value = await snapshot(pairing);
            assert.ok(value.revision > 0 && value.tracks[1].includes('triangle'));
            return value;
        });
        const unchanged = async () => assert.equal(JSON.stringify(await snapshot(pairing)) === JSON.stringify(baseline), true);

        const lockedPeakDbfs = await control('locked start is rejected, then remains silent after the musician clicks Start Audio', async () => {
            const pending = await enqueue(pairing, 'start');
            const result = await terminal(pairing, pending.requestId);
            assert.ok(result.status === 'rejected' && result.reason === 'user_action_required');
            await history('start', 'rejected', 'user_action_required');
            assert.equal(await read('Boolean(window.aetherAudioQA)'), false);
            await unlockAudio();
            const level = await quiet();
            assert.equal(await executedStarts(), 0);
            await unchanged();
            return level;
        });

        const { startPeakDbfs, stopPeakDbfs } = await control('authorized Start produces master PCM and authorized Stop silences it without project edits', async () => {
            const start = await enqueue(pairing, 'start');
            assert.equal((await terminal(pairing, start.requestId)).status, 'scheduled');
            await history('start', 'executed');
            await show(transportPlaying, AbortSignal.timeout(6000));
            const startPeakDbfs = await peak(1.5);
            assert.ok(startPeakDbfs > -55);
            await unchanged();
            const stop = await enqueue(pairing, 'stop');
            assert.equal((await terminal(pairing, stop.requestId)).status, 'scheduled');
            await history('stop', 'executed');
            const stopPeakDbfs = await quiet();
            await unchanged();
            return { startPeakDbfs, stopPeakDbfs };
        });

        const offlinePeakDbfs = await control('Chromium stays offline past the server TTL and does not play the expired request after reconnect', async () => {
            const startsBefore = await executedStarts();
            await driver.setOffline(true);
            await show('navigator.onLine === false', AbortSignal.timeout(5000));
            const pending = await enqueue(pairing, 'start');
            assert.equal((await status(pairing, pending.requestId)).status, 'pending');
            const remaining = pending.expiresAt - Date.now();
            assert.ok(remaining > 0 && remaining <= 15_000, 'A remote playback command must have a short expiry.');
            await delay(remaining + 150);
            assert.equal((await terminal(pairing, pending.requestId)).status, 'expired');
            await driver.setOffline(false);
            const reconnect = AbortSignal.timeout(15_000);
            await show('navigator.onLine === true', reconnect);
            await show(`Boolean((${remotePanel})?.textContent.includes('IDE paired'))`, reconnect);
            const level = await quiet();
            assert.equal(await executedStarts(), startsBefore);
            await unchanged();
            return level;
        });

        const revokedPeakDbfs = await control('native Disconnect revokes the queued command before the relay can deliver it', async () => {
            const startsBefore = await executedStarts();
            await driver.setSyncBlocked(true);
            const queued = await enqueue(pairing, 'start');
            assert.equal((await status(pairing, queued.requestId)).status, 'pending');
            await unchanged();
            await disconnect(pairing);
            needsDisconnect = false;
            const response = await ide(sessionPath(pairing, `/commands/${encodeURIComponent(queued.requestId)}`), { pairing });
            assert.ok(!response.ok && response.status === 401 && response.code === 'unauthorized');
            await driver.setSyncBlocked(false);
            const level = await quiet();
            assert.equal(await executedStarts(), startsBefore);
            return level;
        });

        return { ok: true, scopes: 'opt_in', locked: 'user_action_required', offline: 'expired', revokeQueued: 'confirmed',
            revision: baseline.revision, tracksCompared: trackIds.length, peakMasterDbfs: { locked: lockedPeakDbfs, start: startPeakDbfs, stop: stopPeakDbfs, offline: offlinePeakDbfs, revoked: revokedPeakDbfs } };
    } finally {
        if (needsDisconnect) {
            // Prevent an expired or unexpected pending command from winning cleanup's reconnect/revoke race.
            await driver.setSyncBlocked(true).catch(() => {});
            await driver.setOffline(false).catch(() => {});
            if (await read(`Boolean(${within(remotePanel, 'Disconnect IDE')})`).catch(() => false)) await disconnect().catch(() => {});
        }
        await driver.setSyncBlocked(false).catch(() => {});
        await driver.setOffline(false).catch(() => {});
    }
}

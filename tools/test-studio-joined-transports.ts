import { runJoinedBassAcceptance, type JoinedBassBrowser, type JoinedBassClient, type JoinedBassReport } from './test-studio-joined-bass';

export type JoinedTransport = 'http' | 'mcp';

export interface JoinedTransportFixture {
    client: JoinedBassClient;
    browser: JoinedBassBrowser;
    /** Revoke only this pairing and close its disposable browser/client. */
    close(): Promise<void>;
}

export type JoinedTransportResult = {
    transport: JoinedTransport;
    report: JoinedBassReport | { ok: false; code: 'fixture_unavailable'; message: string };
    cleanup: 'complete' | 'failed' | 'not_opened';
};

/** The caller supplies real local server/client participants; no successful path is fabricated here. */
export async function runJoinedBassTransports(options: {
    /** Create and pair a fresh stopped project for each transport. Do not reuse a tab or client. */
    openFixture: (transport: JoinedTransport) => Promise<JoinedTransportFixture>;
    timeoutMs?: number;
    pollIntervalMs?: number;
}): Promise<JoinedTransportResult[]> {
    const outcomes: JoinedTransportResult[] = [];
    for (const transport of ['http', 'mcp'] as const) {
        let fixture: JoinedTransportFixture;
        try { fixture = await options.openFixture(transport); }
        catch {
            outcomes.push({ transport, report: { ok: false, code: 'fixture_unavailable', message: 'Could not open a fresh paired fixture.' }, cleanup: 'not_opened' });
            continue;
        }
        const report = await runJoinedBassAcceptance({
            browser: fixture.browser, client: fixture.client, timeoutMs: options.timeoutMs, pollIntervalMs: options.pollIntervalMs,
        });
        let cleanup: JoinedTransportResult['cleanup'] = 'complete';
        try { await fixture.close(); }
        catch { cleanup = 'failed'; }
        outcomes.push({ transport, report, cleanup });
    }
    return outcomes;
}

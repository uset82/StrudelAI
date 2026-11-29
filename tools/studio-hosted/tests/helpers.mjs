// Shared helpers for the studio-hosted test suites.

import { fixtureTracks, startMockStudioServer } from '../mock-server.mjs';
import { StudioHostedHttpClient } from '../http-client.mjs';

export const TEST_TOKEN = 'test-hosted-token'; // read + write
export const TEST_READONLY_TOKEN = 'test-readonly-token'; // read only
export const TEST_SESSION = 'sess-test-1';
export const FIXTURE = fixtureTracks();

export async function withMock(run, options = {}) {
    const mock = await startMockStudioServer({ token: TEST_TOKEN, readOnlyToken: TEST_READONLY_TOKEN, session: TEST_SESSION, ...options });
    try {
        return await run(mock);
    } finally {
        await mock.stop();
    }
}

export function makeClient(mock, overrides = {}) {
    return new StudioHostedHttpClient({
        baseUrl: mock.url,
        session: TEST_SESSION,
        token: TEST_TOKEN,
        timeoutMs: 1500,
        ...overrides,
    });
}

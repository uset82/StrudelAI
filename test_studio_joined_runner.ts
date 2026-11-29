import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createJoinedCodeHarness } from './tools/studio-joined-code-driver';
import { runJoinedBassTransports } from './tools/test-studio-joined-transports';

test('the Code driver uses a native export and guards Apply/Undo by expected browser revision', async () => {
    const activated: string[] = [];
    let download = '';
    const harness = createJoinedCodeHarness({ origin: 'http://127.0.0.1:3000', isolatedFixture: true, driver: {
        async read(expression) { assert.match(expression, /revision = [34]/); return true; },
        async click(locator) {
            activated.push(locator);
            assert.match(locator, /location.origin !== "http:\/\/127.0.0.1:3000"/);
            if (locator.includes('Export snapshot')) await writeFile(join(download, 'studio-project.json'), '{"revision":2}');
        },
        async downloadTo(directory) { download = directory; },
    } });
    const signal = AbortSignal.timeout(2_000);
    assert.deepEqual(await harness.exportSnapshot(signal), { revision: 2 });
    await harness.clickCodeControl({ label: 'Apply draft', revision: 2, draft: { id: 'draft-id', trackId: 'bass', baseRevision: 2, source: 'note("e2")' } }, signal);
    await harness.clickCodeControl({ label: 'Undo', revision: 3 }, signal);
    assert.match(activated[1], /Apply draft/);
    assert.match(activated[1], /bass Strudel draft/);
    assert.match(activated[2], /Undo/);
    assert.equal(activated.length, 3);
});

test('a failed fixture stays separate, closes if opened and never masks MCP as tested by HTTP', async () => {
    const calls: string[] = [];
    const never = async (): Promise<never> => { throw new Error('private test error'); };
    const results = await runJoinedBassTransports({
        async openFixture(transport) {
            calls.push(`open ${transport}`);
            if (transport === 'mcp') return never();
            return {
                client: { readProject: never, proposeDraft: never, readDraftStatus: never },
                browser: { readProject: never, readReviewedDraft: never, approveReviewedDraft: never, undoBassEdit: never },
                async close() { calls.push('close http'); },
            };
        },
    });
    assert.deepEqual(calls, ['open http', 'close http', 'open mcp']);
    assert.deepEqual(results.map(result => [result.transport, !result.report.ok && result.report.code, result.cleanup]), [
        ['http', 'adapter_failed', 'complete'], ['mcp', 'fixture_unavailable', 'not_opened'],
    ]);
    assert.doesNotMatch(JSON.stringify(results), /private test error/);
});

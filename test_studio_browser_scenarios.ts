import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { test } from 'node:test';
import { createStudioBrowserScenarioRunner, isStudioBrowserDiscovery, listStudioBrowserScenarios } from './tools/studio-browser-scenarios';

const expected = [
    ['mixer-review', 'mixer'], ['arrangement-review', 'arrangement'], ['garden-review', 'garden'],
    ['ssnn-lifecycle', 'ssnn'], ['voice-render', 'voice'], ['dj-set-review', 'dj-set'], ['dj-audio', 'dj'],
] as const;
const pcmScenarios = new Set(['voice-render', 'dj-audio']);

test('lists only known loopback workflows, with honest audio coverage', () => {
    const listed = listStudioBrowserScenarios();
    assert.deepEqual(listed.map(({ id }) => id), expected.map(([id]) => id));
    for (const scenario of listed) {
        assert.equal(scenario.mode, 'browser');
        assert.equal(scenario.scenarioVersion, 1);
        assert.ok(scenario.description.length > 0);
        assert.equal(scenario.audioCoverage, pcmScenarios.has(scenario.id) ? 'pcm' : 'none');
    }
    // Metadata is a copy, not executable registry state.
    listed.pop();
    assert.equal(listStudioBrowserScenarios().length, expected.length);
});

test('each public name maps only to its absolute, existing harness with an exact origin', async () => {
    for (const [id, stem] of expected) {
        let calls = 0;
        const run = createStudioBrowserScenarioRunner(async (script, target) => {
            calls++;
            assert.ok(isAbsolute(script) && existsSync(script));
            assert.equal(basename(script), `test-studio-${stem}-browser.mjs`);
            assert.equal(target, 'http://[::1]:3000');
            return 'passed';
        });
        const result = await run(id, 'http://[::1]:3000/');
        assert.equal(calls, 1);
        assert.equal(result.scenarioId, id);
        assert.equal(result.status, 'passed');
        assert.equal(result.browserAudio, pcmScenarios.has(id) ? 'tested' : 'not_tested');
        if (id === 'dj-audio') assert.match(result.reason, /Physical outputs and listening were not tested/);
        assert.equal(result.versions.scenario, 1);
        assert.equal(result.versions.tool, 1);
        assert.equal(result.versions.node, process.version);
    }
});

test('malformed IDs and URL tricks never reach the executor and are never echoed', async () => {
    let calls = 0;
    const run = createStudioBrowserScenarioRunner(async () => { calls++; return 'passed'; });
    for (const input of [
        '', ' localhost', 'http://localhost.example', 'https://localhost:3000', 'file:///localhost',
        'http://user:super-secret@localhost', 'http://localhost@evil.test', 'http://127.1',
        'http://2130706433', 'http://0177.0.0.1', 'http://127.0.0.2', 'http://0.0.0.0:3000',
        'http://localhost:65536', 'http://localhost:0', 'http://localhost:00080', 'http://localhost:',
        'http://localhost/path', 'http://localhost/.', 'http://localhost/foo/..', 'http://localhost/%2e',
        'http://localhost?', 'http://localhost#', 'http://localhost/?super-secret', 'http://localhost/#super-secret',
        'http://localhost//', 'http://localhost\\evil', 'http://localhost\n', 'http://localhost\t',
    ]) {
        const result = await run('voice-render', input);
        assert.equal(result.status, 'failed', input);
        assert.equal(result.browserAudio, 'not_tested');
        assert.doesNotMatch(JSON.stringify(result), /super-secret/);
    }
    for (const id of ['__proto__', 'constructor', '../test-studio-audio-browser.mjs', 'super-secret'.repeat(5000)]) {
        const result = await run(id, 'http://127.0.0.1:3000');
        assert.equal(result.scenarioId, 'unknown');
        assert.equal(result.status, 'failed');
        assert.ok(JSON.stringify(result).length < 500);
    }
    assert.equal(calls, 0);
});

test('capability skips and all failures never claim tested audio or report raw errors', async () => {
    for (const outcome of ['missing_browser', 'missing_node', 'unavailable', 'wrong_studio', 'failed', 'missing_harness', 'timeout', 'interrupted'] as const) {
        const run = createStudioBrowserScenarioRunner(async () => outcome);
        for (const id of pcmScenarios) {
            const report = await run(id, 'http://localhost:3000');
            assert.equal(report.status, ['missing_browser', 'missing_node', 'unavailable'].includes(outcome) ? 'skipped' : 'failed');
            assert.equal(report.browserAudio, 'not_tested');
            assert.ok(report.reason.length > 0);
        }
    }
    const error = createStudioBrowserScenarioRunner(async () => { throw new Error('super-secret'); });
    const report = await error('voice-render', 'http://127.0.0.1');
    assert.equal(report.status, 'failed');
    assert.doesNotMatch(JSON.stringify(report), /super-secret/);
});

test('preflight identifies the versioned public, read-only discovery contract', () => {
    const manifest = {
        version: '1.0.0', description: 'Local discovery',
        access: { http: 'discovery_only', hostedToolCalls: false, local: ['cli', 'mcp_stdio'] },
        links: { self: '/api/studio/capabilities', openapi: '/api/studio/openapi' },
        tools: [{ id: 'studio_status' }], capabilities: [{ surface: 'hub' }],
    };
    assert.equal(isStudioBrowserDiscovery(manifest), true);
    for (const invalid of [null, [], 'Studio', {}, { ...manifest, version: '2.0.0' }, { ...manifest, tools: [{}] },
        { ...manifest, capabilities: [] }, { ...manifest, links: { self: '/' } },
        { ...manifest, access: { ...manifest.access, hostedToolCalls: true } }]) {
        assert.equal(isStudioBrowserDiscovery(invalid), false);
    }
});

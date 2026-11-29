import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listStudioScenarios, runStudioScenario, studioScenarioIdSchema } from './src/lib/studio/scenarios';

const ids = ['bass-edit-undo', 'mixer-edit-undo', 'dj-set-plan', 'dj-phrase-timing', 'pcm-calibration'] as const;
const noBass = () => { throw new Error('Unexpected bass fixture call'); };

test('scenario discovery has exactly the checked-in IDs with detached coverage and explicit limitations', () => {
    const catalog = listStudioScenarios();
    assert.deepEqual(studioScenarioIdSchema.options, ids);
    assert.deepEqual(catalog.map(s => s.scenarioId), ids);
    assert.ok(!studioScenarioIdSchema.safeParse('custom script').success);
    assert.ok(catalog.every(s => s.scenarioVersion === 1 && s.description && s.coverage.length && s.browserAudio === 'not_tested'));
    catalog[0].coverage.pop();
    assert.equal(listStudioScenarios()[0].coverage.length, 3);
});

test('bass callback check results are preserved, failures reported without leaking exceptions', () => {
    const checks = ['source validation', 'draft leaves active source unchanged', 'apply touches only bass', 'undo restores all tracks'];
    const passed = runStudioScenario('bass-edit-undo', () => ({ checks }));
    assert.deepEqual(passed.checks, checks);
    assert.equal(passed.status, 'passed');
    assert.deepEqual(passed.diagnostics, []);
    assert.equal(passed.audio.status, 'skipped');
    assert.equal(passed.browserAudio, 'not_tested');
    for (const failed of [() => null, () => ({ checks: [] }), noBass]) {
        const result = runStudioScenario('bass-edit-undo', failed);
        assert.equal(result.status, 'failed');
        assert.equal(result.diagnostics.length, 1);
        assert.doesNotMatch(result.diagnostics[0], /Unexpected bass fixture call/);
        assert.deepEqual(result.checks, []);
        assert.equal(result.audio.status, 'skipped');
    }
});

test('scenario reports contain results of domain checks, and no browser audio or transport claims', () => {
    const expected: Record<Exclude<typeof ids[number], 'bass-edit-undo'>, RegExp[]> = {
        'mixer-edit-undo': [/tempo, bass gain/, /five parts/, /immutable/, /inverse edits restore/],
        'dj-set-plan': [/CC0 fixture tracks/, /confirmation, with no playback/, /unlisted media/, /unchanged/],
        'dj-phrase-timing': [/rate-matched/, /off-beat/, /next shared bar/, /eight 4\/4 bars/],
        'pcm-calibration': [/sine peak/, /polarity channels/, /nearest FFT bin/, /silence reaches/],
    };
    for (const id of ids) {
        if (id === 'bass-edit-undo') continue;
        const result = runStudioScenario(id, noBass);
        assert.equal(result.scenarioId, id);
        assert.equal(result.status, 'passed', JSON.stringify(result.diagnostics));
        assert.equal(result.projectVersion, 1);
        assert.equal(result.scenarioVersion, 1);
        assert.equal(result.browserAudio, 'not_tested');
        assert.equal(result.audio.status, id === 'pcm-calibration' ? 'measured' : 'skipped');
        assert.deepEqual(result.diagnostics, []);
        for (const check of expected[id]) assert.ok(result.checks.some(label => check.test(label)), String(check));
        assert.deepEqual(runStudioScenario(id, noBass), result, 'Reports are deterministic');
        if (id === 'mixer-edit-undo' || id === 'dj-set-plan') assert.equal(result.metrics, undefined);
    }
});

test('phrase clock metrics and PCM frequency, levels, sample rate and silence floor match fixed references', () => {
    assert.deepEqual(runStudioScenario('dj-phrase-timing', noBass).metrics, { startSec: 7.25, durationSec: 16, endSec: 23.25, leaderBar: 3 });
    const metrics = runStudioScenario('pcm-calibration', noBass).metrics;
    assert.ok(metrics && metrics.peakDbfs !== null && metrics.rmsDbfs !== null);
    assert.equal(metrics.sampleRate, 48000);
    assert.equal(metrics.toneHz, 1000);
    assert.equal(metrics.peakFrequencyHz, 85 * 48000 / 4096);
    assert.ok(Math.abs(metrics.peakDbfs + 6.0206) < 0.01);
    assert.ok(Math.abs(metrics.rmsDbfs + 9.0309) < 0.01);
    assert.equal(metrics.silenceDbfs, -120);
});

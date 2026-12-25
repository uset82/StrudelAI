import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { buildTakeCheckReport, dropoutLabel, dropoutsBetween, readDropouts, type DropoutReading } from './src/lib/studio/takeCheck';

const reading = (events: number, at: number, watchedSeconds = at): DropoutReading =>
    ({ events, seconds: events / 100, watchedSeconds, at });
const counted = (events: number) => dropoutsBetween(reading(5, 10), reading(5 + events, 130));
const report = (over: Partial<Parameters<typeof buildTakeCheckReport>[0]> = {}) => buildTakeCheckReport({
    cues: [{ status: 'applied', lateMs: 0 }, { status: 'applied' }],
    peakDbfs: -3, lateQueriesLastSec: 0, dropouts: counted(0), drumSampleStatus: 'samples', ...over,
});

test('a clean take passes and says so', () => {
    const clean = report();
    assert.equal(clean.verdict, 'pass');
    assert.deepEqual([clean.cuesApplied, clean.cuesExpired, clean.cuesTotal], [2, 0, 2]);
    assert.equal(dropoutLabel(clean), '0');
});

test('dropouts during the take turn a pass into a warning', () => {
    const broken = report({ dropouts: counted(12) });
    assert.equal(broken.verdict, 'warn');
    assert.deepEqual([broken.dropouts, broken.dropoutMs], [12, 120]);
    assert.equal(dropoutLabel(broken), '12 (120 ms), speakers only');
});

test('damage to the recording still fails, and lateness still warns', () => {
    assert.equal(report({ cues: [{ status: 'expired' }], dropouts: counted(12) }).verdict, 'fail');
    const hot = report({ peakDbfs: -0.01 });
    assert.deepEqual([hot.verdict, hot.clipped], ['fail', true]);
    assert.equal(report({ cues: [{ status: 'applied', lateMs: 40 }] }).verdict, 'warn');
    assert.equal(report({ lateQueriesLastSec: 1 }).verdict, 'warn');
});

test('a browser that cannot count dropouts never claims there were none', () => {
    assert.equal(readDropouts({ currentTime: 3 } as BaseAudioContext), null);
    const blind = report({ dropouts: dropoutsBetween(null, null) });
    assert.deepEqual([blind.verdict, blind.dropouts, dropoutLabel(blind)], ['pass', null, 'not measured']);
    assert.equal(dropoutLabel({}), 'not measured', 'Reports saved before this check existed');
});

test('reads the counter from the audio context', () => {
    const context = { currentTime: 9, playbackStats: { underrunEvents: 4, underrunDuration: 0.04, totalDuration: 8.5 } };
    assert.deepEqual(readDropouts(context as unknown as BaseAudioContext), { events: 4, seconds: 0.04, watchedSeconds: 8.5, at: 9 });
});

test('a hidden tab stops the counter, so silence from it is not proof', () => {
    const hidden = dropoutsBetween(reading(5, 10), reading(5, 130, 60));
    assert.deepEqual(hidden, { dropouts: null, dropoutMs: null });
    assert.equal(dropoutsBetween(reading(5, 10), reading(8, 130, 60)).dropouts, 3, 'What it did see still counts');
    assert.equal(dropoutsBetween(reading(5, 10), reading(5, 130, 129)).dropouts, 0, 'It lags by about a second');
    assert.equal(dropoutsBetween(reading(5, 10), reading(0, 3)).dropouts, null, 'A new audio context starts from zero');
});

test('the installed SuperDough opens one steady buffer, however often it is patched', () => {
    const entry = createRequire(import.meta.url).resolve('superdough');
    const patch = () => {
        execFileSync(process.execPath, ['tools/patch-superdough.mjs']);
        return readFileSync(entry, 'utf8');
    };
    const once = patch();
    assert.equal(once.match(/new AudioContext\(\{ latencyHint: 0\.03 \}\)/g)?.length, 1);
    assert.equal(patch(), once);
});

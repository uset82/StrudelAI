import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkBeats, heardParts, scoreBenchRun, secondsTo } from './tools/live-dj-bench/score.mjs';
import { createPairApprovalState, handleVisiblePairApproval, PERFORMER_DEFAULT_VIOLATION } from './tools/live-dj-bench/run.mjs';
import { bpmToCps, TempoMap } from './src/lib/strudel/tempoMap';

type Move = { targetBar: number; beat?: number; label: string; bpm?: number; bpmBars?: number; edits?: { trackId: string; source: string }[]; operations?: { trackId: string }[] };
const task = JSON.parse(readFileSync('bench/live-dj/tasks/beat-tempo-40.json', 'utf8')) as { bars: number; bpm: number; performerMoves: Move[]; acceptance: object };
const placeOf = ({ targetBar, beat = 1 }: Move) => targetBar + (beat - 1) / 4;
const changes = task.performerMoves.filter(move => move.bpm).map(move => ({ bar: placeOf(move), bpm: move.bpm!, bars: move.bpmBars }));

/** A take in which everything went as planned: all moves on their beat, every part heard, no dropouts. */
function perfectRun() {
    const ledger = task.performerMoves.map(move => ({
        label: move.label, bar: move.targetBar, ...(move.beat ? { beat: move.beat } : {}), plannedBar: move.targetBar, lateMs: 0,
        seconds: Math.round(1e4 * secondsTo(placeOf(move), task.bpm, changes)) / 1e4,
        changes: (move.edits ?? []).map(edit => ({ track: edit.trackId, kind: 'pattern', value: edit.source })),
    }));
    const playing = { drums: [1, 40], bass: [1, 40], melody: [9, 40], voice: [17, 32], fx: [17, 40] };
    const stemPeaks: Record<string, Record<number, number>> = {};
    for (const [stem, [from, to]] of Object.entries(playing)) {
        stemPeaks[stem] = {};
        for (let bar = 1; bar <= task.bars; bar++) stemPeaks[stem][bar] = bar >= from && bar <= to ? .3 : 0;
    }
    return {
        task, target: 'http://127.0.0.1:3172', actualBpm: task.bpm, startedAt: '', finishedAt: '', ledger, stemPeaks, dropouts: 0 as number | null, maxPeakDbfs: -3, interventions: 1,
        cues: ledger.map(entry => ({ label: entry.label, status: 'applied', plannedBar: entry.bar, targetBar: entry.bar, actualBar: entry.bar, lateMs: 0 })),
    };
}

test("the benchmark's clock follows jumps and glides, as the studio's own clock does", () => {
    assert.equal(secondsTo(11, 120), 20);
    assert.equal(secondsTo(9, 120, [{ bar: 5, bpm: 96 }]), 18);
    assert.ok(Math.abs(secondsTo(3, 120, [{ bar: 1, bpm: 240, bars: 2 }]) - 4 * Math.log(2)) < 1e-9);
    const studio = TempoMap.steady(0, 0, bpmToCps(task.bpm)).plan(0, changes.map(({ bar, bpm, bars }) => ({ cycle: bar - 1, bpm, bars })));
    for (let bar = 1; bar <= task.bars; bar += .25) assert.ok(Math.abs(secondsTo(bar, task.bpm, changes) - studio.timeAt(bar - 1)) < 1e-6, `bar ${bar}`);
});

test('a take that did everything passes', () => {
    const run = perfectRun(), card = scoreBenchRun(run);
    assert.deepEqual(card.hardGateFailures, []);
    assert.equal(card.passed, true);
    assert.equal(card.totalScore, 100);
    assert.ok(checkBeats(task, run.ledger).every(({ offMs }: { offMs: number }) => offMs <= .1));
    assert.deepEqual(heardParts(task, run.ledger, run.stemPeaks).map(({ stem, from, to }: { stem: string; from: number; to: number }) => `${stem} ${from}-${to}`),
        ['drums 1-32', 'drums 33-40', 'bass 1-40', 'melody 9-40', 'voice 17-32', 'fx 17-40']);
    assert.deepEqual(heardParts({ bars: 8, initialSource: 'stack(\n  // DRUMS\n  s("~ ~ ~ ~").gain(0.2)\n)' }, [], {}), [], 'nobody has to hear rests');
});

test('one fault is enough to fail: a move off its beat, a missing move, a dropout, a silent part', () => {
    const failures = (change: (run: ReturnType<typeof perfectRun>) => void) => {
        const run = perfectRun();
        change(run);
        const card = scoreBenchRun(run);
        assert.equal(card.passed, false);
        return card.hardGateFailures.join(' | ');
    };
    // The echo throw comes after the glide, so its second is right only if the glide was worked out.
    assert.match(failures(run => { run.ledger.find(entry => entry.label === 'Echo throw')!.seconds += .02; }), /^"Echo throw" landed 20 ms off its beat/);
    assert.match(failures(run => { run.ledger.find(entry => entry.label === 'Drum cut off the beat')!.beat = 2; }), /^"Drum cut off the beat" is not in the log/);
    assert.match(failures(run => { run.dropouts = 3; }), /^Dropouts 3 exceeded limit 0$/);
    assert.match(failures(run => { run.dropouts = null; }), /could not count dropouts/);
    assert.match(failures(run => { for (let bar = 17; bar <= 32; bar++) run.stemPeaks.voice[bar] = 0; }), /^voice was silent in bars 17 to 32/);
});

type FakePairCard = {
    requestId: string;
    visible: boolean;
    disabled: boolean;
    checked: boolean;
    errorVisible: boolean;
    checkCalls: number;
    clickCalls: number;
    onClick?: () => void;
};

function makeFakePairPage(card: FakePairCard) {
    const locator = (selector: string) => ({
        first() {
            const isApprove = selector.startsWith('[data-ide-pair-approve');
            const isToggle = selector.startsWith('[data-ide-pair-performer-toggle');
            const isError = selector.startsWith('[data-ide-pair-error');
            return {
                async isVisible() {
                    if (isError) return card.visible && card.errorVisible;
                    return card.visible;
                },
                async isDisabled() {
                    return isApprove ? card.disabled : false;
                },
                async getAttribute(name: string) {
                    if (name === 'data-ide-pair-approve' || name === 'data-ide-pair-performer-toggle') return card.requestId;
                    return null;
                },
                async isChecked() {
                    return isToggle ? card.checked : false;
                },
                async check() {
                    if (isToggle) {
                        card.checkCalls++;
                        card.checked = true;
                    }
                },
                async click() {
                    if (isApprove) {
                        card.clickCalls++;
                        card.onClick?.();
                    }
                },
            };
        },
    });
    return { locator };
}

test('a deliberately slow Performer approval checks the default once and raises no false alarm', async () => {
    const card: FakePairCard = {
        requestId: 'req-slow-1',
        visible: true,
        disabled: false,
        checked: false,
        errorVisible: false,
        checkCalls: 0,
        clickCalls: 0,
        onClick() {
            // Simulate a slow approval: the button disables and the sheet stays mounted across several poll ticks.
            card.disabled = true;
        },
    };
    const page = makeFakePairPage(card);
    const state = createPairApprovalState();
    const noSleep = async () => {};

    // First poll: sees unticked default, ticks it, clicks Approve.
    assert.equal(await handleVisiblePairApproval(page, 'performer', state, noSleep), true);
    assert.equal(card.checked, true);
    assert.equal(card.checkCalls, 1);
    assert.equal(card.clickCalls, 1);

    // Subsequent polls while the slow approval is still in flight (button disabled, checkbox ticked):
    // must not throw a false alarm and must not click again.
    assert.equal(await handleVisiblePairApproval(page, 'performer', state, noSleep), false);
    assert.equal(await handleVisiblePairApproval(page, 'performer', state, noSleep), false);

    // Even if a slow approval leaves the button enabled briefly before hiding, it must neither throw nor double-click.
    card.disabled = false;
    assert.equal(await handleVisiblePairApproval(page, 'performer', state, noSleep), false);
    assert.equal(card.checkCalls, 1);
    assert.equal(card.clickCalls, 1);

    // If the approval fails with a visible error banner, retrying clicks Approve without raising the default alarm.
    card.errorVisible = true;
    assert.equal(await handleVisiblePairApproval(page, 'performer', state, noSleep), true);
    assert.equal(card.checkCalls, 1);
    assert.equal(card.clickCalls, 2);
});

test('a Performer mode checkbox that really is ticked at the start still raises the security violation', async () => {
    const card: FakePairCard = {
        requestId: 'req-preticked-1',
        visible: true,
        disabled: false,
        checked: true,
        errorVisible: false,
        checkCalls: 0,
        clickCalls: 0,
    };
    const page = makeFakePairPage(card);
    const state = createPairApprovalState();
    const noSleep = async () => {};

    await assert.rejects(
        () => handleVisiblePairApproval(page, 'performer', state, noSleep),
        new RegExp(PERFORMER_DEFAULT_VIOLATION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
    assert.equal(card.checkCalls, 0);
    assert.equal(card.clickCalls, 0);

    // A second distinct request that arrives pre-ticked after an earlier valid approval is still caught.
    const secondState = createPairApprovalState();
    const firstCard: FakePairCard = { ...card, requestId: 'req-ok-1', checked: false };
    assert.equal(await handleVisiblePairApproval(makeFakePairPage(firstCard), 'performer', secondState, noSleep), true);
    const secondCard: FakePairCard = { ...card, requestId: 'req-bad-2', checked: true };
    await assert.rejects(
        () => handleVisiblePairApproval(makeFakePairPage(secondCard), 'performer', secondState, noSleep),
        new RegExp(PERFORMER_DEFAULT_VIOLATION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
});

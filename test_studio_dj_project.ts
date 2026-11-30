import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startDjProjectJournal, type DjProjectState } from './src/lib/dj/projectExport';
import type { DjMixCueSheet } from './src/lib/dj/mixRecording';
import { listStudioDjTracks } from './src/lib/studio/djSetPlan';

const plan = { version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 } } as const;
const decks = { A: { bpm: 120, downbeatSec: 0, speed: 1, cues: [0, null, null, null] },
    B: { bpm: 130, downbeatSec: 0.2, speed: 120 / 130, cues: [0.2, null, null, null] } };
const state: DjProjectState = { plan, decks, transition: null };
const transition = { intent: { version: 1 as const, ...plan.transition }, when: 102, duration: 16, end: 118,
    startFraction: 0, endFraction: 1, leaderBar: 9, followerBarAligned: true, beatsPerBar: 4 as const };
const positions = { A: 2, B: 0.2 };
const sheet: DjMixCueSheet = {
    version: 1, sampleRate: 48000, durationSeconds: 20, frames: 960000, stopReason: 'user',
    assets: listStudioDjTracks().map((t, i) => ({ ...t, source: 'cc0-demo', deck: i === 0 ? 'A' : 'B' })),
    marks: [{ type: 'play', deck: 'A', offsetSeconds: 0, assetId: plan.decks.A }, { type: 'crossfade', value: 1, offsetSeconds: 17.75 }],
};

test('export reconstructs the approved set, initial grids, hotcue/speed edits and one scheduled fade on the WAV timeline', () => {
    const journal = startDjProjectJournal(state, 100, positions);
    const changed = { ...state, decks: { ...decks, B: { bpm: 129, downbeatSec: 0.25, speed: 120 / 129, cues: [0.25, 4, null, null] } }, transition };
    journal.observe(changed, 101);
    journal.observe(changed, 103);
    journal.observe({ ...changed, transition: null }, 107);
    journal.observe(state, 200); // outside the WAV
    const p = journal.finish(sheet, 100.25);
    assert.deepEqual(p.plan, plan);
    assert.deepEqual(p.decks.map(d => d.asset?.id), Object.values(plan.decks));
    assert.equal(p.decks[1].asset?.artist, 'Tricks & Traps');
    assert.deepEqual(p.edits, [{ offsetSeconds: 0.75, deck: 'B', settings: changed.decks.B }]);
    assert.deepEqual(p.decks[1].initial, decks.B);
    assert.deepEqual(p.transitions, [{ intent: transition.intent, offsetSeconds: 0.75, startOffsetSeconds: 1.75,
        durationSeconds: 16, startFraction: 0, endFraction: 1, leaderBar: 9, curve: 'equal_power', releasedAtSeconds: 6.75 }]);
    assert.equal(p.truncated, false);
    assert.deepEqual(p.marks.map(m => m.type), ['play', 'crossfade']);
    assert.doesNotMatch(JSON.stringify(p), /dj-demo\/|\.mp3|\.wav|sourceFile|audioBuffer/);
});

test('local files require relink without exporting the filename, raw asset ID, arbitrary fields or stale set plan', () => {
    const journal = startDjProjectJournal(state, 0, positions);
    const assets: DjMixCueSheet['assets'] = [{ deck: 'A', source: 'local', id: 'sensitive-filename',
        title: 'private-name', sourcePage: 'file:///private', artist: 'not catalog' },
        { deck: 'B', source: 'local', id: 'private-session-id', title: 'private-other', catalogId: 'barktunes-ramble-boolean' }];
    const p = journal.finish({ ...sheet, assets, marks: [{ type: 'pause', deck: 'A', assetId: 'private-session-id', offsetSeconds: 1 }] }, 0);
    assert.equal(p.plan, null);
    assert.deepEqual(p.decks[0].asset, { id: 'relink-A', source: 'local', relinkRequired: true });
    assert.equal(p.decks[1].asset?.artist, 'BarkTunes');
    assert.doesNotMatch(JSON.stringify(p), /private|not catalog|sensitive-filename|file:\/\/\//);
});

test('recording armed mid-fade preserves the past start on the relative timeline', () => {
    const journal = startDjProjectJournal({ ...state, transition }, 108, positions);
    const p = journal.finish(sheet, 108);
    assert.equal(p.transitions[0].startOffsetSeconds, -6);
    assert.equal(p.transitions[0].offsetSeconds, 0);
    assert.equal(p.transitions.length, 1);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { attributeNotes, validatePerformerNotes } from './performer-notes.mjs';

const example = JSON.parse(readFileSync(join(process.cwd(), 'docs/evidence/championship/performer-notes-example.json'), 'utf8'));
const timeline = {
    events: [
        { requestId: 'req_21', intendedBar: 21, status: 'rejected', httpStatus: 409, atMs: 37500 },
        { requestId: 'req_33', intendedBar: 33, status: 'applied', atMs: 60000 },
    ],
    missingObservationCount: 0,
};
const audio = {
    observations: [
        { requestId: 'req_33', intendedBar: 33, heard: true, actualBar: 33, atMs: 60000 },
        { requestId: 'req_21', intendedBar: 21, heard: false, actualBar: null, atMs: null },
    ],
};

test('CH0.05: example notes validate and report missing observations explicitly', () => {
    const result = validatePerformerNotes(example);
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.equal(result.counts.intents, 4);
    assert.equal(result.counts.executed, 2);
    assert.equal(result.counts.postponed, 1);
    assert.equal(result.counts.abandoned, 1);
    assert.ok(result.counts.missingObservations >= 2);
    assert.ok(result.missingObservations.every((m) => m.field.endsWith('.observedAtMs') || m.field.endsWith('.controlStateAtDecision')));
});

test('CH0.05: postponed and abandoned notes are never control failures or creative effects', () => {
    const result = attributeNotes(example, { timeline, audio });
    assert.equal(result.ok, true);
    const byId = Object.fromEntries(result.attributions.map((a) => [a.noteId, a.attribution]));
    assert.equal(byId.intent_2, 'creative_choice_not_effect');
    assert.equal(byId.intent_3, 'creative_choice_not_effect');
});

test('CH0.05: executed note requires blind corroboration before a creative effect is attributed', () => {
    const result = attributeNotes(example, { timeline, audio });
    const byId = Object.fromEntries(result.attributions.map((a) => [a.noteId, a.attribution]));
    assert.equal(byId.intent_1, 'creative_effect_confirmed');
    assert.equal(byId.intent_4, 'lost_move_control_failure');

    const withoutBallots = attributeNotes({ ...example, blindObservations: [] }, { timeline, audio });
    assert.equal(withoutBallots.attributions.find((a) => a.noteId === 'intent_1').attribution, 'audible_change_unconfirmed');
});

test('CH0.05: linked control failure on a postponed note is attributed as control failure, not creative', () => {
    const notes = structuredClone(example);
    notes.intentNotes[1].relatedRequestId = 'req_21';
    notes.intentNotes[1].controlStateAtDecision = 'control_lost';
    const result = attributeNotes(notes, { timeline, audio });
    assert.equal(result.attributions.find((a) => a.noteId === 'intent_2').attribution, 'control_failure_not_creative');
});

test('CH0.05: missing observations hold attribution and never become zero', () => {
    const notes = structuredClone(example);
    notes.intentNotes[0].controlStateAtDecision = 'missing_observation';
    const result = attributeNotes(notes, { timeline, audio });
    assert.equal(result.attributions.find((a) => a.noteId === 'intent_1').attribution, 'undetermined_hold');
    assert.ok(result.summary.missingObservations.some((m) => m.field === 'intentNotes[0].controlStateAtDecision'));

    const noNotes = { ...example, notesCompleteness: 'not_collected', intentNotes: [], controlFailures: [], blindObservations: [] };
    const held = attributeNotes(noNotes, { timeline, audio });
    assert.equal(held.summary.globalAttribution, 'undetermined_no_notes');
    assert.deepEqual(held.attributions, []);
});

test('CH0.05: validation rejects missing reason, bad status, duplicated ids and wrong protocol version', () => {
    const cases = [
        (n) => { delete n.intentNotes[1].reason; },
        (n) => { n.intentNotes[0].status = 'maybe'; },
        (n) => { n.intentNotes[1].id = n.intentNotes[0].id; },
        (n) => { n.protocolVersion = '1.0'; },
        (n) => { n.notesCompleteness = 'none'; },
    ];
    for (const mutate of cases) {
        const bad = structuredClone(example);
        mutate(bad);
        const result = validatePerformerNotes(bad);
        assert.equal(result.ok, false);
        assert.ok(result.errors.length >= 1);
    }
});

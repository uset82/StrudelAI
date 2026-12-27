#!/usr/bin/env node
// CH0.05 — Performer notes validator and four-view attribution engine.
// Notes describe intent only; they never schedule, cancel or change a move.
// Attribution joins: intent notes + control/timeline evidence + independent audio
// observation + blind listening before awarding a creative effect.

import { readFileSync, writeFileSync } from 'node:fs';

export const PROTOCOL_VERSION = 'championship-performer-notes-1.0';
export const INTENT_STATUSES = new Set(['executed', 'postponed', 'abandoned']);
export const COMPLETENESS = new Set(['complete', 'partial', 'not_collected']);
export const ROUNDS = new Set(['perfect_set', 'live_challenge', 'recovery_challenge', 'rehearsal']);

function isString(value, min = 1) {
    return typeof value === 'string' && value.trim().length >= min;
}

export function validatePerformerNotes(notes) {
    const errors = [];
    if (!notes || typeof notes !== 'object' || Array.isArray(notes)) {
        return { ok: false, errors: ['root must be an object'] };
    }
    if (notes.schemaVersion !== 1) errors.push('schemaVersion must be 1');
    if (notes.protocolVersion !== PROTOCOL_VERSION) errors.push(`protocolVersion must be ${PROTOCOL_VERSION}`);
    if (!isString(notes.takeId)) errors.push('takeId must be a non-empty string');
    if (!ROUNDS.has(notes.round)) errors.push(`round must be one of ${[...ROUNDS].join(', ')}`);
    if (!isString(notes.taskId)) errors.push('taskId must be a non-empty string');
    if (!isString(notes.buildRevision)) errors.push('buildRevision must be a non-empty string');
    if (!COMPLETENESS.has(notes.notesCompleteness)) errors.push(`notesCompleteness must be one of ${[...COMPLETENESS].join(', ')}`);
    if (!Array.isArray(notes.intentNotes)) errors.push('intentNotes must be an array');

    const counts = { intents: 0, executed: 0, postponed: 0, abandoned: 0, controlFailures: 0, blindObservations: 0, missingObservations: 0 };
    const missingObservations = [];
    const seenIds = new Set();

    if (Array.isArray(notes.intentNotes)) {
        for (const [i, note] of notes.intentNotes.entries()) {
            const at = `intentNotes[${i}]`;
            if (!note || typeof note !== 'object') { errors.push(`${at} must be an object`); continue; }
            counts.intents++;
            if (!isString(note.id)) errors.push(`${at}.id must be a non-empty string`);
            else if (seenIds.has(note.id)) errors.push(`${at}.id is duplicated: ${note.id}`);
            else seenIds.add(note.id);
            if (!Number.isInteger(note.intendedBar) || note.intendedBar < 1) errors.push(`${at}.intendedBar must be an integer >= 1`);
            if (note.beat !== undefined && (typeof note.beat !== 'number' || note.beat < 1)) errors.push(`${at}.beat must be >= 1`);
            if (!isString(note.action)) errors.push(`${at}.action must be a non-empty string`);
            if (!INTENT_STATUSES.has(note.status)) errors.push(`${at}.status must be one of ${[...INTENT_STATUSES].join(', ')}`);
            if (!isString(note.audibleOutcome)) errors.push(`${at}.audibleOutcome must be a non-empty string`);
            if ((note.status === 'postponed' || note.status === 'abandoned') && !isString(note.reason)) {
                errors.push(`${at}.reason is required when status is ${note.status}`);
            }
            if (INTENT_STATUSES.has(note.status)) counts[note.status]++;
            if (note.observedAtMs === null || note.observedAtMs === undefined) {
                counts.missingObservations++;
                missingObservations.push({ field: `${at}.observedAtMs`, noteId: note.id ?? null });
            }
            if (note.controlStateAtDecision === 'missing_observation' || note.controlStateAtDecision === undefined) {
                missingObservations.push({ field: `${at}.controlStateAtDecision`, noteId: note.id ?? null });
            }
        }
    }
    if (Array.isArray(notes.controlFailures)) {
        counts.controlFailures = notes.controlFailures.length;
        for (const [i, f] of notes.controlFailures.entries()) {
            const at = `controlFailures[${i}]`;
            if (!isString(f?.requestId)) errors.push(`${at}.requestId must be a non-empty string`);
            if (!Number.isInteger(f?.intendedBar) || f.intendedBar < 1) errors.push(`${at}.intendedBar must be an integer >= 1`);
            if (!isString(f?.failureCode)) errors.push(`${at}.failureCode must be a non-empty string`);
        }
    }
    if (Array.isArray(notes.blindObservations)) {
        counts.blindObservations = notes.blindObservations.length;
        for (const [i, b] of notes.blindObservations.entries()) {
            const at = `blindObservations[${i}]`;
            if (!isString(b?.blindEntryId)) errors.push(`${at}.blindEntryId must be a non-empty string`);
            if (!isString(b?.judgeId)) errors.push(`${at}.judgeId must be a non-empty string`);
            if (!ROUNDS.has(b?.round)) errors.push(`${at}.round must be a valid round`);
        }
    }
    return { ok: errors.length === 0, errors, counts, missingObservations };
}

function failureFor(note, notes, timeline) {
    const rid = note.relatedRequestId;
    const fromNotes = (notes.controlFailures ?? []).find((f) => (rid && f.requestId === rid) || (!rid && f.intendedBar === note.intendedBar));
    if (fromNotes) return { source: 'controlFailures', ...fromNotes };
    const events = timeline?.events ?? timeline?.commandUpdateResults ?? [];
    const fromTimeline = events.find((e) => {
        const failed = e.status === 'rejected' || e.status === 'expired' || e.status === 'failed' || (typeof e.httpStatus === 'number' && e.httpStatus >= 400);
        return failed && ((rid && e.requestId === rid) || (!rid && e.intendedBar === note.intendedBar));
    });
    return fromTimeline ? { source: 'timeline', ...fromTimeline } : null;
}

function audioFor(note, audio) {
    const observations = audio?.observations ?? [];
    return observations.find((o) => (note.relatedRequestId && o.requestId === note.relatedRequestId) || o.intendedBar === note.intendedBar) ?? null;
}

function corroborated(note, notes, ballots) {
    const list = [...(notes.blindObservations ?? []), ...(ballots ?? [])];
    return list.some((b) => Array.isArray(b.corroboratedCues) && b.corroboratedCues.includes(note.id));
}

export function attributeNotes(notes, { timeline = null, audio = null, ballots = null } = {}) {
    const validation = validatePerformerNotes(notes);
    if (!validation.ok) return { ok: false, errors: validation.errors, attributions: [], summary: null };

    const attributions = [];
    for (const note of notes.intentNotes) {
        const refs = [`performer-notes:${note.id}`];
        const failure = failureFor(note, notes, timeline);
        const observation = audioFor(note, audio);
        const ballot = corroborated(note, notes, ballots);
        if (failure) refs.push(`${failure.source}:${failure.requestId ?? failure.intendedBar}`);
        if (observation) refs.push(`audio:${observation.requestId ?? observation.intendedBar}`);
        if (ballot) refs.push('blind-ballot:corroborated');

        let attribution;
        let uncertainty = 'none';
        if (note.controlStateAtDecision === 'missing_observation' || note.controlStateAtDecision === undefined) {
            attribution = 'undetermined_hold';
            uncertainty = 'control state missing; never inferred as ok or failed';
        } else if (note.status === 'executed') {
            if (failure && observation?.heard === false) {
                attribution = 'lost_move_control_failure';
                uncertainty = 'control failure and no audible change';
            } else if (failure && observation?.heard === true) {
                attribution = 'independent_of_failure';
                uncertainty = 'audible change alongside a separate control failure';
            } else if (!observation || observation.heard === null || observation.heard === undefined) {
                attribution = 'undetermined_hold';
                uncertainty = 'independent audio observation missing';
            } else if (ballot) {
                attribution = 'creative_effect_confirmed';
            } else {
                attribution = 'audible_change_unconfirmed';
                uncertainty = 'audible change not corroborated by blind listening';
            }
        } else {
            // postponed / abandoned
            if (failure) {
                attribution = 'control_failure_not_creative';
                uncertainty = 'linked to a logged refusal/expiry';
            } else {
                attribution = 'creative_choice_not_effect';
                uncertainty = 'performer self-report; no control failure and no audible effect';
            }
        }
        attributions.push({ noteId: note.id, intendedBar: note.intendedBar, attribution, evidenceRefs: refs, uncertainty });
    }

    const summary = {
        takeId: notes.takeId,
        notesCompleteness: notes.notesCompleteness,
        counts: validation.counts,
        byAttribution: attributions.reduce((acc, a) => {
            acc[a.attribution] = (acc[a.attribution] ?? 0) + 1;
            return acc;
        }, {}),
        missingObservations: validation.missingObservations,
        globalAttribution: notes.notesCompleteness === 'not_collected' && notes.intentNotes.length === 0
            ? 'undetermined_no_notes'
            : notes.notesCompleteness === 'partial'
                ? 'partial_notes_hold_unrecorded_intents'
                : 'attributed',
        note: 'Missing observations never become 0 and never shift scoring weight. Notes are telemetry only.',
    };
    return { ok: true, errors: [], attributions, summary };
}

function parseArgs(argv) {
    const out = { notes: null, timeline: null, audio: null, ballots: null, out: null };
    const flat = argv.flatMap((a) => (a.startsWith('--') && a.includes('=') ? a.split(/=(.*)/s).slice(0, 2) : [a]));
    for (let i = 0; i < flat.length; i++) {
        const a = flat[i];
        if (a === '--notes') out.notes = flat[++i];
        else if (a === '--timeline') out.timeline = flat[++i];
        else if (a === '--audio') out.audio = flat[++i];
        else if (a === '--ballots') out.ballots = flat[++i];
        else if (a === '--out') out.out = flat[++i];
        else throw new Error(`Unknown option: ${a}`);
    }
    return out;
}

function main(argv) {
    const opts = parseArgs(argv);
    if (!opts.notes) throw new Error('--notes <file> is required');
    const load = (p) => (p ? JSON.parse(readFileSync(p, 'utf8')) : null);
    const result = attributeNotes(load(opts.notes), {
        timeline: load(opts.timeline),
        audio: load(opts.audio),
        ballots: load(opts.ballots),
    });
    if (!result.ok) {
        console.error(`[performer-notes] validation failed:\n${result.errors.map((e) => ` - ${e}`).join('\n')}`);
        return 2;
    }
    if (opts.out) writeFileSync(opts.out, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(`[performer-notes] ${result.summary.takeId}: ${result.attributions.length} notes · ${JSON.stringify(result.summary.byAttribution)} · global=${result.summary.globalAttribution}`);
    return 0;
}

if (process.argv[1] && process.argv[1].endsWith('performer-notes.mjs')) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        console.error(`[performer-notes] ${error?.message ?? error}`);
        process.exitCode = 2;
    }
}

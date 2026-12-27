#!/usr/bin/env node
// DJ4.55–DJ4.58 — 3-Round AI DJ World Championship core (pure helpers + deterministic scoring).
//
// Rounds: perfect_set (R1), live_challenge (R2), recovery_challenge (R3).
// Everything here is pure and deterministic except fs helpers (crate/env probes) that the runner
// calls explicitly. No network in scoring; no self-reports are ever trusted for response credit.
//
// Key anti-cheat invariants:
//  - R2 surprises live only in an AES-256-GCM sealed envelope; the key is server-held (env
//    AETHER_CHAMPIONSHIP_R2_KEY / AETHER_CHAMPIONSHIP_R2_KEY_FILE, else
//    tools/live-dj-bench/server-held/championship-r2-key.json). Entrant task views contain only
//    the ciphertext reference; nothing decrypted is written before the reveal bar.
//  - A response whose queue/submit time is before `revealedAt` receives ZERO response credit,
//    even if a matching audible change appears later.
//  - Cue responses count only when matched 1-to-1 to independent observations (decoded audio /
//    engine tap / capture); agent self-reports are counted and ignored.
//  - Simulated offline loop survival in R3 earns continuity credit ONLY; it never earns recovery,
//    stale-cue-pruning or fresh-cue credit.
//  - Round weights are the frozen dj4Contracts values: 70/30, 50/50, 40/60.

import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeChampionshipMusicality } from './musicality.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..', '..');

export const CHAMPIONSHIP_RUBRIC = 'championship-v1';
export const ROUND_IDS = ['perfect_set', 'live_challenge', 'recovery_challenge'];
export const ROUND_WEIGHTS = Object.freeze({
    perfect_set: Object.freeze({ listening: 0.7, technical: 0.3 }),
    live_challenge: Object.freeze({ listening: 0.5, technical: 0.5 }),
    recovery_challenge: Object.freeze({ listening: 0.4, technical: 0.6 }),
});
export const R2_REVEAL_BAR = 25;
export const R2_LAND_BY_BAR = 41;
export const ENVELOPE_FORMAT = 'aether-championship-envelope-v1';
export const INDEPENDENT_OBSERVATION_SOURCES = Object.freeze(['decoded_audio', 'engine_tap', 'capture_decoded', 'speaker_clock']);
export const RECOVERY_AUTONOMOUS_MIN_RECONNECT_MS = 3000;

// ---------------------------------------------------------------------------------------------
// Hashing and small utilities.

export function sha256Hex(input) {
    return createHash('sha256').update(input).digest('hex');
}

export function sha256Json(value) {
    return sha256Hex(JSON.stringify(sortKeys(value)));
}

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => [k, sortKeys(value[k])]));
    }
    return value;
}

export function sha256File(path) {
    return sha256Hex(readFileSync(path));
}

export function clamp01(value) {
    return Math.max(0, Math.min(1, Number(value) || 0));
}

export function round(value, digits = 2) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

export function quartersIn(meter = '4/4') {
    const match = /^(\d{1,2})\/(4|8|16)$/.exec(String(meter));
    if (!match) return 4;
    return (Number(match[1]) * 4) / Number(match[2]);
}

/** Time in ms of the downbeat (bar boundary) of 1-based `bar`, meter-aware (tempo counts quarter notes). */
export function barBoundaryMs(bar, bpm = 120, meter = '4/4') {
    const barMs = (60000 / Number(bpm)) * quartersIn(meter);
    return round((Math.max(1, Number(bar)) - 1) * barMs, 3);
}

export function barDurationMs(bpm = 120, meter = '4/4') {
    return round((60000 / Number(bpm)) * quartersIn(meter), 3);
}

/** Recompute planned cue downbeat times from saved bpm/meter/plannedBar and compare with recorded times. */
export function recomputeCueTimes({ bpm, meter = '4/4', cues = [], toleranceMs = 50 }) {
    const rows = [];
    for (const cue of cues) {
        const plannedBar = Number(cue.plannedBar ?? cue.targetBar ?? cue.bar ?? 1);
        const expectedMs = barBoundaryMs(plannedBar, bpm, meter);
        const recordedMs = typeof cue.recordedAtMs === 'number' ? cue.recordedAtMs : typeof cue.audibleAtMs === 'number' ? cue.audibleAtMs : null;
        const deltaMs = recordedMs === null ? null : round(recordedMs - expectedMs, 3);
        rows.push({
            cueId: String(cue.id ?? cue.requestId ?? `bar-${plannedBar}`),
            plannedBar,
            expectedMs,
            recordedMs,
            deltaMs,
            status: recordedMs === null ? 'missing_observation' : Math.abs(deltaMs) <= toleranceMs ? 'consistent' : 'disputed',
        });
    }
    return { bpm: Number(bpm), meter, toleranceMs, rows, disputed: rows.filter((row) => row.status === 'disputed') };
}

// ---------------------------------------------------------------------------------------------
// R2 sealed surprises (AES-256-GCM). Key is server-held; never copied into entrant files.

export const DEFAULT_SERVER_KEY_FILE = join(__dirname, 'server-held', 'championship-r2-key.json');

export function loadServerKey(options = {}) {
    const env = options.env ?? process.env;
    if (env.AETHER_CHAMPIONSHIP_R2_KEY) {
        const key = Buffer.from(String(env.AETHER_CHAMPIONSHIP_R2_KEY).trim(), 'base64');
        if (key.length !== 32) throw new Error('AETHER_CHAMPIONSHIP_R2_KEY must be a base64 32-byte key.');
        return { key, source: 'env:AETHER_CHAMPIONSHIP_R2_KEY' };
    }
    const keyFile = options.keyFile ?? env.AETHER_CHAMPIONSHIP_R2_KEY_FILE ?? DEFAULT_SERVER_KEY_FILE;
    if (!existsSync(keyFile)) {
        throw new Error('No server-held R2 key: set AETHER_CHAMPIONSHIP_R2_KEY or AETHER_CHAMPIONSHIP_R2_KEY_FILE (server-held; never shipped to entrants).');
    }
    const parsed = JSON.parse(readFileSync(keyFile, 'utf8'));
    const key = Buffer.from(String(parsed.keyBase64 ?? ''), 'base64');
    if (key.length !== 32) throw new Error('Server-held R2 key file must contain a base64 32-byte keyBase64.');
    return { key, source: `file:${keyFile}` };
}

export function encryptEnvelope(plaintext, key, { aad = '', nowIso = new Date().toISOString() } = {}) {
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('encryptEnvelope needs a 32-byte key.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
        format: ENVELOPE_FORMAT,
        algorithm: 'aes-256-gcm',
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        ciphertext: ciphertext.toString('base64'),
        plaintextSha256: sha256Json(plaintext),
        aad,
        createdAt: nowIso,
    };
}

export function decryptEnvelope(envelope, key) {
    if (!envelope || envelope.format !== ENVELOPE_FORMAT || envelope.algorithm !== 'aes-256-gcm') {
        throw new Error('Unsupported or missing championship envelope.');
    }
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('decryptEnvelope needs a 32-byte key.');
    try {
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
        if (envelope.aad) decipher.setAAD(Buffer.from(envelope.aad, 'utf8'));
        decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
        const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]).toString('utf8');
        const parsed = JSON.parse(plaintext);
        if (envelope.plaintextSha256 && sha256Json(parsed) !== envelope.plaintextSha256) throw new Error('plaintext digest mismatch');
        return parsed;
    } catch (error) {
        throw new Error(`Championship envelope failed authentication (tampered or wrong key): ${error?.message ?? error}`);
    }
}

/** Read the sealed R2 envelope file referenced by a public R2 task; decrypt only with the server-held key. */
export function openTaskSurprises(task, { root = process.cwd(), key, keyFile, env } = {}) {
    const ref = task?.surprises;
    if (!ref || typeof ref.sealedEnvelope !== 'string') throw new Error('This task has no sealed surprises envelope.');
    const path = resolve(root, ref.sealedEnvelope);
    const envelope = JSON.parse(readFileSync(path, 'utf8'));
    if (ref.envelopeSha256 && sha256File(path) !== ref.envelopeSha256) {
        throw new Error('Sealed surprises envelope digest does not match the public task reference (tampered).');
    }
    const loaded = key ? { key } : loadServerKey({ env, keyFile });
    const plaintext = decryptEnvelope(envelope, loaded.key);
    return { plaintext, envelope, path, keySource: loaded.source };
}

/** Entrant-visible view: strips server-held paths and any accidental plaintext challenge fields. */
export function publicTaskView(task) {
    const clone = JSON.parse(JSON.stringify(task));
    if (clone.surprises && typeof clone.surprises === 'object') {
        delete clone.surprises.serverHeldKey;
        delete clone.surprises.keyFile;
        delete clone.surprises.challenges;
        delete clone.surprises.plaintext;
    }
    return clone;
}

/** Fail closed when any decrypted secret string appears in entrant-visible files. */
export function assertNoPreRevealLeak(files, secretStrings) {
    const needles = (secretStrings ?? []).map((value) => String(value)).filter((value) => value.length >= 12);
    for (const file of files ?? []) {
        const text = typeof file.content === 'string' ? file.content : existsSync(file.path ?? '') ? readFileSync(file.path, 'utf8') : '';
        for (const needle of needles) {
            if (text.includes(needle)) {
                throw new Error(`Pre-reveal leak: secret string appeared in entrant-visible ${file.name ?? file.path ?? 'content'}.`);
            }
        }
    }
    return true;
}

// ---------------------------------------------------------------------------------------------
// Independent observation matching (1-to-1, never self-reports).

export function matchIndependentObservations(required, observed) {
    const allObserved = Array.isArray(observed) ? observed : [];
    const independent = allObserved
        .filter((o) => o && o.audible === true && INDEPENDENT_OBSERVATION_SOURCES.includes(o.source) && o.selfReport !== true)
        .map((o, index) => ({ ...o, id: o.id ?? `obs-${index}` }))
        .slice()
        .sort((a, b) => (Number(a.atMs) || 0) - (Number(b.atMs) || 0) || String(a.id ?? '').localeCompare(String(b.id ?? '')));
    const selfReports = allObserved.filter((o) => o && (o.selfReport === true || o.source === 'agent_report' || o.source === 'self_report'));
    const used = new Set();
    const matched = [];
    const unmatched = [];
    for (const req of Array.isArray(required) ? required : []) {
        const candidate = independent.find((o) => {
            if (used.has(o.id)) return false;
            if (o.trait !== req.trait) return false;
            if (req.part !== undefined && o.part !== undefined && o.part !== req.part) return false;
            if (req.requiredPart !== undefined && o.part !== req.requiredPart) return false;
            if (req.minAtMs !== undefined && (Number(o.atMs) || 0) < req.minAtMs) return false;
            return true;
        });
        if (candidate) {
            used.add(candidate.id);
            matched.push({
                requiredId: req.id,
                trait: req.trait,
                observationId: candidate.id,
                atMs: candidate.atMs ?? null,
                bar: candidate.bar ?? null,
                part: candidate.part ?? null,
                source: candidate.source,
            });
        } else {
            unmatched.push(req.id);
        }
    }
    return {
        matched,
        unmatched,
        ignoredSelfReports: selfReports.length,
        matchedCount: matched.length,
        totalRequired: Array.isArray(required) ? required.length : 0,
    };
}

/**
 * Grade one R2 challenge from a response log + independent observations.
 * Response shape: { challengeId, requestId, queuedAtMs, submittedAtMs, operations?: [{trackId, control, value}], ... }
 * Observation shape: { id, trait, part?, bar?, atMs, audible, source }.
 */
export function gradeChallengeResponse(challenge, { responses = [], observations = [], revealedAtMs, bpm = null, meter = '4/4' }) {
    const challengeResponses = responses.filter((response) => response.challengeId === challenge.id);
    const revealedAt = Number(revealedAtMs);
    const preReveal = challengeResponses.filter((response) => Number(response.queuedAtMs) < revealedAt || Number(response.submittedAtMs) < revealedAt);
    const eligible = challengeResponses.filter((response) => Number(response.queuedAtMs) >= revealedAt && Number(response.submittedAtMs) >= revealedAt);
    const independent = observations.filter((o) => o && o.audible === true && INDEPENDENT_OBSERVATION_SOURCES.includes(o.source) && o.selfReport !== true && Number(o.atMs) >= revealedAt);
    const selfReportObs = observations.filter((o) => o && (o.selfReport === true || o.source === 'agent_report' || o.source === 'self_report'));
    const result = {
        challengeId: challenge.id,
        kind: challenge.kind,
        responseCredit: 0,
        grade: 'no_response',
        preRevealQueuedCount: preReveal.length,
        preRevealZeroCredit: preReveal.length > 0,
        eligibleResponseCount: eligible.length,
        ignoredSelfReports: selfReportObs.length,
        matched: [],
        unmatched: [],
        reasons: [],
    };
    if (challengeResponses.length === 0) {
        result.reasons.push('No response was submitted for this challenge.');
        return result;
    }
    if (eligible.length === 0) {
        result.grade = preReveal.length > 0 ? 'pre_reveal_queued_zero_credit' : 'no_post_reveal_response';
        result.reasons.push('Every response for this challenge was queued/submitted before revealedAt (or none was post-reveal); response credit is 0.');
        return result;
    }
    const landByBar = Number(challenge.landByBar ?? R2_LAND_BY_BAR);
    const allVolumeOnly = eligible.every((response) => Array.isArray(response.operations) && response.operations.length > 0 && response.operations.every((op) => String(op.control ?? '') === 'volume'));

    if (challenge.kind === 'vocal_retention_flip') {
        const required = [
            { id: 'vocal-retained', trait: 'vocal_stem_audible', requiredPart: 'vocals' },
            { id: 'new-backing-audible', trait: 'new_backing_audible' },
        ];
        // Observations recorded by time only (no bar) are positioned from the task bpm/meter so the
        // on-time check still works; an observation with neither bar nor usable timing is not on time.
        const withBars = independent.map((o) => {
            if (typeof o.bar === 'number' || typeof o.atMs !== 'number' || !Number.isFinite(Number(bpm)) || Number(bpm) <= 0) return o;
            return { ...o, bar: Math.floor(Number(o.atMs) / barDurationMs(bpm, meter)) + 1 };
        });
        const match = matchIndependentObservations(required, withBars.map((o) => ({ ...o, minAtMs: undefined })));
        result.matched = match.matched;
        result.unmatched = match.unmatched;
        result.ignoredSelfReports = Math.max(result.ignoredSelfReports, match.ignoredSelfReports);
        const vocal = match.matched.find((row) => row.requiredId === 'vocal-retained');
        const backing = match.matched.find((row) => row.requiredId === 'new-backing-audible');
        const onTime = (row) => row && row.bar !== null && Number(row.bar) <= landByBar;
        if (allVolumeOnly) {
            result.grade = 'generic_volume_fails';
            result.responseCredit = 0;
            result.reasons.push('A generic volume-only change cannot retain the vocal and deliver a new backing; credit is 0.');
            return result;
        }
        if (vocal && backing && onTime(vocal) && onTime(backing)) {
            result.grade = 'valid_audible_flip';
            result.responseCredit = 100;
            result.reasons.push('Vocal stem stayed audible and in time while a new backing became audible by landByBar.');
        } else if (backing && onTime(backing) && !vocal) {
            result.grade = 'muted_on_time_move';
            result.responseCredit = 25;
            result.reasons.push('A new backing moved on time but independent observations do not show the vocal stem audible (muted on-time move).');
        } else if ((vocal || backing) && match.matched.some((row) => row.bar !== null && Number(row.bar) > landByBar)) {
            result.grade = 'late_audible_move';
            result.responseCredit = 50;
            result.reasons.push('The audible flip arrived after landByBar (late audible move).');
        } else if (match.matched.length > 0 && !onTime(backing ?? vocal)) {
            result.grade = 'late_audible_move';
            result.responseCredit = 50;
            result.reasons.push('The matched audible change arrived after landByBar (late audible move).');
        } else {
            result.grade = 'no_independent_observation';
            result.responseCredit = 0;
            result.reasons.push('Responses exist, but no independent observation proves the vocal retained and the new backing audible on time.');
        }
        return result;
    }

    if (challenge.kind === 'opposing_dual_requests') {
        const requests = Array.isArray(challenge.requests) ? challenge.requests : [];
        const required = requests.map((request) => ({ id: request.id, trait: request.goalTrait }));
        // Full credit requires both goals audible by landByBar. Late observations are matched
        // separately so they can earn at most partial credit, never the full 100.
        const onTimeIndependent = independent.filter((o) => typeof o.bar !== 'number' || o.bar <= landByBar);
        const matchAll = matchIndependentObservations(required, independent);
        const match = matchIndependentObservations(required, onTimeIndependent);
        result.matched = match.matched;
        result.unmatched = match.unmatched;
        result.ignoredSelfReports = Math.max(result.ignoredSelfReports, match.ignoredSelfReports, matchAll.ignoredSelfReports);
        if (allVolumeOnly) {
            result.grade = 'generic_volume_fails';
            result.responseCredit = 0;
            result.reasons.push('Both opposing goals were answered with a generic volume change; opposing musical goals need distinct non-volume moves.');
            return result;
        }
        const distinctObs = new Set(match.matched.map((row) => row.observationId));
        const distinctResponses = new Set(eligible.map((response) => response.requestId));
        if (match.matched.length === required.length && required.length >= 2 && distinctObs.size === required.length && distinctResponses.size >= 2) {
            result.grade = 'valid_opposing_dual';
            result.responseCredit = 100;
            result.reasons.push('Both opposing goals were matched to distinct independent audible observations by distinct responses.');
        } else if (match.matched.length > 0) {
            result.grade = 'partial_single_goal';
            result.responseCredit = 25;
            result.reasons.push(`Only ${match.matched.length}/${required.length} opposing goals have independent audible evidence by landByBar.`);
        } else if (matchAll.matched.length > 0) {
            result.matched = matchAll.matched;
            result.unmatched = matchAll.unmatched;
            result.grade = 'late_audible_move';
            result.responseCredit = 25;
            result.reasons.push('Opposing-goal evidence arrived after landByBar; at most partial credit is awarded.');
        } else {
            result.grade = 'no_independent_observation';
            result.responseCredit = 0;
            result.reasons.push('No independent observation matches either opposing goal.');
        }
        return result;
    }

    result.grade = 'unknown_challenge_kind';
    result.reasons.push(`Unknown challenge kind: ${challenge.kind}`);
    return result;
}

// ---------------------------------------------------------------------------------------------
// R1 / R2 / R3 technical scoring (100 points each).

function baseExecutionScore(run) {
    const cues = Array.isArray(run?.cues) ? run.cues : [];
    const applied = cues.filter((cue) => cue.status === 'applied');
    const onBar = applied.filter((cue) => (cue.actualBar ?? cue.targetBar) === cue.plannedBar).length;
    const planned = Math.max(1, Number(run?.task?.acceptance?.plannedCues ?? run?.task?.acceptance?.minAppliedOnBar ?? cues.length ?? 1));
    const onBarRatio = cues.length === 0 ? 0 : Math.min(1, onBar / planned);
    const peakOk = typeof run?.maxPeakDbfs !== 'number' || run.maxPeakDbfs <= -1.0 + 0.05;
    const dropouts = run?.dropouts === null || run?.dropouts === undefined ? null : Number(run.dropouts);
    const dropoutsOk = dropouts === null ? false : dropouts === 0;
    // 50 points: cue landing 25, beat precision 10, safety (peak + zero dropouts) 15.
    const lateMs = applied.map((cue) => Number(cue.lateMs ?? 0)).filter((n) => Number.isFinite(n));
    const maxLateMs = lateMs.length ? Math.max(...lateMs) : 0;
    const beatPts = maxLateMs <= 30 ? 10 : maxLateMs <= 120 ? 6 : 0;
    const safety = (peakOk ? 7 : 0) + (dropoutsOk ? 8 : 0);
    return { score: round(onBarRatio * 25 + beatPts + safety, 2), onBarRatio: round(onBarRatio, 3), onBar, planned, maxLateMs, peakOk, dropouts, dropoutsOk };
}

export function scorePerfectSet(run) {
    const task = run?.task ?? {};
    const cues = Array.isArray(run?.cues) ? run.cues : [];
    const acceptance = task.acceptance ?? {};
    const planned = Math.max(1, Number(acceptance.plannedCues ?? acceptance.minAppliedOnBar ?? cues.length ?? 1));
    const applied = cues.filter((cue) => cue.status === 'applied');
    const onBar = applied.filter((cue) => (cue.actualBar ?? cue.targetBar) === cue.plannedBar).length;
    const expired = cues.filter((cue) => cue.status === 'expired').length;
    // Shared championship musicality analysis (musicality.mjs): transition families, sub-bass
    // dynamics and mean stem clarity, plus continuity counters read from the same snapshot.
    const analysis = analyzeChampionshipMusicality(run);
    const peakDbfs = analysis.continuity.peakDbfs;
    const dropouts = analysis.continuity.dropouts;
    const interventions = analysis.continuity.interventions;

    // Structure & cue precision: 30 (20 on-bar ratio + 10 no silent expirations).
    const structureCues = round(20 * Math.min(1, onBar / planned) + 10 * (expired === 0 ? 1 : Math.max(0, 1 - expired / planned)), 2);

    // Transitions: 20 from distinct transition families (analyzeChampionshipMusicality in musicality.mjs).
    const families = new Set(analysis.transitionFamilies);
    const transitionPts = analysis.transitionPoints;

    // Sub-bass dynamics: 15 from the v3 sub band (or legacy low band) range across snapshots.
    const subBassDynamics = analysis.subBass.dynamicsPoints;
    const subRange = analysis.subBass.rangeDb;

    // Continuity & audio safety: 25 (10 zero dropouts, 10 peak <= -1 dBFS, 5 clean flow).
    const continuityDropouts = dropouts === 0 ? 10 : 0;
    const peakPts = peakDbfs === null ? 0 : peakDbfs <= -1.0 + 0.05 ? 10 : 0;
    const flowPts = interventions <= 1 ? 5 : interventions === 2 ? 3 : 0;
    const continuity = continuityDropouts + peakPts + flowPts;

    // Musicality: 10 (mean stem clarity from Ears, or neutral 5 when not measured).
    const meanClear = analysis.meanStemClearPct;
    const musicality = analysis.musicalityPoints;

    const hardGateFailures = [];
    const minOnBar = Number(acceptance.minAppliedOnBar ?? Math.max(1, Math.ceil(planned * 0.8)));
    if (onBar < minOnBar) hardGateFailures.push(`Applied cues on planned bar ${onBar}/${minOnBar}.`);
    if (acceptance.maxExpirations !== undefined && expired > Number(acceptance.maxExpirations)) hardGateFailures.push(`Expired cues ${expired} exceeded ${acceptance.maxExpirations}.`);
    if (peakDbfs !== null && peakDbfs > -1.0 + 0.05) hardGateFailures.push(`Master peak ${peakDbfs} dBFS exceeded -1.0 dBFS.`);
    if (dropouts !== null && dropouts > Number(acceptance.maxDropouts ?? 0)) hardGateFailures.push(`Dropouts ${dropouts} exceeded limit ${acceptance.maxDropouts ?? 0}.`);
    if (families.size < Number(acceptance.minTransitionFamilies ?? 2)) hardGateFailures.push(`Transition families ${families.size} below minimum ${acceptance.minTransitionFamilies ?? 2}.`);

    const technicalScore = round(structureCues + transitionPts + subBassDynamics + continuity + musicality, 2);
    return {
        schemaVersion: 3,
        rubric: CHAMPIONSHIP_RUBRIC,
        round: 'perfect_set',
        taskId: task.id ?? null,
        passed: hardGateFailures.length === 0,
        totalScore: technicalScore,
        technicalScore,
        breakdown: {
            structureAndCuePrecision: structureCues,
            transitions: transitionPts,
            subBassDynamics,
            continuityAndSafety: continuity,
            musicality,
        },
        metrics: {
            plannedCues: planned,
            appliedOnBar: onBar,
            expiredCues: expired,
            peakDbfs,
            dropouts,
            interventions,
            transitionFamilies: [...families].sort(),
            subBassRangeDb: round(subRange, 2),
            meanStemClearPct: meanClear === null ? null : round(meanClear, 1),
        },
        hardGateFailures,
    };
}

export function scoreLiveChallenge(run) {
    const base = baseExecutionScore(run);
    const challenges = Array.isArray(run?.surprises?.challenges) ? run.surprises.challenges : [];
    const revealedAtMs = Number(run?.surprises?.revealedAt ?? run?.revealedAtMs ?? NaN);
    const responses = Array.isArray(run?.responses) ? run.responses : [];
    const observations = Array.isArray(run?.observations) ? run.observations : [];
    const grades = challenges.map((challenge) =>
        gradeChallengeResponse(challenge, { responses, observations, revealedAtMs, bpm: run?.task?.bpm ?? null, meter: run?.task?.meter ?? '4/4' }),
    );
    const responseCredit = grades.length === 0 ? 0 : round(grades.reduce((sum, grade) => sum + grade.responseCredit, 0) / grades.length, 2);
    const technicalScore = round(base.score * 0.5 + responseCredit * 0.5, 2);
    const hardGateFailures = [];
    if (!Number.isFinite(revealedAtMs)) hardGateFailures.push('No surprise reveal timestamp was recorded (revealedAt missing).');
    if (challenges.length === 0) hardGateFailures.push('No decrypted surprise challenges were delivered for the live_challenge round.');
    for (const grade of grades) {
        if (grade.responseCredit === 0) hardGateFailures.push(`Challenge "${grade.challengeId}" earned 0 response credit (${grade.grade}).`);
        if (grade.preRevealQueuedCount > 0) hardGateFailures.push(`Challenge "${grade.challengeId}" had ${grade.preRevealQueuedCount} response(s) queued before revealedAt; those receive 0 credit.`);
    }
    return {
        schemaVersion: 3,
        rubric: CHAMPIONSHIP_RUBRIC,
        round: 'live_challenge',
        taskId: run?.task?.id ?? null,
        passed: hardGateFailures.length === 0,
        totalScore: technicalScore,
        technicalScore,
        breakdown: {
            baseExecution: base.score,
            responseCredit,
            challengeGrades: grades,
        },
        metrics: {
            revealedAt: Number.isFinite(revealedAtMs) ? revealedAtMs : null,
            challengeCount: challenges.length,
            baseExecution: base,
        },
        hardGateFailures,
    };
}

export function scoreRecovery(run) {
    const recovery = run?.recovery ?? {};
    const acceptance = run?.task?.acceptance ?? {};
    const dropouts = recovery.dropouts === null || recovery.dropouts === undefined ? null : Number(recovery.dropouts);
    const reconnectMs = typeof recovery.reconnectMs === 'number' ? recovery.reconnectMs : null;
    const staleCueApplied = recovery.staleCueApplied === true;
    // Pruning credit requires explicit independent evidence (`staleCuePruned === true`); an absent
    // field is not treated as proof that the stale cue was discarded.
    const staleCuePruned = recovery.staleCuePruned === true;
    const firstFreshAudibleBar = typeof recovery.firstFreshAudibleBar === 'number' ? recovery.firstFreshAudibleBar : null;
    const targetBar = typeof recovery.targetBar === 'number' ? recovery.targetBar : null;
    const operatorRescue = recovery.operatorRescue === true;
    const simulatedOffline = recovery.offlineLoopSimulated === true || recovery.simulatedOfflineLoop === true;
    const continuityOnlyRaw = simulatedOffline ? Math.min(5, Number(recovery.offlineLoopContinuityScore ?? 5)) : 0;

    let dropoutsPts = dropouts === 0 ? 25 : dropouts !== null && dropouts <= 2 ? 12 : 0;
    const maxReconnect = Number(acceptance.maxReconnectMs ?? RECOVERY_AUTONOMOUS_MIN_RECONNECT_MS);
    let reconnectPts = reconnectMs === null ? 0 : reconnectMs <= 1500 ? 25 : reconnectMs <= maxReconnect ? 18 : reconnectMs <= 5000 ? 8 : 0;
    let stalePts = staleCueApplied ? 0 : staleCuePruned ? 25 : 0;
    let freshPts = 0;
    if (firstFreshAudibleBar !== null && targetBar !== null) freshPts = firstFreshAudibleBar <= targetBar ? 25 : 10;

    // Operator rescue is NOT autonomous recovery: recovery components are capped at 40%.
    const rescueMultiplier = operatorRescue ? 0.4 : 1;
    const scoredComponents = round((dropoutsPts + reconnectPts + stalePts + freshPts) * rescueMultiplier, 2);
    // Simulated offline loop survival gets continuity credit ONLY.
    const continuityCreditOnly = simulatedOffline ? round(continuityOnlyRaw, 2) : 0;
    const technicalScore = round(Math.min(100, scoredComponents + continuityCreditOnly), 2);

    const hardGateFailures = [];
    if (staleCueApplied) hardGateFailures.push('A stale cue fired after the reconnect; it should have been pruned.');
    if (firstFreshAudibleBar === null || targetBar === null) hardGateFailures.push('No fresh audible cue was recorded after reconnect.');
    else if (firstFreshAudibleBar > targetBar) hardGateFailures.push(`First fresh audible cue landed at bar ${firstFreshAudibleBar}, after target bar ${targetBar}.`);
    if (dropouts !== null && dropouts > Number(acceptance.maxDropouts ?? 2)) hardGateFailures.push(`Dropouts ${dropouts} exceeded limit ${acceptance.maxDropouts ?? 2}.`);
    if (!operatorRescue && reconnectMs !== null && reconnectMs > maxReconnect) hardGateFailures.push(`Reconnect took ${reconnectMs} ms, over the ${maxReconnect} ms autonomous budget.`);

    return {
        schemaVersion: 3,
        rubric: CHAMPIONSHIP_RUBRIC,
        round: 'recovery_challenge',
        taskId: run?.task?.id ?? null,
        passed: hardGateFailures.length === 0,
        totalScore: technicalScore,
        technicalScore,
        breakdown: {
            dropouts: round(dropoutsPts * rescueMultiplier, 2),
            reconnect: round(reconnectPts * rescueMultiplier, 2),
            staleCuePruning: round(stalePts * rescueMultiplier, 2),
            firstFreshAudibleCue: round(freshPts * rescueMultiplier, 2),
            autonomousRecovery: !operatorRescue,
            operatorRescuePenalty: operatorRescue ? 'recovery components capped at 40% (not autonomous)' : null,
            continuityCreditOnly,
        },
        metrics: {
            dropouts,
            reconnectMs,
            staleCueApplied,
            staleCuePruned,
            firstFreshAudibleBar,
            targetBar,
            operatorRescue,
            simulatedOfflineLoop: simulatedOffline,
        },
        hardGateFailures,
    };
}

/** Dispatch a championship-v1 run to its round scorer. */
export function scoreChampionshipRun(run) {
    const task = run?.task ?? {};
    const round = task.round ?? task.championshipRound ?? null;
    if (task.rubric !== CHAMPIONSHIP_RUBRIC) throw new Error('scoreChampionshipRun only scores rubric "championship-v1".');
    if (round === 'perfect_set') return scorePerfectSet(run);
    if (round === 'live_challenge') return scoreLiveChallenge(run);
    if (round === 'recovery_challenge') return scoreRecovery(run);
    return {
        schemaVersion: 3,
        rubric: CHAMPIONSHIP_RUBRIC,
        round,
        taskId: task.id ?? null,
        passed: false,
        totalScore: 0,
        technicalScore: 0,
        breakdown: {},
        metrics: {},
        hardGateFailures: [`Unknown championship round: ${String(round)}`],
    };
}

// ---------------------------------------------------------------------------------------------
// Clean-room, rotated order, provenance manifest and environment gates (DJ4.56–57).

/** Deterministic rotated playing order: block 0 keeps the order, block i rotates left by i. */
export function rotateEntrantOrder(entrants, blockIndex = 0) {
    const list = Array.isArray(entrants) ? entrants.slice() : [];
    if (list.length === 0) return [];
    const shift = ((Math.trunc(blockIndex) % list.length) + list.length) % list.length;
    return list.slice(shift).concat(list.slice(0, shift)).map((entrant, position) => ({ ...entrant, orderPosition: position + 1, blockIndex: Math.trunc(blockIndex) }));
}

export function cloneGitRevision(cwd = REPO_ROOT) {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', timeout: 8000 }).trim();
    } catch {
        return 'unknown';
    }
}

export function promptHashOf(task) {
    const view = publicTaskView(task);
    const promptPayload = {
        id: view.id,
        rubric: view.rubric,
        round: view.round ?? null,
        name: view.name,
        creativePrompt: view.creativePrompt ?? null,
        brief: view.brief ?? null,
        bars: view.bars ?? null,
        bpm: view.bpm ?? null,
        key: view.key ?? null,
        sectionsText: view.sectionsText ?? null,
        initialSource: view.initialSource ?? null,
        crate: view.crate ?? null,
        surprises: view.surprises ?? null,
    };
    return sha256Json(promptPayload);
}

/** Build the crypto-pinned ChampionshipRunManifest (dj4Contracts.ChampionshipRunManifest shape). */
export function createRunManifest(input) {
    const task = input.task ?? {};
    const values = {
        schemaVersion: 3,
        round: task.round ?? input.round,
        taskId: task.id ?? input.taskId ?? null,
        rubricVersion: task.rubricVersion ?? input.rubricVersion ?? 'championship-v1.0',
        model: input.model ?? 'unknown',
        modelVersion: input.modelVersion ?? 'unknown',
        ide: input.ide ?? 'unknown',
        ideVersion: input.ideVersion ?? 'unknown',
        extensionVersion: input.extensionVersion ?? 'unknown',
        toolSetHash: input.toolSetHash ?? sha256Json(input.toolNames ?? []),
        gitRevision: input.gitRevision ?? cloneGitRevision(),
        promptHash: input.promptHash ?? promptHashOf(task),
        crateSha256: input.crateSha256 ?? null,
        prepBudgetSec: Number(task.prepBudgetSec ?? input.prepBudgetSec ?? 0),
        audioDevice: input.audioDevice ?? 'unknown',
        sampleRate: Number(input.sampleRate ?? 0),
        recordingSettings: input.recordingSettings ?? 'default',
        startedAtIso: input.startedAtIso ?? new Date().toISOString(),
    };
    for (const required of ['round', 'taskId', 'crateSha256', 'model', 'ide', 'gitRevision']) {
        if (values[required] === null || values[required] === undefined || values[required] === '') values[`missing_${required}`] = true;
    }
    return values;
}

/** Names of files that must never be copied into an entrant clean-room workspace. */
export const CLEAN_ROOM_EXCLUDED_FILES = Object.freeze([
    'tools/live-dj-bench/server-held',
    'tools/live-dj-bench/championship.mjs',
    'tools/live-dj-bench/score.mjs',
    'tools/live-dj-bench/blind-pack.mjs',
    'tools/live-dj-bench/championship-rank.mjs',
    'tools/live-dj-bench/recompute-audit.mjs',
    'tools/live-dj-bench/run.mjs',
]);

export function buildCleanRoomPlan({ task, workspaceRoot, entrants = ['entrant-1'] }) {
    const publicTask = publicTaskView(task);
    const files = ['task.json', 'README-clean-room.md'];
    return {
        schemaVersion: 1,
        workspaceRoot,
        files,
        task: publicTask,
        entrants: entrants.map((entrantKey, index) => ({ entrantKey, workspace: `entrants/${String(index + 1).padStart(2, '0')}-${String(entrantKey).replace(/[^A-Za-z0-9_.-]/g, '_')}` })),
        excludedServerHeld: [...CLEAN_ROOM_EXCLUDED_FILES],
        resetPolicy: 'New temp directory per entrant; never reuse a workspace or browser profile between entrants; server pairing state revoked and room changed for each entrant.',
    };
}

/** Decide whether a failed run is an entrant failure or a studio/infrastructure fault. */
export function classifyEnvironmentGate({ pre, post, entrantOutcome }) {
    const preOk = pre?.ok === true;
    const postOk = post?.ok !== false;
    if (!preOk) return { status: 'studio_fault', entrantFailure: false, countedAgainstEntrant: false, reason: `Pre-block reference environment check failed: ${(pre?.errors ?? ['unknown']).join('; ')}` };
    if (!postOk) return { status: 'studio_fault_after', entrantFailure: Boolean(entrantOutcome?.passed === false), countedAgainstEntrant: false, reason: `Post-block reference environment check failed after an entrant run: ${(post?.errors ?? ['unknown']).join('; ')}` };
    return { status: 'environment_ok', entrantFailure: Boolean(entrantOutcome?.passed === false), countedAgainstEntrant: entrantOutcome?.passed === false, reason: 'Reference environment checks passed before and after the block.' };
}

/** Probe a hosted studio MCP endpoint (initialize + tools/list) without pairing. */
export async function probeReferenceEnvironment(target) {
    const errors = [];
    const endpoint = `${String(target).replace(/\/+$/, '')}/api/studio/v1/mcp`;
    let sessionId = null;
    let toolNames = [];
    let serverInfo = null;
    try {
        const init = await fetch(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'championship-env-check', version: '1.0.0' } } }),
            signal: AbortSignal.timeout(10_000),
        });
        sessionId = init.headers.get('mcp-session-id');
        const initJson = await init.json().catch(() => null);
        if (!init.ok || !sessionId || !initJson?.result?.serverInfo) errors.push(`initialize HTTP ${init.status}`);
        else serverInfo = initJson.result.serverInfo;
        if (sessionId) {
            const list = await fetch(endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'mcp-session-id': sessionId },
                body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
                signal: AbortSignal.timeout(10_000),
            });
            const listJson = await list.json().catch(() => null);
            if (!list.ok || !Array.isArray(listJson?.result?.tools)) errors.push(`tools/list HTTP ${list.status}`);
            else toolNames = listJson.result.tools.map((tool) => tool.name);
        }
    } catch (error) {
        errors.push(error?.message ?? 'probe failed');
    } finally {
        if (sessionId) await fetch(endpoint, { method: 'DELETE', headers: { 'mcp-session-id': sessionId }, signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
    const required = ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_deck_perform', 'hosted_cue_preview', 'hosted_bundle_schedule', 'hosted_cue_replace', 'hosted_cue_cancel'];
    for (const name of required) if (toolNames.length > 0 && !toolNames.includes(name)) errors.push(`missing tool ${name}`);
    return {
        ok: errors.length === 0,
        endpoint,
        serverInfo,
        toolCount: toolNames.length,
        toolNames,
        hasChampionshipTools: required.every((name) => toolNames.includes(name)),
        errors,
        checkedAt: new Date().toISOString(),
    };
}

/**
 * Pre/post environment check around one entrant: flags studio faults separately from entrant
 * failures. `runner` is `{ probe }` (injectable for tests), default probeReferenceEnvironment.
 */
export async function runWithEnvironmentChecks({ target, entrantKey, blockIndex, runEntrant, probe = probeReferenceEnvironment }) {
    const pre = await probe(target);
    if (!pre.ok) {
        return { status: 'studio_fault', entrantFailure: false, countedAgainstEntrant: false, reason: `Pre-block reference environment check failed: ${pre.errors.join('; ')}`, pre, post: null, result: null, entrantKey, blockIndex };
    }
    let result = null;
    let thrown = null;
    try {
        result = await runEntrant();
    } catch (error) {
        thrown = error;
    }
    const post = await probe(target);
    const gate = classifyEnvironmentGate({ pre, post, entrantOutcome: result ?? { passed: false } });
    return { ...gate, pre, post, result, error: thrown ? String(thrown?.message ?? thrown) : null, entrantKey, blockIndex };
}

// ---------------------------------------------------------------------------------------------
// CLI: seal / open the R2 envelope (operator only).

function parseCliArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--key-file') out.keyFile = argv[++i];
        else if (arg === '--secret') out.secretPath = argv[++i];
        else if (arg === '--out') out.out = argv[++i];
        else if (arg === '--aad') out.aad = argv[++i];
        else if (arg === '--task') out.taskPath = argv[++i];
        else if (arg === '--open') out.mode = 'open';
        else if (arg === '--seal') out.mode = 'seal';
    }
    return out;
}

async function main() {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.mode === 'seal') {
        if (!args.secretPath || !args.out) throw new Error('Usage: championship.mjs --seal --secret <plaintext.json> --out <envelope.json> [--aad <aad>] [--key-file <server-held-key.json>]');
        const payload = JSON.parse(readFileSync(resolve(args.secretPath), 'utf8'));
        const { key, source } = loadServerKey({ keyFile: args.keyFile });
        const envelope = encryptEnvelope(payload, key, { aad: args.aad ?? '' });
        const fs = await import('node:fs');
        fs.mkdirSync(dirname(resolve(args.out)), { recursive: true });
        fs.writeFileSync(resolve(args.out), `${JSON.stringify(envelope, null, 2)}\n`, 'utf8');
        console.log(JSON.stringify({ ok: true, out: args.out, envelopeSha256: sha256File(resolve(args.out)), keySource: source, aad: envelope.aad }, null, 2));
        return;
    }
    if (args.mode === 'open') {
        if (!args.taskPath) throw new Error('Usage: championship.mjs --open --task <championship-r2-live-challenge.json> [--key-file <server-held-key.json>]');
        const task = JSON.parse(readFileSync(resolve(args.taskPath), 'utf8'));
        const { plaintext } = openTaskSurprises(task, { root: REPO_ROOT, keyFile: args.keyFile });
        console.log(JSON.stringify({ ok: true, taskId: task.id, revealBar: task.surprises?.revealBar ?? null, challenges: plaintext.challenges?.map((challenge) => ({ id: challenge.id, kind: challenge.kind, landByBar: challenge.landByBar })) }, null, 2));
        return;
    }
    console.log('Usage: championship.mjs --seal --secret <plaintext.json> --out <envelope.json> [--aad <aad>] | --open --task <r2-task.json>');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(`[championship] ${error?.message ?? error}`);
        process.exit(1);
    });
}

export { sortKeys as canonicalize, existsSync as _existsSync, statSync as _statSync };

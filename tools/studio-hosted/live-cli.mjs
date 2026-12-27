#!/usr/bin/env node
// Supported Live DJ CLI (`npm run studio:live -- <command>`).
// Folds the remote MCP bridge (`serve-remote`, `call --tool --args/--args-file`, `shutdown`)
// and live show helpers (`pair-request`, `pair-wait`, `take-status`, `wait-bar`, `copilot-propose`,
// `slot-fill`, `setlist-propose`, `perform`, `take-control`, `help`, `doctor`) into one tool.
// Security: `Mcp-Session-Id` lives strictly in memory inside the local loopback bridge process
// and is never written to disk or printed to stdout.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { API_PREFIX, TAKE_CONTROLS, validateBaseUrl } from './contract.mjs';
import { runHostedDoctor } from './doctor.mjs';

const DEFAULT_BRIDGE_PORT = 3859;

function normalizeOrigin(raw) {
    const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
    return trimmed.endsWith(API_PREFIX) ? trimmed.slice(0, -API_PREFIX.length).replace(/\/+$/, '') : trimmed;
}

async function rpcPost(endpoint, payload, sessionId) {
    const headers = { 'content-type': 'application/json' };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(35_000),
    });
    const nextSessionId = res.headers.get('mcp-session-id') || sessionId;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* handled below */ }
    return { status: res.status, ok: res.ok, sessionId: nextSessionId, json, text };
}

async function startRemoteBridge(origin, port) {
    const urlCheck = validateBaseUrl(origin);
    if (!urlCheck.ok) throw new Error(urlCheck.reason);
    const mcpEndpoint = `${origin}${API_PREFIX}/mcp`;
    let rpcId = 1;
    // Kept strictly in process memory — never persisted to disk.
    let mcpSessionId = null;

    const initializeSession = async () => {
        const init = await rpcPost(mcpEndpoint, {
            jsonrpc: '2.0',
            id: rpcId++,
            method: 'initialize',
            params: {
                protocolVersion: '2025-03-26',
                capabilities: {},
                clientInfo: { name: 'strudel-studio-live-cli', version: '0.3.0' },
            },
        }, null);
        if (!init.ok || !init.sessionId) {
            throw new Error(`MCP initialize failed at ${mcpEndpoint} (HTTP ${init.status}).`);
        }
        mcpSessionId = init.sessionId;
        return mcpSessionId;
    };

    await initializeSession();

    const callTool = async (name, args = {}, allowReinit = true) => {
        const res = await rpcPost(mcpEndpoint, {
            jsonrpc: '2.0',
            id: rpcId++,
            method: 'tools/call',
            params: { name, arguments: args },
        }, mcpSessionId);
        if (res.sessionId) mcpSessionId = res.sessionId;
        const missingSession = res.status === 404 || res.json?.error?.code === 'mcp_session_not_found';
        if (missingSession && allowReinit) {
            try {
                await initializeSession();
            } catch (err) {
                return {
                    ok: false,
                    status: res.status,
                    error: {
                        code: 'mcp_session_reinit_failed',
                        message: err?.message ?? 'Failed to reinitialize expired MCP session.',
                    },
                };
            }
            const retried = await callTool(name, args, false);
            return { ...retried, sessionReinitialized: true };
        }
        if (!res.ok || !res.json?.result) {
            return { ok: false, status: res.status, error: res.json?.error ?? { code: 'http_error', message: res.text.slice(0, 200) } };
        }
        const structured = res.json.result.structuredContent;
        return {
            ok: !res.json.result.isError,
            isError: Boolean(res.json.result.isError),
            result: structured ?? res.json.result.content,
        };
    };

    const server = createServer(async (req, res) => {
        const send = (code, body) => {
            res.statusCode = code;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(body));
        };
        if (req.method === 'GET' && req.url === '/health') {
            return send(200, { ok: true, origin, connected: Boolean(mcpSessionId) });
        }
        if (req.method === 'POST' && req.url === '/shutdown') {
            send(200, { ok: true, bridge: 'stopping' });
            if (mcpSessionId) {
                await fetch(mcpEndpoint, { method: 'DELETE', headers: { 'mcp-session-id': mcpSessionId } }).catch(() => {});
                mcpSessionId = null;
            }
            server.close(() => process.exit(0));
            return;
        }
        if (req.method === 'POST' && req.url === '/call') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            let body;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { ok: false, error: { code: 'invalid_json' } }); }
            if (!body || typeof body.tool !== 'string') return send(400, { ok: false, error: { code: 'invalid_input', message: 'Missing tool name.' } });
            const out = await callTool(body.tool, body.args ?? {});
            return send(out.ok ? 200 : 400, out);
        }
        send(404, { ok: false, error: { code: 'not_found' } });
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
    });
    process.stdout.write(`${JSON.stringify({ ok: true, bridge: `http://127.0.0.1:${port}`, origin, sessionInMemory: true })}\n`);
}

async function bridgeCall(port, tool, args = {}) {
    const res = await fetch(`http://127.0.0.1:${port}/call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool, args }),
        signal: AbortSignal.timeout(35_000),
    });
    return await res.json();
}

async function readJsonOption(values, fileFlag = 'args-file', inlineFlag = 'args') {
    if (values[fileFlag]) return JSON.parse(await readFile(values[fileFlag], 'utf8'));
    if (values[inlineFlag]) return JSON.parse(values[inlineFlag]);
    return undefined;
}

function isHttpUrl(value) {
    return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

function parseScalar(raw) {
    if (raw === undefined) return undefined;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (String(raw).trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
    return raw;
}

// ── Championship timeline (CH0.04 / CH2.12) ─────────────────────────────────────────────────
// Reads a saved take log and reports the four latency buckets from a new request to a verified
// audible response, plus unmeasured time, rejected actions, retries, recovery time and user
// interventions. Missing observations are null / "missing", never 0.
//
// Log format (schemaVersion 1, flexible):
//   { "bpm": 120, "meter": "4/4", "events": [
//       { "kind": "request_created", "requestId": "req-1", "atMs": 0 },
//       { "kind": "model_start", "requestId": "req-1", "atMs": 50 },
//       { "kind": "model_end", "requestId": "req-1", "atMs": 650 },
//       { "kind": "command_receipt", "requestId": "req-1", "atMs": 800 },
//       { "kind": "audible_change", "requestId": "req-1", "atMs": 1400 },
//       { "kind": "audible_verified", "requestId": "req-1", "atMs": 1500 },
//       { "kind": "rejected", "requestId": "req-bad", "atMs": 900, "reason": "late" },
//       { "kind": "disconnect", "atMs": 3000 }, { "kind": "reconnect", "atMs": 3600 },
//       { "kind": "control_restored", "atMs": 3800 }, { "kind": "user_intervention", "atMs": 3900 }
//     ] }
// `requests: [{ requestId, events: [...], modelThinkMs? }]` is accepted too.

const TIMELINE_BUCKETS = Object.freeze([
    ['modelThinkMs', 'model thinking'],
    ['ideTransportMs', 'IDE / transport'],
    ['engineScheduleDelayMs', 'engine scheduling'],
    ['audibleVerifyMs', 'audible verification'],
    ['unmeasuredMs', 'unmeasured'],
]);
// Frozen milestones from src/lib/dj/dj4Contracts.ts (PERFORMANCE_TIMELINE_MILESTONES). A log in
// that shape (PerformanceTimeline.toJSON(): { events: [{ milestone, atMs, bar, beat, meter, bpm,
// requestId, deltaMs, deltaBars, missingObservation }], intents: PerformerIntentNote[] }) is read
// directly, as well as the generic { events: [{ kind, atMs }] } / { requests: [...] } forms.
const PERFORMANCE_MILESTONES = Object.freeze([
    'pairing',
    'audio_unlock',
    'sample_ready',
    'bar_1',
    'cmd_received',
    'cmd_scheduled',
    'cmd_armed',
    'cmd_applied',
    'audible_verified',
    'control_disconnected',
    'control_restored',
    'revoked',
]);
const TIMELINE_EVENT_ALIASES = Object.freeze({
    request_start: ['request_created', 'request_start', 'request_submitted', 'command_requested'],
    model_start: ['model_start', 'model_thinking_start', 'thinking_start'],
    model_end: ['model_end', 'model_thinking_end', 'model_response', 'thinking_end'],
    receipt: ['command_receipt', 'receipt', 'command_pending', 'command_accepted', 'cmd_received'],
    delivered: ['command_delivered', 'delivered'],
    scheduled: ['command_scheduled', 'scheduled', 'cmd_scheduled'],
    armed: ['command_armed', 'armed', 'cmd_armed'],
    audible: ['audible_change', 'audible', 'change_audible', 'cmd_applied'],
    verified: ['audible_verified', 'verified', 'verification'],
    rejected: ['rejected', 'command_rejected', 'action_rejected'],
    retry: ['retry', 'command_retry'],
    disconnect: ['disconnect', 'disconnected', 'controller_disconnected', 'control_disconnected'],
    reconnect: ['reconnect', 'reconnected'],
    recovered: ['control_restored', 'recovered', 'recovery_complete'],
    intervention: ['user_intervention', 'intervention', 'musician_override'],
});
const TIMELINE_EVENT_LOOKUP = new Map();
for (const [canonical, aliases] of Object.entries(TIMELINE_EVENT_ALIASES)) {
    for (const alias of aliases) TIMELINE_EVENT_LOOKUP.set(alias, canonical);
}

function timelineQuarters(meter = '4/4') {
    const match = /^(\d{1,2})\/(4|8|16)$/.exec(String(meter));
    return match ? (Number(match[1]) * 4) / Number(match[2]) : 4;
}

function timelineRound(value, digits = 2) {
    const factor = 10 ** digits;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function timelineAtMs(event) {
    if (typeof event?.atMs === 'number' && Number.isFinite(event.atMs)) return event.atMs;
    if (typeof event?.t === 'number' && Number.isFinite(event.t)) return event.t;
    return null;
}

// Bar position (fractional, 1-based) from a musical observation; null when not observed.
function timelinePosition(event, defaultMeter) {
    if (!event || typeof event.bar !== 'number' || !Number.isFinite(event.bar)) return null;
    const quarters = timelineQuarters(event.meter ?? defaultMeter);
    const beat = typeof event.beat === 'number' && Number.isFinite(event.beat) ? event.beat : 1;
    return event.bar + (beat - 1) / quarters;
}

function timelineBarsBetween(from, to, defaultMeter) {
    const a = timelinePosition(from, defaultMeter);
    const b = timelinePosition(to, defaultMeter);
    if (a === null || b === null) return null;
    return timelineRound(b - a, 3);
}

function timelineDiff(from, to) {
    if (!from || !to || from.atMs === null || to.atMs === null) return null;
    // PerformanceTimeline marks an unmeasured hop explicitly; never turn it into 0.
    if (to.missingObservation === true) return null;
    return timelineRound(to.atMs - from.atMs, 2);
}

function timelineSource(log, depth = 0) {
    if (!log || typeof log !== 'object' || depth > 4) return log;
    // Generic form: { events: [{ kind, atMs }] } (optionally with { requests }).
    if (Array.isArray(log.events)) return log;
    for (const key of ['timeline', 'performanceTimeline', 'performance']) {
        const candidate = log[key];
        if (candidate && typeof candidate === 'object' && Array.isArray(candidate.events)) return candidate;
    }
    // A take archive or handoff file may wrap the take log: { snapshot }, { log }, { takeLog },
    // { take }, { start } or { archive }. Follow those containers to find the timeline.
    for (const key of ['log', 'snapshot', 'takeLog', 'take', 'start', 'archive']) {
        const nested = log[key];
        if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
        const found = timelineSource(nested, depth + 1);
        if (found && Array.isArray(found.events)) return found;
    }
    return log;
}

function computeTimelineReport(log) {
    const source = timelineSource(log);
    const rawEvents = [];
    const push = (event, requestIdDefault = null) => {
        if (!event || typeof event !== 'object') return;
        const rawKind = String(event.kind ?? event.milestone ?? event.type ?? '').toLowerCase();
        rawEvents.push({
            ...event,
            index: rawEvents.length,
            requestId: event.requestId ?? requestIdDefault ?? undefined,
            rawKind,
            canonical: TIMELINE_EVENT_LOOKUP.get(rawKind) ?? rawKind,
            atMs: timelineAtMs(event),
        });
    };
    const requestList = Array.isArray(source?.requests) ? source.requests : Array.isArray(log?.requests) ? log.requests : [];
    if (!Array.isArray(source?.events) && !Array.isArray(source?.requests)) {
        throw new Error(
            'timeline: no timeline events found in the log. Pass PerformanceTimeline.toJSON() ({ events, intents }), ' +
                'a take-log wrapper ({ takeId, timeline } or { snapshot: { timeline } }), or { events: [{ kind, atMs }] }. ' +
                'A take log captured without timeline instrumentation has nothing to measure.',
        );
    }
    for (const event of Array.isArray(source?.events) ? source.events : []) push(event);
    for (const request of requestList) {
        for (const event of Array.isArray(request?.events) ? request.events : []) push(event, request?.requestId ?? null);
    }
    rawEvents.sort((a, b) => (a.atMs ?? Number.POSITIVE_INFINITY) - (b.atMs ?? Number.POSITIVE_INFINITY) || a.index - b.index);

    // Real PerformanceTimeline events carry bpm/meter per event; fall back to the first observation.
    const firstTempo = rawEvents.find((event) => typeof event.bpm === 'number' && Number.isFinite(event.bpm)) ?? null;
    const firstMeter = rawEvents.find((event) => typeof event.meter === 'string') ?? null;
    const bpm = Number(log?.bpm ?? source?.bpm ?? firstTempo?.bpm ?? 120);
    const meter = log?.meter ?? source?.meter ?? firstMeter?.meter ?? '4/4';
    const barDurationMs = timelineRound((60_000 / bpm) * timelineQuarters(meter), 2);

    const groups = new Map();
    for (const event of rawEvents) {
        const key = event.requestId !== undefined ? String(event.requestId) : '__timeline__';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(event);
    }
    // A per-request explicit modelThinkMs is still evidence; use it only if model start/end are missing.
    const explicitModelThink = new Map();
    for (const request of requestList) {
        if (request && typeof request.modelThinkMs === 'number' && Number.isFinite(request.modelThinkMs)) {
            explicitModelThink.set(String(request.requestId ?? '__timeline__'), request.modelThinkMs);
        }
    }
    const bucketBars = (fromEvent, toEvent, ms) => {
        if (ms === null) return null;
        const bars = timelineBarsBetween(fromEvent, toEvent, meter);
        return bars !== null ? bars : timelineRound(ms / barDurationMs, 3);
    };

    const requestReports = [];
    for (const [requestId, list] of groups) {
        const first = (kind) => list.find((event) => event.canonical === kind && event.atMs !== null) ?? null;
        const requestStart = first('request_start');
        const modelStart = first('model_start');
        const modelEnd = first('model_end');
        const receipt = first('receipt');
        const audible = first('audible');
        const verified = first('verified');
        let modelThinkMs = timelineDiff(modelStart, modelEnd);
        if (modelThinkMs === null && explicitModelThink.has(requestId)) modelThinkMs = timelineRound(explicitModelThink.get(requestId), 2);
        const ideTransportMs = timelineDiff(modelEnd, receipt);
        const engineScheduleDelayMs = timelineDiff(receipt, audible);
        const audibleVerifyMs = timelineDiff(audible, verified);
        const startEvent = requestStart ?? modelStart ?? receipt;
        const totalMs = timelineDiff(startEvent, verified);
        const known = [modelThinkMs, ideTransportMs, engineScheduleDelayMs, audibleVerifyMs];
        const unmeasuredMs = totalMs !== null && known.every((value) => value !== null) ? timelineRound(totalMs - known.reduce((sum, value) => sum + value, 0), 2) : null;
        const segmentedLatency = { modelThinkMs, ideTransportMs, engineScheduleDelayMs, audibleVerifyMs, unmeasuredMs };
        const bucketEndpoints = {
            modelThinkMs: [modelStart, modelEnd],
            ideTransportMs: [modelEnd, receipt],
            engineScheduleDelayMs: [receipt, audible],
            audibleVerifyMs: [audible, verified],
        };
        const buckets = TIMELINE_BUCKETS.map(([key, label]) => {
            const ms = segmentedLatency[key];
            const endpoints = bucketEndpoints[key];
            const bars = endpoints ? bucketBars(endpoints[0], endpoints[1], ms) : ms !== null ? timelineRound(ms / barDurationMs, 3) : null;
            return { key, label, ms, bars, missing: ms === null };
        });
        // Retries: explicit retry events, or (PerformanceTimeline) repeated cmd_received for one request.
        const explicitRetries = list.filter((event) => event.canonical === 'retry').length;
        const receiptRepeats = list.filter((event) => event.canonical === 'receipt' && event.requestId !== undefined).length;
        const retries = explicitRetries > 0 ? explicitRetries : Math.max(0, receiptRepeats - 1);
        const rejected = list.filter((event) => event.canonical === 'rejected');
        const totalBars = totalMs === null ? null : timelineBarsBetween(startEvent, verified, meter) ?? timelineRound(totalMs / barDurationMs, 3);
        requestReports.push({
            requestId: requestId === '__timeline__' ? null : requestId,
            totalMs,
            totalBars,
            barDurationMs,
            buckets,
            segmentedLatency,
            missingBuckets: buckets.filter((bucket) => bucket.missing).map((bucket) => bucket.key),
            rejectedActions: rejected.map((event) => ({ atMs: event.atMs, reason: event.reason ?? null, requestId: event.requestId ?? null })),
            retries,
            interventions: list.filter((event) => event.canonical === 'intervention').length,
            firstAudibleAtMs: audible?.atMs ?? null,
            verifiedAtMs: verified?.atMs ?? null,
            missingObservationEvents: list.filter((event) => event.missingObservation === true).map((event) => ({ rawKind: event.rawKind, atMs: event.atMs, bar: event.bar ?? null })),
        });
    }
    // Recovery is a global property of the take: disconnected -> control restored (or reconnected -> restored).
    const disconnect = rawEvents.find((event) => event.canonical === 'disconnect' && event.atMs !== null) ?? null;
    const reconnect = rawEvents.find((event) => event.canonical === 'reconnect' && event.atMs !== null) ?? null;
    const recovered = rawEvents.find((event) => event.canonical === 'recovered' && event.atMs !== null) ?? null;
    const recoveryMs = disconnect && recovered
        ? timelineRound(recovered.atMs - disconnect.atMs, 2)
        : reconnect && recovered
          ? timelineRound(recovered.atMs - reconnect.atMs, 2)
          : null;
    const rejectedActions = rawEvents
        .filter((event) => event.canonical === 'rejected')
        .map((event) => ({ atMs: event.atMs, reason: event.reason ?? null, requestId: event.requestId ?? null }));

    // Performer intents (PerformerIntentNote[] from PerformanceTimeline.toJSON() or the log).
    const rawIntents = Array.isArray(source?.intents) ? source.intents : Array.isArray(log?.intents) ? log.intents : [];
    const intents = rawIntents
        .filter((intent) => intent && typeof intent === 'object')
        .map((intent) => ({
            id: intent.id ?? null,
            intendedBar: intent.intendedBar ?? null,
            beat: intent.beat ?? null,
            action: intent.action ?? null,
            status: intent.status ?? 'unknown',
            reason: intent.reason ?? null,
            relatedRequestId: intent.relatedRequestId ?? null,
        }));
    const intentCounts = {
        total: intents.length,
        executed: intents.filter((intent) => intent.status === 'executed').length,
        postponed: intents.filter((intent) => intent.status === 'postponed').length,
        abandoned: intents.filter((intent) => intent.status === 'abandoned').length,
    };

    // Real milestones and explicitly missing observations.
    const milestoneEvents = rawEvents
        .filter((event) => PERFORMANCE_MILESTONES.includes(event.rawKind))
        .map((event) => ({
            id: event.id ?? null,
            milestone: event.rawKind,
            atMs: event.atMs,
            bar: event.bar ?? null,
            beat: event.beat ?? null,
            requestId: event.requestId ?? null,
            deltaMs: event.deltaMs ?? null,
            deltaBars: event.deltaBars ?? null,
            missingObservation: event.missingObservation === true,
        }));
    const presentMilestones = new Set(milestoneEvents.map((event) => event.milestone));
    const missingMilestones = milestoneEvents.length > 0 ? PERFORMANCE_MILESTONES.filter((milestone) => !presentMilestones.has(milestone)) : [];
    const missingObservationEvents = rawEvents
        .filter((event) => event.missingObservation === true)
        .map((event) => ({ rawKind: event.rawKind, atMs: event.atMs, bar: event.bar ?? null, requestId: event.requestId ?? null }));
    // Retries across the take.
    const explicitRetryCount = rawEvents.filter((event) => event.canonical === 'retry').length;
    const receiptCounts = new Map();
    for (const event of rawEvents) {
        if (event.canonical === 'receipt' && event.requestId !== undefined) {
            const key = String(event.requestId);
            receiptCounts.set(key, (receiptCounts.get(key) ?? 0) + 1);
        }
    }
    const retriesFromReceipts = [...receiptCounts.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0);
    const retryCount = explicitRetryCount > 0 ? explicitRetryCount : retriesFromReceipts;
    const primary = requestReports.find((request) => request.verifiedAtMs !== null) ?? requestReports[0] ?? null;
    return {
        schemaVersion: 1,
        kind: 'championship-timeline-v1',
        format: milestoneEvents.length > 0 || intents.length > 0 ? 'performance-timeline' : 'generic',
        bpm,
        meter,
        barDurationMs,
        requests: requestReports,
        segmentedLatency: primary?.segmentedLatency ?? { modelThinkMs: null, ideTransportMs: null, engineScheduleDelayMs: null, audibleVerifyMs: null, unmeasuredMs: null },
        missingBuckets: primary?.missingBuckets ?? TIMELINE_BUCKETS.map(([key]) => key),
        rejectedActions,
        retryCount,
        interventions: rawEvents.filter((event) => event.canonical === 'intervention').length,
        intents,
        intentCounts,
        rejectedIntentCount: intentCounts.postponed + intentCounts.abandoned,
        milestones: milestoneEvents,
        missingMilestones,
        missingObservations: missingObservationEvents.length,
        missingObservationEvents,
        recovery: { disconnectAtMs: disconnect?.atMs ?? null, reconnectAtMs: reconnect?.atMs ?? null, recoveredAtMs: recovered?.atMs ?? null, recoveryMs, missing: recoveryMs === null },
    };
}

function renderTimelineText(report) {
    const formatNote = report.format === 'performance-timeline' ? ' (PerformanceTimeline format)' : '';
    const lines = [`Championship timeline — ${report.requests.length} request(s), ${report.bpm} BPM, ${report.meter}, bar ${report.barDurationMs} ms${formatNote}`];
    for (const request of report.requests) {
        lines.push('', `Request ${request.requestId ?? '(unscoped)'}: total ${request.totalMs === null ? 'missing' : `${request.totalMs} ms (${request.totalBars} bars)`}`);
        for (const bucket of request.buckets) {
            lines.push(`  ${bucket.label.padEnd(22)} ${bucket.ms === null ? 'missing' : `${bucket.ms} ms`}${bucket.bars === null ? '' : ` (${bucket.bars} bars)`}`);
        }
        if (request.rejectedActions.length > 0) lines.push(`  rejected actions: ${request.rejectedActions.map((action) => action.reason ?? 'unknown').join(', ')}`);
        if (request.retries > 0) lines.push(`  retries: ${request.retries}`);
        if (request.missingObservationEvents.length > 0) lines.push(`  unmeasured hops: ${request.missingObservationEvents.map((event) => event.rawKind).join(', ')} (missing, not 0)`);
    }
    lines.push('', `Rejected actions: ${report.rejectedActions.length}${report.rejectedActions.length ? ` (${report.rejectedActions.map((action) => `${action.requestId ?? '?'}:${action.reason ?? 'unknown'}`).join(', ')})` : ''}`);
    lines.push(`Retries: ${report.retryCount}`);
    lines.push(`Recovery time: ${report.recovery.missing ? 'missing (no disconnect/recovered observations)' : `${report.recovery.recoveryMs} ms`}`);
    lines.push(`User interventions: ${report.interventions}`);
    if (report.intents.length > 0) {
        lines.push(`Performer intents: ${report.intentCounts.total} (executed ${report.intentCounts.executed}, postponed ${report.intentCounts.postponed}, abandoned ${report.intentCounts.abandoned})`);
        const notExecuted = report.intents.filter((intent) => intent.status !== 'executed');
        if (notExecuted.length > 0) lines.push(`  ${notExecuted.map((intent) => `${intent.action ?? 'move'}@bar${intent.intendedBar ?? '?'}:${intent.status}${intent.reason ? `(${intent.reason})` : ''}`).join('; ')}`);
    }
    if (report.missingObservations > 0) lines.push(`Missing observations: ${report.missingObservations} (shown as missing, never 0)`);
    if (report.missingMilestones.length > 0) lines.push(`Missing milestones: ${report.missingMilestones.join(', ')}`);
    if (report.missingBuckets.length > 0) lines.push(`Unmeasured / missing buckets: ${report.missingBuckets.join(', ')}`);
    return lines.join('\n');
}

async function main() {
    const { values, positionals } = parseArgs({
        options: {
            'base-url': { type: 'string' },
            port: { type: 'string' },
            tool: { type: 'string' },
            args: { type: 'string' },
            'args-file': { type: 'string' },
            plan: { type: 'string' },
            'plan-file': { type: 'string' },
            bar: { type: 'string' },
            beat: { type: 'string' },
            'for-beats': { type: 'string' },
            bars: { type: 'string' },
            bpm: { type: 'string' },
            'bpm-bars': { type: 'string' },
            rehearse: { type: 'boolean' },
            anyway: { type: 'boolean' },
            'tail-seconds': { type: 'string' },
            'check-take': { type: 'boolean' },
            action: { type: 'string' },
            'cue-id': { type: 'string' },
            'setlist-request-id': { type: 'string' },
            'slot-id': { type: 'string' },
            'timeout-ms': { type: 'string' },
            'wait-ms': { type: 'string' },
            'request-id': { type: 'string' },
            scopes: { type: 'string' },
            'performer-minutes': { type: 'string' },
            label: { type: 'string' },
            room: { type: 'string' },
            track: { type: 'string' },
            macro: { type: 'string' },
            source: { type: 'string' },
            'source-file': { type: 'string' },
            'intended-move-note': { type: 'string' },
            'postponed-reason': { type: 'string' },
            'beat-phase': { type: 'string' },
            'idempotency-key': { type: 'string' },
            deck: { type: 'string' },
            'track-id': { type: 'string' },
            band: { type: 'string' },
            value: { type: 'string' },
            stem: { type: 'string' },
            'stem-action': { type: 'string' },
            style: { type: 'string' },
            'position-sec': { type: 'string' },
            'duration-ms': { type: 'string' },
            gain: { type: 'string' },
            'grant-id': { type: 'string' },
            limit: { type: 'string' },
            log: { type: 'string' },
            json: { type: 'boolean' },
        },
        allowPositionals: true,
        strict: false,
    });

    const cmd = positionals[0] || 'help';
    const port = Number(values.port || process.env.STUDIO_LIVE_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
    const positionalUrl = (cmd === 'doctor' || cmd === 'serve-remote') && isHttpUrl(positionals[1]) ? positionals[1] : undefined;
    const origin = normalizeOrigin(values['base-url'] || positionalUrl || process.env.STUDIO_HOSTED_BASE_URL || 'http://127.0.0.1:3172');

    if (cmd === 'doctor') {
        const report = await runHostedDoctor({ baseUrl: origin });
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        process.exit(report.ok ? 0 : 1);
    }

    if (cmd === 'serve-remote') {
        await startRemoteBridge(origin, port);
        return;
    }

    if (cmd === 'shutdown') {
        const res = await fetch(`http://127.0.0.1:${port}/shutdown`, { method: 'POST' });
        process.stdout.write(`${await res.text()}\n`);
        return;
    }

    if (cmd === 'call') {
        const tool = values.tool || positionals[1];
        if (!tool) throw new Error('Usage: live-cli call --tool <name> [--args <json> | --args-file <path>]');
        const args = (await readJsonOption(values)) ?? {};
        const out = await bridgeCall(port, tool, args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'pair-request' || cmd === 'pair-wait') {
        const args = {};
        if (values.scopes) args.scopes = values.scopes.split(',').map((s) => s.trim()).filter(Boolean);
        if (values['performer-minutes']) args.performerMinutes = Number(values['performer-minutes']);
        if (values.label) args.clientLabel = values.label;
        if (values.room) args.room = values.room;
        if (values['request-id']) args.requestId = values['request-id'];
        if (values['wait-ms'] || cmd === 'pair-wait') args.waitMs = Number(values['wait-ms'] || 25_000);
        const out = await bridgeCall(port, 'hosted_pair_request', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'take-status') {
        const out = await bridgeCall(port, 'hosted_take_status', {});
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'wait-bar') {
        const untilBar = values.bar ? Number(values.bar) : (positionals[1] ? Number(positionals[1]) : undefined);
        const untilCueId = values['cue-id'];
        const timeoutMs = values['timeout-ms'] ? Number(values['timeout-ms']) : 25_000;
        const out = await bridgeCall(port, 'hosted_take_wait', {
            ...(untilBar !== undefined ? { untilBar } : {}),
            ...(untilCueId ? { untilCueId } : {}),
            timeoutMs,
        });
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'copilot-propose') {
        const trackId = values.track || 'melody';
        const source = values['source-file'] ? await readFile(values['source-file'], 'utf8') : values.source;
        if (!source) throw new Error('copilot-propose requires --source or --source-file');
        const proj = await bridgeCall(port, 'hosted_project_read', {});
        if (!proj.ok) {
            process.stdout.write(`${JSON.stringify(proj, null, 2)}\n`);
            process.exit(1);
        }
        const out = await bridgeCall(port, 'hosted_draft_propose', {
            trackId,
            baseRevision: proj.result.revision,
            source: source.trim(),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
        });
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'setlist-propose') {
        const rawPlan = await readJsonOption(values, 'plan-file', 'plan');
        const rawArgs = await readJsonOption(values, 'args-file', 'args');
        let args;
        if (rawPlan !== undefined) {
            args = { plan: rawPlan };
        } else if (rawArgs !== undefined) {
            args = rawArgs && typeof rawArgs === 'object' && 'plan' in rawArgs ? { ...rawArgs } : { plan: rawArgs };
        } else {
            throw new Error('setlist-propose requires --plan <json>, --plan-file <path>, --args <json>, or --args-file <path>');
        }
        if (values['request-id']) args.requestId = values['request-id'];
        const out = await bridgeCall(port, 'hosted_setlist_propose', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'slot-fill') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const source = values['source-file'] ? await readFile(values['source-file'], 'utf8') : values.source;
        const args = {
            ...rawArgs,
            ...(values['setlist-request-id'] ? { setlistRequestId: values['setlist-request-id'] } : {}),
            ...(values['slot-id'] ? { slotId: values['slot-id'] } : {}),
            ...(source !== undefined ? { source: source.trim() } : {}),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
        };
        if (!args.setlistRequestId || !args.slotId || !args.source) {
            throw new Error('slot-fill requires --setlist-request-id <id> --slot-id <id> (--source <code> | --source-file <path>)');
        }
        const out = await bridgeCall(port, 'hosted_slot_fill', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'rehearse') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const source = values['source-file'] ? await readFile(values['source-file'], 'utf8') : values.source;
        const args = {
            ...rawArgs,
            ...(values.bar ? { bar: Number(values.bar) } : {}),
            ...(values.bpm ? { bpm: Number(values.bpm) } : {}),
            ...(source !== undefined ? { source: source.trim() } : {}),
            ...(values['wait-ms'] ? { waitMs: Number(values['wait-ms']) } : {}),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
        };
        if (!args.source && !args.edits && !args.sections) {
            throw new Error('rehearse requires --source/--source-file or --args/--args-file with sections/edits');
        }
        const out = await bridgeCall(port, 'hosted_rehearse', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'macro') {
        const macroName = values.macro || positionals[1];
        if (!macroName) throw new Error('Usage: live-cli macro <macroId> [--bar <n>] [--beat <n>] [--for-beats <n>]');
        const args = {
            macro: macroName,
            ...(values.label ? { label: values.label } : {}),
            ...(values.bar ? { targetBar: Number(values.bar) } : {}),
            ...(values.beat ? { beat: Number(values.beat) } : {}),
            ...(values['for-beats'] ? { forBeats: Number(values['for-beats']) } : {}),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
        };
        const out = await bridgeCall(port, 'hosted_perform', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'batch-perform') {
        const rawArgs = await readJsonOption(values);
        if (!rawArgs) throw new Error('batch-perform requires --args <json> or --args-file <path> containing moves[]');
        const args = Array.isArray(rawArgs) ? { moves: rawArgs } : { ...rawArgs };
        if (values['request-id']) args.requestId = values['request-id'];
        const out = await bridgeCall(port, 'hosted_perform', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'perform') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const source = values['source-file'] ? await readFile(values['source-file'], 'utf8') : values.source;
        const args = {
            ...rawArgs,
            ...(values.label ? { label: values.label } : {}),
            ...(values.bar ? { targetBar: Number(values.bar) } : {}),
            ...(values.beat ? { beat: Number(values.beat) } : {}),
            ...(values['for-beats'] ? { forBeats: Number(values['for-beats']) } : {}),
            ...(values.macro ? { macro: values.macro } : {}),
            ...(source !== undefined ? { source: source.trim() } : {}),
            ...(values.bpm ? { bpm: Number(values.bpm) } : {}),
            ...(values['bpm-bars'] ? { bpmBars: Number(values['bpm-bars']) } : {}),
            ...(values.rehearse ? { rehearse: true } : {}),
            ...(values.anyway ? { anyway: true } : {}),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
        };
        if (Object.keys(args).length === 0) {
            throw new Error('perform requires --args/--args-file or at least one of --source/--source-file/--macro/--bpm');
        }
        const out = await bridgeCall(port, 'hosted_perform', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'take-control') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const action = values.action || (TAKE_CONTROLS.includes(positionals[1]) ? positionals[1] : rawArgs.action);
        if (!TAKE_CONTROLS.includes(action)) {
            throw new Error(`take-control requires one of these actions: ${TAKE_CONTROLS.join(', ')}`);
        }
        const args = {
            ...rawArgs,
            action,
            ...(values.bars ? { bars: Number(values.bars) } : {}),
            ...(values['tail-seconds'] ? { tailSeconds: Number(values['tail-seconds']) } : {}),
            ...(values.bpm ? { bpm: Number(values.bpm) } : {}),
            ...(values['check-take'] !== undefined ? { checkTake: Boolean(values['check-take']) } : {}),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
        };
        const out = await bridgeCall(port, 'hosted_take_control', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    // ── MCP v1.4 (DS-W2) commands ──────────────────────────────────────────────────────────
    if (cmd === 'hud') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const args = {
            ...rawArgs,
            ...(values['intended-move-note'] ? { intendedMoveNote: values['intended-move-note'] } : {}),
            ...(values['postponed-reason'] ? { postponedReason: values['postponed-reason'] } : {}),
            ...(values['beat-phase'] !== undefined ? { beatPhase: Number(values['beat-phase']) } : {}),
        };
        const out = await bridgeCall(port, 'hosted_studio_hud', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'crate') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const args = {
            ...rawArgs,
            ...(values['grant-id'] ? { grantId: values['grant-id'] } : {}),
            ...(values.limit ? { limit: Number(values.limit) } : {}),
        };
        const out = await bridgeCall(port, 'hosted_crate_browse', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'preview') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const args = {
            ...rawArgs,
            ...(values.deck || positionals[1] ? { deck: values.deck || positionals[1] } : {}),
            ...(values.action || positionals[2] ? { action: values.action || positionals[2] } : {}),
            ...(values['track-id'] ? { trackId: values['track-id'] } : {}),
            ...(values['position-sec'] !== undefined ? { positionSec: Number(values['position-sec']) } : {}),
            ...(values['duration-ms'] !== undefined ? { durationMs: Number(values['duration-ms']) } : {}),
            ...(values.stem ? { stem: values.stem } : {}),
            ...(values.gain !== undefined ? { gain: Number(values.gain) } : {}),
        };
        if (!args.deck || !args.action) {
            throw new Error('preview requires --deck A|B and --action load|play|cue|stop [--track-id <trk_…>] [--position-sec <n>] [--duration-ms <=8000] [--stem <id|all>] [--gain <0..1.5>]');
        }
        const out = await bridgeCall(port, 'hosted_cue_preview', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'deck') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const args = {
            ...rawArgs,
            ...(values.action || positionals[1] ? { action: values.action || positionals[1] } : {}),
            ...(values.deck ? { deck: values.deck } : {}),
            ...(values['track-id'] || values.track ? { trackId: values['track-id'] || values.track } : {}),
            ...(values['idempotency-key'] ? { idempotencyKey: values['idempotency-key'] } : {}),
            ...(values['request-id'] ? { requestId: values['request-id'] } : {}),
            ...(values.bar ? { targetBar: Number(values.bar) } : {}),
            ...(values.beat ? { beat: Number(values.beat) } : {}),
            ...(values.band ? { band: values.band } : {}),
            ...(values.value !== undefined ? { value: parseScalar(values.value) } : {}),
            ...(values.stem ? { stem: values.stem } : {}),
            ...(values['stem-action'] ? { stemAction: values['stem-action'] } : {}),
            ...(values.bars ? { bars: Number(values.bars) } : {}),
            ...(values.style ? { style: values.style } : {}),
            ...(values.label ? { label: values.label } : {}),
            ...(values['position-sec'] !== undefined ? { positionSec: Number(values['position-sec']) } : {}),
            ...(values['beat-phase'] !== undefined ? { beatPhase: Number(values['beat-phase']) } : {}),
        };
        if (!args.action) {
            throw new Error('deck requires --action <load|play|pause|cue|beatmatch|eq|filter|loop|stem|transition|stop|key_lock|mode|fader> [--deck A|B] ...');
        }
        const out = await bridgeCall(port, 'hosted_deck_perform', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'bundle') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const args = {
            ...rawArgs,
            ...(values['idempotency-key'] ? { idempotencyKey: values['idempotency-key'] } : {}),
            ...(values.bar ? { targetBar: Number(values.bar) } : {}),
            ...(values.beat ? { beat: Number(values.beat) } : {}),
            ...(values.label ? { label: values.label } : {}),
        };
        if (!args.idempotencyKey || args.targetBar === undefined) {
            throw new Error('bundle requires --idempotency-key <key> --bar <n> and --args/--args-file with deckOps/stemOps/transition/codeEdits/mixerOps');
        }
        const out = await bridgeCall(port, 'hosted_bundle_schedule', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'cue-replace') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const source = values['source-file'] ? (await readFile(values['source-file'], 'utf8')).trim() : values.source;
        const args = {
            ...rawArgs,
            ...(values['request-id'] || positionals[1] ? { requestId: values['request-id'] || positionals[1] } : {}),
            ...(values['idempotency-key'] ? { idempotencyKey: values['idempotency-key'] } : {}),
            ...(values.bar ? { targetBar: Number(values.bar) } : {}),
            ...(values.beat ? { beat: Number(values.beat) } : {}),
            ...(values.label ? { label: values.label } : {}),
            ...(source !== undefined ? { source: source.trim() } : {}),
            ...(values.macro ? { macro: values.macro } : {}),
            ...(values['beat-phase'] !== undefined ? { beatPhase: Number(values['beat-phase']) } : {}),
        };
        if (!args.requestId || (args.source === undefined && !args.edits && !args.operations && !args.ramps && !args.macro)) {
            throw new Error('cue-replace requires --request-id <queued cue> and a replacement move (--source/--source-file/--macro or --args/--args-file with edits/operations/ramps)');
        }
        const out = await bridgeCall(port, 'hosted_cue_replace', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'cue-cancel') {
        const rawArgs = (await readJsonOption(values)) ?? {};
        const args = {
            ...rawArgs,
            ...(values['request-id'] || positionals[1] ? { requestId: values['request-id'] || positionals[1] } : {}),
            ...(values['idempotency-key'] ? { idempotencyKey: values['idempotency-key'] } : {}),
            ...(values['beat-phase'] !== undefined ? { beatPhase: Number(values['beat-phase']) } : {}),
        };
        if (!args.requestId) throw new Error('cue-cancel requires --request-id <queued cue> [--idempotency-key <key>] [--beat-phase <0..1>]');
        const out = await bridgeCall(port, 'hosted_cue_cancel', args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    // CH0.04 / CH2.12 — timeline report from a saved take log (ms + bars, missing never 0).
    if (cmd === 'timeline') {
        const logPath = values.log || (positionals[1] && !isHttpUrl(positionals[1]) ? positionals[1] : undefined);
        if (!logPath) throw new Error('timeline requires --log <take-log.json> [--json] (or pass the log path as the argument)');
        const log = JSON.parse(await readFile(logPath, 'utf8'));
        const report = computeTimelineReport(log);
        process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderTimelineText(report)}\n`);
        return;
    }

    if (cmd === 'help') {
        process.stdout.write(
            'StrudelAI Live DJ CLI (`npm run studio:live -- <command>` or `node tools/studio-hosted/live-cli.mjs <command>`)\n' +
            'Commands:\n' +
            '  doctor [url] [--base-url <url>]\n' +
            '  serve-remote [url] [--base-url <url>] [--port 3859]\n' +
            '  call --tool <name> [--args <json> | --args-file <path>]\n' +
            '  pair-request [--scopes read,draft,perform[,control]] [--performer-minutes 15] [--label <ide>] [--room <id>] [--wait-ms 25000]\n' +
            '  pair-wait --request-id <id> [--room <id>] [--wait-ms 25000]\n' +
            '  take-status\n' +
            '  wait-bar [--bar <n>] [--cue-id <id>] [--timeout-ms 25000]\n' +
            '  copilot-propose --track melody (--source <code> | --source-file <path>) [--request-id <id>]\n' +
            '  setlist-propose (--plan <json> | --plan-file <path> | --args <json> | --args-file <path>) [--request-id <id>]\n' +
            '  slot-fill --setlist-request-id <id> --slot-id <id> (--source <code> | --source-file <path>) [--request-id <id>]\n' +
            '  rehearse (--source <code> | --source-file <path> | --args-file <sections.json>) [--bar <n>] [--wait-ms 12000]\n' +
            '  macro <macroId> [--bar <n>] [--beat <1-8.75>] [--for-beats <n>]\n' +
            '  batch-perform (--args <moves.json> | --args-file <path>)\n' +
            '  perform (--args <json> | --args-file <path> | [--label <text>] [--bar <n>] [--beat <1-8.75>] [--for-beats <n>] [--macro <id>] [--source <code>] [--bpm <n>] [--bpm-bars <n>] [--rehearse|--anyway])\n' +
            '  take-control <start|stop|save_loop|go_back> [--bars <n>] [--tail-seconds <n>] [--bpm <n>] [--check-take]\n' +
            '  hud [--intended-move-note <text>] [--postponed-reason <text>] [--beat-phase 0..1]   (MCP v1.4 hosted_studio_hud)\n' +
            '  crate [--grant-id <id>] [--limit 1..32]   (MCP v1.4 hosted_crate_browse)\n' +
            '  preview --deck A|B --action load|play|cue|stop [--track-id <trk_…>] [--position-sec <n>] [--duration-ms <=8000] [--stem <id|all>] [--gain <0..1.5>]\n' +
            '  deck --action <load|play|pause|cue|beatmatch|eq|filter|loop|stem|transition|stop|key_lock|mode|fader> [--deck A|B] [--bar <n>] [--idempotency-key <key>] ...\n' +
            '  bundle --idempotency-key <key> --bar <n> (--args <json> | --args-file <path>)   (atomic Deck+Stem+Strudel group)\n' +
            '  cue-replace --request-id <queued cue> [--bar <n>] (--source <code> | --source-file <path> | --macro <id> | --args <json>) [--beat-phase 0..1]\n' +
            '  cue-cancel --request-id <queued cue> [--idempotency-key <key>] [--beat-phase 0..1]\n' +
            '  timeline --log <take-log.json> [--json]   (latency buckets in ms + bars; missing shown as missing, never 0)\n' +
            '  shutdown [--port 3859]\n',
        );
        return;
    }

    throw new Error(`Unknown studio:live command: ${cmd}`);
}

main().catch((err) => {
    process.stderr.write(`studio:live error: ${err?.message ?? String(err)}\n`);
    process.exit(1);
});

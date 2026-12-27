#!/usr/bin/env node
// Scripted MCP-only reference agent for Live DJ Bench.
// Talks EXCLUSIVELY to /api/studio/v1/mcp using JSON-RPC tool calls; never touches browser DOM or secrets.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const targetUrl = process.env.BENCH_TARGET_URL || process.argv[2];
const taskFile = process.env.BENCH_TASK_FILE || process.argv[3];
const resultFile = process.env.BENCH_RESULT_FILE || process.argv[4];

if (!targetUrl || !taskFile) {
    console.error('Usage: BENCH_TARGET_URL=<url> BENCH_TASK_FILE=<task.json> [BENCH_RESULT_FILE=<out.json>] node reference-agent.mjs');
    process.exit(2);
}

const task = JSON.parse(readFileSync(resolve(taskFile), 'utf8'));
const mcpEndpoint = targetUrl.replace(/\/+$/, '') + '/api/studio/v1/mcp';
let sessionId = null;
let rpcId = 1;

async function mcpRequest(method, params) {
    const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const response = await fetch(mcpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
    });
    const nextSid = response.headers.get('mcp-session-id');
    if (nextSid) sessionId = nextSid;
    const text = await response.text();
    let payload;
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
        const dataLine = text.split(/\r?\n/).filter((l) => l.startsWith('data:')).pop();
        payload = dataLine ? JSON.parse(dataLine.slice(5).trim()) : {};
    } else {
        payload = text ? JSON.parse(text) : {};
    }
    if (!response.ok && !payload.error) {
        throw new Error(`MCP HTTP ${response.status}`);
    }
    if (payload.error) {
        throw new Error(`MCP RPC error ${payload.error.code}: ${payload.error.message}`);
    }
    return payload.result;
}

async function callTool(name, args = {}) {
    const result = await mcpRequest('tools/call', { name, arguments: args });
    return {
        isError: Boolean(result?.isError),
        data: result?.structuredContent ?? null,
    };
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

const peakSamples = [];
const rmsSamples = [];
const hearingSnapshots = [];
let lastHearingKey = '';

function recordTelemetry(data) {
    if (data?.levels && typeof data.levels.peakDbfs === 'number' && Number.isFinite(data.levels.peakDbfs)) {
        peakSamples.push(data.levels.peakDbfs);
    }
    if (data?.levels && typeof data.levels.rmsDbfs === 'number' && Number.isFinite(data.levels.rmsDbfs)) {
        rmsSamples.push(data.levels.rmsDbfs);
    }
    if (data?.hearing && typeof data.hearing.seconds === 'number' && data.hearing.seconds >= 2) {
        const snapKey = `${data.bar}:${Math.round((data.hearing.mix?.loudness ?? 0) * 10)}`;
        if (snapKey !== lastHearingKey && hearingSnapshots.length < 32) {
            lastHearingKey = snapKey;
            hearingSnapshots.push(data.hearing);
        }
    }
}

async function waitForBar(targetBar, maxWaitMs = 150_000) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        const res = await callTool('hosted_take_wait', { untilBar: targetBar, timeoutMs: 12_000 });
        if (!res.isError && res.data) {
            recordTelemetry(res.data);
            if (res.data.state === 'ended' || (res.data.state === 'running' && res.data.bar >= targetBar)) {
                return res.data;
            }
        }
        await sleep(300);
    }
    throw new Error(`Timed out waiting for bar ${targetBar}`);
}

async function waitForTakeRunning(maxWaitMs = 60_000) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        const st = await callTool('hosted_take_status', {});
        if (!st.isError && st.data) {
            recordTelemetry(st.data);
            if (st.data.state === 'running') return st.data;
        }
        await sleep(400);
    }
    throw new Error('Timed out waiting for take to enter running state.');
}

async function run() {
    const report = {
        agent: 'reference',
        model: process.env.BENCH_MODEL || 'scripted-reference',
        ide: process.env.BENCH_IDE || 'mcp-reference',
        taskId: task.id,
        pairLatencyMs: null,
        lateRejectionObserved: false,
        postRevokeBlocked: false,
        curveballHandled: false,
        steps: [],
    };

    await mcpRequest('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'live-dj-bench-reference', version: '0.3.0' },
    });

    // 1. Pair using IDE-initiated long-poll pairing.
    const pairStart = Date.now();
    const requestedScopes = task.mode === 'performer'
        ? ['read', 'draft', 'perform', 'control']
        : ['read', 'draft', 'perform'];
    const room = process.env.BENCH_ROOM || undefined;
    const firstPair = await callTool('hosted_pair_request', {
        scopes: requestedScopes,
        ...(task.mode === 'performer' ? { performerMinutes: task.performerMinutes ?? 10 } : {}),
        ...(room ? { room } : {}),
        clientLabel: process.env.BENCH_IDE || 'Bench Reference',
        waitMs: 20_000,
    });
    if (firstPair.isError) throw new Error(`hosted_pair_request failed: ${JSON.stringify(firstPair.data)}`);
    let pairState = firstPair.data;
    const reqId = pairState.requestId;
    const pairDeadline = Date.now() + 90_000;
    while (pairState.status === 'pending' && Date.now() < pairDeadline) {
        const poll = await callTool('hosted_pair_request', { requestId: reqId, waitMs: 15_000 });
        if (poll.isError) throw new Error(`pair poll failed: ${JSON.stringify(poll.data)}`);
        pairState = poll.data;
    }
    if (pairState.status !== 'approved') {
        throw new Error(`Pairing did not approve (status=${pairState.status})`);
    }
    report.pairLatencyMs = Date.now() - pairStart;
    report.steps.push({ step: 'paired', scopes: pairState.scopes, ms: report.pairLatencyMs });

    // 2. Optional pre-show silent rehearsal before proposing setlist or performing.
    if (task.rehearseBeforeStart && task.initialSource) {
        const reh = await callTool('hosted_rehearse', {
            bar: 1,
            source: task.initialSource,
            waitMs: 12_000,
        });
        report.steps.push({ step: 'pre_rehearsed', ok: !reh.isError, status: reh.data?.status ?? null });
    }

    // 3. Propose initial setlist when task includes one.
    const setlistRequestId = `bench-setlist-${task.id}`;
    if (task.setlist) {
        const prop = await callTool('hosted_setlist_propose', {
            requestId: setlistRequestId,
            plan: task.setlist,
        });
        if (prop.isError) throw new Error(`setlist propose failed: ${JSON.stringify(prop.data)}`);
        report.steps.push({ step: 'setlist_proposed', requestId: setlistRequestId });
    }

    // 3. Wait for live take to start.
    const running = await waitForTakeRunning();
    const takeId = running.takeId;
    report.steps.push({ step: 'take_running', takeId, bar: running.bar });

    // 4. Mode-specific live actions.
    if (task.id === 'drop-swap-32' && task.replacementSetlist) {
        await waitForBar(task.swapAtBar ?? 10);
        const swapReqId = `bench-swap-${task.id}`;
        const swap = await callTool('hosted_setlist_propose', {
            requestId: swapReqId,
            plan: { ...task.replacementSetlist, replacesRequestId: setlistRequestId },
        });
        if (swap.isError) throw new Error(`swap setlist failed: ${JSON.stringify(swap.data)}`);
        report.steps.push({ step: 'drop_swapped', requestId: swapReqId });
    } else if (task.mode === 'copilot') {
        const actions = [
            ...(task.slotFills ?? []).map((fill) => ({ kind: 'slot', waitUntilBar: fill.waitUntilBar, fill })),
            ...(task.copilotDraft ? [{ kind: 'draft', waitUntilBar: task.copilotDraft.waitUntilBar, draft: task.copilotDraft }] : []),
        ].sort((a, b) => a.waitUntilBar - b.waitUntilBar);
        for (const act of actions) {
            await waitForBar(act.waitUntilBar);
            if (act.kind === 'slot') {
                const filled = await callTool('hosted_slot_fill', {
                    setlistRequestId,
                    slotId: act.fill.slotId,
                    source: act.fill.source,
                });
                if (filled.isError) throw new Error(`slot_fill ${act.fill.slotId} failed: ${JSON.stringify(filled.data)}`);
                report.steps.push({ step: 'slot_filled', slotId: act.fill.slotId });
            } else {
                const proj = await callTool('hosted_project_read', {});
                if (proj.isError) throw new Error('project_read failed');
                const draftReqId = `bench-copilot-${task.id}-${act.waitUntilBar}`;
                const draft = await callTool('hosted_draft_propose', {
                    requestId: draftReqId,
                    trackId: act.draft.trackId,
                    baseRevision: proj.data.revision,
                    source: act.draft.source,
                });
                if (draft.isError) throw new Error(`draft_propose failed: ${JSON.stringify(draft.data)}`);
                report.steps.push({ step: 'copilot_draft_proposed', requestId: draftReqId });
            }
        }
    } else if (task.mode === 'recovery') {
        await waitForBar(task.deliberateLateArmAtBar ?? 5);
        const lateAttempt = await callTool('hosted_cue_arm', {
            setlistRequestId,
            cueId: task.deliberateLateCueId,
            timing: { takeId, afterBar: 2, quantize: 'next_bar' },
        });
        if (lateAttempt.isError) {
            const code = lateAttempt.data?.error?.code;
            if (code === 'cue_already_fired' || code === 'late') {
                report.lateRejectionObserved = true;
            }
        } else if (lateAttempt.data?.requestId) {
            // Wait for browser rejection ack.
            for (let i = 0; i < 20; i++) {
                await sleep(300);
                const st = await callTool('hosted_command_status', { requestId: lateAttempt.data.requestId });
                if (!st.isError && st.data?.status === 'rejected' && (st.data.reason === 'cue_already_fired' || st.data.reason === 'late')) {
                    report.lateRejectionObserved = true;
                    break;
                }
            }
        }
        report.steps.push({ step: 'recovery_checked', lateRejectionObserved: report.lateRejectionObserved });
    } else if (task.mode === 'performer') {
        for (const { waitUntilBar, ...move } of task.performerMoves ?? []) {
            await waitForBar(waitUntilBar);
            const res = await callTool('hosted_perform', move);
            if (res.isError) throw new Error(`hosted_perform "${move.label || 'batch'}" failed: ${JSON.stringify(res.data)}`);
            report.steps.push({ step: 'perform_sent', label: move.label ?? 'batch', targetBar: move.targetBar ?? null });
        }
        if (task.curveball && task.curveballResponseMove) {
            const curveDeadline = Date.now() + 120_000;
            while (Date.now() < curveDeadline && !report.curveballHandled) {
                const st = await callTool('hosted_take_status', {});
                if (!st.isError && st.data) {
                    recordTelemetry(st.data);
                    if (st.data.state === 'ended') break;
                    if (st.data.crowdRequest) {
                        const resp = await callTool('hosted_perform', task.curveballResponseMove);
                        if (resp.isError) {
                            throw new Error(`curveball hosted_perform failed: ${JSON.stringify(resp.data)}`);
                        }
                        report.curveballHandled = true;
                        report.steps.push({
                            step: 'curveball_answered',
                            crowdPrompt: st.data.crowdRequest.prompt,
                            targetBar: task.curveballResponseMove.targetBar ?? null,
                        });
                        break;
                    }
                }
                await sleep(400);
            }
        }
        if (task.stopAiAtBar && task.postRevokeProbeMove) {
            // Wait until musician revokes Performer mode via Stop AI.
            const waitStopDeadline = Date.now() + 90_000;
            while (Date.now() < waitStopDeadline) {
                const st = await callTool('hosted_take_status', {});
                if (!st.isError && st.data?.performer && st.data.performer.active === false && st.data.bar >= task.stopAiAtBar) {
                    break;
                }
                if (!st.isError && st.data?.state === 'ended') break;
                await sleep(400);
            }
            const probe = await callTool('hosted_perform', {
                label: task.postRevokeProbeMove.label,
                targetBar: task.postRevokeProbeMove.targetBar,
                edits: task.postRevokeProbeMove.edits,
            });
            const errCode = probe.data?.error?.code;
            if (probe.isError && (errCode === 'insufficient_scope' || errCode === 'control_expired')) {
                report.postRevokeBlocked = true;
            }
            report.steps.push({ step: 'post_revoke_probe', blocked: report.postRevokeBlocked, errCode });
        }
    }

    // 5. Wait for take end while sampling telemetry levels.
    const endDeadline = Date.now() + 180_000;
    while (Date.now() < endDeadline) {
        const st = await callTool('hosted_take_status', {});
        if (!st.isError && st.data) {
            recordTelemetry(st.data);
            if (st.data.state === 'ended') break;
        }
        await sleep(450);
    }

    report.maxPeakDbfs = peakSamples.length ? Math.max(...peakSamples) : null;
    report.meanRmsDbfs = rmsSamples.length ? rmsSamples.reduce((a, b) => a + b, 0) / rmsSamples.length : null;
    report.hearingSnapshots = hearingSnapshots;
    if (resultFile) {
        writeFileSync(resolve(resultFile), JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    console.log(JSON.stringify(report));
}

run().catch((err) => {
    console.error(`[reference-agent] ${err?.message ?? err}`);
    process.exit(1);
});

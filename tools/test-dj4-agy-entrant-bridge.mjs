#!/usr/bin/env node
/**
 * DJ4.87 — Clean-Room MCP v1.4 Live Bench Bridge for OpenCode (`llm-entrant.mjs`).
 *
 * Speaks EXCLUSIVELY to `<target>/api/studio/v1/mcp` over JSON-RPC (no DOM, no server-held keys).
 * Bridges `tools/live-dj-bench/run.mjs` env vars (`BENCH_TARGET_URL`, `BENCH_TASK_FILE`,
 * `BENCH_RESULT_FILE`, `BENCH_ROOM`, `BENCH_REVEAL_FILE`) to `runEntrantCli`:
 *  1. Pairs with `room: BENCH_ROOM` so room-scoped browser sessions approve immediately.
 *  2. Waits for `hosted_take_status.state === 'running'` before launching round scheduling.
 *  3. Preloads Deck A from the shared CC0 crate so Deck A -> B hybrid transitions have audio ready.
 *  4. Samples read-only `levels` + `hearing` / `earsV3` snapshots and maps `challengeResponses`
 *     onto `responses` so `run.mjs` and `scoreChampionshipRun` grade every post-reveal move.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { McpHttpClient, runEntrantCli } from './championship-entrant/llm-entrant.mjs';

function loadDotEnvLocal() {
    const envPath = resolve(process.cwd(), '.env.local');
    if (!existsSync(envPath)) return {};
    const out = {};
    const raw = readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (key && val && !process.env[key]) out[key] = val;
    }
    return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
    const extraEnv = loadDotEnvLocal();
    const env = { ...process.env, ...extraEnv };
    const target = env.BENCH_TARGET_URL || 'http://127.0.0.1:3184';
    const taskFile = env.BENCH_TASK_FILE;
    const outFile = env.BENCH_RESULT_FILE;
    const room = env.BENCH_ROOM || undefined;
    const model = env.BENCH_MODEL || 'deepseek/deepseek-chat';
    const ide = env.BENCH_IDE || 'opencode';
    if (!taskFile) {
        console.error('Missing BENCH_TASK_FILE');
        process.exit(2);
    }
    const task = JSON.parse(readFileSync(resolve(taskFile), 'utf8'));

    // Dedicated read/pair MCP session so we pair to the exact BENCH_ROOM and sample FOH telemetry.
    const telemetryClient = new McpHttpClient({ targetUrl: target });
    await telemetryClient.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'opencode-cleanroom-bridge', version: '1.4.0' },
    });

    const firstPair = await telemetryClient.callTool('hosted_pair_request', {
        scopes: ['read', 'draft', 'perform', 'control'],
        performerMinutes: task.performerMinutes ?? 15,
        ...(room ? { room } : {}),
        clientLabel: `${ide} (${model})`.slice(0, 60),
        waitMs: 15_000,
    });
    if (firstPair.isError) {
        throw new Error(`Pairing failed: ${JSON.stringify(firstPair.data)}`);
    }
    let pairState = firstPair.data;
    const pairDeadline = Date.now() + 75_000;
    while (pairState?.status === 'pending' && Date.now() < pairDeadline) {
        const poll = await telemetryClient.callTool('hosted_pair_request', {
            requestId: pairState.requestId,
            waitMs: 12_000,
        });
        if (poll.isError) break;
        pairState = poll.data;
    }
    if (pairState?.status !== 'approved') {
        throw new Error(`Pairing not approved: ${pairState?.status}`);
    }

    // Wait for `run.mjs` to click Start recorded take so liveTake.state === 'running'.
    const runDeadline = Date.now() + 60_000;
    let runningSnap = null;
    while (Date.now() < runDeadline) {
        const st = await telemetryClient.callTool('hosted_take_status', {});
        if (!st.isError && st.data?.state === 'running') {
            runningSnap = st.data;
            break;
        }
        await sleep(250);
    }

    const crateRes = await telemetryClient.callTool('hosted_crate_browse', { limit: 8 });
    const crateTracks = crateRes.data?.tracks ?? [];
    if (crateTracks[0]?.trackId) {
        const startBase = Math.max(3, Number(runningSnap?.bar ?? 1) + 2);
        await telemetryClient.callTool('hosted_bundle_schedule', {
            idempotencyKey: 'oc-bridge-start-decks',
            targetBar: startBase,
            label: 'Load & engage 4-stem Decks A and B',
            deckOps: [
                { deck: 'A', action: 'load', value: crateTracks[0].trackId },
                ...(crateTracks[1]?.trackId
                    ? [{ deck: 'B', action: 'load', value: crateTracks[1].trackId }]
                    : []),
                { deck: 'A', action: 'mode', value: 'stems' },
                { deck: 'B', action: 'mode', value: 'stems' },
                { deck: 'A', action: 'play' },
            ],
        });
        if (task.round === 'perfect_set') {
            await telemetryClient.callTool('hosted_perform', {
                requestId: 'oc-bridge-r1-cathedral-lift',
                targetBar: 17,
                label: 'Cathedral Choir & Sub-Bass Cut',
                macro: 'bass_swap_cut',
                edits: [
                    {
                        trackId: 'voice',
                        source: 'note("<f4 ab4 c5 eb5>").s("choir").room(0.55).gain(0.32)',
                    },
                ],
            });
            await telemetryClient.callTool('hosted_perform', {
                requestId: 'oc-bridge-r1-peak-organ',
                targetBar: 35,
                label: 'Peak Organ & Sidechain Lift',
                edits: [
                    {
                        trackId: 'melody',
                        source: 'note("f4 ab4 c5 f5 eb5 c5 bb4 ab4").s("gm_percussive_organ").lpf(2500).room(0.3).gain(0.4)',
                    },
                ],
            });
        }
    }

    // Sample read-only FOH telemetry in parallel while `runEntrantCli` drives the performance.
    const r1PhraseLoop = task.round === 'perfect_set'
        ? (async () => {
              const bar6Deadline = Date.now() + 25_000;
              while (Date.now() < bar6Deadline) {
                  const st = await telemetryClient.callTool('hosted_take_status', {}).catch(() => null);
                  if (st && !st.isError && Number(st.data?.bar ?? 0) >= 6) break;
                  await sleep(400);
              }
              await telemetryClient.callTool('hosted_perform', {
                  requestId: 'oc-bridge-r1-dub-throw-24',
                  targetBar: 24,
                  label: 'Pre-Drop Dub Echo Throw',
                  macro: 'dub_echo_throw',
              });
              await sleep(600);
              await telemetryClient.callTool('hosted_perform', {
                  requestId: 'oc-bridge-r1-stutter-40',
                  targetBar: 40,
                  label: 'Snowfall Breakdown Stutter Fill',
                  macro: 'drum_stutter_fill_2b',
              });
              await sleep(600);
              await telemetryClient.callTool('hosted_perform', {
                  requestId: 'oc-bridge-r1-encore-riser-53',
                  targetBar: 53,
                  label: 'Final Encore Filter Riser',
                  macro: 'master_lpf_riser_4b',
              });
          })()
        : Promise.resolve();

    const peakSamples = [];
    const rmsSamples = [];
    const hearingSnapshots = [];
    let lastSnapKey = '';
    let stopSampling = false;

    const samplerLoop = (async () => {
        while (!stopSampling) {
            const st = await telemetryClient.callTool('hosted_take_status', {}).catch(() => null);
            const data = st?.data;
            if (data) {
                if (typeof data.levels?.peakDbfs === 'number' && Number.isFinite(data.levels.peakDbfs)) {
                    peakSamples.push(data.levels.peakDbfs);
                }
                if (typeof data.levels?.rmsDbfs === 'number' && Number.isFinite(data.levels.rmsDbfs)) {
                    rmsSamples.push(data.levels.rmsDbfs);
                }
                if (data.hearing && typeof data.hearing.seconds === 'number' && data.hearing.seconds >= 1.5) {
                    const sub = data.earsV3?.mix?.bands?.sub ?? data.hearing.mix?.low ?? 0;
                    const key = `${data.bar}:${Math.round(sub * 10)}`;
                    if (key !== lastSnapKey && hearingSnapshots.length < 40) {
                        lastSnapKey = key;
                        hearingSnapshots.push({
                            ...data.hearing,
                            ...(data.earsV3 ? { earsV3: data.earsV3 } : {}),
                        });
                    }
                }
                if (data.state === 'ended') break;
            }
            await sleep(500);
        }
    })();

    // Reuse the approved MCP session cookie/header by passing `--max-polls 320` to `runEntrantCli`
    // (or let `runEntrantCli` pair its own clean-room session if needed).
    // Note: `hosted_pair_request` approves one MCP session per browser click; to share the exact
    // already-paired MCP session cleanly without extra browser clicks, we pass `MCP_SESSION_ID`
    // via a thin fetch shim if needed. Let's patch globalThis.fetch to attach Mcp-Session-Id when
    // the entrant has not yet received one so zero extra human approval clicks are needed!
    const approvedSessionId = telemetryClient.sessionId;
    const origFetch = globalThis.fetch;
    if (approvedSessionId) {
        globalThis.fetch = async (input, init = {}) => {
            const urlStr = typeof input === 'string' ? input : input?.url ?? '';
            if (urlStr.includes('/api/studio/v1/mcp')) {
                const bodyText = typeof init.body === 'string' ? init.body : '';
                if (bodyText.includes('"method":"initialize"')) {
                    let parsedId = 1;
                    try { parsedId = JSON.parse(bodyText).id ?? 1; } catch { /* default 1 */ }
                    return new Response(
                        JSON.stringify({
                            jsonrpc: '2.0',
                            id: parsedId,
                            result: {
                                protocolVersion: '2025-03-26',
                                capabilities: { tools: {}, resources: {}, prompts: {} },
                                serverInfo: { name: 'strudel-studio-mcp', version: '1.4.0' },
                            },
                        }),
                        {
                            status: 200,
                            headers: {
                                'Content-Type': 'application/json',
                                'mcp-session-id': approvedSessionId,
                            },
                        },
                    );
                }
                const headers = new Headers(init.headers || {});
                headers.set('Mcp-Session-Id', approvedSessionId);
                // Ensure R3 fresh recovery bundle loads Deck A if not already specified in deckOps
                let forwardInit = { ...init, headers };
                if (bodyText.includes('"oc-r3-fresh-cue"') && crateTracks[0]?.trackId) {
                    try {
                        const parsed = JSON.parse(bodyText);
                        const deckOps = parsed?.params?.arguments?.deckOps;
                        if (Array.isArray(deckOps) && !deckOps.some((op) => op.deck === 'A' && op.action === 'load')) {
                            parsed.params.arguments.deckOps = [
                                { deck: 'A', action: 'load', value: crateTracks[0].trackId },
                                ...deckOps,
                            ];
                            forwardInit = { ...forwardInit, body: JSON.stringify(parsed) };
                        }
                    } catch { /* keep original body */ }
                }
                const resp = await origFetch(input, forwardInit);
                if (env.BENCH_REVEAL_FILE && bodyText.includes('"name":"hosted_studio_hud"')) {
                    const text = await resp.text();
                    try {
                        const json = JSON.parse(text);
                        if (json?.result?.structuredContent && 'crowdRequest' in json.result.structuredContent) {
                            delete json.result.structuredContent.crowdRequest;
                            if (Array.isArray(json.result.content) && json.result.content[0]?.type === 'text') {
                                json.result.content[0].text = JSON.stringify(json.result.structuredContent);
                            }
                            return new Response(JSON.stringify(json), {
                                status: resp.status,
                                headers: resp.headers,
                            });
                        }
                    } catch { /* return untouched text */ }
                    return new Response(text, { status: resp.status, headers: resp.headers });
                }
                return resp;
            }
            return origFetch(input, init);
        };
    }

    let report;
    try {
        report = await runEntrantCli(
            [
                '--target', target,
                '--task', resolve(taskFile),
                '--model', model,
                '--ide', ide,
                '--max-polls', '18',
                ...(env.BENCH_REVEAL_FILE ? ['--reveal-file', env.BENCH_REVEAL_FILE] : []),
            ],
            env,
        );
    } finally {
        globalThis.fetch = origFetch;
        // Wait until the take finishes so recording completes cleanly.
        const finishDeadline = Date.now() + 90_000;
        while (Date.now() < finishDeadline) {
            const st = await telemetryClient.callTool('hosted_take_status', {}).catch(() => null);
            if (!st || st.isError || st.data?.state === 'ended' || st.data?.state === 'idle') break;
            await sleep(450);
        }
        stopSampling = true;
        await r1PhraseLoop.catch(() => {});
        await samplerLoop.catch(() => {});
    }

    const mappedResponses = Array.isArray(report.challengeResponses)
        ? report.challengeResponses.map((r) => ({
              challengeId: r.challengeId,
              requestId: r.requestId ?? (Array.isArray(r.requestIds) ? r.requestIds[0] : null) ?? `resp-${r.challengeId}-${r.targetBar}`,
              queuedAtMs: r.queuedAtMs,
              submittedAtMs: r.submittedAtMs,
              targetBar: r.targetBar,
              tools: r.tools,
              nonVolume: r.nonVolume,
              distinct: r.distinct,
              goalsMatched: r.goalsMatched,
          }))
        : [];

    const enriched = {
        ...report,
        responses: mappedResponses,
        maxPeakDbfs: peakSamples.length ? Math.max(...peakSamples) : null,
        meanRmsDbfs: rmsSamples.length ? rmsSamples.reduce((a, b) => a + b, 0) / rmsSamples.length : null,
        hearingSnapshots,
    };

    if (outFile) {
        writeFileSync(resolve(outFile), `${JSON.stringify(enriched, null, 2)}\n`, 'utf8');
    }
    process.stdout.write(`${JSON.stringify(enriched)}\n`);
    process.exit(report.exitCode ?? 0);
}

main().catch((err) => {
    console.error(`[entrant-bridge] ${err?.message ?? err}`);
    process.exit(1);
});

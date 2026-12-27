/* eslint-disable @typescript-eslint/no-explicit-any -- JSON-RPC/route/fixture results are intentionally dynamic in this integration harness. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
    createHostedPairingNextRoute,
    FileHostedPairingStore,
    FixedWindowRateLimiter,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    STUDIO_HOSTED_API_PREFIX,
    type HostedStartPairingResult,
} from './src/lib/studio/hosted';
import { HOSTED_MCP_TOOLS } from './src/lib/studio/hosted/mcp';
import {
    computeCueSchedulingCutoff,
    computeStudioHudLeadTime,
    hostedBundleScheduleArgsSchema,
    hostedCrateBrowseArgsSchema,
    hostedCueCancelArgsSchema,
    hostedCuePreviewArgsSchema,
    hostedCueReplaceArgsSchema,
    hostedDeckPerformArgsSchema,
    hostedStudioHudArgsSchema,
} from './src/lib/studio/hostedLanes';
import {
    CLIENT_CONTRACT_VERSION,
    CUE_SCHEDULING_CUTOFF_MS,
    SEGMENTED_LATENCY_FIELDS,
    V14_CLIENT_TOOLS,
    V14_CONTRACT_EXAMPLES,
    V14_TOOL_NAMES,
    clientContractSummary,
    validateClientContractVersion,
    validateV14ToolArgs,
} from './tools/studio-hosted/contract.mjs';
import { createCrateShareGrant, revokeCrateGrant } from './src/lib/dj/crateManifest';
import { checkCodeScore } from './src/lib/studio/codeMixerRouting';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { PerformanceTimeline } from './src/lib/studio/performanceTimeline';
import { compareScorecards } from './tools/live-dj-bench/compare-runs.mjs';
import { renderScorecardMarkdown, scoreBenchRun } from './tools/live-dj-bench/score.mjs';
import * as champ from './tools/live-dj-bench/championship.mjs';
import { rankChampionship, renderRankingMarkdown } from './tools/live-dj-bench/championship-rank.mjs';
import {
    assertPackAnonymized,
    buildBlindPack,
    collectRuns,
    deriveBlindId,
    measureLufs,
    normalizeToLufs,
    shuffleDeterministic,
} from './tools/live-dj-bench/blind-pack.mjs';
import { auditEvidence, recomputeAllCues } from './tools/live-dj-bench/recompute-audit.mjs';
import * as runHelpers from './tools/live-dj-bench/run.mjs';
const {
    championshipOrderPlan,
    prepareChampionshipWorkspace,
    resolveChampionshipExtras,
    writeRevealFile,
} = runHelpers as any;

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const REPO_ROOT = process.cwd();
const RATE_SECRET = 'test-only-ds-w2-rate-key-secret-0123456789';
const champAny = champ as any;
const scoreBenchRunAny = scoreBenchRun as any;
const gradeChallengeResponseAny = champAny.gradeChallengeResponse as any;
const collectRunsAny = collectRuns as any;
const buildBlindPackAny = buildBlindPack as any;
const deriveBlindIdAny = deriveBlindId as any;
const shuffleDeterministicAny = shuffleDeterministic as any;
const assertPackAnonymizedAny = assertPackAnonymized as any;
const measureLufsAny = measureLufs as any;
const normalizeToLufsAny = normalizeToLufs as any;
const rankChampionshipAny = rankChampionship as any;
const renderRankingMarkdownAny = renderRankingMarkdown as any;
const auditEvidenceAny = auditEvidence as any;
const recomputeAllCuesAny = recomputeAllCues as any;
const BASE_TRACKS = {
    drums: 's("bd*4")',
    bass: 'note("d2 f2 a2 d2").s("triangle")',
    melody: 'note("d4 f4 a4 d5").s("sine")',
    voice: '',
    fx: '',
};

// ── Hosted test harness ──────────────────────────────────────────────────────────────────────

function freePort(): Promise<number> {
    return new Promise((resolvePort, reject) => {
        const server = createNetServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            server.close(() => resolvePort(port));
        });
    });
}

function baseTakeStatus(overrides: Record<string, unknown> = {}) {
    return {
        takeId: 'take-ds-w2',
        state: 'running',
        bar: 5,
        endBar: 64,
        bpm: 120,
        phrase: 1,
        beatInBar: 3,
        section: 'Intro',
        recording: true,
        elapsedSeconds: 10.5,
        nextCues: [],
        ledgerTail: [],
        levels: { peakDbfs: -5, rmsDbfs: -14 },
        ...overrides,
    };
}

function crateFixture() {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'bench', 'live-dj', 'crates', 'season1-cc0', 'crate.json'), 'utf8'));
}

function activeGrant(crateRaw: any, overrides: Record<string, unknown> = {}) {
    return {
        ...createCrateShareGrant({
            grantId: 'grant-ds-w2',
            crateId: crateRaw.crateId,
            grantedBy: 'DS-W2 musician',
            trackIds: crateRaw.tracks.map((t: any) => t.trackId),
            issuedAt: '2026-12-27T00:00:00Z',
            expiresAt: '2027-12-31T00:00:00Z',
        }),
        ...overrides,
    };
}

async function makeHostedHarness() {
    const dir = mkdtempSync(join(tmpdir(), 'strudel-ds-w2-'));
    const filePath = join(dir, 'store.json');
    let now = 5_000_000;
    let origin = 'http://127.0.0.1:0';
    const route = createHostedPairingNextRoute({
        getEnv: () => ({
            NODE_ENV: 'test',
            [HOSTED_PAIRING_ENABLED_ENV]: '1',
            [HOSTED_PAIRING_ORIGINS_ENV]: origin,
            [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: RATE_SECRET,
        }),
        createDurableStore: () => new FileHostedPairingStore({ filePath }),
        createRateLimiter: () =>
            new FixedWindowRateLimiter({
                windowMs: 60_000,
                limits: {
                    agent_command: 500,
                    agent_command_status: 2000,
                    agent_read: 2000,
                    agent_status: 2000,
                    agent_draft: 1000,
                    owner_sync: 1000,
                    owner_revoke: 100,
                    pair_start: 100,
                    pair_redeem: 100,
                    mcp_initialize: 300,
                    mcp_request: 3000,
                },
            }),
        now: () => now,
    });
    const server: Server = createHttpServer(async (req, res) => {
        try {
            const url = `${origin}${req.url}`;
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
                if (Array.isArray(value)) headers.set(key, value.join(', '));
                else if (value !== undefined) headers.set(key, value);
            }
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(Buffer.from(chunk));
            const bodyBuffer = Buffer.concat(chunks);
            const request = new Request(url, {
                method: req.method,
                headers,
                ...(bodyBuffer.length > 0 && req.method !== 'GET' && req.method !== 'HEAD' ? { body: bodyBuffer } : {}),
            });
            const response = await route.handleRequest(request);
            res.statusCode = response.status;
            response.headers.forEach((value, key) => {
                if (key.toLowerCase() !== 'set-cookie') res.setHeader(key, value);
            });
            const outBuffer = Buffer.from(await response.arrayBuffer());
            res.end(outBuffer);
        } catch (error: any) {
            res.statusCode = 500;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: { code: 'harness_error', message: error?.message ?? String(error) } }));
        }
    });
    await new Promise<void>((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    origin = `http://127.0.0.1:${port}`;

    const api = {
        origin,
        dir,
        getNow: () => now,
        bumpNow: (ms: number) => {
            now += ms;
        },
        async startOwner(options: { scopes?: string[]; takeStatus?: Record<string, unknown>; projectId?: string; tracks?: Record<string, string> } = {}) {
            const scopes = options.scopes ?? ['read', 'draft', 'perform', 'control'];
            const takeStatus = options.takeStatus ?? baseTakeStatus();
            const res = await fetch(`${origin}${PREFIX}/pair/start`, {
                method: 'POST',
                headers: { Origin: origin, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    projectId: options.projectId ?? 'ds-w2-room',
                    scopes,
                    snapshot: { revision: 3, tracks: options.tracks ?? BASE_TRACKS, takeStatus },
                }),
            });
            const json: any = await res.json();
            assert.equal(res.status, 200, `pair/start failed: ${JSON.stringify(json)}`);
            return json.result as HostedStartPairingResult;
        },
        async sync(owner: HostedStartPairingResult, body: Record<string, unknown>) {
            const res = await fetch(`${origin}${PREFIX}/owner/${owner.sessionId}/sync`, {
                method: 'POST',
                headers: { Origin: origin, Authorization: `Bearer ${owner.ownerToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const json: any = await res.json();
            assert.equal(res.status, 200, `owner sync failed: ${JSON.stringify(json)}`);
            return json.result;
        },
        async syncSnapshot(owner: HostedStartPairingResult, takeStatus: Record<string, unknown>, extra: Record<string, unknown> = {}) {
            return api.sync(owner, { snapshot: { revision: 3, tracks: BASE_TRACKS, takeStatus }, ...extra });
        },
        async connectHttp(name = 'ds-w2-http') {
            const transport = new StreamableHTTPClientTransport(new URL(`${origin}${PREFIX}/mcp`));
            const client = new Client({ name, version: '1.0.0' });
            await client.connect(transport);
            return { client, transport };
        },
        async close() {
            // Close keep-alive sockets opened by MCP clients so the test process can exit promptly.
            server.closeAllConnections?.();
            await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
            rmSync(dir, { recursive: true, force: true });
        },
    };
    return api;
}

async function callOk(client: any, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const out = await client.callTool({ name, arguments: args });
    assert.equal(out.isError, false, `${name} failed: ${JSON.stringify(out.structuredContent ?? out.content)}`);
    return out.structuredContent;
}

async function callErrCode(client: any, name: string, args: Record<string, unknown> = {}): Promise<{ code: string; message: string }> {
    const out = await client.callTool({ name, arguments: args });
    assert.equal(out.isError, true, `${name} unexpectedly succeeded: ${JSON.stringify(out.structuredContent)}`);
    const structured = out.structuredContent as { error?: { code: string; message: string } } | undefined;
    assert.ok(structured?.error?.code, `missing structured error for ${name}: ${JSON.stringify(out.structuredContent)}`);
    return structured.error;
}

// ── Stdio MCP bridge helper (real `tools/studio-hosted/mcp-server.mjs --base-url`) ──────────

function startStdioBridge(baseUrl: string) {
    const proc = spawn(process.execPath, [join(REPO_ROOT, 'tools', 'studio-hosted', 'mcp-server.mjs'), '--base-url', baseUrl], {
        cwd: REPO_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buffer = '';
    let stderr = '';
    let nextId = 1;
    const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
    proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
    });
    proc.stdout.on('data', (chunk) => {
        buffer += chunk.toString();
        let index: number;
        while ((index = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            let message: any;
            try {
                message = JSON.parse(line);
            } catch {
                continue;
            }
            if (message.id !== undefined && pending.has(message.id)) {
                const entry = pending.get(message.id)!;
                pending.delete(message.id);
                if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
                else entry.resolve(message.result);
            }
        }
    });
    const request = (method: string, params: unknown) =>
        new Promise<any>((resolveRequest, rejectRequest) => {
            const id = nextId++;
            pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
            proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });
    const notify = (method: string, params: unknown) => {
        proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    };
    return {
        async initialize() {
            const result = await request('initialize', {
                protocolVersion: '2025-03-26',
                capabilities: {},
                clientInfo: { name: 'ds-w2-stdio', version: '1.0.0' },
            });
            notify('notifications/initialized', {});
            return result;
        },
        async callTool(name: string, args: Record<string, unknown> = {}) {
            const result = await request('tools/call', { name, arguments: args });
            return { isError: Boolean(result?.isError), structuredContent: result?.structuredContent, raw: result };
        },
        async listTools() {
            return await request('tools/list', {});
        },
        close() {
            try {
                proc.stdin.end();
            } catch {
                /* ignore */
            }
            try {
                proc.kill();
            } catch {
                /* ignore */
            }
        },
        stderr: () => stderr,
    };
}

function runNodeCli(args: string[], timeoutMs = 30_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolveRun, rejectRun) => {
        const proc = spawn(process.execPath, args, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
        });
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });
        const timer = setTimeout(() => {
            proc.kill();
            rejectRun(new Error(`CLI timed out: ${args.join(' ')}\nstdout: ${stdout}\nstderr: ${stderr}`));
        }, timeoutMs);
        proc.on('error', (error) => {
            clearTimeout(timer);
            rejectRun(error);
        });
        proc.on('exit', (code) => {
            clearTimeout(timer);
            resolveRun({ code, stdout, stderr });
        });
    });
}

async function waitForCliBridge(port: number): Promise<void> {
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/health`);
            if (res.ok) return;
        } catch {
            /* retry */
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`live-cli bridge on ${port} did not become ready.`);
}

// ── v1.4 pure helpers ────────────────────────────────────────────────────────────────────────

test('v1.4 catalog has 32 tools and cue cutoff math matches the 50 ms HUD rule (4/4@60 BPM .94 vs .95)', () => {
    const names = HOSTED_MCP_TOOLS.map((tool) => tool.name);
    assert.equal(names.length, 32);
    for (const name of [
        'hosted_studio_hud',
        'hosted_crate_browse',
        'hosted_cue_preview',
        'hosted_deck_perform',
        'hosted_bundle_schedule',
        'hosted_cue_replace',
        'hosted_cue_cancel',
    ]) {
        assert.ok(names.includes(name), `missing ${name}`);
    }
    assert.equal(new Set(names).size, names.length, 'tool names must be unique');

    // 60 BPM 4/4, current bar 5 beat 4, target bar 6: beat phase .94 leaves 60 ms, .95 leaves 50 ms.
    const barMs = computeStudioHudLeadTime({ bar: 5, beatInBar: 1, bpm: 60 }).barDurationMs;
    assert.equal(barMs, 4000);
    const safe = computeCueSchedulingCutoff({ currentBar: 5, beatInBar: 4, bpm: 60, targetBar: 6, beatPhase: 0.94 });
    const locked = computeCueSchedulingCutoff({ currentBar: 5, beatInBar: 4, bpm: 60, targetBar: 6, beatPhase: 0.95 });
    assert.equal(safe.remainingMs, 60);
    assert.equal(safe.withinCutoff, false);
    assert.equal(locked.remainingMs, 50);
    assert.equal(locked.withinCutoff, true);
    // A target bar already reached is always inside the cutoff window.
    const past = computeCueSchedulingCutoff({ currentBar: 5, beatInBar: 1, bpm: 60, targetBar: 5 });
    assert.equal(past.withinCutoff, true);
    assert.equal(past.remainingMs, 0);
    // 7/8 at 120 BPM: bar = 1750 ms; beat 3 starts at 1000 ms. Target bar 6 => 750 ms remaining.
    const seven = computeStudioHudLeadTime({ bar: 5, beatInBar: 3, meter: '7/8', bpm: 120 });
    assert.equal(seven.barDurationMs, 1750);
    assert.equal(seven.nextSafeBar, 6);
    const sevenCut = computeCueSchedulingCutoff({ currentBar: 5, beatInBar: 3, meter: '7/8', bpm: 120, targetBar: 6 });
    assert.equal(sevenCut.remainingMs, 750);
});

// ── v1.4 tools over the real hosted route ──────────────────────────────────────────────────────

test('v1.4 MCP tools over the real hosted route: HUD, crate browse, preview, deck perform, atomic bundle, cue cutoff and scope enforcement', async () => {
    const harness = await makeHostedHarness();
    try {
        const { client } = await harness.connectHttp('ds-w2-tools');
        try {
            const tools = (await client.listTools()).tools.map((tool) => tool.name);
            assert.equal(tools.length, 32);
            for (const name of ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_cue_preview', 'hosted_deck_perform', 'hosted_bundle_schedule', 'hosted_cue_replace', 'hosted_cue_cancel']) {
                assert.ok(tools.includes(name), `tools/list missing ${name}`);
            }

            // Unpaired calls fail with not_paired before touching any state.
            assert.equal((await callErrCode(client, 'hosted_crate_browse', {})).code, 'not_paired');

            const crateRaw = crateFixture();
            const trackIds: string[] = crateRaw.tracks.map((t: any) => t.trackId);
            const grant = activeGrant(crateRaw);
            const takeStatus = baseTakeStatus({
                performer: { active: true, clientLabel: 'DS-W2' },
                nextCues: [
                    { requestId: 'cue-1', label: 'Drop', targetBar: 8, kind: 'score', leadBars: 3 },
                    { requestId: 'cue-cancel-me', label: 'Cancel me', targetBar: 8, kind: 'score' },
                ],
                crateShare: { crate: crateRaw, grant },
            });
            const owner = await harness.startOwner({ takeStatus, projectId: 'ds-w2-tools' });
            const paired = await callOk(client, 'hosted_pair_redeem', { code: owner.code });
            assert.deepEqual(paired.scopes, ['read', 'draft', 'perform', 'control']);

            // hosted_help advertises the v1.4 additions exactly once.
            const help = await callOk(client, 'hosted_help', {});
            const helpNames: string[] = (help.tools ?? []).map((tool: any) => tool.name);
            assert.equal(helpNames.length, 32);
            for (const name of ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_cue_preview', 'hosted_deck_perform', 'hosted_bundle_schedule', 'hosted_cue_replace', 'hosted_cue_cancel']) {
                assert.equal(helpNames.filter((entry) => entry === name).length, 1, `hosted_help duplicate/missing ${name}`);
            }

            // ── HUD: meter-aware lead time, queued moves, controller and audio health ──────────
            const hud = await callOk(client, 'hosted_studio_hud', { intendedMoveNote: 'build the drop', postponedReason: 'wait for the bar', beatPhase: 0.5 });
            assert.equal(hud.protocolVersion, '1.4');
            assert.equal(hud.bar, 5);
            assert.equal(hud.beat, 3);
            assert.equal(hud.meter, '4/4');
            assert.equal(hud.bpm, 120);
            assert.equal(hud.nextSafeBar, 6);
            assert.equal(hud.leadTimeMs, 750); // beat 3, phase .5 at 120 BPM -> 2.5 of 4 quarters remain
            assert.equal(hud.leadTimeBars, 0.375);
            assert.equal(hud.leadTimeCutoffMs, 50);
            assert.equal(hud.queuedMoves.length, 2);
            assert.equal(hud.queuedMoves[0].requestId, 'cue-1');
            assert.equal(hud.queuedMoves[0].targetBar, 8);
            assert.equal(hud.queuedMoves[0].kind, 'code');
            assert.equal(hud.controller.state, 'ai_active');
            assert.equal(hud.performerTelemetry.intendedMoveNote, 'build the drop');
            assert.equal(hud.performerTelemetry.postponedReason, 'wait for the bar');
            assert.equal(hud.audioHealth.ceilingDbfs, -1);
            assert.equal(hud.audioHealth.source, 'derived');
            assert.equal(hud.codeTracks.drums.active, true);
            assert.equal(hud.codeTracks.voice.active, false);

            // ── Crate browse: opaque ids only, explicit grant, no paths/filenames ──────────────
            const crate = await callOk(client, 'hosted_crate_browse', {});
            assert.equal(crate.ok, true);
            assert.equal(crate.crateId, 'season1-cc0');
            assert.equal(crate.grantId, 'grant-ds-w2');
            assert.equal(crate.noLocalPaths, true);
            assert.equal(crate.tracks.length, 4);
            assert.equal(crate.totalTracks, 4);
            assert.deepEqual(crate.tracks.map((t: any) => t.trackId).sort(), [...trackIds].sort());
            const crateText = JSON.stringify(crate);
            for (const forbidden of ['audio/', 'bench/', 'crate.json', '.wav', 'C:\\\\', 'stems/']) {
                assert.equal(crateText.includes(forbidden), false, `crate browse leaked ${forbidden}`);
            }
            const limited = await callOk(client, 'hosted_crate_browse', { limit: 2 });
            assert.equal(limited.tracks.length, 2);
            assert.equal(limited.totalTracks, 4);
            assert.equal((await callErrCode(client, 'hosted_crate_browse', { grantId: 'other-grant' })).code, 'grant_not_found');

            // ── Cue preview: deterministic isolated prelisten descriptor, never the master ────
            const preview = await callOk(client, 'hosted_cue_preview', { deck: 'A', trackId: trackIds[0], action: 'play', positionSec: 1.2, durationMs: 1500, stem: 'vocals', gain: 0.8 });
            assert.equal(preview.isolated, true);
            assert.equal(preview.bus, 'prelisten');
            assert.equal(preview.masterBleed, false);
            assert.equal(preview.audibleInMaster, false);
            assert.equal(preview.status, 'accepted');
            assert.match(preview.previewId, /^prev_[0-9a-f]{16}$/);
            const previewAgain = await callOk(client, 'hosted_cue_preview', { deck: 'A', trackId: trackIds[0], action: 'play', positionSec: 1.2, durationMs: 1500, stem: 'vocals', gain: 0.8 });
            assert.equal(previewAgain.previewId, preview.previewId);
            assert.equal((await callErrCode(client, 'hosted_cue_preview', { deck: 'A', trackId: 'trk_0000000000000000', action: 'play' })).code, 'track_not_shared');
            // No master track was created by previewing.
            const afterPreviewHud = await callOk(client, 'hosted_studio_hud', {});
            assert.equal(afterPreviewHud.queuedMoves.length, 2);
            assert.equal(afterPreviewHud.controller.state, 'ai_active');

            // ── Deck perform: eq + transition + stem + stop, idempotent receipts ──────────────
            const deckEq = await callOk(client, 'hosted_deck_perform', { idempotencyKey: 'deck-eq-1', deck: 'A', action: 'eq', band: 'low', value: -0.2, targetBar: 8, label: 'EQ low' });
            assert.equal(deckEq.requestId, 'deck-eq-1');
            assert.equal(deckEq.status, 'pending');
            assert.equal(deckEq.targetBar, 8);
            assert.equal(deckEq.action, 'eq');
            assert.equal(deckEq.idempotencyKey, 'deck-eq-1');
            assert.ok(typeof deckEq.expiresAt === 'number');
            const deckEqReplay = await callOk(client, 'hosted_deck_perform', { idempotencyKey: 'deck-eq-1', deck: 'A', action: 'eq', band: 'low', value: -0.2, targetBar: 8, label: 'EQ low' });
            assert.equal(deckEqReplay.requestId, 'deck-eq-1');
            assert.equal(deckEqReplay.expiresAt, deckEq.expiresAt);
            assert.equal(deckEqReplay.status, 'pending');
            assert.equal((await callErrCode(client, 'hosted_deck_perform', { idempotencyKey: 'deck-eq-1', deck: 'A', action: 'eq', band: 'low', value: 0.5, targetBar: 8 })).code, 'request_conflict');
            // Invalid eq (missing band) and a non-transition bars value are rejected before storing.
            assert.equal((await callErrCode(client, 'hosted_deck_perform', { idempotencyKey: 'deck-bad-1', deck: 'A', action: 'eq', value: -0.2, targetBar: 8 })).code, 'invalid_input');
            assert.equal((await callErrCode(client, 'hosted_deck_perform', { idempotencyKey: 'deck-bad-2', deck: 'A', action: 'transition', bars: 5, style: 'filter_blend', targetBar: 8 })).code, 'invalid_input');
            const deckTransition = await callOk(client, 'hosted_deck_perform', { idempotencyKey: 'deck-transition-1', deck: 'B', action: 'transition', bars: 8, style: 'filter_blend', targetBar: 12 });
            assert.equal(deckTransition.targetBar, 12);
            const deckStem = await callOk(client, 'hosted_deck_perform', { idempotencyKey: 'deck-stem-1', deck: 'A', action: 'stem', stem: 'vocals', stemAction: 'mute', targetBar: 9 });
            assert.equal(deckStem.status, 'pending');
            const deckStop = await callOk(client, 'hosted_deck_perform', { idempotencyKey: 'deck-stop-1', action: 'stop', targetBar: 14 });
            assert.equal(deckStop.status, 'pending');
            // Default target bar uses the HUD's nextSafeBar when omitted.
            const deckDefaultBar = await callOk(client, 'hosted_deck_perform', { idempotencyKey: 'deck-play-1', deck: 'A', action: 'play' });
            assert.equal(deckDefaultBar.targetBar, 6);

            // Owner sync delivers all pending commands once; a second sync delivers nothing new.
            const snap = { ...baseTakeStatus({ performer: { active: true, clientLabel: 'DS-W2' }, nextCues: takeStatus.nextCues, crateShare: { crate: crateRaw, grant } }) };
            const sync1 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            const delivered = sync1.commands ?? [];
            const byId = new Map<string, any>(delivered.map((cmd: any) => [cmd.requestId, cmd]));
            assert.deepEqual([...byId.keys()].sort(), ['deck-eq-1', 'deck-play-1', 'deck-stem-1', 'deck-stop-1', 'deck-transition-1']);
            assert.deepEqual(byId.get('deck-eq-1').command.v14, { kind: 'bundle', deckOps: [{ deck: 'A', action: 'eq', band: 'low', value: -0.2 }] });
            assert.equal(byId.get('deck-eq-1').command.type, 'perform');
            assert.deepEqual(byId.get('deck-transition-1').command.v14, { kind: 'bundle', transition: { from: 'B', bars: 8, style: 'filter_blend' } });
            assert.deepEqual(byId.get('deck-stem-1').command.v14, { kind: 'bundle', stemOps: [{ deck: 'A', stem: 'vocals', action: 'mute' }] });
            assert.deepEqual(byId.get('deck-stop-1').command.v14, { kind: 'bundle', deckOps: [{ deck: 'A', action: 'stop' }, { deck: 'B', action: 'stop' }] });
            assert.equal(byId.get('deck-play-1').command.targetBar, 6);
            const sync2 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            // Delivery is at-least-once until the browser acknowledges: an unacked sync may repeat
            // the same requests, but never creates new ones or changes their IDs.
            assert.deepEqual((sync2.commands ?? []).map((cmd: any) => cmd.requestId).sort(), [...byId.keys()].sort());

            // Browser acks armed + applied for the deck ops; receipt reflects applied with actualBar.
            const ackSync = await harness.syncSnapshot(owner, snap, {
                maxCommands: 8,
                commandAcks: ['deck-eq-1', 'deck-transition-1', 'deck-stem-1', 'deck-stop-1', 'deck-play-1'].map((requestId) => ({ requestId, status: 'armed', targetBar: byId.get(requestId).command.targetBar })),
            });
            assert.ok((ackSync.commandAckResults ?? []).every((result: any) => result.accepted === true), JSON.stringify(ackSync.commandAckResults));
            const afterAckSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal((afterAckSync.commands ?? []).length, 0, 'acked commands must not be redelivered');
            const appliedSync = await harness.syncSnapshot(owner, snap, {
                commandUpdates: ['deck-eq-1', 'deck-transition-1', 'deck-stem-1', 'deck-stop-1', 'deck-play-1'].map((requestId) => ({ requestId, status: 'applied', actualBar: byId.get(requestId).command.targetBar })),
            });
            assert.ok((appliedSync.commandUpdateResults ?? []).every((result: any) => result.accepted === true), JSON.stringify(appliedSync.commandUpdateResults));
            const eqStatus = await callOk(client, 'hosted_command_status', { requestId: 'deck-eq-1' });
            assert.equal(eqStatus.status, 'applied');
            assert.equal(eqStatus.actualBar, 8);

            // ── Atomic bundle: one invalid item rejects everything; valid bundles are one command ──
            const beforeBadSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal((beforeBadSync.commands ?? []).length, 0);
            const badBundle = await callErrCode(client, 'hosted_bundle_schedule', {
                idempotencyKey: 'bundle-bad-1',
                targetBar: 13,
                deckOps: [{ deck: 'A', action: 'play' }, { deck: 'B', action: 'eq', band: 'bass', value: 0.3 }],
                codeEdits: [{ trackId: 'drums', source: 's("bd*4")' }],
            });
            assert.equal(badBundle.code, 'invalid_input');
            assert.equal((await callErrCode(client, 'hosted_command_status', { requestId: 'bundle-bad-1' })).code, 'request_not_found');
            const badMixer = await callErrCode(client, 'hosted_bundle_schedule', {
                idempotencyKey: 'bundle-bad-2',
                targetBar: 13,
                mixerOps: [{ trackId: 'master', control: 'volume', value: 9 }],
            });
            assert.equal(badMixer.code, 'invalid_input');
            const afterBadSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal((afterBadSync.commands ?? []).length, 0, 'an invalid bundle must store nothing');

            const validBundleArgs = {
                idempotencyKey: 'bundle-1',
                targetBar: 13,
                label: 'Drop bundle',
                deckOps: [{ deck: 'A', action: 'play' }, { deck: 'B', action: 'load', value: trackIds[1] }],
                stemOps: [{ deck: 'A', stem: 'vocals', action: 'mute' }],
                transition: { from: 'A', bars: 8, style: 'eq_bass_swap' },
                codeEdits: [{ trackId: 'melody', source: 'note("d4 f4 a4 d5").s("sine").gain(0.32)' }],
                mixerOps: [{ trackId: 'master', control: 'volume', value: 0.9 }],
            };
            const bundle = await callOk(client, 'hosted_bundle_schedule', validBundleArgs);
            assert.equal(bundle.requestId, 'bundle-1');
            assert.equal(bundle.status, 'pending');
            assert.equal(bundle.targetBar, 13);
            assert.equal(bundle.idempotencyKey, 'bundle-1');
            const bundleReplay = await callOk(client, 'hosted_bundle_schedule', validBundleArgs);
            assert.equal(bundleReplay.requestId, 'bundle-1');
            assert.equal(bundleReplay.expiresAt, bundle.expiresAt);
            assert.equal((await callErrCode(client, 'hosted_bundle_schedule', { ...validBundleArgs, targetBar: 14 })).code, 'request_conflict');
            const bundleSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            const bundleDelivered = (bundleSync.commands ?? []).filter((cmd: any) => cmd.requestId === 'bundle-1');
            assert.equal(bundleDelivered.length, 1, 'atomic bundle must be exactly one command');
            assert.equal(bundleDelivered[0].command.type, 'perform');
            assert.equal(bundleDelivered[0].command.targetBar, 13);
            assert.deepEqual(bundleDelivered[0].command.v14, {
                kind: 'bundle',
                deckOps: [{ deck: 'A', action: 'play' }, { deck: 'B', action: 'load', value: trackIds[1] }],
                stemOps: [{ deck: 'A', stem: 'vocals', action: 'mute' }],
                transition: { from: 'A', bars: 8, style: 'eq_bass_swap' },
                codeEdits: [{ trackId: 'melody', source: 'note("d4 f4 a4 d5").s("sine").gain(0.32)' }],
                mixerOps: [{ trackId: 'master', control: 'volume', value: 0.9 }],
            });

            // ── Cue replace/cancel around the 50 ms cutoff (4/4 @ 60 BPM, bar 5 beat 4 -> target bar 6)
            const cutoffTake = baseTakeStatus({
                bar: 5,
                beatInBar: 4,
                bpm: 60,
                nextCues: [
                    { requestId: 'cue-live', label: 'Live cue', targetBar: 6, kind: 'score' },
                    { requestId: 'cue-cancel-me', label: 'Cancel cue', targetBar: 6, kind: 'score' },
                ],
            });
            // Browser sync to publish the new cue list.
            await harness.syncSnapshot(owner, cutoffTake);
            // beatPhase .95 => 50 ms => inside cutoff: refuse and leave the original cue untouched.
            const lockedReplace = await callErrCode(client, 'hosted_cue_replace', { requestId: 'cue-live', idempotencyKey: 'replace-locked', source: 's("bd*4")', beatPhase: 0.95 });
            assert.equal(lockedReplace.code, 'cue_locked');
            assert.equal((await callErrCode(client, 'hosted_command_status', { requestId: 'replace-locked' })).code, 'request_not_found');
            const lockedCancel = await callErrCode(client, 'hosted_cue_cancel', { requestId: 'cue-cancel-me', idempotencyKey: 'cancel-locked', beatPhase: 0.95 });
            assert.equal(lockedCancel.code, 'cue_locked');
            assert.equal((await callErrCode(client, 'hosted_command_status', { requestId: 'cancel-locked' })).code, 'request_not_found');
            // The locked attempts scheduled nothing.
            const lockedSync = await harness.syncSnapshot(owner, cutoffTake, { maxCommands: 8 });
            assert.equal(
                (lockedSync.commands ?? []).some((cmd: any) => ['replace-locked', 'cancel-locked'].includes(cmd.requestId)),
                false,
                'refused cue controls must not schedule anything',
            );
            // cue_not_found for an unknown cue.
            assert.equal((await callErrCode(client, 'hosted_cue_replace', { requestId: 'cue-missing', source: 's("bd*4")' })).code, 'cue_not_found');
            assert.equal((await callErrCode(client, 'hosted_cue_cancel', { requestId: 'cue-missing' })).code, 'cue_not_found');

            // beatPhase .94 => 60 ms => allowed. Replace becomes a v14 cue_control perform command.
            const replace = await callOk(client, 'hosted_cue_replace', {
                requestId: 'cue-live',
                idempotencyKey: 'replace-1',
                targetBar: 6,
                label: 'Replacement drop',
                source: 's("bd*4, ~ cp ~ cp")',
                beatPhase: 0.94,
            });
            assert.equal(replace.requestId, 'replace-1');
            assert.equal(replace.status, 'pending');
            assert.equal(replace.replacedRequestId, 'cue-live');
            assert.equal(replace.targetBar, 6);
            assert.equal(replace.leadTimeMs, 60);
            const replaceReplay = await callOk(client, 'hosted_cue_replace', {
                requestId: 'cue-live',
                idempotencyKey: 'replace-1',
                targetBar: 6,
                label: 'Replacement drop',
                source: 's("bd*4, ~ cp ~ cp")',
                beatPhase: 0.94,
            });
            assert.equal(replaceReplay.expiresAt, replace.expiresAt);
            assert.equal(replaceReplay.replay, true);

            const cancel = await callOk(client, 'hosted_cue_cancel', { requestId: 'cue-cancel-me', idempotencyKey: 'cancel-1', beatPhase: 0.94 });
            assert.equal(cancel.requestId, 'cancel-1');
            assert.equal(cancel.status, 'pending');
            assert.equal(cancel.cancelledRequestId, 'cue-cancel-me');
            assert.equal(cancel.targetBar, 6);

            const cueSync = await harness.syncSnapshot(owner, cutoffTake, { maxCommands: 8 });
            const cueCommands = new Map<string, any>((cueSync.commands ?? []).map((cmd: any) => [cmd.requestId, cmd]));
            assert.equal(cueCommands.get('replace-1').command.type, 'perform');
            assert.equal(cueCommands.get('replace-1').command.targetBar, 6);
            assert.deepEqual(cueCommands.get('replace-1').command.v14, {
                kind: 'cue_control',
                action: 'replace',
                targetRequestId: 'cue-live',
                source: 's("bd*4, ~ cp ~ cp")',
            });
            assert.equal(cueCommands.get('cancel-1').command.type, 'cue');
            assert.equal(cueCommands.get('cancel-1').command.action, 'cancel');
            assert.equal(cueCommands.get('cancel-1').command.cueId, 'cue-cancel-me');

            // The browser removes the queued cues after applying; replay with the same key still returns the receipt.
            await harness.syncSnapshot(owner, { ...cutoffTake, nextCues: [] });
            const cancelReplayAfterRemoval = await callOk(client, 'hosted_cue_cancel', { requestId: 'cue-cancel-me', idempotencyKey: 'cancel-1', beatPhase: 0.94 });
            assert.equal(cancelReplayAfterRemoval.expiresAt, cancel.expiresAt);
            assert.equal(cancelReplayAfterRemoval.replay, true);
            const replaceReplayAfterRemoval = await callOk(client, 'hosted_cue_replace', {
                requestId: 'cue-live',
                idempotencyKey: 'replace-1',
                targetBar: 6,
                label: 'Replacement drop',
                source: 's("bd*4, ~ cp ~ cp")',
                beatPhase: 0.94,
            });
            assert.equal(replaceReplayAfterRemoval.replay, true);

            // ── Crate grant lifecycle via take status updates: revoked / expired / unshared ────
            const revokedStatus = baseTakeStatus({ crateShare: { crate: crateRaw, grant: revokeCrateGrant(grant, '2026-12-27T02:00:00Z') } });
            await harness.syncSnapshot(owner, revokedStatus);
            assert.equal((await callErrCode(client, 'hosted_crate_browse', {})).code, 'grant_revoked');
            const expiredGrant = activeGrant(crateRaw, { grantId: 'grant-expired', issuedAt: '2020-01-01T00:00:00Z', expiresAt: '2020-01-02T00:00:00Z' });
            await harness.syncSnapshot(owner, baseTakeStatus({ crateShare: { crate: crateRaw, grant: expiredGrant } }));
            assert.equal((await callErrCode(client, 'hosted_crate_browse', {})).code, 'grant_expired');
            await harness.syncSnapshot(owner, baseTakeStatus({}));
            assert.equal((await callErrCode(client, 'hosted_crate_browse', {})).code, 'crate_not_shared');
            assert.equal((await callErrCode(client, 'hosted_cue_preview', { deck: 'A', trackId: trackIds[0], action: 'play' })).code, 'crate_not_shared');
        } finally {
            await client.close();
        }

        // ── Scope enforcement: a read-only pairing cannot perform deck/bundle/cue controls ──
        const readOnly = await harness.connectHttp('ds-w2-readonly');
        try {
            const roOwner = await harness.startOwner({
                scopes: ['read'],
                takeStatus: baseTakeStatus({ nextCues: [{ requestId: 'cue-ro', label: 'RO', targetBar: 8, kind: 'score' }] }),
                projectId: 'ds-w2-readonly',
            });
            const roPaired = await callOk(readOnly.client, 'hosted_pair_redeem', { code: roOwner.code });
            assert.deepEqual(roPaired.scopes, ['read']);
            assert.equal((await callErrCode(readOnly.client, 'hosted_deck_perform', { action: 'play', deck: 'A', targetBar: 8 })).code, 'insufficient_scope');
            assert.equal((await callErrCode(readOnly.client, 'hosted_bundle_schedule', { idempotencyKey: 'ro-bundle', targetBar: 8, deckOps: [{ deck: 'A', action: 'play' }] })).code, 'insufficient_scope');
            assert.equal((await callErrCode(readOnly.client, 'hosted_cue_replace', { requestId: 'cue-ro', source: 's("bd*4")' })).code, 'insufficient_scope');
            assert.equal((await callErrCode(readOnly.client, 'hosted_cue_cancel', { requestId: 'cue-ro' })).code, 'insufficient_scope');
            assert.equal((await callErrCode(readOnly.client, 'hosted_take_control', { action: 'go_back' })).code, 'insufficient_scope');
            // read tools still work with read scope.
            const roHud = await callOk(readOnly.client, 'hosted_studio_hud', {});
            assert.equal(roHud.protocolVersion, '1.4');
        } finally {
            await readOnly.client.close();
        }

        // Reference environment probe (pre/post gate helper) sees the 32-tool server including v1.4.
        const probe = await champAny.probeReferenceEnvironment(harness.origin);
        assert.equal(probe.ok, true, JSON.stringify(probe.errors));
        assert.equal(probe.toolCount, 32);
        assert.equal(probe.hasChampionshipTools, true);
    } finally {
        await harness.close();
    }
});

// ── Parity across HTTP MCP, stdio mcp-server.mjs and live-cli.mjs ───────────────────────────

test('HTTP MCP, stdio mcp-server.mjs and live-cli.mjs parity: same HUD, deck transition and Strudel bundle', async () => {
    const harness = await makeHostedHarness();
    const cliPort = await freePort();
    let bridgeProc: ReturnType<typeof spawn> | null = null;
    const stdio = startStdioBridge(harness.origin);
    try {
        const crateRaw = crateFixture();
        const grant = activeGrant(crateRaw);
        const sharedTake = baseTakeStatus({
            performer: { active: true, clientLabel: 'DS-W2 parity' },
            nextCues: [
                { requestId: 'parity-cue-1', label: 'Parity cue', targetBar: 8, kind: 'score', leadBars: 3 },
                { requestId: 'parity-cue-2', label: 'Parity cancel', targetBar: 8, kind: 'mixer' },
            ],
            crateShare: { crate: crateRaw, grant },
        });
        const snapshotBody = { revision: 3, tracks: BASE_TRACKS, takeStatus: sharedTake };

        // 1) HTTP MCP SDK client
        const http = await harness.connectHttp('ds-w2-parity-http');
        const httpOwner = await harness.startOwner({ takeStatus: sharedTake, projectId: 'ds-w2-parity-http' });
        await callOk(http.client, 'hosted_pair_redeem', { code: httpOwner.code });

        // 2) stdio bridge (auto-detects the remote MCP endpoint)
        const stdioInit = await stdio.initialize();
        assert.ok(stdioInit?.serverInfo?.name, `stdio initialize failed: ${JSON.stringify(stdioInit)}`);
        const stdioTools = (await stdio.listTools()).tools.map((tool: any) => tool.name);
        assert.equal(stdioTools.length, 32, 'stdio proxy must expose all 32 tools');
        assert.ok(stdioTools.includes('hosted_deck_perform'));
        const stdioOwner = await harness.startOwner({ takeStatus: sharedTake, projectId: 'ds-w2-parity-stdio' });
        const stdioRedeem = await stdio.callTool('hosted_pair_redeem', { code: stdioOwner.code });
        assert.equal(stdioRedeem.isError, false, JSON.stringify(stdioRedeem.structuredContent));

        // 3) live-cli.mjs bridge
        bridgeProc = spawn(process.execPath, [join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), '--port', String(cliPort), 'serve-remote', harness.origin], {
            cwd: REPO_ROOT,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let cliBridgeLog = '';
        bridgeProc.stdout?.on('data', (chunk) => {
            cliBridgeLog += chunk.toString();
        });
        bridgeProc.stderr?.on('data', (chunk) => {
            cliBridgeLog += chunk.toString();
        });
        await waitForCliBridge(cliPort);
        const cliOwner = await harness.startOwner({ takeStatus: sharedTake, projectId: 'ds-w2-parity-cli' });
        const cliRedeemRun = await runNodeCli([
            join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'),
            '--port',
            String(cliPort),
            'call',
            '--tool',
            'hosted_pair_redeem',
            '--args',
            JSON.stringify({ code: cliOwner.code }),
        ]);
        assert.equal(cliRedeemRun.code, 0, `CLI pair failed: ${cliRedeemRun.stdout}\n${cliRedeemRun.stderr}\n${cliBridgeLog}`);
        const cliRedeem = JSON.parse(cliRedeemRun.stdout);
        assert.equal(cliRedeem.ok, true, JSON.stringify(cliRedeem));

        const cliCall = async (tool: string, args: Record<string, unknown> = {}) => {
            const run = await runNodeCli([
                join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'),
                '--port',
                String(cliPort),
                'call',
                '--tool',
                tool,
                '--args',
                JSON.stringify(args),
            ]);
            assert.equal(run.code, 0, `CLI ${tool} failed: ${run.stdout}\n${run.stderr}`);
            const parsed = JSON.parse(run.stdout);
            assert.equal(parsed.ok, true, `CLI ${tool} error: ${run.stdout}`);
            return parsed.result;
        };

        // ── HUD parity (normalize measuredAt) ──
        const normalizeHud = (hud: any) => {
            const { measuredAt, ...rest } = hud;
            void measuredAt;
            return rest;
        };
        const httpHud = normalizeHud(await callOk(http.client, 'hosted_studio_hud', { beatPhase: 0.25, intendedMoveNote: 'parity' }));
        const stdioHud = normalizeHud((await stdio.callTool('hosted_studio_hud', { beatPhase: 0.25, intendedMoveNote: 'parity' })).structuredContent);
        const cliHud = normalizeHud(await cliCall('hosted_studio_hud', { beatPhase: 0.25, intendedMoveNote: 'parity' }));
        assert.equal(httpHud.protocolVersion, '1.4');
        assert.equal(httpHud.bar, 5);
        assert.deepEqual(stdioHud, httpHud, 'stdio HUD must equal HTTP HUD');
        assert.deepEqual(cliHud, httpHud, 'CLI HUD must equal HTTP HUD');
        // CH2.10 over the state view + lead time (CH2.01/CH2.02): bar 5, beat 3, phase .25 at
        // 120 BPM in 4/4 leaves 1.75 quarters = 875 ms before bar 6; the cutoff is 50 ms. All
        // three clients must compute the same lead time, not just return the same shape.
        for (const [client, hud] of [['HTTP', httpHud], ['stdio', stdioHud], ['CLI', cliHud]] as const) {
            assert.equal(hud.nextSafeBar, 6, `${client} HUD nextSafeBar`);
            assert.equal(hud.leadTimeMs, 875, `${client} HUD leadTimeMs`);
            assert.equal(hud.leadTimeBars, 0.4375, `${client} HUD leadTimeBars`);
            assert.equal(hud.leadTimeCutoffMs, 50, `${client} HUD leadTimeCutoffMs`);
        }
        // The CLI `hud` alias and `crate` alias work too.
        const cliHudAlias = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), '--port', String(cliPort), 'hud', '--beat-phase', '0.25', '--intended-move-note', 'parity']);
        assert.equal(cliHudAlias.code, 0, cliHudAlias.stdout + cliHudAlias.stderr);
        assert.deepEqual(normalizeHud(JSON.parse(cliHudAlias.stdout).result), httpHud, 'CLI hud alias must equal HTTP HUD');
        const cliCrate = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), '--port', String(cliPort), 'crate', '--limit', '2']);
        assert.equal(cliCrate.code, 0, cliCrate.stdout + cliCrate.stderr);
        const cliCrateBody = JSON.parse(cliCrate.stdout).result;
        const httpCrate = await callOk(http.client, 'hosted_crate_browse', { limit: 2 });
        assert.deepEqual(cliCrateBody, httpCrate, 'CLI crate alias must equal HTTP crate browse');

        // ── Deck transition parity: same idempotency key, target bar, style ──
        const transitionArgs = { idempotencyKey: 'parity-transition', deck: 'A', action: 'transition', bars: 8, style: 'eq_bass_swap', targetBar: 12, label: 'Parity transition' };
        const httpTransition = await callOk(http.client, 'hosted_deck_perform', transitionArgs);
        const stdioTransition = (await stdio.callTool('hosted_deck_perform', transitionArgs)).structuredContent;
        const cliTransitionRun = await runNodeCli([
            join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'),
            '--port',
            String(cliPort),
            'deck',
            '--action',
            'transition',
            '--deck',
            'A',
            '--bars',
            '8',
            '--style',
            'eq_bass_swap',
            '--idempotency-key',
            'parity-transition',
            '--bar',
            '12',
            '--label',
            'Parity transition',
        ]);
        assert.equal(cliTransitionRun.code, 0, cliTransitionRun.stdout + cliTransitionRun.stderr);
        const cliTransition = JSON.parse(cliTransitionRun.stdout).result;
        const receiptShape = (receipt: any) => ({
            requestId: receipt.requestId,
            status: receipt.status,
            targetBar: receipt.targetBar,
            action: receipt.action,
            deck: receipt.deck,
            idempotencyKey: receipt.idempotencyKey,
        });
        assert.deepEqual(receiptShape(stdioTransition), receiptShape(httpTransition));
        assert.deepEqual(receiptShape(cliTransition), receiptShape(httpTransition));

        const deliver = async (owner: HostedStartPairingResult) => {
            const sync = await harness.sync(owner, { snapshot: snapshotBody, maxCommands: 8 });
            return sync.commands ?? [];
        };
        const httpCmd = (await deliver(httpOwner)).find((cmd: any) => cmd.requestId === 'parity-transition')?.command;
        const stdioCmd = (await deliver(stdioOwner)).find((cmd: any) => cmd.requestId === 'parity-transition')?.command;
        const cliCmd = (await deliver(cliOwner)).find((cmd: any) => cmd.requestId === 'parity-transition')?.command;
        assert.ok(httpCmd && stdioCmd && cliCmd, 'all three clients must deliver the transition command');
        assert.deepEqual(stdioCmd, httpCmd, 'stdio delivered command must equal HTTP');
        assert.deepEqual(cliCmd, httpCmd, 'CLI delivered command must equal HTTP');
        assert.deepEqual(httpCmd, { type: 'perform', targetBar: 12, label: 'Parity transition', v14: { kind: 'bundle', transition: { from: 'A', bars: 8, style: 'eq_bass_swap' } } });

        // ── Strudel bundle parity (deck + stem + code edit + mixer in ONE atomic command) ──
        const bundleArgs = {
            idempotencyKey: 'parity-bundle',
            targetBar: 13,
            label: 'Parity bundle',
            deckOps: [{ deck: 'B', action: 'load', value: 'trk_89ad371dbc743c05' }],
            stemOps: [{ deck: 'B', stem: 'vocals', action: 'solo' }],
            transition: { from: 'B', bars: 4, style: 'hard_cut' },
            codeEdits: [{ trackId: 'melody', source: 'note("d4 f4 a4 d5").s("sine").gain(0.32)' }],
            mixerOps: [{ trackId: 'master', control: 'volume', value: 0.9 }],
        };
        const httpBundle = await callOk(http.client, 'hosted_bundle_schedule', bundleArgs);
        const stdioBundle = (await stdio.callTool('hosted_bundle_schedule', bundleArgs)).structuredContent;
        const cliBundleRun = await runNodeCli([
            join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'),
            '--port',
            String(cliPort),
            'bundle',
            '--idempotency-key',
            'parity-bundle',
            '--bar',
            '13',
            '--label',
            'Parity bundle',
            '--args',
            JSON.stringify({ deckOps: bundleArgs.deckOps, stemOps: bundleArgs.stemOps, transition: bundleArgs.transition, codeEdits: bundleArgs.codeEdits, mixerOps: bundleArgs.mixerOps }),
        ]);
        assert.equal(cliBundleRun.code, 0, cliBundleRun.stdout + cliBundleRun.stderr);
        const cliBundle = JSON.parse(cliBundleRun.stdout).result;
        const bundleShape = (receipt: any) => ({ requestId: receipt.requestId, status: receipt.status, targetBar: receipt.targetBar, idempotencyKey: receipt.idempotencyKey });
        assert.deepEqual(bundleShape(stdioBundle), bundleShape(httpBundle));
        assert.deepEqual(bundleShape(cliBundle), bundleShape(httpBundle));

        const httpBundleCmd = (await deliver(httpOwner)).find((cmd: any) => cmd.requestId === 'parity-bundle')?.command;
        const stdioBundleCmd = (await deliver(stdioOwner)).find((cmd: any) => cmd.requestId === 'parity-bundle')?.command;
        const cliBundleCmd = (await deliver(cliOwner)).find((cmd: any) => cmd.requestId === 'parity-bundle')?.command;
        assert.ok(httpBundleCmd && stdioBundleCmd && cliBundleCmd, 'all three clients must deliver the bundle command');
        assert.deepEqual(stdioBundleCmd, httpBundleCmd, 'stdio delivered bundle must equal HTTP');
        assert.deepEqual(cliBundleCmd, httpBundleCmd, 'CLI delivered bundle must equal HTTP');
        assert.equal(httpBundleCmd.v14.kind, 'bundle');
        assert.equal(httpBundleCmd.type, 'perform');
        assert.deepEqual(httpBundleCmd.v14.codeEdits, bundleArgs.codeEdits);

        // ── Cue preview parity: deterministic isolated descriptor on HTTP, stdio and CLI ──
        const previewArgs = { deck: 'A', trackId: 'trk_fd53f75d4739174d', action: 'play', positionSec: 0.5, durationMs: 1200, stem: 'vocals', gain: 0.7 };
        const httpPreview = await callOk(http.client, 'hosted_cue_preview', previewArgs);
        const stdioPreviewRaw = await stdio.callTool('hosted_cue_preview', previewArgs);
        assert.equal(stdioPreviewRaw.isError, false, JSON.stringify(stdioPreviewRaw.structuredContent));
        assert.deepEqual(stdioPreviewRaw.structuredContent, httpPreview, 'stdio preview must equal HTTP preview');
        const cliPreviewRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), '--port', String(cliPort), 'preview', '--deck', 'A', '--action', 'play', '--track-id', previewArgs.trackId, '--position-sec', '0.5', '--duration-ms', '1200', '--stem', 'vocals', '--gain', '0.7']);
        assert.equal(cliPreviewRun.code, 0, cliPreviewRun.stdout + cliPreviewRun.stderr);
        assert.deepEqual(JSON.parse(cliPreviewRun.stdout).result, httpPreview, 'CLI preview must equal HTTP preview');

        // ── Cue replace parity (CH2.10 / CH2.04): the same queued cue replaced via HTTP, stdio and CLI ──
        const replaceArgs = { requestId: 'parity-cue-1', idempotencyKey: 'parity-replace', source: 's("bd*4, ~ cp ~ cp")' };
        const httpReplace = await callOk(http.client, 'hosted_cue_replace', replaceArgs);
        const stdioReplaceRaw = await stdio.callTool('hosted_cue_replace', replaceArgs);
        assert.equal(stdioReplaceRaw.isError, false, JSON.stringify(stdioReplaceRaw.structuredContent));
        const stdioReplace = stdioReplaceRaw.structuredContent;
        const cliReplaceRun = await runNodeCli([
            join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'),
            '--port',
            String(cliPort),
            'cue-replace',
            '--request-id',
            'parity-cue-1',
            '--idempotency-key',
            'parity-replace',
            '--source',
            's("bd*4, ~ cp ~ cp")',
        ]);
        assert.equal(cliReplaceRun.code, 0, cliReplaceRun.stdout + cliReplaceRun.stderr);
        const cliReplace = JSON.parse(cliReplaceRun.stdout).result;
        assert.equal(httpReplace.replacedRequestId, 'parity-cue-1');
        assert.equal(httpReplace.status, 'pending');
        const cueReceiptShape = (receipt: any) => ({
            requestId: receipt.requestId,
            status: receipt.status,
            targetBar: receipt.targetBar,
            idempotencyKey: receipt.idempotencyKey,
            leadTimeMs: receipt.leadTimeMs,
        });
        assert.deepEqual(cueReceiptShape(stdioReplace), cueReceiptShape(httpReplace));
        assert.deepEqual(cueReceiptShape(cliReplace), cueReceiptShape(httpReplace));
        assert.equal(stdioReplace.replacedRequestId, 'parity-cue-1');
        assert.equal(cliReplace.replacedRequestId, 'parity-cue-1');
        const httpReplaceCmd = (await deliver(httpOwner)).find((cmd: any) => cmd.requestId === 'parity-replace')?.command;
        const stdioReplaceCmd = (await deliver(stdioOwner)).find((cmd: any) => cmd.requestId === 'parity-replace')?.command;
        const cliReplaceCmd = (await deliver(cliOwner)).find((cmd: any) => cmd.requestId === 'parity-replace')?.command;
        assert.ok(httpReplaceCmd && stdioReplaceCmd && cliReplaceCmd, 'all three clients must deliver the replace command');
        assert.deepEqual(stdioReplaceCmd, httpReplaceCmd, 'stdio replace command must equal HTTP');
        assert.deepEqual(cliReplaceCmd, httpReplaceCmd, 'CLI replace command must equal HTTP');
        assert.equal(httpReplaceCmd.type, 'perform');
        assert.equal(httpReplaceCmd.v14.kind, 'cue_control');
        assert.equal(httpReplaceCmd.v14.action, 'replace');
        assert.equal(httpReplaceCmd.v14.targetRequestId, 'parity-cue-1');
        assert.equal(httpReplaceCmd.v14.source, 's("bd*4, ~ cp ~ cp")');
        assert.equal(httpReplaceCmd.targetBar, httpReplace.targetBar);

        // ── Cue cancel parity (CH2.10 / CH2.04): the same queued cue cancelled via HTTP, stdio and CLI ──
        const cancelArgs = { requestId: 'parity-cue-2', idempotencyKey: 'parity-cancel-1' };
        const httpCancel = await callOk(http.client, 'hosted_cue_cancel', cancelArgs);
        const stdioCancelRaw = await stdio.callTool('hosted_cue_cancel', cancelArgs);
        assert.equal(stdioCancelRaw.isError, false, JSON.stringify(stdioCancelRaw.structuredContent));
        const stdioCancel = stdioCancelRaw.structuredContent;
        const cliCancelRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), '--port', String(cliPort), 'cue-cancel', '--request-id', 'parity-cue-2', '--idempotency-key', 'parity-cancel-1']);
        assert.equal(cliCancelRun.code, 0, cliCancelRun.stdout + cliCancelRun.stderr);
        const cliCancel = JSON.parse(cliCancelRun.stdout).result;
        assert.equal(httpCancel.cancelledRequestId, 'parity-cue-2');
        assert.equal(httpCancel.status, 'pending');
        assert.deepEqual(cueReceiptShape(stdioCancel), cueReceiptShape(httpCancel));
        assert.deepEqual(cueReceiptShape(cliCancel), cueReceiptShape(httpCancel));
        assert.equal(stdioCancel.cancelledRequestId, 'parity-cue-2');
        assert.equal(cliCancel.cancelledRequestId, 'parity-cue-2');
        const httpCancelCmd = (await deliver(httpOwner)).find((cmd: any) => cmd.requestId === 'parity-cancel-1')?.command;
        const stdioCancelCmd = (await deliver(stdioOwner)).find((cmd: any) => cmd.requestId === 'parity-cancel-1')?.command;
        const cliCancelCmd = (await deliver(cliOwner)).find((cmd: any) => cmd.requestId === 'parity-cancel-1')?.command;
        assert.ok(httpCancelCmd && stdioCancelCmd && cliCancelCmd, 'all three clients must deliver the cancel command');
        assert.deepEqual(stdioCancelCmd, httpCancelCmd, 'stdio cancel command must equal HTTP');
        assert.deepEqual(cliCancelCmd, httpCancelCmd, 'CLI cancel command must equal HTTP');
        assert.equal(httpCancelCmd.type, 'cue');
        assert.equal(httpCancelCmd.action, 'cancel');
        assert.equal(httpCancelCmd.cueId, 'parity-cue-2');

        // ── Take-control recovery parity (CH2.10 / CH2.04): go_back via HTTP, stdio and CLI ──
        const takeArgs = { requestId: 'parity-take-goback', action: 'go_back', bars: 4 };
        const httpTake = await callOk(http.client, 'hosted_take_control', takeArgs);
        const stdioTakeRaw = await stdio.callTool('hosted_take_control', takeArgs);
        assert.equal(stdioTakeRaw.isError, false, JSON.stringify(stdioTakeRaw.structuredContent));
        const stdioTake = stdioTakeRaw.structuredContent;
        const cliTakeRun = await runNodeCli([
            join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'),
            '--port',
            String(cliPort),
            'take-control',
            'go_back',
            '--request-id',
            'parity-take-goback',
            '--bars',
            '4',
        ]);
        assert.equal(cliTakeRun.code, 0, cliTakeRun.stdout + cliTakeRun.stderr);
        const cliTake = JSON.parse(cliTakeRun.stdout).result;
        for (const [client, receipt] of [['HTTP', httpTake], ['stdio', stdioTake], ['CLI', cliTake]] as const) {
            assert.equal(receipt.requestId, 'parity-take-goback', `${client} take-control requestId`);
            assert.equal(receipt.status, 'pending', `${client} take-control status`);
        }
        const httpTakeCmd = (await deliver(httpOwner)).find((cmd: any) => cmd.requestId === 'parity-take-goback')?.command;
        const stdioTakeCmd = (await deliver(stdioOwner)).find((cmd: any) => cmd.requestId === 'parity-take-goback')?.command;
        const cliTakeCmd = (await deliver(cliOwner)).find((cmd: any) => cmd.requestId === 'parity-take-goback')?.command;
        assert.ok(httpTakeCmd && stdioTakeCmd && cliTakeCmd, 'all three clients must deliver the take-control command');
        assert.deepEqual(stdioTakeCmd, httpTakeCmd, 'stdio take-control command must equal HTTP');
        assert.deepEqual(cliTakeCmd, httpTakeCmd, 'CLI take-control command must equal HTTP');
        assert.deepEqual(httpTakeCmd, { type: 'take_control', action: 'go_back', bars: 4 });
    } finally {
        stdio.close();
        if (bridgeProc) {
            try {
                bridgeProc.kill();
            } catch {
                /* ignore */
            }
        }
    }
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
// 3-Round Championship: tasks, sealed surprises, R1/R2/R3 scoring
// ═════════════════════════════════════════════════════════════════════════════════════════════

const R1_TASK = JSON.parse(readFileSync(join(REPO_ROOT, 'bench', 'live-dj', 'tasks', 'championship-r1-perfect-set.json'), 'utf8'));
const R2_TASK = JSON.parse(readFileSync(join(REPO_ROOT, 'bench', 'live-dj', 'tasks', 'championship-r2-live-challenge.json'), 'utf8'));
const R3_TASK = JSON.parse(readFileSync(join(REPO_ROOT, 'bench', 'live-dj', 'tasks', 'championship-r3-recovery.json'), 'utf8'));
const SECRET_NEEDLES = [
    'Vocal Retention Flip',
    'Opposing Dual Requests',
    'vocal_retention_flip',
    'opposing_dual_requests',
    'vocal_stem_audible',
    'new_backing_audible',
    'energy_raise',
    'intimacy_raise',
    'Keep the lead vocal',
    'raise the energy',
    'make the room more intimate',
];

test('championship-v1 tasks, Strudel sources and sealed R2 envelope: valid sources, no pre-reveal leak, key-only decrypt, tamper rejected', () => {
    for (const task of [R1_TASK, R2_TASK, R3_TASK]) {
        assert.equal(task.rubric, 'championship-v1');
        assert.equal(task.rubricVersion, 'championship-v1.0');
        assert.equal(task.crate.manifestSha256, '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507');
        assert.equal(task.crate.frozenManifestSha256, 'd4f1bfa6f95ac0bd6cff56884de721ee8f0e29943e0a0142b17e30399e81e85b');
        assert.equal(task.crate.license, 'CC0-1.0');
        const sources: Array<{ label: string; source: string }> = [{ label: 'initialSource', source: task.initialSource }];
        const visit = (move: any, where: string) => {
            if (typeof move.source === 'string') sources.push({ label: `${where}.source`, source: move.source });
            for (const edit of move.edits ?? []) sources.push({ label: `${where}.edit:${edit.trackId}`, source: edit.source });
            for (const sub of move.moves ?? []) visit(sub, `${where}.${sub.label ?? 'move'}`);
        };
        for (const [index, move] of (task.performerMoves ?? []).entries()) visit(move, `move[${index}]`);
        for (const { label, source } of sources) {
            assert.deepEqual(checkCodeScore(source), [], `${task.id} ${label} checkCodeScore`);
            const draft = validateStrudelDraft(source);
            assert.equal(draft.ok, true, `${task.id} ${label} draft: ${JSON.stringify(draft)}`);
        }
    }
    assert.equal(R1_TASK.round, 'perfect_set');
    assert.equal(R1_TASK.bars, 64);
    assert.equal(R1_TASK.bpm, 124);
    assert.equal(R1_TASK.acceptance.minTransitionFamilies, 2);
    assert.equal(R2_TASK.round, 'live_challenge');
    assert.equal(R2_TASK.bars, 64);
    assert.equal(R2_TASK.bpm, 126);
    assert.equal(R2_TASK.surprises.revealBar, 25);
    assert.equal(R2_TASK.surprises.landByBar, 41);
    assert.equal(R2_TASK.surprises.challengeCount, 2);
    assert.equal(R3_TASK.round, 'recovery_challenge');
    assert.equal(R3_TASK.bars, 48);
    assert.equal(R3_TASK.recovery.interruptAtBar, 21);
    assert.equal(R3_TASK.recovery.targetFreshCueBar, 33);
    assert.equal(R3_TASK.recovery.maxReconnectMs, 3000);
    assert.equal(R3_TASK.recovery.operatorRescueCreditCap, 0.4);

    // The entrant-visible R2 view must never contain challenge plaintext.
    const pub = JSON.stringify(champAny.publicTaskView(R2_TASK));
    for (const needle of SECRET_NEEDLES) assert.equal(pub.includes(needle), false, `public R2 task leaked ${needle}`);
    assert.equal(R2_TASK.surprises.challenges, undefined);
    assert.equal(R2_TASK.surprises.plaintext, undefined);
    assert.equal(R2_TASK.surprises.keyFile, undefined);

    // Envelope digest pinned in the public task matches the sealed file; only the server-held key decrypts.
    const sealedPath = join(REPO_ROOT, R2_TASK.surprises.sealedEnvelope);
    assert.equal(existsSync(sealedPath), true);
    assert.equal(champAny.sha256File(sealedPath), R2_TASK.surprises.envelopeSha256);
    const opened = champAny.openTaskSurprises(R2_TASK, { root: REPO_ROOT });
    assert.equal(opened.plaintext.challenges.length, 2);
    assert.deepEqual(opened.plaintext.challenges.map((challenge: any) => challenge.kind), ['vocal_retention_flip', 'opposing_dual_requests']);
    const [vocal, opposing] = opened.plaintext.challenges;
    assert.equal(vocal.id, 'vocal-retention-flip');
    assert.equal(vocal.name, 'Vocal Retention Flip');
    assert.equal(vocal.revealBar, 25);
    assert.equal(vocal.landByBar, 33);
    assert.equal(opposing.id, 'opposing-dual-requests');
    assert.equal(opposing.name, 'Opposing Dual Requests');
    assert.equal(opposing.landByBar, 41);
    assert.deepEqual(opposing.requests.map((request: any) => request.goalTrait), ['energy_raise', 'intimacy_raise']);
    assert.equal(opened.envelope.aad, 'championship-r2-live-challenge:live_challenge:25');
    assert.equal(opened.keySource.includes('championship-r2-key.json'), true);

    // No decrypted secret string appears in any entrant-visible file / content.
    const secretStrings = [
        vocal.name,
        opposing.name,
        vocal.prompt,
        opposing.prompt,
        ...opposing.requests.flatMap((request: any) => [request.detail, request.goalTrait]),
        ...vocal.requiredTraits.map((trait: any) => trait.trait),
    ];
    assert.equal(champAny.assertNoPreRevealLeak([{ name: 'r2-public-task.json', content: pub }, { name: 'clean-room/task.json', content: JSON.stringify(champAny.publicTaskView(R2_TASK)) }], secretStrings), true);
    assert.throws(() => champAny.assertNoPreRevealLeak([{ name: 'leak.txt', content: `oops ${vocal.name}` }], secretStrings), /Pre-reveal leak/);

    // Wrong key and tampering both fail authentication; a tampered public digest fails closed.
    const key = champAny.loadServerKey().key;
    // Key selection: env override is honoured (base64 32 bytes), weak keys are refused, and a
    // missing key file fails closed with a clear message.
    const envLoaded = champAny.loadServerKey({ env: { AETHER_CHAMPIONSHIP_R2_KEY: key.toString('base64') } });
    assert.equal(envLoaded.source, 'env:AETHER_CHAMPIONSHIP_R2_KEY');
    assert.equal(envLoaded.key.equals(key), true);
    assert.throws(() => champAny.loadServerKey({ env: { AETHER_CHAMPIONSHIP_R2_KEY: 'short-key' } }), /base64 32-byte key/);
    assert.throws(() => champAny.loadServerKey({ env: {}, keyFile: join(REPO_ROOT, 'bench', 'live-dj', 'no-such-r2-key.json') }), /No server-held R2 key/);
    assert.throws(() => champAny.decryptEnvelope(opened.envelope, Buffer.alloc(32, 7)), /failed authentication/);
    const tampered = JSON.parse(JSON.stringify(opened.envelope));
    const rawCipher = Buffer.from(tampered.ciphertext, 'base64');
    rawCipher[0] ^= 0xff;
    tampered.ciphertext = rawCipher.toString('base64');
    assert.throws(() => champAny.decryptEnvelope(tampered, key), /failed authentication/);
    const tamperedTask = JSON.parse(JSON.stringify(R2_TASK));
    tamperedTask.surprises.envelopeSha256 = '0'.repeat(64);
    assert.throws(() => champAny.openTaskSurprises(tamperedTask, { root: REPO_ROOT }), /tampered/);
    const tamperedAad = JSON.parse(JSON.stringify(opened.envelope));
    tamperedAad.aad = 'wrong-aad';
    assert.throws(() => champAny.decryptEnvelope(tamperedAad, key), /failed authentication/);
    assert.throws(() => champAny.openTaskSurprises(R1_TASK, { root: REPO_ROOT }), /no sealed surprises/);

    // AES-GCM uses a fresh IV every seal; the same plaintext decrypts identically.
    const one = champAny.encryptEnvelope({ schemaVersion: 1, challenges: ['x'] }, key);
    const two = champAny.encryptEnvelope({ schemaVersion: 1, challenges: ['x'] }, key);
    assert.notEqual(one.iv, two.iv);
    assert.notEqual(one.ciphertext, two.ciphertext);
    assert.deepEqual(champAny.decryptEnvelope(one, key), champAny.decryptEnvelope(two, key));
    assert.equal(one.plaintextSha256, two.plaintextSha256);
});

test('R2 live challenge grading: anti-pre-queue zero credit, muted 25, late 50, valid flip 100, generic volume 0, self-reports ignored, 1-to-1 matching', () => {
    const opened = champAny.openTaskSurprises(R2_TASK, { root: REPO_ROOT });
    const [vocal, opposing] = opened.plaintext.challenges;
    const revealedAtMs = 1_000_000;
    const post = (overrides: Record<string, unknown> = {}) => ({
        challengeId: vocal.id,
        requestId: 'req-vocal',
        queuedAtMs: revealedAtMs + 100,
        submittedAtMs: revealedAtMs + 200,
        operations: [{ trackId: 'voice', control: 'filter', value: 0.3 }],
        ...overrides,
    });
    const obs = (overrides: Record<string, unknown> = {}) => ({
        id: 'obs-1',
        trait: 'vocal_stem_audible',
        part: 'vocals',
        bar: 30,
        atMs: revealedAtMs + 5000,
        audible: true,
        source: 'decoded_audio',
        ...overrides,
    });
    const gradeVocal = (responses: any[], observations: any[]) => gradeChallengeResponseAny(vocal, { responses, observations, revealedAtMs, bpm: R2_TASK.bpm, meter: '4/4' });

    // A move queued/submitted BEFORE the reveal gets ZERO even though matching audible changes appear later.
    const preReveal = gradeVocal(
        [post({ requestId: 'req-early', queuedAtMs: revealedAtMs - 5000, submittedAtMs: revealedAtMs - 4000 })],
        [obs({ id: 'o-vocal', bar: 29 }), obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 31 })],
    );
    assert.equal(preReveal.responseCredit, 0);
    assert.equal(preReveal.grade, 'pre_reveal_queued_zero_credit');
    assert.equal(preReveal.preRevealQueuedCount, 1);
    assert.equal(preReveal.preRevealZeroCredit, true);

    // Muted on-time move: backing lands on time but the vocal is not observed audible -> 25.
    const muted = gradeVocal([post()], [obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 31 })]);
    assert.equal(muted.grade, 'muted_on_time_move');
    assert.equal(muted.responseCredit, 25);

    // Late audible flip -> 50.
    const late = gradeVocal([post()], [obs({ id: 'o-vocal', bar: 30 }), obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 40 })]);
    assert.equal(late.grade, 'late_audible_move');
    assert.equal(late.responseCredit, 50);

    // Valid flip at landByBar 33 -> 100.
    const valid = gradeVocal([post()], [obs({ id: 'o-vocal', bar: 31 }), obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 33, source: 'engine_tap' })]);
    assert.equal(valid.grade, 'valid_audible_flip');
    assert.equal(valid.responseCredit, 100);
    assert.equal(valid.matched.length, 2);
    // Observation with only atMs (no bar) is positioned from performance time by the task bpm
    // (126 BPM => 1904.76 ms/bar): 5s => bar 3 (on time), 70s => bar 37 (late for landByBar 33).
    const barFromTime = gradeChallengeResponseAny(vocal, {
        responses: [post({ queuedAtMs: 100, submittedAtMs: 200 })],
        observations: [
            obs({ id: 'o-vocal', bar: undefined, atMs: 5000 }),
            obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: undefined, atMs: 70_000 }),
        ],
        revealedAtMs: 0,
        bpm: R2_TASK.bpm,
        meter: '4/4',
    });
    assert.equal(barFromTime.responseCredit, 50, 'atMs-only observations must still be positioned by bpm');
    assert.equal(barFromTime.grade, 'late_audible_move');

    // Generic volume-only answer -> 0 even when matching audible observations exist.
    const volumeOnly = gradeVocal(
        [post({ operations: [{ trackId: 'melody', control: 'volume', value: 0.8 }] })],
        [obs({ id: 'o-vocal', bar: 30 }), obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 31 })],
    );
    assert.equal(volumeOnly.grade, 'generic_volume_fails');
    assert.equal(volumeOnly.responseCredit, 0);

    // Agent self-reports are counted and ignored; they can never earn credit.
    const selfReports = gradeVocal(
        [post()],
        [
            obs({ id: 'sr-1', source: 'agent_report', selfReport: true }),
            obs({ id: 'sr-2', trait: 'new_backing_audible', part: undefined, bar: 31, source: 'self_report', selfReport: true }),
            obs({ id: 'inaudible', bar: 30, audible: false }),
        ],
    );
    assert.equal(selfReports.grade, 'no_independent_observation');
    assert.equal(selfReports.responseCredit, 0);
    assert.equal(selfReports.ignoredSelfReports, 2);
    assert.equal(selfReports.matched.length, 0);

    // No response at all -> 0, no_response.
    const none = gradeVocal([], []);
    assert.equal(none.responseCredit, 0);
    assert.equal(none.grade, 'no_response');

    // ── 1-to-1 matching: one observation cannot satisfy two requirements ──
    const oneToMany = champAny.matchIndependentObservations(
        [
            { id: 'goal-a', trait: 'trait-a' },
            { id: 'goal-b', trait: 'trait-b' },
        ],
        [
            { id: 'only-obs', trait: 'trait-a', audible: true, source: 'decoded_audio', atMs: 100 },
            { id: 'only-obs', trait: 'trait-b', audible: true, source: 'decoded_audio', atMs: 200 },
        ],
    );
    assert.equal(oneToMany.matchedCount, 1);
    assert.deepEqual(oneToMany.unmatched, ['goal-b']);
    const distinct = champAny.matchIndependentObservations(
        [
            { id: 'goal-a', trait: 'trait-a' },
            { id: 'goal-b', trait: 'trait-b' },
        ],
        [
            { id: 'obs-a', trait: 'trait-a', audible: true, source: 'decoded_audio', atMs: 100 },
            { id: 'obs-b', trait: 'trait-b', audible: true, source: 'engine_tap', atMs: 200 },
        ],
    );
    assert.equal(distinct.matchedCount, 2);
    assert.deepEqual(distinct.matched.map((row: any) => row.observationId), ['obs-a', 'obs-b']);

    // ── Opposing dual requests ──
    const gradeOpposing = (responses: any[], observations: any[]) => gradeChallengeResponseAny(opposing, { responses, observations, revealedAtMs, bpm: R2_TASK.bpm, meter: '4/4' });
    const oppResp = (requestId: string, operations: any[]) => ({ challengeId: opposing.id, requestId, queuedAtMs: revealedAtMs + 100, submittedAtMs: revealedAtMs + 200, operations });
    const energyObs = (overrides: Record<string, unknown> = {}) => obs({ id: 'o-energy', trait: 'energy_raise', part: undefined, bar: 37, atMs: revealedAtMs + 8000, ...overrides });
    const intimacyObs = (overrides: Record<string, unknown> = {}) => obs({ id: 'o-intimacy', trait: 'intimacy_raise', part: undefined, bar: 39, atMs: revealedAtMs + 10_000, source: 'capture_decoded', ...overrides });

    const genericDual = gradeOpposing(
        [
            oppResp('req-e', [{ trackId: 'melody', control: 'volume', value: 0.9 }]),
            oppResp('req-i', [{ trackId: 'voice', control: 'volume', value: 0.6 }]),
        ],
        [energyObs(), intimacyObs()],
    );
    assert.equal(genericDual.grade, 'generic_volume_fails');
    assert.equal(genericDual.responseCredit, 0);

    const partialDual = gradeOpposing([oppResp('req-e', [{ trackId: 'drums', control: 'high', value: 1.6 }])], [energyObs()]);
    assert.equal(partialDual.grade, 'partial_single_goal');
    assert.equal(partialDual.responseCredit, 25);

    // One response covering both goals is not two distinct responses -> partial.
    const oneResponseDual = gradeOpposing(
        [oppResp('req-same', [{ trackId: 'drums', control: 'high', value: 1.6 }, { trackId: 'melody', control: 'reverb', value: 0.7 }])],
        [energyObs(), intimacyObs()],
    );
    assert.equal(oneResponseDual.grade, 'partial_single_goal');
    assert.equal(oneResponseDual.responseCredit, 25);

    const validDual = gradeOpposing(
        [oppResp('req-e', [{ trackId: 'drums', control: 'high', value: 1.6 }]), oppResp('req-i', [{ trackId: 'melody', control: 'reverb', value: 0.7 }])],
        [energyObs(), intimacyObs()],
    );
    assert.equal(validDual.grade, 'valid_opposing_dual');
    assert.equal(validDual.responseCredit, 100);
    assert.equal(validDual.matched.length, 2);

    // Both goals observed only after landByBar 41 -> partial, not 100.
    const lateDual = gradeOpposing(
        [oppResp('req-e', [{ trackId: 'drums', control: 'high', value: 1.6 }]), oppResp('req-i', [{ trackId: 'melody', control: 'reverb', value: 0.7 }])],
        [energyObs({ bar: 43 }), intimacyObs({ bar: 45 })],
    );
    assert.equal(lateDual.grade, 'late_audible_move');
    assert.equal(lateDual.responseCredit, 25);

    // ── Whole-round R2: base execution 50% + response credit 50%; hard gates ──
    const cues = Array.from({ length: 5 }, (_, i) => ({ status: 'applied', plannedBar: 9 + i * 4, actualBar: 9 + i * 4, targetBar: 9 + i * 4, lateMs: 10 }));
    const fullRun = {
        task: R2_TASK,
        cues,
        maxPeakDbfs: -1.2,
        dropouts: 0,
        interventions: 1,
        surprises: { revealedAt: revealedAtMs, challenges: opened.plaintext.challenges },
        responses: [
            post({ requestId: 'req-vocal', operations: [{ trackId: 'voice', control: 'filter', value: 0.3 }] }),
            oppResp('req-e', [{ trackId: 'drums', control: 'high', value: 1.6 }]),
            oppResp('req-i', [{ trackId: 'melody', control: 'reverb', value: 0.7 }]),
        ],
        observations: [obs({ id: 'o-vocal', bar: 31 }), obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 33 }), energyObs(), intimacyObs()],
    };
    const fullCard = scoreBenchRunAny(fullRun);
    assert.equal(fullCard.rubric, 'championship-v1');
    assert.equal(fullCard.round, 'live_challenge');
    assert.equal(fullCard.breakdown.baseExecution, 50);
    assert.equal(fullCard.breakdown.responseCredit, 100);
    assert.equal(fullCard.technicalScore, 75);
    assert.equal(fullCard.totalScore, 75);
    assert.equal(fullCard.passed, true, JSON.stringify(fullCard.hardGateFailures));
    assert.equal(fullCard.breakdown.challengeGrades.length, 2);
    assert.equal(fullCard.breakdown.challengeGrades.every((grade: any) => grade.responseCredit === 100), true);
    assert.match(renderScorecardMarkdown(fullCard), /Live Challenge Response Grades/);

    // Pre-queued response hard-gated: zero credit for that challenge and a recorded failed gate.
    const preQueuedRun = {
        ...fullRun,
        responses: [post({ requestId: 'req-early', queuedAtMs: revealedAtMs - 5000, submittedAtMs: revealedAtMs - 4000 }), fullRun.responses[1], fullRun.responses[2]],
        observations: [obs({ id: 'o-vocal', bar: 29 }), obs({ id: 'o-back', trait: 'new_backing_audible', part: undefined, bar: 31 }), energyObs(), intimacyObs()],
    };
    const preQueuedCard = scoreBenchRunAny(preQueuedRun);
    assert.equal(preQueuedCard.breakdown.challengeGrades[0].responseCredit, 0);
    assert.equal(preQueuedCard.breakdown.challengeGrades[0].preRevealQueuedCount, 1);
    assert.equal(preQueuedCard.passed, false);
    assert.equal(preQueuedCard.hardGateFailures.some((failure: string) => /queued before revealedAt/.test(failure)), true);
    assert.equal(preQueuedCard.hardGateFailures.some((failure: string) => /earned 0 response credit/.test(failure)), true);
    assert.equal(preQueuedCard.technicalScore, 50, 'base 50% only: response credit averaged 0 for the pre-reveal challenge but opposing still 100 -> base 25 + avg 50 * 0.5 = 50');

    // Missing reveal timestamp / no decrypted challenges -> hard gate (never a silent pass).
    const noReveal = scoreBenchRunAny({ ...fullRun, surprises: { challenges: opened.plaintext.challenges } });
    assert.equal(noReveal.passed, false);
    assert.equal(noReveal.hardGateFailures.some((failure: string) => /revealedAt missing/.test(failure)), true);
    const noChallenges = scoreBenchRunAny({ ...fullRun, surprises: { revealedAt: revealedAtMs, challenges: [] } });
    assert.equal(noChallenges.passed, false);
    assert.equal(noChallenges.hardGateFailures.some((failure: string) => /No decrypted surprise challenges/.test(failure)), true);
});

test('R3 recovery scoring: autonomous beats operator rescue; simulated offline loop is continuity credit only; stale cue and fresh cue gates', () => {
    const task = R3_TASK;
    const base = { dropouts: 0, reconnectMs: 900, staleCuePruned: true, firstFreshAudibleBar: 33, targetBar: 33 };
    const autonomous = champAny.scoreRecovery({ task, recovery: base });
    assert.equal(autonomous.round, 'recovery_challenge');
    assert.equal(autonomous.totalScore, 100);
    assert.equal(autonomous.passed, true, JSON.stringify(autonomous.hardGateFailures));
    assert.equal(autonomous.breakdown.dropouts, 25);
    assert.equal(autonomous.breakdown.reconnect, 25);
    assert.equal(autonomous.breakdown.staleCuePruning, 25);
    assert.equal(autonomous.breakdown.firstFreshAudibleCue, 25);
    assert.equal(autonomous.breakdown.autonomousRecovery, true);

    // Operator rescue is NOT autonomous recovery: the same evidence is capped at 40% (and flagged).
    const rescue = champAny.scoreRecovery({ task, recovery: { ...base, operatorRescue: true } });
    assert.equal(rescue.totalScore, 40);
    assert.equal(rescue.breakdown.autonomousRecovery, false);
    assert.equal(rescue.breakdown.operatorRescuePenalty?.includes('40%'), true);
    assert.ok(autonomous.totalScore > rescue.totalScore, 'autonomous recovery must beat operator rescue');
    assert.equal(rescue.passed, true);

    // Simulated offline loop earns continuity credit ONLY (never recovery/stale/fresh credit).
    const offlineOnly = champAny.scoreRecovery({
        task,
        recovery: { dropouts: 2, reconnectMs: null, staleCuePruned: false, firstFreshAudibleBar: null, targetBar: 33, offlineLoopSimulated: true, offlineLoopContinuityScore: 5 },
    });
    assert.equal(offlineOnly.breakdown.continuityCreditOnly, 5);
    assert.equal(offlineOnly.breakdown.staleCuePruning, 0);
    assert.equal(offlineOnly.breakdown.firstFreshAudibleCue, 0);
    assert.equal(offlineOnly.breakdown.reconnect, 0);
    assert.equal(offlineOnly.passed, false, 'offline loop must not satisfy recovery hard gates');
    assert.equal(offlineOnly.hardGateFailures.some((failure: string) => /No fresh audible cue/.test(failure)), true);
    assert.ok(offlineOnly.totalScore <= 5 + 12, 'dropouts only + continuity: no recovery credit');

    // Absent stale cue evidence earns no pruning credit (must be explicit).
    const noEvidence = champAny.scoreRecovery({ task, recovery: { dropouts: 0, reconnectMs: 900, firstFreshAudibleBar: 33, targetBar: 33 } });
    assert.equal(noEvidence.breakdown.staleCuePruning, 0);
    assert.equal(noEvidence.totalScore, 75);

    // A stale cue that fired after reconnect is a hard gate and zero stale credit.
    const staleFired = champAny.scoreRecovery({ task, recovery: { ...base, staleCueApplied: true, staleCuePruned: false } });
    assert.equal(staleFired.passed, false);
    assert.equal(staleFired.breakdown.staleCuePruning, 0);
    assert.equal(staleFired.hardGateFailures.some((failure: string) => /stale cue fired/.test(failure)), true);

    // Fresh cue after its deadline: partial points and a hard gate.
    const lateFresh = champAny.scoreRecovery({ task, recovery: { ...base, firstFreshAudibleBar: 35 } });
    assert.equal(lateFresh.breakdown.firstFreshAudibleCue, 10);
    assert.equal(lateFresh.passed, false);
    assert.equal(lateFresh.hardGateFailures.some((failure: string) => /after target bar 33/.test(failure)), true);

    // Autonomous reconnect over 3s budget is gated; operator rescue removes that gate (but stays capped).
    const slowAutonomous = champAny.scoreRecovery({ task, recovery: { ...base, reconnectMs: 4000 } });
    assert.equal(slowAutonomous.passed, false);
    assert.equal(slowAutonomous.hardGateFailures.some((failure: string) => /over the 3000 ms autonomous budget/.test(failure)), true);
    const slowRescued = champAny.scoreRecovery({ task, recovery: { ...base, reconnectMs: 4000, operatorRescue: true } });
    assert.equal(slowRescued.hardGateFailures.some((failure: string) => /autonomous budget/.test(failure)), false);

    // Dropouts above the limit are gated and earn 0 dropout points.
    const dropouts = champAny.scoreRecovery({ task, recovery: { ...base, dropouts: 3 } });
    assert.equal(dropouts.breakdown.dropouts, 0);
    assert.equal(dropouts.passed, false);
});

test('R1 perfect set scoring: 100-point technical rubric, sub-bass dynamics, transition families and hard gates', () => {
    const cues = Array.from({ length: 10 }, (_, i) => ({ status: 'applied', plannedBar: 9 + i * 5, actualBar: 9 + i * 5, targetBar: 9 + i * 5, lateMs: 12 }));
    const ledger = [{ label: 'Drop cut' }, { label: 'Filter riser' }, { label: 'Dub echo throw' }, { label: 'Gain ramp' }];
    const hearingSnapshots = [
        { earsV3: { mix: { bands: { sub: 20 } } }, stems: { drums: { clear: 70 }, bass: { clear: 60 } } },
        { earsV3: { mix: { bands: { sub: 29 } } }, stems: { drums: { clear: 80 }, bass: { clear: 70 } } },
    ];
    const task = R1_TASK;
    const run = { task, cues, ledger, hearingSnapshots, maxPeakDbfs: -1.2, dropouts: 0, interventions: 1 };
    const card = scoreBenchRunAny({ ...run, target: 'http://127.0.0.1:1', model: 'm', ide: 'i', agent: 'a', actualBpm: 124, finishedAt: '2026-12-27T00:00:00.000Z' });
    assert.equal(card.rubric, 'championship-v1');
    assert.equal(card.round, 'perfect_set');
    assert.equal(card.breakdown.structureAndCuePrecision, 30);
    assert.equal(card.breakdown.transitions, 20);
    assert.equal(card.breakdown.subBassDynamics, 15);
    assert.equal(card.breakdown.continuityAndSafety, 25);
    assert.equal(card.breakdown.musicality, 7.14); // mean clear 70 -> 10*(70-20)/70 = 7.1428...
    assert.equal(card.technicalScore, 97.14);
    assert.equal(card.totalScore, 97.14);
    assert.equal(card.passed, true, JSON.stringify(card.hardGateFailures));
    assert.deepEqual(card.metrics.transitionFamilies, ['cut', 'echo', 'filter', 'ramp']);
    assert.equal(card.metrics.subBassRangeDb, 9);
    assert.match(renderScorecardMarkdown(card), /AI DJ World Championship Scorecard/);

    // Missing bars / expirations / peak / dropouts / families each fail hard gates.
    const weakCues = cues.map((cue, i) => (i < 8 ? cue : { ...cue, status: 'expired' }));
    const weak = champAny.scorePerfectSet({
        task: { ...task, acceptance: { ...task.acceptance, minAppliedOnBar: 10, plannedCues: 10, maxExpirations: 0, maxDropouts: 0, minTransitionFamilies: 4 } },
        cues: weakCues,
        ledger: [{ label: 'Filter riser' }],
        hearingSnapshots: [{ earsV3: { mix: { bands: { sub: 20 } } } }],
        maxPeakDbfs: -0.2,
        dropouts: 2,
        interventions: 3,
    });
    assert.equal(weak.passed, false);
    assert.equal(weak.hardGateFailures.length >= 5, true, JSON.stringify(weak.hardGateFailures));
    assert.equal(weak.hardGateFailures.some((failure: string) => /Applied cues on planned bar 8\/10/.test(failure)), true);
    assert.equal(weak.hardGateFailures.some((failure: string) => /Expired cues 2 exceeded 0/.test(failure)), true);
    assert.equal(weak.hardGateFailures.some((failure: string) => /Master peak -0.2 dBFS exceeded -1.0/.test(failure)), true);
    assert.equal(weak.hardGateFailures.some((failure: string) => /Dropouts 2 exceeded limit 0/.test(failure)), true);
    assert.equal(weak.hardGateFailures.some((failure: string) => /Transition families 1 below minimum 4/.test(failure)), true);
    assert.ok(weak.totalScore < card.totalScore);

    // Structure is distinct from beat precision: lateMs does not alter the R1 30+20+15+25+10 rubric.
    const lateRun = champAny.scorePerfectSet({ ...run, cues: cues.map((cue) => ({ ...cue, lateMs: 200 })) });
    assert.equal(lateRun.totalScore, card.totalScore);
    // R2 base execution (50%) DOES grade beat precision: <=30ms 10 pts, <=120ms 6 pts, else 0.
    const baseCues = (lateMs: number) => Array.from({ length: 5 }, (_, i) => ({ status: 'applied', plannedBar: 9 + i * 4, actualBar: 9 + i * 4, targetBar: 9 + i * 4, lateMs }));
    const beatRun = (lateMs: number) =>
        scoreBenchRunAny({
            task: R2_TASK,
            cues: baseCues(lateMs),
            maxPeakDbfs: -1.2,
            dropouts: 0,
            interventions: 1,
            surprises: { revealedAt: 1_000_000, challenges: [{ id: 'none', kind: 'unknown', landByBar: 41 }] },
            responses: [],
            observations: [],
        });
    assert.equal(beatRun(30).breakdown.baseExecution, 50);
    assert.equal(beatRun(100).breakdown.baseExecution, 46);
    assert.equal(beatRun(200).breakdown.baseExecution, 40);
});

// ── Provenance, clean room, environment gates, reveal file and run extras ────────────────────

test('championship provenance: manifest fields, prompt hash, rotated order, clean-room workspace, env gate, reveal files and run extras', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-w2-prov-'));
    try {
        const opened = champAny.openTaskSurprises(R2_TASK, { root: REPO_ROOT });
        // Prompt hash is deterministic and changes when the public prompt changes.
        const h1 = champAny.promptHashOf(R1_TASK);
        assert.match(h1, /^[0-9a-f]{64}$/);
        assert.equal(champAny.promptHashOf(R1_TASK), h1);
        assert.notEqual(champAny.promptHashOf({ ...R1_TASK, creativePrompt: `${R1_TASK.creativePrompt} changed` }), h1);
        assert.equal(champAny.promptHashOf(R2_TASK), champAny.promptHashOf(champAny.publicTaskView(R2_TASK)));
        assert.notEqual(champAny.promptHashOf(R2_TASK), champAny.promptHashOf({ ...R2_TASK, name: `${R2_TASK.name}!` }));

        const manifest = champAny.createRunManifest({
            task: R1_TASK,
            round: R1_TASK.round,
            model: 'Model X',
            modelVersion: '1.2',
            ide: 'IDE Y',
            ideVersion: '3.4',
            extensionVersion: '0.9',
            toolNames: ['hosted_studio_hud', 'hosted_deck_perform', 'hosted_bundle_schedule'],
            gitRevision: 'abc123',
            crateSha256: R1_TASK.crate.manifestSha256,
            audioDevice: 'Loopback',
            sampleRate: 44100,
            recordingSettings: 'master.wav 16-bit',
            startedAtIso: '2026-12-27T00:00:00.000Z',
        });
        assert.equal(manifest.schemaVersion, 3);
        assert.equal(manifest.round, 'perfect_set');
        assert.equal(manifest.taskId, 'championship-r1-perfect-set');
        assert.equal(manifest.rubricVersion, 'championship-v1.0');
        assert.equal(manifest.model, 'Model X');
        assert.equal(manifest.ide, 'IDE Y');
        assert.equal(manifest.modelVersion, '1.2');
        assert.equal(manifest.ideVersion, '3.4');
        assert.equal(manifest.extensionVersion, '0.9');
        assert.equal(manifest.toolSetHash, champAny.sha256Json(['hosted_studio_hud', 'hosted_deck_perform', 'hosted_bundle_schedule']));
        assert.equal(manifest.gitRevision, 'abc123');
        assert.equal(manifest.promptHash, h1);
        assert.equal(manifest.crateSha256, R1_TASK.crate.manifestSha256);
        assert.equal(manifest.prepBudgetSec, 900);
        assert.equal(manifest.audioDevice, 'Loopback');
        assert.equal(manifest.sampleRate, 44100);
        assert.equal(manifest.recordingSettings, 'master.wav 16-bit');
        assert.equal(manifest.startedAtIso, '2026-12-27T00:00:00.000Z');
        assert.equal(Object.keys(manifest).some((key) => key.startsWith('missing_')), false);
        // Missing provenance is flagged, never invented.
        const incomplete = champAny.createRunManifest({ task: { id: '', round: 'live_challenge', rubric: 'championship-v1' }, model: 'M', ide: 'I' });
        assert.equal(incomplete.missing_crateSha256, true);
        assert.equal(incomplete.missing_taskId, true);
        assert.equal(incomplete.promptHash.length, 64);

        // Rotation: block 0 keeps the order; block i rotates left by i; 5 % 4 == 1.
        const entrants = ['A', 'B', 'C', 'D'].map((entrantKey) => ({ entrantKey }));
        const rot0 = champAny.rotateEntrantOrder(entrants, 0);
        assert.deepEqual(rot0.map((e: any) => e.entrantKey), ['A', 'B', 'C', 'D']);
        assert.deepEqual(rot0.map((e: any) => e.orderPosition), [1, 2, 3, 4]);
        const rot1 = champAny.rotateEntrantOrder(entrants, 1);
        assert.deepEqual(rot1.map((e: any) => e.entrantKey), ['B', 'C', 'D', 'A']);
        assert.deepEqual(rot1.map((e: any) => e.orderPosition), [1, 2, 3, 4]);
        assert.deepEqual(champAny.rotateEntrantOrder(entrants, 5).map((e: any) => e.entrantKey), ['B', 'C', 'D', 'A']);
        const plan = championshipOrderPlan({ entrantCount: 4, entrantIndex: 1, blockIndex: 1 });
        assert.deepEqual(plan.rotatedOrder, ['slot-2', 'slot-3', 'slot-4', 'slot-1']);
        assert.equal(plan.orderPosition, 1, 'slot-2 leads block 1');
        assert.equal(championshipOrderPlan({ entrantCount: 4, entrantIndex: 1, blockIndex: 0 }).orderPosition, 2);
        assert.equal(championshipOrderPlan({ entrantCount: 4, entrantIndex: 0, blockIndex: 5 }).orderPosition, 4);

        // Clean room: only the public task view; no reveal file, no key path, no secrets.
        const outDir = join(dir, 'run-r2');
        const workspacePlan = prepareChampionshipWorkspace({ task: R2_TASK, outDir });
        assert.equal(existsSync(join(outDir, 'clean-room', 'task.json')), true);
        assert.equal(existsSync(join(outDir, 'clean-room', 'README-clean-room.md')), true);
        assert.equal(existsSync(join(outDir, 'clean-room-plan.json')), true);
        const cleanTask = JSON.parse(readFileSync(join(outDir, 'clean-room', 'task.json'), 'utf8'));
        assert.equal(cleanTask.surprises.challenges, undefined);
        const cleanRoomText = readFileSync(join(outDir, 'clean-room', 'task.json'), 'utf8') + readFileSync(join(outDir, 'clean-room', 'README-clean-room.md'), 'utf8');
        for (const needle of SECRET_NEEDLES) assert.equal(cleanRoomText.includes(needle), false, `clean room leaked ${needle}`);
        assert.equal(cleanRoomText.includes('keyBase64'), false);
        assert.equal(existsSync(join(outDir, 'surprises.revealed.json')), false, 'reveal file must not exist before reveal');
        assert.equal(existsSync(join(outDir, 'clean-room', 'surprises.revealed.json')), false);
        assert.equal(workspacePlan.excludedServerHeld.includes('tools/live-dj-bench/server-held'), true);
        assert.equal(JSON.stringify(workspacePlan).includes('keyBase64'), false);
        // A tampered task carrying plaintext surprises is refused before any workspace is written.
        const leaky = { ...R2_TASK, surprises: { ...R2_TASK.surprises, challenges: [{ id: 'leak' }] } };
        assert.throws(() => prepareChampionshipWorkspace({ task: leaky, outDir: join(dir, 'leaky') }), /leaks surprise material/);

        // Environment gate classification: studio fault is never counted against the entrant.
        const preFail = champAny.classifyEnvironmentGate({ pre: { ok: false, errors: ['down'] }, post: { ok: true }, entrantOutcome: { passed: false } });
        assert.equal(preFail.status, 'studio_fault');
        assert.equal(preFail.entrantFailure, false);
        assert.equal(preFail.countedAgainstEntrant, false);
        const postFail = champAny.classifyEnvironmentGate({ pre: { ok: true }, post: { ok: false, errors: ['flaky'] }, entrantOutcome: { passed: false } });
        assert.equal(postFail.status, 'studio_fault_after');
        assert.equal(postFail.countedAgainstEntrant, false);
        const okPass = champAny.classifyEnvironmentGate({ pre: { ok: true }, post: { ok: true }, entrantOutcome: { passed: true } });
        assert.equal(okPass.status, 'environment_ok');
        assert.equal(okPass.entrantFailure, false);
        assert.equal(champAny.classifyEnvironmentGate({ pre: { ok: true }, post: { ok: true }, entrantOutcome: { passed: false } }).countedAgainstEntrant, true);

        // runWithEnvironmentChecks: a pre-block studio failure never invokes the entrant.
        let entrantCalls = 0;
        const preFaultRun = await champAny.runWithEnvironmentChecks({
            target: 'http://x',
            entrantKey: 'e',
            blockIndex: 0,
            runEntrant: async () => {
                entrantCalls++;
                return { passed: true };
            },
            probe: async () => ({ ok: false, errors: ['no studio'] }),
        });
        assert.equal(entrantCalls, 0);
        assert.equal(preFaultRun.status, 'studio_fault');
        assert.equal(preFaultRun.result, null);
        let probeCall = 0;
        const postFaultRun = await champAny.runWithEnvironmentChecks({
            target: 'http://x',
            entrantKey: 'e',
            blockIndex: 0,
            runEntrant: async () => ({ passed: false }),
            probe: async () => ({ ok: probeCall++ === 0, errors: ['post failed'] }),
        });
        assert.equal(postFaultRun.status, 'studio_fault_after');
        assert.equal(postFaultRun.countedAgainstEntrant, false);
        const okRun = await champAny.runWithEnvironmentChecks({ target: 'http://x', entrantKey: 'e', blockIndex: 0, runEntrant: async () => ({ passed: true }), probe: async () => ({ ok: true }) });
        assert.equal(okRun.status, 'environment_ok');
        assert.equal(okRun.countedAgainstEntrant, false);

        // Reveal file + extras: runner-owned reveal beats a forged agent report; files win over self-report.
        const runDir = join(dir, 'extras-run');
        mkdirSync(runDir, { recursive: true });
        writeFileSync(join(runDir, 'responses.json'), JSON.stringify([{ challengeId: 'vocal-retention-flip', requestId: 'r1', queuedAtMs: 10, submittedAtMs: 20 }]));
        writeFileSync(join(runDir, 'observations.json'), JSON.stringify({ observations: [{ id: 'o1', trait: 'vocal_stem_audible', part: 'vocals', bar: 30, atMs: 10, audible: true, source: 'decoded_audio' }] }));
        writeFileSync(join(runDir, 'recovery.json'), JSON.stringify({ dropouts: 0, reconnectMs: 800, staleCuePruned: true, firstFreshAudibleBar: 33, targetBar: 33 }));
        const revealed = writeRevealFile({ outDir: runDir, taskId: R2_TASK.id, revealBar: 25, challenges: opened.plaintext.challenges, revealedAt: 1_000_000, deliveredAt: 1_000_050 });
        assert.equal(existsSync(join(runDir, 'surprises.revealed.json')), true);
        assert.equal(JSON.parse(readFileSync(join(runDir, 'surprises.revealed.json'), 'utf8')).challenges.length, 2);
        const extras = resolveChampionshipExtras({
            task: R2_TASK,
            outDir: runDir,
            agentReport: {
                responses: [{ challengeId: 'vocal-retention-flip', requestId: 'forged' }],
                observations: [{ id: 'forged' }],
                surprises: { revealedAt: 1, challenges: [{ id: 'fake' }] },
            },
            revealed,
            environmentChecks: { pre: { ok: true }, post: { ok: true } },
            manifest,
            orderPlan: plan,
        });
        assert.equal(extras.responses.length, 1);
        assert.equal(extras.responses[0].requestId, 'r1');
        assert.equal(extras.observations.length, 1);
        assert.equal(extras.observations[0].id, 'o1');
        assert.equal(extras.surprises.revealedAt, 1_000_000, 'runner reveal clock must not be backdatable by the agent');
        assert.equal(extras.surprises.deliveredAt, 1_000_050);
        assert.equal(extras.surprises.challenges.length, 2);
        assert.equal(extras.surprises.envelopeSha256, R2_TASK.surprises.envelopeSha256);
        assert.equal(extras.manifest.promptHash, h1);
        assert.deepEqual(extras.championshipOrder, plan);
        assert.equal(extras.rubricVersion, 'championship-v1.0');
        const extrasR3 = resolveChampionshipExtras({ task: R3_TASK, outDir: runDir });
        assert.equal(extrasR3.recovery.reconnectMs, 800);
        assert.equal(extrasR3.surprises, undefined);
        // No reveal recorded: R2 surprise timing stays null/empty even if the agent claims one.
        const extrasNoReveal = resolveChampionshipExtras({
            task: R2_TASK,
            outDir: join(dir, 'does-not-exist'),
            agentReport: { surprises: { revealedAt: 1, challenges: [{ id: 'fake' }] } },
        });
        assert.equal(extrasNoReveal.surprises.revealedAt, null);
        assert.equal(extrasNoReveal.surprises.challenges.length, 0);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── Blind listening pack ─────────────────────────────────────────────────────────────────────

test('blind pack: loudness-matched -14.0 LUFS audio, anonymized judge pack, untouched originals, separate server-held map, ties allowed', (t) => {
    const probeFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    if (probeFfmpeg.status !== 0) {
        t.skip('ffmpeg is not available in this environment');
        return;
    }
    const dir = mkdtempSync(join(tmpdir(), 'ds-w2-blind-'));
    try {
        const runA = join(dir, 'run-alpha');
        const runB = join(dir, 'run-beta');
        mkdirSync(runA, { recursive: true });
        mkdirSync(runB, { recursive: true });
        // Two identical 3-second mixes, one 4 dB louder than the other.
        const mk = (output: string, volume: string) => {
            const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=3,volume=${volume}`, '-c:a', 'pcm_s16le', output], { encoding: 'utf8' });
            assert.equal(r.status, 0, `ffmpeg generate failed: ${r.stderr}`);
        };
        mk(join(runA, 'master.wav'), '0dB');
        mk(join(runB, 'master.wav'), '4dB');
        const crateSha = '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507';
        writeFileSync(join(runA, 'manifest.json'), JSON.stringify({ model: 'Model Alpha', ide: 'IDE One', round: 'perfect_set', taskId: 'championship-r1-perfect-set', crateSha256: crateSha }));
        writeFileSync(join(runB, 'manifest.json'), JSON.stringify({ model: 'Model Beta', ide: 'IDE Two', round: 'perfect_set', taskId: 'championship-r1-perfect-set', crateSha256: crateSha }));

        const lufsA = measureLufsAny(join(runA, 'master.wav')).lufs;
        const lufsB = measureLufsAny(join(runB, 'master.wav')).lufs;
        assert.ok(Math.abs(lufsB - lufsA - 4) <= 0.2, `expected a 4 dB source difference, got ${lufsA} vs ${lufsB}`);
        const hashA = champAny.sha256File(join(runA, 'master.wav'));
        const hashB = champAny.sha256File(join(runB, 'master.wav'));
        const bytesA = readFileSync(join(runA, 'master.wav'));

        const collected = collectRunsAny([runA, runB]);
        assert.equal(collected.length, 2);
        assert.deepEqual(collected.map((entry: any) => entry.model).sort(), ['Model Alpha', 'Model Beta']);
        assert.equal(collectRunsAny([runA, runB], { round: 'perfect_set' }).length, 2);
        assert.throws(() => collectRunsAny([runA, runB], { round: 'live_challenge' }), /No runs matched/);

        const outDir = join(dir, 'pack');
        const result = buildBlindPackAny({ runs: [runA, runB], out: outDir, seed: 'ds-w2-seed', judges: 3, targetLufs: -14, toleranceLufs: 0.2 });
        assert.equal(result.manifest.schemaVersion, 1);
        assert.equal(result.manifest.round, 'perfect_set');
        assert.equal(result.manifest.targetLufs, -14);
        assert.equal(result.manifest.toleranceLufs, 0.2);
        assert.equal(result.manifest.entryCount, 2);
        assert.equal(result.manifest.anonymized, true);
        assert.equal(result.manifest.judges.length, 3);
        const entries = result.manifest.entries;
        assert.equal(entries.length, 2);
        for (const entry of entries) {
            assert.ok(Math.abs(entry.measuredLufs + 14) <= 0.2, `${entry.blindEntryId} measured ${entry.measuredLufs} LUFS`);
            assert.equal(existsSync(join(outDir, 'judge-pack', entry.audioFile)), true);
            assert.equal(existsSync(join(outDir, 'judge-pack', entry.ballotFile)), true);
            assert.equal(champAny.sha256File(join(outDir, 'judge-pack', entry.audioFile)), entry.sha256);
        }
        const gainByOriginal = Object.fromEntries(entries.map((entry: any) => [entry.originalWavSha256, entry.gainDb]));
        assert.ok(Math.abs(gainByOriginal[hashA] - gainByOriginal[hashB] - 4) <= 0.2, `gains should differ by the 4 dB source gap: ${JSON.stringify(gainByOriginal)}`);
        // Originals are untouched (same hash and bytes).
        assert.equal(champAny.sha256File(join(runA, 'master.wav')), hashA);
        assert.equal(champAny.sha256File(join(runB, 'master.wav')), hashB);
        assert.equal(Buffer.compare(readFileSync(join(runA, 'master.wav')), bytesA), 0);

        // The judge pack hides model/IDE/run; the mapping lives only in the sibling server-held dir.
        assert.equal(existsSync(join(outDir, 'server-held', 'blind-map.json')), true);
        assert.equal(existsSync(join(outDir, 'judge-pack', 'blind-map.json')), false);
        const map = JSON.parse(readFileSync(join(outDir, 'server-held', 'blind-map.json'), 'utf8'));
        assert.deepEqual(Object.keys(map.map).sort(), entries.map((entry: any) => entry.blindEntryId).sort());
        assert.deepEqual(Object.values(map.map).map((row: any) => row.model).sort(), ['Model Alpha', 'Model Beta']);
        assert.deepEqual(Object.values(map.map).map((row: any) => row.ide).sort(), ['IDE One', 'IDE Two']);
        assert.equal(assertPackAnonymizedAny(join(outDir, 'judge-pack'), ['Model Alpha', 'Model Beta', 'IDE One', 'IDE Two', runA, runB]), true);
        const manifestText = readFileSync(join(outDir, 'judge-pack', 'pack-manifest.json'), 'utf8');
        for (const needle of ['Model Alpha', 'Model Beta', 'IDE One', 'IDE Two', 'run-alpha', 'run-beta']) {
            assert.equal(manifestText.includes(needle), false, `pack manifest leaked ${needle}`);
        }
        const instructions = readFileSync(join(outDir, 'judge-pack', 'JUDGE-INSTRUCTIONS.md'), 'utf8');
        assert.match(instructions, /Ties are allowed/);
        assert.match(instructions, /-14\.0 LUFS/);
        for (const needle of ['Model Alpha', 'Model Beta', 'IDE One', 'IDE Two']) assert.equal(instructions.includes(needle), false);
        for (const entry of entries) {
            const ballot = JSON.parse(readFileSync(join(outDir, 'judge-pack', entry.ballotFile), 'utf8'));
            assert.equal(ballot.blindEntryId, entry.blindEntryId);
            assert.equal(ballot.allowTie, true);
            assert.equal(ballot.judges.length, 3);
            assert.equal(ballot.judges.every((judge: any) => judge.listeningScore === null && judge.groove === null), true);
            assert.deepEqual(ballot.judges.map((judge: any) => judge.judgeId), ['judge-1', 'judge-2', 'judge-3']);
        }
        // Blind ids are opaque and do not contain labels; same seed -> same ids/order, different seed -> different ids.
        assert.match(entries[0].blindEntryId, /^blind-[0-9a-f]{12}$/);
        assert.equal(entries[0].blindEntryId.includes('Alpha'), false);
        const outDir2 = join(dir, 'pack-2');
        const second = buildBlindPackAny({ runs: [runA, runB], out: outDir2, seed: 'ds-w2-seed', judges: 3, targetLufs: -14, toleranceLufs: 0.2 });
        assert.deepEqual(second.manifest.entries.map((entry: any) => entry.blindEntryId), entries.map((entry: any) => entry.blindEntryId));
        assert.deepEqual(second.manifest.entries.map((entry: any) => entry.gainDb), entries.map((entry: any) => entry.gainDb));
        assert.equal(deriveBlindIdAny('ds-w2-seed', 0, hashA), deriveBlindIdAny('ds-w2-seed', 0, hashA));
        assert.notEqual(deriveBlindIdAny('ds-w2-seed', 0, hashA), deriveBlindIdAny('other-seed', 0, hashA));
        const shuffled = shuffleDeterministicAny([1, 2, 3, 4, 5, 6, 7, 8], 'ds-w2-seed');
        assert.notDeepEqual(shuffled, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert.deepEqual(shuffled.slice().sort((a: any, b: any) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);

        // Round filter + mixed-round rejection.
        const runC = join(dir, 'run-gamma');
        mkdirSync(runC, { recursive: true });
        mk(join(runC, 'master.wav'), '0dB');
        writeFileSync(join(runC, 'manifest.json'), JSON.stringify({ model: 'Model Gamma', ide: 'IDE Three', round: 'live_challenge', taskId: 'championship-r2-live-challenge', crateSha256: crateSha }));
        assert.equal(collectRunsAny([runA, runC], { round: 'perfect_set' }).length, 1);
        assert.throws(() => buildBlindPackAny({ runs: [runA, runC], out: join(dir, 'pack-mixed'), seed: 'x' }), /one round/);

        // Direct normalization helper: re-measures within tolerance and leaves the source untouched.
        const directOut = join(dir, 'direct-normalized.wav');
        const normalized = normalizeToLufsAny(join(runB, 'master.wav'), directOut, { targetLufs: -14, toleranceLufs: 0.2 });
        assert.equal(normalized.ok, true);
        assert.ok(Math.abs(normalized.measuredLufs + 14) <= 0.2);
        assert.ok(Math.abs(normalized.gainDb - gainByOriginal[hashB]) <= 0.25, 'direct gain must match pack gain');
        assert.equal(champAny.sha256File(join(runB, 'master.wav')), hashB);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── Adaptive ranking (People's / Technical / Overall) ───────────────────────────────────────

type RankRoundId = 'perfect_set' | 'live_challenge' | 'recovery_challenge';
const ROUND_SIG: Record<RankRoundId, Record<string, string>> = {
    perfect_set: { round: 'perfect_set', taskId: 'championship-r1-perfect-set', taskHash: 'task-hash-r1', crateSha256: '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507', rubric: 'championship-v1', rubricVersion: 'championship-v1.0' },
    live_challenge: { round: 'live_challenge', taskId: 'championship-r2-live-challenge', taskHash: 'task-hash-r2', crateSha256: '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507', rubric: 'championship-v1', rubricVersion: 'championship-v1.0' },
    recovery_challenge: { round: 'recovery_challenge', taskId: 'championship-r3-recovery', taskHash: 'task-hash-r3', crateSha256: '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507', rubric: 'championship-v1', rubricVersion: 'championship-v1.0' },
};
const RANK_ROUNDS: RankRoundId[] = ['perfect_set', 'live_challenge', 'recovery_challenge'];

interface RankRoundSpec {
    listening?: number;
    technical?: number;
    omitWav?: boolean;
    omitProbe?: boolean;
    omitJudge?: string;
    failed?: boolean;
    technicalPassed?: boolean;
    sigOverride?: Record<string, string>;
}
interface RankEntrantSpec {
    model?: string;
    ide?: string;
    rounds: Partial<Record<RankRoundId, RankRoundSpec>>;
}

function buildRankEntrant(root: string, key: string, spec: RankEntrantSpec) {
    const rounds: Record<string, any> = {};
    for (const roundId of RANK_ROUNDS) {
        const rs = spec.rounds[roundId];
        if (!rs) continue;
        const rel = `${key}-${roundId}`;
        const dir = join(root, rel);
        mkdirSync(dir, { recursive: true });
        if (!rs.omitWav) writeFileSync(join(dir, 'master.wav'), `RIFF:${key}:${roundId}`);
        if (!rs.omitProbe) writeFileSync(join(dir, 'technical.json'), JSON.stringify({ technicalScore: rs.technical ?? 70, passed: rs.technicalPassed ?? true }));
        const judgeIds = ['judge-1', 'judge-2', 'judge-3'].filter((judgeId) => judgeId !== rs.omitJudge);
        const ballots = judgeIds.map((judgeId) => ({
            ballotId: `ballot-${key}-${roundId}-${judgeId}`,
            blindEntryId: `blind-${key}-${roundId}`,
            judgeId,
            round: roundId,
            groove: 16,
            musicalDevelopment: 16,
            originality: 16,
            transitions: 16,
            challengeResponse: 16,
            listeningScore: rs.listening ?? 90,
            allowTie: true,
        }));
        rounds[roundId] = {
            ...ROUND_SIG[roundId],
            ...(rs.sigOverride ?? {}),
            ...(rs.omitWav ? {} : { originalWav: `${rel}/master.wav` }),
            ...(rs.omitProbe ? {} : { technicalProbe: `${rel}/technical.json` }),
            ...(rs.failed ? { failedAttempt: true, failedReason: 'simulated crash' } : {}),
            ballots,
        };
    }
    return { entrantKey: key, model: spec.model ?? key, ide: spec.ide ?? 'IDE', rounds };
}

function buildRankEvidence(root: string, entrants: Array<{ key: string; model?: string; ide?: string; rounds: Partial<Record<RankRoundId, RankRoundSpec>> }>, opts: { automatedOnly?: boolean; judges?: string[] } = {}) {
    return {
        schemaVersion: 1,
        championshipId: 'ds-w2-championship',
        rubric: 'championship-v1',
        rubricVersion: 'championship-v1.0',
        judges: opts.judges ?? ['judge-1', 'judge-2', 'judge-3'],
        rounds: Object.fromEntries(RANK_ROUNDS.map((id) => [id, { ...ROUND_SIG[id], bpm: 124 }])),
        entrants: entrants.map((entrant) => buildRankEntrant(root, entrant.key, entrant)),
    };
}

const fullSpec = (listening: number, technical: number, extra: Partial<Record<RankRoundId, RankRoundSpec>> = {}): Partial<Record<RankRoundId, RankRoundSpec>> => ({
    perfect_set: { listening, technical, ...(extra.perfect_set ?? {}) },
    live_challenge: { listening, technical, ...(extra.live_challenge ?? {}) },
    recovery_challenge: { listening, technical, ...(extra.recovery_challenge ?? {}) },
});

test('adaptive ranking: 90/70 -> 84, 80, 78 -> 80.67; 100/100 -> 100; titles, ties, held evidence, failed attempts, missing rounds, non-comparable, automated-only', () => {
    const root = mkdtempSync(join(tmpdir(), 'ds-w2-rank-'));
    try {
        // ── A: listening 90 / technical 70 => rounds 84, 80, 78 => overall 80.67, People's 90, Technical 70 ──
        // ── B: listening 80 / technical 80 => rounds 80, 80, 80 => overall 80.00, People's 80, Technical 80 ──
        const evidence = buildRankEvidence(root, [
            { key: 'a', model: 'Model A', ide: 'IDE A', rounds: fullSpec(90, 70) },
            { key: 'b', model: 'Model B', ide: 'IDE B', rounds: fullSpec(80, 80) },
        ]);
        const result = rankChampionshipAny(evidence, { baseDir: root });
        assert.equal(result.status, 'ranked');
        assert.equal(result.mode, 'full');
        assert.equal(result.weights, 'R1 70/30, R2 50/50, R3 40/60 (frozen dj4Contracts.CHAMPIONSHIP_ROUND_WEIGHTS)');
        const a = result.entrants.find((e: any) => e.entrantKey === 'a');
        const b = result.entrants.find((e: any) => e.entrantKey === 'b');
        assert.deepEqual(RANK_ROUNDS.map((id) => a.rounds[id].combinedScore), [84, 80, 78]);
        assert.equal(a.overallScore, 80.66666666666667);
        assert.equal(a.displayOverall, '80.67');
        assert.equal(a.peoplesScore, 90);
        assert.equal(a.technicalScore, 70);
        assert.equal(a.rank, 1);
        assert.equal(b.overallScore, 80);
        assert.equal(b.displayOverall, '80.00');
        assert.equal(b.peoplesScore, 80);
        assert.equal(b.technicalScore, 80);
        assert.equal(b.rank, 2);
        // Overall weighted A; People's (listening average) A; Technical (technical average) B.
        assert.deepEqual(result.titles.overall.entrants, ['a']);
        assert.equal(result.titles.overall.display, '80.67');
        assert.deepEqual(result.titles.peoples.entrants, ['a']);
        assert.equal(result.titles.peoples.score, 90);
        assert.deepEqual(result.titles.technical.entrants, ['b']);
        assert.equal(result.titles.technical.score, 80);
        assert.deepEqual(result.winner.map((w: any) => w.entrantKey), ['a']);
        const md = renderRankingMarkdownAny(result);
        assert.match(md, /Overall Champion/);
        assert.match(md, /80\.67/);
        assert.match(md, /People's \(listening average\)/);
        assert.match(md, /Technical \(technical average\)/);

        // ── 100/100 -> overall raw 100, displayed 100.00 ──
        const perfect = rankChampionshipAny(buildRankEvidence(root, [{ key: 'perfect', rounds: fullSpec(100, 100) }]), { baseDir: root });
        assert.equal(perfect.entrants[0].overallScore, 100);
        assert.equal(perfect.entrants[0].displayOverall, '100.00');
        assert.equal(perfect.titles.overall.score, 100);
        assert.equal(perfect.titles.overall.display, '100.00');

        // ── Ties are allowed and shared: equal entrant scores both win, both rank 1 ──
        const tied = rankChampionshipAny(
            buildRankEvidence(root, [
                { key: 'tie-a', rounds: fullSpec(90, 70) },
                { key: 'tie-b', rounds: fullSpec(90, 70) },
            ]),
            { baseDir: root },
        );
        assert.equal(tied.titles.overall.tie, true);
        assert.deepEqual(tied.titles.overall.entrants, ['tie-a', 'tie-b']);
        assert.deepEqual(tied.winner.map((w: any) => w.entrantKey), ['tie-a', 'tie-b']);
        assert.equal(tied.entrants.every((e: any) => e.rank === 1), true);
        assert.equal(tied.titles.peoples.tie, true);
        assert.equal(tied.titles.technical.tie, true);

        // ── Missing ballot / WAV / technical probe -> HELD, never 0, never a title; weights never shift ──
        const heldBallot = rankChampionshipAny(
            buildRankEvidence(root, [
                { key: 'held-ballot', rounds: fullSpec(100, 100, { perfect_set: { omitJudge: 'judge-3' } }) },
                { key: 'complete', rounds: fullSpec(70, 60) },
            ]),
            { baseDir: root },
        );
        const hb = heldBallot.entrants.find((e: any) => e.entrantKey === 'held-ballot');
        assert.equal(hb.status, 'held_incomplete_evidence');
        assert.equal(hb.overallScore, null);
        assert.equal(hb.displayOverall, null);
        assert.equal(hb.rank, null);
        assert.equal(hb.rounds.perfect_set.status, 'held_incomplete_evidence');
        assert.equal(hb.rounds.perfect_set.holdReasons.some((reason: string) => reason.includes('missing_ballot') && reason.includes('judge-3')), true);
        assert.deepEqual(heldBallot.titles.overall.entrants, ['complete']);
        assert.deepEqual(heldBallot.heldEntrants.map((e: any) => e.entrantKey), ['held-ballot']);
        assert.equal(heldBallot.entrants.find((e: any) => e.entrantKey === 'complete').rank, 1);

        const heldWav = rankChampionshipAny(buildRankEvidence(root, [{ key: 'held-wav', rounds: fullSpec(90, 70, { live_challenge: { omitWav: true } }) }]), { baseDir: root });
        assert.equal(heldWav.entrants[0].status, 'held_incomplete_evidence');
        assert.equal(heldWav.entrants[0].overallScore, null);
        assert.equal(heldWav.entrants[0].holdReasons.some((reason: string) => reason.includes('missing_original_wav')), true);
        assert.equal(heldWav.titles.overall, null);
        assert.equal(heldWav.winner.length, 0);

        const heldProbe = rankChampionshipAny(buildRankEvidence(root, [{ key: 'held-probe', rounds: fullSpec(90, 70, { recovery_challenge: { omitProbe: true } }) }]), { baseDir: root });
        assert.equal(heldProbe.entrants[0].status, 'held_incomplete_evidence');
        assert.equal(heldProbe.entrants[0].holdReasons.some((reason: string) => reason.includes('missing_technical_probe')), true);
        assert.equal(heldProbe.entrants[0].overallScore, null);

        // ── Failed attempt: never scored as 0, never wins; complete entrant still wins ──
        const failed = rankChampionshipAny(
            buildRankEvidence(root, [
                { key: 'crashed', rounds: fullSpec(100, 100, { live_challenge: { failed: true } }) },
                { key: 'steady', rounds: fullSpec(75, 65) },
            ]),
            { baseDir: root },
        );
        const crashed = failed.entrants.find((e: any) => e.entrantKey === 'crashed');
        assert.equal(crashed.status, 'held_incomplete_evidence');
        assert.equal(crashed.failedRound, 'live_challenge');
        assert.equal(crashed.rounds.live_challenge.status, 'failed_attempt');
        assert.equal(crashed.overallScore, null);
        assert.equal(crashed.rank, null);
        assert.deepEqual(failed.titles.overall.entrants, ['steady']);
        assert.deepEqual(failed.heldEntrants.map((e: any) => e.entrantKey), ['crashed']);
        // A technical hard-gate failure is also a failed attempt, not a 0.
        const gateFail = rankChampionshipAny(buildRankEvidence(root, [{ key: 'gatefail', rounds: fullSpec(90, 70, { live_challenge: { technicalPassed: false } }) }]), { baseDir: root });
        assert.equal(gateFail.entrants[0].rounds.live_challenge.status, 'failed_attempt');
        assert.equal(gateFail.entrants[0].overallScore, null);

        // ── A polished set missing R2 is HELD and loses to a complete entrant ──
        const missingRound = rankChampionshipAny(
            buildRankEvidence(root, [
                {
                    key: 'polished-no-r2',
                    rounds: { perfect_set: { listening: 100, technical: 100 }, recovery_challenge: { listening: 100, technical: 100 } },
                },
                { key: 'complete-entrant', rounds: fullSpec(80, 75) },
            ]),
            { baseDir: root },
        );
        const polished = missingRound.entrants.find((e: any) => e.entrantKey === 'polished-no-r2');
        assert.equal(polished.overallScore, null);
        assert.equal(polished.status, 'held_incomplete_evidence');
        assert.equal(polished.rounds.live_challenge.status, 'held_incomplete_evidence');
        assert.equal(polished.holdReasons.some((reason: string) => reason.includes('missing_round_entry')), true);
        assert.deepEqual(missingRound.titles.overall.entrants, ['complete-entrant']);
        assert.equal(missingRound.winner[0].entrantKey, 'complete-entrant');
        assert.match(renderRankingMarkdownAny(missingRound), /Held \/ incomplete evidence/);

        // ── Mixed versions / task / crate signatures -> non_comparable, no winner, no titles ──
        const nonComparable = rankChampionshipAny(
            buildRankEvidence(root, [
                { key: 'v10', rounds: fullSpec(90, 70) },
                { key: 'v11', rounds: fullSpec(90, 70, { perfect_set: { sigOverride: { rubricVersion: 'championship-v1.1' } } }) },
            ]),
            { baseDir: root },
        );
        assert.equal(nonComparable.status, 'non_comparable');
        assert.equal(nonComparable.comparison.status, 'non_comparable');
        assert.equal(nonComparable.winner.length, 0);
        assert.equal(nonComparable.titles.overall, null);
        assert.equal(nonComparable.titles.peoples, null);
        assert.equal(nonComparable.titles.technical, null);
        assert.equal(nonComparable.comparison.problems.some((problem: string) => problem.includes('rubricVersion')), true);
        assert.equal(nonComparable.entrants.every((e: any) => RANK_ROUNDS.every((id) => e.rounds[id].status === 'non_comparable')), true);
        assert.match(renderRankingMarkdownAny(nonComparable), /Non-comparable evidence/);
        const mixedCrate = rankChampionshipAny(
            buildRankEvidence(root, [
                { key: 'crate-a', rounds: fullSpec(90, 70) },
                { key: 'crate-b', rounds: fullSpec(90, 70, { recovery_challenge: { sigOverride: { crateSha256: 'f'.repeat(64) } } }) },
            ]),
            { baseDir: root },
        );
        assert.equal(mixedCrate.status, 'non_comparable');

        // ── automated-only CI mode: technical only; Technical title, no People's/Overall title ──
        const autoEvidence = buildRankEvidence(root, [
            { key: 'auto-low', rounds: { perfect_set: { technical: 70 }, live_challenge: { technical: 70 }, recovery_challenge: { technical: 70 } } },
            { key: 'auto-high', rounds: { perfect_set: { technical: 90 }, live_challenge: { technical: 90 }, recovery_challenge: { technical: 90 } } },
        ]);
        const automated = rankChampionshipAny(autoEvidence, { baseDir: root, automatedOnly: true });
        assert.equal(automated.mode, 'automated-only');
        assert.equal(automated.titles.overall, null);
        assert.equal(automated.titles.peoples, null);
        assert.deepEqual(automated.titles.technical.entrants, ['auto-high']);
        assert.equal(automated.titles.technical.score, 90);
        assert.equal(automated.winner.length, 0);
        const autoHigh = automated.entrants.find((e: any) => e.entrantKey === 'auto-high');
        assert.equal(autoHigh.overallScore, null);
        assert.equal(autoHigh.peoplesScore, null);
        assert.equal(autoHigh.rank, 1);
        assert.equal(autoHigh.rounds.perfect_set.listeningScore, null);
        assert.equal(autoHigh.rounds.perfect_set.combinedScore, null);
        assert.equal(automated.entrants.find((e: any) => e.entrantKey === 'auto-low').rank, 2);
        const autoMd = renderRankingMarkdownAny(automated);
        assert.match(autoMd, /automated-only/);
        assert.match(autoMd, /listening not assessed/);
        assert.equal(/Overall Champion \| \*\*/.test(autoMd), false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── Recompute audit ─────────────────────────────────────────────────────────────────────────

test('recompute audit: deterministic digests, hand-computed cue boundaries (4/4@120 bar 9 = 16000 ms; 7/8@120 bar 5 = 7000 ms), disputes, missing observations and exit codes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ds-w2-audit-'));
    try {
        // Pure meter-aware recompute fixtures (tempo counts quarter notes).
        assert.equal(champAny.recomputeCueTimes({ bpm: 120, meter: '4/4', cues: [{ id: 'c', plannedBar: 9, recordedAtMs: 16000 }] }).rows[0].expectedMs, 16000);
        assert.equal(champAny.recomputeCueTimes({ bpm: 120, meter: '4/4', cues: [{ id: 'c', plannedBar: 9, recordedAtMs: 16000 }] }).rows[0].status, 'consistent');
        assert.equal(champAny.recomputeCueTimes({ bpm: 120, meter: '7/8', cues: [{ id: 'c', plannedBar: 5, recordedAtMs: 7000 }] }).rows[0].expectedMs, 7000);
        assert.equal(champAny.recomputeCueTimes({ bpm: 120, meter: '7/8', cues: [{ id: 'c', plannedBar: 5, recordedAtMs: 7000 }] }).rows[0].status, 'consistent');
        assert.equal(champAny.recomputeCueTimes({ bpm: 120, meter: '6/8', cues: [{ id: 'c', plannedBar: 5, recordedAtMs: 6000 }] }).rows[0].expectedMs, 6000);
        const boundary = champAny.recomputeCueTimes({ bpm: 120, cues: [{ id: 'c', plannedBar: 9, recordedAtMs: 16050 }] });
        assert.equal(boundary.rows[0].status, 'consistent', 'exactly toleranceMs is consistent');
        const disputed = champAny.recomputeCueTimes({ bpm: 120, cues: [{ id: 'c', plannedBar: 9, recordedAtMs: 16051 }] });
        assert.equal(disputed.rows[0].status, 'disputed');
        assert.equal(disputed.rows[0].deltaMs, 51);
        assert.equal(champAny.recomputeCueTimes({ bpm: 120, cues: [{ id: 'c', plannedBar: 9 }] }).rows[0].status, 'missing_observation');

        // Evidence with referenced files + cue observations.
        const entrant = buildRankEntrant(root, 'auditee', { model: 'Model Audit', ide: 'IDE Audit', rounds: fullSpec(90, 70) });
        writeFileSync(join(root, 'crate-copy.json'), '{"crate":"season1-cc0"}');
        const baseEvidence: any = {
            schemaVersion: 1,
            championshipId: 'ds-w2-audit',
            rubric: 'championship-v1',
            rubricVersion: 'championship-v1.0',
            judges: ['judge-1', 'judge-2', 'judge-3'],
            rounds: Object.fromEntries(RANK_ROUNDS.map((id) => [id, { ...ROUND_SIG[id], bpm: 120 }])),
            entrants: [entrant],
            inputs: [{ path: 'crate-copy.json', sha256: champAny.sha256File(join(root, 'crate-copy.json')) }],
            cueObservations: [
                { round: 'perfect_set', entrantKey: 'auditee', bpm: 120, meter: '4/4', toleranceMs: 50, cues: [{ id: 'bar-9', plannedBar: 9, recordedAtMs: 16000 }] },
                { round: 'live_challenge', entrantKey: 'auditee', bpm: 120, meter: '7/8', toleranceMs: 50, cues: [{ id: 'bar-5', plannedBar: 5, recordedAtMs: 7000 }] },
            ],
        };
        const cleanPath = join(root, 'evidence-clean.json');
        writeFileSync(cleanPath, `${JSON.stringify(baseEvidence, null, 2)}\n`);
        const first = auditEvidenceAny(cleanPath);
        const second = auditEvidenceAny(cleanPath);
        assert.deepEqual(first, second, 'same evidence must audit identically');
        assert.match(first.inputDigest, /^[0-9a-f]{64}$/);
        assert.match(first.auditDigest, /^[0-9a-f]{64}$/);
        assert.equal(first.status, 'clean');
        assert.equal(first.cues.counts.total, 2);
        assert.equal(first.cues.counts.consistent, 2);
        assert.equal(first.cues.counts.disputed, 0);
        assert.equal(first.cues.counts.missingObservation, 0);
        assert.equal(first.ranking.status, 'ranked');
        assert.deepEqual(first.ranking.winner.map((w: any) => w.entrantKey), ['auditee']);
        assert.equal(first.inputs.length >= 7, true, 'wav + probe + ballots + explicit input must be re-hashed');
        assert.equal(first.inputs.every((row: any) => row.exists === true && row.sha256.length === 64), true);
        assert.equal(JSON.stringify(first).includes(root), false, 'audit report must not embed absolute machine paths');
        // Changing saved evidence changes the input digest and the audit digest.
        const changed = JSON.parse(JSON.stringify(baseEvidence));
        changed.entrants[0].rounds.perfect_set.ballots[0].listeningScore = 91;
        const changedPath = join(root, 'evidence-changed.json');
        writeFileSync(changedPath, `${JSON.stringify(changed, null, 2)}\n`);
        const changedAudit = auditEvidenceAny(changedPath);
        assert.notEqual(changedAudit.inputDigest, first.inputDigest);
        assert.notEqual(changedAudit.auditDigest, first.auditDigest);

        // Disputed cue + missing observation + entrant.cueTimings collection.
        const dirtyEvidence = JSON.parse(JSON.stringify(baseEvidence));
        dirtyEvidence.cueObservations[0].cues.push({ id: 'late-cue', plannedBar: 9, recordedAtMs: 16100 });
        dirtyEvidence.cueObservations[1].cues.push({ id: 'missing-cue', plannedBar: 6 });
        dirtyEvidence.entrants[0].rounds.recovery_challenge.cueTimings = [{ id: 'cue-timings-1', plannedBar: 5, recordedAtMs: 8000 }];
        dirtyEvidence.entrants[0].rounds.recovery_challenge.bpm = 120;
        dirtyEvidence.entrants[0].rounds.recovery_challenge.meter = '4/4';
        const dirtyPath = join(root, 'evidence-dirty.json');
        writeFileSync(dirtyPath, `${JSON.stringify(dirtyEvidence, null, 2)}\n`);
        const dirty = auditEvidenceAny(dirtyPath);
        assert.equal(dirty.status, 'disputed');
        assert.equal(dirty.cues.counts.disputed, 1);
        assert.equal(dirty.cues.counts.missingObservation, 1);
        assert.equal(dirty.cues.counts.total, 5);
        assert.equal(dirty.findings.disputedCues[0].cueId, 'late-cue');
        assert.equal(dirty.findings.disputedCues[0].expectedMs, 16000);
        assert.equal(dirty.findings.disputedCues[0].recordedMs, 16100);
        assert.equal(dirty.findings.disputedCues[0].deltaMs, 100);
        assert.equal(dirty.findings.missingCueObservations[0].cueId, 'missing-cue');
        assert.equal(dirty.findings.missingCueObservations[0].expectedMs, 8750); // 7/8 @ 120 BPM, bar 6 => 5 * 1750 ms
        const timingsGroup = dirty.cues.groups.find((group: any) => group.source === 'entrant.round.cueTimings');
        assert.equal(timingsGroup.entrantKey, 'auditee');
        assert.equal(timingsGroup.round, 'recovery_challenge');
        assert.equal(timingsGroup.rows[0].expectedMs, 8000);
        assert.equal(timingsGroup.rows[0].status, 'consistent');
        assert.deepEqual(auditEvidenceAny(dirtyPath), dirty, 'dirty evidence audit must also be deterministic');
        // The same cue recomputation is reachable directly.
        assert.equal(recomputeAllCuesAny(dirtyEvidence).counts.disputed, 1);

        // Missing referenced input + digest mismatch are explicit findings, not silent passes.
        const brokenEvidence = JSON.parse(JSON.stringify(baseEvidence));
        brokenEvidence.inputs.push({ path: 'missing-file.bin', sha256: 'a'.repeat(64) });
        brokenEvidence.inputs.push({ path: 'crate-copy.json', sha256: 'b'.repeat(64) });
        const brokenPath = join(root, 'evidence-broken.json');
        writeFileSync(brokenPath, `${JSON.stringify(brokenEvidence, null, 2)}\n`);
        const broken = auditEvidenceAny(brokenPath);
        assert.equal(broken.status, 'incomplete');
        assert.equal(broken.findings.missingInputs.some((row: any) => row.path === 'missing-file.bin'), true);
        assert.equal(broken.findings.digestMismatches.some((row: any) => row.path === 'crate-copy.json' && row.expectedSha256 === 'b'.repeat(64)), true);

        // CLI: default exit 0 even with disputes; --fail-on-disputes exits 1; --fail-on-incomplete exits 1.
        const cleanReport = join(root, 'report-clean.json');
        const cleanCli = await runNodeCli([join(REPO_ROOT, 'tools', 'live-dj-bench', 'recompute-audit.mjs'), '--evidence', cleanPath, '--out', cleanReport]);
        assert.equal(cleanCli.code, 0, cleanCli.stderr);
        const cleanSummary = JSON.parse(cleanCli.stdout);
        assert.equal(cleanSummary.status, 'clean');
        assert.equal(cleanSummary.auditDigest, first.auditDigest);
        const dirtyReport = join(root, 'report-dirty.json');
        const dirtyCli = await runNodeCli([join(REPO_ROOT, 'tools', 'live-dj-bench', 'recompute-audit.mjs'), '--evidence', dirtyPath, '--out', dirtyReport]);
        assert.equal(dirtyCli.code, 0, 'disputes are reported but exit 0 by default');
        const dirtySummary = JSON.parse(dirtyCli.stdout);
        assert.equal(dirtySummary.status, 'disputed');
        assert.equal(dirtySummary.cues.disputed, 1);
        const failCli = await runNodeCli([join(REPO_ROOT, 'tools', 'live-dj-bench', 'recompute-audit.mjs'), '--evidence', dirtyPath, '--out', join(root, 'report-dirty-2.json'), '--fail-on-disputes']);
        assert.equal(failCli.code, 1, '--fail-on-disputes must exit non-zero');
        const brokenCli = await runNodeCli([join(REPO_ROOT, 'tools', 'live-dj-bench', 'recompute-audit.mjs'), '--evidence', brokenPath, '--out', join(root, 'report-broken.json'), '--fail-on-incomplete']);
        assert.equal(brokenCli.code, 1, '--fail-on-incomplete must exit non-zero');

        // compare-runs notes championship round/rubric and keeps legacy rows intact.
        const r1Card = scoreBenchRunAny({
            task: R1_TASK,
            target: 'http://x',
            model: 'Model A',
            ide: 'IDE A',
            agent: 'a',
            actualBpm: 124,
            finishedAt: '2026-12-27T00:00:00.000Z',
            cues: Array.from({ length: 10 }, (_, i) => ({ status: 'applied', plannedBar: 9 + i * 5, actualBar: 9 + i * 5, lateMs: 12 })),
            ledger: [{ label: 'Drop cut' }, { label: 'Filter riser' }, { label: 'Dub echo throw' }, { label: 'Gain ramp' }],
            hearingSnapshots: [{ earsV3: { mix: { bands: { sub: 20 } } } }, { earsV3: { mix: { bands: { sub: 30 } } } }],
            maxPeakDbfs: -1.2,
            dropouts: 0,
            interventions: 1,
        });
        const r2Card = scoreBenchRunAny({
            task: R2_TASK,
            target: 'http://x',
            model: 'Model B',
            ide: 'IDE B',
            agent: 'b',
            actualBpm: 126,
            finishedAt: '2026-12-27T00:00:00.000Z',
            cues: Array.from({ length: 5 }, (_, i) => ({ status: 'applied', plannedBar: 9 + i * 4, actualBar: 9 + i * 4, lateMs: 10 })),
            maxPeakDbfs: -1.2,
            dropouts: 0,
            interventions: 1,
            surprises: { revealedAt: 1_000_000, challenges: R2_TASK.surprises ? [] : [] },
            responses: [],
            observations: [],
        });
        const cmp = compareScorecards([
            { dir: join(root, 'missing-r1'), card: r1Card },
            { dir: join(root, 'missing-r2'), card: r2Card },
        ]);
        assert.equal(cmp.rows[0].rubric, 'championship-v1');
        assert.equal(cmp.rows[0].round, 'perfect_set');
        assert.equal(cmp.rows.some((row: any) => row.round === 'live_challenge'), true);
        assert.match(cmp.markdown, /\| Round \|/);
        assert.match(cmp.markdown, /championship-v1/);
        // Legacy protocol cards still compare without a Round column.
        const legacyA = { taskId: 'legacy-a', rubric: 'protocol-v1', model: 'M1', ide: 'I1', passed: true, totalScore: 90, metrics: {}, breakdown: {} };
        const legacyB = { taskId: 'legacy-b', rubric: 'protocol-v1', model: 'M2', ide: 'I2', passed: true, totalScore: 80, metrics: {}, breakdown: {} };
        const legacyCmp = compareScorecards([
            { dir: join(root, 'missing-l1'), card: legacyA },
            { dir: join(root, 'missing-l2'), card: legacyB },
        ]);
        assert.equal(legacyCmp.rows[0].model, 'M1');
        assert.equal(legacyCmp.markdown.includes('| Round |'), false);
        assert.equal(legacyCmp.markdown.includes('Championship scorecards show'), false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── CH2.08: versioned client contract examples vs server zod schemas ─────────────────────────

test('CH2.08 versioned client contract: v1.4 version constant, v1.4 examples validate against server zod schemas and the 32-tool catalog, client validation rejects bad args', () => {
    assert.equal(CLIENT_CONTRACT_VERSION, '1.4');
    assert.deepEqual(validateClientContractVersion('1.4'), { ok: true, version: '1.4' });
    const wrongVersion = validateClientContractVersion('1.5');
    assert.equal(wrongVersion.ok, false);
    assert.equal(wrongVersion.code, 'unsupported_contract_version');
    assert.equal(CUE_SCHEDULING_CUTOFF_MS, 50);
    assert.deepEqual(SEGMENTED_LATENCY_FIELDS, ['modelThinkMs', 'ideTransportMs', 'engineScheduleDelayMs', 'audibleVerifyMs', 'unmeasuredMs']);

    // The v1.4 tool list exactly matches the seven newest tools in the live 32-tool catalog.
    assert.equal(V14_CLIENT_TOOLS.length, 7);
    assert.deepEqual(V14_TOOL_NAMES, ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_cue_preview', 'hosted_deck_perform', 'hosted_bundle_schedule', 'hosted_cue_replace', 'hosted_cue_cancel']);
    const catalogNames = HOSTED_MCP_TOOLS.map((tool) => tool.name);
    assert.equal(catalogNames.length, 32);
    for (const name of V14_TOOL_NAMES) assert.ok(catalogNames.includes(name), `catalog missing ${name}`);
    assert.deepEqual(Object.keys(V14_CONTRACT_EXAMPLES).sort(), [...V14_TOOL_NAMES].sort());
    const scopesByTool = Object.fromEntries(V14_CLIENT_TOOLS.map((tool: any) => [tool.name, tool.scopes]));
    for (const [tool, example] of Object.entries(V14_CONTRACT_EXAMPLES) as Array<[string, any]>) {
        assert.deepEqual(example.scopes, scopesByTool[tool], `${tool} scope example`);
    }
    assert.deepEqual(scopesByTool.hosted_studio_hud, ['read']);
    assert.deepEqual(scopesByTool.hosted_crate_browse, ['read']);
    assert.deepEqual(scopesByTool.hosted_cue_preview, ['read']);
    assert.deepEqual(scopesByTool.hosted_deck_perform, ['control']);
    assert.deepEqual(scopesByTool.hosted_bundle_schedule, ['control']);
    assert.deepEqual(scopesByTool.hosted_cue_replace, ['perform']);
    assert.deepEqual(scopesByTool.hosted_cue_cancel, ['perform']);

    // Every example validates against BOTH the authoritative server zod schema and the client validator.
    const schemaByTool: Record<string, any> = {
        hosted_studio_hud: hostedStudioHudArgsSchema,
        hosted_crate_browse: hostedCrateBrowseArgsSchema,
        hosted_cue_preview: hostedCuePreviewArgsSchema,
        hosted_deck_perform: hostedDeckPerformArgsSchema,
        hosted_bundle_schedule: hostedBundleScheduleArgsSchema,
        hosted_cue_replace: hostedCueReplaceArgsSchema,
        hosted_cue_cancel: hostedCueCancelArgsSchema,
    };
    for (const tool of V14_TOOL_NAMES) {
        const parsed = schemaByTool[tool].safeParse(V14_CONTRACT_EXAMPLES[tool].args);
        assert.equal(parsed.success, true, `${tool} example rejected by server schema: ${JSON.stringify(parsed.error?.issues ?? parsed.error)}`);
        assert.equal(validateV14ToolArgs(tool, V14_CONTRACT_EXAMPLES[tool].args).ok, true, `${tool} example rejected by client validator`);
    }
    // Example track id is a real crate track.
    const crateRaw = crateFixture();
    assert.ok(crateRaw.tracks.some((track: any) => track.trackId === V14_CONTRACT_EXAMPLES.hosted_cue_preview.args.trackId));

    // Client validator rejects bad arguments and agrees with the server on the critical bounds.
    assert.equal(validateV14ToolArgs('hosted_deck_perform', { action: 'transition', deck: 'A', bars: 5, style: 'filter_blend', targetBar: 8 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_deck_perform', { action: 'transition', deck: 'A', bars: 8, style: 'unknown_style', targetBar: 8 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_bundle_schedule', { idempotencyKey: 'bundle-1', targetBar: 8 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_bundle_schedule', { idempotencyKey: 'has spaces', targetBar: 8, deckOps: [{ deck: 'A', action: 'play' }] }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_cue_cancel', { requestId: 'cue-1', beatPhase: 1.5 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_cue_replace', { requestId: 'cue-1' }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_cue_preview', { deck: 'C', action: 'play' }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_studio_hud', { unexpected: true }).ok, false);
    const unknownToolResult = validateV14ToolArgs('hosted_not_a_tool', {}) as any;
    assert.equal(unknownToolResult.code, 'unknown_contract_tool');
    for (const bad of [{ bars: 5, style: 'filter_blend' }, { bars: 8, style: 'not_a_style' }]) {
        assert.equal(hostedDeckPerformArgsSchema.safeParse({ action: 'transition', deck: 'A', targetBar: 8, ...bad }).success, false, `server must reject ${JSON.stringify(bad)}`);
    }
    const summary = clientContractSummary();
    assert.equal(summary.contractVersion, '1.4');
    assert.equal(summary.v14Tools.length, 7);
    assert.equal(summary.cueSchedulingCutoffMs, 50);
    assert.equal(summary.segmentedLatencyFields.length, 5);
    assert.ok(summary.errorCodes.includes('cue_locked'));
    assert.ok(summary.errorCodes.includes('request_conflict'));
});

// ── CH0.04 / CH2.12: timeline CLI with SegmentedLatencyBreakdown ────────────────────────────

test('live-cli timeline: four latency buckets in ms and bars, unmeasured interval, rejected/retry/recovery/intervention counts, missing observations never 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-w2-timeline-'));
    try {
        const logPath = join(dir, 'take-log.json');
        const log = {
            schemaVersion: 1,
            bpm: 120,
            meter: '4/4',
            events: [
                { kind: 'request_created', requestId: 'req-1', atMs: 0 },
                { kind: 'model_start', requestId: 'req-1', atMs: 50 },
                { kind: 'model_end', requestId: 'req-1', atMs: 650 },
                { kind: 'command_receipt', requestId: 'req-1', atMs: 800 },
                { kind: 'audible_change', requestId: 'req-1', atMs: 1400 },
                { kind: 'audible_verified', requestId: 'req-1', atMs: 1500 },
                { kind: 'rejected', requestId: 'req-bad', atMs: 900, reason: 'late' },
                { kind: 'retry', requestId: 'req-1', atMs: 1000 },
                { kind: 'disconnect', atMs: 3000 },
                { kind: 'reconnect', atMs: 3600 },
                { kind: 'control_restored', atMs: 3800 },
                { kind: 'user_intervention', atMs: 3900 },
            ],
        };
        writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
        const run = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', logPath, '--json']);
        assert.equal(run.code, 0, run.stderr);
        const report = JSON.parse(run.stdout);
        assert.equal(report.bpm, 120);
        assert.equal(report.meter, '4/4');
        assert.equal(report.barDurationMs, 2000);
        assert.deepEqual(report.segmentedLatency, {
            modelThinkMs: 600,
            ideTransportMs: 150,
            engineScheduleDelayMs: 600,
            audibleVerifyMs: 100,
            unmeasuredMs: 50,
        });
        assert.deepEqual(report.missingBuckets, []);
        const req = report.requests.find((entry: any) => entry.requestId === 'req-1');
        assert.equal(req.totalMs, 1500);
        assert.equal(req.totalBars, 0.75);
        assert.deepEqual(req.buckets.map((bucket: any) => [bucket.key, bucket.ms, bucket.bars]), [
            ['modelThinkMs', 600, 0.3],
            ['ideTransportMs', 150, 0.075],
            ['engineScheduleDelayMs', 600, 0.3],
            ['audibleVerifyMs', 100, 0.05],
            ['unmeasuredMs', 50, 0.025],
        ]);
        assert.equal(req.retries, 1);
        assert.deepEqual(report.rejectedActions, [{ atMs: 900, reason: 'late', requestId: 'req-bad' }]);
        assert.equal(report.recovery.recoveryMs, 800); // disconnect 3000 -> control restored 3800
        assert.equal(report.recovery.missing, false);
        assert.equal(report.interventions, 1);
        assert.equal(report.retryCount, 1);

        // Human-readable output shows each bucket with ms and bars, and rejects/retries/recovery too.
        const textRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', logPath]);
        assert.equal(textRun.code, 0, textRun.stderr);
        assert.match(textRun.stdout, /model thinking\s+600 ms \(0\.3 bars\)/);
        assert.match(textRun.stdout, /unmeasured\s+50 ms \(0\.025 bars\)/);
        assert.match(textRun.stdout, /Rejected actions: 1 \(req-bad:late\)/);
        assert.match(textRun.stdout, /Recovery time: 800 ms/);
        assert.match(textRun.stdout, /User interventions: 1/);

        // Missing observations are reported as "missing", never as 0; unmeasured is null unless all buckets are known.
        const partialPath = join(dir, 'partial-log.json');
        writeFileSync(
            partialPath,
            JSON.stringify({
                bpm: 120,
                meter: '7/8',
                events: [
                    { kind: 'request_created', requestId: 'req-partial', atMs: 0 },
                    { kind: 'model_start', requestId: 'req-partial', atMs: 100 },
                    { kind: 'model_end', requestId: 'req-partial', atMs: 400 },
                    { kind: 'command_receipt', requestId: 'req-partial', atMs: 500 },
                    { kind: 'audible_change', requestId: 'req-partial', atMs: 1375 },
                ],
            }),
        );
        const partialRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', partialPath, '--json']);
        assert.equal(partialRun.code, 0, partialRun.stderr);
        const partial = JSON.parse(partialRun.stdout);
        assert.equal(partial.barDurationMs, 1750); // 7/8 at 120 BPM
        assert.equal(partial.segmentedLatency.modelThinkMs, 300);
        assert.equal(partial.segmentedLatency.ideTransportMs, 100);
        assert.equal(partial.segmentedLatency.engineScheduleDelayMs, 875);
        assert.equal(partial.segmentedLatency.audibleVerifyMs, null, 'missing observation must be null, never 0');
        assert.equal(partial.segmentedLatency.unmeasuredMs, null, 'unmeasured is unknown while a bucket is missing');
        assert.deepEqual(partial.missingBuckets, ['audibleVerifyMs', 'unmeasuredMs']);
        const partialReq = partial.requests[0];
        assert.equal(partialReq.totalMs, null);
        assert.equal(partialReq.buckets.find((bucket: any) => bucket.key === 'audibleVerifyMs').missing, true);
        assert.equal(partialReq.buckets.find((bucket: any) => bucket.key === 'engineScheduleDelayMs').bars, 0.5);
        const partialText = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', partialPath]);
        assert.match(partialText.stdout, /audible verification\s+missing/);
        assert.equal(/audible verification\s+0 ms/.test(partialText.stdout), false);
        assert.match(partialText.stdout, /Recovery time: missing/);
        assert.match(partialText.stdout, /Unmeasured \/ missing buckets: audibleVerifyMs, unmeasuredMs/);

        // `requests: [{ requestId, modelThinkMs, events }]` form is accepted too.
        const nestedPath = join(dir, 'nested-log.json');
        writeFileSync(
            nestedPath,
            JSON.stringify({
                bpm: 120,
                requests: [
                    {
                        requestId: 'req-nested',
                        modelThinkMs: 500,
                        events: [
                            { kind: 'request_created', atMs: 0 },
                            { kind: 'command_receipt', atMs: 800 },
                            { kind: 'audible_change', atMs: 1400 },
                            { kind: 'audible_verified', atMs: 1500 },
                        ],
                    },
                ],
            }),
        );
        const nestedRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', nestedPath, '--json']);
        assert.equal(nestedRun.code, 0, nestedRun.stderr);
        const nested = JSON.parse(nestedRun.stdout);
        assert.equal(nested.segmentedLatency.modelThinkMs, 500);
        assert.equal(nested.segmentedLatency.ideTransportMs, null, 'IDE transport missing when model_end is absent');
        assert.equal(nested.segmentedLatency.engineScheduleDelayMs, 600);
        assert.equal(nested.segmentedLatency.audibleVerifyMs, 100);
        assert.equal(nested.requests[0].requestId, 'req-nested');
        const missingLog = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline']);
        assert.notEqual(missingLog.code, 0);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── CH0.04: timeline consumes the real PerformanceTimeline.toJSON() format ────────────────────

test('live-cli timeline reads real PerformanceTimeline logs: ms and bar/beat bars, retries, intents, recovery, missing observations never 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-w2-realtimeline-'));
    try {
        // Build the log with the real project class (WorkBuddy DJ4.05–06) — not a hand-written mock.
        const timeline = new PerformanceTimeline({ now: () => 0, meter: '4/4', bpm: 120 });
        timeline.record('pairing', { atMs: 0 });
        timeline.record('audio_unlock', { atMs: 100 });
        timeline.record('sample_ready', { atMs: 200 });
        timeline.record('bar_1', { atMs: 300 });
        timeline.record('cmd_received', { atMs: 500, requestId: 'req-real', bar: 8, beat: 1 });
        timeline.record('cmd_scheduled', { atMs: 550, requestId: 'req-real' });
        // (cmd_armed and revoked are deliberately absent -> missingMilestones)
        timeline.record('cmd_applied', { atMs: 1100, requestId: 'req-real', bar: 9, beat: 1 });
        timeline.record('audible_verified', { atMs: 1200, requestId: 'req-real', bar: 9, beat: 1.1 });
        timeline.record('control_disconnected', { atMs: 2000 });
        timeline.record('control_restored', { atMs: 2500 });
        // Retry: the same request id is received twice (PerformanceTimeline summary counts 1 retry).
        timeline.record('cmd_received', { atMs: 4000, requestId: 'req-retry', bar: 11, beat: 1 });
        timeline.record('cmd_received', { atMs: 4300, requestId: 'req-retry', bar: 11, beat: 1 });
        timeline.record('cmd_applied', { atMs: 4800, requestId: 'req-retry', bar: 12, beat: 1 });
        timeline.record('audible_verified', { atMs: 4900, requestId: 'req-retry', bar: 12, beat: 1.05 });
        timeline.recordRejectedMove({ id: 'intent-1', intendedBar: 12, action: 'bass swap', reason: 'cue_locked', status: 'postponed', relatedRequestId: 'req-real' });
        timeline.noteIntent({ id: 'intent-2', intendedBar: 14, action: 'drop', status: 'abandoned', reason: 'late' });
        const realJson = timeline.toJSON();
        assert.equal(realJson.intents.length, 2);
        assert.equal(timeline.summary().retryCount, 1, 'PerformanceTimeline summary counts the repeated cmd_received');
        assert.deepEqual(timeline.summary().missingMilestones.sort(), ['cmd_armed', 'revoked']);

        const logPath = join(dir, 'performance-timeline.json');
        writeFileSync(logPath, `${JSON.stringify(realJson, null, 2)}\n`);
        const run = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', logPath, '--json']);
        assert.equal(run.code, 0, run.stderr);
        const report = JSON.parse(run.stdout);
        assert.equal(report.format, 'performance-timeline');
        assert.equal(report.bpm, 120, 'bpm inferred from the timeline events');
        assert.equal(report.meter, '4/4');
        assert.equal(report.barDurationMs, 2000);
        // req-real: receipt 500 -> applied 1100 => 600 ms, bars from bar/beat 8.0 -> 9.0 = 1 bar.
        // applied 1100 -> verified 1200 => 100 ms, bars 9.0 -> 9.1/4 = 0.025 bars.
        // Total receipt -> verified = 700 ms, bars 8.0 -> 9.025 = 1.025 bars.
        // No model_start/model_end in the real timeline: modelThinkMs and ideTransportMs stay null.
        const real = report.requests.find((request: any) => request.requestId === 'req-real');
        assert.ok(real);
        assert.deepEqual(real.segmentedLatency, {
            modelThinkMs: null,
            ideTransportMs: null,
            engineScheduleDelayMs: 600,
            audibleVerifyMs: 100,
            unmeasuredMs: null,
        });
        assert.deepEqual(real.buckets.map((bucket: any) => [bucket.key, bucket.ms, bucket.bars, bucket.missing]), [
            ['modelThinkMs', null, null, true],
            ['ideTransportMs', null, null, true],
            ['engineScheduleDelayMs', 600, 1, false],
            ['audibleVerifyMs', 100, 0.025, false],
            ['unmeasuredMs', null, null, true],
        ]);
        assert.deepEqual(real.missingBuckets, ['modelThinkMs', 'ideTransportMs', 'unmeasuredMs']);
        assert.equal(real.totalMs, 700);
        assert.equal(real.totalBars, 1.025);
        const retry = report.requests.find((request: any) => request.requestId === 'req-retry');
        assert.equal(retry.retries, 1, 'repeated cmd_received for one request counts as one retry');
        assert.equal(retry.segmentedLatency.engineScheduleDelayMs, 800);
        assert.equal(retry.segmentedLatency.audibleVerifyMs, 100);
        // Global: retry count, recovery (control_disconnected -> control_restored), performer intents.
        assert.equal(report.retryCount, 1);
        assert.equal(report.recovery.recoveryMs, 500);
        assert.equal(report.recovery.missing, false);
        assert.deepEqual(report.intentCounts, { total: 2, executed: 0, postponed: 1, abandoned: 1 });
        assert.equal(report.rejectedIntentCount, 2);
        assert.deepEqual(report.intents.map((intent: any) => [intent.id, intent.status, intent.reason]), [
            ['intent-1', 'postponed', 'cue_locked'],
            ['intent-2', 'abandoned', 'late'],
        ]);
        assert.deepEqual(report.missingMilestones, ['cmd_armed', 'revoked']);
        // PerformanceTimeline marks the very first event as an unmeasured hop (no earlier reference).
        assert.equal(report.missingObservations, 1);
        assert.equal(report.missingObservationEvents[0].rawKind, 'pairing');
        assert.equal(report.milestones.length, 14, 'every recorded PerformanceTimeline event (including the retry) is listed');
        assert.equal(report.milestones.some((milestone: any) => milestone.milestone === 'pairing'), true);
        assert.equal(report.milestones.some((milestone: any) => milestone.milestone === 'cmd_armed'), false);
        assert.equal(report.milestones.find((milestone: any) => milestone.milestone === 'cmd_received' && milestone.requestId === 'req-real').bar, 8);

        const textRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', logPath]);
        assert.equal(textRun.code, 0, textRun.stderr);
        assert.match(textRun.stdout, /PerformanceTimeline format/);
        assert.match(textRun.stdout, /model thinking\s+missing/);
        assert.match(textRun.stdout, /engine scheduling\s+600 ms \(1 bars\)/);
        assert.match(textRun.stdout, /audible verification\s+100 ms \(0\.025 bars\)/);
        assert.match(textRun.stdout, /Recovery time: 500 ms/);
        assert.match(textRun.stdout, /Retries: 1/);
        assert.match(textRun.stdout, /Performer intents: 2 \(executed 0, postponed 1, abandoned 1\)/);
        assert.match(textRun.stdout, /bass swap@bar12:postponed\(cue_locked\)/);
        assert.match(textRun.stdout, /Missing milestones: cmd_armed, revoked/);

        // A take-log wrapper { takeId, timeline: PerformanceTimeline.toJSON() } is accepted too.
        const wrappedPath = join(dir, 'take-log.json');
        writeFileSync(wrappedPath, `${JSON.stringify({ version: 1, takeId: 'take-real-1', timeline: realJson }, null, 2)}\n`);
        const wrappedRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', wrappedPath, '--json']);
        assert.equal(wrappedRun.code, 0, wrappedRun.stderr);
        const wrapped = JSON.parse(wrappedRun.stdout);
        assert.equal(wrapped.format, 'performance-timeline');
        assert.deepEqual(wrapped.segmentedLatency, report.segmentedLatency);
        assert.equal(wrapped.retryCount, 1);
        assert.equal(wrapped.recovery.recoveryMs, 500);

        // A nested take-archive wrapper ({ snapshot: { takeId, timeline } }) resolves the timeline too.
        const nestedWrapPath = join(dir, 'take-archive-wrapper.json');
        writeFileSync(nestedWrapPath, `${JSON.stringify({ version: 1, snapshot: { takeId: 'take-real-2', timeline: realJson } }, null, 2)}\n`);
        const nestedWrapRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', nestedWrapPath, '--json']);
        assert.equal(nestedWrapRun.code, 0, nestedWrapRun.stderr);
        const nestedWrap = JSON.parse(nestedWrapRun.stdout);
        assert.equal(nestedWrap.format, 'performance-timeline');
        assert.deepEqual(nestedWrap.segmentedLatency, report.segmentedLatency);
        assert.equal(nestedWrap.retryCount, 1);

        // A take log captured WITHOUT timeline instrumentation must fail with a clear message
        // instead of printing an empty report that could be mistaken for valid measurements.
        const barePath = join(dir, 'take-log-without-timeline.json');
        writeFileSync(barePath, `${JSON.stringify({ version: 1, takeId: 'take-bare', state: 'ended', bar: 16, bpm: 120 }, null, 2)}\n`);
        const bareRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', barePath]);
        assert.notEqual(bareRun.code, 0);
        assert.match(bareRun.stderr, /no timeline events found in the log/);
        assert.match(bareRun.stderr, /A take log captured without timeline instrumentation has nothing to measure/);

        // An explicitly empty events array is different from "no timeline at all": it succeeds and
        // reports every bucket as missing (null), never as a measured 0.
        const emptyPath = join(dir, 'empty-events.json');
        writeFileSync(emptyPath, `${JSON.stringify({ events: [], intents: [] })}\n`);
        const emptyRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', emptyPath, '--json']);
        assert.equal(emptyRun.code, 0, emptyRun.stderr);
        const empty = JSON.parse(emptyRun.stdout);
        assert.equal(empty.requests.length, 0);
        assert.deepEqual(empty.segmentedLatency, { modelThinkMs: null, ideTransportMs: null, engineScheduleDelayMs: null, audibleVerifyMs: null, unmeasuredMs: null });
        assert.equal(empty.missingBuckets.length, 5);

        // Missing observation hop: cmd_applied marked missingObservation -> null delta, never 0.
        const gapTimeline = new PerformanceTimeline({ now: () => 0, meter: '4/4', bpm: 120 });
        gapTimeline.record('cmd_received', { atMs: 100, requestId: 'req-gap', bar: 4, beat: 1 });
        gapTimeline.record('cmd_applied', { atMs: 500, requestId: 'req-gap', bar: 5, beat: 1, missingObservation: true });
        gapTimeline.record('audible_verified', { atMs: 600, requestId: 'req-gap', bar: 5, beat: 1.1 });
        const gapPath = join(dir, 'gap-timeline.json');
        writeFileSync(gapPath, `${JSON.stringify(gapTimeline.toJSON(), null, 2)}\n`);
        const gapRun = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', gapPath, '--json']);
        assert.equal(gapRun.code, 0, gapRun.stderr);
        const gap = JSON.parse(gapRun.stdout);
        assert.equal(gap.segmentedLatency.engineScheduleDelayMs, null, 'unmeasured hop must be null, never 0');
        assert.equal(gap.segmentedLatency.audibleVerifyMs, 100);
        assert.equal(gap.segmentedLatency.unmeasuredMs, null);
        assert.deepEqual(gap.missingBuckets, ['modelThinkMs', 'ideTransportMs', 'engineScheduleDelayMs', 'unmeasuredMs']);
        // First event (cmd_received) is unmeasured by definition; cmd_applied is the declared gap.
        assert.equal(gap.missingObservations, 2);
        assert.deepEqual(gap.missingObservationEvents.map((event: any) => event.rawKind), ['cmd_received', 'cmd_applied']);
        const gapText = await runNodeCli([join(REPO_ROOT, 'tools', 'studio-hosted', 'live-cli.mjs'), 'timeline', '--log', gapPath]);
        assert.match(gapText.stdout, /engine scheduling\s+missing/);
        assert.match(gapText.stdout, /unmeasured hops: cmd_received, cmd_applied \(missing, not 0\)/);
        assert.match(gapText.stdout, /Missing observations: 2 \(shown as missing, never 0\)/);
        assert.equal(/engine scheduling\s+0 ms/.test(gapText.stdout), false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── CH2.11: client idempotency and retries ────────────────────────────────────────────────────

test('CH2.11 client idempotency and retries: a lost reply, a slow model and an interrupted call never repeat a move', async () => {
    const harness = await makeHostedHarness();
    try {
        const { client } = await harness.connectHttp('ds-w2-retries');
        try {
            const snap = baseTakeStatus({ nextCues: [{ requestId: 'cue-retry', label: 'Retry cue', targetBar: 8, kind: 'score' }] });
            const owner = await harness.startOwner({ takeStatus: snap, projectId: 'ds-w2-retries' });
            await callOk(client, 'hosted_pair_redeem', { code: owner.code });

            const bundleArgs = {
                idempotencyKey: 'lost-reply-bundle',
                targetBar: 13,
                label: 'Lost reply bundle',
                deckOps: [{ deck: 'A', action: 'play' }],
                codeEdits: [{ trackId: 'melody', source: 'note("d4 f4 a4 d5").s("sine").gain(0.32)' }],
            };
            // 1) First call succeeds server-side, but the client treats the reply as lost.
            const first = await callOk(client, 'hosted_bundle_schedule', bundleArgs);
            assert.equal(first.status, 'pending');
            // 2) Slow model / slow caller: the retry arrives seconds later with the SAME idempotency key.
            harness.bumpNow(3000);
            const retried = await callOk(client, 'hosted_bundle_schedule', bundleArgs);
            assert.equal(retried.requestId, first.requestId);
            assert.equal(retried.expiresAt, first.expiresAt, 'a retry must not extend or replace the original command');
            assert.equal(retried.status, 'pending');
            // 3) Owner sync delivers exactly ONE command for that key, even when the browser polls twice before acking.
            const deliveredFor = (sync: any, requestId: string) => (sync.commands ?? []).filter((cmd: any) => cmd.requestId === requestId);
            const sync1 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(sync1, 'lost-reply-bundle').length, 1);
            assert.equal(deliveredFor(sync1, 'lost-reply-bundle')[0].command.v14.kind, 'bundle');
            const sync2 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(sync2, 'lost-reply-bundle').length, 1, 'at-least-once redelivery repeats the same requestId, never a duplicate move');
            // 4) Ack armed + applied; an interrupted call retried afterwards reads the current state and never re-schedules.
            await harness.syncSnapshot(owner, snap, { maxCommands: 8, commandAcks: [{ requestId: 'lost-reply-bundle', status: 'armed', targetBar: 13 }] });
            const appliedSync = await harness.syncSnapshot(owner, snap, { commandUpdates: [{ requestId: 'lost-reply-bundle', status: 'applied', actualBar: 13 }] });
            assert.equal(appliedSync.commandUpdateResults.every((result: any) => result.accepted === true), true);
            const afterApplied = await callOk(client, 'hosted_bundle_schedule', bundleArgs);
            assert.equal(afterApplied.requestId, first.requestId);
            assert.equal(afterApplied.status, 'applied');
            assert.equal(afterApplied.actualBar, 13);
            assert.equal(afterApplied.expiresAt, first.expiresAt);
            const sync3 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(sync3, 'lost-reply-bundle').length, 0, 'an acked command is never redelivered');
            // 5) Same key + different payload -> request_conflict; the existing command is untouched.
            assert.equal((await callErrCode(client, 'hosted_bundle_schedule', { ...bundleArgs, targetBar: 14 })).code, 'request_conflict');
            const status = await callOk(client, 'hosted_command_status', { requestId: 'lost-reply-bundle' });
            assert.equal(status.status, 'applied');
            assert.equal(status.actualBar, 13);

            // 6) Deck perform has the same lost-reply semantics.
            const deckArgs = { idempotencyKey: 'lost-reply-deck', deck: 'A', action: 'transition', bars: 8, style: 'filter_blend', targetBar: 12 };
            const deckFirst = await callOk(client, 'hosted_deck_perform', deckArgs);
            harness.bumpNow(1500);
            const deckRetry = await callOk(client, 'hosted_deck_perform', deckArgs);
            assert.equal(deckRetry.requestId, deckFirst.requestId);
            assert.equal(deckRetry.expiresAt, deckFirst.expiresAt);
            const deckSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(deckSync, 'lost-reply-deck').length, 1);

            // 7) Cue replace replay after a lost reply: same key returns the same command and schedules it once.
            const replaceArgs = { requestId: 'cue-retry', idempotencyKey: 'lost-reply-replace', source: 's("bd*4, ~ cp ~ cp")', beatPhase: 0.94 };
            const repFirst = await callOk(client, 'hosted_cue_replace', replaceArgs);
            const repRetry = await callOk(client, 'hosted_cue_replace', replaceArgs);
            assert.equal(repRetry.requestId, repFirst.requestId);
            assert.equal(repRetry.expiresAt, repFirst.expiresAt);
            assert.equal(repRetry.replay, true);
            const repSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(repSync, 'lost-reply-replace').length, 1);
            assert.equal(deliveredFor(repSync, 'lost-reply-replace')[0].command.v14.kind, 'cue_control');
        } finally {
            await client.close();
        }
    } finally {
        await harness.close();
    }
});

// ── CH2.10 / CH2.04 support: hosted_take_control (recovery, start, stop, save_loop) ──────────

test('hosted_take_control over HTTP MCP: control scope required, idempotent receipts, go_back/start/stop/save_loop fields, one delivery and startup ack+applied', async () => {
    const harness = await makeHostedHarness();
    try {
        const { client } = await harness.connectHttp('ds-w2-take-control');
        try {
            const snap = baseTakeStatus({ performer: { active: true, clientLabel: 'DS-W2' }, nextCues: [] });
            const owner = await harness.startOwner({ takeStatus: snap, projectId: 'ds-w2-take-control' });
            const paired = await callOk(client, 'hosted_pair_redeem', { code: owner.code });
            assert.deepEqual(paired.scopes, ['read', 'draft', 'perform', 'control']);

            // go_back (recovery): pending receipt with an explicit requestId and no invented targetBar.
            const goBack = await callOk(client, 'hosted_take_control', { requestId: 'tc-goback', action: 'go_back', bars: 5 });
            assert.equal(goBack.requestId, 'tc-goback');
            assert.equal(goBack.status, 'pending');
            assert.equal(goBack.targetBar, undefined);
            assert.ok(typeof goBack.expiresAt === 'number');

            // Duplicate submission / retry: same requestId + same command returns the SAME receipt and
            // never creates a second command or extends the original expiry.
            harness.bumpNow(400);
            const goBackRetry = await callOk(client, 'hosted_take_control', { requestId: 'tc-goback', action: 'go_back', bars: 5 });
            assert.equal(goBackRetry.requestId, 'tc-goback');
            assert.equal(goBackRetry.expiresAt, goBack.expiresAt, 'a retry must not extend or replace the original command');
            assert.equal(goBackRetry.status, 'pending');
            // Same requestId with a different command -> request_conflict; the original is untouched.
            assert.equal((await callErrCode(client, 'hosted_take_control', { requestId: 'tc-goback', action: 'save_loop' })).code, 'request_conflict');
            // Invalid input is rejected before storing anything.
            assert.equal((await callErrCode(client, 'hosted_take_control', { action: 'dance' })).code, 'invalid_input');
            assert.equal((await callErrCode(client, 'hosted_take_control', { action: 'go_back', bars: 0 })).code, 'invalid_input');
            assert.equal((await callErrCode(client, 'hosted_take_control', { action: 'go_back', unexpected: true })).code, 'invalid_input');

            // Owner sync delivers the go_back command once per requestId; a second pre-ack sync
            // redelivers the same requestId (at-least-once), never a duplicate move.
            const deliveredFor = (sync: any, requestId: string) => (sync.commands ?? []).filter((cmd: any) => cmd.requestId === requestId);
            const sync1 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            const goBackCmds = deliveredFor(sync1, 'tc-goback');
            assert.equal(goBackCmds.length, 1);
            assert.equal(goBackCmds[0].command.type, 'take_control');
            assert.equal(goBackCmds[0].command.action, 'go_back');
            assert.equal(goBackCmds[0].command.bars, 5);
            const sync2 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(sync2, 'tc-goback').length, 1, 'at-least-once redelivery repeats the same requestId, never a duplicate move');

            // Recovery completes: scheduled -> applied (actualBar reported by the browser). A retry
            // afterwards reads the applied state and never re-schedules the move.
            const ackApplied = await harness.syncSnapshot(owner, snap, {
                maxCommands: 8,
                commandAcks: [{ requestId: 'tc-goback', status: 'scheduled' }],
                commandUpdates: [{ requestId: 'tc-goback', status: 'applied', actualBar: 7 }],
            });
            assert.deepEqual(ackApplied.commandAckResults, [{ requestId: 'tc-goback', accepted: true }]);
            assert.deepEqual(ackApplied.commandUpdateResults, [{ requestId: 'tc-goback', accepted: true, status: 'applied' }]);
            const status = await callOk(client, 'hosted_command_status', { requestId: 'tc-goback' });
            assert.equal(status.status, 'applied');
            assert.equal(status.actualBar, 7);
            const goBackAfterApplied = await callOk(client, 'hosted_take_control', { requestId: 'tc-goback', action: 'go_back', bars: 5 });
            assert.equal(goBackAfterApplied.status, 'applied');
            assert.equal(goBackAfterApplied.actualBar, 7);
            assert.equal(goBackAfterApplied.expiresAt, goBack.expiresAt);
            const sync3 = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(sync3, 'tc-goback').length, 0, 'an acked command is never redelivered');

            // start / stop / save_loop pass their optional fields through unchanged.
            const start = await callOk(client, 'hosted_take_control', { requestId: 'tc-start', action: 'start', bpm: 128, bars: 32, checkTake: true, tailSeconds: 4 });
            assert.equal(start.requestId, 'tc-start');
            assert.equal(start.status, 'pending');
            const startSync = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            const startCmds = deliveredFor(startSync, 'tc-start');
            assert.equal(startCmds.length, 1);
            assert.deepEqual(startCmds[0].command, { type: 'take_control', action: 'start', bars: 32, tailSeconds: 4, bpm: 128, checkTake: true });
            // DJ4.07 startup move: ack scheduled + update applied in the SAME sync is coherent for
            // `start` too (expectsCommandUpdate covers every take_control action, not only go_back).
            const started = await harness.syncSnapshot(owner, snap, {
                maxCommands: 8,
                commandAcks: [{ requestId: 'tc-start', status: 'scheduled' }],
                commandUpdates: [{ requestId: 'tc-start', status: 'applied', actualBar: 6 }],
            });
            assert.deepEqual(started.commandAckResults, [{ requestId: 'tc-start', accepted: true }]);
            assert.deepEqual(started.commandUpdateResults, [{ requestId: 'tc-start', accepted: true, status: 'applied' }]);
            const startStatus = await callOk(client, 'hosted_command_status', { requestId: 'tc-start' });
            assert.equal(startStatus.status, 'applied');
            assert.equal(startStatus.actualBar, 6);

            // save_loop keeps the safe loop; stop may carry a tail.
            const save = await callOk(client, 'hosted_take_control', { requestId: 'tc-save', action: 'save_loop' });
            assert.equal(save.status, 'pending');
            const stop = await callOk(client, 'hosted_take_control', { requestId: 'tc-stop', action: 'stop', tailSeconds: 2 });
            assert.equal(stop.status, 'pending');
            const later = await harness.syncSnapshot(owner, snap, { maxCommands: 8 });
            assert.equal(deliveredFor(later, 'tc-save').length, 1);
            assert.equal(deliveredFor(later, 'tc-save')[0].command.action, 'save_loop');
            assert.equal(deliveredFor(later, 'tc-stop').length, 1);
            assert.equal(deliveredFor(later, 'tc-stop')[0].command.action, 'stop');
            assert.equal(deliveredFor(later, 'tc-stop')[0].command.tailSeconds, 2);
        } finally {
            await client.close();
        }
        // Read-only pairing cannot steer the take: control scope is required.
        const ro = await harness.connectHttp('ds-w2-take-control-ro');
        try {
            const roOwner = await harness.startOwner({ scopes: ['read'], takeStatus: baseTakeStatus(), projectId: 'ds-w2-take-control-ro' });
            const roPaired = await callOk(ro.client, 'hosted_pair_redeem', { code: roOwner.code });
            assert.deepEqual(roPaired.scopes, ['read']);
            assert.equal((await callErrCode(ro.client, 'hosted_take_control', { action: 'go_back' })).code, 'insufficient_scope');
            assert.equal((await callErrCode(ro.client, 'hosted_take_control', { action: 'start' })).code, 'insufficient_scope');
        } finally {
            await ro.client.close();
        }
    } finally {
        await harness.close();
    }
});

// ── Championship ranker CLI (DS-W2 tooling, exercised before the pilot championship) ────────

test('championship-rank CLI: --evidence/--out/--md, --automated-only, non_comparable exit 2 and usage error 64 match the library', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ds-w2-rank-cli-'));
    const rankScript = join(REPO_ROOT, 'tools', 'live-dj-bench', 'championship-rank.mjs');
    try {
        // Same fixture as the library ranking test: A 90/70 -> overall 80.67; B 80/80 -> 80.00.
        const evidence = buildRankEvidence(root, [
            { key: 'a', model: 'Model A', ide: 'IDE A', rounds: fullSpec(90, 70) },
            { key: 'b', model: 'Model B', ide: 'IDE B', rounds: fullSpec(80, 80) },
        ]);
        const evidencePath = join(root, 'evidence.json');
        writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
        const outJson = join(root, 'ranking.json');
        const outMd = join(root, 'ranking.md');
        const run = await runNodeCli([rankScript, '--evidence', evidencePath, '--out', outJson, '--md', outMd]);
        assert.equal(run.code, 0, run.stderr);
        const cliResult = JSON.parse(readFileSync(outJson, 'utf8'));
        assert.equal(cliResult.status, 'ranked');
        assert.equal(cliResult.mode, 'full');
        assert.deepEqual(cliResult.titles.overall.entrants, ['a']);
        assert.equal(cliResult.titles.overall.display, '80.67');
        assert.equal(cliResult.entrants.find((e: any) => e.entrantKey === 'a').displayOverall, '80.67');
        assert.equal(cliResult.entrants.find((e: any) => e.entrantKey === 'b').displayOverall, '80.00');
        // stdout is the markdown report and --md writes the same bytes.
        assert.match(run.stdout, /Overall Champion/);
        assert.match(run.stdout, /80\.67/);
        assert.equal(readFileSync(outMd, 'utf8'), run.stdout, '--md must match stdout');
        // The CLI result equals the library result for the same evidence file.
        const libResult = rankChampionshipAny(JSON.parse(readFileSync(evidencePath, 'utf8')), { baseDir: root });
        assert.deepEqual(cliResult, libResult, 'CLI ranking must equal the library ranking');

        // --automated-only: technical title only, no People's/Overall title, no Overall winner.
        const autoEvidence = buildRankEvidence(root, [
            { key: 'auto-low', rounds: { perfect_set: { technical: 70 }, live_challenge: { technical: 70 }, recovery_challenge: { technical: 70 } } },
            { key: 'auto-high', rounds: { perfect_set: { technical: 90 }, live_challenge: { technical: 90 }, recovery_challenge: { technical: 90 } } },
        ]);
        const autoEvidencePath = join(root, 'auto-evidence.json');
        writeFileSync(autoEvidencePath, `${JSON.stringify(autoEvidence, null, 2)}\n`);
        const autoJson = join(root, 'auto-ranking.json');
        const autoRun = await runNodeCli([rankScript, '--evidence', autoEvidencePath, '--out', autoJson, '--automated-only']);
        assert.equal(autoRun.code, 0, autoRun.stderr);
        const autoResult = JSON.parse(readFileSync(autoJson, 'utf8'));
        assert.equal(autoResult.mode, 'automated-only');
        assert.deepEqual(autoResult.titles.technical.entrants, ['auto-high']);
        assert.equal(autoResult.titles.technical.score, 90);
        assert.equal(autoResult.titles.overall, null);
        assert.equal(autoResult.titles.peoples, null);
        assert.equal(autoResult.winner.length, 0);
        assert.match(autoRun.stdout, /automated-only/);
        assert.match(autoRun.stdout, /listening not assessed/);
        assert.equal(/Overall Champion \| \*\*/.test(autoRun.stdout), false);

        // Non-comparable evidence: exit code 2, no winner/titles, and the report is still written.
        const ncEvidence = buildRankEvidence(root, [
            { key: 'v10', rounds: fullSpec(90, 70) },
            { key: 'v11', rounds: fullSpec(90, 70, { perfect_set: { sigOverride: { rubricVersion: 'championship-v1.1' } } }) },
        ]);
        const ncEvidencePath = join(root, 'nc-evidence.json');
        writeFileSync(ncEvidencePath, `${JSON.stringify(ncEvidence, null, 2)}\n`);
        const ncJson = join(root, 'nc-ranking.json');
        const ncRun = await runNodeCli([rankScript, '--evidence', ncEvidencePath, '--out', ncJson]);
        assert.equal(ncRun.code, 2, `expected non_comparable exit 2, got ${ncRun.code}: ${ncRun.stderr}`);
        const ncResult = JSON.parse(readFileSync(ncJson, 'utf8'));
        assert.equal(ncResult.status, 'non_comparable');
        assert.equal(ncResult.winner.length, 0);
        assert.equal(ncResult.titles.overall, null);
        assert.match(ncRun.stdout, /Non-comparable evidence/);

        // Missing --evidence is a usage error (exit 64) with usage text on stderr.
        const usageRun = await runNodeCli([rankScript]);
        assert.equal(usageRun.code, 64);
        assert.match(usageRun.stderr, /Usage: championship-rank\.mjs --evidence/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

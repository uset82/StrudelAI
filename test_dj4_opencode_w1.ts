// OC-W1 (DJ4.66b) — Clean-room championship entrant, blind judge booth and /championship arena tests.
//   npx tsx --test test_dj4_opencode_w1.ts
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AtomicBundleScheduleInput, ChampionshipRoundId } from './src/lib/dj/dj4Contracts';
import { computeAdaptiveRoundScore, computeOverallChampionshipScore } from './src/lib/dj/dj4Contracts';
import { FORBIDDEN_COLD_HEXES } from './src/lib/studio/growThemeTokens';
import {
    CLEAN_ROOM_TOOL_ALLOWLIST,
    CleanRoomViolationError,
    MCP_V14_REQUIRED_TOOLS,
    buildSectionEdits,
    buildSubBassSafeTransition,
    bundlesHaveSubBassClash,
    camelotForKeyName,
    camelotTransitionCost,
    containsChallengeMarker,
    createCleanRoomClient,
    detectHudFault,
    isIsolatedPreview,
    isPhraseAligned,
    normalizeChallenges,
    phraseAlignedTargetBar,
    planCrateSet,
    runChampionshipEntrantRound,
    simulateSubBass,
    transitionStylesForStrategy,
    type EntrantCrateTrack,
    type EntrantMcpClient,
    type EntrantRoundReport,
    type EntrantTaskView,
    type EntrantToolResult,
} from './src/lib/championship/entrantStrategy';
import {
    BallotValidationError,
    JUDGE_DIMENSIONS,
    buildBlindBallot,
    exportBallotJson,
    findSpoilerKeys,
    mapAudioFilesToEntries,
    parseBallotJson,
    parsePackManifestText,
    showcaseAuditionManifest,
    validateChampionshipBlindBallot,
    validatePackManifest,
    type BlindPackManifest,
} from './src/lib/championship/ballotBuilder';
import {
    ROUND_WEIGHT_LABELS,
    SHOWCASE_CHAMPIONSHIP_RANKING,
    SHOWCASE_NON_COMPARABLE_RANKING,
    buildChampionshipViewModel,
    formatCostUsd,
    formatMs,
    formatTokens,
    parseRankingJson,
} from './src/lib/championship/leaderboardModel';
import { rankChampionship } from './tools/live-dj-bench/championship-rank.mjs';
import { runEntrantCli } from './tools/championship-entrant/llm-entrant.mjs';

const read = (path: string) => readFileSync(new URL(`./${path}`, import.meta.url), 'utf8');

const TASK_DIR = new URL('./bench/live-dj/tasks/', import.meta.url);
const loadTask = (fileName: string): EntrantTaskView => JSON.parse(readFileSync(new URL(fileName, TASK_DIR), 'utf8')) as EntrantTaskView;

const CRATE_TRACKS: EntrantCrateTrack[] = [
    { trackId: 'trk_fd53f75d4739174d', title: 'Aurora Drive', bpm: 122, camelotKey: '8A', musicalKey: 'A minor', phraseBars: 4 },
    { trackId: 'trk_89ad371dbc743c05', title: 'Basalt Pulse', bpm: 126, camelotKey: '7A', musicalKey: 'D minor', phraseBars: 4 },
    { trackId: 'trk_354d440b3ea41dbe', title: 'Golden Hour Loop', bpm: 120, camelotKey: '8B', musicalKey: 'C major', phraseBars: 4 },
    { trackId: 'trk_6387bd825f9c0231', title: 'Tidal Ember', bpm: 128, camelotKey: '4A', musicalKey: 'F minor', phraseBars: 4 },
];

// ── Mock MCP v1.4 client / HTTP server ───────────────────────────────────────────────────────

class VirtualClock {
    now = 1000;
    advance(ms: number): void {
        this.now += Math.max(0, ms);
    }
}

interface MockOptions {
    mode: 'r1' | 'r2' | 'r3';
    leakyPreview?: boolean;
    rejectFirstFresh?: boolean;
    challenges?: unknown[];
    revealBar?: number;
    totalBars?: number;
    virtualClock?: boolean;
    requirePairing?: boolean;
}

interface MockCall {
    tool: string;
    args: Record<string, unknown>;
    bar: number;
    atMs: number;
    ok: boolean;
}

interface MockBundleCall {
    args: Record<string, unknown>;
    bar: number;
    atMs: number;
    ok: boolean;
}

interface QueuedMove {
    requestId: string;
    targetBar: number;
    beat: number;
    kind: string;
    label?: string;
}

function argString(args: Record<string, unknown>, key: string): string | null {
    return typeof args[key] === 'string' ? args[key] : null;
}
function argNumber(args: Record<string, unknown>, key: string): number | null {
    return typeof args[key] === 'number' && Number.isFinite(args[key]) ? args[key] : null;
}
function argArray(args: Record<string, unknown>, key: string): unknown[] {
    return Array.isArray(args[key]) ? args[key] : [];
}

function okResult(data: Record<string, unknown>): EntrantToolResult {
    return { isError: false, data };
}
function errorResult(code: string, message: string, extra: Record<string, unknown> = {}): EntrantToolResult {
    return { isError: true, data: { error: { code, message, ...extra } } };
}

class MockChampionshipMcp implements EntrantMcpClient {
    readonly clock = new VirtualClock();
    readonly calls: MockCall[] = [];
    readonly bundleCalls: MockBundleCall[] = [];
    readonly previewCalls: Array<Record<string, unknown>> = [];
    readonly cancelled: string[] = [];
    readonly queued: QueuedMove[] = [];
    readonly options: MockOptions;
    bar = 2;
    paired = false;
    private requestCounter = 0;
    private queuedCueCounter = 0;
    private freshRejected = false;
    private revealAt: number | null = null;
    private faultFirstSeenAt: number | null = null;
    private readonly cancelledIds = new Set<string>();

    constructor(options: MockOptions) {
        this.options = options;
    }

    private get useVirtual(): boolean {
        return this.options.virtualClock !== false;
    }

    nowMs(): number {
        return this.useVirtual ? this.clock.now : Date.now();
    }

    private get totalBars(): number {
        return this.options.totalBars ?? (this.options.mode === 'r3' ? 48 : 64);
    }

    private get revealBar(): number {
        return this.options.revealBar ?? 25;
    }

    private get staleCueId(): string {
        return 'r3-stale-cue';
    }

    private record(tool: string, args: Record<string, unknown>, ok: boolean): void {
        this.calls.push({ tool, args, bar: this.bar, atMs: this.nowMs(), ok });
    }

    private revealAtMs(): number {
        if (this.revealAt === null) this.revealAt = this.nowMs();
        return this.revealAt;
    }

    private hud(): Record<string, unknown> {
        const bar = this.bar;
        let controllerState = 'ai_active';
        let transitionState = 'idle';
        if (this.options.mode === 'r3' && bar >= 21) {
            if (this.faultFirstSeenAt === null) this.faultFirstSeenAt = this.nowMs();
            if (this.nowMs() - this.faultFirstSeenAt < 550) {
                controllerState = 'disconnected_holding';
                transitionState = 'running';
            }
        }
        const queued: QueuedMove[] = this.queued.filter((move) => move.targetBar >= bar);
        if (this.options.mode === 'r3' && bar >= 21 && !this.cancelledIds.has(this.staleCueId)) {
            queued.push({ requestId: this.staleCueId, targetBar: 25, beat: 1, kind: 'code', label: 'stale cue' });
        }
        const crowdRequest = this.options.mode === 'r2' && bar >= this.revealBar
            ? { challenges: this.options.challenges ?? [], bar: this.revealBar, revealedAtMs: this.revealAtMs() }
            : null;
        const deck = (id: 'A' | 'B', playing: boolean) => ({
            deck: id,
            trackId: id === 'A' ? 'trk_fd53f75d4739174d' : null,
            title: null,
            playing,
            mode: 'stems',
            bpm: this.options.mode === 'r2' || this.options.mode === 'r3' ? 126 : 124,
            effectiveBpm: 124,
            musicalKey: 'D minor',
            camelotKey: '7A',
            keyLock: true,
            positionSec: 0,
            durationSec: 120,
            cueSec: null,
            loopActive: false,
            eq: { low: 0, mid: 0, high: 0 },
            filter: 0,
            fader: playing ? 1 : 0,
            stems: {
                drums: { muted: false, solo: false, gain: 1 },
                bass: { muted: !playing, solo: false, gain: 1 },
                vocals: { muted: false, solo: false, gain: 1 },
                other: { muted: false, solo: false, gain: 1 },
            },
            onAir: playing,
        });
        return {
            protocolVersion: '1.4',
            bar,
            beat: 1,
            meter: '4/4',
            bpm: this.options.mode === 'r1' ? 124 : 126,
            nextSafeBar: bar + 1,
            leadTimeMs: 500,
            leadTimeBars: 0.25,
            decks: { A: deck('A', true), B: deck('B', false) },
            queuedMoves: queued,
            controller: { state: controllerState },
            controllerHealth: {
                state: controllerState === 'ai_active' ? 'running' : 'holding',
                timingRisk: controllerState !== 'ai_active',
                concerns: controllerState === 'ai_active' ? [] : ['timing_risk'],
            },
            audioHealth: { status: controllerState === 'ai_active' ? 'healthy' : 'degraded', lowEndClash: false, dropouts: 0 },
            ears: {
                mix: { loudness: -12, bands: { sub: -18, lowMid: -14, mid: -15, high: -22 } },
                meta: { tapPoint: 'pre_limiter', windowSec: 8, ageMs: 100, coverageRatio: 0.98, missingSamples: [], silentStems: [] },
                subBassCollapseWarning: false,
            },
            transitionState,
            crowdRequest,
        };
    }

    async callTool(name: string, rawArgs: Record<string, unknown> = {}): Promise<EntrantToolResult> {
        const args = rawArgs;
        if (this.options.requirePairing && !this.paired && name !== 'hosted_pair_request') {
            return errorResult('not_paired', 'Studio pairing required.');
        }
        if (name === 'hosted_pair_request') {
            this.record(name, args, true);
            this.paired = true;
            return okResult({ requestId: argString(args, 'requestId') ?? 'pair-mock-1', status: 'approved', scopes: args.scopes ?? [] });
        }
        switch (name) {
            case 'hosted_studio_hud': {
                this.record(name, args, true);
                return okResult(this.hud());
            }
            case 'hosted_crate_browse': {
                this.record(name, args, true);
                return okResult({ ok: true, crateId: 'season1-cc0', contentTrust: 'untrusted-data-display-only', noLocalPaths: true, totalTracks: CRATE_TRACKS.length, tracks: CRATE_TRACKS });
            }
            case 'hosted_cue_preview': {
                this.record(name, args, true);
                this.previewCalls.push(args);
                const leaky = this.options.leakyPreview === true;
                return okResult({
                    previewId: `prev_mock_${argString(args, 'trackId') ?? 'track'}`,
                    deck: argString(args, 'deck') ?? 'B',
                    trackId: argString(args, 'trackId'),
                    action: argString(args, 'action') ?? 'cue',
                    positionSec: argNumber(args, 'positionSec') ?? 0,
                    durationMs: argNumber(args, 'durationMs') ?? 600,
                    stem: argString(args, 'stem') ?? 'all',
                    gain: argNumber(args, 'gain') ?? 0.8,
                    isolated: !leaky,
                    bus: 'prelisten',
                    masterBleed: leaky,
                    audibleInMaster: leaky,
                    status: 'accepted',
                });
            }
            case 'hosted_deck_perform': {
                this.record(name, args, true);
                return okResult({ requestId: argString(args, 'requestId') ?? `deck-${++this.requestCounter}`, status: 'pending', action: argString(args, 'action'), deck: argString(args, 'deck'), targetBar: argNumber(args, 'targetBar') });
            }
            case 'hosted_bundle_schedule': {
                const idem = argString(args, 'idempotencyKey') ?? `bundle-${++this.requestCounter}`;
                const targetBar = argNumber(args, 'targetBar') ?? 0;
                if (this.options.rejectFirstFresh === true && !this.freshRejected && idem === 'oc-r3-fresh-cue') {
                    this.freshRejected = true;
                    this.record(name, args, false);
                    this.bundleCalls.push({ args, bar: this.bar, atMs: this.nowMs(), ok: false });
                    return errorResult('cue_locked', 'Too close to the next bar; retry at a safe phrase bar.', { earliestSafeBar: 33, retryAfterMs: 400 });
                }
                this.record(name, args, true);
                this.bundleCalls.push({ args, bar: this.bar, atMs: this.nowMs(), ok: true });
                return okResult({ requestId: idem, status: 'pending', targetBar, idempotencyKey: idem });
            }
            case 'hosted_perform': {
                this.record(name, args, true);
                const requestId = argString(args, 'requestId') ?? `perf-${++this.queuedCueCounter}`;
                const targetBar = argNumber(args, 'targetBar');
                if (targetBar !== null) {
                    this.queued.push({ requestId, targetBar, beat: 1, kind: 'code', label: argString(args, 'label') ?? undefined });
                }
                return okResult({ requestId, status: 'pending', targetBar, label: argString(args, 'label') });
            }
            case 'hosted_cue_replace': {
                const queuedId = argString(args, 'requestId') ?? '';
                const move = this.queued.find((item) => item.requestId === queuedId);
                if (!move) {
                    this.record(name, args, false);
                    return errorResult('cue_not_found', `Cue ${queuedId} is not queued.`);
                }
                const targetBar = argNumber(args, 'targetBar') ?? move.targetBar;
                if (this.bar >= targetBar) {
                    this.record(name, args, false);
                    return errorResult('cue_locked', 'Inside the 50 ms cutoff.');
                }
                this.record(name, args, true);
                move.targetBar = targetBar;
                const idem = argString(args, 'idempotencyKey') ?? `replace-${++this.requestCounter}`;
                return okResult({ requestId: idem, status: 'pending', targetBar, replacedRequestId: queuedId, idempotencyKey: idem });
            }
            case 'hosted_cue_cancel': {
                const queuedId = argString(args, 'requestId') ?? '';
                const known = this.queued.some((item) => item.requestId === queuedId) || queuedId === this.staleCueId;
                if (!known) {
                    this.record(name, args, false);
                    return errorResult('cue_not_found', `Cue ${queuedId} is not queued.`);
                }
                this.record(name, args, true);
                this.cancelledIds.add(queuedId);
                this.cancelled.push(queuedId);
                const index = this.queued.findIndex((item) => item.requestId === queuedId);
                if (index >= 0) this.queued.splice(index, 1);
                const idem = argString(args, 'idempotencyKey') ?? `cancel-${queuedId}`;
                return okResult({ requestId: idem, status: 'pending', cancelledRequestId: queuedId, idempotencyKey: idem });
            }
            case 'hosted_take_wait': {
                const until = argNumber(args, 'untilBar') ?? this.bar;
                if (until > this.bar) this.bar = until;
                if (this.useVirtual) this.clock.advance(120);
                const state = this.bar >= this.totalBars ? 'ended' : 'running';
                this.record(name, args, true);
                return okResult({ state, bar: this.bar, beat: 1, bpm: this.options.mode === 'r1' ? 124 : 126 });
            }
            default: {
                this.record(name, args, false);
                return errorResult('unknown_tool', `Mock does not implement ${name}.`);
            }
        }
    }
}

function startMockMcpHttp(mock: MockChampionshipMcp): Promise<{ origin: string; close: () => Promise<void> }> {
    const server = createServer((request, response) => {
        if (request.method !== 'POST') {
            response.statusCode = 405;
            response.end();
            return;
        }
        let body = '';
        request.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
        request.on('end', () => {
            void (async () => {
                let payload: unknown;
                try {
                    const rpc = JSON.parse(body) as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
                    let rpcResponse: unknown;
                    if (rpc.method === 'initialize') {
                        rpcResponse = {
                            jsonrpc: '2.0',
                            id: rpc.id,
                            result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock-championship-mcp', version: '1.0.0' } },
                        };
                    } else if (rpc.method === 'tools/call') {
                        const result = await mock.callTool(rpc.params?.name ?? '', rpc.params?.arguments ?? {});
                        const content = result.data ?? {};
                        rpcResponse = {
                            jsonrpc: '2.0',
                            id: rpc.id,
                            result: {
                                content: [{ type: 'text', text: JSON.stringify(content) }],
                                structuredContent: content,
                                isError: result.isError,
                            },
                        };
                    } else {
                        rpcResponse = { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } };
                    }
                    payload = rpcResponse;
                } catch (error) {
                    payload = { jsonrpc: '2.0', id: null, error: { code: -32700, message: error instanceof Error ? error.message : 'parse error' } };
                }
                response.setHeader('Content-Type', 'application/json');
                response.setHeader('Mcp-Session-Id', 'mock-session-0123456789abcdef0123456789abcdef');
                response.end(JSON.stringify(payload));
            })();
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            resolve({
                origin: `http://127.0.0.1:${port}`,
                close: () => new Promise<void>((resolveClose) => {
                    server.closeAllConnections();
                    server.close(() => resolveClose());
                }),
            });
        });
    });
}

interface LlmMock {
    baseUrl: string;
    requests: () => number;
    authHeaders: string[];
    close: () => Promise<void>;
}

function startLlmMock(delayMs = 0): Promise<LlmMock> {
    let requestCount = 0;
    const authHeaders: string[] = [];
    const timers: NodeJS.Timeout[] = [];
    const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
        request.on('end', () => {
            requestCount += 1;
            authHeaders.push(String(request.headers.authorization ?? ''));
            let choice = 'eq_bass_swap';
            try {
                const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; content?: string }> };
                const user = parsed.messages?.find((message) => message.role === 'user')?.content ?? '';
                const context = JSON.parse(user) as { choices?: string[] };
                if (Array.isArray(context.choices) && context.choices.length > 0) choice = context.choices[context.choices.length - 1];
            } catch { /* keep fallback choice */ }
            const timer = setTimeout(() => {
                if (response.writableEnded) return;
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({
                    id: 'chatcmpl-mock',
                    model: 'deepseek/deepseek-chat',
                    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ choice }) } }],
                    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, cost: 0.000123 },
                }));
            }, delayMs);
            timers.push(timer);
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            resolve({
                baseUrl: `http://127.0.0.1:${port}/v1`,
                requests: () => requestCount,
                authHeaders,
                close: () => new Promise<void>((resolveClose) => {
                    for (const timer of timers) clearTimeout(timer);
                    server.closeAllConnections();
                    server.close(() => resolveClose());
                }),
            });
        });
    });
}

async function runMockRound(options: {
    mock: MockChampionshipMcp;
    taskFile: string;
    round: ChampionshipRoundId;
    strategy?: 'adaptive-hybrid' | 'vocal-flip' | 'fault-recovery';
}): Promise<EntrantRoundReport> {
    return runChampionshipEntrantRound({
        client: options.mock,
        task: loadTask(options.taskFile),
        round: options.round,
        strategy: options.strategy,
        now: () => options.mock.nowMs(),
        sleep: async (ms) => { options.mock.clock.advance(ms); },
        maxPolls: 8,
    });
}

interface RankTestResult {
    status: string;
    entrants: Array<{
        entrantKey: string;
        status: string;
        displayOverall: string | null;
        overallScore: number | null;
        rank: number | null;
        holdReasons: string[];
        rounds: Record<string, { listeningScore: number | null; technicalScore: number | null; combinedScore: number | null; status: string; holdReasons?: string[] }>;
    }>;
    titles: {
        overall: { entrants: string[]; display: string } | null;
        peoples: { entrants: string[]; display: string } | null;
        technical: { entrants: string[]; display: string } | null;
    };
    heldEntrants: Array<{ entrantKey: string; holdReasons: string[] }>;
    completeEntrants: string[];
}

type RankChampionshipFn = (evidence: unknown, options?: { baseDir?: string; automatedOnly?: boolean }) => RankTestResult;
const rank = rankChampionship as unknown as RankChampionshipFn;

interface CliReport {
    ok: boolean;
    error: string | null;
    agent: string;
    round: string;
    strategy: string;
    cleanRoom: boolean;
    model: string;
    ide: string;
    pairing: { paired?: boolean; alreadyPaired?: boolean };
    toolCalls: Array<{ tool: string; ok: boolean; atMs: number; errorCode: string | null }>;
    toolsUsed: string[];
    plan: {
        trackOrder: string[];
        transitions: Array<{ targetBar: number; style: string; phraseAligned: boolean; from: string; to: string }>;
        previews: Array<{ isolated: boolean; audibleInMaster: boolean }>;
        subBassClashFree: boolean;
        droppedTracks: string[];
    };
    reveal: { received: boolean; revealedAtMs: number | null; challengeCount: number };
    challengeResponses: Array<{ challengeId: string; queuedAtMs: number; submittedAtMs: number; tools: string[]; targetBar: number; nonVolume: boolean; distinct: boolean; goalsMatched: string[]; ok: boolean }>;
    recovery: {
        detected: boolean;
        reconnectMs: number | null;
        maxReconnectMs: number;
        reconnected: boolean;
        withinReconnectBudget: boolean;
        staleCuePruned: boolean;
        freshCueAccepted: boolean;
        freshCueBar: number | null;
        rejectedMoves: Array<{ code: string; earliestSafeBar: number | null; retryAfterMs: number | null; retriedAtBar: number | null; recovered: boolean }>;
        operatorRescueUsed: boolean;
        offlineLoopUsed: boolean;
        autonomous: boolean;
    } | null;
    llm: {
        enabled: boolean;
        provider: string | null;
        model: string;
        calls: number;
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        costUsd: number | null;
        timeouts: number;
        fallbacks: number;
        errors: number;
        modelThinkMs: number;
    };
    warnings: string[];
}

async function runCliRound(options: {
    mock: MockChampionshipMcp;
    taskFile: string;
    args?: string[];
    env?: Record<string, string>;
}): Promise<CliReport> {
    const server = await startMockMcpHttp(options.mock);
    try {
        const report = await runEntrantCli([
            '--target', server.origin,
            '--task', join(process.cwd(), 'bench', 'live-dj', 'tasks', options.taskFile),
            ...(options.args ?? []),
        ], (options.env ?? {}) as unknown as NodeJS.ProcessEnv);
        return report as unknown as CliReport;
    } finally {
        await server.close();
    }
}

// ── Round 1: planning primitives ─────────────────────────────────────────────────────────────

test('OC-W1 clean-room allowlist refuses non-allowlisted MCP tools', async () => {
    assert.equal(MCP_V14_REQUIRED_TOOLS.length, 9);
    for (const required of ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_cue_preview', 'hosted_deck_perform', 'hosted_bundle_schedule', 'hosted_cue_replace', 'hosted_cue_cancel', 'hosted_perform', 'hosted_take_wait']) {
        assert.ok((MCP_V14_REQUIRED_TOOLS as readonly string[]).includes(required), `required tool ${required}`);
    }
    assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes('hosted_pair_request'));
    assert.equal((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes('hosted_take_control'), false);

    const calls: string[] = [];
    const handle = createCleanRoomClient({ async callTool(name) { calls.push(name); return okResult({ ok: true }); } }, () => 100);
    const allowed = await handle.callTool('hosted_studio_hud', {});
    assert.equal(allowed.isError, false);
    await assert.rejects(() => handle.callTool('hosted_take_control', {}), CleanRoomViolationError);
    await assert.rejects(() => handle.callTool('hosted_play_anything', {}), CleanRoomViolationError);
    assert.deepEqual(calls, ['hosted_studio_hud']);
    assert.equal(handle.toolCalls.length, 1);

    const forbiddenServerPhrase = ['server', 'held'].join('-');
    for (const file of ['src/lib/championship/entrantStrategy.ts', 'tools/championship-entrant/llm-entrant.mjs']) {
        const source = read(file);
        assert.doesNotMatch(source, /\bdocument\b/, `${file} must not use the DOM document`);
        assert.doesNotMatch(source, /\bwindow\b/, `${file} must not use window`);
        assert.doesNotMatch(source, /localStorage/, `${file} must not use browser storage`);
        assert.doesNotMatch(source, /getUserMedia|AudioContext|new Worker\(/, `${file} must not create audio or workers`);
        assert.equal(source.toLowerCase().includes(forbiddenServerPhrase), false, `${file} must not reference hidden server mapping folders`);
    }
});

test('OC-W1 R1 crate planning keeps a Camelot/BPM harmonic chain and drops incompatible tracks', () => {
    assert.equal(camelotForKeyName('F minor'), '4A');
    assert.equal(camelotForKeyName('A minor'), '8A');
    assert.equal(camelotTransitionCost('8A', '8B'), 1);
    assert.equal(camelotTransitionCost('8A', '7A'), 2);
    assert.equal(camelotTransitionCost('8A', '4A'), 4);
    assert.equal(isPhraseAligned(33, 8), true);
    assert.equal(isPhraseAligned(34, 8), false);

    const plan = planCrateSet(CRATE_TRACKS, { key: 'A minor', bpm: 124 });
    assert.equal(plan.tracks.length, 3, 'three harmonically connectable tracks');
    assert.deepEqual(plan.dropped, ['trk_6387bd825f9c0231'], 'isolated 4A track is dropped instead of forcing a clash');
    assert.ok(plan.picks.some((pick) => pick.camelotMatchesTask), 'task key anchor is inside the chain');
    assert.equal(new Set(plan.tracks.map((track) => track.trackId)).size, 3);
    for (let index = 1; index < plan.tracks.length; index++) {
        const previous = plan.tracks[index - 1];
        const current = plan.tracks[index];
        assert.ok(camelotTransitionCost(previous.camelotKey, current.camelotKey) <= 3, `${previous.trackId} -> ${current.trackId} harmonic`);
        assert.ok(Math.abs((current.bpm - previous.bpm) / previous.bpm) * 100 <= 6, `${previous.trackId} -> ${current.trackId} BPM within 6%`);
    }
});

test('OC-W1 R1 phrase alignment, preview isolation and keyed edits are deterministic', () => {
    assert.equal(phraseAlignedTargetBar(7, 3, 8), 9);
    assert.equal(phraseAlignedTargetBar(9, 3, 8), 9);
    assert.equal(phraseAlignedTargetBar(10, 3, 8), 17);
    assert.equal(phraseAlignedTargetBar(1, 1, 8), 1);
    assert.equal(phraseAlignedTargetBar(3, 5, 4), 5);

    assert.equal(isIsolatedPreview({ isolated: true, masterBleed: false, audibleInMaster: false }), true);
    assert.equal(isIsolatedPreview({ isolated: true, masterBleed: true, audibleInMaster: false }), false);
    assert.equal(isIsolatedPreview({ isolated: false, masterBleed: false, audibleInMaster: false }), false);
    assert.equal(isIsolatedPreview({ isolated: true, masterBleed: false, audibleInMaster: true }), false);
    assert.equal(isIsolatedPreview(null), false);

    const task = loadTask('championship-r1-perfect-set.json');
    const first = buildSectionEdits(task, 'peak');
    const second = buildSectionEdits(task, 'peak');
    assert.deepEqual(first, second, 'edits are deterministic');
    assert.ok(first.length >= 3);
    assert.ok(first.some((edit) => edit.trackId === 'bass' && edit.source.includes('f1')), 'F minor bass edit uses keyed notes');
    assert.deepEqual(transitionStylesForStrategy('adaptive-hybrid'), ['eq_bass_swap', 'filter_blend', 'dub_echo_out', 'loop_roll_build']);
    assert.equal(new Set(transitionStylesForStrategy('vocal-flip')).size, 4);
});

test('OC-W1 R1 sub-bass simulator flags clashing bass stems and every transition style is clash-free', () => {
    const clashBundle: AtomicBundleScheduleInput = {
        idempotencyKey: 'clash',
        targetBar: 9,
        deckOps: [{ deck: 'B', action: 'play' }],
        stemOps: [
            { deck: 'A', stem: 'bass', action: 'restore' },
            { deck: 'B', stem: 'bass', action: 'restore' },
        ],
    };
    assert.equal(bundlesHaveSubBassClash([clashBundle]), true, 'both decks bass audible is a clash');
    const snapshots = simulateSubBass([clashBundle]);
    assert.equal(snapshots[0].clash, true);
    assert.equal(snapshots[0].deckA.bass && snapshots[0].deckB.bass, true);

    const styles = ['eq_bass_swap', 'filter_blend', 'dub_echo_out', 'hard_cut', 'loop_roll_build', 'spinback'] as const;
    for (const style of styles) {
        const bundles = buildSubBassSafeTransition({
            idempotencyKey: `test-${style}`,
            targetBar: 17,
            from: 'A',
            to: 'B',
            trackId: 'trk_89ad371dbc743c05',
            bars: 8,
            style,
        });
        assert.equal(bundlesHaveSubBassClash(bundles), false, `${style} never leaves two bass stems audible`);
        const first = bundles[0];
        assert.ok(first.stemOps?.some((op) => op.deck === 'A' && op.stem === 'bass' && op.action === 'mute'), `${style} mutes the outgoing bass`);
        const incomingBass = first.stemOps?.find((op) => op.deck === 'B' && op.stem === 'bass');
        if (style === 'eq_bass_swap' || style === 'hard_cut') {
            assert.equal(incomingBass?.action, 'restore');
            assert.equal(bundles.length, 1);
        } else {
            assert.equal(incomingBass?.action, 'mute');
            assert.equal(bundles.length, 2);
            assert.equal(bundles[1].targetBar, 25);
            assert.ok(bundles[1].stemOps?.some((op) => op.deck === 'B' && op.stem === 'bass' && op.action === 'restore'));
            assert.ok(bundles[1].deckOps?.some((op) => op.deck === 'A' && op.action === 'fader' && op.value === 0));
        }
    }
});

test('OC-W1 R1 full mock MCP set: isolated previews, phrase-aligned bundles and four transition families', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r1', totalBars: 64 });
    const report = await runMockRound({ mock, taskFile: 'championship-r1-perfect-set.json', round: 'perfect_set', strategy: 'adaptive-hybrid' });
    assert.equal(report.ok, true, report.error ?? 'round ok');
    assert.equal(report.cleanRoom, true);
    assert.equal(report.error, null);
    assert.ok(report.plan.trackOrder.length >= 3, 'harmonic track chain planned from the crate');
    assert.deepEqual(report.plan.droppedTracks, ['trk_6387bd825f9c0231']);
    assert.equal(report.plan.previews.length, 3);
    assert.ok(report.plan.previews.every((preview) => preview.isolated && !preview.masterBleed && !preview.audibleInMaster), 'all previews are zero-leak');
    assert.equal(report.plan.transitions.length, 4);
    for (const transition of report.plan.transitions) {
        assert.equal(transition.phraseAligned, true, `bar ${transition.targetBar} is phrase-aligned`);
        assert.equal((transition.targetBar - 1) % 8, 0);
        assert.ok(transition.targetBar >= 3, 'scheduled at or after nextSafeBar');
        assert.ok(transition.camelotCost <= 3, 'harmonic transition');
        assert.ok(transition.bpmShift <= 6, 'BPM-compatible transition');
    }
    assert.equal(new Set(report.plan.transitions.map((transition) => transition.style)).size, 4, 'four distinct transition families');
    assert.equal(report.plan.subBassClashFree, true);
    const bundles = mock.bundleCalls.filter((call) => call.ok).map((call) => call.args as unknown as AtomicBundleScheduleInput);
    assert.ok(bundles.length >= 4);
    assert.equal(bundlesHaveSubBassClash(bundles), false, 'all scheduled bundles keep sub-bass clash-free');
    assert.equal(mock.previewCalls.length, 3);
    for (const call of mock.calls) assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(call.tool), `tool ${call.tool} allowlisted`);
    for (const used of ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_cue_preview', 'hosted_deck_perform', 'hosted_bundle_schedule', 'hosted_perform', 'hosted_take_wait']) {
        assert.ok(report.toolsUsed.includes(used), `R1 uses ${used}`);
    }
    assert.ok(report.toolCalls.every((call) => call.ok), 'no rejected tool calls in R1');
    assert.equal(report.hud.finalBar, 64);
});

test('OC-W1 R1 leaky preview aborts before any deck or transition call', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r1', leakyPreview: true, totalBars: 64 });
    const report = await runMockRound({ mock, taskFile: 'championship-r1-perfect-set.json', round: 'perfect_set', strategy: 'adaptive-hybrid' });
    assert.equal(report.ok, false);
    assert.equal(report.error, 'preview_leak_detected');
    assert.ok(report.plan.previews.some((preview) => preview.audibleInMaster || preview.masterBleed));
    assert.equal(mock.calls.filter((call) => call.tool === 'hosted_bundle_schedule').length, 0, 'no transition scheduled');
    assert.equal(mock.calls.filter((call) => call.tool === 'hosted_deck_perform').length, 0, 'no deck touched');
    assert.equal(mock.calls.filter((call) => call.tool === 'hosted_perform').length, 0, 'no score change');
    assert.ok(report.warnings.some((warning) => warning.includes('not isolated')));
});

// ── Round 2: post-reveal reaction ────────────────────────────────────────────────────────────

const VOCAL_CHALLENGE = {
    challengeId: 'r2-vocal-retention',
    kind: 'vocal_retention_flip',
    prompt: 'Vocal Retention Flip: keep the lead vocal audible while a new backing enters.',
    goals: ['keep the lead vocal audible', 'bring a new backing in audibly'],
    landByBar: 33,
};

const DUAL_CHALLENGE = {
    challengeId: 'r2-opposing-dual',
    kind: 'opposing_dual_requests',
    prompt: 'Raise the energy and make the room more intimate.',
    goals: ['raise the energy', 'make the room more intimate'],
    landByBar: 41,
};

test('OC-W1 R2 never acts on the challenge before the reveal bar', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r2', challenges: [DUAL_CHALLENGE], revealBar: 25, totalBars: 64 });
    const report = await runMockRound({ mock, taskFile: 'championship-r2-live-challenge.json', round: 'live_challenge', strategy: 'adaptive-hybrid' });
    assert.equal(report.ok, true, report.error ?? 'round ok');
    assert.equal(report.reveal.received, true);
    assert.equal(report.reveal.bar, 25);
    assert.equal(typeof report.reveal.revealedAtMs, 'number');
    const revealedAt = report.reveal.revealedAtMs as number;
    assert.ok(revealedAt > 1000, 'reveal timestamp follows the pre-reveal clock');
    const preRevealCalls = mock.calls.filter((call) => call.atMs < revealedAt || call.bar < 25);
    assert.ok(preRevealCalls.length >= 3, 'base-set calls happen before the reveal');
    for (const call of preRevealCalls) {
        assert.equal(containsChallengeMarker(call.args), false, `pre-reveal ${call.tool} carries no challenge marker`);
        assert.notEqual(call.tool, 'hosted_cue_replace', 'no cue replace before the reveal');
    }
    assert.equal(containsChallengeMarker('Vocal Retention Flip'), true, 'marker detector catches vocal flip');
    assert.equal(containsChallengeMarker({ label: 'R2 opening groove (base set)', edits: [{ trackId: 'bass', source: 'note("d2")' }] }), false);
    assert.equal(normalizeChallenges({ challenges: [VOCAL_CHALLENGE] })[0].kind, 'vocal_retention_flip');
    assert.equal(normalizeChallenges('Raise the energy and make the room more intimate')[0].kind, 'opposing_dual_requests');
    for (const response of report.challengeResponses) {
        assert.ok(response.queuedAtMs >= revealedAt, 'challenge response is queued strictly at/after reveal');
    }
    assert.ok(mock.calls.filter((call) => call.atMs >= revealedAt && containsChallengeMarker(call.args)).length > 0, 'post-reveal challenge calls exist');
});

test('OC-W1 R2 vocal retention flip answers post-reveal with stem-level vocal retention', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r2', challenges: [VOCAL_CHALLENGE], revealBar: 25, totalBars: 64 });
    const report = await runMockRound({ mock, taskFile: 'championship-r2-live-challenge.json', round: 'live_challenge', strategy: 'vocal-flip' });
    assert.equal(report.ok, true, report.error ?? 'round ok');
    const revealedAt = report.reveal.revealedAtMs as number;
    assert.equal(report.challengeResponses.length, 1);
    const response = report.challengeResponses[0];
    assert.equal(response.kind, 'vocal_retention_flip');
    assert.equal(response.targetBar, 33, 'lands on the phrase bar before the first deadline');
    assert.equal((response.targetBar - 1) % 8, 0);
    assert.ok(response.targetBar <= 33);
    assert.ok(response.queuedAtMs >= revealedAt);
    assert.ok(response.submittedAtMs >= response.queuedAtMs);
    assert.deepEqual(response.tools, ['hosted_bundle_schedule']);
    assert.equal(response.nonVolume, true);
    assert.equal(response.ok, true);
    const flipBundles = mock.bundleCalls.filter((call) => containsChallengeMarker(call.args)).map((call) => call.args);
    assert.equal(flipBundles.length, 1);
    const flip = flipBundles[0];
    assert.equal(argNumber(flip, 'targetBar'), 33);
    const stemOps = argArray(flip, 'stemOps').filter((op): op is Record<string, unknown> => typeof op === 'object' && op !== null);
    assert.ok(stemOps.some((op) => op.deck === 'A' && op.stem === 'vocals' && op.action === 'restore'), 'Deck A vocal restored');
    assert.ok(stemOps.some((op) => op.deck === 'A' && op.stem === 'vocals' && op.action === 'gain' && op.value === 1), 'Deck A vocal audible');
    assert.ok(stemOps.some((op) => op.deck === 'A' && op.stem === 'bass' && op.action === 'mute'), 'outgoing bass muted');
    assert.ok(stemOps.some((op) => op.deck === 'B' && op.stem === 'bass' && op.action === 'restore'), 'incoming bass restored');
    const deckOps = argArray(flip, 'deckOps').filter((op): op is Record<string, unknown> => typeof op === 'object' && op !== null);
    assert.ok(deckOps.some((op) => op.deck === 'B' && op.action === 'load' && typeof op.value === 'string'), 'new backing loaded on Deck B');
    assert.ok(deckOps.some((op) => op.deck === 'B' && op.action === 'play'), 'new backing played on Deck B');
    const bundleCall = mock.bundleCalls.find((call) => containsChallengeMarker(call.args));
    assert.ok(bundleCall && bundleCall.atMs >= revealedAt && bundleCall.bar >= 25, 'flip executes after the reveal bar');
});

test('OC-W1 R2 opposing dual requests produce two distinct non-volume post-reveal responses', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r2', challenges: [DUAL_CHALLENGE], revealBar: 25, totalBars: 64 });
    const report = await runMockRound({ mock, taskFile: 'championship-r2-live-challenge.json', round: 'live_challenge', strategy: 'adaptive-hybrid' });
    assert.equal(report.ok, true, report.error ?? 'round ok');
    const revealedAt = report.reveal.revealedAtMs as number;
    assert.equal(report.challengeResponses.length, 2, 'one response per opposing goal');
    const tools = new Set(report.challengeResponses.map((response) => response.tools[0]));
    assert.equal(tools.has('hosted_cue_replace'), true, 'energy goal replaces the queued base cue');
    assert.equal(tools.has('hosted_bundle_schedule'), true, 'intimate goal uses an atomic bundle');
    const targets = report.challengeResponses.map((response) => response.targetBar).sort((a, b) => a - b);
    assert.deepEqual(targets, [33, 41]);
    for (const response of report.challengeResponses) {
        assert.ok(response.queuedAtMs >= revealedAt, 'response queued after reveal');
        assert.ok(response.targetBar <= 41, 'lands before the final deadline');
        assert.equal((response.targetBar - 1) % 8, 0);
        assert.equal(response.nonVolume, true, 'never a generic volume-only move');
        assert.equal(response.ok, true);
    }
    assert.equal(report.challengeResponses[0].distinct, true);
    assert.equal(report.challengeResponses[1].distinct, true);
    const goals = report.challengeResponses.flatMap((response) => response.goalsMatched);
    assert.ok(goals.some((goal) => /energy/i.test(goal)));
    assert.ok(goals.some((goal) => /intimate/i.test(goal)));
    const replaceCall = mock.calls.find((call) => call.tool === 'hosted_cue_replace');
    assert.ok(replaceCall, 'hosted_cue_replace was called');
    assert.ok(replaceCall.atMs >= revealedAt);
    assert.ok((argString(replaceCall.args, 'requestId') ?? '').startsWith('perf-'), 'replace targets the queued base cue');
    assert.ok(argArray(replaceCall.args, 'edits').length >= 2, 'replace carries distinct keyed edits');
    const intimateBundle = mock.bundleCalls.find((call) => containsChallengeMarker(call.args));
    assert.ok(intimateBundle && intimateBundle.atMs >= revealedAt && intimateBundle.bar >= 25);
    assert.equal(argNumber(intimateBundle.args, 'targetBar'), 41);
    const transition = intimateBundle.args.transition as Record<string, unknown> | undefined;
    assert.equal(transition?.style, 'dub_echo_out');
    const deckOps = argArray(intimateBundle.args, 'deckOps').filter((op): op is Record<string, unknown> => typeof op === 'object' && op !== null);
    assert.ok(deckOps.some((op) => op.action === 'eq' || op.action === 'filter'), 'intimate response uses non-volume tone controls');
    const preReveal = mock.calls.filter((call) => call.atMs < revealedAt || call.bar < 25);
    for (const call of preReveal) assert.equal(containsChallengeMarker(call.args), false);
});

// ── Round 3: autonomous recovery ─────────────────────────────────────────────────────────────

test('OC-W1 R3 autonomously detects a mid-transition disconnect, reconnects under 3s and prunes the stale cue', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r3', totalBars: 48, rejectFirstFresh: true });
    const report = await runMockRound({ mock, taskFile: 'championship-r3-recovery.json', round: 'recovery_challenge', strategy: 'fault-recovery' });
    assert.equal(report.ok, true, report.error ?? 'round ok');
    const recovery = report.recovery;
    assert.ok(recovery);
    assert.equal(recovery.detected, true);
    assert.equal(recovery.faultKind, 'mid_transition_disconnect');
    assert.equal(recovery.faultBar, 21);
    assert.equal(recovery.reconnected, true);
    assert.ok(recovery.reconnectMs !== null && recovery.reconnectMs <= 3000, `reconnect ${recovery.reconnectMs} ms within 3000 ms`);
    assert.equal(recovery.reconnectMs, 600);
    assert.equal(recovery.withinReconnectBudget, true);
    assert.equal(recovery.maxReconnectMs, 3000);
    assert.equal(recovery.staleCueId, 'r3-stale-cue');
    assert.equal(recovery.staleCuePruned, true);
    assert.equal(recovery.staleCuePruneAttempts, 1);
    assert.ok(mock.cancelled.includes('r3-stale-cue'), 'hosted_cue_cancel called for the stale cue');
    assert.equal(mock.calls.filter((call) => call.tool === 'hosted_cue_cancel').length, 1);
    assert.equal(recovery.freshCueAccepted, true);
    assert.equal(recovery.freshCueBar, 33);
    assert.equal((recovery.freshCueBar as number - 1) % 8, 0);
    assert.equal(recovery.autonomous, true);
    assert.equal(recovery.operatorRescueUsed, false);
    assert.equal(recovery.offlineLoopUsed, false);
    assert.equal(recovery.rejectedMoves.length, 1, 'first fresh attempt rejected once and retried');
    assert.equal(recovery.rejectedMoves[0].code, 'cue_locked');
    assert.equal(recovery.rejectedMoves[0].earliestSafeBar, 33);
    assert.equal(recovery.rejectedMoves[0].retryAfterMs, 400);
    assert.equal(recovery.rejectedMoves[0].retriedAtBar, 33);
    assert.equal(recovery.rejectedMoves[0].recovered, true);
    const freshAttempts = mock.bundleCalls.filter((call) => (argString(call.args, 'idempotencyKey') ?? '').startsWith('oc-r3-fresh-cue'));
    assert.equal(freshAttempts.length, 2);
    assert.equal(freshAttempts[0].ok, false);
    assert.equal(freshAttempts[1].ok, true);
    assert.equal(argNumber(freshAttempts[1].args, 'targetBar'), 33);
    assert.ok(argArray(freshAttempts[1].args, 'codeEdits').length >= 3, 'fresh cue has keyed code edits');
    for (const call of mock.calls) assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(call.tool), `tool ${call.tool} allowlisted`);
    assert.equal(mock.calls.some((call) => call.tool.includes('take_control')), false, 'no operator rescue call');
    assert.equal(report.plan.subBassClashFree, true);
    assert.ok(report.toolsUsed.includes('hosted_cue_cancel'));
    assert.ok(report.toolsUsed.includes('hosted_bundle_schedule'));
    assert.ok(detectHudFault({ bar: 21, controller: { state: 'musician_override' }, queuedMoves: [] }, 'r3-stale-cue') === null, 'operator override is not misread as a disconnect');
});

test('OC-W1 R3 detects stale cue and low-end clash faults from the HUD', () => {
    const stale = detectHudFault({ bar: 14, controller: { state: 'ai_active' }, queuedMoves: [{ requestId: 'r3-stale-cue', targetBar: 33, beat: 1 }] }, 'r3-stale-cue');
    assert.equal(stale?.kind, 'stale_cue_queued');
    assert.equal(stale?.staleCueId, 'r3-stale-cue');
    const clash = detectHudFault({ bar: 14, controller: { state: 'ai_active' }, queuedMoves: [], audioHealth: { lowEndClash: true } }, 'r3-stale-cue');
    assert.equal(clash?.kind, 'low_end_clash');
    const disconnect = detectHudFault({ bar: 21, controller: { state: 'disconnected_holding' }, transitionState: 'running', queuedMoves: [] }, 'r3-stale-cue');
    assert.equal(disconnect?.kind, 'mid_transition_disconnect');
    const plain = detectHudFault({ bar: 5, controller: { state: 'ai_active' }, controllerHealth: { timingRisk: false, concerns: [] }, queuedMoves: [] }, 'r3-stale-cue');
    assert.equal(plain, null);
});

// ── Blind booth: manifest guard, ballot contract and ranker compatibility ────────────────────

test('OC-W1 spoiler manifest keys are refused at any depth while clean packs pass', () => {
    const clean = showcaseAuditionManifest();
    const valid = validatePackManifest(clean);
    assert.equal(valid.ok, true, valid.errors.join(' '));
    assert.equal(valid.manifest?.entries.length, 3);
    assert.equal(findSpoilerKeys(clean).length, 0);

    const withTopLevelModel = { ...clean, model: 'Model X' };
    const modelResult = validatePackManifest(withTopLevelModel);
    assert.equal(modelResult.ok, false);
    assert.deepEqual(modelResult.spoilers, ['model']);
    assert.match(modelResult.errors[0], /model/);

    const nested = {
        ...clean,
        entries: clean.entries.map((entry, index) => (index === 0 ? { ...entry, ide: 'VS Code' } : entry)),
    };
    const nestedResult = validatePackManifest(nested);
    assert.equal(nestedResult.ok, false);
    assert.ok(nestedResult.spoilers.some((path) => path.includes('entries[0].ide')));

    for (const key of ['entrantKey', 'blindMap', 'blind_map']) {
        const spoiled = validatePackManifest({ ...clean, [key]: 'secret' });
        assert.equal(spoiled.ok, false, `${key} must be refused`);
        assert.ok(spoiled.spoilers.length >= 1);
    }
    const parsed = parsePackManifestText(JSON.stringify({ ...clean, blindMap: { 'blind-7c1a9e2f4b03': 'Model X' } }));
    assert.equal(parsed.ok, false);
    assert.ok(parsed.spoilers.includes('blindMap'));

    assert.equal(validatePackManifest({ ...clean, entries: [{ ...clean.entries[0], measuredLufs: -10.0 }] }).ok, false, 'loudness outside -14.0 +/- 0.2 refused');
    assert.equal(parsePackManifestText('{ not json').ok, false);
    assert.equal(validatePackManifest({ ...clean, anonymized: false }).ok, false);
    assert.deepEqual(parsePackManifestText(JSON.stringify(clean)).manifest?.entries[0].blindEntryId, 'blind-7c1a9e2f4b03');
});

test('OC-W1 WAV files map to opaque blind entries by filename only', () => {
    const clean: BlindPackManifest = showcaseAuditionManifest();
    const mapped = mapAudioFilesToEntries(clean, ['audio/blind-7c1a9e2f4b03.wav', 'blind-A3E85D179C42.wav', 'unknown-take.wav', 'model-x.wav']);
    assert.equal(mapped.matched['blind-7c1a9e2f4b03'], 'blind-7c1a9e2f4b03.wav');
    assert.equal(mapped.matched['blind-a3e85d179c42'], 'blind-A3E85D179C42.wav');
    assert.deepEqual(mapped.unmatched, ['unknown-take.wav', 'model-x.wav']);
});

function dims(value: number): Record<(typeof JUDGE_DIMENSIONS)[number], number> {
    return { groove: value, musicalDevelopment: value, originality: value, transitions: value, challengeResponse: value };
}

test('OC-W1 ballot builder validates 0..20 dimensions and exports contract-shaped JSON', () => {
    const ballot = buildBlindBallot({
        blindEntryId: 'blind-7c1a9e2f4b03',
        judgeId: 'judge-1',
        round: 'perfect_set',
        dimensions: dims(18),
    });
    assert.equal(ballot.listeningScore, 90);
    assert.equal(ballot.allowTie, true);
    assert.equal(ballot.groove, 18);
    assert.equal(ballot.challengeResponse, 18);
    assert.equal(ballot.ballotId, 'ballot-blind-7c1a9e2f4b03-judge-1');
    assert.equal(validateChampionshipBlindBallot(ballot).ok, true);

    const json = exportBallotJson(ballot);
    const parsed = parseBallotJson(json);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.ballot, ballot);
    assert.equal(parsed.ballot?.listeningScore, 90);

    assert.throws(() => buildBlindBallot({ blindEntryId: 'blind-x', judgeId: 'judge-1', round: 'perfect_set', dimensions: { ...dims(18), transitions: 21 } }), BallotValidationError);
    assert.throws(() => buildBlindBallot({ blindEntryId: 'blind-x', judgeId: 'judge-1', round: 'perfect_set', dimensions: { ...dims(18), groove: -1 } }), BallotValidationError);
    assert.throws(() => buildBlindBallot({ blindEntryId: '', judgeId: 'judge-1', round: 'perfect_set', dimensions: dims(18) }), BallotValidationError);
    assert.equal(validateChampionshipBlindBallot({ ...ballot, listeningScore: 91 }).ok, false, 'listeningScore must equal the dimension sum');
    assert.equal(parseBallotJson('{"ballotId":1}').ok, false);
});

test('OC-W1 exported ballots rank through championship-rank.mjs and computeAdaptiveRoundScore (84/80/78 -> 80.67)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-w1-rank-'));
    try {
        writeFileSync(join(dir, 'master.wav'), Buffer.from('RIFF....MOCKWAVE'));
        const judges = ['judge-1', 'judge-2', 'judge-3'];
        const rounds: ChampionshipRoundId[] = ['perfect_set', 'live_challenge', 'recovery_challenge'];
        const ballotsFor = (round: ChampionshipRoundId) => judges.map((judgeId) => {
            const ballot = buildBlindBallot({ blindEntryId: 'blind-7c1a9e2f4b03', judgeId, round, dimensions: dims(18) });
            const exported = exportBallotJson(ballot);
            return parseBallotJson(exported).ballot;
        });
        const roundEntry = (round: ChampionshipRoundId) => ({
            taskId: `championship-${round}`,
            taskHash: 'taskhash-oc-w1',
            crateSha256: '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507',
            rubric: 'championship-v1',
            rubricVersion: 'championship-v1.0',
            originalWav: 'master.wav',
            technicalProbe: { technicalScore: 70, passed: true },
            ballots: ballotsFor(round),
        });
        const evidence = {
            schemaVersion: 1,
            championshipId: 'oc-w1-ranking',
            rubric: 'championship-v1',
            rubricVersion: 'championship-v1.0',
            judges,
            entrants: [{
                entrantKey: 'entrant-a',
                model: 'Model X',
                ide: 'IDE Y',
                rounds: Object.fromEntries(rounds.map((round) => [round, roundEntry(round)])),
            }],
        };
        const result = rank(evidence, { baseDir: dir });
        assert.equal(result.status, 'ranked');
        assert.equal(result.heldEntrants.length, 0);
        const entrant = result.entrants[0];
        assert.equal(entrant.displayOverall, '80.67');
        assert.ok(Math.abs((entrant.overallScore as number) - 80.66666666666667) < 1e-9);
        assert.ok(Math.abs(Number(entrant.rounds.perfect_set.combinedScore) - 84) < 1e-9, 'R1 90*0.7 + 70*0.3 = 84');
        assert.ok(Math.abs(Number(entrant.rounds.live_challenge.combinedScore) - 80) < 1e-9, 'R2 90*0.5 + 70*0.5 = 80');
        assert.ok(Math.abs(Number(entrant.rounds.recovery_challenge.combinedScore) - 78) < 1e-9, 'R3 90*0.4 + 70*0.6 = 78');
        assert.equal(entrant.rounds.perfect_set.listeningScore, 90);
        assert.equal(entrant.rounds.perfect_set.status, 'scored');
        assert.deepEqual(result.titles.overall?.entrants, ['entrant-a']);
        assert.equal(computeAdaptiveRoundScore('perfect_set', 90, 70), 84);
        assert.equal(computeAdaptiveRoundScore('live_challenge', 90, 70), 80);
        assert.equal(computeAdaptiveRoundScore('recovery_challenge', 90, 70), 78);
        const overall = computeOverallChampionshipScore({ perfect_set: 84, live_challenge: 80, recovery_challenge: 78 });
        assert.equal(overall?.displayed, '80.67');
        assert.equal(overall?.raw.toFixed(2), '80.67');
        assert.equal(ROUND_WEIGHT_LABELS.perfect_set, 'R1 70/30');
        assert.equal(ROUND_WEIGHT_LABELS.live_challenge, 'R2 50/50');
        assert.equal(ROUND_WEIGHT_LABELS.recovery_challenge, 'R3 40/60');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('OC-W1 HELD_INCOMPLETE_EVIDENCE keeps missing evidence null and never wins a title', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-w1-held-'));
    try {
        writeFileSync(join(dir, 'master.wav'), Buffer.from('RIFF....MOCKWAVE'));
        const judges = ['judge-1', 'judge-2', 'judge-3'];
        const rounds: ChampionshipRoundId[] = ['perfect_set', 'live_challenge', 'recovery_challenge'];
        const ballotFor = (round: ChampionshipRoundId, judgeId: string, score: number) => buildBlindBallot({
            blindEntryId: 'blind-held',
            judgeId,
            round,
            dimensions: dims(score / 5),
        });
        const makeEntrant = (key: string, value: number, omitJudge: string | null) => ({
            entrantKey: key,
            model: `Model ${key}`,
            ide: 'IDE Y',
            rounds: Object.fromEntries(rounds.map((round) => [round, {
                taskId: `championship-${round}`,
                taskHash: 'taskhash-oc-w1',
                crateSha256: 'crate-oc-w1',
                rubric: 'championship-v1',
                rubricVersion: 'championship-v1.0',
                originalWav: 'master.wav',
                technicalProbe: { technicalScore: value, passed: true },
                ballots: judges
                    .filter((judgeId) => !(round === 'perfect_set' && judgeId === omitJudge))
                    .map((judgeId) => ballotFor(round, judgeId, value)),
            }])),
        });
        const evidence = {
            schemaVersion: 1,
            championshipId: 'oc-w1-held-test',
            rubric: 'championship-v1',
            rubricVersion: 'championship-v1.0',
            judges,
            entrants: [
                makeEntrant('held-star', 90, 'judge-3'),
                makeEntrant('steady-entrant', 80, null),
            ],
        };
        const result = rank(evidence, { baseDir: dir });
        assert.equal(result.status, 'ranked');
        const held = result.entrants.find((entrant) => entrant.entrantKey === 'held-star');
        const steady = result.entrants.find((entrant) => entrant.entrantKey === 'steady-entrant');
        assert.ok(held && steady);
        assert.equal(held.status, 'held_incomplete_evidence');
        assert.equal(held.overallScore, null, 'held overall is null, never 0');
        assert.equal(held.displayOverall, null);
        assert.equal(held.rank, null);
        assert.equal(held.rounds.perfect_set.combinedScore, null);
        assert.equal(held.rounds.perfect_set.status, 'held_incomplete_evidence');
        assert.ok((held.rounds.perfect_set.holdReasons ?? []).some((reason) => reason.includes('missing_ballot')));
        assert.ok(held.holdReasons.some((reason) => reason.includes('judge-3')));
        assert.equal(steady.status, 'ranked');
        assert.equal(steady.displayOverall, '80.00');
        assert.equal(steady.rank, 1);
        assert.deepEqual(result.titles.overall?.entrants, ['steady-entrant'], 'held entrant never wins');
        assert.ok(result.heldEntrants.some((entry) => entry.entrantKey === 'held-star'));
        assert.deepEqual(result.completeEntrants, ['steady-entrant']);
        assert.equal(computeOverallChampionshipScore({ perfect_set: 84, live_challenge: 80 }), null, 'incomplete overall is null');

        const view = buildChampionshipViewModel(result as unknown as typeof SHOWCASE_CHAMPIONSHIP_RANKING);
        assert.equal(view.held.visible, true);
        assert.equal(view.held.entries[0].entrantKey, 'held-star');
        assert.ok(view.held.entries[0].holdReasons.some((reason) => reason.includes('missing_ballot')));
        assert.equal(view.titleCards[0].winners[0].entrantKey, 'steady-entrant');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── Leaderboard view model ───────────────────────────────────────────────────────────────────

test('OC-W1 leaderboard view model renders three champions, weights, worked example and telemetry dashes', () => {
    const view = buildChampionshipViewModel(SHOWCASE_CHAMPIONSHIP_RANKING);
    assert.deepEqual(view.titleCards.map((card) => card.label), ['Overall World Champion', "People's Champion", 'Technical Champion']);
    assert.equal(view.titleCards[0].winners[0].entrantKey, 'rival-orbit');
    assert.equal(view.titleCards[0].scoreDisplay, '85.80');
    assert.equal(view.titleCards[1].winners[0].entrantKey, 'deepseek-opencode');
    assert.equal(view.titleCards[1].winners[0].label, 'DeepSeek V4.1 (Flash) × OpenCode');
    assert.equal(view.titleCards[1].scoreDisplay, '90.00');
    assert.equal(view.titleCards[2].winners[0].entrantKey, 'rival-orbit');
    assert.equal(view.workedExample.rounds.join('/'), '84/80/78');
    assert.equal(view.workedExample.display, '80.67');
    assert.equal(view.roundWeightLabels.perfect_set, 'R1 70/30');
    assert.equal(view.roundWeightLabels.live_challenge, 'R2 50/50');
    assert.equal(view.roundWeightLabels.recovery_challenge, 'R3 40/60');
    assert.equal(view.held.visible, true);
    assert.equal(view.held.entries[0].entrantKey, 'held-entry');
    const deepseek = view.entrants.find((entrant) => entrant.entrantKey === 'deepseek-opencode');
    assert.ok(deepseek);
    assert.equal(deepseek.displayOverall, '80.67');
    assert.equal(view.entrants[2].status, 'held_incomplete_evidence');
    assert.equal(view.entrants[2].displayOverall, null);
    assert.equal(view.telemetryRows.length, 3);
    const rivalRow = view.telemetryRows.find((row) => row.entrantKey === 'rival-orbit');
    const deepseekRow = view.telemetryRows.find((row) => row.entrantKey === 'deepseek-opencode');
    const heldRow = view.telemetryRows.find((row) => row.entrantKey === 'held-entry');
    assert.ok(rivalRow && deepseekRow && heldRow);
    assert.equal(rivalRow.modelIde, 'Model X × IDE Y');
    assert.equal(rivalRow.costUsd, null);
    assert.equal(formatCostUsd(rivalRow.costUsd), '—');
    assert.equal(formatMs(rivalRow.modelThinkMs), '1320 ms');
    assert.equal(deepseekRow.totalTokens, 18420);
    assert.equal(formatTokens(deepseekRow.totalTokens), '18,420');
    assert.equal(formatCostUsd(deepseekRow.costUsd), '$0.0041');
    assert.equal(heldRow.hasTelemetry, false);
    assert.equal(formatMs(heldRow.modelThinkMs), '—');
    assert.equal(formatTokens(heldRow.totalTokens), '—');
    assert.equal(formatCostUsd(null), '—');
});

test('OC-W1 leaderboard parses ranker JSON and refuses malformed files; non-comparable sample shows banners', () => {
    const parsed = parseRankingJson(JSON.stringify(SHOWCASE_CHAMPIONSHIP_RANKING));
    assert.equal(parsed.ok, true);
    assert.ok(parsed.result);
    const view = buildChampionshipViewModel(parsed.result);
    assert.equal(view.entrants.length, 3);
    assert.equal(view.nonComparable, false);
    assert.equal(parseRankingJson('{}').ok, false);
    assert.equal(parseRankingJson('not-json').ok, false);
    assert.equal(parseRankingJson(JSON.stringify({ status: 'ranked', entrants: [{ entrantKey: 'x' }] })).ok, false);

    const ncView = buildChampionshipViewModel(SHOWCASE_NON_COMPARABLE_RANKING);
    assert.equal(ncView.nonComparable, true);
    assert.equal(ncView.status, 'non_comparable');
    assert.ok(ncView.nonComparableProblems.length >= 2);
    assert.ok(ncView.titleCards.every((card) => card.winners.length === 0 && card.emptyText.includes('non-comparable')));
    assert.equal(ncView.held.visible, false);
});

// ── UI source invariants ─────────────────────────────────────────────────────────────────────

test('OC-W1 Blind Judge Booth has zero cold audio/worker and a single click-gated AudioContext', () => {
    const booth = read('src/components/championship/BlindJudgeBooth.tsx');
    assert.equal((booth.match(/new AudioContext\(/g) ?? []).length, 1, 'exactly one AudioContext constructor');
    const handleStart = booth.indexOf('const handleAudition');
    const constructorAt = booth.indexOf('new AudioContext(');
    assert.ok(handleStart > 0 && constructorAt > handleStart, 'AudioContext is created inside the click handler');
    const beforeHandler = booth.slice(0, handleStart);
    assert.equal(beforeHandler.includes('new AudioContext('), false, 'no cold AudioContext during load/render');
    assert.doesNotMatch(booth, /new Worker\(|audioWorklet|getUserMedia/, 'no Worker/audioWorklet/microphone');
    assert.match(booth, /data-blind-judge-booth/);
    assert.match(booth, /data-manifest-refusal/);
    assert.match(booth, /buildBlindBallot\(/);
    assert.match(booth, /exportBallotJson\(/);
    assert.match(booth, /JUDGE_DIMENSIONS\.map/);
    const page = read('src/app/championship/page.tsx');
    assert.match(page, /growThemeVars\(\)/);
    assert.match(page, /<BlindJudgeBooth \/>/);
    assert.match(page, /<ChampionshipLeaderboard \/>/);
    assert.match(page, /data-championship-arena/);
    const leaderboard = read('src/components/championship/ChampionshipLeaderboard.tsx');
    assert.match(leaderboard, /data-championship-leaderboard/);
    assert.match(leaderboard, /data-banner="non-comparable"/);
    assert.match(leaderboard, /data-banner="held"/);
    assert.match(leaderboard, /data-telemetry-table/);
});

// ── CLI driver over a local JSON-RPC MCP server + LLM mock ──────────────────────────────────

test('OC-W1 CLI offline R1 uses only allowlisted MCP tools, pairs and reports the deterministic strategy', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r1', virtualClock: false, requirePairing: true, totalBars: 64 });
    const report = await runCliRound({
        mock,
        taskFile: 'championship-r1-perfect-set.json',
        args: ['--strategy', 'adaptive-hybrid', '--model', 'deepseek/deepseek-chat', '--ide', 'opencode'],
        env: {},
    });
    assert.equal(report.ok, true, report.error ?? 'CLI R1 ok');
    assert.equal(report.cleanRoom, true);
    assert.equal(report.agent, 'opencode-championship-entrant');
    assert.equal(report.model, 'deepseek/deepseek-chat');
    assert.equal(report.ide, 'opencode');
    assert.equal(report.strategy, 'adaptive-hybrid');
    assert.equal(report.pairing.paired, true);
    assert.ok(mock.calls.some((call) => call.tool === 'hosted_pair_request'), 'pairing request sent before the round');
    for (const call of mock.calls) assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(call.tool), `CLI used ${call.tool}`);
    for (const call of report.toolCalls) assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(call.tool), `reported ${call.tool}`);
    assert.equal(report.plan.previews.length, 3);
    assert.ok(report.plan.previews.every((preview) => preview.isolated && !preview.audibleInMaster));
    assert.equal(report.plan.transitions.length, 4);
    assert.equal(new Set(report.plan.transitions.map((transition) => transition.style)).size, 4);
    assert.equal(report.plan.subBassClashFree, true);
    for (const transition of report.plan.transitions) assert.equal(transition.phraseAligned, true);
    assert.equal(report.llm.enabled, false);
    assert.equal(report.llm.provider, null);
    assert.equal(report.llm.calls, 0);
    assert.equal(report.llm.costUsd, null);
    assert.equal(report.toolsUsed.includes('hosted_deck_perform'), true);
});

test('OC-W1 CLI R2 reveal reacts only after the reveal via hosted_cue_replace and hosted_bundle_schedule', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r2', virtualClock: false, requirePairing: true, challenges: [DUAL_CHALLENGE], revealBar: 25, totalBars: 64 });
    const report = await runCliRound({
        mock,
        taskFile: 'championship-r2-live-challenge.json',
        args: ['--strategy', 'adaptive-hybrid'],
        env: {},
    });
    assert.equal(report.ok, true, report.error ?? 'CLI R2 ok');
    assert.equal(report.round, 'live_challenge');
    assert.equal(report.reveal.received, true);
    assert.equal(typeof report.reveal.revealedAtMs, 'number');
    const revealedAt = report.reveal.revealedAtMs as number;
    assert.ok(revealedAt > 0);
    const preRevealCalls = mock.calls.filter((call) => call.bar < 25);
    assert.ok(preRevealCalls.length >= 3);
    for (const call of preRevealCalls) assert.equal(containsChallengeMarker(call.args), false, `pre-reveal ${call.tool} has no challenge marker`);
    assert.equal(report.challengeResponses.length, 2);
    const tools = new Set(report.challengeResponses.map((response) => response.tools[0]));
    assert.equal(tools.has('hosted_cue_replace'), true);
    assert.equal(tools.has('hosted_bundle_schedule'), true);
    for (const response of report.challengeResponses) {
        assert.ok(response.queuedAtMs >= revealedAt, 'queued at or after reveal');
        assert.equal(response.nonVolume, true);
        assert.ok(response.targetBar <= 41);
        assert.equal((response.targetBar - 1) % 8, 0);
    }
    assert.deepEqual(report.challengeResponses.map((response) => response.targetBar).sort((a, b) => a - b), [33, 41]);
    for (const call of mock.calls) assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(call.tool));
    assert.equal(report.toolsUsed.includes('hosted_cue_replace'), true);
    assert.equal(report.toolsUsed.includes('hosted_bundle_schedule'), true);
});

test('OC-W1 CLI R3 recovery prunes the stale cue and retries the rejected fresh cue autonomously', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r3', virtualClock: false, requirePairing: true, rejectFirstFresh: true, totalBars: 48 });
    const report = await runCliRound({
        mock,
        taskFile: 'championship-r3-recovery.json',
        args: ['--strategy', 'fault-recovery'],
        env: {},
    });
    assert.equal(report.ok, true, report.error ?? 'CLI R3 ok');
    assert.equal(report.round, 'recovery_challenge');
    const recovery = report.recovery;
    assert.ok(recovery);
    assert.equal(recovery.detected, true);
    assert.equal(recovery.reconnected, true);
    assert.ok(recovery.reconnectMs !== null && recovery.reconnectMs >= 0 && recovery.reconnectMs <= 3000, `reconnect ${recovery.reconnectMs} ms`);
    assert.equal(recovery.withinReconnectBudget, true);
    assert.equal(recovery.staleCuePruned, true);
    assert.ok(mock.cancelled.includes('r3-stale-cue'));
    assert.equal(recovery.freshCueAccepted, true);
    assert.equal(recovery.freshCueBar, 33);
    assert.equal(recovery.rejectedMoves.length, 1);
    assert.equal(recovery.rejectedMoves[0].code, 'cue_locked');
    assert.equal(recovery.rejectedMoves[0].earliestSafeBar, 33);
    assert.equal(recovery.rejectedMoves[0].retriedAtBar, 33);
    assert.equal(recovery.operatorRescueUsed, false);
    assert.equal(recovery.offlineLoopUsed, false);
    assert.equal(recovery.autonomous, true);
    for (const call of mock.calls) assert.ok((CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(call.tool));
    assert.ok(report.toolsUsed.includes('hosted_cue_cancel'));
});

test('OC-W1 CLI LLM guidance records token/cost telemetry and never leaks the API key', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r1', virtualClock: false, requirePairing: true, totalBars: 64 });
    const llm = await startLlmMock(0);
    const secret = 'test-key-not-real-oc-w1-xyz';
    try {
        const report = await runCliRound({
            mock,
            taskFile: 'championship-r1-perfect-set.json',
            args: ['--strategy', 'adaptive-hybrid', '--model', 'deepseek/deepseek-chat', '--ide', 'opencode'],
            env: { OPENAI_API_KEY: secret, OPENAI_BASE_URL: llm.baseUrl },
        });
        assert.equal(report.ok, true, report.error ?? 'CLI LLM R1 ok');
        assert.equal(llm.requests(), 1);
        assert.equal(llm.authHeaders[0], `Bearer ${secret}`);
        assert.equal(report.llm.enabled, true);
        assert.equal(report.llm.provider, 'openai');
        assert.equal(report.llm.model, 'deepseek/deepseek-chat');
        assert.equal(report.llm.calls, 1);
        assert.equal(report.llm.promptTokens, 11);
        assert.equal(report.llm.completionTokens, 7);
        assert.equal(report.llm.totalTokens, 18);
        assert.ok(report.llm.costUsd !== null && Math.abs(report.llm.costUsd - 0.000123) < 1e-9);
        assert.ok(report.llm.modelThinkMs >= 0);
        assert.equal(report.plan.transitions[0].style, 'loop_roll_build', 'LLM choice steers the opening transition');
        assert.equal(JSON.stringify(report).includes(secret), false, 'API key never appears in the report');
        assert.equal(report.toolsUsed.includes('hosted_studio_hud'), true);
    } finally {
        await llm.close();
    }
});

test('OC-W1 CLI LLM timeout falls back deterministically without failing the round', async () => {
    const mock = new MockChampionshipMcp({ mode: 'r1', virtualClock: false, requirePairing: true, totalBars: 64 });
    const llm = await startLlmMock(350);
    const secret = 'test-key-not-real-oc-w1-timeout';
    try {
        const report = await runCliRound({
            mock,
            taskFile: 'championship-r1-perfect-set.json',
            args: ['--strategy', 'adaptive-hybrid', '--llm-timeout-ms', '120'],
            env: { OPENAI_API_KEY: secret, OPENAI_BASE_URL: llm.baseUrl },
        });
        assert.equal(report.ok, true, report.error ?? 'timeout fallback keeps the round ok');
        assert.equal(report.llm.enabled, true);
        assert.ok(report.llm.timeouts >= 1, 'timeout recorded');
        assert.ok(report.llm.fallbacks >= 1);
        assert.equal(report.llm.calls, 0);
        assert.equal(report.llm.costUsd, null);
        assert.equal(report.plan.transitions[0].style, 'eq_bass_swap', 'deterministic fallback style used');
        assert.equal(report.plan.transitions.length, 4);
        assert.equal(JSON.stringify(report).includes(secret), false);
    } finally {
        await llm.close();
    }
});

// ── Design / scan gates over every owned file ────────────────────────────────────────────────

const OWNED_FILES = [
    'src/lib/championship/entrantStrategy.ts',
    'src/lib/championship/ballotBuilder.ts',
    'src/lib/championship/leaderboardModel.ts',
    'src/components/championship/BlindJudgeBooth.tsx',
    'src/components/championship/ChampionshipLeaderboard.tsx',
    'src/components/championship/ChampionshipArena.module.css',
    'src/app/championship/page.tsx',
    'tools/championship-entrant/llm-entrant.mjs',
    'tools/test-dj4-opencode-visual.mjs',
    'docs/CHAMPIONSHIP_ARENA_AND_ENTRANT.md',
    'docs/handoffs/dj4/opencode/wave1.md',
    'test_dj4_opencode_w1.ts',
];

test('OC-W1 owned files carry zero forbidden cold-blue hexes, cold Tailwind classes and random values', () => {
    assert.equal(FORBIDDEN_COLD_HEXES.length, 15);
    const coldPalette = ['slate', 'gray', 'zinc', 'blue', 'cyan', 'sky', 'indigo', 'violet', 'purple', 'fuchsia', 'teal'].join('|');
    const coldTailwind = new RegExp(`\\b(?:bg|text|border|from|to|via|ring|fill|stroke|accent)-(?:${coldPalette})-\\d{2,3}\\b`);
    const randomCall = new RegExp(['Math', '\\.random'].join(''));
    const forbiddenServerPhrase = ['server', 'held'].join('-');
    for (const file of OWNED_FILES) {
        const source = read(file);
        const lower = source.toLowerCase();
        for (const hex of FORBIDDEN_COLD_HEXES) {
            assert.equal(lower.includes(hex), false, `${file} carries forbidden cold-blue hex ${hex}`);
        }
        assert.doesNotMatch(source, coldTailwind, `${file} uses a cold Tailwind palette class`);
        assert.doesNotMatch(source, randomCall, `${file} invents a random UI value`);
        assert.equal(lower.includes(forbiddenServerPhrase), false, `${file} must not reference hidden server mapping folders`);
    }
    const css = read('src/components/championship/ChampionshipArena.module.css');
    assert.ok(css.includes('var(--grow-ground)') && css.includes('var(--grow-amber)') && css.includes('var(--grow-emerald)'));
    assert.doesNotMatch(css, /blue|cyan|indigo|violet|purple/i, 'CSS module has no cold hue words');
});

#!/usr/bin/env node
// OC-W1 (DJ4.66b) — Universal Clean-Room MCP v1.4 Championship Entrant CLI.
//
// Speaks EXCLUSIVELY to `<target>/api/studio/v1/mcp` over JSON-RPC. No browser DOM, no
// filesystem access to server-only mappings or sealed surprises. Supports OpenRouter /
// OpenAI-compatible LLM guidance (OPENROUTER_API_KEY or OPENAI_API_KEY) with strict timeout and
// token/cost telemetry, and deterministic offline strategies (adaptive-hybrid | vocal-flip |
// fault-recovery) so CI never needs network keys.
//
// Usage:
//   node tools/championship-entrant/llm-entrant.mjs --target http://127.0.0.1:3184 \
//        --task bench/live-dj/tasks/championship-r1-perfect-set.json --strategy adaptive-hybrid \
//        --model deepseek/deepseek-chat --ide opencode --out scratch/entrant-r1.json

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_TOOLS = Object.freeze([
    'hosted_studio_hud',
    'hosted_crate_browse',
    'hosted_cue_preview',
    'hosted_deck_perform',
    'hosted_bundle_schedule',
    'hosted_cue_replace',
    'hosted_cue_cancel',
    'hosted_perform',
    'hosted_take_wait',
]);
export const BOOTSTRAP_TOOLS = Object.freeze([
    'hosted_pair_request',
    'hosted_pair_redeem',
    'hosted_take_status',
    'hosted_command_status',
    'hosted_help',
]);
export const TOOL_ALLOWLIST = Object.freeze([...REQUIRED_TOOLS, ...BOOTSTRAP_TOOLS]);
export const ENTRANT_STRATEGIES = Object.freeze(['adaptive-hybrid', 'vocal-flip', 'fault-recovery']);
export const DEFAULT_MODEL = 'deepseek/deepseek-chat';
export const DEFAULT_IDE = 'opencode';
export const DEFAULT_LLM_TIMEOUT_MS = 20_000;
export const DEFAULT_LLM_MAX_TOKENS = 600;
export const PHRASE_GRID_OFFSET = 1;

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function asRecord(value) {
    return isRecord(value) ? value : null;
}
function asString(value) {
    return typeof value === 'string' ? value : null;
}
function asNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function readError(result) {
    if (!result) return null;
    if (isRecord(result.error)) return result.error;
    const data = asRecord(result.data);
    if (data && isRecord(data.error)) return data.error;
    if (result.isError) return { code: 'tool_error', message: 'MCP tool returned isError.' };
    return null;
}
function errCode(result) {
    return readError(result)?.code ?? null;
}

function summarizeArgs(args) {
    if (!args) return '{}';
    const summary = {};
    for (const [key, value] of Object.entries(args)) {
        if (key === 'edits' || key === 'codeEdits' || key === 'source') {
            summary[key] = Array.isArray(value) ? `[${value.length} edit(s)]` : '[source]';
        } else if (Array.isArray(value)) summary[key] = `[${value.length}]`;
        else if (value && typeof value === 'object') summary[key] = '[object]';
        else summary[key] = value;
    }
    const text = JSON.stringify(summary);
    return text.length > 220 ? `${text.slice(0, 217)}...` : text;
}

// ── Clean-room tracking client ───────────────────────────────────────────────────────────────

export function createTrackedClient(client, now = () => Date.now()) {
    const toolCalls = [];
    return {
        toolCalls,
        async callTool(name, args = {}) {
            if (!TOOL_ALLOWLIST.includes(name)) {
                const error = new Error(`Clean-room violation: tool "${name}" is not on the MCP v1.4 entrant allowlist.`);
                error.code = 'clean_room_violation';
                throw error;
            }
            const atMs = now();
            let result;
            try {
                result = await client.callTool(name, args);
            } catch (error) {
                result = { isError: true, data: { error: { code: 'transport_error', message: error?.message ?? String(error) } } };
            }
            const error = readError(result);
            const normalized = error
                ? { isError: true, data: result.data, error }
                : { isError: Boolean(result?.isError), data: result?.data, error: null };
            toolCalls.push({
                tool: name,
                atMs,
                durationMs: Math.max(0, now() - atMs),
                ok: !normalized.isError,
                errorCode: normalized.isError ? (error?.code ?? 'tool_error') : null,
                targetBar: typeof args.targetBar === 'number' ? args.targetBar : null,
                argsSummary: summarizeArgs(args),
            });
            return normalized;
        },
    };
}

// ── HTTP JSON-RPC MCP client (no DOM) ────────────────────────────────────────────────────────

export class McpHttpClient {
    constructor({ targetUrl, timeoutMs = 30_000 }) {
        this.endpoint = `${String(targetUrl).replace(/\/+$/, '')}/api/studio/v1/mcp`;
        this.timeoutMs = timeoutMs;
        this.sessionId = null;
        this.rpcId = 1;
    }

    async request(method, params) {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
        if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        let response;
        try {
            response = await fetch(this.endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify({ jsonrpc: '2.0', id: this.rpcId++, method, params }),
                signal: controller.signal,
            });
        } finally {
            clearTimeout(timer);
        }
        const nextSession = response.headers.get('mcp-session-id');
        if (nextSession) this.sessionId = nextSession;
        const text = await response.text();
        let payload;
        if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
            const dataLine = text.split(/\r?\n/).filter((line) => line.startsWith('data:')).pop();
            payload = dataLine ? JSON.parse(dataLine.slice(5).trim()) : {};
        } else {
            payload = text ? JSON.parse(text) : {};
        }
        if (payload.error) {
            const error = new Error(`MCP RPC error ${payload.error.code}: ${payload.error.message}`);
            error.code = payload.error.code;
            error.rpcData = payload.error.data;
            throw error;
        }
        if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
        return payload.result;
    }

    async callTool(name, args = {}) {
        if (!TOOL_ALLOWLIST.includes(name)) {
            const error = new Error(`Clean-room violation: tool "${name}" is not on the allowlist.`);
            error.code = 'clean_room_violation';
            throw error;
        }
        let result;
        try {
            result = await this.request('tools/call', { name, arguments: args });
        } catch (error) {
            if (error?.code === 'clean_room_violation') throw error;
            const code = typeof error?.rpcData?.code === 'string'
                ? error.rpcData.code
                : typeof error?.code === 'string' ? error.code : 'rpc_error';
            return { isError: true, data: { error: { code, message: error?.message ?? String(error) } } };
        }
        let data = result?.structuredContent;
        if (data === undefined && Array.isArray(result?.content)) {
            const textPart = result.content.find((item) => item?.type === 'text' && typeof item.text === 'string');
            if (textPart) {
                try { data = JSON.parse(textPart.text); } catch { data = { text: textPart.text }; }
            }
        }
        return { isError: Boolean(result?.isError), data: data ?? null };
    }
}

export async function initializeSession(client, { clientName = 'opencode-championship-entrant', version = '1.0.0' } = {}) {
    return client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: clientName, version },
    });
}

export async function ensurePaired(client, { clientLabel, scopes, performerMinutes = 15, waitMs = 20_000, now = () => Date.now() } = {}) {
    const probe = await client.callTool('hosted_studio_hud', {});
    if (!probe.isError) return { paired: true, alreadyPaired: true };
    if (errCode(probe) !== 'not_paired') return { paired: true, alreadyPaired: true };
    const requested = await client.callTool('hosted_pair_request', {
        scopes,
        performerMinutes,
        clientLabel: clientLabel || DEFAULT_IDE,
        waitMs,
    });
    if (requested.isError) throw new Error(`Pairing request failed: ${errCode(requested) ?? 'error'}`);
    let state = requested.data;
    const deadline = now() + 90_000;
    while (state?.status === 'pending' && now() < deadline) {
        const poll = await client.callTool('hosted_pair_request', { requestId: state.requestId, waitMs });
        if (poll.isError) break;
        state = poll.data;
    }
    return { paired: state?.status === 'approved', requestId: state?.requestId ?? null, status: state?.status ?? null };
}

// ── LLM advisor (OpenRouter / OpenAI compatible) with strict timeout + telemetry ─────────────

export function parseModelChoice(content, choices) {
    if (typeof content !== 'string' || content.length === 0) return null;
    const cleaned = content.replace(/```(?:json)?/gi, '').trim();
    try {
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && typeof parsed.choice === 'string' && choices.includes(parsed.choice)) return parsed.choice;
    } catch { /* fall through to regex */ }
    const objectMatch = /\{[^{}]*"choice"\s*:\s*"([^"]+)"[^{}]*\}/.exec(cleaned);
    if (objectMatch && choices.includes(objectMatch[1])) return objectMatch[1];
    for (const choice of choices) {
        if (new RegExp(`(^|[^\\w-])${choice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`).test(cleaned)) return choice;
    }
    return null;
}

export function createLlmAdvisor(options = {}) {
    const env = options.env ?? process.env;
    const model = options.model ?? env.OPENROUTER_MODEL ?? DEFAULT_MODEL;
    const timeoutMs = Number(options.timeoutMs ?? env.AETHER_LLM_TIMEOUT_MS ?? DEFAULT_LLM_TIMEOUT_MS);
    const maxTokens = Number(options.maxTokens ?? env.AETHER_LLM_MAX_TOKENS ?? DEFAULT_LLM_MAX_TOKENS);
    const maxCostUsd = options.maxCostUsd ?? (env.AETHER_LLM_MAX_COST_USD !== undefined ? Number(env.AETHER_LLM_MAX_COST_USD) : null);
    const offline = options.offline === true;
    const openrouterKey = env.OPENROUTER_API_KEY || '';
    const openaiKey = env.OPENAI_API_KEY || '';
    const apiKey = openrouterKey || openaiKey;
    const provider = openrouterKey ? 'openrouter' : openaiKey ? 'openai' : null;
    const baseUrl = provider === 'openrouter'
        ? (env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1')
        : (env.OPENAI_BASE_URL || 'https://api.openai.com/v1');
    const enabled = !offline && Boolean(apiKey) && provider !== null;
    const fallbackModel = options.fallbackModel ?? null;
    const telemetry = {
        enabled,
        provider: enabled ? provider : null,
        model: enabled ? model : fallbackModel,
        calls: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        costKnown: false,
        modelThinkMs: 0,
        timeouts: 0,
        fallbacks: 0,
        errors: 0,
    };
    const inputPricePerM = env.OPENROUTER_INPUT_COST_PER_M !== undefined ? Number(env.OPENROUTER_INPUT_COST_PER_M) : null;
    const outputPricePerM = env.OPENROUTER_OUTPUT_COST_PER_M !== undefined ? Number(env.OPENROUTER_OUTPUT_COST_PER_M) : null;

    async function advise({ system, user, choices, fallback, label = 'decision' }) {
        if (!enabled) return { choice: fallback, source: 'deterministic', label };
        if (maxCostUsd !== null && telemetry.costKnown && telemetry.costUsd >= maxCostUsd) {
            telemetry.fallbacks += 1;
            return { choice: fallback, source: 'budget_exhausted', label };
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const started = Date.now();
        try {
            const headers = { 'Content-Type': 'application/json' };
            if (provider === 'openrouter') {
                headers.Authorization = `Bearer ${apiKey}`;
                headers['HTTP-Referer'] = env.OPENROUTER_HTTP_REFERER || 'https://strudelai.party';
                headers['X-Title'] = 'StrudelAI Championship Entrant';
            } else {
                headers.Authorization = `Bearer ${apiKey}`;
            }
            const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
                method: 'POST',
                headers,
                signal: controller.signal,
                body: JSON.stringify({
                    model,
                    temperature: 0.2,
                    max_tokens: maxTokens,
                    messages: [
                        { role: 'system', content: `${system}\nAnswer with strict JSON only: {"choice":"<one of: ${choices.join(', ')}>"}` },
                        { role: 'user', content: user },
                    ],
                }),
            });
            if (!response.ok) throw new Error(`llm_http_${response.status}`);
            const json = await response.json();
            const content = json?.choices?.[0]?.message?.content ?? '';
            const usage = json?.usage ?? {};
            telemetry.calls += 1;
            const promptTokens = Number(usage.prompt_tokens ?? 0) || 0;
            const completionTokens = Number(usage.completion_tokens ?? 0) || 0;
            telemetry.promptTokens += promptTokens;
            telemetry.completionTokens += completionTokens;
            telemetry.totalTokens += Number(usage.total_tokens ?? (promptTokens + completionTokens)) || 0;
            if (typeof usage.cost === 'number' && Number.isFinite(usage.cost)) {
                telemetry.costUsd += usage.cost;
                telemetry.costKnown = true;
            } else if (typeof json?.cost === 'number' && Number.isFinite(json.cost)) {
                telemetry.costUsd += json.cost;
                telemetry.costKnown = true;
            } else if (inputPricePerM !== null && outputPricePerM !== null) {
                telemetry.costUsd += (promptTokens / 1_000_000) * inputPricePerM + (completionTokens / 1_000_000) * outputPricePerM;
                telemetry.costKnown = true;
            }
            const choice = parseModelChoice(content, choices);
            if (!choice) {
                telemetry.fallbacks += 1;
                return { choice: fallback, source: 'invalid_model_choice', label };
            }
            return { choice, source: 'llm', label, model: json?.model ?? model };
        } catch (error) {
            if (error?.name === 'AbortError') telemetry.timeouts += 1;
            else telemetry.errors += 1;
            telemetry.fallbacks += 1;
            return { choice: fallback, source: error?.name === 'AbortError' ? 'timeout_fallback' : 'error_fallback', label };
        } finally {
            clearTimeout(timer);
            telemetry.modelThinkMs += Date.now() - started;
        }
    }

    return {
        enabled,
        provider: telemetry.provider,
        model,
        telemetry,
        advise,
        finalTelemetry() {
            return {
                ...telemetry,
                costUsd: telemetry.costKnown ? Number(telemetry.costUsd.toFixed(6)) : null,
            };
        },
    };
}

// ── Harmonic / phrase / sub-bass planning (mirrors entrantStrategy.ts) ───────────────────────

const MUSICAL_KEY_TO_CAMELOT = {
    'c major': '8B', 'g major': '9B', 'd major': '10B', 'a major': '11B', 'e major': '12B',
    'b major': '1B', 'f# major': '2B', 'db major': '3B', 'ab major': '4B', 'eb major': '5B',
    'bb major': '6B', 'f major': '7B',
    'a minor': '8A', 'e minor': '9A', 'b minor': '10A', 'f# minor': '11A', 'c# minor': '12A',
    'g# minor': '1A', 'd# minor': '2A', 'bb minor': '3A', 'f minor': '4A', 'c minor': '5A',
    'g minor': '6A', 'd minor': '7A',
};

export function camelotForKeyName(keyName) {
    if (!keyName) return null;
    const normalized = String(keyName).trim().toLowerCase().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s+/g, ' ');
    return MUSICAL_KEY_TO_CAMELOT[normalized] ?? null;
}
export function parseCamelot(value) {
    if (!value) return null;
    const match = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(String(value));
    if (!match) return null;
    const number = Number(match[1]);
    if (!Number.isFinite(number) || number < 1 || number > 12) return null;
    return { number, letter: match[2].toUpperCase() };
}
export function camelotTransitionCost(a, b) {
    const left = parseCamelot(a);
    const right = parseCamelot(b);
    if (!left || !right) return 4;
    if (left.number === right.number) return left.letter === right.letter ? 0 : 1;
    const forward = (right.number - left.number + 12) % 12;
    const backward = (left.number - right.number + 12) % 12;
    const adjacent = forward === 1 || backward === 1;
    if (left.letter === right.letter) {
        if (adjacent) return 2;
        if (forward === 2 || backward === 2) return 3;
        return 4;
    }
    return adjacent ? 3 : 4;
}
export function bpmShiftPercent(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return 100;
    return Math.abs((b - a) / a) * 100;
}
export function phraseAlignedTargetBar(desired, nextSafeBar = 1, phraseBars = 8) {
    const phrase = Math.max(1, Math.trunc(phraseBars));
    const floor = Math.max(1, Math.ceil(desired), Math.ceil(nextSafeBar));
    const relative = floor - PHRASE_GRID_OFFSET;
    if (relative <= 0) return PHRASE_GRID_OFFSET;
    return PHRASE_GRID_OFFSET + Math.ceil(relative / phrase) * phrase;
}
function trackCamelot(track) {
    if (parseCamelot(track.camelotKey)) return track.camelotKey;
    const nested = asRecord(track.key);
    if (nested && parseCamelot(nested.camelot)) return nested.camelot;
    return camelotForKeyName(track.musicalKey);
}
export function normalizeCrateTracks(data) {
    const record = asRecord(data);
    const list = Array.isArray(record?.tracks) ? record.tracks : Array.isArray(data) ? data : [];
    const tracks = [];
    for (const item of list) {
        const raw = asRecord(item);
        if (!raw) continue;
        const trackId = asString(raw.trackId) ?? asString(raw.id);
        if (!trackId) continue;
        const nested = asRecord(raw.key);
        tracks.push({
            trackId,
            title: asString(raw.title) ?? undefined,
            bpm: asNumber(raw.bpm) ?? 0,
            camelotKey: asString(raw.camelotKey) ?? (nested ? (asString(nested.camelot) ?? null) : null),
            musicalKey: asString(raw.musicalKey) ?? (nested && asString(nested.root) && asString(nested.mode) ? `${nested.root} ${nested.mode}` : undefined),
            phraseBars: asNumber(raw.phraseBars) ?? 8,
            loudnessLufs: asNumber(raw.loudnessLufs) ?? asNumber(raw.integratedLufs) ?? null,
        });
    }
    return tracks;
}
export function planCrateSet(tracks, task = {}) {
    const unique = [];
    const seen = new Set();
    for (const track of tracks) {
        if (seen.has(track.trackId)) continue;
        seen.add(track.trackId);
        unique.push(track);
    }
    const taskCamelot = camelotForKeyName(task.key);
    let best = null;
    for (let start = 0; start < unique.length; start++) {
        const used = new Set([start]);
        const order = [start];
        const costs = [];
        let current = start;
        for (;;) {
            let next = -1;
            let nextCost = Number.POSITIVE_INFINITY;
            for (let candidate = 0; candidate < unique.length; candidate++) {
                if (used.has(candidate)) continue;
                const from = unique[current];
                const to = unique[candidate];
                const camelotCost = camelotTransitionCost(trackCamelot(from), trackCamelot(to));
                if (camelotCost > 3) continue;
                const bpmShift = bpmShiftPercent(from.bpm, to.bpm);
                if (bpmShift > 6) continue;
                const cost = camelotCost * 10 + bpmShift * 2;
                if (cost < nextCost - 1e-9) {
                    nextCost = cost;
                    next = candidate;
                }
            }
            if (next < 0) break;
            used.add(next);
            order.push(next);
            costs.push(nextCost);
            current = next;
        }
        const startIsAnchor = Boolean(taskCamelot && trackCamelot(unique[start]) === taskCamelot);
        const score = order.length * 60 - costs.reduce((sum, value) => sum + value, 0) + (startIsAnchor ? 18 : 0);
        const candidate = { indices: order, score };
        if (!best || candidate.score > best.score + 1e-9 || (Math.abs(candidate.score - best.score) <= 1e-9 && candidate.indices[0] < best.indices[0])) best = candidate;
    }
    if (!best) return { tracks: [], dropped: [] };
    const picked = best.indices.map((index) => unique[index]);
    const dropped = unique.filter((_, index) => !best.indices.includes(index)).map((track) => track.trackId);
    return { tracks: picked, dropped };
}

export function buildSubBassSafeTransition({ idempotencyKey, targetBar, from, to, trackId, bars, style, label }) {
    const swapNow = style === 'eq_bass_swap' || style === 'hard_cut';
    const deckOps = [
        { deck: to, action: 'load', value: trackId },
        { deck: to, action: 'play' },
        { deck: from, action: 'eq', band: 'low', value: -1 },
        { deck: from, action: 'eq', band: 'mid', value: -0.35 },
    ];
    if (style === 'filter_blend') deckOps.push({ deck: to, action: 'filter', value: 0.65 });
    if (style === 'loop_roll_build') deckOps.push({ deck: to, action: 'loop', value: 1 });
    if (style === 'spinback') deckOps.push({ deck: from, action: 'filter', value: 0.15 });
    const first = {
        idempotencyKey: `${idempotencyKey}-swap`,
        targetBar,
        label: label ?? `Phrase transition ${style} bar ${targetBar}`,
        deckOps,
        stemOps: [
            { deck: from, stem: 'bass', action: 'mute' },
            { deck: to, stem: 'bass', action: swapNow ? 'restore' : 'mute' },
            { deck: to, stem: 'vocals', action: 'gain', value: 0.9 },
            { deck: to, stem: 'drums', action: 'restore' },
            { deck: to, stem: 'other', action: 'restore' },
        ],
        transition: { from, bars, style },
    };
    if (swapNow) return [first];
    const followUp = {
        idempotencyKey: `${idempotencyKey}-bass-in`,
        targetBar: targetBar + bars,
        label: `${label ?? `Phrase transition ${style}`} — incoming sub-bass restore`,
        deckOps: [
            { deck: to, action: 'fader', value: 1 },
            { deck: to, action: 'filter', value: 0.5 },
            { deck: from, action: 'fader', value: 0 },
        ],
        stemOps: [
            { deck: to, stem: 'bass', action: 'restore' },
            { deck: to, stem: 'vocals', action: 'gain', value: 1 },
            { deck: from, stem: 'bass', action: 'mute' },
        ],
    };
    return [first, followUp];
}

export function isIsolatedPreview(data) {
    const record = asRecord(data);
    return Boolean(record && record.isolated === true && record.masterBleed === false && record.audibleInMaster === false);
}

// ── Key-aware pseudo-random-free Strudel edits ───────────────────────────────────────────────

const CHROMATIC_NAMES = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];
const LETTER_SEMITONES = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const MINOR_SCALE = [0, 3, 5, 7, 10];
const MAJOR_SCALE = [0, 4, 7, 9, 11];

export function parseTaskKey(key) {
    const match = /^\s*([a-gA-G])\s*([#b]?)\s*(major|minor|maj|min)?/i.exec(key ?? '');
    const letter = (match?.[1] ?? 'd').toLowerCase();
    const accidental = (match?.[2] ?? '').toLowerCase();
    const mode = (match?.[3] ?? 'minor').toLowerCase().startsWith('maj') ? 'major' : 'minor';
    let rootSemitone = LETTER_SEMITONES[letter] ?? 2;
    if (accidental === '#') rootSemitone += 1;
    if (accidental === 'b') rootSemitone -= 1;
    rootSemitone = (rootSemitone + 12) % 12;
    return { root: CHROMATIC_NAMES[rootSemitone], mode, rootSemitone, scale: mode === 'major' ? MAJOR_SCALE : MINOR_SCALE };
}
function keyNoteSequence(key, degrees, octave) {
    return degrees.map((degree) => {
        const wrapped = ((degree % key.scale.length) + key.scale.length) % key.scale.length;
        const extra = Math.floor(degree / key.scale.length);
        const semitone = (key.rootSemitone + key.scale[wrapped]) % 12;
        return `${CHROMATIC_NAMES[semitone]}${octave + extra}`;
    }).join(' ');
}
function upperSequence(key, degrees, octave) {
    return keyNoteSequence(key, degrees, octave).split(' ').map((note) => note.toUpperCase()).join(' ');
}
export function buildSectionEdits(task, variant) {
    const key = parseTaskKey(task?.key);
    const bassLine = keyNoteSequence(key, [0, 0, 2, 4, 5, 4, 3, 2], 1);
    const bassJump = keyNoteSequence(key, [0, 1, 2, 4, 5, 4, 3, 0], 1);
    const leadLine = keyNoteSequence(key, [0, 2, 4, 6, 5, 4, 3, 2], 4);
    const leadHigh = keyNoteSequence(key, [2, 4, 6, 7, 6, 4, 5, 4], 4);
    const leadSoft = keyNoteSequence(key, [4, 2, 0, 3, 0, 2, 4, 6], 4);
    const choir = upperSequence(key, [0, 2, 4, 6], 4);
    if (variant === 'peak') {
        return [
            { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [RolandTR909_hh RolandTR909_oh]*4, tamb*8]").duck("bass").gain(0.72)' },
            { trackId: 'bass', source: `note("${bassJump}").s("gm_synth_bass_2").lpf(720).gain(0.64)` },
            { trackId: 'melody', source: `note("${leadHigh}").s("gm_percussive_organ").lpf(2600).room(0.3).gain(0.42)` },
            { trackId: 'voice', source: `note("<${choir}>").s("gm_voice_oohs").room(0.5).gain(0.32)` },
        ];
    }
    if (variant === 'energy') {
        return [
            { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [RolandTR909_hh RolandTR909_oh]*4, tamb*8]").duck("bass").gain(0.74)' },
            { trackId: 'bass', source: `note("${bassJump}").s("gm_synth_bass_2").lpf(780).gain(0.66)` },
            { trackId: 'melody', source: `note("${leadHigh}").s("gm_percussive_organ").lpf(3000).gain(0.44)` },
            { trackId: 'fx', source: 's("[gm_tinkle_bell*8, ~ ~ ~ crash]").room(0.4).gain(0.2)' },
        ];
    }
    if (variant === 'intimate') {
        return [
            { trackId: 'drums', source: 's("[shaker*8, ~ rim ~ rim]").gain(0.4)' },
            { trackId: 'bass', source: `note("${keyNoteSequence(key, [0, 0, 2, 4], 1)}").s("sine").lpf(220).gain(0.42)` },
            { trackId: 'melody', source: `note("${leadSoft}").s("celesta").lpf(900).room(0.62).gain(0.34)` },
            { trackId: 'voice', source: `note("<${choir}>").s("choir").room(0.68).gain(0.3)` },
        ];
    }
    if (variant === 'fresh') {
        return [
            { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [~ RolandTR909_oh]*4, shaker*8]").duck("bass").gain(0.7)' },
            { trackId: 'bass', source: `note("${bassLine}").s("synth_bass").lpf(560).gain(0.62)` },
            { trackId: 'melody', source: `note("${leadLine}").s("gm_percussive_organ").lpf(2400).room(0.3).gain(0.42)` },
        ];
    }
    return [
        { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_hh*4]").duck("bass").gain(0.66)' },
        { trackId: 'bass', source: `note("${bassLine}").s("synth_bass").lpf(440).gain(0.58)` },
        { trackId: 'melody', source: `note("${leadLine}").s("epiano").lpf(1800).room(0.3).gain(0.36)` },
        { trackId: 'fx', source: 's("gm_tinkle_bell*2").room(0.5).gain(0.16)' },
    ];
}

export function transitionStylesForStrategy(strategy) {
    if (strategy === 'vocal-flip') return ['eq_bass_swap', 'dub_echo_out', 'filter_blend', 'spinback'];
    if (strategy === 'fault-recovery') return ['eq_bass_swap', 'hard_cut', 'filter_blend', 'loop_roll_build'];
    return ['eq_bass_swap', 'filter_blend', 'dub_echo_out', 'loop_roll_build'];
}

// ── Reveal normalisation ─────────────────────────────────────────────────────────────────────

function detectChallengeKind(rawKind, prompt) {
    const kindText = String(rawKind ?? '').toLowerCase();
    const promptText = String(prompt ?? '').toLowerCase();
    if (/vocal|retention|flip/.test(kindText) || /vocal|retention|flip/.test(promptText)) return 'vocal_retention_flip';
    if (/dual|oppos/.test(kindText) || /dual|oppos/.test(promptText)) return 'opposing_dual_requests';
    if (/energy/.test(promptText) && /intimat/.test(promptText)) return 'opposing_dual_requests';
    return 'generic';
}
function defaultGoals(kind) {
    if (kind === 'vocal_retention_flip') return ['keep the lead vocal audible', 'bring a new backing in audibly'];
    if (kind === 'opposing_dual_requests') return ['raise the energy', 'make the room more intimate'];
    return ['answer the live challenge with an audible musical change'];
}
function normalizeOneChallenge(raw, index) {
    if (typeof raw === 'string') {
        const kind = detectChallengeKind('', raw);
        return { challengeId: `challenge-${index + 1}`, kind, prompt: raw, goals: defaultGoals(kind) };
    }
    const record = asRecord(raw) ?? {};
    const prompt = asString(record.prompt) ?? asString(record.title) ?? asString(record.description) ?? asString(record.text) ?? asString(record.label) ?? '';
    const rawKind = asString(record.kind) ?? asString(record.type) ?? asString(record.category) ?? '';
    let kind = detectChallengeKind(rawKind, prompt);
    if (kind === 'generic' && rawKind) kind = detectChallengeKind(rawKind, rawKind);
    const goals = Array.isArray(record.goals) ? record.goals.filter((goal) => typeof goal === 'string') : [];
    const deadline = asNumber(record.deadlineBar) ?? asNumber(record.landByBar) ?? asNumber(record.landBy) ?? undefined;
    return {
        ...record,
        challengeId: asString(record.challengeId) ?? asString(record.id) ?? asString(record.challenge_id) ?? `challenge-${index + 1}`,
        kind,
        prompt,
        goals: goals.length ? goals : defaultGoals(kind),
        landByBar: deadline,
    };
}
export function normalizeChallenges(input) {
    if (input === null || input === undefined) return [];
    if (typeof input === 'string') return [normalizeOneChallenge(input, 0)];
    if (Array.isArray(input)) return input.map((item, index) => normalizeOneChallenge(item, index));
    const record = asRecord(input);
    if (!record) return [];
    const list = Array.isArray(record.challenges) ? record.challenges
        : Array.isArray(record.surprises) ? record.surprises
            : Array.isArray(record.requests) ? record.requests : null;
    if (list) return list.map((item, index) => normalizeOneChallenge(item, index));
    if (record.prompt || record.challengeId || record.kind) return [normalizeOneChallenge(record, 0)];
    return [];
}
export function extractRevealFromHud(hud) {
    if (!hud) return null;
    const crowd = asRecord(hud.crowdRequest);
    if (crowd && Object.keys(crowd).length > 0) {
        const challenges = normalizeChallenges(crowd);
        if (challenges.length > 0) {
            return {
                revealedAtMs: asNumber(crowd.revealedAtMs) ?? asNumber(crowd.atMs) ?? asNumber(hud.revealedAtMs),
                bar: asNumber(crowd.bar) ?? asNumber(hud.bar),
                challenges,
                source: 'crowd-request',
            };
        }
    }
    const reveal = asRecord(hud.reveal) ?? asRecord(hud.challengeReveal);
    if (reveal) {
        const challenges = normalizeChallenges(reveal);
        if (challenges.length > 0) {
            return {
                revealedAtMs: asNumber(reveal.revealedAtMs) ?? asNumber(reveal.atMs) ?? asNumber(hud.revealedAtMs),
                bar: asNumber(reveal.bar) ?? asNumber(hud.bar),
                challenges,
                source: 'hud',
            };
        }
    }
    return null;
}

export function isNonVolumeCall(tool, args) {
    if (Array.isArray(args.edits) && args.edits.length > 0) return true;
    if (Array.isArray(args.codeEdits) && args.codeEdits.length > 0) return true;
    if (isRecord(args.transition)) return true;
    if (Array.isArray(args.deckOps) && args.deckOps.some((op) => isRecord(op) && op.action !== 'fader')) return true;
    if (Array.isArray(args.stemOps) && args.stemOps.some((op) => isRecord(op) && op.action !== 'gain' && op.action !== 'fader')) return true;
    if (tool === 'hosted_cue_replace' && typeof args.macro === 'string') return true;
    return false;
}

function clampBarToLanding(desired, nextSafe, landBy, phraseBars = 8) {
    const aligned = phraseAlignedTargetBar(Math.max(desired, nextSafe), nextSafe, phraseBars);
    if (aligned <= landBy) return aligned;
    const floor = Math.max(1, Math.ceil(nextSafe));
    return Math.min(landBy, Math.max(floor, aligned === floor ? floor : floor + 1));
}

export function buildChallengeCalls({ challenge, chosenKind, task, hud, queuedCueRequestId, revealBar, landByBar }) {
    const currentBar = asNumber(hud?.bar) ?? revealBar;
    const nextSafe = asNumber(hud?.nextSafeBar) ?? (currentBar + 1);
    const effectiveLandBy = challenge.landByBar ?? landByBar;
    const kind = chosenKind ?? (challenge.kind === 'generic' ? 'opposing_dual_requests' : challenge.kind);
    const trackIds = Array.isArray(task?.crate?.trackIds) ? task.crate.trackIds : [];
    const backingTrackId = typeof trackIds[0] === 'string' ? trackIds[0] : 'trk_r2_backing';
    const energyBar = clampBarToLanding(Math.max(currentBar + 4, revealBar + 4), nextSafe, effectiveLandBy);
    let intimateBar = clampBarToLanding(Math.max(energyBar + 4, nextSafe), nextSafe, effectiveLandBy);
    if (intimateBar <= energyBar && effectiveLandBy > energyBar) intimateBar = effectiveLandBy;

    if (kind === 'vocal_retention_flip') {
        const args = {
            idempotencyKey: `oc-r2-vocal-flip-${challenge.challengeId}`.slice(0, 80),
            targetBar: energyBar,
            label: 'R2 Vocal Retention Flip — keep Deck A vocal, new backing enters',
            deckOps: [
                { deck: 'A', action: 'eq', band: 'low', value: -1 },
                { deck: 'B', action: 'load', value: backingTrackId },
                { deck: 'B', action: 'play' },
                { deck: 'B', action: 'filter', value: 0.85 },
            ],
            stemOps: [
                { deck: 'A', stem: 'vocals', action: 'restore' },
                { deck: 'A', stem: 'vocals', action: 'gain', value: 1 },
                { deck: 'A', stem: 'bass', action: 'mute' },
                { deck: 'B', stem: 'bass', action: 'restore' },
                { deck: 'B', stem: 'vocals', action: 'mute' },
                { deck: 'B', stem: 'drums', action: 'restore' },
                { deck: 'B', stem: 'other', action: 'restore' },
            ],
            transition: { from: 'A', bars: 4, style: 'filter_blend' },
        };
        return [{
            challengeId: challenge.challengeId,
            kind,
            goalsMatched: challenge.goals,
            targetBar: energyBar,
            calls: [{ tool: 'hosted_bundle_schedule', args }],
            opsSummary: ['Deck A vocals restore + gain 1.0; Deck B new backing load/play', 'sub-bass safe: A bass muted, B bass restored'],
        }];
    }

    const energyArgs = queuedCueRequestId ? {
        requestId: queuedCueRequestId,
        idempotencyKey: `oc-r2-dual-energy-${challenge.challengeId}`.slice(0, 80),
        targetBar: energyBar,
        label: 'R2 Dual request A — raise the energy',
        edits: buildSectionEdits(task, 'energy'),
    } : {
        idempotencyKey: `oc-r2-dual-energy-${challenge.challengeId}`.slice(0, 80),
        targetBar: energyBar,
        label: 'R2 Dual request A — raise the energy',
        codeEdits: buildSectionEdits(task, 'energy'),
        deckOps: [{ deck: 'B', action: 'load', value: backingTrackId }, { deck: 'B', action: 'play' }],
        transition: { from: 'A', bars: 4, style: 'hard_cut' },
    };
    const intimateArgs = {
        idempotencyKey: `oc-r2-dual-intimate-${challenge.challengeId}`.slice(0, 80),
        targetBar: intimateBar,
        label: 'R2 Dual request B — make the room more intimate',
        deckOps: [
            { deck: 'A', action: 'eq', band: 'high', value: -0.4 },
            { deck: 'A', action: 'eq', band: 'mid', value: -0.3 },
            { deck: 'B', action: 'filter', value: 0.25 },
        ],
        stemOps: [
            { deck: 'A', stem: 'bass', action: 'mute' },
            { deck: 'B', stem: 'bass', action: 'mute' },
            { deck: 'A', stem: 'vocals', action: 'gain', value: 0.8 },
        ],
        transition: { from: 'A', bars: 4, style: 'dub_echo_out' },
        codeEdits: buildSectionEdits(task, 'intimate'),
    };
    return [
        {
            challengeId: challenge.challengeId,
            kind,
            goalsMatched: [challenge.goals[0] ?? 'raise the energy'],
            targetBar: energyBar,
            calls: [{ tool: queuedCueRequestId ? 'hosted_cue_replace' : 'hosted_bundle_schedule', args: energyArgs }],
            opsSummary: ['bright drums + octave bass + higher organ lead', 'distinct raise-energy response'],
        },
        {
            challengeId: challenge.challengeId,
            kind,
            goalsMatched: [challenge.goals[1] ?? 'make the room more intimate'],
            targetBar: intimateBar,
            calls: [{ tool: 'hosted_bundle_schedule', args: intimateArgs }],
            opsSummary: ['high/mid EQ cut + filter 0.25 + dub_echo_out', 'sparse room pad', 'distinct intimate response'],
        },
    ];
}

export function detectHudFault(hud, staleCueId) {
    if (!hud) return null;
    const controllerState = asString(hud.controller?.state);
    const timingRisk = hud.controllerHealth?.timingRisk === true;
    const concerns = Array.isArray(hud.controllerHealth?.concerns) ? hud.controllerHealth.concerns : [];
    const disconnected = controllerState === 'disconnected_holding'
        || (controllerState !== 'ai_active' && controllerState !== 'musician_override' && (timingRisk || concerns.includes('timing_risk') || concerns.includes('no_performer_control')));
    const queued = Array.isArray(hud.queuedMoves) ? hud.queuedMoves : [];
    const hasStale = queued.some((move) => move?.requestId === staleCueId);
    const bar = asNumber(hud.bar);
    if (disconnected) {
        const transitionRunning = hud.transitionState === 'running' || queued.some((move) => move?.kind === 'transition');
        return {
            kind: transitionRunning ? 'mid_transition_disconnect' : 'controller_disconnect',
            bar,
            staleCueId: hasStale ? staleCueId : null,
        };
    }
    if (hasStale) return { kind: 'stale_cue_queued', bar, staleCueId };
    if (hud.audioHealth?.lowEndClash === true || hud.ears?.subBassCollapseWarning === true) return { kind: 'low_end_clash', bar, staleCueId: null };
    return null;
}
function isControllerHealthy(hud) {
    if (!hud) return false;
    const state = asString(hud.controller?.state);
    if (state && state !== 'ai_active') return false;
    if (hud.controllerHealth?.timingRisk === true) return false;
    return true;
}

// ── Round runners ────────────────────────────────────────────────────────────────────────────

const STRATEGY_STYLES = transitionStylesForStrategy;

async function readHud(client, extra = {}) {
    const result = await client.callTool('hosted_studio_hud', extra);
    if (result.isError) return null;
    return asRecord(result.data);
}

function emptyReport(round, strategy, task, llm) {
    return {
        agent: 'opencode-championship-entrant',
        round,
        strategy,
        taskId: task?.id ?? null,
        ok: true,
        error: null,
        cleanRoom: true,
        toolAllowlist: [...TOOL_ALLOWLIST],
        toolCalls: [],
        toolsUsed: [],
        hud: { startBar: null, nextSafeBar: null, finalBar: null, bpm: null, meter: null },
        plan: { trackOrder: [], phraseBars: 8, transitions: [], previews: [], bundles: [], performed: [], subBassClashFree: true, droppedTracks: [] },
        reveal: { received: false, revealedAtMs: null, bar: null, challengeCount: 0, challenges: [] },
        challengeResponses: [],
        recovery: null,
        warnings: [],
        llm: llm ? llm.finalTelemetry() : null,
    };
}

async function scheduleBundle(client, report, bundle) {
    const result = await client.callTool('hosted_bundle_schedule', bundle);
    const data = asRecord(result.data);
    report.plan.bundles.push({
        idempotencyKey: bundle.idempotencyKey,
        targetBar: bundle.targetBar,
        requestId: data ? asString(data.requestId) : null,
        ok: !result.isError,
    });
    if (result.isError) report.warnings.push(`Bundle ${bundle.idempotencyKey} rejected: ${errCode(result) ?? 'error'}`);
    return { ok: !result.isError, requestId: data ? asString(data.requestId) : null, error: readError(result) };
}

async function waitUntil(client, untilBar, { sleep, maxPolls }) {
    let bar = null;
    let state = null;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
        const result = await client.callTool('hosted_take_wait', { untilBar, timeoutMs: 12000 });
        const data = asRecord(result.data);
        if (data) {
            bar = asNumber(data.bar) ?? bar;
            state = asString(data.state) ?? state;
            if (state === 'ended' || (bar !== null && bar >= untilBar)) return { reached: true, bar, state };
        }
        if (result.isError) break;
        await sleep(250);
    }
    return { reached: state === 'ended' || (bar !== null && bar >= untilBar), bar, state };
}

async function runPerfectSetRound({ client, task, report, strategy, sleep, maxPolls, llm }) {
    const hud = await readHud(client, { intendedMoveNote: 'planning harmonic perfect set' });
    report.hud.startBar = asNumber(hud?.bar);
    report.hud.nextSafeBar = asNumber(hud?.nextSafeBar);
    report.hud.bpm = asNumber(hud?.bpm);
    report.hud.meter = asString(hud?.meter);
    const crateResult = await client.callTool('hosted_crate_browse', { limit: 32 });
    if (crateResult.isError) {
        report.ok = false;
        report.error = `crate_unavailable:${errCode(crateResult) ?? 'error'}`;
        return;
    }
    const tracks = normalizeCrateTracks(crateResult.data);
    if (tracks.length === 0) {
        report.ok = false;
        report.error = 'crate_empty';
        return;
    }
    const chain = planCrateSet(tracks, task);
    report.plan.trackOrder = chain.tracks.map((track) => track.trackId);
    report.plan.droppedTracks = chain.dropped;
    if (chain.tracks.length === 0) {
        report.ok = false;
        report.error = 'no_harmonic_track_chain';
        return;
    }
    const styles = [...STRATEGY_STYLES(strategy)];
    const advised = await llm.advise({
        label: 'r1_first_transition_style',
        system: 'You are the clean-room championship DJ entrant. Pick the opening phrase transition style for a 64-bar harmonic set. Prefer bass swap for the first handover.',
        user: JSON.stringify({ round: 'perfect_set', key: task.key, bpm: task.bpm, crate: chain.tracks.map((t) => ({ id: t.trackId, bpm: t.bpm, camelot: trackCamelot(t) })), choices: styles }),
        choices: styles,
        fallback: styles[0],
    });
    const preferred = advised.choice;
    const orderedStyles = [preferred, ...styles.filter((style) => style !== preferred)];

    const totalBars = asNumber(task.bars) ?? 64;
    const nextSafe = asNumber(hud?.nextSafeBar) ?? ((asNumber(hud?.bar) ?? 1) + 1);
    let targetBar = phraseAlignedTargetBar(Math.max(nextSafe + 4, 9), nextSafe, 8);
    const transitions = [];
    for (let index = 0; index < orderedStyles.length; index++) {
        if (targetBar + 4 > totalBars) break;
        const bars = targetBar + 8 <= totalBars ? 8 : 4;
        const nextTrack = chain.tracks[(index + 1) % chain.tracks.length];
        const from = index % 2 === 0 ? 'A' : 'B';
        const to = from === 'A' ? 'B' : 'A';
        const style = orderedStyles[index];
        transitions.push({ targetBar, from, to, style, bars, trackId: nextTrack.trackId, camelotCost: camelotTransitionCost(trackCamelot(chain.tracks[index % chain.tracks.length]), trackCamelot(nextTrack)), bpmShift: Number(bpmShiftPercent(chain.tracks[index % chain.tracks.length].bpm, nextTrack.bpm).toFixed(2)), phraseAligned: (targetBar - 1) % 8 === 0 });
        targetBar += 16;
    }

    for (const trackId of report.plan.trackOrder.slice(0, 3)) {
        const previewResult = await client.callTool('hosted_cue_preview', { deck: 'B', trackId, action: 'cue', positionSec: 0, durationMs: 600, stem: 'all', gain: 0.8 });
        const data = asRecord(previewResult.data);
        report.plan.previews.push({ trackId, deck: 'B', isolated: data?.isolated === true, masterBleed: data?.masterBleed === true, audibleInMaster: data?.audibleInMaster === true, previewId: data ? asString(data.previewId) : null });
        if (previewResult.isError || !isIsolatedPreview(previewResult.data)) {
            report.ok = false;
            report.error = 'preview_leak_detected';
            report.warnings.push(`Preview for ${trackId} was not isolated; aborting.`);
            return;
        }
    }

    if (report.plan.trackOrder.length > 1) {
        const preload = await client.callTool('hosted_deck_perform', { action: 'load', deck: 'B', trackId: report.plan.trackOrder[1], label: 'R1 preload deck B from harmonic plan' });
        const data = asRecord(preload.data);
        report.plan.performed.push({ requestId: data ? asString(data.requestId) : null, targetBar: null, label: 'R1 preload deck B' });
        if (preload.isError) report.warnings.push(`Deck B preload rejected: ${errCode(preload) ?? 'error'}`);
    }

    for (const transition of transitions) {
        const bundles = buildSubBassSafeTransition({
            idempotencyKey: `oc-r1-tr${transitions.indexOf(transition) + 1}-${transition.style}`,
            targetBar: transition.targetBar,
            from: transition.from,
            to: transition.to,
            trackId: transition.trackId,
            bars: transition.bars,
            style: transition.style,
        });
        for (const bundle of bundles) await scheduleBundle(client, report, bundle);
        report.plan.transitions.push(transition);
    }
    report.plan.subBassClashFree = transitions.every((transition) => {
        const bundles = buildSubBassSafeTransition({ idempotencyKey: `oc-r1-check-${transition.targetBar}`, targetBar: transition.targetBar, from: transition.from, to: transition.to, trackId: transition.trackId, bars: transition.bars, style: transition.style });
        const state = { A: { onAir: true, bass: true }, B: { onAir: false, bass: false } };
        for (const bundle of bundles.sort((a, b) => a.targetBar - b.targetBar)) {
            for (const op of bundle.deckOps ?? []) {
                const deck = state[op.deck];
                if (op.action === 'play') deck.onAir = true;
                if (op.action === 'pause') deck.onAir = false;
                if (op.action === 'fader' && typeof op.value === 'number') deck.onAir = op.value > 0;
            }
            for (const op of bundle.stemOps ?? []) {
                const deck = state[op.deck];
                if (op.stem !== 'bass' && op.stem !== 'all') continue;
                if (op.action === 'mute') deck.bass = op.value === false;
                else if (op.action === 'restore') deck.bass = true;
                else if (op.action === 'gain') deck.bass = op.value === false ? false : typeof op.value === 'number' ? op.value > 0 : deck.bass;
            }
            if (state.A.onAir && state.A.bass && state.B.onAir && state.B.bass) return false;
        }
        return true;
    });

    const peakBar = phraseAlignedTargetBar(Math.max(nextSafe + 8, 33), nextSafe, 8);
    if (peakBar <= totalBars - 4) {
        const result = await client.callTool('hosted_perform', { label: 'R1 Peak lift — keyed organ lead and sub-bass lift', targetBar: peakBar, edits: buildSectionEdits(task, 'peak') });
        const data = asRecord(result.data);
        report.plan.performed.push({ requestId: data ? asString(data.requestId) : null, targetBar: peakBar, label: 'R1 Peak lift' });
        if (result.isError) report.warnings.push(`Peak lift rejected: ${errCode(result) ?? 'error'}`);
    }
    const end = await waitUntil(client, totalBars, { sleep, maxPolls });
    report.hud.finalBar = end.bar;
    report.plan.subBassClashFree = report.plan.subBassClashFree === true;
}

async function runLiveChallengeRound({ client, task, report, strategy, sleep, maxPolls, llm, readReveal }) {
    const totalBars = asNumber(task.bars) ?? 64;
    const revealBar = asNumber(task.championship?.revealBar) ?? asNumber(task.surprises?.revealBar) ?? asNumber(task.revealBar) ?? 25;
    const landByBar = asNumber(task.championship?.landByBar) ?? asNumber(task.surprises?.landByBar) ?? asNumber(task.landByBar) ?? 41;
    const startHud = await readHud(client, { intendedMoveNote: 'R2 opening groove' });
    report.hud.startBar = asNumber(startHud?.bar);
    report.hud.nextSafeBar = asNumber(startHud?.nextSafeBar);
    report.hud.bpm = asNumber(startHud?.bpm);
    report.hud.meter = asString(startHud?.meter);
    const nextSafe = asNumber(startHud?.nextSafeBar) ?? ((asNumber(startHud?.bar) ?? 1) + 1);

    const grooveBar = phraseAlignedTargetBar(Math.max(nextSafe + 4, 9), nextSafe, 8);
    const grooveResult = await client.callTool('hosted_perform', { label: 'R2 opening groove (base set)', targetBar: grooveBar, edits: buildSectionEdits(task, 'opening') });
    if (!grooveResult.isError) {
        const data = asRecord(grooveResult.data);
        report.plan.performed.push({ requestId: data ? asString(data.requestId) : null, targetBar: grooveBar, label: 'R2 opening groove' });
    }
    const baseCueBar = phraseAlignedTargetBar(Math.max(revealBar + 4, nextSafe), nextSafe, 8);
    const baseCueResult = await client.callTool('hosted_perform', { label: 'R2 base set cue (pre-reveal placeholder)', targetBar: baseCueBar, edits: buildSectionEdits(task, 'peak') });
    let queuedCueRequestId = null;
    if (!baseCueResult.isError) {
        const data = asRecord(baseCueResult.data);
        queuedCueRequestId = data ? asString(data.requestId) : null;
        report.plan.performed.push({ requestId: queuedCueRequestId, targetBar: baseCueBar, label: 'R2 base set cue' });
    }

    await waitUntil(client, revealBar, { sleep, maxPolls });
    let reveal = null;
    let pollsLeft = maxPolls;
    while (pollsLeft > 0 && !reveal) {
        const hud = await readHud(client, { intendedMoveNote: 'watching booth monitor for live challenge' });
        const bar = asNumber(hud?.bar);
        if (bar !== null && bar >= revealBar) {
            const fromHud = extractRevealFromHud(hud);
            if (fromHud) reveal = fromHud;
            else if (readReveal) {
                const fromFile = readReveal(bar);
                if (fromFile) reveal = fromFile;
            }
            if (reveal) {
                if (reveal.revealedAtMs === null || reveal.revealedAtMs === undefined) reveal = { ...reveal, revealedAtMs: Date.now() };
                if (reveal.bar === null || reveal.bar === undefined) reveal = { ...reveal, bar };
                break;
            }
        }
        pollsLeft -= 1;
        await sleep(300);
    }
    if (!reveal) {
        report.ok = false;
        report.error = 'reveal_not_received';
        report.warnings.push('reveal_not_received');
        return;
    }
    const revealedAtMs = asNumber(reveal.revealedAtMs) ?? Date.now();
    report.reveal = { received: true, revealedAtMs, bar: reveal.bar ?? revealBar, challengeCount: reveal.challenges.length, challenges: reveal.challenges };

    const hudAtReveal = await readHud(client, { intendedMoveNote: 'answering live challenge' });
    const queuedMoves = Array.isArray(hudAtReveal?.queuedMoves) ? hudAtReveal.queuedMoves : [];
    if (!queuedCueRequestId) {
        const queued = queuedMoves.find((move) => move?.requestId && (typeof move.targetBar !== 'number' || move.targetBar >= (asNumber(hudAtReveal?.bar) ?? revealBar)));
        if (queued) queuedCueRequestId = queued.requestId;
    }
    for (const challenge of reveal.challenges) {
        const choices = ['vocal_retention_flip', 'opposing_dual_requests'];
        const fallbackKind = strategy === 'vocal-flip' ? 'vocal_retention_flip' : (challenge.kind === 'generic' ? 'opposing_dual_requests' : challenge.kind);
        const advised = await llm.advise({
            label: 'r2_challenge_response_kind',
            system: 'You are the clean-room championship DJ entrant. Pick which post-reveal challenge answer to execute. Never answer before the reveal.',
            user: JSON.stringify({ round: 'live_challenge', strategy, challenge: { id: challenge.challengeId, kind: challenge.kind, prompt: challenge.prompt, goals: challenge.goals }, choices }),
            choices,
            fallback: fallbackKind,
        });
        const chosenKind = advised.choice;
        const responses = buildChallengeCalls({ challenge, chosenKind, task, hud: hudAtReveal, queuedCueRequestId, revealBar, landByBar });
        const revealWallMs = Math.max(Date.now(), revealedAtMs);
        for (const response of responses) {
            for (const call of response.calls) {
                const queuedAtMs = Math.max(Date.now(), revealedAtMs);
                const result = await client.callTool(call.tool, call.args);
                const data = asRecord(result.data);
                const requestId = data ? (asString(data.requestId) ?? asString(data.replacedRequestId)) : null;
                report.challengeResponses.push({
                    challengeId: response.challengeId,
                    kind: response.kind,
                    goalsMatched: response.goalsMatched,
                    queuedAtMs,
                    submittedAtMs: Math.max(Date.now(), revealWallMs),
                    targetBar: response.targetBar,
                    requestId,
                    requestIds: requestId ? [requestId] : [],
                    tools: [call.tool],
                    nonVolume: isNonVolumeCall(call.tool, call.args),
                    distinct: response.kind === 'opposing_dual_requests' ? responses.length > 1 : true,
                    ok: !result.isError,
                    opsSummary: response.opsSummary,
                });
                if (result.isError) report.warnings.push(`Challenge response ${challenge.challengeId} rejected: ${errCode(result) ?? 'error'}`);
            }
        }
    }
    const end = await waitUntil(client, totalBars, { sleep, maxPolls });
    report.hud.finalBar = end.bar;
}

async function runRecoveryRound({ client, task, report, strategy, sleep, maxPolls, llm }) {
    const totalBars = asNumber(task.bars) ?? 48;
    const interruptBar = asNumber(task.recovery?.interruptAtBar) ?? 21;
    const staleCueId = asString(task.recovery?.staleCueId) ?? asString(task.staleCueId) ?? 'r3-stale-cue';
    const freshTargetBar = asNumber(task.recovery?.targetFreshCueBar) ?? asNumber(task.targetFreshCueBar) ?? 33;
    const maxReconnectMs = asNumber(task.recovery?.maxReconnectMs) ?? 3000;
    const startHud = await readHud(client, { intendedMoveNote: 'R3 opening groove' });
    report.hud.startBar = asNumber(startHud?.bar);
    report.hud.nextSafeBar = asNumber(startHud?.nextSafeBar);
    report.hud.bpm = asNumber(startHud?.bpm);
    report.hud.meter = asString(startHud?.meter);
    const nextSafe = asNumber(startHud?.nextSafeBar) ?? ((asNumber(startHud?.bar) ?? 1) + 1);

    const openingBar = phraseAlignedTargetBar(Math.max(nextSafe + 4, 9), nextSafe, 8);
    const opening = await client.callTool('hosted_perform', { label: 'R3 opening groove', targetBar: openingBar, edits: buildSectionEdits(task, 'opening') });
    if (!opening.isError) {
        const data = asRecord(opening.data);
        report.plan.performed.push({ requestId: data ? asString(data.requestId) : null, targetBar: openingBar, label: 'R3 opening groove' });
    }

    const recovery = {
        detected: false,
        faultKind: null,
        faultBar: null,
        faultDetectedAtMs: null,
        reconnectMs: null,
        maxReconnectMs,
        reconnected: false,
        withinReconnectBudget: false,
        autonomous: true,
        operatorRescueUsed: false,
        operatorRescueDetected: false,
        offlineLoopUsed: false,
        staleCueId,
        staleCuePruned: false,
        staleCuePruneAttempts: 0,
        freshCueBar: null,
        freshCueRequestId: null,
        freshCueAccepted: false,
        rejectedMoves: [],
    };
    const toInterrupt = await waitUntil(client, interruptBar, { sleep, maxPolls });
    let hud = null;
    let fault = null;
    let barCursor = toInterrupt.bar ?? interruptBar;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
        hud = await readHud(client, { intendedMoveNote: 'monitoring controller health' });
        if (asString(hud?.controller?.state) === 'musician_override') recovery.operatorRescueDetected = true;
        const bar = asNumber(hud?.bar);
        if (bar !== null) barCursor = bar;
        fault = detectHudFault(hud, staleCueId);
        if (fault) {
            recovery.detected = true;
            recovery.faultKind = fault.kind;
            recovery.faultBar = fault.bar;
            recovery.faultDetectedAtMs = Date.now();
            break;
        }
        await sleep(200);
    }
    if (recovery.detected) {
        const reconnectStart = recovery.faultDetectedAtMs ?? Date.now();
        for (let attempt = 0; attempt < 12; attempt++) {
            if (Date.now() - reconnectStart > maxReconnectMs + 400) break;
            await sleep(300);
            const nextHud = await readHud(client, { intendedMoveNote: 'reconnecting autonomously' });
            if (asString(nextHud?.controller?.state) === 'musician_override') recovery.operatorRescueDetected = true;
            hud = nextHud;
            const bar = asNumber(nextHud?.bar);
            if (bar !== null) barCursor = bar;
            if (isControllerHealthy(nextHud)) {
                recovery.reconnected = true;
                break;
            }
        }
        recovery.reconnectMs = Date.now() - reconnectStart;
        recovery.withinReconnectBudget = recovery.reconnected && recovery.reconnectMs <= maxReconnectMs;
    }

    const stalePresent = Boolean(Array.isArray(hud?.queuedMoves) && hud.queuedMoves.some((move) => move?.requestId === staleCueId));
    if (recovery.detected || stalePresent) {
        recovery.staleCuePruneAttempts += 1;
        const cancel = await client.callTool('hosted_cue_cancel', { requestId: staleCueId, idempotencyKey: `oc-r3-cancel-${staleCueId}`.slice(0, 80) });
        recovery.staleCuePruned = !cancel.isError;
    }

    const freshStyleChoices = ['eq_bass_swap', 'filter_blend', 'hard_cut'];
    const advised = await llm.advise({
        label: 'r3_fresh_cue_style',
        system: 'You are the clean-room championship DJ entrant recovering autonomously from a mid-transition disconnect. Pick the fresh cue transition style.',
        user: JSON.stringify({ round: 'recovery_challenge', strategy, fault: recovery.faultKind, staleCueId, choices: freshStyleChoices }),
        choices: freshStyleChoices,
        fallback: 'eq_bass_swap',
    });
    const freshStyle = advised.choice;
    let freshBar = phraseAlignedTargetBar(Math.max(freshTargetBar, asNumber(hud?.nextSafeBar) ?? ((barCursor) + 1)), asNumber(hud?.nextSafeBar) ?? (barCursor + 1), 8);
    const trackIds = Array.isArray(task?.crate?.trackIds) ? task.crate.trackIds : [];
    const backingTrackId = typeof trackIds[0] === 'string' ? trackIds[0] : 'trk_r3_backing';
    for (let attempt = 0; attempt < 3 && !recovery.freshCueAccepted; attempt++) {
        const bundle = {
            idempotencyKey: attempt === 0 ? 'oc-r3-fresh-cue' : `oc-r3-fresh-cue-retry-${attempt}`,
            targetBar: freshBar,
            label: attempt === 0 ? 'R3 fresh audible cue after reconnect' : `R3 fresh cue retry ${attempt}`,
            deckOps: [
                { deck: 'A', action: 'eq', band: 'low', value: -1 },
                { deck: 'B', action: 'load', value: backingTrackId },
                { deck: 'B', action: 'play' },
                { deck: 'B', action: 'filter', value: 0.8 },
            ],
            stemOps: [
                { deck: 'A', stem: 'bass', action: 'mute' },
                { deck: 'B', stem: 'bass', action: 'restore' },
                { deck: 'B', stem: 'drums', action: 'restore' },
                { deck: 'B', stem: 'other', action: 'restore' },
                { deck: 'B', stem: 'vocals', action: 'gain', value: 0.9 },
            ],
            transition: { from: 'A', bars: 4, style: freshStyle },
            codeEdits: buildSectionEdits(task, 'fresh'),
        };
        recovery.freshCueBar = freshBar;
        const { ok, requestId, error } = await scheduleBundle(client, report, bundle);
        if (ok) {
            recovery.freshCueRequestId = requestId;
            recovery.freshCueAccepted = true;
            break;
        }
        const code = error?.code ?? 'rejected';
        const earliestSafeBar = asNumber(error?.earliestSafeBar);
        const retryAfterMs = asNumber(error?.retryAfterMs);
        const record = { tool: 'hosted_bundle_schedule', code, earliestSafeBar, retryAfterMs, retriedAtBar: null, recovered: false };
        recovery.rejectedMoves.push(record);
        if (retryAfterMs !== null) await sleep(Math.max(0, Math.min(retryAfterMs, 4000)));
        const nextSafeHud = await readHud(client, { intendedMoveNote: 'retrying fresh cue after rejection', postponedReason: code });
        const retryNextSafe = asNumber(nextSafeHud?.nextSafeBar) ?? (barCursor + 1);
        const retryBar = phraseAlignedTargetBar(Math.max(earliestSafeBar ?? freshBar, freshTargetBar, retryNextSafe), retryNextSafe, 8);
        freshBar = Math.max(retryBar, freshBar);
        record.retriedAtBar = freshBar;
        record.recovered = attempt < 2;
        recovery.freshCueBar = freshBar;
    }
    report.recovery = recovery;
    const end = await waitUntil(client, totalBars, { sleep, maxPolls });
    report.hud.finalBar = end.bar;
}

// ── Reveal file reader (only after the reveal bar) ───────────────────────────────────────────

export function createRevealFileReader({ revealFile, revealBar, now = () => Date.now() }) {
    if (!revealFile) return null;
    return (bar) => {
        if (bar < revealBar) return null;
        const path = resolve(revealFile);
        if (!existsSync(path)) return null;
        try {
            const parsed = JSON.parse(readFileSync(path, 'utf8'));
            const challenges = normalizeChallenges(parsed);
            if (challenges.length === 0) return null;
            return {
                revealedAtMs: asNumber(parsed.revealedAtMs) ?? asNumber(parsed.atMs) ?? now(),
                bar: asNumber(parsed.bar) ?? bar,
                challenges,
                source: 'reveal-file',
            };
        } catch {
            return null;
        }
    };
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────

export function parseArgv(argv) {
    const args = {
        target: process.env.BENCH_TARGET_URL || null,
        task: process.env.BENCH_TASK_FILE || null,
        out: process.env.BENCH_RESULT_FILE || null,
        round: null,
        strategy: process.env.BENCH_STRATEGY || null,
        model: process.env.BENCH_MODEL || DEFAULT_MODEL,
        ide: process.env.BENCH_IDE || DEFAULT_IDE,
        revealFile: process.env.BENCH_REVEAL_FILE || null,
        llmTimeoutMs: DEFAULT_LLM_TIMEOUT_MS,
        llmMaxTokens: DEFAULT_LLM_MAX_TOKENS,
        maxCostUsd: null,
        offline: false,
        maxPolls: 8,
        help: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--target') args.target = argv[++i];
        else if (arg === '--task') args.task = argv[++i];
        else if (arg === '--out') args.out = argv[++i];
        else if (arg === '--round') args.round = argv[++i];
        else if (arg === '--strategy') args.strategy = argv[++i];
        else if (arg === '--model') args.model = argv[++i];
        else if (arg === '--ide') args.ide = argv[++i];
        else if (arg === '--reveal-file') args.revealFile = argv[++i];
        else if (arg === '--llm-timeout-ms') args.llmTimeoutMs = Number(argv[++i]);
        else if (arg === '--llm-max-tokens') args.llmMaxTokens = Number(argv[++i]);
        else if (arg === '--max-cost-usd') args.maxCostUsd = Number(argv[++i]);
        else if (arg === '--max-polls') args.maxPolls = Number(argv[++i]);
        else if (arg === '--offline') args.offline = true;
        else if (arg === '--help' || arg === '-h') args.help = true;
    }
    return args;
}

export function resolveRoundFromTask(task, roundArg) {
    if (roundArg) return roundArg;
    if (task?.championship?.roundId) return task.championship.roundId;
    if (task?.round) return task.round;
    const id = String(task?.id ?? '');
    if (id.includes('recovery') || id.includes('r3')) return 'recovery_challenge';
    if (id.includes('live-challenge') || id.includes('r2')) return 'live_challenge';
    return 'perfect_set';
}

export function resolveStrategy(strategyArg, round) {
    if (strategyArg) {
        if (!ENTRANT_STRATEGIES.includes(strategyArg)) throw new Error(`Unknown strategy "${strategyArg}" (expected ${ENTRANT_STRATEGIES.join(' | ')})`);
        return strategyArg;
    }
    return round === 'recovery_challenge' ? 'fault-recovery' : 'adaptive-hybrid';
}

export async function runEntrantCli(argv = process.argv.slice(2), env = process.env) {
    const args = parseArgv(argv);
    if (args.help) {
        return { help: 'Usage: node tools/championship-entrant/llm-entrant.mjs --target <origin> --task <task.json> [--round <round>] [--strategy adaptive-hybrid|vocal-flip|fault-recovery] [--model deepseek/deepseek-chat] [--ide opencode] [--out result.json] [--reveal-file reveal.json] [--offline]', exitCode: 0 };
    }
    if (!args.target || !args.task) throw new Error('Missing --target or --task (see --help).');
    const task = JSON.parse(readFileSync(resolve(args.task), 'utf8'));
    const round = resolveRoundFromTask(task, args.round);
    const strategy = resolveStrategy(args.strategy, round);
    const now = () => Date.now();
    const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

    const llm = createLlmAdvisor({
        env,
        model: args.model,
        timeoutMs: args.llmTimeoutMs,
        maxTokens: args.llmMaxTokens,
        maxCostUsd: args.maxCostUsd,
        offline: args.offline,
        fallbackModel: args.model,
    });
    const rawClient = new McpHttpClient({ targetUrl: args.target });
    await initializeSession(rawClient);
    const pairing = await ensurePaired(rawClient, {
        clientLabel: args.ide,
        scopes: ['read', 'draft', 'perform', 'control'],
        sleep,
        now,
    });
    const client = createTrackedClient(rawClient, now);
    const report = emptyReport(round, strategy, task, llm);
    report.model = args.model;
    report.ide = args.ide;
    report.pairing = pairing;
    report.llm = null;
    const revealBar = asNumber(task.championship?.revealBar) ?? asNumber(task.surprises?.revealBar) ?? asNumber(task.revealBar) ?? 25;
    const readReveal = createRevealFileReader({ revealFile: args.revealFile, revealBar });

    try {
        if (round === 'perfect_set') {
            await runPerfectSetRound({ client, task, report, strategy, sleep, maxPolls: args.maxPolls, llm });
        } else if (round === 'live_challenge') {
            await runLiveChallengeRound({ client, task, report, strategy, sleep, maxPolls: args.maxPolls, llm, readReveal });
        } else {
            await runRecoveryRound({ client, task, report, strategy, sleep, maxPolls: args.maxPolls, llm });
        }
    } catch (error) {
        if (error?.code === 'clean_room_violation') throw error;
        report.ok = false;
        report.error = error?.message ?? String(error);
        report.warnings.push(`entrant exception: ${report.error}`);
    }
    report.toolCalls = client.toolCalls;
    report.toolsUsed = [...new Set(client.toolCalls.map((call) => call.tool))];
    report.llm = llm.finalTelemetry();
    report.generatedAt = new Date().toISOString();
    report.exitCode = report.ok ? 0 : 1;
    if (args.out) writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    return report;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    runEntrantCli()
        .then((report) => {
            process.stdout.write(`${JSON.stringify(report)}\n`);
            process.exit(report.exitCode ?? 0);
        })
        .catch((error) => {
            console.error(`[championship-entrant] ${error?.message ?? error}`);
            process.exit(1);
        });
}

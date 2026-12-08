#!/usr/bin/env node
// Hosted Studio doctor (`npm run studio:hosted-doctor`):
// Checks base URL validity, /api/studio/capabilities, /api/studio/v1/mcp JSON-RPC handshake
// (initialize + tools/list + DELETE session cleanup), and optional pairing state in one run.
// Never prints bearer tokens or pairing secrets.

import { parseArgs } from 'node:util';
import { API_PREFIX, validateBaseUrl } from './contract.mjs';
import { StudioHostedHttpClient } from './http-client.mjs';

const REQUIRED_TOOLS = [
    'hosted_pair_redeem',
    'hosted_pair_request',
    'hosted_project_read',
    'hosted_take_status',
    'hosted_take_wait',
    'hosted_draft_propose',
    'hosted_setlist_propose',
    'hosted_cue_arm',
    'hosted_slot_fill',
    'hosted_perform',
    'hosted_take_control',
    'hosted_help',
    'hosted_dj_propose_set',
];

function normalizeBaseUrl(raw) {
    const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
    let stripped = false;
    let origin = trimmed;
    if (trimmed.endsWith(API_PREFIX)) {
        stripped = true;
        origin = trimmed.slice(0, -API_PREFIX.length).replace(/\/+$/, '');
    }
    return { origin, stripped };
}

export async function runHostedDoctor({
    baseUrl,
    session = process.env.STUDIO_HOSTED_SESSION || undefined,
    token = process.env.STUDIO_HOSTED_TOKEN || undefined,
    fetchImpl = globalThis.fetch,
    timeoutMs = 5000,
} = {}) {
    const checks = [];
    const { origin, stripped } = normalizeBaseUrl(baseUrl);
    const urlCheck = validateBaseUrl(origin);
    checks.push({
        id: 'base_url',
        ok: urlCheck.ok,
        detail: urlCheck.ok
            ? stripped
                ? `${origin} (warning: stripped trailing ${API_PREFIX})`
                : origin
            : urlCheck.reason,
    });
    if (!urlCheck.ok) {
        return { ok: false, checks };
    }

    // 1. Capabilities check
    let hostedPairing = 'unknown';
    try {
        const capRes = await fetchImpl(`${origin}/api/studio/capabilities`, {
            method: 'GET',
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
        const capJson = await capRes.json().catch(() => null);
        hostedPairing = capJson?.hostedPairing ?? 'unknown';
        const capOk = capRes.ok && hostedPairing === 'enabled';
        checks.push({
            id: 'capabilities',
            ok: capOk,
            detail: capOk
                ? `HTTP ${capRes.status} · hostedPairing=${hostedPairing}`
                : `HTTP ${capRes.status} · hostedPairing=${hostedPairing} (expected enabled)`,
        });
    } catch (error) {
        checks.push({
            id: 'capabilities',
            ok: false,
            detail: `Unreachable: ${error?.message ?? 'network error'}`,
        });
    }

    // 2. Remote MCP handshake check (`initialize` -> `tools/list` -> `DELETE`)
    let mcpSessionId = null;
    try {
        const initRes = await fetchImpl(`${origin}${API_PREFIX}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                    protocolVersion: '2025-03-26',
                    capabilities: {},
                    clientInfo: { name: 'studio-hosted-doctor', version: '1.0.0' },
                },
            }),
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
        mcpSessionId = initRes.headers.get('mcp-session-id');
        const initJson = await initRes.json().catch(() => null);
        const initOk = initRes.ok && Boolean(mcpSessionId) && Boolean(initJson?.result?.serverInfo?.name);
        if (!initOk) {
            checks.push({
                id: 'mcp_handshake',
                ok: false,
                detail: `MCP initialize failed (HTTP ${initRes.status})`,
            });
        } else {
            const listRes = await fetchImpl(`${origin}${API_PREFIX}/mcp`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'mcp-session-id': mcpSessionId,
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.timeout(timeoutMs),
            });
            const listJson = await listRes.json().catch(() => null);
            const names = Array.isArray(listJson?.result?.tools)
                ? listJson.result.tools.map((t) => t.name)
                : [];
            const missing = REQUIRED_TOOLS.filter((name) => !names.includes(name));
            const resList = await fetchImpl(`${origin}${API_PREFIX}/mcp`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'mcp-session-id': mcpSessionId,
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} }),
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.timeout(timeoutMs),
            });
            const resJson = await resList.json().catch(() => null);
            const uris = Array.isArray(resJson?.result?.resources) ? resJson.result.resources.map((r) => r.uri) : [];
            const hasPlaybook = uris.includes('studio://playbook');
            checks.push({
                id: 'mcp_handshake',
                ok: listRes.ok && missing.length === 0 && hasPlaybook,
                detail: missing.length === 0 && hasPlaybook
                    ? `MCP ready · ${names.length} tools · ${uris.length} resources (${initJson.result.serverInfo.name} ${initJson.result.serverInfo.version})`
                    : `MCP missing expected tools/resources: ${missing.join(', ') || 'studio://playbook'}`,
            });
        }
    } catch (error) {
        checks.push({
            id: 'mcp_handshake',
            ok: false,
            detail: `MCP handshake error: ${error?.message ?? 'network error'}`,
        });
    } finally {
        if (mcpSessionId) {
            await fetchImpl(`${origin}${API_PREFIX}/mcp`, {
                method: 'DELETE',
                headers: { 'mcp-session-id': mcpSessionId },
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.timeout(timeoutMs),
            }).catch(() => {});
        }
    }

    // 3. Pairing state check
    if (session && token) {
        try {
            const client = new StudioHostedHttpClient({ baseUrl: origin, session, token, timeoutMs, fetch: fetchImpl });
            const project = await client.getProject();
            const takeStatus = await client.getTakeStatus();
            const vis = takeStatus.pageVisible === undefined ? 'unknown' : takeStatus.pageVisible ? 'visible' : 'hidden';
            const clockMode = takeStatus.workerClockActive ? 'worker' : 'main-thread';
            const risk = takeStatus.timingRisk ? ' · timingRisk=true' : '';
            checks.push({
                id: 'pairing_state',
                ok: true,
                detail: `Paired (rev ${project.revision}, take=${takeStatus.state}, bar=${takeStatus.bar}, page=${vis}, clock=${clockMode}${risk})`,
            });
        } catch (error) {
            checks.push({
                id: 'pairing_state',
                ok: false,
                detail: `Paired check failed: ${error?.code ?? 'error'} (${error?.message ?? 'unknown'})`,
            });
        }
    } else {
        checks.push({
            id: 'pairing_state',
            ok: true,
            detail: 'Unpaired (no STUDIO_HOSTED_SESSION/TOKEN set; use hosted_pair_request or hosted_pair_redeem at runtime)',
        });
    }

    return { ok: checks.every((c) => c.ok), checks };
}

async function main() {
    const { values, positionals } = parseArgs({
        options: {
            'base-url': { type: 'string' },
            json: { type: 'boolean', default: false },
        },
        allowPositionals: true,
        strict: false,
    });
    const baseUrl = values['base-url'] || positionals[0] || process.env.STUDIO_HOSTED_BASE_URL || 'http://127.0.0.1:3171';
    const report = await runHostedDoctor({ baseUrl });
    if (values.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
        for (const check of report.checks) {
            process.stdout.write(`${check.ok ? '[OK]' : '[FAIL]'} ${check.id}: ${check.detail}\n`);
        }
    }
    process.exit(report.ok ? 0 : 1);
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
    main().catch((error) => {
        process.stderr.write(`studio:hosted-doctor failed: ${error?.message ?? 'unknown error'}\n`);
        process.exit(1);
    });
}

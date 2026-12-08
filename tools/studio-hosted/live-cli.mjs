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
import { API_PREFIX, validateBaseUrl } from './contract.mjs';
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

    const callTool = async (name, args = {}) => {
        const res = await rpcPost(mcpEndpoint, {
            jsonrpc: '2.0',
            id: rpcId++,
            method: 'tools/call',
            params: { name, arguments: args },
        }, mcpSessionId);
        if (res.sessionId) mcpSessionId = res.sessionId;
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

async function main() {
    const { values, positionals } = parseArgs({
        options: {
            'base-url': { type: 'string' },
            port: { type: 'string' },
            tool: { type: 'string' },
            args: { type: 'string' },
            'args-file': { type: 'string' },
            bar: { type: 'string' },
            'cue-id': { type: 'string' },
            'timeout-ms': { type: 'string' },
            'wait-ms': { type: 'string' },
            'request-id': { type: 'string' },
            scopes: { type: 'string' },
            'performer-minutes': { type: 'string' },
            label: { type: 'string' },
            track: { type: 'string' },
            source: { type: 'string' },
            'source-file': { type: 'string' },
        },
        allowPositionals: true,
        strict: false,
    });

    const cmd = positionals[0] || 'help';
    const port = Number(values.port || process.env.STUDIO_LIVE_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
    const origin = normalizeOrigin(values['base-url'] || process.env.STUDIO_HOSTED_BASE_URL || 'http://127.0.0.1:3172');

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
        let args = {};
        if (values['args-file']) {
            args = JSON.parse(await readFile(values['args-file'], 'utf8'));
        } else if (values.args) {
            args = JSON.parse(values.args);
        }
        const out = await bridgeCall(port, tool, args);
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'pair-request' || cmd === 'pair-wait') {
        const args = {};
        if (values.scopes) args.scopes = values.scopes.split(',').map((s) => s.trim()).filter(Boolean);
        if (values['performer-minutes']) args.performerMinutes = Number(values['performer-minutes']);
        if (values.label) args.clientLabel = values.label;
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
        });
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
        process.exit(out.ok ? 0 : 1);
    }

    if (cmd === 'help') {
        process.stdout.write(
            'StrudelAI Live DJ CLI (`npm run studio:live -- <command>`)\n' +
            'Commands:\n' +
            '  doctor [--base-url <url>]\n' +
            '  serve-remote [--base-url <url>] [--port 3859]\n' +
            '  call --tool <name> [--args <json> | --args-file <path>]\n' +
            '  pair-request [--scopes read,draft,perform[,control]] [--performer-minutes 15] [--label <ide>] [--wait-ms 25000]\n' +
            '  pair-wait --request-id <id> [--wait-ms 25000]\n' +
            '  take-status\n' +
            '  wait-bar [--bar <n>] [--cue-id <id>] [--timeout-ms 25000]\n' +
            '  copilot-propose --track melody (--source <code> | --source-file <path>)\n' +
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

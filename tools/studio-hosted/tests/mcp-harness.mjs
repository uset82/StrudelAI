// Shared MCP stdio test harness: spawns mcp-server.mjs and speaks
// newline-delimited JSON-RPC 2.0 exactly like an IDE host would.
//
// scriptPath lets a caller run the exact path written in an IDE recipe (the default
// is this checkout's mcp-server.mjs, so every other suite keeps its behavior). The
// path and its arguments travel as separate spawn() elements: no shell, so spaces
// in the checkout path are safe.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const MCP_SERVER_PATH = fileURLToPath(new URL('../mcp-server.mjs', import.meta.url));

export function startMcp({ env = {}, args = [], scriptPath = MCP_SERVER_PATH } = {}) {
    const child = spawn(process.execPath, [scriptPath, ...args], {
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const pending = new Map();
    const wildcardWaiters = [];
    let nextId = 1;
    let exited = false;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
        stderr += chunk;
    });
    const exitedPromise = new Promise((resolve) => child.once('exit', (code) => {
        exited = true;
        for (const entry of pending.values()) entry.reject(new Error(`mcp exited (${code})`));
        pending.clear();
        resolve(code);
    }));
    createInterface({ input: child.stdout, terminal: false }).on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch {
            return;
        }
        const entry = pending.get(message.id);
        if (entry) {
            pending.delete(message.id);
            entry.resolve(message);
            return;
        }
        const waiter = wildcardWaiters.shift();
        if (waiter) waiter(message);
    });
    return {
        child,
        stderr,
        exited: exitedPromise,
        request(method, params, timeoutMs = 4000) {
            const id = nextId++;
            return new Promise((resolve, reject) => {
                if (exited) {
                    reject(new Error('mcp stdio closed'));
                    return;
                }
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`timeout waiting for ${method}`));
                }, timeoutMs);
                const settle = (settleResolve) => (value) => {
                    clearTimeout(timer);
                    settleResolve(value);
                };
                pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
                try {
                    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
                } catch (error) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(new Error(`mcp stdio closed (${error.code ?? error.message})`));
                }
            });
        },
        notify(method, params) {
            try {
                child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);
            } catch {
                // Child already gone; nothing to notify.
            }
        },
        raw(line) {
            try {
                child.stdin.write(`${line}\n`);
            } catch (error) {
                throw new Error(`mcp stdio closed (${error.code ?? error.message})`);
            }
        },
        nextMessage(timeoutMs = 2000) {
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('timeout waiting for message')), timeoutMs);
                wildcardWaiters.push((message) => {
                    clearTimeout(timer);
                    resolve(message);
                });
            });
        },
        async stop() {
            child.kill();
            await exitedPromise;
        },
    };
}

export async function handshake(mcp) {
    const response = await mcp.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'studio-hosted-test', version: '0.0.0' },
    });
    mcp.notify('notifications/initialized');
    return response.result;
}

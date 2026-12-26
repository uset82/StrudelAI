import { realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { HostedPairingService } from './service';
import type { HostedPairingAuditEvent } from './types';

export const DEFAULT_HOSTED_LOCAL_HOST = '127.0.0.1';
export const DEFAULT_HOSTED_LOCAL_PORT = 43762;
export const DEFAULT_HOSTED_LOCAL_ORIGINS = Object.freeze([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
]);

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export interface HostedLocalServerOptions {
    host?: string;
    port?: number;
    allowedOrigins?: readonly string[];
    storePath?: string;
    keepStore?: boolean;
    sessionTtlMs?: number;
    pairTtlMs?: number;
    commandTtlMs?: number;
    performCommandTtlMs?: number;
    browserLeaseMs?: number;
    onEvent?: (event: HostedPairingAuditEvent) => void;
}

export interface ParsedHostedLocalServerArgs extends HostedLocalServerOptions {
    help: boolean;
    json: boolean;
    audit: boolean;
    host: string;
    port: number;
    allowedOrigins: string[];
    keepStore: boolean;
}

export interface RunningHostedLocalServer {
    readonly server: Server;
    readonly service: HostedPairingService;
    readonly host: string;
    readonly port: number;
    readonly url: string;
    readonly prefix: string;
    readonly allowedOrigins: readonly string[];
    readonly storePath: string;
    readonly temporaryStore: boolean;
    close(): Promise<void>;
}

function parsePositiveIntOption(name: string, raw: string | undefined): number | undefined {
    if (raw === undefined) return undefined;
    if (!/^\d+$/.test(raw)) {
        throw new Error(`Option --${name} must be a positive integer.`);
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`Option --${name} must be a positive integer.`);
    }
    return parsed;
}

function assertLoopbackHost(host: string): string {
    if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
        throw new Error('The local hosted pairing server only binds to loopback hosts (127.0.0.1, localhost, or ::1).');
    }
    return host;
}

function formatHostForUrl(host: string): string {
    return host.includes(':') ? `[${host}]` : host;
}

export function parseHostedLocalServerArgs(argv: readonly string[]): ParsedHostedLocalServerArgs {
    const { values } = parseArgs({
        args: [...argv],
        strict: true,
        allowPositionals: false,
        options: {
            host: { type: 'string', default: DEFAULT_HOSTED_LOCAL_HOST },
            port: { type: 'string', default: String(DEFAULT_HOSTED_LOCAL_PORT) },
            origin: { type: 'string', multiple: true },
            store: { type: 'string' },
            'keep-store': { type: 'boolean', default: false },
            json: { type: 'boolean', default: false },
            audit: { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h', default: false },
            'session-ttl-ms': { type: 'string' },
            'pair-ttl-ms': { type: 'string' },
            'command-ttl-ms': { type: 'string' },
            'perform-command-ttl-ms': { type: 'string' },
            'browser-lease-ms': { type: 'string' },
        },
    });

    const host = assertLoopbackHost(values.host);
    if (!/^\d{1,5}$/.test(values.port)) {
        throw new Error('Option --port must be an integer between 0 and 65535.');
    }
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        throw new Error('Option --port must be an integer between 0 and 65535.');
    }

    const rawOrigins = values.origin?.flatMap((entry) =>
        entry
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
    );
    const allowedOrigins = rawOrigins && rawOrigins.length > 0 ? rawOrigins : [...DEFAULT_HOSTED_LOCAL_ORIGINS];

    if (values.store !== undefined && values.store.trim().length === 0) {
        throw new Error('Option --store must be a non-empty file path.');
    }

    return {
        help: values.help,
        json: values.json,
        audit: values.audit,
        host,
        port,
        allowedOrigins,
        storePath: values.store?.trim(),
        keepStore: values['keep-store'],
        sessionTtlMs: parsePositiveIntOption('session-ttl-ms', values['session-ttl-ms']),
        pairTtlMs: parsePositiveIntOption('pair-ttl-ms', values['pair-ttl-ms']),
        commandTtlMs: parsePositiveIntOption('command-ttl-ms', values['command-ttl-ms']),
        performCommandTtlMs: parsePositiveIntOption('perform-command-ttl-ms', values['perform-command-ttl-ms']),
        browserLeaseMs: parsePositiveIntOption('browser-lease-ms', values['browser-lease-ms']),
    };
}

/**
 * Start the real hosted pairing HTTP server (`/api/studio/v1`) on a loopback interface
 * backed by `FileHostedPairingStore` (using a fresh temporary directory unless `storePath`
 * is explicitly provided).
 */
export async function startHostedLocalServer(
    options: HostedLocalServerOptions = {},
): Promise<RunningHostedLocalServer> {
    const host = assertLoopbackHost(options.host ?? DEFAULT_HOSTED_LOCAL_HOST);
    const requestedPort = options.port ?? DEFAULT_HOSTED_LOCAL_PORT;
    if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65_535) {
        throw new Error('Port must be an integer between 0 and 65535.');
    }
    const allowedOrigins = options.allowedOrigins?.length ? [...options.allowedOrigins] : [...DEFAULT_HOSTED_LOCAL_ORIGINS];
    const temporaryStore = !options.storePath;
    const tempDir = temporaryStore ? await mkdtemp(join(tmpdir(), 'strudel-hosted-pairing-server-')) : undefined;
    const storePath = options.storePath ? resolve(options.storePath) : join(tempDir!, 'hosted-pairing-store.json');

    try {
        const [
            { FileHostedPairingStore },
            { createHostedPairingHttpServer, FixedWindowRateLimiter },
            { HostedPairingService },
            { HOSTED_PAIRING_DEFAULTS, STUDIO_HOSTED_API_PREFIX },
        ] = await Promise.all([
            import('./fileStore'),
            import('./http'),
            import('./service'),
            import('./types'),
        ]);
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({
            store,
            sessionTtlMs: options.sessionTtlMs ?? HOSTED_PAIRING_DEFAULTS.sessionTtlMs,
            pairTtlMs: options.pairTtlMs ?? HOSTED_PAIRING_DEFAULTS.pairTtlMs,
            commandTtlMs: options.commandTtlMs ?? HOSTED_PAIRING_DEFAULTS.commandTtlMs,
            performCommandTtlMs: options.performCommandTtlMs ?? HOSTED_PAIRING_DEFAULTS.performCommandTtlMs,
            browserLeaseMs: options.browserLeaseMs ?? HOSTED_PAIRING_DEFAULTS.browserLeaseMs,
            rateLimiter: new FixedWindowRateLimiter(),
            onEvent: options.onEvent,
        });

        const server = createHostedPairingHttpServer(service, { allowedOrigins });
        await new Promise<void>((resolveListen, rejectListen) => {
            server.once('error', rejectListen);
            server.listen(requestedPort, host, () => {
                server.off('error', rejectListen);
                resolveListen();
            });
        });

        const address = server.address();
        if (!address || typeof address === 'string') {
            throw new Error('Failed to resolve bound loopback address.');
        }

        const boundHost = host === 'localhost' ? '127.0.0.1' : host;
        const url = `http://${formatHostForUrl(boundHost)}:${address.port}`;
        let closed = false;

        const close = async () => {
            if (closed) return;
            closed = true;
            server.closeAllConnections();
            await new Promise<void>((resolveClose, rejectClose) => {
                server.close((error) => (error ? rejectClose(error) : resolveClose()));
            });
            if (tempDir && !options.keepStore) {
                await rm(tempDir, { recursive: true, force: true }).catch(() => {});
            }
        };

        return {
            server,
            service,
            host: boundHost,
            port: address.port,
            url,
            prefix: STUDIO_HOSTED_API_PREFIX,
            allowedOrigins,
            storePath,
            temporaryStore,
            close,
        };
    } catch (error) {
        if (tempDir && !options.keepStore) {
            await rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
        throw error;
    }
}

function usageText(): string {
    return [
        'Usage: npx tsx src/lib/studio/hosted/server.ts [options]',
        '',
        'Options:',
        `  --host <loopback>          Loopback bind address (default: ${DEFAULT_HOSTED_LOCAL_HOST})`,
        `  --port <0-65535>           TCP port, 0 for ephemeral (default: ${DEFAULT_HOSTED_LOCAL_PORT})`,
        `  --origin <origin>          Allowed browser origin, repeatable (default: ${DEFAULT_HOSTED_LOCAL_ORIGINS.join(', ')})`,
        '  --store <filePath>         Persistent JSON store path (default: fresh temp file in OS tmpdir)',
        '  --keep-store               Keep auto-created temporary store directory after shutdown',
        '  --perform-command-ttl-ms   Short TTL for v1.1 perform transport commands (default: 10000)',
        '  --json                     Print one JSON readiness line on stdout',
        '  --audit                    Emit redacted audit events (no secrets) as JSON lines on stderr',
        '  -h, --help                 Show this help message',
        '',
        'Note: Local loopback server for development and testing only; does not activate Netlify routes.',
    ].join('\n');
}

function isExecutedDirectly(): boolean {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        const current = realpathSync(fileURLToPath(import.meta.url));
        const target = realpathSync(resolve(entry));
        return process.platform === 'win32' ? current.toLowerCase() === target.toLowerCase() : current === target;
    } catch {
        return false;
    }
}

async function runCli(): Promise<void> {
    let parsed: ParsedHostedLocalServerArgs;
    try {
        parsed = parseHostedLocalServerArgs(process.argv.slice(2));
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Invalid arguments.';
        process.stderr.write(`${message}\n${usageText()}\n`);
        process.exitCode = 2;
        return;
    }

    if (parsed.help) {
        process.stdout.write(`${usageText()}\n`);
        return;
    }

    let running: RunningHostedLocalServer;
    try {
        // Install the protocol stdout guard before loading Strudel dependencies.
        if (parsed.json) await import('../../../../tools/studio-stdio');
        running = await startHostedLocalServer({
            host: parsed.host,
            port: parsed.port,
            allowedOrigins: parsed.allowedOrigins,
            storePath: parsed.storePath,
            keepStore: parsed.keepStore,
            sessionTtlMs: parsed.sessionTtlMs,
            pairTtlMs: parsed.pairTtlMs,
            commandTtlMs: parsed.commandTtlMs,
            performCommandTtlMs: parsed.performCommandTtlMs,
            browserLeaseMs: parsed.browserLeaseMs,
            onEvent: parsed.audit
                ? (event) => {
                      process.stderr.write(`${JSON.stringify(event)}\n`);
                  }
                : undefined,
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not start hosted pairing server.';
        process.stderr.write(`Error: ${message}\n`);
        process.exitCode = 1;
        return;
    }

    if (parsed.json) {
        process.stdout.write(
            `${JSON.stringify({
                ready: true,
                url: running.url,
                prefix: running.prefix,
                allowedOrigins: running.allowedOrigins,
                storePath: running.storePath,
                temporaryStore: running.temporaryStore,
            })}\n`,
        );
    } else {
        process.stdout.write(
            [
                `Hosted Studio pairing server listening on ${running.url}${running.prefix}`,
                `  allowed origins: ${running.allowedOrigins.join(', ')}`,
                `  store (${running.temporaryStore ? 'temporary' : 'explicit'}): ${running.storePath}`,
                '  IDE routes:   POST /mcp | POST /pair/redeem | GET /sessions/{id}/project | POST /sessions/{id}/drafts | GET /sessions/{id}/requests/{requestId} | POST /sessions/{id}/commands | GET /sessions/{id}/commands/{requestId}',
                '  Owner routes: POST /pair/start  | POST /owner/{id}/sync      | POST /owner/{id}/revoke (supports v1.1 perform scope)',
                '  Press Ctrl+C to stop (local loopback only; Netlify routes remain disabled).',
            ].join('\n') + '\n',
        );
    }

    let shuttingDown = false;
    const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        void running.close().finally(() => {
            process.exit(0);
        });
    };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
}

if (isExecutedDirectly()) {
    void runCli();
}

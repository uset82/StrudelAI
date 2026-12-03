import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
    FileHostedPairingStore,
    HOSTED_STORE_CONFORMANCE_CASES,
    HostedPairingService,
    runHostedStoreConformance,
    type HostedStoreConformanceHarness,
    type TwoProcessRedeemOutcome,
} from './src/lib/studio/hosted';

const execFileAsync = promisify(execFile);

function createFileStoreConformanceHarness(workerScriptPath: string): () => Promise<HostedStoreConformanceHarness> {
    const tsxCliPath = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');

    return async () => {
        const dir = await mkdtemp(join(tmpdir(), 'strudel-store-conformance-'));
        const filePath = join(dir, 'hosted-pairing-store.json');

        return {
            openStore: () => new FileHostedPairingStore({ filePath }),
            raceTwoProcessRedeem: async ({ code, now }) => {
                // Synchronize both child processes to attempt redeem at the exact same wall-clock millisecond.
                const startAtMs = Date.now() + 250;
                const runWorker = async (): Promise<TwoProcessRedeemOutcome> => {
                    const { stdout } = await execFileAsync(process.execPath, [tsxCliPath, workerScriptPath], {
                        cwd: process.cwd(),
                        env: {
                            ...process.env,
                            CONFORMANCE_STORE_PATH: filePath,
                            CONFORMANCE_PAIR_CODE: code,
                            CONFORMANCE_NOW_MS: String(now),
                            CONFORMANCE_START_AT_MS: String(startAtMs),
                        },
                    });
                    // The worker's final line is its response. Strudel may log during module initialization.
                    const response = stdout.trim().split(/\r?\n/).at(-1) ?? '';
                    return JSON.parse(response) as TwoProcessRedeemOutcome;
                };

                const [outcomeA, outcomeB] = await Promise.all([runWorker(), runWorker()]);
                return [outcomeA, outcomeB];
            },
            corruptStorage: async ({ mode }) => {
                if (mode === 'malformed_json') {
                    await writeFile(filePath, '{"schemaVersion":1,"sessions":{corrupt', 'utf8');
                } else {
                    await writeFile(
                        filePath,
                        JSON.stringify({ schemaVersion: 1, sessions: { broken: { invalid: true } } }),
                        'utf8',
                    );
                }
            },
            cleanup: async () => {
                await rm(dir, { recursive: true, force: true });
            },
        };
    };
}

test('FileHostedPairingStore passes full reusable runHostedStoreConformance suite (including real two-process redeem race and corrupt-file fail-closed)', async () => {
    const helperDir = await mkdtemp(join(tmpdir(), 'strudel-conformance-worker-'));
    const hostedIndexPath = join(process.cwd(), 'src', 'lib', 'studio', 'hosted', 'index.ts').replace(/\\/g, '/');
    const workerScriptPath = join(helperDir, 'redeem-worker.ts');

    const workerSource = `
import { FileHostedPairingStore, HostedPairingError, HostedPairingService } from '${hostedIndexPath}';

async function main() {
    const filePath = process.env.CONFORMANCE_STORE_PATH!;
    const code = process.env.CONFORMANCE_PAIR_CODE!;
    const now = Number(process.env.CONFORMANCE_NOW_MS!);
    const startAt = Number(process.env.CONFORMANCE_START_AT_MS!);

    const waitMs = startAt - Date.now();
    if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    const store = new FileHostedPairingStore({ filePath });
    const service = new HostedPairingService({ store, now: () => now });
    try {
        const result = await service.redeemPairing({ code });
        process.stdout.write(JSON.stringify({ ok: true, result }) + '\\n');
    } catch (error) {
        if (error instanceof HostedPairingError) {
            process.stdout.write(JSON.stringify({ ok: false, code: error.code, status: error.status }) + '\\n');
            return;
        }
        process.stdout.write(JSON.stringify({ ok: false, code: 'unexpected_error', status: 500 }) + '\\n');
    }
}

main().catch((err) => {
    process.stderr.write(String(err) + '\\n');
    process.exit(1);
});
`;

    try {
        await writeFile(workerScriptPath, workerSource, 'utf8');
        const factory = createFileStoreConformanceHarness(workerScriptPath);

        const report = await runHostedStoreConformance(factory, {
            requireTwoProcessRace: true,
            requireCorruptionCheck: true,
        });

        assert.equal(report.ok, true);
        assert.deepEqual(
            report.cases.map((entry) => entry.id),
            [...HOSTED_STORE_CONFORMANCE_CASES],
        );
        assert.equal(report.cases.find((c) => c.id === 'concurrent_redeem_single_winner')?.mode, 'two_processes');
        assert.equal(
            report.cases.find((c) => c.id === 'corrupt_storage_fails_closed')?.mode,
            'malformed_json_and_invalid_schema',
        );

        // Repeat the real two-process redeem race 3 additional times to verify lock consistency.
        for (let round = 0; round < 3; round += 1) {
            const harness = await factory();
            try {
                const now = 1_700_100_000_000 + round * 1000;
                const service = new HostedPairingService({ store: await harness.openStore(), now: () => now });
                const owner = await service.startPairing('https://studio.conformance.example', {
                    scopes: ['read'],
                    snapshot: {
                        revision: 3,
                        tracks: { drums: 's("bd")', bass: 'note("e2").s("triangle")', melody: '', voice: '', fx: '' },
                    },
                });
                const outcomes = await harness.raceTwoProcessRedeem!({ code: owner.code, now });
                assert.equal(outcomes.filter((item) => item.ok).length, 1);
                assert.equal(outcomes.filter((item) => !item.ok && item.code === 'invalid_pair_code').length, 1);
            } finally {
                await harness.cleanup?.();
            }
        }
    } finally {
        await rm(helperDir, { recursive: true, force: true });
    }
});

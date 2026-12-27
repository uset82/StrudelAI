/**
 * DJ4.22 CLI — verify a frozen round against the crate and the files actually on disk.
 *
 *   npx tsx tools/dj-crate/verify-round.ts \
 *     --crate bench/live-dj/crates/season1-cc0/crate.json \
 *     --frozen bench/live-dj/crates/season1-cc0/frozen/season1-r1.json [--purpose ranked]
 *
 * Exits 0 only when every frozen checksum, playlist entry, analysis field and observed asset
 * digest matches. Missing or changed assets are refusals, never silently repaired or substituted.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
    listCrateAssets,
    parseCrateManifest,
    verifyRankedSessionStart,
    type FrozenRoundManifest,
} from '../../src/lib/dj/crateManifest';

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
    const cratePath = arg('crate');
    const frozenPath = arg('frozen');
    const purpose = (arg('purpose') ?? 'ranked') as 'ranked' | 'rehearsal';
    if (!cratePath || !frozenPath) {
        console.error('Usage: verify-round.ts --crate <crate.json> --frozen <frozen.json> [--purpose ranked|rehearsal]');
        process.exitCode = 2;
        return;
    }
    const crate = parseCrateManifest(JSON.parse(await readFile(cratePath, 'utf8')));
    const frozen = JSON.parse(await readFile(frozenPath, 'utf8')) as FrozenRoundManifest;
    const observed: Record<string, { sha256: string; bytes: number; exists: boolean }> = {};
    for (const asset of listCrateAssets(crate)) {
        try {
            const bytes = await readFile(resolve(dirname(resolve(cratePath)), asset.file));
            observed[asset.file] = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength, exists: true };
        } catch {
            observed[asset.file] = { sha256: '', bytes: 0, exists: false };
        }
    }
    const result = verifyRankedSessionStart({ frozen, crate, observed, purpose });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 2;
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
});

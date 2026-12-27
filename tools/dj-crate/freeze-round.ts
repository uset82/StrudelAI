/**
 * DJ4.22 CLI — freeze an immutable round manifest from a crate and verify every asset on disk.
 *
 *   npx tsx tools/dj-crate/freeze-round.ts \
 *     --crate bench/live-dj/crates/season1-cc0/crate.json \
 *     --out bench/live-dj/crates/season1-cc0/frozen/season1-r1.json \
 *     --round r1-perfect-set --task championship-r1-perfect-set --playlist all
 *
 * Playlist options: `all`, `all-plus-first-reprise`, or a comma-separated list of trackIds.
 * Nothing is fetched or repaired: after writing, the manifest is re-verified against the files
 * that exist on disk, and the command exits non-zero if any digest disagrees.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
    freezeRoundManifest,
    listCrateAssets,
    parseCrateManifest,
    verifyRankedSessionStart,
    type CrateManifest,
    type FrozenRoundPlaylistInput,
} from '../../src/lib/dj/crateManifest';

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : undefined;
}

function observedAssets(root: string, crate: CrateManifest) {
    const observed: Record<string, { sha256: string; bytes: number; exists: boolean }> = {};
    for (const asset of listCrateAssets(crate)) {
        const path = resolve(root, asset.file);
        try {
            const bytes = asset.file.includes('\\') ? undefined : readFileSync(path);
            if (!bytes) continue;
            observed[asset.file] = {
                sha256: createHash('sha256').update(bytes).digest('hex'),
                bytes: bytes.byteLength,
                exists: true,
            };
        } catch {
            observed[asset.file] = { sha256: '', bytes: 0, exists: false };
        }
    }
    return observed;
}

async function main() {
    const cratePath = arg('crate');
    const outPath = arg('out');
    const roundId = arg('round');
    const taskId = arg('task');
    const playlistArg = arg('playlist') ?? 'all';
    const frozenAt = arg('frozen-at') ?? '2026-12-27T00:00:00.000Z';
    const purpose = (arg('purpose') ?? 'ranked') as 'ranked' | 'rehearsal';
    if (!cratePath || !outPath || !roundId || !taskId) {
        console.error('Usage: freeze-round.ts --crate <crate.json> --out <frozen.json> --round <roundId> --task <taskId> [--playlist all|all-plus-first-reprise|trk_a,trk_b] [--frozen-at ISO]');
        process.exitCode = 2;
        return;
    }
    const crate = parseCrateManifest(JSON.parse(await readFile(cratePath, 'utf8')));
    const ids = crate.tracks.map((track) => track.trackId);
    let entries: FrozenRoundPlaylistInput[];
    if (playlistArg === 'all') {
        entries = ids.map((trackId) => ({ trackId }));
    } else if (playlistArg === 'all-plus-first-reprise') {
        entries = ids.map((trackId, index) => ({ trackId, entryId: index === 0 ? 'opening' : `set-${index + 1}` }));
        entries.push({ trackId: ids[0], entryId: 'reprise-first' });
    } else {
        entries = playlistArg.split(',').map((trackId) => ({ trackId: trackId.trim() })).filter((entry) => entry.trackId.length > 0);
    }
    const frozen = freezeRoundManifest({ roundId, taskId, crate, playlist: entries, frozenAt, purpose });
    const root = dirname(resolve(cratePath));
    const observed = await observedAssets(root, crate);
    const verified = verifyRankedSessionStart({ frozen, crate, observed, purpose });
    if (!verified.ok) {
        console.error(JSON.stringify({ ok: false, code: verified.code, message: verified.message, issues: verified.issues }, null, 2));
        process.exitCode = 2;
        return;
    }
    await mkdir(dirname(resolve(outPath)), { recursive: true });
    await writeFile(resolve(outPath), `${JSON.stringify(frozen, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
        ok: true,
        out: outPath,
        crateId: crate.crateId,
        roundId: frozen.roundId,
        taskId: frozen.taskId,
        entries: frozen.playlist.length,
        assetsChecked: verified.assetsChecked,
        crateManifestSha256: frozen.crateManifestSha256,
        manifestSha256: frozen.manifestSha256,
    }, null, 2));
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
});

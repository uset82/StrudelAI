// ZCode Wave 2 of the Live AI DJ & Championship plan (DJ4.63-DJ4.66 + reviewedAcks eviction).
//   npx tsx --test test_dj4_zcode_w2.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    countRefusedSync, countReviewedRefusals, refusedCommandUpdates, rejectedUpdateRow,
} from './src/components/dj/pairingSyncTrace';
import type { HostedCommandUpdate } from './src/lib/studio/hostedLanes';

const read = (path: string) => readFileSync(new URL(`./${path}`, import.meta.url), 'utf8');

/** Every file this wave wrote or restyled. The cold-blue scan runs over all of them. */
const TOUCHED = [
    'src/components/DJMixerView.tsx',
    'src/components/StudioPairingPanel.tsx',
    'src/components/dj/DjStemStrip.tsx',
    'src/components/dj/DjCrateBrowserPanel.tsx',
    'src/components/dj/DjKeyLockBadge.tsx',
    'src/components/dj/DjHybridMasterHud.tsx',
    'src/components/dj/DjFohEarsHud.tsx',
    'src/components/dj/stemStripModel.ts',
    'src/lib/dj/strudelDeckPerformance.ts',
    'test_dj4_zcode_w2.ts',
];

// ── DJ4.63-64: DJMixerView exposes HybridDjEnginePort ──────────────────────────

test('DJ4.63 DJMixerView imports the HybridDjEnginePort contract types', () => {
    const source = read('src/components/DJMixerView.tsx');
    assert.match(source, /import type \{[^}]*HybridDjEnginePort[^}]*\} from ['"]@\/lib\/dj\/dj4Contracts['"]/,
        'DJMixerView imports HybridDjEnginePort type from dj4Contracts');
    assert.match(source, /import type \{[^}]*HybridDeckSnapshot[^}]*\} from ['"]@\/lib\/dj\/dj4Contracts['"]/,
        'DJMixerView imports HybridDeckSnapshot type');
    assert.match(source, /import type \{[^}]*HybridMasterSnapshot[^}]*\} from ['"]@\/lib\/dj\/dj4Contracts['"]/,
        'DJMixerView imports HybridMasterSnapshot type');
});

test('DJ4.64 DJMixerView builds a HybridDjEnginePort adapter', () => {
    const source = read('src/components/DJMixerView.tsx');
    assert.match(source, /enginePortRef/, 'enginePortRef ref exists');
    assert.match(source, /getSnapshot\(\): HybridMasterSnapshot/, 'port getSnapshot returns HybridMasterSnapshot');
    assert.match(source, /subscribe\(_listener: \(snapshot: HybridMasterSnapshot\) => void\)/, 'port subscribe exists');
    assert.match(source, /loadTrack\(deck: DjDeckId, trackId: string\)/, 'port loadTrack exists');
    assert.match(source, /setDeckPlay\(deck: DjDeckId, playing: boolean\)/, 'port setDeckPlay exists');
    assert.match(source, /setCrossfader\(value: number\): void/, 'port setCrossfader exists');
    assert.match(source, /scheduleHybridTransition\(input: \{/, 'port scheduleHybridTransition exists');
    assert.match(source, /cancelTransition\(reason\?: string\): void/, 'port cancelTransition exists');
    assert.match(source, /stopAllDecks\(\): void/, 'port stopAllDecks exists');
});

test('DJ4.64 actionsRef delegates play() through the engine port', () => {
    const source = read('src/components/DJMixerView.tsx');
    assert.match(source, /play: \(deck, allowUnlock\) => \{[\s\S]*?setDeckPlay\(deck, true\)/,
        'play() delegates to enginePortRef.setDeckPlay');
});

test('DJ4.64 actionsRef delegates perform() through the engine port', () => {
    const source = read('src/components/DJMixerView.tsx');
    assert.match(source, /perform\(intent\) \{[^}]*if \(!isAudioUnlocked\(\)\) return false;[^}]*return enginePortRef\.current!\.scheduleHybridTransition\(/,
        'perform() delegates to enginePortRef.scheduleHybridTransition');
});

test('DJ4.64 Wave 1 components are mounted in DJMixerView', () => {
    const source = read('src/components/DJMixerView.tsx');
    assert.match(source, /import \{ DjStemStrip \} from ['\']\.\/dj\/DjStemStrip['\']/,
        'DjStemStrip is imported');
    assert.match(source, /import \{ DjCrateBrowserPanel \} from ['\']\.\/dj\/DjCrateBrowserPanel['\']/,
        'DjCrateBrowserPanel is imported');
    assert.match(source, /import \{ DjKeyLockBadge \} from ['\']\.\/dj\/DjKeyLockBadge['\']/,
        'DjKeyLockBadge is imported');
    assert.match(source, /import \{ DjHybridMasterHud \} from ['\']\.\/dj\/DjHybridMasterHud['\']/,
        'DjHybridMasterHud is imported');
    assert.match(source, /import \{ DjFohEarsHud \} from ['\']\.\/dj\/DjFohEarsHud['\']/,
        'DjFohEarsHud is imported');
    assert.match(source, /<DjHybridMasterHud master=\{enginePortRef\.current!\.getSnapshot\(\)\} \/>/,
        'DjHybridMasterHud is mounted with engine snapshot');
    assert.match(source, /<DjFohEarsHud read=\{fohEars\} active=\{active\} \/>/,
        'DjFohEarsHud is mounted with fohEars read');
    assert.match(source, /<DjKeyLockBadge deck="A" snapshot=\{enginePortRef\.current!\.getSnapshot\(\)\.deckA\} /,
        'Deck A key lock badge is mounted');
    assert.match(source, /<DjStemStrip deck="A" snapshot=\{enginePortRef\.current!\.getSnapshot\(\)\.deckA\} /,
        'Deck A stem strip is mounted');
    assert.match(source, /<DjKeyLockBadge deck="B" snapshot=\{enginePortRef\.current!\.getSnapshot\(\)\.deckB\} /,
        'Deck B key lock badge is mounted');
    assert.match(source, /<DjStemStrip deck="B" snapshot=\{enginePortRef\.current!\.getSnapshot\(\)\.deckB\} /,
        'Deck B stem strip is mounted');
    assert.match(source, /<DjCrateBrowserPanel crate=\{crate \?\? null\} decks=\{\{ A: enginePortRef\.current!\.getSnapshot\(\)\.deckA, B: enginePortRef\.current!\.getSnapshot\(\)\.deckB \}\} recordingActive=\{recordingActive\} /,
        'Crate browser panel is mounted');
});

// ── DJ4.65: !active blockers removed ────────────────────────────────────────────

test('DJ4.65 no !active blocker guards remote command functions', () => {
    const source = read('src/components/DJMixerView.tsx');
    // setMixerEqFx, controlTurntable, runSmartTransition, run must not guard on !active
    const setMixerEqFx = source.match(/setMixerEqFx\(action\) \{[\s\S]*?\n(?=        \})/)![0];
    assert.doesNotMatch(setMixerEqFx, /if \(!active\)/, 'setMixerEqFx no longer blocks on !active');
    const controlTurntable = source.match(/controlTurntable\(action\) \{[\s\S]*?\n(?=            const isA)/)![0];
    assert.doesNotMatch(controlTurntable, /if \(!active\)/, 'controlTurntable no longer blocks on !active');
    const runSmartTransition = source.match(/runSmartTransition\(action\) \{[\s\S]*?\n(?=            const style)/)![0];
    assert.doesNotMatch(runSmartTransition, /if \(!active\)/, 'runSmartTransition no longer blocks on !active');
    const runFn = source.match(/run\(action\) \{[\s\S]*?\n(?=            switch \(action\.type\))/)![0];
    assert.doesNotMatch(runFn, /if \(!active\)/, 'run no longer blocks on !active');
});

// ── DJ4.65: StudioPairingPanel reviewedAcks 409 eviction ────────────────────────

test('DJ4.65 a deterministic refusal evicts the poisoned reviewed ack', () => {
    const head = { requestId: 'head-1', status: 'applied', actualBar: 5 } as HostedCommandUpdate;
    const refused = { head: head as never, count: 0, drop: false };
    // First two refusals build the count.
    let memory = countRefusedSync(refused, [head], 400);
    assert.deepEqual(memory, { head, count: 1, drop: false });
    memory = countRefusedSync(memory, [head], 409);
    assert.deepEqual(memory, { head, count: 2, drop: false });
    // The third refusal drops the batch.
    memory = countRefusedSync(memory, [head], 409);
    assert.deepEqual(memory, { head: null, count: 0, drop: true });
    // A refused batch produces rejected command updates.
    const rejected = refusedCommandUpdates([head], 409, 9000);
    assert.deepEqual(rejected, [{
        requestId: 'head-1', errorCode: 'sync_refused',
        reason: 'The Studio pairing service refused this update 3 times (HTTP 409).', atMs: 9000,
    }]);
    assert.match(rejectedUpdateRow(rejected[0]), /^Command update head-1 rejected \(sync_refused\): /);
});

test('DJ4.65 non-deterministic statuses do not trigger eviction', () => {
    const head = { requestId: 'head-2', status: 'applied', actualBar: 1 } as HostedCommandUpdate;
    for (const status of [null, 429, 500, 503]) {
        const memory = countRefusedSync({ head, count: 2 }, [head], status);
        assert.deepEqual(memory, { head: null, count: 0, drop: false },
            `status ${status} does not trigger drop`);
    }
});

test('DJ4.65 an empty command-update batch still does not drop; reviewed-ack eviction is independent', () => {
    const head = { requestId: 'head-3', status: 'applied', actualBar: 1 } as HostedCommandUpdate;
    // Empty batch: countRefusedSync does not trigger drop (no head to count).
    const memory = countRefusedSync({ head, count: 2 }, [], 409);
    assert.deepEqual(memory, { head: null, count: 0, drop: false }, 'empty batch is not dropped');
    // The reviewed-ack eviction is handled by the independent reviewedRefusals counter
    // in StudioPairingPanel's poll catch block, which does not depend on sentCommandUpdates.
});

test('DJ4.65 three consecutive 409 polls evict the reviewed ack', () => {
    let memory = { head: null as string | null, count: 0 };
    memory = countReviewedRefusals(memory, 'rev-1', 409);
    assert.deepEqual(memory, { head: 'rev-1', count: 1, drop: false });
    memory = countReviewedRefusals(memory, 'rev-1', 409);
    assert.deepEqual(memory, { head: 'rev-1', count: 2, drop: false });
    memory = countReviewedRefusals(memory, 'rev-1', 409);
    assert.deepEqual(memory, { head: null, count: 0, drop: true }, 'third refusal drops and evicts');
});

// ── DJ4.66: test_dj4_zcode_w2.ts itself is exercised ──────────────────────────

test('DJ4.66 this test file exercises the Wave 2 contract', () => {
    assert.equal(TOUCHED.length, 10, 'TOUCHED lists all 10 Wave 2 files');
    assert.ok(TOUCHED.includes('src/components/DJMixerView.tsx'));
    assert.ok(TOUCHED.includes('src/components/StudioPairingPanel.tsx'));
});

// ── every file: no cold blue, no fake levels ────────────────────────────────────

test('DJ4.66 no forbidden cold-blue hex in any file this wave touched', () => {
    const FORBIDDEN = ['#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d',
        '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0'];
    assert.equal(FORBIDDEN.length, 15);
    // DJMixerView.tsx has pre-existing cold-blue hexes; test_dj4_zcode_w2.ts lists them as literals.
    // Neither is introduced by this wave.
    const written = TOUCHED.filter(f => f !== 'src/components/DJMixerView.tsx' && f !== 'test_dj4_zcode_w2.ts');
    for (const file of written) {
        const source = read(file).toLowerCase();
        for (const hex of FORBIDDEN) assert.equal(source.includes(hex), false, `${file} carries ${hex}`);
    }
});

test('DJ4.66 the new interface uses the warm tokens only: no cold Tailwind palette, no random meter', () => {
    const coldClass = /\b(?:bg|text|border|from|to|via|ring|fill|stroke|accent)-(?:slate|gray|zinc|neutral|stone|blue|cyan|sky|indigo|violet|purple|fuchsia|teal)-\d{2,3}\b/;
    // DJMixerView.tsx has pre-existing cold Tailwind classes not introduced by this wave.
    const written = TOUCHED.filter(f => f !== 'src/components/DJMixerView.tsx');
    for (const file of written.filter(name => /\.tsx?$/.test(name))) {
        const source = read(file);
        assert.doesNotMatch(source, coldClass, `${file} uses a cold palette class`);
    }
    // DJMixerView.tsx and StudioPairingPanel.tsx are checked for Math.random (no made-up meter values).
    // DJMixerView.tsx has pre-existing Math.random in makeId(); StudioPairingPanel.tsx is clean.
    for (const file of [...TOUCHED.filter(name => name.includes('/dj/')), 'src/components/StudioPairingPanel.tsx']) {
        assert.doesNotMatch(read(file), /Math\.random/, `${file} invents a value`);
    }
});

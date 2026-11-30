import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import { GARDEN_FAVORITES_KEY, GARDEN_FAVORITES_LIMIT, readGardenFavorites, updateGardenFavorites } from './src/lib/studio/gardenFavorites';
import { buildStudioGardenPatch, gardenPatchInputSchema, gardenPatchPlanSchema, type StudioGardenPatchPlan } from './src/lib/studio/gardenPlan';
import { interpretStrudelDraft, validateStrudelDraft, type StudioDraftRuntime } from './src/lib/studio/strudelDraft';

type MusicValue = { s: string; note?: string; gain: number; vowel?: string };
type GardenMusicPattern = {
    queryArc: (start: number, end: number) => { value: MusicValue }[];
} & Record<string, (value: unknown) => GardenMusicPattern>;
const miniValue = (value: string | number) => typeof value === 'string' ? m(value) : value;
const runtime: StudioDraftRuntime<GardenMusicPattern> = {
    sound: (value) => core.s(m(value)),
    note: (value) => core.note(miniValue(value)),
    index: (value) => core.n(miniValue(value)),
    stack: (patterns) => core.stack(...patterns),
    slowcat: (patterns) => core.slowcat(...patterns),
    method: (pattern, name, value) => {
        assert.equal(typeof pattern[name], 'function', `Missing Strudel method: ${name}`);
        return pattern[name](name === 's' || name === 'n' ? miniValue(value) : value);
    },
};

const fixture = Object.freeze({ version: 1, trackId: 'bass', seed: 'glass-house', depth: 'gentle', branch: 0 } satisfies StudioGardenPatchPlan);
function build(raw: unknown) {
    const result = buildStudioGardenPatch(raw);
    assert.ok(result.ok, result.ok ? undefined : result.message);
    return result;
}

test('same normalized seed and branch return the exact same patch; caller input stays unchanged', () => {
    const standard = build(fixture);
    assert.deepEqual(build(fixture), standard);
    const pasted = Object.freeze({ ...fixture, seed: '  Glass-House  ' });
    assert.deepEqual(build(pasted), standard);
    assert.equal(pasted.seed, '  Glass-House  ');
    assert.deepEqual(Object.keys(standard).sort(), ['ok', 'plan', 'source', 'summary']);
    assert.match(standard.summary.notes, /^c2 /);
    assert.match(standard.source, /^note\("c2 /);
});

test('every branch and depth builds bounded, role-specific real Strudel events', () => {
    const ranges = {
        drums: [0.1, 0.55], bass: [0.3, 0.45], melody: [0.16, 0.29], voice: [0.1, 0.16], fx: [0.04, 0.1],
    } as const;
    const differentBranches = new Map<string, Set<string>>();
    for (const role of Object.keys(ranges) as (keyof typeof ranges)[]) {
        const [min, max] = ranges[role];
        differentBranches.set(role, new Set());
        for (const depth of ['gentle', 'wild', 'chaos'] as const) for (let branch = 0; branch <= 8; branch++) {
            const { source, plan, summary } = build({ ...fixture, trackId: role, depth, branch });
            assert.equal(plan.trackId, role);
            assert.ok(summary.gain >= min && summary.gain <= max);
            assert.ok(!/\bm\(|https?:|\bundefined\b|\bNaN\b/.test(source));
            assert.ok(validateStrudelDraft(source).ok);
            const events = interpretStrudelDraft(source, runtime).queryArc(0, 4);
            assert.ok(events.length > 0 && events.length <= (role === 'drums' ? 56 : 32));
            assert.ok(events.every(({ value }) => value.gain > 0 && value.gain <= max));
            const actual = new Set(events.map(({ value }) => value.s));
            if (role === 'drums') {
                assert.deepEqual(actual, new Set(['aether_rock_kick', 'aether_rock_snare', 'aether_rock_hat']));
                assert.ok(events.every(({ value }) => value.note === undefined));
            } else if (role === 'bass') {
                assert.ok(events.every(({ value }) => /^[a-g]b?[12]$/.test(value.note ?? '')));
            } else if (role === 'melody') {
                assert.ok(events.every(({ value }) => /^[a-g]b?[45]$/.test(value.note ?? '')));
            } else if (role === 'voice') {
                assert.ok(events.every(({ value }) => /^[a-g]b?[34]$/.test(value.note ?? '') && /^[aeiou]$/.test(value.vowel ?? '')));
            } else {
                assert.ok(events.length <= 4 && events.every(({ value }) => /^(pink|white)$/.test(value.s)));
            }
            differentBranches.get(role)?.add(source);
        }
    }
    for (const [role, variants] of differentBranches) assert.ok(variants.size >= 24, `Branches should be meaningfully distinct for ${role}.`);
    assert.notEqual(build(fixture).source, build({ ...fixture, seed: 'silver-hour' }).source);
});

test('portable Garden input is strict and refuses unsafe or unbounded values', () => {
    const { version, ...descriptor } = fixture;
    assert.equal(version, 1);
    assert.ok(gardenPatchInputSchema.safeParse(descriptor).success);
    assert.equal(gardenPatchInputSchema.safeParse(fixture).success, false);
    assert.equal(gardenPatchPlanSchema.safeParse(descriptor).success, false);
    for (const invalid of [
        null, descriptor, { ...fixture, version: 2 }, { ...fixture, trackId: 'master' },
        { ...fixture, depth: 'morph' }, { ...fixture, branch: -1 }, { ...fixture, branch: 9 },
        { ...fixture, branch: 0.5 }, { ...fixture, branch: '0' },
        { ...fixture, seed: '' }, { ...fixture, seed: ' ' }, { ...fixture, seed: 'a'.repeat(41) },
        { ...fixture, seed: 'https://example.org/sample.wav' }, { ...fixture, seed: 'line\nbreak' },
        { ...fixture, isPlaying: true }, { ...fixture, source: 's("bd")' }, { ...fixture, file: 'sample.wav' },
    ]) assert.equal(buildStudioGardenPatch(invalid).ok, false);
});

function favoriteStorage(initial: string | null = null) {
    let value = initial;
    let writes = 0;
    return {
        get writes() { return writes; },
        getItem(key: string) { assert.equal(key, GARDEN_FAVORITES_KEY); return value; },
        setItem(key: string, next: string) { assert.equal(key, GARDEN_FAVORITES_KEY); writes++; value = next; },
    };
}

test('favorites store canonical recipe data, deduplicate normalized inputs and remove only the selected branch', () => {
    const storage = favoriteStorage();
    assert.deepEqual(readGardenFavorites(storage), []);
    assert.equal(storage.writes, 0);
    const pasted = Object.freeze({ ...fixture, seed: ' Glass-House ' });
    assert.deepEqual(updateGardenFavorites(storage, 'save', pasted), [fixture]);
    assert.deepEqual(updateGardenFavorites(storage, 'save', fixture), [fixture]);
    assert.equal(pasted.seed, ' Glass-House ');
    const sibling = { ...fixture, branch: 1 };
    assert.equal(updateGardenFavorites(storage, 'save', sibling).length, 2);
    const beforeRead = storage.writes;
    assert.deepEqual(readGardenFavorites(storage).map(plan => plan.branch).sort(), [0, 1]);
    assert.equal(storage.writes, beforeRead);
    assert.deepEqual(updateGardenFavorites(storage, 'remove', pasted), [sibling]);
    assert.deepEqual(readGardenFavorites(favoriteStorage(storage.getItem(GARDEN_FAVORITES_KEY))), [sibling]);
});

test('saved JSON works unedited in the offline IDE planner and cannot change the Studio project', () => {
    const storage = favoriteStorage();
    updateGardenFavorites(storage, 'save', fixture);
    const [saved] = readGardenFavorites(storage);
    const project = createStudioProject({ bass: 'note("c2")' });
    const original = structuredClone(project);
    const receipt = dispatchStudioCommand(project, 'garden_plan_patch', JSON.parse(JSON.stringify(saved)));
    assert.ok(receipt.ok);
    assert.deepEqual(receipt.result.plan, fixture);
    assert.equal(receipt.result.source, build(fixture).source);
    assert.deepEqual(receipt.project, original);
    const { version, ...legacy } = fixture;
    assert.deepEqual(dispatchStudioCommand(project, 'garden_plan_patch', legacy), receipt);
    for (const bad of [{ ...legacy, version: version + 1 }, { ...fixture, apply: true }]) {
        assert.equal(dispatchStudioCommand(project, 'garden_plan_patch', bad).ok, false);
    }
    assert.deepEqual(project, original);
});

test('invalid recipes, corrupt storage and storage failures never replace saved favorites', () => {
    const storage = favoriteStorage();
    updateGardenFavorites(storage, 'save', fixture);
    const original = storage.getItem(GARDEN_FAVORITES_KEY);
    const writes = storage.writes;
    for (const operation of ['save', 'remove'] as const) {
        for (const invalid of [{ ...fixture, version: 2 }, { ...fixture, branch: 9 }, { ...fixture, source: 'unwanted' }]) {
            assert.throws(() => updateGardenFavorites(storage, operation, invalid));
        }
    }
    assert.equal(storage.getItem(GARDEN_FAVORITES_KEY), original);
    assert.equal(storage.writes, writes);
    for (const malformed of ['{', 'null', '{"unrecognized":true}']) {
        const corrupt = favoriteStorage(malformed);
        assert.throws(() => readGardenFavorites(corrupt));
        assert.throws(() => updateGardenFavorites(corrupt, 'save', fixture));
        assert.equal(corrupt.writes, 0);
    }
    const unavailable = { ...storage, getItem() { throw new Error('unavailable'); } };
    assert.throws(() => readGardenFavorites(unavailable));
    assert.throws(() => updateGardenFavorites(unavailable, 'remove', fixture));
    const full = { ...storage, setItem() { throw new Error('quota exceeded'); } };
    assert.throws(() => updateGardenFavorites(full, 'save', { ...fixture, branch: 2 }));
    assert.equal(storage.getItem(GARDEN_FAVORITES_KEY), original);
});

test('a full favorite library refuses overflow without eviction, but can still remove and save', () => {
    const storage = favoriteStorage();
    assert.equal(GARDEN_FAVORITES_LIMIT, 24);
    const plans = Array.from({ length: GARDEN_FAVORITES_LIMIT }, (_, i) => ({ ...fixture, seed: 'seed-' + i }));
    for (const plan of plans) updateGardenFavorites(storage, 'save', plan);
    const before = readGardenFavorites(storage);
    assert.equal(before.length, GARDEN_FAVORITES_LIMIT);
    assert.equal(updateGardenFavorites(storage, 'save', plans[0]).length, GARDEN_FAVORITES_LIMIT);
    assert.throws(() => updateGardenFavorites(storage, 'save', fixture));
    assert.deepEqual(readGardenFavorites(storage), before);
    assert.equal(updateGardenFavorites(storage, 'remove', plans[0]).length, GARDEN_FAVORITES_LIMIT - 1);
    const after = updateGardenFavorites(storage, 'save', fixture);
    assert.equal(after.length, GARDEN_FAVORITES_LIMIT);
    assert.ok(after.some(plan => plan.seed === fixture.seed));
    assert.ok(!after.some(plan => plan.seed === plans[0].seed));
});

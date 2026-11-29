import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '@strudel/core';
import { m } from '@strudel/mini';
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

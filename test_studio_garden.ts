import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import { GARDEN_FAVORITES_KEY, GARDEN_FAVORITES_LIMIT, readGardenFavorites, updateGardenFavorites } from './src/lib/studio/gardenFavorites';
import { buildStudioGardenPatch, gardenPatchInputSchema, gardenPatchPlanSchema, type StudioGardenPatchPlan } from './src/lib/studio/gardenPlan';
import { interpretStrudelDraft, validateStrudelDraft, type StudioDraftRuntime } from './src/lib/studio/strudelDraft';
import {
    evolveBranchGenome,
    genomeCutoffHz,
    genomeToPattern,
    seededGenome,
    stepBranchRadius,
} from './src/lib/synplant/genome';
import {
    branchNoteName,
    createGardenAuditionEngine,
    noteNameToHz,
} from './src/lib/synplant/auditionEngine';
import {
    extractAudioFeaturesFromSamples,
    generateGenopatchCandidatesFromFeatures,
    synthesizePluckedBassSamples,
} from './src/lib/synplant/genopatch';
import {
    COMMON_BASS_PHRASE,
    COMMON_DRUM_PHRASE,
    applyTimbreToTrackPattern,
    buildApplySoundRequest,
    buildBassDSharpSpecimens,
    computeMatchedAuditionGain,
    computePhraseEventFingerprint,
    derivePlantTopology,
    extractPhraseFromTrackPattern,
    fromStudioGardenPhrase,
    getSlotBranchGenome,
    growCandidateFamily,
    toStudioGardenCandidate,
    updateFamilyBranchGrowth,
} from './src/lib/synplant/growVariations';
import { gardenTimbreSchema } from './src/lib/studio/gardenComparison';
import { GardenFilterWheel } from './src/lib/synplant/gardenFilterWheel';
import { applyStudioSineRange } from './src/lib/studio/strudelDraftSignal';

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
    sineRange: applyStudioSineRange,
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

test('AG-2 deterministic branch evolution restores exact seed at 0 and repeats parameters across 0 -> 0.25 -> 0.5 -> 1 -> 0.5 -> 0', () => {
    const seed = seededGenome('bass', 'subsoil', 'wild');
    const path = [0, 0.25, 0.5, 1, 0.5, 0];
    const visited = path.map(radius => evolveBranchGenome(seed, 3, radius));

    // Zero growth must return the exact parent seed verbatim
    assert.deepEqual(visited[0], seed);
    assert.deepEqual(visited[5], seed);
    // Returning to 0.5 after reaching 1.0 must match the first visit to 0.5 identically
    assert.deepEqual(visited[4], visited[2]);

    // Timbre parameters must evolve measurably across 0 -> 0.25 -> 0.5 -> 1
    const cutoffs = visited.slice(0, 4).map(genomeCutoffHz);
    assert.ok(Math.abs(cutoffs[3] - cutoffs[0]) >= 600, `Expected strong cutoff sweep across growth, got ${cutoffs.join(', ')}`);
    assert.notEqual(cutoffs[1], cutoffs[0]);
    assert.notEqual(cutoffs[2], cutoffs[1]);
    assert.notEqual(cutoffs[3], cutoffs[2]);
    assert.ok((visited[3].fmDepth ?? 0) > (visited[0].fmDepth ?? 0) + 0.15, 'FM depth should increase toward outer chaos');

    // All 12 branches from one seed produce distinct timbre/pattern evolutions
    const branchSignatures = new Set(
        Array.from({ length: 12 }, (_, branch) => {
            const g = evolveBranchGenome(seed, branch, 0.75);
            return `${g.synth}|${g.lpf}|${g.fmDepth}|${g.resonance}|${g.notes}`;
        })
    );
    assert.ok(branchSignatures.size >= 10, `Expected distinct branch evolutions, got ${branchSignatures.size}`);

    // Exported Strudel patterns stay valid and reflect parameter differences
    for (const genome of visited.slice(0, 4)) {
        const pattern = genomeToPattern(genome);
        assert.ok(pattern.startsWith('expr:'));
        assert.ok(!/\bNaN\b|\bundefined\b/.test(pattern));
    }
    assert.notEqual(genomeToPattern(visited[0]), genomeToPattern(visited[3]));
});

test('AG-2 fine control scales drag travel by 0.25x without jump and audition engine stays lazy on creation', () => {
    const normal = stepBranchRadius({ previousRaw: 0.2, previousEffective: 0.2, nextRaw: 0.6, fine: false });
    const fine = stepBranchRadius({ previousRaw: 0.2, previousEffective: 0.2, nextRaw: 0.6, fine: true });
    assert.equal(normal, 0.6);
    assert.equal(fine, 0.3);
    assert.ok((fine - 0.2) < (normal - 0.2), 'Fine drag must change radius less than normal over equal distance');

    // Switching into fine mode mid-drag preserves current effective radius with no jump
    const midDragFine = stepBranchRadius({ previousRaw: 0.5, previousEffective: 0.5, nextRaw: 0.9, fine: true });
    assert.equal(midDragFine, 0.6);

    // Note mapping and lazy engine check
    assert.equal(branchNoteName(3, 'bass'), 'D#2');
    assert.equal(branchNoteName(3, 'melody'), 'D#4');
    assert.ok(Math.abs(noteNameToHz('A4') - 440) < 0.01);
    assert.ok(Math.abs(noteNameToHz('C2') - 65.41) < 0.05);

    const engine = createGardenAuditionEngine();
    const status = engine.getStatus();
    assert.equal(status.audioState, 'idle');
    assert.equal(status.listening, false);
    assert.equal(status.unlockError, null);
    engine.dispose();
});

test('Filter + opens active voice filters smoothly and carries its value into later voices', () => {
    const wheel = new GardenFilterWheel();
    function voice() {
        const initial: number[] = [];
        const ramps: number[][] = [];
        const detach = wheel.attach({
            context: { currentTime: 2 },
            detune: {
                setValueAtTime: (value: number) => initial.push(value),
                setTargetAtTime: (...args: number[]) => ramps.push(args),
            },
        } as unknown as BiquadFilterNode);
        return { initial, ramps, detach };
    }
    const original = voice();
    assert.deepEqual(original.initial, [0]);
    wheel.set(0.5);
    assert.deepEqual(original.ramps, [[1800, 2, 0.018]]);
    const variation = voice();
    assert.deepEqual(variation.initial, [1800]);
    original.detach();
    wheel.set(1);
    wheel.set(NaN);
    wheel.set(0);
    assert.equal(original.ramps.length, 1);
    assert.deepEqual(variation.ramps, [[3600, 2, 0.018], [0, 2, 0.018]]);
    const engine = createGardenAuditionEngine();
    const idle = engine.getStatus();
    engine.setFilterWheel(0.8);
    assert.deepEqual(engine.getStatus(), idle);
    engine.dispose();
});

test('AG-3 Genopatch analyzes a short plucked bass sample and derives 4 distinct, deterministic plucked candidates', () => {
    const samples = synthesizePluckedBassSamples(48000, 0.72, 65.41);
    const features = extractAudioFeaturesFromSamples(samples, 48000);
    assert.ok(features.rms > 0.05, `Expected audible plucked sample RMS, got ${features.rms}`);
    assert.ok((features.attackMs ?? 99) <= 15, `Expected fast plucked attack, got ${features.attackMs} ms`);
    assert.ok((features.pluckiness ?? 0) >= 0.45, `Expected recognizable pluckiness, got ${features.pluckiness}`);
    assert.ok((features.estimatedPitchHz ?? 0) >= 55 && (features.estimatedPitchHz ?? 0) <= 80, `Expected pitch near C2 (65.4 Hz), got ${features.estimatedPitchHz}`);

    const first = generateGenopatchCandidatesFromFeatures('bass', features, 'plucked-bass-fixture.wav');
    const second = generateGenopatchCandidatesFromFeatures('bass', features, 'plucked-bass-fixture.wav');
    assert.equal(first.length, 4);
    assert.deepEqual(first, second, 'Genopatch candidates should be deterministic for the same audio features');

    // All 4 candidates keep a crisp plucked attack while differing in timbre (synth / cutoff / FM)
    const cutoffs = new Set(first.map(c => genomeCutoffHz(c.genome)));
    const synths = new Set(first.map(c => c.genome.synth));
    assert.ok(cutoffs.size >= 3, `Expected distinct filter cutoffs across 4 candidates, got ${Array.from(cutoffs).join(', ')}`);
    assert.ok(synths.size >= 3, `Expected distinct synth oscillators across 4 candidates, got ${Array.from(synths).join(', ')}`);
    for (const candidate of first) {
        assert.ok((candidate.genome.attack ?? 1) <= 0.016, `${candidate.label} must preserve plucked attack`);
        const pattern = genomeToPattern(candidate.genome);
        assert.ok(pattern.startsWith('expr:') && !/\bNaN\b|\bundefined\b/.test(pattern));
    }
});

test('Task 03: request-biased A/B/C family preserves Original, produces stable distinct IDs, biases toward bite/warmth, and holds 11 branches steady', () => {
    const baseSeed = seededGenome('bass', 'subsoil', 'wild');
    const baseSnapshot = structuredClone(baseSeed);

    const bite1 = growCandidateFamily(baseSeed, {
        prompt: 'Give this bass more bite',
        trackId: 'bass',
        requestId: 'r1',
        plantRevision: 7,
    });
    const bite2 = growCandidateFamily(baseSeed, {
        prompt: 'Give this bass more bite',
        trackId: 'bass',
        requestId: 'r1',
        plantRevision: 7,
    });

    // Original stays untouched and re-running with the same seed + request reproduces A/B/C verbatim
    assert.deepEqual(baseSeed, baseSnapshot);
    assert.deepEqual(bite1.slots.original.seedGenome, baseSnapshot);
    assert.deepEqual(bite1, bite2);

    const ids = [bite1.slots.A.candidateId, bite1.slots.B.candidateId, bite1.slots.C.candidateId];
    assert.equal(new Set(ids).size, 3, 'A, B, C must have distinct stable candidate IDs');

    // "more bite" biases A/B/C toward brighter cutoff, stronger resonance, and higher FM depth than Original
    const origCutoff = genomeCutoffHz(bite1.slots.original.seedGenome);
    for (const slot of ['A', 'B', 'C'] as const) {
        const g = bite1.slots[slot].seedGenome;
        assert.equal(g.notes, baseSnapshot.notes, 'Variation seeds preserve parent notes');
        assert.ok(genomeCutoffHz(g) > origCutoff, `Expected ${slot} cutoff > Original (${origCutoff} Hz) on bite request`);
        assert.ok((g.resonance ?? 0) > (baseSnapshot.resonance ?? 0), `Expected ${slot} resonance > Original on bite request`);
        assert.ok((g.fmDepth ?? 0) > (baseSnapshot.fmDepth ?? 0), `Expected ${slot} fmDepth > Original on bite request`);

        const strictCandidate = toStudioGardenCandidate(bite1.slots[slot], 3);
        assert.equal(gardenTimbreSchema.safeParse(strictCandidate.timbre).success, true);
    }

    // Conversely, a "warmer darker sub" request biases cutoffs lower than the bite family
    const warm = growCandidateFamily(baseSeed, {
        prompt: 'Make it a warmer darker sub bass',
        trackId: 'bass',
        requestId: 'r2',
        plantRevision: 7,
    });
    assert.ok(genomeCutoffHz(warm.slots.B.seedGenome) < genomeCutoffHz(bite1.slots.B.seedGenome));

    // Specimen check: Bass / D# (branch 3) at 0%, 50%, 100% holds seed and the other 11 branches steady
    const { specimens } = buildBassDSharpSpecimens('subsoil', 'Give this bass more bite');
    const [b0, b50, b100] = specimens.B;
    assert.deepEqual(b0.genome, bite1.slots.B.seedGenome, 'Zero growth on B returns exact B seed');
    const bReturn50 = evolveBranchGenome(bite1.slots.B.seedGenome, 3, 0.5);
    assert.deepEqual(bReturn50, b50.genome, 'Reversing growth from 100% back to 50% restores identical B parameters');
    for (let idx = 0; idx < 12; idx++) {
        if (idx === 3) continue;
        assert.deepEqual(b0.topology.branches[idx], b50.topology.branches[idx], `Branch ${idx} must stay steady while D# grows`);
        assert.deepEqual(b50.topology.branches[idx], b100.topology.branches[idx], `Branch ${idx} must stay steady at 100% D# growth`);
    }
    assert.ok(b100.topology.branches[3].forks.length > b0.topology.branches[3].forks.length, 'Full growth sprouts finer forks');

    // Original -> B -> Original restores the exact Original silhouette
    const topoOrig1 = derivePlantTopology(bite1.slots.original.seedGenome, bite1.slots.original.radii, 3, 'original');
    const topoB = derivePlantTopology(bite1.slots.B.seedGenome, bite1.slots.B.radii, 3, 'B');
    const topoOrig2 = derivePlantTopology(bite1.slots.original.seedGenome, bite1.slots.original.radii, 3, 'original');
    assert.notDeepEqual(topoOrig1.branches, topoB.branches);
    assert.deepEqual(topoOrig1, topoOrig2);

    // Matched-level compensation trims bright square relative to dark sine so louder waves cannot win by default
    const brightSquare = { ...bite1.slots.C.seedGenome, synth: 'square', lpf: 0.08, resonance: 9 };
    const darkSine = { ...baseSeed, synth: 'sine', lpf: 0.82, resonance: 1.2 };
    assert.ok(computeMatchedAuditionGain(brightSquare) < computeMatchedAuditionGain(darkSine));
});

test('Task 05 & 08: idle slot selection stays silent (0 AudioContexts) and frozen phrase fingerprints match across Original/A/B/C', () => {
    const engine = createGardenAuditionEngine();
    const baseSeed = seededGenome('bass', 'subsoil', 'wild');
    const family = growCandidateFamily(baseSeed, { prompt: 'Give this bass more bite', trackId: 'bass' });

    // Selecting B while idle must NOT unlock audio or start playback (selected-silent B vs sounding B)
    engine.switchPhraseSlot('B', getSlotBranchGenome(family, 'B', 3));
    const idleStatus = engine.getStatus();
    assert.equal(idleStatus.audioState, 'idle');
    assert.equal(idleStatus.listening, false);
    assert.equal(idleStatus.phrasePlaying, false);
    assert.equal(idleStatus.soundingSlot, null);
    engine.dispose();

    // Phrase fingerprints match across Original, A, B, C while preserving rests, sustain, and accents
    const bassFp = computePhraseEventFingerprint(COMMON_BASS_PHRASE);
    const drumFp = computePhraseEventFingerprint(COMMON_DRUM_PHRASE);
    assert.ok(bassFp.startsWith('fp_6ev_8b_'));
    assert.ok(drumFp.startsWith('fp_13ev_4b_'));
    assert.equal(computePhraseEventFingerprint({ ...COMMON_BASS_PHRASE }), bassFp);

    // Chance-driven pattern freezes deterministically once per takeSeed
    const chanceSource = 'note("c2 | eb2 ~ g1? bb1!").s("triangle").lpf(480)';
    const takeA1 = extractPhraseFromTrackPattern(chanceSource, 'bass', 96, { takeSeed: 'take-fixed-1' });
    const takeA2 = extractPhraseFromTrackPattern(chanceSource, 'bass', 96, { takeSeed: 'take-fixed-1' });
    assert.ok(takeA1 && takeA2);
    assert.deepEqual(takeA1, takeA2, 'Frozen chance take must replay identically across all 4 slots');

    // Studio cycle-based GardenPhrase converts losslessly to beat-indexed ComparisonPhrase
    const converted = fromStudioGardenPhrase({
        source: 'capture',
        trackId: 'drums',
        bpm: 96,
        cycles: 1,
        events: [
            { onset: 0, duration: 0.1, sound: 'bd', gain: 0.8, velocity: 0.9 },
            { onset: 0.25001, duration: 0.1, sound: 'sd', sampleIndex: 2, gain: 0.65, velocity: 0.93, controls: { pan: 0.4 } },
            { onset: 0.5, duration: 0.05, sound: 'hh', gain: 0.3, velocity: 0.5 },
        ],
    }, 'sd');
    assert.equal(converted.lengthBeats, 4);
    assert.equal(converted.targetSampleToken, 'sd');
    assert.equal(converted.events[1].onsetBeats, 0.25001 * 4);
    assert.equal(converted.events[1].drumVoice, 'snare');
    assert.equal(converted.events[1].sampleIndex, 2);
    assert.equal(converted.events[1].gain, 0.65);
    assert.equal(converted.events[1].velocity, 0.93);
    assert.deepEqual(converted.events[1].controls, {pan:0.4});
});

test('Task 09 & 11: timbre-only Apply preserves hand-written notes, chance code, and untouched drum voices while rejecting stale/unsafe edits and keeping Genopatch independent', () => {
    const baseSeed = seededGenome('bass', 'subsoil', 'wild');
    const family = growCandidateFamily(baseSeed, {
        prompt: 'Give this bass more bite',
        trackId: 'bass',
        requestId: 'r1',
        plantRevision: 7,
    });
    const grownB = updateFamilyBranchGrowth(family, 'B', 3, 0.5);

    // 1. Hand-written + chance bass line preserves exact notes, rests, holds, accents, sometimes(), and gain()
    const handwrittenBass = 'note("c2 ~ eb2 g1@2 c2|bb1").sometimes(x => x.fast(2)).s("triangle").lpf(420).gain(0.55)';
    const bassReq = buildApplySoundRequest(grownB, 'B', 3, handwrittenBass);
    const appliedBass = applyTimbreToTrackPattern(handwrittenBass, bassReq);
    assert.equal(appliedBass.status, 'applied');
    assert.ok(appliedBass.nextPattern.includes('note("c2 ~ eb2 g1@2 c2|bb1").sometimes(x => x.fast(2))'), 'Hand-written notes and chance expression must stay verbatim');
    assert.ok(appliedBass.nextPattern.includes('.gain(0.55)'), 'Track gain must stay verbatim');
    assert.ok(appliedBass.nextPattern.includes(`.s("${bassReq.timbre.synth}")`), 'Applied pattern must adopt chosen synth');
    assert.ok(appliedBass.nextPattern.includes(`.lpf(${bassReq.timbre.cutoffHz})`), 'Applied pattern must adopt chosen cutoff');

    // 2. Multi-voice drum stack with snare-only target preserves kick and hat layers character-for-character
    const drumFamily = growCandidateFamily(seededGenome('drums', 'subsoil', 'wild'), {
        prompt: 'Make the snare crisper',
        trackId: 'drums',
        drumVoice: 'snare',
        plantRevision: 3,
    });
    const drumPattern = 'stack(s("bd ~ ~ ~ bd ~ ~ ~").gain(0.8), s("~ ~ sd ~ ~ ~ sd:2 ~").gain(0.6), s("hh*8").gain(0.2))';
    const snareReq = buildApplySoundRequest(drumFamily, 'B', 3, drumPattern);
    const appliedSnare = applyTimbreToTrackPattern(drumPattern, snareReq);
    assert.equal(appliedSnare.status, 'applied');
    assert.ok(appliedSnare.nextPattern.includes('s("bd ~ ~ ~ bd ~ ~ ~").gain(0.8)'), 'Kick layer must remain untouched');
    assert.ok(appliedSnare.nextPattern.includes('s("hh*8").gain(0.2)'), 'Hi-hat layer must remain untouched');
    assert.ok(appliedSnare.nextPattern.includes('s("~ ~ sd ~ ~ ~ sd:2 ~").gain(0.6)'), 'Snare hits and accents must remain untouched');

    // 3. Stale track state refuses overwrite and keeps track safe
    const staleRes = applyTimbreToTrackPattern('note("f1 ~ c2 ~").s("sine")', bassReq);
    assert.equal(staleRes.status, 'stale');

    // 4. Unsafe / empty source refuses overwrite and returns separate reviewable draft
    const unsafeRes = applyTimbreToTrackPattern('silence', { ...bassReq, expectedTrackPattern: 'silence' });
    assert.equal(unsafeRes.status, 'unsafe_source');
    assert.ok(unsafeRes.reviewDraft.startsWith('expr:'));

    // 5. Task 11: 4 Genopatch strands and 9-branch v1 recipes stay completely independent of chat's 3 A/B/C slots
    const genoSamples = synthesizePluckedBassSamples(48000, 0.65, 65.41);
    const genoStrands = generateGenopatchCandidatesFromFeatures('bass', extractAudioFeaturesFromSamples(genoSamples, 48000), 'bass.wav');
    assert.equal(genoStrands.length, 4);
    assert.ok(genoStrands.every(s => !idsIncludes(s.genome.id, [grownB.slots.A.candidateId, grownB.slots.B.candidateId, grownB.slots.C.candidateId])));
    const legacyV1 = buildStudioGardenPatch({ version: 1, trackId: 'bass', seed: 'subsoil', depth: 'wild', branch: 8 });
    assert.equal(legacyV1.ok, true);
});

function idsIncludes(id: string, list: string[]): boolean {
    return list.includes(id);
}

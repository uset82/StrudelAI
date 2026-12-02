import assert from 'node:assert/strict';
import test from 'node:test';
import {
    DRUM_BRANCH_ARTICULATIONS,
    DRUM_GROOVE_TEMPLATES,
    GITHUB_DRUM_KITS,
    type DrumVoiceSlot,
    getAllCuratedDrumSampleBanks,
    isDrumKitId,
} from './src/lib/audio/githubDrumCatalog';
import { resolveGardenSample } from './src/lib/synplant/gardenSamples';
import {
    breedGenomes,
    buildMutationForest,
    evolveBranchGenome,
    genomeToPattern,
    seededGenome,
    summarizeGenome,
    type MutationDepth,
} from './src/lib/synplant/genome';
import { renderGenomeWaveform } from './src/lib/synplant/botanical/waveform';
import { looksLikeSafeStrudelTrack } from './src/lib/music/strudelValidation';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { validateStrudelCode } from './src/agents/StrudelCodeAudioValidationAgent';
import { readGardenSession, writeGardenSession } from './src/lib/studio/gardenSession';

const ALL_SLOTS: readonly DrumVoiceSlot[] = [
    'bd', 'sd', 'cp', 'hh', 'oh', 'rim', 'lt', 'mt', 'ht', 'cb', 'rd', 'perc',
];

test('every curated GitHub drum kit resolves all 12 voice slots with encoded URLs and offline fallbacks', () => {
    const kits = Object.values(GITHUB_DRUM_KITS);
    assert.equal(kits.length, 12);

    for (const kit of kits) {
        for (const slot of ALL_SLOTS) {
            const token = kit.tokens[slot];
            assert.ok(token, `${kit.id}.${slot} must map to a sample token`);
            const resolved = resolveGardenSample(token, 0);
            assert.ok(resolved, `${kit.id}.${slot} (${token}) must resolve via resolveGardenSample`);
            assert.ok(!/\s/.test(resolved.url), `URL for ${token} must not contain raw spaces: ${resolved.url}`);
            if (resolved.url.startsWith('https://')) {
                assert.ok(
                    resolved.fallbackUrl?.startsWith('/studio-sounds/rock-v1/'),
                    `Remote sample ${token} must include local CC0 rock offline fallback`,
                );
            }
        }
    }

    const banks = getAllCuratedDrumSampleBanks();
    assert.ok(Object.keys(banks).length >= 100, 'Expected >=100 registered curated drum voice banks');
    assert.equal(DRUM_BRANCH_ARTICULATIONS.length, 12);
    for (const art of DRUM_BRANCH_ARTICULATIONS) {
        assert.ok(ALL_SLOTS.includes(art.slot));
    }
});

test('Gentle, Wild, and Chaos drum forests generate 9 distinct real kits, titles, patterns, and waveforms', async () => {
    const depths: readonly MutationDepth[] = ['gentle', 'wild', 'chaos'];
    const allTuples = new Set<string>();

    for (const depth of depths) {
        const seed = seededGenome('drums', 'subsoil', depth);
        assert.ok(isDrumKitId(seed.drumKit), `Seeded drum genome for ${depth} must have a real drumKit`);
        const forest = buildMutationForest(seed, depth);
        assert.equal(forest.length, 9, `${depth} forest must have 9 variants`);

        const ids = new Set<string>();
        const kits = new Set<string>();
        const titles = new Set<string>();
        const patterns = new Set<string>();
        const waveformSigs = new Set<string>();

        for (const variant of forest) {
            assert.equal(variant.trackId, 'drums');
            assert.ok(isDrumKitId(variant.drumKit), `Variant ${variant.id} must have a valid drumKit`);
            assert.equal(variant.drumDepth, depth);
            assert.ok(!/c1\*4/i.test(variant.notes), `Variant preview must not be legacy c1*4: ${variant.notes}`);

            const info = summarizeGenome(variant);
            const title = `${info.vibe} ${info.synth}`;
            assert.ok(!/\bpink\b/i.test(title), `Variant title must not be synthetic Pink: ${title}`);

            const rawPattern = genomeToPattern(variant);
            assert.ok(rawPattern.startsWith('expr:'), 'Exported drum pattern must be an expr: string');
            const code = rawPattern.slice(5);
            assert.ok(!/note\(m\("c1\*4/i.test(code), `Exported drum code must not use synthetic notes: ${code}`);
            assert.ok(looksLikeSafeStrudelTrack(code), `Safe track check failed for ${title}: ${code}`);

            const draft = validateStrudelDraft(rawPattern);
            assert.equal(
                draft.ok,
                true,
                `Studio draft parser rejected ${title}: ${draft.ok ? '' : draft.diagnostics.map(d => d.message).join('; ')} — ${code}`,
            );

            const agentCheck = await validateStrudelCode(code, { userPrompt: 'real drum kit groove' });
            assert.equal(
                agentCheck.approved,
                true,
                `Validation agent rejected ${title}: ${JSON.stringify(agentCheck.errors)} — ${code}`,
            );

            const wf = renderGenomeWaveform(variant);
            assert.equal(wf.length, 96);
            const maxAmp = Math.max(...Array.from(wf, v => Math.abs(v)));
            assert.ok(maxAmp > 0.15, `Waveform for ${title} must be visibly non-zero`);
            const sig = Array.from(wf, v => v.toFixed(2)).join(',');

            ids.add(variant.id);
            kits.add(variant.drumKit);
            titles.add(title);
            patterns.add(rawPattern);
            waveformSigs.add(sig);
            allTuples.add(`${depth}:${variant.drumKit}:${variant.drumGroove}`);
        }

        assert.equal(ids.size, 9, `${depth} forest must have 9 unique IDs`);
        assert.ok(kits.size >= 7, `${depth} forest must span >=7 distinct drum kits (got ${kits.size})`);
        assert.equal(titles.size, 9, `${depth} forest must have 9 unique titles`);
        assert.equal(patterns.size, 9, `${depth} forest must have 9 unique exported Strudel patterns`);
        assert.equal(waveformSigs.size, 9, `${depth} forest must have 9 distinct waveforms`);
    }

    assert.equal(allTuples.size, 27, 'All 27 variants across Gentle/Wild/Chaos must be unique');
    assert.equal(DRUM_GROOVE_TEMPLATES.gentle.length, 9);
    assert.equal(DRUM_GROOVE_TEMPLATES.wild.length, 9);
    assert.equal(DRUM_GROOVE_TEMPLATES.chaos.length, 9);
});

test('breedGenomes and evolveBranchGenome preserve real drum kit metadata', () => {
    const forest = buildMutationForest(seededGenome('drums', 'subsoil', 'wild'), 'wild');
    const bred = breedGenomes(forest[0], forest[4]);
    assert.ok(isDrumKitId(bred.drumKit), 'Bred drum genome must preserve a real drumKit');
    assert.ok(genomeToPattern(bred).includes('s("'), 'Bred drum genome must emit sample-based Strudel code');

    const evolved = evolveBranchGenome(forest[2], 5, 0.72);
    assert.equal(evolved.drumKit, forest[2].drumKit);
    assert.equal(evolved.drumGroove, forest[2].drumGroove);
});

test('readGardenSession round-trips drumKit metadata and upgrades legacy synthetic pink drum forests', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;

    const fakeStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    };

    try {
        (globalThis as Record<string, unknown>).window = {};
        (globalThis as Record<string, unknown>).localStorage = fakeStorage;

        const seed = seededGenome('drums', 'subsoil', 'wild');
        const forest = buildMutationForest(seed, 'wild');
        const growth = Array(12).fill(0.25);
        writeGardenSession('proj-drums-real', {
            snapshot: {
                seed: 'subsoil',
                depth: 'wild',
                plantRevision: 1,
                target: { trackId: 'drums', drumVoice: 'sd' },
                selectedBranch: 0,
                selectedSlot: 'Original',
                candidates: null,
                slotSeeds: { Original: seed, A: seed, B: seed, C: seed },
                slotRadii: { Original: growth, A: growth, B: growth, C: growth },
                grownTrackPattern: null,
            },
            names: null,
            wheel: null,
            forest,
            forestKey: forest[0].id,
        });

        const roundTripped = readGardenSession('proj-drums-real');
        assert.ok(roundTripped);
        assert.equal(roundTripped.forest.length, 9);
        assert.equal(roundTripped.forest[0].drumKit, forest[0].drumKit);
        assert.equal(roundTripped.forest[3].drumGroove, forest[3].drumGroove);

        // Simulate a legacy saved session where every drum row lacked drumKit ("Bright Pink / c1*4 c4 c6 c4")
        const legacySeed = {
            id: 'legacy_pink_0',
            seedKey: 'subsoil',
            trackId: 'drums' as const,
            notes: 'c1*4 c4 c6 c4',
            synth: 'pink',
            vowel: 'a',
            slow: 1,
            gain: 0.8,
            room: 0.2,
            delay: 0.1,
            lpf: 0.4,
            density: 8,
            spice: 0.4,
        };
        const legacyForest = Array.from({ length: 9 }, (_, i) => ({ ...legacySeed, id: `legacy_${i}` }));
        writeGardenSession('proj-drums-legacy', {
            snapshot: {
                seed: 'subsoil',
                depth: 'wild',
                plantRevision: 1,
                target: { trackId: 'drums', drumVoice: 'sd' },
                selectedBranch: 0,
                selectedSlot: 'Original',
                candidates: null,
                slotSeeds: { Original: legacySeed, A: legacySeed, B: legacySeed, C: legacySeed },
                slotRadii: { Original: growth, A: growth, B: growth, C: growth },
                grownTrackPattern: null,
            },
            names: null,
            wheel: null,
            forest: legacyForest,
            forestKey: legacyForest[0].id,
        });

        const upgraded = readGardenSession('proj-drums-legacy');
        assert.ok(upgraded);
        assert.equal(upgraded.forest.length, 9);
        assert.ok(upgraded.forest.every(item => isDrumKitId(item.drumKit)), 'Legacy pink drum forest must auto-upgrade to real drum kits');
        assert.ok(isDrumKitId(upgraded.snapshot.slotSeeds.Original.drumKit), 'Legacy drum seed must auto-upgrade to a real drumKit');
    } finally {
        if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWindow;
        if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
        else (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
});

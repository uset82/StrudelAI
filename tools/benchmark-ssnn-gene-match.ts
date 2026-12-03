// npx tsx tools/benchmark-ssnn-gene-match.ts
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createSsnnGenePatch, SSNN_GENE_CONTROLS, SSNN_GENE_ROOT_MAX, SSNN_GENE_ROOT_MIN, type SsnnGeneKind, type SsnnGenePatch } from '../src/lib/ssnn/genes';
import { fitSsnnReference, type SsnnGeneMatchInput } from '../src/lib/ssnn/geneMatch';
import { renderSsnnGene } from '../src/lib/ssnn/geneVoice';
import { normalizeSsnnAudition } from '../src/lib/ssnn/genePreviewAudio';
import { analyzeSsnnReference, clampUnit, prepareSsnnReference, SSNN_FIT_SAMPLE_RATE, type SsnnReferenceAnalysis } from '../src/lib/ssnn/geneMatchAnalysis';

const output = 'scratch/ssnn-gene-qa/benchmark';
const sampleRate = 22050;
const duration = 0.75;
const targets: Array<[string, SsnnGeneKind, number, Partial<SsnnGenePatch['genes']>]> = [
    ['bass', 'pitched', 82.41, { shape: 0.65, cutoff: 0.55, attack: 0.08, decay: 0.48, sustain: 0.58 }],
    ['fm-lead', 'pitched', 293.66, { shape: 0.17, fm: 0.46, fmRatio: 0.45, mix: 0.02, sustain: 0.54 }],
    ['pluck', 'pitched', 196, { shape: 0.53, attack: 0.15, decay: 0.61, sustain: 0.03, wet: 0.18 }],
    ['sustain', 'pitched', 349.23, { shape: 0.4, attack: 0.53, decay: 0.48, sustain: 0.69, release: 0.62 }],
    ['kick', 'drum', 53.8, { shape: 0.02, noise: 0.07, decay: 0.57, pitchSweep: 0.78 }],
    ['snare', 'drum', 162, { shape: 0.23, noise: 0.71, decay: 0.28, pitchSweep: 0.28 }],
    ['hat', 'drum', 370, { shape: 0.82, noise: 0.94, decay: 0.16, pitchSweep: 0.05, cutoff: 0.96 }],
];

function wav(samples: Float32Array, rate: number) {
    const output = Buffer.alloc(44 + samples.length * 2);
    output.write('RIFF'); output.writeUInt32LE(output.length - 8, 4); output.write('WAVEfmt ', 8);
    output.writeUInt32LE(16, 16); output.writeUInt16LE(1, 20); output.writeUInt16LE(1, 22);
    output.writeUInt32LE(rate, 24); output.writeUInt32LE(rate * 2, 28);
    output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34); output.write('data', 36);
    output.writeUInt32LE(samples.length * 2, 40);
    const gain = normalizeSsnnAudition(samples);
    for (const [index, value] of samples.entries()) output.writeInt16LE(Math.round(value * gain * 32767), 44 + index * 2);
    return output;
}

async function loadWav(path: string) {
    const bytes = await readFile(path);
    let rate = 0;
    let channels = 0;
    for (let offset = 12; offset + 8 < bytes.length;) {
        const kind = bytes.toString('ascii', offset, offset + 4);
        const size = bytes.readUInt32LE(offset + 4);
        const cursor = offset + 8;
        if (kind === 'fmt ') {
            if (bytes.readUInt16LE(cursor + 14) !== 16 || bytes.readUInt16LE(cursor) !== 1) break;
            channels = bytes.readUInt16LE(cursor + 2);
            rate = bytes.readUInt32LE(cursor + 4);
        }
        if (kind === 'data' && rate > 0 && channels > 0) {
            const length = Math.min(rate * 2, Math.floor(Math.min(size, bytes.length - cursor) / (2 * channels)));
            const samples = new Float32Array(length);
            for (let frame = 0; frame < length; frame++) {
                for (let channel = 0; channel < channels; channel++) {
                    samples[frame] += bytes.readInt16LE(cursor + (frame * channels + channel) * 2) / (32768 * channels);
                }
            }
            return { samples, sampleRate: rate };
        }
        offset = cursor + size + size % 2;
    }
    throw new Error(`Expected PCM16 WAV: ${path}`);
}

function score(input: SsnnGeneMatchInput, strategy: 'initial' | 'random' | 'refine', startingPatch?: SsnnGenePatch) {
    let result;
    const start = performance.now();
    let first = 0;
    for (const tick of fitSsnnReference(input, { strategy, startingPatch })) {
        if (!first && tick.candidates.length) first = performance.now() - start;
        result = tick;
    }
    if (!result?.done || !result.candidates.length) throw new Error('Search did not return a match.');
    return { ...result.candidates[0], ms: Math.round(performance.now() - start), firstMs: Math.round(first), analysis: result.analysis };
}

type CmaEs = (start: Float64Array, cost: (genes: Float64Array) => number, options: {
    maxFunctionEvaluations: number;
    populationSize: number;
    initialStepSize: number;
    randomSeed: number;
    restartStrategy: 'none';
}) => { finalCost: number; functionEvaluations: number };

function benchmarkCmaEs(cmaEs: CmaEs, input: SsnnGeneMatchInput, initial: SsnnGenePatch) {
    const start = performance.now();
    const reference = prepareSsnnReference(input.samples, input.sampleRate, input.kind);
    const pitch = input.kind === 'pitched' ? input.rootHz ?? reference.analysis.pitchHz ?? undefined : undefined;
    const keys = SSNN_GENE_CONTROLS.map(control => control.key).filter(key => key !== 'neural');
    const searchRoot = input.kind === 'drum' && input.rootHz === undefined;
    const seed = Float64Array.from([...keys.map(key => initial.genes[key]), ...(searchRoot ? [0.5] : [])]);
    const result = cmaEs(seed, values => {
        const genes = { ...initial.genes };
        keys.forEach((key, i) => { genes[key] = clampUnit(values[i]); });
        const rootHz = searchRoot
            ? Math.max(SSNN_GENE_ROOT_MIN, Math.min(SSNN_GENE_ROOT_MAX, initial.rootHz * 2 ** (4 * clampUnit(values[keys.length]) - 2)))
            : initial.rootHz;
        const pcm = renderSsnnGene({ ...initial, genes, rootHz }, {
            sampleRate: SSNN_FIT_SAMPLE_RATE, duration: reference.comparisonSeconds, frequency: rootHz,
        });
        const metrics = reference.compare(pcm, pitch);
        // Use the same score weights as the browser matcher.
        return 1 - (metrics.pitch === null
            ? 0.62 * metrics.spectral + 0.38 * metrics.envelope
            : 0.53 * metrics.spectral + 0.32 * metrics.envelope + 0.15 * metrics.pitch);
    }, {
        maxFunctionEvaluations: input.budget ?? 144,
        populationSize: 11,
        initialStepSize: 0.16,
        randomSeed: 3208821,
        restartStrategy: 'none',
    });
    return { cmaEs: +(1 - result.finalCost).toFixed(3), cmaEsRenders: result.functionEvaluations, cmaEsFinishMs: Math.round(performance.now() - start) };
}

function coordinates(analysis: SsnnReferenceAnalysis, root?: number) {
    return [
        Math.log2((100 + analysis.centroid) / (root ?? analysis.pitchHz ?? 150)),
        Math.log10(1 + analysis.attackMs) * 0.8,
        Math.log10(20 + analysis.decayMs) * 1.4,
    ];
}

/** Small supervised nearest-neighbor initializer, assessed only in the benchmark. */
function trainInitializer() {
    let seed = 1639713;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    const library = (['pitched', 'drum'] as const).flatMap(kind => Array.from({ length: 64 }, (_, id) => {
        const rootHz = kind === 'pitched' ? 73 * 2 ** (random() * 2.5) : 43 * 2 ** (random() * 3);
        const patch = createSsnnGenePatch(kind, rootHz, id + 18232);
        patch.genes.shape = random();
        patch.genes.fm = random() ** 2 * 0.64;
        patch.genes.fmRatio = 0.2 + random() * 0.65;
        patch.genes.noise = kind === 'pitched' ? random() * 0.21 : random();
        patch.genes.cutoff = 0.32 + random() * 0.65;
        patch.genes.attack = random() ** 2 * 0.62;
        patch.genes.decay = random();
        patch.genes.sustain = random();
        patch.genes.pitchSweep = kind === 'drum' ? random() : 0;
        const pcm = renderSsnnGene(patch, { sampleRate, duration });
        return { patch, features: coordinates(analyzeSsnnReference(pcm, sampleRate, kind), kind === 'pitched' ? rootHz : undefined) };
    }));
    return (input: SsnnGeneMatchInput, analysis: SsnnReferenceAnalysis) => {
        const features = coordinates(analysis, input.rootHz);
        const ranked = library.filter(entry => entry.patch.kind === input.kind).map(entry => ({
            patch: entry.patch,
            distance: features.reduce((sum, value, index) => sum + (value - entry.features[index]) ** 2, 0),
        }));
        return ranked.sort((left, right) => left.distance - right.distance)[0].patch;
    };
}

async function main() {
    await mkdir(output, { recursive: true });
    const cmaEs: CmaEs | undefined = process.argv.includes('--cma-es')
        ? createRequire(resolve(output, '..', 'cma-benchmark', 'index.js'))('numopt-js').cmaEs
        : undefined;
    const predict = trainInitializer();
    const synthetic = targets.map(([name, kind, rootHz, genes], index) => {
        const patch = createSsnnGenePatch(kind, rootHz, 709852 + index * 113);
        Object.assign(patch.genes, genes);
        return { name, kind, sampleRate, rootHz, samples: renderSsnnGene(patch, { sampleRate, duration }) };
    });
    const liveFiles = [
        { name: 'recorded-pluck', kind: 'pitched', path: 'public/audio/ssnn/kalimba-a4.wav' },
        { name: 'recorded-kick', kind: 'drum', path: 'public/studio-sounds/rock-v1/kick-soft-1.wav' },
        { name: 'recorded-snare', kind: 'drum', path: 'public/studio-sounds/rock-v1/snare-soft-1.wav' },
        { name: 'recorded-hat', kind: 'drum', path: 'public/studio-sounds/rock-v1/hat-soft-1.wav' },
    ] as const;
    const recorded = await Promise.all(liveFiles.map(async ({ name, kind, path }) => ({ name, kind, ...await loadWav(path) })));
    const report = [];
    for (const { name, kind, samples, sampleRate } of [...synthetic, ...recorded]) {
        const input = { samples, sampleRate, kind, budget: 144 };
        const first = score(input, 'initial');
        const random = score(input, 'random');
        const best = score(input, 'refine');
        const learned = score(input, 'refine', predict(input, first.analysis));
        const opts = { sampleRate, duration: samples.length / sampleRate };
        await Promise.all([
            writeFile(join(output, `${name}-reference.wav`), wav(samples, sampleRate)),
            writeFile(join(output, `${name}-initial.wav`), wav(renderSsnnGene(first.patch, opts), sampleRate)),
            writeFile(join(output, `${name}-matched.wav`), wav(renderSsnnGene(best.patch, opts), sampleRate)),
        ]);
        report.push({
            name, kind, initial: +first.score.toFixed(3), random: +random.score.toFixed(3), match: +best.score.toFixed(3),
            learnedSeed: +learned.score.toFixed(3), learnedFinishMs: learned.ms,
            ...(cmaEs ? benchmarkCmaEs(cmaEs, input, first.patch) : {}),
            firstCandidateMs: best.firstMs, finishMs: best.ms, analysis: best.analysis, metrics: best.metrics,
        });
    }
    await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
    console.table(report.map(({ name, kind, initial, random, match, learnedSeed, cmaEs, cmaEsRenders, firstCandidateMs, finishMs, learnedFinishMs }) =>
        ({ name, kind, initial, random, match, learnedSeed, ...(cmaEs === undefined ? {} : { cmaEs, cmaEsRenders }), firstCandidateMs, finishMs, learnedFinishMs })));
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

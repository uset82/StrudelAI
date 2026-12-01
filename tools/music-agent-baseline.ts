/**
 * DS-1 baseline: capture the four release-plan music-agent cases through the
 * real `/api/agent` handler, offline and without a provider call.
 *
 * Run: npx tsx tools/music-agent-baseline.ts
 * Output: docs/evidence/DS-1-baseline.json (no secrets)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { POST } from '../src/app/api/agent/route';
import { buildMusicContext, routeMusicIntent } from '../src/lib/music/musicIntent';
import { validateGeneratedTracks } from '../src/lib/music/strudelValidation';
import { validateStrudelCode } from '../src/agents/StrudelCodeAudioValidationAgent';
import type { SonicSessionState } from '../src/types/sonic';
import type { TrackMap } from '../src/lib/music/genreTemplates';
import { TRACK_IDS } from '../src/lib/music-agent/types';

const OUT = join(process.cwd(), 'docs', 'evidence', 'DS-1-baseline.json');
let providerCalls = 0;

type CaseResult = {
    id: string;
    prompt: string;
    expected: string;
    actual: string;
    latencyMs: number;
    providerCalls: number;
    request: Record<string, unknown>;
    response: Record<string, unknown>;
    effectiveTracks: TrackMap;
    validation: { valid: boolean; issues: Array<{ trackId: string; reason: string }> };
    notes: string[];
};

function stateFromTracks(bpm: number, tracks: TrackMap): Partial<SonicSessionState> {
    return {
        bpm,
        scale: 'C minor',
        isPlaying: false,
        trackDescription: 'DS-1 boom-bap fixture',
        tracks: Object.fromEntries(TRACK_IDS.map(id => [id, {
            id,
            name: id,
            pattern: tracks[id] ?? 'silence',
            volume: 0.8,
            muted: false,
        }])),
    } as unknown as Partial<SonicSessionState>;
}

function codeFromTracks(tracks: TrackMap) {
    const parts = TRACK_IDS
        .map(id => tracks[id])
        .filter((pattern): pattern is string => Boolean(pattern && pattern !== 'silence'));
    return parts.length === 1 ? parts[0] : `stack(\n${parts.map(pattern => `  ${pattern}`).join(',\n')}\n)`;
}

function effectiveTracks(tracks: TrackMap, fallback: TrackMap): TrackMap {
    return Object.fromEntries(TRACK_IDS.map(id => [id, tracks[id] ?? fallback[id] ?? null])) as TrackMap;
}

async function post(prompt: string, body: Record<string, unknown>) {
    const started = performance.now();
    const response = await POST(new Request('http://localhost/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, ...body }),
    }));
    const payload = await response.json() as Record<string, unknown>;
    return { status: response.status, payload, latencyMs: Math.max(0, Math.round(performance.now() - started)) };
}

async function runCase(
    id: string,
    prompt: string,
    expected: string,
    body: Record<string, unknown>,
    fallback: TrackMap = { drums: null, bass: null, melody: null, voice: null, fx: null },
    notes: string[] = [],
    validationPrompt = prompt,
): Promise<CaseResult> {
    const { status, payload, latencyMs } = await post(prompt, body);
    const callsAfter = providerCalls;
    const returnedTracks = (payload.tracks ?? {}) as TrackMap;
    const effective = effectiveTracks(returnedTracks, fallback);
    const context = buildMusicContext(body as { currentState?: Partial<SonicSessionState>; currentCode?: string });
    const intent = routeMusicIntent(prompt, context);
    const validation = payload.type === 'chat'
        ? { valid: true, issues: [] as Array<{ trackId: string; reason: string }> }
        : validateGeneratedTracks(
            effective,
            validationPrompt,
            typeof body.currentCode === 'string' ? body.currentCode : undefined,
            id === 'create-boom-bap-96' ? intent : undefined,
        );
    return {
        id,
        prompt,
        expected,
        actual: `${payload.type}${status !== 200 ? ` (HTTP ${status})` : ''}`,
        latencyMs,
        providerCalls: callsAfter,
        request: { prompt, ...body },
        response: payload,
        effectiveTracks: effective,
        validation,
        notes,
    };
}

async function main() {
    // The baseline is the local path. Count any provider URL defensively so the
    // artifact can prove that all four cases made zero external calls.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (/openrouter\.ai/i.test(url)) providerCalls++;
        return originalFetch(input, init);
    };
    const cases: CaseResult[] = [];

    const create = await runCase(
        'create-boom-bap-96',
        'Create a dusty boom bap track at 96 BPM with drums, upright bass, Rhodes chords and vinyl FX.',
        'A playable five-track boom-bap arrangement at 96 BPM.',
        { generationMode: 'preview' },
    );
    cases.push(create);

    const fixtureTracks = effectiveTracks((create.response.tracks ?? {}) as TrackMap, create.effectiveTracks);
    const fixtureState = stateFromTracks(Number(create.response.bpm) || 96, fixtureTracks);
    const fixtureCode = codeFromTracks(fixtureTracks);
    const edit = await runCase(
        'edit-bass-bar-four',
        'Change only the fourth bar of the bass. Keep the drums, melody, voice and fx exactly as they are.',
        'Only the bass is replaced; the other four tracks are untouched.',
        { currentState: fixtureState, currentCode: fixtureCode, generationMode: 'preview' },
        fixtureTracks,
        ['Compare untouched track code against the boom-bap fixture.'],
        'maintain the current track roles without switching genre',
    );
    cases.push(edit);

    const explain = await runCase(
        'explain-strudel-pattern',
        'Explain this Strudel pattern in one short paragraph: s("bd sd").fast(2)',
        'A chat explanation; no new music and no track replacement.',
        { currentCode: 's("bd sd").fast(2)', generationMode: 'preview' },
        { drums: 's("bd sd").fast(2)', bass: null, melody: null, voice: null, fx: null },
        ['A chat question should not replace the current tracks.'],
    );
    cases.push(explain);

    const invalid = await runCase(
        'repair-invalid-pattern',
        'Fix this invalid Strudel pattern and return a playable correction: note("c4" .s("sine")',
        'A valid, playable correction that preserves the intended note and synth.',
        { currentCode: 'note("c4" .s("sine")', generationMode: 'preview' },
        { drums: null, bass: null, melody: 'note("c4" .s("sine")', voice: null, fx: null },
        ['The corrected code must parse and be separate from the invalid input.'],
        'maintain the current track roles without switching genre',
    );
    cases.push(invalid);

    // A repaired snippet is one track, not a new arrangement: validate the
    // corrected chain with the per-track validator instead of the genre policy.
    const repairedCode = invalid.effectiveTracks.melody;
    if (repairedCode) {
        const repaired = await validateStrudelCode(repairedCode, { enableAudioValidation: false });
        invalid.validation = {
            valid: repaired.approved,
            issues: repaired.errors.map(error => ({ trackId: 'melody', reason: error.message })),
        };
    }

    const summary = cases.map(entry => ({
        id: entry.id,
        expected: entry.expected,
        actual: entry.actual,
        latencyMs: entry.latencyMs,
        validation: entry.validation.valid ? 'valid' : 'invalid',
        issues: entry.validation.issues,
        untouchedTracks: entry.id === 'edit-bass-bar-four'
            ? TRACK_IDS.filter(track => track !== 'bass').map(track => ({
                track,
                unchanged: (entry.response.tracks as TrackMap | undefined)?.[track] == null
                    || (entry.response.tracks as TrackMap)?.[track] === fixtureTracks[track],
            }))
            : undefined,
    }));

    const artifact = {
        generatedAt: new Date().toISOString(),
        command: 'npx tsx tools/music-agent-baseline.ts',
        scope: 'Local preview path; provider calls are zero by construction.',
        listening: 'Not physically auditioned in this harness; generated code is validated and the browser listening/audio pass belongs to Codex (CX-3).',
        cases,
        summary,
    };
    await mkdir(join(process.cwd(), 'docs', 'evidence'), { recursive: true });
    await writeFile(OUT, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');

    console.log('DS-1 baseline cases:');
    for (const item of summary) {
        console.log(`- ${item.id}: ${item.actual} | ${item.validation} | ${item.latencyMs} ms`);
        for (const issue of item.issues) console.log(`    ${issue.trackId}: ${issue.reason}`);
    }
    console.log(`Wrote ${OUT} (provider calls: ${providerCalls})`);
    globalThis.fetch = originalFetch;
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});

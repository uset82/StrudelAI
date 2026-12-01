/**
 * DS-3: compare the built-in preview path with the proposed provider path on
 * the same musical fixtures. Loads .env.local without ever printing it.
 *
 * Run: npx tsx tools/music-agent-compare.ts
 * Output: docs/evidence/DS-3-comparison.json
 *
 * A provider call is capped by OPENROUTER_TIMEOUT_MS. If the free route is
 * rate-limited, the recorded result is the built-in fallback and its notice.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: join(process.cwd(), '.env.local'), quiet: true });
process.env.MUSIC_AGENT_DEBUG = '1';
process.env.OPENROUTER_TIMEOUT_MS = process.env.OPENROUTER_TIMEOUT_MS || '20000';

const FIXTURES = [
    {
        id: 'five-track-groove',
        prompt: 'Create a deep house track at 120 BPM with drums, bass, melody, vocal chops and fx.',
        kind: 'music',
    },
    {
        id: 'bass-only-edit',
        prompt: 'Change only the fourth bar of the bass. Keep the drums, melody, voice and fx exactly as they are.',
        kind: 'edit',
    },
    {
        id: 'pattern-chat',
        prompt: 'Explain this Strudel pattern in one short paragraph: s("bd sd").fast(2)',
        kind: 'chat',
    },
    {
        id: 'invalid-repair',
        prompt: 'Fix this invalid Strudel pattern and return a playable correction: note("c4" .s("sine")',
        kind: 'repair',
    },
];

type Fixture = typeof FIXTURES[number];

const fixtureBass = "note('c2 ~ eb2 ~ g1 ~ eb2 ~').s('triangle').lpf(520).gain(0.58)";
const fixtureState = {
    bpm: 96,
    scale: 'C minor',
    isPlaying: false,
    tracks: {
        drums: { id: 'drums', name: 'Drums', pattern: "s('RolandTR909_bd*4')", volume: 0.8, muted: false },
        bass: { id: 'bass', name: 'Bass', pattern: fixtureBass, volume: 0.8, muted: false },
        melody: { id: 'melody', name: 'Melody', pattern: "note('c4 eb4 g4 bb4').s('sine')", volume: 0.7, muted: false },
        voice: { id: 'voice', name: 'Voice', pattern: '', volume: 0.7, muted: false },
        fx: { id: 'fx', name: 'FX', pattern: '', volume: 0.7, muted: false },
    },
};
const fixtureCode = `stack(\n  ${fixtureState.tracks.drums.pattern},\n  ${fixtureBass},\n  ${fixtureState.tracks.melody.pattern}\n)`;

let providerCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (/openrouter\.ai/i.test(url)) providerCalls++;
    return originalFetch(input, init);
};

function summarize(name: string, payload: Record<string, unknown>, latencyMs: number) {
    const tracks = (payload.tracks ?? {}) as Record<string, string | null>;
    return {
        name,
        type: payload.type,
        bpm: payload.bpm ?? null,
        thought: typeof payload.thought === 'string' ? payload.thought : undefined,
        message: typeof payload.message === 'string' ? payload.message : undefined,
        notice: typeof payload.thought === 'string' && payload.thought.startsWith('Made with the built-in generator.')
            ? 'Made with the built-in generator.'
            : null,
        source: (payload.debug as { source?: string } | undefined)?.source ?? null,
        providerFailure: (payload.debug as { providerFailure?: string | null } | undefined)?.providerFailure ?? null,
        latencyMs,
        providerCalls: providerCalls,
        tracksPresent: Object.fromEntries(['drums', 'bass', 'melody', 'voice', 'fx'].map(id => [id, Boolean(tracks[id])])),
        activeTracks: Object.keys(tracks).filter(id => tracks[id] && tracks[id] !== 'silence'),
        tracks: payload.type === 'update_tracks' ? tracks : undefined,
        previewSource: payload.source ?? null,
    };
}

async function call(prompt: string, extra: Record<string, unknown> = {}) {
    const { POST } = await import('../src/app/api/agent/route');
    const started = performance.now();
    const response = await POST(new Request('http://localhost/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, ...extra }),
    }));
    const payload = await response.json() as Record<string, unknown>;
    return { payload, latencyMs: Math.round(performance.now() - started) };
}

async function runFixture(fixture: Fixture) {
    const body = fixture.kind === 'music' ? {} : { currentState: fixtureState, currentCode: fixtureCode };
    const before = providerCalls;
    const builtIn = await call(fixture.prompt, { ...body, generationMode: 'preview' });
    const builtInSummary = summarize('built-in', builtIn.payload, builtIn.latencyMs);
    const afterBuiltIn = providerCalls - before;

    const beforeProvider = providerCalls;
    const provider = await call(fixture.prompt, body);
    const providerSummary = summarize('provider-path', provider.payload, provider.latencyMs);
    const afterProvider = providerCalls - beforeProvider;

    const builtInPreview = builtIn.payload as { bpm?: number; tracks?: Record<string, string | null> };
    let variation: Record<string, unknown> | null = null;
    if (fixture.kind === 'music' && builtInPreview.tracks && providerSummary.source === 'openrouter_agent') {
        const beforeVariation = providerCalls;
        const varied = await call(fixture.prompt, { generationMode: 'variation', preview: { bpm: builtInPreview.bpm, tracks: builtInPreview.tracks } });
        variation = summarize('provider-variation', varied.payload, varied.latencyMs);
        variation.providerCalls = providerCalls - beforeVariation;
    }

    return {
        fixture,
        builtIn: { ...builtInSummary, providerCalls: afterBuiltIn },
        providerPath: { ...providerSummary, providerCalls: afterProvider },
        variation,
        comparison: {
            sameInput: true,
            builtInTracks: builtInSummary.activeTracks,
            providerTracks: providerSummary.activeTracks,
            fallbackUsed: providerSummary.notice !== null,
            providerFailure: providerSummary.providerFailure,
            providerTimeMs: provider.latencyMs,
            builtInTimeMs: builtIn.latencyMs,
        },
    };
}

async function main() {
    const results = [];
    for (const fixture of FIXTURES) results.push(await runFixture(fixture));

    const artifact = {
        generatedAt: new Date().toISOString(),
        command: 'npx tsx tools/music-agent-compare.ts',
        note: 'Provider calls use the server-side key from .env.local; values are never logged. Listen/pitch checks belong to CX-3.',
        harnessDecision: 'Not integrated: see docs/music-agent/DS-2-harness-evaluation.md.',
        revertPath: {
            builtInOnly: 'Unset OPENROUTER_API_KEY (preview remains the built-in path; variation is disabled).',
            legacyPath: 'Set MUSIC_AGENT_PIPELINE=legacy to use the previous OpenAI-compatible provider loop.',
            providerPath: 'Leave OPENROUTER_API_KEY set; preview is built-in and variation uses the pinned @openrouter/agent loop.',
        },
        providerCallsTotal: providerCalls,
        results,
    };
    await mkdir(join(process.cwd(), 'docs', 'evidence'), { recursive: true });
    await writeFile(join(process.cwd(), 'docs', 'evidence', 'DS-3-comparison.json'), `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
    for (const result of results) {
        console.log(`${result.fixture.id}: built-in ${result.builtIn.latencyMs}ms [${result.builtIn.activeTracks.join(',')}] | provider ${result.providerPath.source ?? result.providerPath.type} ${result.providerPath.latencyMs}ms [${result.providerPath.activeTracks.join(',')}] | calls ${result.providerPath.providerCalls}${result.providerPath.notice ? ' | built-in notice' : ''}`);
    }
    console.log(`Provider calls total: ${providerCalls}. Wrote docs/evidence/DS-3-comparison.json`);
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
}).finally(() => {
    globalThis.fetch = originalFetch;
});

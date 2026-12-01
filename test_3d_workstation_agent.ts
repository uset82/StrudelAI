import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    applyStemRefinement,
    buildDisplayCode,
    estimateMixPeakDbfs,
    isUnsafeStrudelCode,
    normalizeWorkstationContext,
    scrubUnsafeTracks,
    transposeNoteExpression,
    transposeTracksToKey,
    workstationContextSchema,
} from './src/lib/music-agent/soundDesign';
import {
    WORKSTATION_FEATURE_CARDS,
    WORKSTATION_STARTER_PILLS,
    LEARN_STRUDEL_LESSONS,
    WHAT_IS_STRUDEL,
    isStrudelOverviewPrompt,
} from './src/lib/studio/strudelShowcase';
import { STUDIO_QUICK_PROMPTS } from './src/lib/dj/djQuickPrompts';
import { buildLocalMusicAgentPipeline } from './src/lib/music-agent/pipeline';
import { runMusicAgentPipeline } from './src/lib/music-agent/openrouterAgent';
import { buildMusicContext, routeMusicIntent } from './src/lib/music/musicIntent';
import type { SonicSessionState } from './src/types/sonic';

function session(bpm: number, tracks: { drums?: string; bass?: string; melody?: string; voice?: string; fx?: string }): SonicSessionState {
    const one = (id: keyof SonicSessionState['tracks'], pattern: string | undefined) => ({
        id, name: id, pattern: pattern || '', muted: false, volume: 1,
    });
    return {
        bpm,
        scale: 'E minor',
        isPlaying: false,
        tracks: {
            drums: one('drums', tracks.drums),
            bass: one('bass', tracks.bass),
            melody: one('melody', tracks.melody),
            voice: one('voice', tracks.voice),
            fx: one('fx', tracks.fx),
        },
    } as SonicSessionState;
}

const rockState = session(132, {
    drums: "stack(s('aether_rock_kick:2 ~ ~ aether_rock_kick:0 ~ ~ ~ ~'), s('~ ~ aether_rock_snare:2 ~ ~ ~ ~ ~'), s('aether_rock_hat:0 aether_rock_hat:1 aether_rock_hat:2 aether_rock_hat:3'))",
    bass: "note(m('e1 e1 g1 a1 e1 e1 g1 a1')).s('aether_rock_bass').n('1 0 0 1').lpf(620).gain(0.62)",
    melody: "note(m('e2 g2 a2 b2')).s('aether_rock_guitar').n('1 0 1 0').distort(0.12).gain(0.42)",
});

const post = async (body: Record<string, unknown>) => {
    const { POST } = await import('./src/app/api/agent/route');
    const response = await POST(new Request('http://localhost/api/agent', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
};

test('workstation context validates key, bars and macro knobs', () => {
    assert.equal(workstationContextSchema.safeParse({ musicalKey: 'C minor', bars: 16, knobs: { filter: 0.4, reverb: 0.7 } }).success, true);
    const normalized = normalizeWorkstationContext({ musicalKey: 'c minor', bars: 16, knobs: { filter: 0.4 } });
    assert.deepEqual(normalized, { musicalKey: 'C minor', bars: 16, knobs: { filter: 0.4 } });
    assert.equal(normalizeWorkstationContext({ bars: 0 }), null);
    assert.equal(normalizeWorkstationContext({ musicalKey: 'not a key' }), null);
});

test('hero, feature, starter and four lesson contracts are present and concise', () => {
    assert.equal(WORKSTATION_FEATURE_CARDS.length, 4);
    assert.deepEqual(WORKSTATION_STARTER_PILLS.map((item) => item.label), ['90 BPM Boom-Bap', '132 BPM Recorded Rock', 'Acid 303 Groove']);
    assert.equal(LEARN_STRUDEL_LESSONS.length, 4);
    assert.ok(LEARN_STRUDEL_LESSONS.every((lesson) => lesson.code.length > 0 && lesson.tryPrompt.length > 0));
    assert.match(WHAT_IS_STRUDEL.badges[0].code, /s\("/);
    assert.equal(isStrudelOverviewPrompt('What is Strudel?'), true);
    assert.equal(isStrudelOverviewPrompt('how does strudel work'), true);
    assert.equal(isStrudelOverviewPrompt('explain s("bd sd")'), false);
    assert.deepEqual(
        STUDIO_QUICK_PROMPTS.filter((item) => item.id.startsWith('workstation-')).map((item) => item.label),
        ['90 BPM Boom-Bap', '132 BPM Recorded Rock', 'Acid 303 Groove'],
    );
});

test('safe display code is stack(...) with stem comments and workstation header', () => {
    const tracks = {
        drums: "s('aether_rock_kick:2 ~ aether_rock_snare:2 ~')",
        bass: "note(m('e1 ~ g1 ~')).s('aether_rock_bass').lpf(620)",
        melody: "note(m('e2 g2')).s('aether_rock_guitar').distort(0.12)",
        voice: null, fx: null,
    };
    const display = buildDisplayCode(tracks, { bpm: 132, musicalKey: 'C minor', bars: 16 });
    assert.match(display, /^\/\/ StrudelAI workstation/);
    assert.match(display, /132 BPM/);
    assert.match(display, /Key: C minor/);
    assert.match(display, /Bars: 16/);
    assert.match(display, /stack\(/);
    assert.match(display, /\/\/ Drums/);
    assert.match(display, /\/\/ Bass/);
    assert.match(display, /\/\/ Melody/);
    assert.doesNotMatch(display, /window|document|eval\(/);
});

test('unsafe JavaScript is rejected and removed from every stem', () => {
    const unsafe = "s('bd') .after(() => fetch('https://example.com'))";
    assert.equal(isUnsafeStrudelCode(unsafe), true);
    const scrubbed = scrubUnsafeTracks({
        drums: "s('bd ~ sd ~')",
        bass: unsafe,
        melody: "window.eval('1+1')",
        voice: "document.cookie",
        fx: "s('pink')",
    });
    assert.deepEqual(scrubbed.removed, ['bass', 'melody', 'voice']);
    assert.equal(scrubbed.tracks.bass, null);
    assert.equal(scrubbed.tracks.drums, "s('bd ~ sd ~')");
});

test('key transposition moves note material and leaves drums alone', () => {
    const tracks = {
        drums: "s('RolandTR909_bd*4')",
        bass: "note(m('e1 ~ g1 ~')).s('sawtooth')",
        melody: "note(m('e2 g2 b2')).s('sawtooth')",
        voice: null, fx: null,
    };
    const cMinor = transposeTracksToKey(tracks, 'E minor', 'C minor');
    assert.equal(cMinor.drums, tracks.drums);
    assert.doesNotMatch(cMinor.bass || '', /e1/);
    assert.match(cMinor.bass || '', /c1/);
    assert.deepEqual(transposeNoteExpression("note(m('e1 g1'))", 0), "note(m('e1 g1'))");
});

test('stem refinement changes only the requested stem', () => {
    const base = {
        drums: "s('aether_rock_kick:2 ~ aether_rock_snare:2 ~')",
        bass: "note(m('e1 e1 g1 a1')).s('aether_rock_bass').lpf(620)",
        melody: "note(m('e2 g2 a2 b2')).s('aether_rock_guitar')",
        voice: null, fx: null,
    };
    const distorted = applyStemRefinement(base, 'make the guitar more distorted');
    assert.equal(distorted.drums, base.drums);
    assert.equal(distorted.bass, base.bass);
    assert.match(distorted.melody || '', /\.distort\(0\.18\)/);
    const octave = applyStemRefinement(base, 'drop the bass an octave');
    assert.notEqual(octave.bass, base.bass);
    assert.equal(octave.melody, base.melody);
    const delayed = applyStemRefinement(base, 'more dub delay on melody');
    assert.match(delayed.melody || '', /\.delay\(/);
    assert.equal(delayed.bass, base.bass);
});

test('the local pipeline respects workstation key and bars for a full rock prompt', () => {
    const context = buildMusicContext({});
    const intent = routeMusicIntent('Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline', context);
    const result = buildLocalMusicAgentPipeline({
        prompt: 'Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline',
        context,
        intent,
        enableOpenRouter: false,
        workstationContext: { musicalKey: 'C minor', bars: 16, knobs: { filter: 0.4, reverb: 0.6 } },
    });
    assert.equal(result.bpm, 132);
    assert.equal(result.theory.key, 'C minor');
    assert.equal(result.brief.key, 'C minor');
    assert.ok(result.displayCode && result.displayCode.includes('stack('));
    assert.ok(result.displayCode.includes('Bars: 16'));
    assert.match(result.theory.arrangement, /16-bar/);
    assert.ok(result.brief.constraints.some((line) => /16 bars/.test(line)));
    assert.doesNotMatch(result.displayCode, /\.bank\(|setcpm\(|\.slider\(/);
    assert.match(result.tracks.drums || '', /aether_rock_kick/);
    assert.match(result.tracks.bass || '', /aether_rock_bass/);
    assert.match(result.tracks.melody || '', /aether_rock_guitar/);
    assert.ok(result.tracks.bass && /\.lpf\(/.test(result.tracks.bass));
    assert.ok(estimateMixPeakDbfs(result.tracks) < -1);
    assert.equal(Object.keys(result.tracks).length, 5);
});

test('multi-turn stem edits preserve every untouched track in the local pipeline', () => {
    const context = buildMusicContext({ currentState: rockState });
    const prompts = [
        'make the guitar more distorted',
        'drop the bass an octave',
        'more dub delay on melody',
        'add a drum fill in bar 8',
    ];
    for (const prompt of prompts) {
        const intent = routeMusicIntent(prompt, context);
        assert.equal(intent.kind, 'modify_current_track', prompt);
        const result = buildLocalMusicAgentPipeline({ prompt, context, intent, enableOpenRouter: false });
        assert.equal(result.tracks.bass === context.tracks.bass, prompt.includes('bass') ? false : true, `${prompt}: bass scope`);
        assert.equal(result.tracks.melody === context.tracks.melody, prompt.includes('guitar') || prompt.includes('melody') ? false : true, `${prompt}: melody scope`);
        assert.equal(result.tracks.drums === context.tracks.drums, prompt.includes('drum') ? false : true, `${prompt}: drum scope`);
    }
});

test('full-track rock, boom-bap and acid prompts emit validated five-key DSP-ready tracks', () => {
    const cases = [
        ['Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline', 132, /aether_rock_kick/],
        ['90 BPM Boom-Bap', 90, /RolandTR808_bd/],
        ['Acid 303 Groove', 128, /RolandTR909_bd/],
    ] as const;
    for (const [prompt, bpm, drumPattern] of cases) {
        const context = buildMusicContext({});
        const intent = routeMusicIntent(prompt, context);
        const result = buildLocalMusicAgentPipeline({
            prompt, context, intent, enableOpenRouter: false,
            workstationContext: { musicalKey: 'C minor', bars: 8 },
        });
        assert.equal(result.bpm, bpm, prompt);
        assert.deepEqual(Object.keys(result.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice'], prompt);
        assert.match(result.tracks.drums || '', drumPattern, prompt);
        assert.ok(result.tracks.bass, `${prompt}: bass missing`);
        assert.ok(result.tracks.melody && result.tracks.melody !== 'silence', `${prompt}: melody/texture missing`);
        assert.ok(result.tracks.fx && result.tracks.fx !== 'silence', `${prompt}: fx bus missing`);
        assert.match(result.displayCode || '', /stack\(/, prompt);
        assert.match(result.displayCode || '', /\/\/ Drums/, prompt);
        assert.ok(result.validation.valid, `${prompt}: validation ${JSON.stringify(result.validation.issues)}`);
        assert.ok(estimateMixPeakDbfs(result.tracks) < -1, `${prompt}: headroom`);
    }
});

test('recorded rock uses multi-velocity acoustic drums, separated bass and a filtered guitar', () => {
    const context = buildMusicContext({});
    const prompt = 'Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline';
    const intent = routeMusicIntent(prompt, context);
    const result = buildLocalMusicAgentPipeline({ prompt, context, intent, enableOpenRouter: false, workstationContext: { musicalKey: 'C minor', bars: 16 } });
    const drums = result.tracks.drums || '';
    assert.match(drums, /aether_rock_kick:(?:0|1|2|3)/);
    assert.match(drums, /aether_rock_snare:(?:0|1|2|3)/);
    assert.match(drums, /aether_rock_hat:(?:0|1|2|3)/);
    assert.match(result.tracks.bass || '', /aether_rock_bass/);
    assert.match(result.tracks.bass || '', /\.lpf\((?:[2-6]\d{2}|680)\)/);
    assert.match(result.tracks.melody || '', /aether_rock_guitar/);
    assert.match(result.tracks.melody || '', /\.distort\(0\.1[4-8]\)/);
    assert.match(result.tracks.melody || '', /\.lpf\(3800\)/);
});

test('missing provider key still returns one built-in take with the guaranteed notice', { timeout: 30_000 }, async () => {
    const response = await runMusicAgentPipeline({
        prompt: '132 BPM recorded rock',
        enableOpenRouter: true,
        workstationContext: { musicalKey: 'E minor', bars: 8 },
    });
    assert.equal(response.type, 'update_tracks');
    assert.match(response.thought, /^Made with the built-in generator\./);
    assert.ok(response.displayCode?.includes('stack('));
    assert.equal(response.bars, 8);
});

test('POST /api/agent returns the optional workstation fields and keeps the legacy shape', { timeout: 30_000 }, async () => {
    const response = await post({
        prompt: '90 BPM Boom-Bap',
        currentState: session(90, { drums: "s('RolandTR808_bd ~ ~ ~')", bass: "note(m('f1 ~ ~ ~')).s('sine')" }),
        generationMode: 'preview',
        workstationContext: { musicalKey: 'F minor', bars: 8, knobs: { filter: 0.35, delay: 0.6 } },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.type, 'update_tracks');
    assert.deepEqual(Object.keys(response.body.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
    assert.equal(response.body.bpm, 90);
    assert.equal(response.body.musicalKey, 'F minor');
    assert.equal(response.body.bars, 8);
    assert.match(response.body.displayCode, /90 BPM/);
    assert.match(response.body.displayCode, /Key: F minor/);
    assert.match(response.body.displayCode, /Bars: 8/);
    assert.match(response.body.displayCode, /stack\(/);
    assert.equal(typeof response.body.thought, 'string');
    assert.equal(response.body.error, undefined);
});

test('POST /api/agent answers what Strudel is without replacing the current tracks', { timeout: 20_000 }, async () => {
    const response = await post({
        prompt: 'What is Strudel and how does it work?',
        currentState: rockState,
        generationMode: 'preview',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.type, 'chat');
    assert.match(response.body.message, /TidalCycles|mini-notation|Web Audio/i);
    assert.equal(response.body.tracks, undefined);
});

test('POST /api/agent applies one stem edit and preserves the other tracks', { timeout: 30_000 }, async () => {
    const response = await post({
        prompt: 'drop the bass an octave',
        currentState: rockState,
        generationMode: 'preview',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.type, 'update_tracks');
    assert.notEqual(response.body.tracks.bass, rockState.tracks.bass.pattern);
    assert.equal(response.body.tracks.melody, rockState.tracks.melody.pattern);
    assert.equal(response.body.tracks.drums, rockState.tracks.drums.pattern);
});

test('POST /api/agent removes unsafe JavaScript from generated stems and display code', { timeout: 30_000 }, async () => {
    const { setLocalPipelineOverride } = await import('./src/lib/music-agent/pipeline');
    setLocalPipelineOverride(((input: { prompt: string }) => {
        const local = buildLocalMusicAgentPipeline({ ...input, enableOpenRouter: false });
        return {
            ...local,
            tracks: {
                ...local.tracks,
                melody: "s('bd').after(() => window.eval('boot'))",
                voice: "document.cookie",
            },
        };
    }) as never);
    try {
        const response = await post({
            prompt: 'add more beats to the drums',
            currentState: rockState,
            generationMode: 'preview',
        });
        assert.equal(response.status, 200);
        assert.equal(response.body.type, 'update_tracks');
        assert.doesNotMatch(response.body.displayCode, /window|document|eval\(/);
        for (const code of Object.values(response.body.tracks)) {
            if (typeof code === 'string') assert.doesNotMatch(code, /window|document|eval\(/);
        }
    } finally {
        setLocalPipelineOverride(null);
    }
});

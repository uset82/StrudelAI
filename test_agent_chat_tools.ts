import assert from 'node:assert/strict';
import type { SonicSessionState } from './src/types/sonic';
import { buildBassOnlyEdit, isBassOnlyEditRequest } from './src/lib/music-agent/bassEdit';
import { explainStrudelPattern, isPatternExplanationRequest } from './src/lib/music-agent/patternChat';
import { repairPatternSource } from './src/lib/music-agent/patternRepair';

const fixture: Partial<SonicSessionState> = {
    bpm: 96,
    scale: 'C minor',
    isPlaying: false,
    tracks: {
        drums: { id: 'drums', name: 'Drums', pattern: "s('RolandTR909_bd*4')", volume: 0.8, muted: false },
        bass: { id: 'bass', name: 'Bass', pattern: "note('c2 ~ eb2 ~ g1 ~ eb2 ~').s('triangle').lpf(520).gain(0.58)", volume: 0.8, muted: false },
        melody: { id: 'melody', name: 'Melody', pattern: "note('c4 eb4 g4 bb4').s('sine')", volume: 0.7, muted: false },
        voice: { id: 'voice', name: 'Voice', pattern: '', volume: 0.7, muted: false },
        fx: { id: 'fx', name: 'FX', pattern: '', volume: 0.7, muted: false },
    },
} as Partial<SonicSessionState>;

async function main() {
    assert.equal(isPatternExplanationRequest('Explain this Strudel pattern: s("bd sd").fast(2)'), true);
    assert.equal(isPatternExplanationRequest('Make a dusty beat'), false);
    const explanation = explainStrudelPattern('s("bd sd").fast(2)');
    assert.match(explanation, /bass drum/i);
    assert.match(explanation, /fast\(2\)/);

    assert.equal(repairPatternSource('note("c4" .s("sine")'), 'note("c4").s("sine")');
    assert.equal(repairPatternSource('s("bd"'), 's("bd")');

    assert.equal(isBassOnlyEditRequest('Change only the fourth bar of the bass.'), true);
    assert.equal(isBassOnlyEditRequest('Make a funky house track with bass and drums'), false);
    const bass = fixture.tracks!.bass.pattern;
    const edited = buildBassOnlyEdit(bass, 'Change only the fourth bar of the bass.');
    assert.ok(edited && edited !== bass, 'the bass edit must change the line');
    assert.match(edited, /^note\('c2 ~ eb2 ~ g1 ~ bb1 ~'\)\.s\('triangle'\)\.lpf\(520\)\.gain\(0\.58\)$/);
    assert.equal(buildBassOnlyEdit('silence', 'change only the bass'), null);

    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_KEY;
    const { POST } = await import('./src/app/api/agent/route');
    const post = (prompt: string, extra: Record<string, unknown> = {}) => POST(new Request('http://localhost/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, generationMode: 'preview', ...extra }),
    }));

    const chat = await (await post('Explain this Strudel pattern: s("bd sd").fast(2)', { currentCode: 's("bd sd").fast(2)' })).json();
    assert.equal(chat.type, 'chat');
    assert.match(chat.message, /bass drum/i);

    const repair = await (await post('Fix this invalid Strudel pattern: note("c4" .s("sine")', { currentCode: 'note("c4" .s("sine")' })).json();
    assert.equal(repair.type, 'update_tracks');
    assert.equal(repair.tracks.melody, 'note("c4").s("sine")');
    assert.equal(repair.tracks.drums, null);

    const edit = await (await post('Change only the fourth bar of the bass.', {
        currentState: fixture,
        currentCode: `stack(${fixture.tracks!.bass.pattern})`,
    })).json();
    assert.equal(edit.type, 'update_tracks');
    assert.equal(edit.tracks.bass, edited);
    assert.deepEqual(
        { drums: edit.tracks.drums, melody: edit.tracks.melody, voice: edit.tracks.voice, fx: edit.tracks.fx },
        { drums: null, melody: null, voice: null, fx: null },
        'every other track must stay untouched',
    );

    console.log('Agent chat, repair and bass-only edit tests passed.');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});

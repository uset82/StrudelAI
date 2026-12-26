import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { resolveGardenSample, loadGardenSample } from './src/lib/synplant/gardenSamples';
import { STUDIO_SAMPLE_MANIFEST } from './src/lib/audio/studioSoundCatalog';

test('manifest selection uses the same indexed variants and negative-index wraparound as Strudel', async () => {
    const first = resolveGardenSample('aether_rock_kick', 0);
    const second = resolveGardenSample('aether_rock_kick:1');
    assert.equal(first?.url, '/studio-sounds/rock-v1/kick-soft-1.wav');
    assert.equal(second?.url, '/studio-sounds/rock-v1/kick-soft-2.wav');
    assert.deepEqual(resolveGardenSample('AETHER_ROCK_KICK:0', -3), second);
    assert.deepEqual(resolveGardenSample('aether_rock_kick', 5), second);
    assert.equal(resolveGardenSample('aether_rock_kick', 1.51)?.index, 2);
    for (const item of [first!, second!]) {
        const raw = await readFile('public'+item.url);
        const manifest = STUDIO_SAMPLE_MANIFEST.samples.find(x=>item.url.endsWith('/'+x.file));
        assert.equal(createHash('sha256').update(raw).digest('hex'), manifest!.sha256);
    }
});

test('rooted banks use actual pitch and variant; synth aliases and invalid names have no recorded substitute', () => {
    const sample = resolveGardenSample('aether_rock_bass:1', undefined, 'db1');
    assert.equal(sample?.url, '/studio-sounds/rock-v1/bass-db2-accent.wav');
    assert.equal(sample?.playbackRate, 1);
    assert.equal(resolveGardenSample('aether_rock_bass', 1, 25.5)?.playbackRate, 2 ** (0.5/12));
    for (const id of ['sine', 'missing', '/arbitrary-url']) assert.equal(resolveGardenSample(id), null);
    // Drum machines play their own recording, and one that ships with the studio when that can't load.
    for (const id of ['bd', 'sd', 'RolandTR909_hh']) {
        const drum = resolveGardenSample(id);
        assert.match(drum?.url ?? '', /^https:\/\/raw\.githubusercontent\.com\/ritchse\/tidal-drum-machines\/main\//, id);
        assert.match(drum?.fallbackUrl ?? '', /^\/studio-sounds\/rock-v1\//, id);
    }
    assert.equal(resolveGardenSample('aether_rock_bass', 1, 'bad note'), null);
    assert.equal(resolveGardenSample('aether_rock_kick', NaN), null);
});

test('explicit playback shares each decoded file, permits retry and promptly detaches a cancelled caller', async t => {
    const buffer = {} as AudioBuffer;
    let decodes = 0, gets = 0;
    let complete!: () => void;
    const ctx = {state: 'running' as AudioContextState, decodeAudioData:async () => { decodes++; return buffer; }};
    t.mock.method(globalThis,'fetch',async () => {
        gets++;
        if (gets === 1) return new Response(null,{status:503});
        await new Promise<void>(resolve=>{complete=resolve;});
        return new Response(new Uint8Array([1,2,3]));
    });
    assert.equal(await loadGardenSample(ctx,'sine',0),null);
    assert.equal(await loadGardenSample(ctx,'aether_rock_snare',0,undefined,AbortSignal.abort()),null);
    assert.equal(gets,0);
    assert.equal(await loadGardenSample(ctx,'aether_rock_kick',2),null);
    const cancel = new AbortController();
    const early = loadGardenSample(ctx,'aether_rock_kick:2',undefined,undefined,cancel.signal);
    const keep = loadGardenSample(ctx,'aether_rock_kick',2);
    cancel.abort();
    assert.equal(await early,null);
    complete();
    assert.equal((await keep)?.buffer,buffer);
    assert.equal((await loadGardenSample(ctx,'aether_rock_kick',2))?.buffer,buffer);
    assert.equal(gets,2);
    assert.equal(decodes,1);
});

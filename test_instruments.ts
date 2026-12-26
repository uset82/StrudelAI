import assert from 'node:assert/strict';
import test from 'node:test';
import { validateStrudelCode } from './src/agents/StrudelCodeAudioValidationAgent';
import { INSTRUMENTS, INSTRUMENT_NAMES, isInstrument } from './src/lib/audio/instrumentCatalog';
import { readFont, smoothLoop } from './src/lib/audio/instruments';
import { looksLikeSafeStrudelTrack } from './src/lib/music/strudelValidation';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';

test('at least forty everyday instruments each have their own recording', () => {
    const files = INSTRUMENT_NAMES.map(name => INSTRUMENTS.get(name)?.file);
    assert.ok(files.length >= 40, `${files.length} instruments`);
    assert.equal(new Set(files).size, files.length);
    for (const name of ['piano', 'violin', 'cello', 'strings', 'flute', 'trumpet', 'sax', 'nylon_guitar', 'double_bass', 'harp', 'sitar', 'koto']) {
        assert.ok(INSTRUMENT_NAMES.includes(name), name);
    }
});

test('every recording comes from a set whose licence allows it', () => {
    for (const [name, { file, level, release }] of INSTRUMENTS) {
        assert.match(file, /^(?:piano|\d{4}_(?:FluidR3_GM|GeneralUserGS))$/, name);
        assert.ok(level > 0.5 && level < 8 && release > 0, name);
        assert.match(name, /^[a-z][a-z0-9_]*$/, 'SuperDough looks names up in lower case');
    }
    assert.ok(isInstrument('Violin'));
    assert.ok(!isInstrument('triangle') && !isInstrument('constructor'));
});

test('an instrument file is read, never run', async () => {
    const zone = (pitch: number, low: number, high: number, recording: string, more = '') =>
        `{ midi:40 ,originalPitch:${pitch} ,keyRangeLow:${low} ,keyRangeHigh:${high} ,loopStart:4410 ,loopEnd:8820 ,coarseTune:0 ,fineTune:-20 ,sampleRate:44100 ,ahdsr:true ,file:'${recording}' ${more} }`;
    const zones = readFont(`console.log('load'); globalThis.fontRan = true;
        var _tone_0400={ zones:[ ${zone(5700, 0, 57, btoa('low'), '//_tone.Violin\n')} ,${zone(6400, 58, 127, btoa('high'))
            .replace('loopStart:4410', 'loopStart:0')} ] };`);
    assert.equal((globalThis as Record<string, unknown>).fontRan, undefined);
    assert.deepEqual(zones.map(({ low, high, pitch, loop }) => ({ low, high, pitch, loop })), [
        { low: 0, high: 57, pitch: 57.2, loop: [0.1, 0.2] },
        { low: 58, high: 127, pitch: 64.2, loop: undefined },
    ]);
    assert.equal(new TextDecoder().decode(await zones[1].read()), 'high');
});

test('a held note repeats its loop without a click', () => {
    // A rising ramp jumps back from 60 to 20 at the loop's end.
    const samples = Float32Array.from({ length: 100 }, (_, i) => i);
    smoothLoop(samples, 20, 60, 10);
    assert.equal(samples[59], 19, 'The last sample leads into the first');
    assert.equal(samples[49], 49, 'Everything before the blend is untouched');
    const steps = Array.from({ length: 10 }, (_, i) => Math.abs(samples[50 + i] - samples[49 + i]));
    assert.ok(Math.max(...steps) < 5, 'The blend itself is gradual: ' + steps);
});

test('the studio accepts instrument names and still refuses invented ones', async () => {
    const melody = (sound: string) => `note("c4 e4 g4").s("${sound}")`;
    for (const name of ['violin', 'nylon_guitar', 'gm_koto', 'piano']) {
        assert.ok(validateStrudelDraft(melody(name)).ok, name);
        assert.ok(looksLikeSafeStrudelTrack(melody(name)), name);
        const report = await validateStrudelCode(melody(name));
        assert.deepEqual(report.errors.filter(({ type }) => type === 'sample_not_found'), [], name);
    }
    assert.ok(!validateStrudelDraft(melody('plucked_moon_harp')).ok);
    assert.ok(!looksLikeSafeStrudelTrack(melody('plucked_moon_harp')));
});

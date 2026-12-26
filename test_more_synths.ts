import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BREAKS, breakUrl, CONSOLE_SYNTHS, type BreakId } from './src/lib/audio/moreSoundCatalog';
import { bandOf, drawWavetable, FRAME_SIZE, wavOf, WAVETABLES } from './src/lib/audio/wavetables';
import { closestSound } from './src/lib/studio/soundNames';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { strudelDraftPattern } from './src/lib/studio/strudelDraftRuntime';
import { isPlayableSound } from './src/lib/studio/strudelVocabulary';

const decibels = (samples: ArrayLike<number>) => 10 * Math.log10(Array.from(samples).reduce((sum, v) => sum + v * v, 0) / samples.length);
/** How much of a wave sits in harmonic `h`. */
function strength(wave: Float32Array, h: number) {
    let cos = 0, sin = 0;
    wave.forEach((v, i) => { const angle = 2 * Math.PI * h * i / wave.length; cos += v * Math.cos(angle); sin += v * Math.sin(angle); });
    return Math.hypot(cos, sin) * 2 / wave.length;
}

test('every wavetable moves, keeps its loudness, and stays clean on high notes', () => {
    for (const name of Object.keys(WAVETABLES)) for (const hz of [41, 440, 3520]) {
        const table = drawWavetable(name, bandOf(hz)), frames = Array.from({ length: table.length / FRAME_SIZE }, (_, i) => table.subarray(i * FRAME_SIZE, (i + 1) * FRAME_SIZE));
        const levels = frames.map(decibels);
        assert.ok(Math.min(...levels) > -11.5 && Math.max(...levels) < -5.9, `${name} at ${hz} Hz: ${Math.min(...levels)} to ${Math.max(...levels)} dB`);
        assert.ok(table.every(v => Math.abs(v) < 1), name);
        // Nothing above 22 kHz, or it would come back as noise.
        for (const frame of [frames[0], frames[20], frames.at(-1)!]) {
            for (const h of [1, 2, 5].map(more => Math.floor(22_100 / hz) + more)) assert.ok(strength(frame, h) < 1e-4, `${name} at ${hz} Hz has harmonic ${h}`);
        }
        const change = decibels(frames[0].map((v, i) => v - frames.at(-1)![i]));
        if (hz < 3000) assert.ok(change > -30, `${name} at ${hz} Hz changes by ${change} dB`);
    }
});

test('a table reaches SuperDough as a WAV file', async () => {
    const table = drawWavetable('wt_basic', 3), file = new DataView(await wavOf(table).arrayBuffer());
    assert.deepEqual([0, 8, 12, 36].map(at => String.fromCharCode(...[0, 1, 2, 3].map(i => file.getUint8(at + i)))), ['RIFF', 'WAVE', 'fmt ', 'data']);
    assert.equal(file.getUint32(40, true), table.length * 2);
    // The first frame is a sine: it peaks a quarter of the way through.
    assert.ok(Math.abs(file.getInt16(44 + FRAME_SIZE / 4 * 2, true) / 32767 - 0.707) < 0.01);
});

test('each break lasts two bars, and a cut on the grid catches the whole stroke', () => {
    for (const name of Object.keys(BREAKS) as BreakId[]) {
        const file = readFileSync('public' + breakUrl(name)), samples = Array.from({ length: (file.length - 44) / 2 }, (_, i) => file.readInt16LE(44 + i * 2) / 32768);
        const eighth = 60 / BREAKS[name].bpm / 2 * 44100;
        assert.ok(Math.abs(samples.length - 16 * eighth) <= 1, name);
        assert.ok(Math.abs(decibels(samples) + 16) < 0.2, name);
        // Kick or snare on the four beats of both bars.
        for (const beat of [0, 2, 8, 10]) {
            const cut = Math.round(beat * eighth), before = decibels(samples.slice(cut ? cut - 200 : samples.length - 200, cut || undefined)), after = decibels(samples.slice(cut, cut + 1200));
            assert.ok(after > before + 12, `${name}, eighth ${beat}: ${before.toFixed(1)} dB before, ${after.toFixed(1)} dB after`);
        }
    }
});

test('assistants may write jungle, chiptunes, acid and moving waves', () => {
    const events = (code: string) => strudelDraftPattern<{ queryArc(from: number, to: number): { value: Record<string, unknown> }[] }>(code).queryArc(0, 1).map(({ value }) => value);
    for (const code of [
        's("break_jungle").splice(16, "0 1 2 5 4 3 6 7").hpf(80)', 's("break_funk").loopAt(2)', 's("break_big").fit().chop(16).sometimesBy(.3, x => x.speed(-1))',
        'note("c5 e5 g5 c6").s("z_square").pitchJump(600).pitchJumpTime(.05).release(.05)', 's("z_noise*8").decay(.05).sustain(0).zcrush(.1)',
        'note("c2*8").s("wt_growl").wt(sine.slow(4)).warp(.3).warpmode("fold").unison(3)', 'note("a1*4").s("wt_basic").wtenv(.6).wtdecay(.2).wtshape("saw").wtrate(4)',
        'note("c2 eb2 c3 c2").s("sawtooth").acidenv("<.4 .9>").lpq(14)',
    ]) {
        const checked = validateStrudelDraft(code);
        assert.ok(checked.ok, `${code}: ${!checked.ok && checked.diagnostics[0].message}`);
        assert.ok(events(code).length > 0, code);
    }
    const [acid] = events('note("c2").s("sawtooth").acidenv(.8)');
    assert.deepEqual([acid.cutoff, Math.round(Number(acid.lpenv) * 10) / 10, acid.lpdecay, acid.lpsustain], [100, 7.2, .12, .2]);
    // Eight of the sixteen parts, each a sixteenth of the recording long.
    assert.deepEqual(events('s("break_jungle").splice(16, "0 9")').map(({ begin, end }) => [begin, end]), [[0, 1 / 16], [9 / 16, 10 / 16]]);
    assert.equal(validateStrudelDraft('s("zzfx").zzfx([1, 0, 220])').ok, false);
    assert.equal(validateStrudelDraft('note("c2").s("wt_growl").warpmode("sideways")').ok, false);
});

test('the names people know lead to the new sounds', () => {
    for (const name of [...Object.keys(BREAKS), ...Object.keys(WAVETABLES), ...CONSOLE_SYNTHS]) assert.ok(isPlayableSound(name), name);
    assert.deepEqual(['amencutup', 'breaks165', 'amen', 'chiptune', 'wt_growll', 'jungle_break'].map(closestSound), ['break_jungle', 'break_jungle', 'break_jungle', 'z_square', 'wt_growl', 'break_jungle']);
});

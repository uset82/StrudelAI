import assert from 'node:assert/strict';
import test from 'node:test';
import { readSound, type SoundReading } from '@/lib/audio/loudness';
import type { InstrumentType } from '@/types/sonic';
import { judgeRehearsal, loudestOf, readRehearsal, Rehearsals, rehearsalSummary, stemGains, type Levels, type RenderedCheck } from '@/lib/studio/rehearse';

const RATE = 48_000;
const tone = (hz: number, level = 1, seconds = 2, rate = RATE) => Float32Array.from({ length: rate * seconds }, (_, i) => level * Math.sin(2 * Math.PI * hz * i / rate));
const near = (actual: number, expected: number, within: number, message?: string) => assert.ok(Math.abs(actual - expected) <= within, `${message ?? 'level'}: ${actual}, expected ${expected}`);

test('loudness follows the broadcast standard at any sample rate', async () => {
    for (const rate of [44_100, 48_000, 96_000]) {
        // ITU-R BS.1770: a full-scale 997 Hz sine on one side of a stereo sound reads -3.01, on both sides 0.
        const sine = tone(997, 1, 2, rate), rest = new Float32Array(sine.length);
        near((await readSound([{ channels: [sine, rest] }], rate)).loudness, -3, .1, `${rate}, one side`);
        near((await readSound([{ channels: [sine, sine] }], rate)).loudness, 0, .1, `${rate}, both sides`);
        near((await readSound([{ channels: [sine, sine], gain: .1 }], rate)).loudness, -20, .1, 'a tenth of the level');
    }
    const silence = await readSound([{ channels: [new Float32Array(RATE), new Float32Array(RATE)] }], RATE);
    assert.deepEqual([silence.loudness, silence.peak, silence.low, silence.high], [-70, -70, -70, -70]);
    // A rest doesn't make music softer, and a very short sound can still be read.
    const half = new Float32Array(RATE * 6);
    half.set(tone(997), RATE);
    near((await readSound([{ channels: [half, half] }], RATE)).loudness, 0, 1.2, 'with rests');
    near((await readSound([{ channels: [tone(997, 1, 1).subarray(0, 4800)] }], RATE)).loudness, -9, .3, 'a tenth of a second');
});

test('lows, mids and highs, and a mix of parts at their own faders', async () => {
    const bands = async (hz: number) => { const { low, mid, high } = await readSound([{ channels: [tone(hz, .5)] }], RATE); return [low, mid, high]; };
    const [bass, voice, hats] = [await bands(60), await bands(1000), await bands(10_000)];
    assert.ok(bass[0] > bass[1] + 15 && bass[0] > bass[2] + 40, `60 Hz: ${bass}`);
    assert.ok(voice[1] > voice[0] + 15 && voice[1] > voice[2] + 15, `1 kHz: ${voice}`);
    assert.ok(hats[2] > hats[1] + 10 && hats[2] > hats[0] + 40, `10 kHz: ${hats}`);
    const a = tone(300, .4), b = tone(470, .4), sum = a.map((v, i) => v * .5 + b[i] * 2);
    assert.deepEqual(await readSound([{ channels: [a, a], gain: .5 }, { channels: [b, b], gain: 2 }], RATE), await readSound([{ channels: [sum, sum] }], RATE));
});

const reading = (loudness: number, peak = -6): SoundReading => ({ loudness, peak, low: -20, mid: -20, high: -30 });
const levels = (mix: number, stems: Partial<Record<InstrumentType, number>> = {}, peak = -3): Levels & { key: string | null } =>
    ({ mix: reading(mix, peak), stems: Object.fromEntries(Object.entries(stems).map(([stem, value]) => [stem, reading(value)])), key: null });

test('a jump in level is a problem, of the mix or of a stem people hear', () => {
    const heard = levels(-15, { drums: -17, bass: -21, melody: -22, fx: -40 });
    const judge = (next: ReturnType<typeof levels>) => judgeRehearsal(next, heard);
    assert.deepEqual(judge(levels(-9, { drums: -11, bass: -15, melody: -22 })).problems.map(({ text }) => text), ['6 dB louder than anything so far (-9 LUFS): drums 6 dB and bass 6 dB.']);
    assert.deepEqual(judge(levels(-9.1, { drums: -11.1 })).problems, [], 'just under 6 dB');
    assert.deepEqual(judge(levels(-13, { drums: -17, bass: -21, melody: -15 })).problems, [{ kind: 'level', trackId: 'melody', text: 'Louder than anything so far: melody 7 dB.' }]);
    assert.deepEqual(judge(levels(-15, { drums: -17, fx: -30 })).problems, [], 'a soft effect may rise, it stays in the background');
    assert.deepEqual(judge(levels(-14, { drums: -17, voice: -16 })).problems, [], 'a new stem has nothing to be compared with');
    assert.deepEqual(judge(levels(-14, { drums: -17, fx: -20 })).problems, [], 'a stem nobody could hear is brought into the mix');
    assert.deepEqual(judge(levels(-26, { drums: -26 })), { problems: [], notes: ['11 dB quieter than the loudest part so far.'] });
    assert.deepEqual(judge(levels(-15.4)).notes, ['As loud as the loudest part so far.']);
    // Without anything to compare with, only the limiter counts.
    assert.deepEqual(judgeRehearsal(levels(-4), null), { problems: [], notes: [] });
    assert.deepEqual(judgeRehearsal(levels(-4, {}, 5.2), null).problems.map(({ text }) => text), ['Peaks 6.2 dB above the limiter, which will squash the hits. Lower the gains.']);
});

test('missing sounds are named once, with the closest name the studio has', () => {
    const { problems, notes } = judgeRehearsal(levels(-15), null, {
        missing: { silent: ['bdd', 'violin'], standIn: ['flute', 'cello'] }, known: name => name === 'violin',
        errors: ['sound bdd not found! Is it loaded?', 'This pattern does not support the method lpff().'],
    });
    assert.deepEqual(problems.map(({ kind }) => kind), ['sound', 'sound', 'error']);
    assert.match(problems[0].text, /bdd.*\bbd\b/);
    assert.equal(problems[1].text, 'The recording of violin could not be loaded.');
    assert.deepEqual(notes, ['A synth plays flute and cello: the recording could not be loaded.']);
});

test('keys that share few notes are worth a note, relatives and neighbours are not', () => {
    const from = { ...levels(-15), key: 'C minor' };
    const note = (key: string) => judgeRehearsal({ ...levels(-15), key }, from).notes.filter(text => /key moves/.test(text));
    for (const key of ['C minor', 'Eb major', 'G minor', 'F minor', 'Bb major']) assert.deepEqual(note(key), [], key);
    assert.deepEqual(note('E minor'), ['The key moves from C minor to E minor, which share few notes.']);
    assert.equal(note('F# minor').length, 1);
});

test('the faders, mutes and solos decide what counts', async () => {
    const strip = { volume: 1, muted: false, solo: false }, mix = { drums: strip, bass: strip, melody: strip, voice: strip, fx: strip, master: strip };
    assert.deepEqual(stemGains({ ...mix, drums: { ...strip, volume: .5 }, bass: { ...strip, muted: true }, master: { ...strip, volume: .8 } }), { drums: .4, bass: 0, melody: .8, voice: .8, fx: .8 });
    assert.deepEqual(stemGains({ ...mix, melody: { ...strip, solo: true } }), { drums: 0, bass: 0, melody: 1, voice: 0, fx: 0 });
    assert.deepEqual(Object.values(stemGains({ ...mix, master: { ...strip, muted: true } })), [0, 0, 0, 0, 0]);
    const kick = tone(100, .5), lead = tone(1000, .5);
    const read = await readRehearsal({ rate: RATE, stems: { drums: [kick, kick], melody: [lead, lead] }, notes: [], errors: [] }, { drums: 0, bass: 1, melody: 1, voice: 1, fx: 1 });
    assert.equal(read.stems.drums?.loudness, -70);
    assert.equal(read.mix.loudness, read.stems.melody?.loudness);
    assert.deepEqual(judgeRehearsal(read, null).notes, ["drums can't be heard in these bars."]);
    assert.deepEqual(loudestOf(levels(-20, { drums: -30, bass: -20 }), levels(-18, { drums: -22, bass: -25 })), { mix: reading(-18, -3), stems: { drums: reading(-22), bass: reading(-20) } });
});

test('a score is compared with the loudest that has played, one rehearsal at a time', async () => {
    const rendered: string[] = [];
    let running = 0;
    const loud: Record<string, number> = { now: .1, louder: .15, jump: .4, broken: 0 };
    const rehearsals = new Rehearsals({
        gains: () => ({ drums: 1, bass: 1, melody: 1, voice: 1, fx: 1 }),
        render: async ({ code, from, bars }): Promise<RenderedCheck> => {
            assert.equal(++running, 1, 'never two at once');
            await new Promise(resolve => setTimeout(resolve, 2));
            running--;
            rendered.push(`${code} ${from}+${bars}`);
            if (code === 'broken') throw Error('No audio');
            const sound = tone(997, loud[code]);
            return { rate: RATE, stems: { melody: [sound, sound] }, notes: [], errors: [], missing: { silent: [], standIn: [] } };
        },
    });
    const at = (code: string, from: number) => ({ code, from, secondsPerBar: 2 });
    const [soft, jump] = await Promise.all([rehearsals.check(at('louder', 8), at('now', 3)), rehearsals.check(at('jump', 12), at('now', 3))]);
    assert.deepEqual(rendered, ['now 3+4', 'louder 8+4', 'jump 12+4'], 'What plays now is read once');
    assert.equal(rehearsalSummary(soft), 'No problems. -16 LUFS (melody -16). 3.5 dB louder than the loudest part so far.');
    assert.match(rehearsalSummary(jump), /^12 dB louder than anything so far \(-8 LUFS\): melody 12 dB\.$/);
    // Once the louder score has played, the jump is smaller. After a stop there is nothing to compare with.
    rehearsals.played('louder');
    assert.match(rehearsalSummary(await rehearsals.check(at('jump', 16), at('louder', 8))), /^8\.5 dB louder/);
    await assert.rejects(rehearsals.check(at('broken', 0)), /No audio/);
    assert.deepEqual((await rehearsals.check(at('now', 0), at('now', 0))).notes, [], 'The score that plays now is not compared with itself');
    rehearsals.reset();
    assert.deepEqual((await rehearsals.check(at('jump', 0))).problems, []);
    assert.deepEqual((await rehearsals.check(at('now', 0), at('broken', 0))).problems, [], 'If the playing score cannot be read, the next one is judged alone');
});

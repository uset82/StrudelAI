// A jungle score with a cut-up break, a chiptune, moving wavetables and an acid line all play, in tune and in time.
//   node tools/test-more-synths-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { brightness, loudness, recordStems, runScore, tuning } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const TABLES = ['wt_basic', 'wt_pulse', 'wt_bright', 'wt_vowel', 'wt_organ', 'wt_glass', 'wt_growl', 'wt_fold', 'wt_bits'];
const hertz = midi => 440 * 2 ** ((midi - 69) / 12);
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const complaints = [];
page.on('console', message => { if (/\[query\]|\[\w+\] (error|skip)|not found|could not load|still loading|is not a function/i.test(message.text())) complaints.push(message.text().slice(0, 200)); });
try {
    await page.goto(origin + '/?room=more-synths-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });

    // Jungle. Parts 0, 2 and 6 of the break begin with a kick or a snare, so each step of this bar begins with a stroke.
    await runScore(page, { drums: 's("break_jungle").splice(16, "0 2 0 2 6 0 2 0")', bass: 'note("c2*2").s("wt_growl").wt(.6).clip(.9)' }, 165);
    const jungle = await recordStems(page, ['drums', 'bass'], 2), eighth = jungle.seconds / 8;
    assert.ok(Math.abs(jungle.seconds - 240 / 165) < 0.02, `A bar lasts ${jungle.seconds} s`);
    const drums = jungle.bar('drums', 0, 2), loud = at => loudness(drums.subarray(Math.round(at * jungle.rate), Math.round((at + 0.006) * jungle.rate)));
    const strokes = Array.from({ length: 15 }, (_, i) => {
        // Where the level jumps most, near the step.
        const near = i * eighth + eighth, times = Array.from({ length: 81 }, (_, k) => near + (k - 40) / 1000);
        return (times.reduce((best, at) => loud(at) - loud(at - 0.006) > loud(best) - loud(best - 0.006) ? at : best) - near) * 1000;
    });
    assert.ok(strokes.filter(ms => Math.abs(ms) < 8).length >= 13, `Strokes away from the grid, in ms: ${strokes.map(ms => ms.toFixed(0)).join(' ')}`);
    assert.ok(loudness(drums) > -40 && loudness(jungle.bar('bass', 0, 2)) > -40, 'Both stems are heard');

    // Chiptune: four notes a bar, each a clean square wave on its pitch.
    const chip = [72, 76, 79, 84];
    await runScore(page, { drums: 's("z_noise*8").decay(.04).sustain(0).gain(.5)', bass: 'note("c3 g2").s("z_triangle")', melody: `note("${chip.join(' ')}").s("z_square").release(.02).clip(.9)` }, 150);
    const chiptune = await recordStems(page, ['drums', 'bass', 'melody'], 1);
    const tuned = chip.map((midi, i) => tuning(chiptune.bar('melody', i / 4 + 0.03, 0.18), chiptune.rate, hertz(midi)));
    assert.ok(tuned.every(({ cents }) => Math.abs(cents) < 10), `Chiptune is off by ${tuned.map(({ cents }) => cents.toFixed(1))} cents`);
    assert.ok(['drums', 'bass', 'melody'].every(stem => loudness(chiptune.bar(stem, 0)) > -45), 'Every chiptune stem is heard');

    // One bar for each wavetable, low notes and high ones.
    for (const midi of [45, 88]) {
        await runScore(page, { melody: `note("${midi}*2").s("<${TABLES.join(' ')}>").wt("0 1").clip(.95)` }, 200);
        const moving = await recordStems(page, ['melody'], TABLES.length);
        TABLES.forEach((_, i) => {
            const name = TABLES[(moving.first + i) % TABLES.length], parts = [0.03, 0.53].map(at => moving.bar('melody', i + at, 0.4));
            const heard = parts.map(part => ({ ...tuning(part, moving.rate, hertz(midi)), level: loudness(part) }));
            const text = `${name} on ${midi}: ` + heard.map(({ cents, harmonic, level }) => `${cents.toFixed(1)} cents, ${(100 * harmonic).toFixed(1)}% in tune, ${level.toFixed(1)} dB`).join(' | ');
            assert.ok(heard.every(({ level }) => level > -28), text);
            assert.ok(heard.every(({ harmonic }) => harmonic > 0.97), text);
        });
    }

    // The acid filter snaps open and closes again.
    await runScore(page, { bass: 'note("c2*4").s("sawtooth").acidenv(.7).lpq(8).clip(.95)' }, 120);
    const acid = await recordStems(page, ['bass'], 1);
    const [opened, closed] = [0.005, 0.18].map(at => brightness(acid.bar('bass', at, 0.025), acid.rate));
    assert.ok(opened > 1.8 * closed, `The filter goes from ${opened.toFixed(0)} to ${closed.toFixed(0)} Hz`);
    assert.deepEqual(complaints, [], 'Strudel must not complain');
    console.log('Jungle, chiptune, nine wavetables and an acid line: all heard, on time and in tune.');
} finally { await qa.close(); }

// The AI's ears: in a mix with a buried bass, a client of the official tool finds the problem in the take status alone,
// rehearses a fix, plays it and hears that it worked. No recording is made. It needs a server with AETHER_HOSTED_PAIRING=1.
//   node tools/test-ears-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { isHosted, pairPerformer } from './studio-ai-client.mjs';
import { runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
if (!await isHosted(origin)) { console.log('Ears: skipped, the official tool is off on this server.'); process.exit(0); }
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [];
const text = ({ mix, stems, key, dropouts, seconds }) => `${seconds} s, ${mix.loudness} LUFS, ${key}, dropouts ${dropouts}; ` + Object.entries(stems).map(([stem, { loudness, clear }]) => `${stem} ${loudness} LUFS, clear ${clear}%`).join(', ');

try {
    await page.goto(origin + '/?room=ears-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const bass = gain => `note("<c2 c2 eb2 g1>*8").s("sawtooth").lpf(500).clip(.9).gain(${gain})`;
    await runScore(page, {
        drums: 'stack(s("RolandTR909_bd*4").gain(.8), s("RolandTR909_hh*8").gain(.3))', bass: bass(.06),
        melody: 'note("<[c4,eb4,g4] [ab3,c4,eb4]>").s("triangle").clip(1).gain(.35)',
    }, 124);
    const { tool, outcome } = await pairPerformer(page, origin, 'Ears');
    const hear = async () => {
        // Everything older than the last 8 seconds is forgotten.
        for (let i = 0; i < 6; i++) { await tool('hosted_take_status'); await page.waitForTimeout(1600); }
        const { hearing } = await tool('hosted_take_status');
        notes.push(text(hearing), ...hearing.notes);
        return hearing;
    };
    const before = await hear();
    assert.equal(before.notes.length, 1);
    assert.match(before.notes[0], /^bass is hard to hear: .*mostly by drums\.$/);
    assert.equal(before.key, 'C minor');

    // What a client does with it, from the numbers alone: bring the bass to 8 dB below the mix, listen in private, play it.
    const gain = Number((.06 * 10 ** ((before.mix.loudness - 8 - before.stems.bass.loudness) / 20)).toFixed(3)), edits = [{ trackId: 'bass', source: bass(gain) }];
    await outcome((await tool('hosted_perform', { label: 'Listen to the fix', edits, rehearse: true })).requestId);
    const { rehearsals: [rehearsal] } = await tool('hosted_take_status');
    notes.push(`gain .06 -> ${gain}, rehearsed: ${rehearsal.mix.loudness} LUFS, bass ${rehearsal.stems.bass.loudness}, problems: ${JSON.stringify(rehearsal.problems)}`);
    assert.equal(rehearsal.stems.bass.loudness > before.stems.bass.loudness + 10, true);
    assert.deepEqual(rehearsal.problems, [], 'Bringing back a stem nobody heard is no jump');
    // Outside a take a score plays at once, after its rehearsal. A mix twice as loud is held back.
    const loud = await outcome((await tool('hosted_perform', { label: 'Too much', edits: [{ trackId: 'drums', source: 's("RolandTR909_bd*4").gain(2.4)' }] })).requestId);
    assert.deepEqual([loud.status, loud.reason?.slice(0, 10)], ['expired', 'Held back:'], JSON.stringify(loud));
    const played = await outcome((await tool('hosted_perform', { label: 'Bass up', edits })).requestId);
    assert.equal(played.status, 'completed', JSON.stringify(played));
    const after = await hear();
    assert.deepEqual(after.notes, []);
    assert.ok(after.stems.bass.clear > 40, `The bass is clear now: ${after.stems.bass.clear}%`);
    for (const stem of ['drums', 'bass', 'melody']) for (const part of ['loudness', 'low', 'mid']) {
        const [live, silent] = [after.stems[stem][part], rehearsal.stems[stem][part]], { low, mid, high } = after.stems[stem];
        // A note right at the edge of a band leaks a little into the next one. What counts is where the stem is strong.
        if (part === 'loudness' || live > Math.max(low, mid, high) - 10) assert.ok(Math.abs(live - silent) < 2, `${stem}, ${part}: ${live} live, ${silent} rehearsed`);
    }
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404/.test(line)), []);
    console.log(`Ears: pass\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}

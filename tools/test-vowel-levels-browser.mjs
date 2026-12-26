// The five vowels sing every note of two octaves at one level: no chord jumps out, none disappears.
//   node tools/test-vowel-levels-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser } from './garden3d-browser.mjs';

const VOWELS = ['a', 'e', 'i', 'o', 'u'], FIRST = 48, NOTES = 25;
const pitches = Array.from({ length: NOTES }, (_, i) => FIRST + i);
const source = `stack(
  // MELODY
  note("<${pitches.join(' ')}>").struct("x*5").s("sawtooth").vowel("${VOWELS.join(' ')}").gain(.4).attack(.005).release(.01)
)`;
const qa = await launchGardenBrowser({ origin: process.argv[2] ?? 'http://127.0.0.1:3163', disableWebGL: true });
const { page } = qa;
try {
    await page.addInitScript(source => {
        const room = new URLSearchParams(location.search).get('room');
        if (room) localStorage.setItem('strudelai:source:v1:' + room + ':drafts', JSON.stringify({
            active: 'workspace', items: [{ id: 'workspace', label: 'Workspace draft', source, revision: 1 }],
        }));
        window.qaNotes = [];
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (when, ...rest) {
            if (this.type === 'sawtooth') window.qaNotes.push({ at: when, note: Math.round(69 + 12 * Math.log2(this.frequency.value / 440)) });
            return start.call(this, when, ...rest);
        };
    }, source);
    await qa.open('code', { width: 1672, height: 941 });
    const bpm = page.getByLabel('Live session tempo in beats per minute');
    await bpm.fill('200');
    await bpm.press('Enter');
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    // Read each note on the melody's own output, in the last part of its fifth of the bar: the filters have settled by then.
    await page.waitForFunction(() => window.getStudioOrbitOutput?.(98) && window.qaNotes.length, undefined, { timeout: 20_000 });
    const levels = await page.evaluate(async ({ vowels, notes }) => {
        const output = window.getStudioOrbitOutput(98), context = output.context;
        const code = `registerProcessor('qa-level', class extends AudioWorkletProcessor {
            process([[left]]) { if (left) { let sum = 0; for (const x of left) sum += x * x; this.port.postMessage([currentTime, sum / left.length]); } return true; }
        })`;
        await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        const meter = new AudioWorkletNode(context, 'qa-level'), blocks = [];
        meter.port.onmessage = event => blocks.push(event.data);
        output.connect(meter);
        // The note that was playing when the meter joined is measured on its next turn, a whole round later.
        const from = context.currentTime + .2, until = () => window.qaNotes.filter(note => note.at > from);
        while (until().length < (notes + 1) * vowels.length) await new Promise(done => setTimeout(done, 100));
        await new Promise(done => setTimeout(done, 1500));
        const heard = until().toSorted((a, b) => a.at - b.at);
        const first = heard.findIndex((note, i) => i && note.note !== heard[i - 1].note);
        return heard.slice(first, first + notes * vowels.length).map(({ at, note }, i, list) => {
            const duration = (list.at(-1).at - list[0].at) / (list.length - 1);
            const settled = blocks.filter(([time]) => time > at + duration * .5 && time < at + duration * .9);
            return { note, vowel: vowels[i % vowels.length], blocks: settled.length, db: 10 * Math.log10(settled.reduce((sum, [, power]) => sum + power, 0) / settled.length + 1e-12) };
        });
    }, { vowels: VOWELS, notes: NOTES });
    assert.ok(levels.every((level, i) => level.note === levels[i - i % VOWELS.length].note), 'Five vowels on each note');

    const missing = levels.filter(level => level.blocks < 5);
    assert.deepEqual(missing, [], 'Every note must be measured');
    const spread = list => Math.max(...list) - Math.min(...list);
    const perNote = pitches.map(note => ({ note, db: spread(levels.filter(level => level.note === note).map(level => level.db)) }));
    const worst = perNote.reduce((a, b) => a.db > b.db ? a : b);
    const overall = spread(levels.map(level => level.db));
    console.log(`${levels.length} notes. Between the five vowels: at most ${worst.db.toFixed(1)} dB (MIDI note ${worst.note}). Over all notes: ${overall.toFixed(1)} dB.`);
    assert.ok(worst.db <= 4, 'On any note, the five vowels must be within 4 dB of each other');
    assert.ok(overall <= 6, 'No note of the two octaves may jump out');
} finally { await qa.close(); }

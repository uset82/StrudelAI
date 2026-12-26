// Runs the Code, take, mixer and sound tests in hidden browsers against one server, three at a time. Run them all after a
// change to takes, the mixer, the tempo or the sounds: a fault often shows up in a test for something else.
// A test that fails is repeated alone, because one that measures sound can miss a limit while others use the computer.
//   node tools/run-browser-tests.mjs http://127.0.0.1:3163 [part of a name ...]
import { spawn } from 'node:child_process';
import { loopbackOrigin } from './garden3d-browser.mjs';

const TESTS = `approvals-get-through-browser beat-moves-browser channel-strip-audio channel-strips-browser code-duck-browser
    code-view-height deck-jumps-browser ears-browser every-stem-sounds-browser first-beat-browser full-strudel-browser
    instruments-browser live-take-audio live-take-bar-one live-take-first-notes live-take-hidden-tab live-take-panel living-arrangement-browser meter-browser
    missing-sound-browser more-synths-browser own-sounds-browser rehearsal-browser song-key-browser sound-finder-browser
    tempo-browser tunings-browser voice-lab-browser vowel-levels-browser way-back-browser`.split(/\s+/);
const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163'), wanted = process.argv.slice(3);
const waiting = TESTS.filter(name => !wanted.length || wanted.some(part => name.includes(part))), again = [], failed = [], count = waiting.length;

const run = name => new Promise(resolve => {
    const began = Date.now(), test = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', `tools/test-${name}.mjs`, origin], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [test.stdout, test.stderr]) stream.on('data', text => { output += text; });
    test.on('close', code => resolve({ passed: code === 0, output, seconds: Math.round((Date.now() - began) / 1000) }));
});
const say = (word, name, seconds) => console.log(`${word}  ${String(seconds).padStart(3)} s  ${name}`);

await Promise.all([1, 2, 3].map(async () => {
    for (let name = waiting.shift(); name; name = waiting.shift()) {
        const { passed, seconds } = await run(name);
        say(passed ? 'pass ' : 'again', name, seconds);
        if (!passed) again.push(name);
    }
}));
for (const name of again) {
    const { passed, output, seconds } = await run(name);
    say(passed ? 'alone' : 'FAIL ', name, seconds);
    if (!passed) { failed.push(name); console.log(output.trim().split(/\r?\n/).slice(-30).join('\n')); }
}
console.log(`${count} tests: ${count - again.length} passed together, ${again.length - failed.length} only when repeated alone, ${failed.length} failed${failed.length ? `: ${failed.join(', ')}` : ''}`);
process.exitCode = failed.length ? 1 : 0;

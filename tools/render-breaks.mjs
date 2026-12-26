// Plays the studio's drum breaks on its recorded rock kit and writes them as loops of two bars.
//   node tools/render-breaks.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RATE = 44100, STEPS = 32;
const sounds = new URL('../public/studio-sounds/', import.meta.url);
/** X loud, x medium, o a ghost note. Swing: how much of an eighth note its first half takes. */
const BREAKS = {
    break_jungle: { bpm: 165, swing: 0.5, drive: 2.6, room: 0.22,
        kick: 'X..x....x.x....x X.x......x....x.', snare: '....X..o.o..X..o ....X..o.o.o..Xo', hat: 'x.x.x.x.x.x.x.x. x.x.x.x.x.x.x.xo' },
    break_funk: { bpm: 104, swing: 0.52, drive: 1.8, room: 0.14,
        kick: 'X.x....x..x..x.. X.x.....x.x....x', snare: '....X..o.o..X..o .o..X..o.o.oX.o.', hat: 'xoxoxoxoxoxoxoxo xoxoxoxoxox.xoXo' },
    break_hiphop: { bpm: 90, swing: 0.58, drive: 2.2, room: 0.18,
        kick: 'X......x..x..... X..x......xx....', snare: '....X......oX... ....X..o....X..o', hat: 'X.x.X.xoX.x.X.x. X.x.X.x.X.xoX.x.' },
    break_big: { bpm: 132, swing: 0.5, drive: 3.2, room: 0.26,
        kick: 'X.....x...X..... X..x....x.X...x.', snare: '....X.......X... ....X..o....X.o.', hat: 'x.X.x.X.x.X.x.X. x.X.x.X.x.X.x.X.' },
};
/** Which recordings, and how loud, for each stroke. */
const STROKES = {
    kick: { X: ['accent', 1], x: ['soft', 1.05], o: ['soft', 0.6] },
    snare: { X: ['accent', 1.25], x: ['soft', 1.2], o: ['soft', 0.5] },
    hat: { X: ['accent', 1.35], x: ['soft', 2.1], o: ['soft', 1.1] },
};

function random(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
function recording(name) {
    const file = readFileSync(new URL('rock-v1/' + name + '.wav', sounds)), at = file.indexOf('data') + 8;
    return Float64Array.from({ length: Math.floor((file.length - at) / 2) }, (_, i) => file.readInt16LE(at + i * 2) / 32768);
}

/** Sounds that ring past the end of the loop go on at its beginning, so it repeats without a gap. */
function render({ bpm, swing, drive, room, ...parts }, seed) {
    const chance = random(seed), step = 60 / bpm / 4 * RATE, length = Math.round(step * STEPS), dry = new Float64Array(length);
    for (const [drum, strokes] of Object.entries(STROKES)) [...parts[drum].replace(' ', '')].forEach((stroke, i) => {
        if (stroke === '.') return;
        const [touch, level] = strokes[stroke], sound = recording(`${drum}-${touch}-${chance() < 0.5 ? 1 : 2}`);
        // Never early: a cut on the grid has to catch the whole attack.
        const late = (i % 2) * (swing - 0.5) * 2 * step + (i % 4 ? chance() * 0.004 * RATE : 0), loud = level * (0.92 + chance() * 0.16);
        const start = Math.round(i * step + late), next = drum === 'hat' ? step * 2.2 : sound.length;
        for (let n = 0; n < Math.min(sound.length, next); n++) dry[(start + n) % length] += sound[n] * loud * Math.min(1, (next - n) / (step * 0.5));
    });
    // A small, dark room: noise that dies away within a third of a second.
    const echo = Array.from({ length: 70 }, () => ({ at: Math.round((0.004 + 0.3 * chance() ** 1.5) * RATE), sign: chance() < 0.5 ? -1 : 1 }));
    const wet = new Float64Array(length);
    for (const { at, sign } of echo) { const level = sign * room * Math.exp(-at / RATE / 0.09); for (let n = 0; n < length; n++) wet[(n + at) % length] += dry[n] * level; }
    let dark = 0;
    for (let pass = 0; pass < 2; pass++) for (let n = 0; n < length; n++) { dark += (wet[n] - dark) * 0.35; if (pass) wet[n] = dark; }
    const mix = dry.map((v, n) => Math.tanh((v + wet[n]) * drive * 1.6));
    // All breaks equally loud, about as loud as a stem of single drums.
    const level = 10 ** (-16 / 20) / Math.sqrt(mix.reduce((sum, v) => sum + v * v, 0) / length);
    return mix.map(v => v * level);
}

mkdirSync(new URL('breaks-v1/', sounds), { recursive: true });
Object.entries(BREAKS).forEach(([name, plan], seed) => {
    const mix = render(plan, seed + 1), file = Buffer.alloc(44 + mix.length * 2);
    file.write('RIFF'); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8); file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22);
    file.writeUInt32LE(RATE, 24); file.writeUInt32LE(RATE * 2, 28); file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(mix.length * 2, 40);
    mix.forEach((v, i) => file.writeInt16LE(Math.round(v * 32767), 44 + i * 2));
    const path = fileURLToPath(new URL(`breaks-v1/${name}.wav`, sounds)), power = mix.reduce((sum, v) => sum + v * v, 0) / mix.length;
    writeFileSync(path, file);
    console.log(name, (mix.length / RATE).toFixed(3) + ' s', (file.length / 1024).toFixed(0) + ' kB', (10 * Math.log10(power)).toFixed(1) + ' dB on average, peak ' + (20 * Math.log10(mix.reduce((most, v) => Math.max(most, Math.abs(v)), 0))).toFixed(1));
});

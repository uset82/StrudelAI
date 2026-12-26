// SuperDough 1.2.6 keeps its post-effects buses private. Expose studio meter taps
// and lease only the two dedicated DJ orbits to the DJ's channel buses.
// Licensed upstream code stays in the installed dependency.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const entry = require.resolve('superdough');
const fromWebAudio = createRequire(require.resolve('@strudel/webaudio'));
if (fromWebAudio.resolve('superdough') !== entry) {
    throw new Error('Studio metering requires Strudel and the application to share SuperDough.');
}

const { version } = JSON.parse(readFileSync(resolve(dirname(entry), '../package.json'), 'utf8'));
if (version !== '1.2.6') {
    throw new Error(`Update the studio output adapter for SuperDough ${version}.`);
}

const source = readFileSync(entry, 'utf8');
const legacyMeters = [
    '// Aether Sonic studio output adapter (SuperDough 1.2.6).',
    'export function getStudioAudioOutput() { return Je().output.destinationGain; }',
    'export function getStudioOrbitOutput(id) { return gt?.nodes[id]?.output ?? null; }',
].join('\n');
const meters = [
    '// Aether Sonic studio output adapter (SuperDough 1.2.6).',
    'export function getStudioAudioOutput() { return Je().output.destinationGain; }',
    'export function peekStudioAudioOutput() { return gt?.output?.destinationGain ?? null; }',
    'export function getStudioOrbitOutput(id) { return gt?.nodes[id]?.output ?? null; }',
].join('\n');

const oldOrbit = '    return this.nodes[e] == null && (this.nodes[e] = new co(this.audioContext), this.output.connectToDestination(this.nodes[e].output, n)), this.nodes[e];';
const routedOrbit = [
    '    if (this.nodes[e] == null) {',
    '      this.nodes[e] = new co(this.audioContext);',
    '      if (e == 71 || e == 72) {',
    '        const target = aetherDjOrbitTargets.get(Number(e));',
    '        if (target) this.nodes[e].output.connect(target);',
    '      } else this.output.connectToDestination(this.nodes[e].output, n);',
    '    }',
    '    return this.nodes[e];',
].join('\n');
const oldReset = '    Array.from(this.nodes).forEach((e) => {';
const routedReset = '    Object.values(this.nodes).forEach((e) => {';
const djRouting = [
    '// Aether Sonic stereo DJ orbit routing (SuperDough 1.2.6).',
    'const aetherDjOrbitTargets = new Map();',
    'export function acquireStudioDjOrbits(deckA, deckB) {',
    '  const controller = Je();',
    '  if (deckA === deckB || deckA?.context !== controller.audioContext || deckB?.context !== controller.audioContext) {',
    '    throw new Error("DJ orbits require separate channel buses in the shared Strudel audio context.");',
    '  }',
    '  if (aetherDjOrbitTargets.size) throw new Error("The DJ orbits are already in use.");',
    '  for (const [id, target] of [[71, deckA], [72, deckB]]) {',
    '    // Discard old isolated nodes; their pending audio must not enter a new mix.',
    '    controller.nodes[id]?.disconnect();',
    '    delete controller.nodes[id];',
    '    aetherDjOrbitTargets.set(id, target);',
    '  }',
    '  let released = false;',
    '  return () => {',
    '    if (released) return;',
    '    released = true;',
    '    for (const id of [71, 72]) {',
    '      aetherDjOrbitTargets.delete(id);',
    '      controller.nodes[id]?.disconnect();',
    '      delete controller.nodes[id];',
    '    }',
    '  };',
    '}',
].join('\n');

// Ducking used to turn the orbit's output, the same gain a mixer fader sets, and every duck ended at full volume.
// It gets a gain of its own. A Code stem can be named: .duck("bass") finds that stem's output.
const separateDuck = [
    [
        'channelCountMode: "explicit" }), this.summingNode.connect(this.output);',
        'channelCountMode: "explicit" }), this.duckNode = new GainNode(e, { gain: 1, channelCount: 2, channelCountMode: "explicit" }), this.summingNode.connect(this.duckNode), this.duckNode.connect(this.output);',
    ],
    ['this.djfNode.connect(this.output)', 'this.djfNode.connect(this.duckNode)'],
    ['a = Math.max(o, 2e-3), d = this.output.gain;', 'a = Math.max(o, 2e-3), d = this.duckNode.gain;'],
    ['this.output.disconnect(), this.summingNode.disconnect(),', 'this.output.disconnect(), this.duckNode.disconnect(), this.summingNode.disconnect(),'],
    // The kick of beat one is planned before the first bass note, so it opens the bass stem itself.
    ['      const p = this.nodes[r];', '      const stem = { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 }[r] ?? r, p = this.nodes[stem] ?? (stem >= 96 && stem <= 100 ? this.getOrbit(stem) : null);'],
];

// A vowel's formants are only some 8 Hz wide, so a note is up to 35 dB louder or quieter depending on whether one of its
// harmonics meets a formant. Each note gets the make-up gain that brings a sawtooth of its pitch to the usual level.
const evenVowels = [
    ['    constructor(n, o) {\n      if (super(n), !pe[o])', '    constructor(n, o, hz) {\n      if (super(n), !pe[o])'],
    ['return d.gain.value = 8, this.connect', 'return d.gain.value = aetherVowelGain(o, pe[o], hz), this.connect'],
    [
        'AudioContext.prototype.createVowelFilter = function(e) {\n    return new t(this, e);',
        'AudioContext.prototype.createVowelFilter = function(e, hz) {\n    return new t(this, e, hz);',
    ],
    ['c.createVowelFilter(oe);', 'c.createVowelFilter(oe, t.note == null && t.freq == null ? 0 : et(t));'],
];
const vowelGain = [
    '// Aether Sonic even vowels (SuperDough 1.2.6).',
    'const aetherVowelGains = new Map();',
    'function aetherVowelGain(letter, { freqs, gains, qs }, hz) {',
    '  const key = letter + (hz > 0 ? Math.round(hz * 2) : "");',
    '  const known = aetherVowelGains.get(key);',
    '  if (known) return known;',
    '  let power = 0;',
    '  if (hz > 0) {',
    '    // A little vibrato and detune, 13 cents either way, blurs the comb of harmonics.',
    '    for (let step = 0; step < 16; step++) {',
    '      const pitch = hz * 2 ** (0.13 * Math.sin(step * Math.PI / 8) / 12);',
    '      for (let h = 1; h === 1 || h * pitch < 4500; h++) {',
    '        let re = 0, im = 0;',
    '        for (let i = 0; i < 5; i++) {',
    '          const x = qs[i] * (h * pitch / freqs[i] - freqs[i] / (h * pitch)), d = 1 + x * x;',
    '          re += gains[i] / d;',
    '          im -= gains[i] * x / d;',
    '        }',
    '        power += (re * re + im * im) / (h * h) / 16;',
    '      }',
    '    }',
    '    power *= 38.9;', // 8 squared, over the power of a sawtooth: the level of today, which averages -8 dB
    '  } else {',
    '    // Drums and noise have no pitch: only the width of the formants counts.',
    '    for (let i = 0; i < 5; i++) power += gains[i] ** 2 * freqs[i] / qs[i] / 59.8;',
    '  }',
    '  const gain = 8 * Math.min(Math.max(Math.sqrt(0.158 / power), 0.05), 20);',
    '  if (aetherVowelGains.size > 2000) aetherVowelGains.clear();',
    '  aetherVowelGains.set(key, gain);',
    '  return gain;',
    '}',
].join('\n');

// A rehearsal renders bars of music into memory, faster than real time, while the live music plays on.
// superdough keeps its audio context, desk and voices in module variables, so each rehearsed hit borrows them for one
// turn of the event loop. Every sound must be loaded before: then all that superdough awaits is over within that turn.
const rehearsal = [
    '// Aether Sonic silent rehearsal (SuperDough 1.2.6).',
    'export async function openStudioRehearsal(orbits, seconds) {',
    '  const { sampleRate } = x(), context = new OfflineAudioContext(2 * orbits.length, Math.ceil(seconds * sampleRate), sampleRate);',
    '  for (const name of ["adjustLength", "createReverb", "createFeedbackDelay", "createVowelFilter"]) context[name] = AudioContext.prototype[name];',
    '  await Promise.all(Qe.concat([Tn]).map((url) => context.audioWorklet.addModule(url)));',
    '  const channels = new ChannelMergerNode(context, { numberOfInputs: 2 * orbits.length });',
    '  channels.connect(context.destination);',
    '  const desk = Object.create(ao.prototype);',
    '  desk.audioContext = context;',
    '  desk.nodes = {};',
    '  desk.getOrbit = (id) => {',
    '    if (desk.nodes[id]) return desk.nodes[id];',
    '    const orbit = desk.nodes[id] = new co(context), at = orbits.indexOf(Number(id));',
    '    if (at >= 0) {',
    '      const sides = new ChannelSplitterNode(context, { numberOfOutputs: 2 });',
    '      orbit.output.connect(sides);',
    '      sides.connect(channels, 0, 2 * at);',
    '      sides.connect(channels, 1, 2 * at + 1);',
    '    }',
    '    // Live, a duck reads the gain when it starts. Here nothing sounds yet, so it is worked out.',
    '    let begin = 0, end = 0, low = 1;',
    '    orbit.duck = (time, onset = 0, attack = 0.1, depth = 1) => {',
    '      const gain = orbit.duckNode.gain, rising = time > begin && time < end;',
    '      const now = rising ? low ** (1 - (time - begin) / (end - begin)) : time < end ? low : 1;',
    '      gain.cancelScheduledValues(time);',
    '      if (rising) gain.exponentialRampToValueAtTime(now, time);',
    '      else gain.setValueAtTime(now, time);',
    '      begin = time + onset, end = begin + Math.max(attack, 2e-3), low = D(1 - Math.sqrt(depth), 0.01, now);',
    '      gain.exponentialRampToValueAtTime(low, begin);',
    '      gain.exponentialRampToValueAtTime(1, end);',
    '    };',
    '    return orbit;',
    '  };',
    '  orbits.forEach(desk.getOrbit);',
    '  const voices = new Map(), ends = new Map();',
    '  return {',
    '    /** Plan one hit. Call it from a task of its own, never from a live one. */',
    '    async play(value, time, duration, cps, cycle) {',
    '      // Live, a voice leaves this list when it ends.',
    '      for (const [key, end] of ends) if (end < time) voices.delete(key), ends.delete(key);',
    '      const live = [Lt, gt, lt];',
    '      let state = "open", problem;',
    '      Lt = context, gt = desk, lt = voices;',
    '      try {',
    '        Go(value, time, duration, cps, cycle).then(() => { state = "done"; }, (error) => { state = "failed", problem = error; });',
    '        for (let turn = 0; turn < 200 && state === "open"; turn++) await null;',
    '      } finally {',
    '        [Lt, gt, lt] = live;',
    '      }',
    '      for (const key of voices.keys()) if (!ends.has(key)) ends.set(key, time + duration + (Number(value.release) || 0) + 0.5);',
    '      if (state === "failed") throw problem;',
    '      return state === "done";',
    '    },',
    '    async render() {',
    '      const rooms = Object.values(desk.nodes).filter((orbit) => orbit.reverbNode);',
    '      for (let wait = 0; wait < 150 && rooms.some((orbit) => !orbit.reverbNode.buffer); wait++) await new Promise((next) => setTimeout(next, 20));',
    '      return context.startRendering();',
    '    },',
    '  };',
    '}',
].join('\n');

if (!source.includes('function Je() {') || !source.includes('return gt == null && (gt = new ao(x())), gt;')) {
    throw new Error('SuperDough 1.2.6 layout differs from the studio output adapter.');
}

// An earlier version of this script ducked only stems that had already played.
let next = source.replace(
    '      const p = this.nodes[{ drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 }[r] ?? r];',
    separateDuck.find(([original]) => original === '      const p = this.nodes[r];')[1],
);
for (const [original, replacement] of [[oldOrbit, routedOrbit], [oldReset, routedReset], ...separateDuck, ...evenVowels]) {
    if (next.includes(replacement)) continue;
    if (next.split(original).length !== 2) {
        throw new Error('SuperDough 1.2.6 layout differs from the orbit adapter.');
    }
    next = next.replace(original, replacement);
}
if (next.includes(legacyMeters)) {
    next = next.replace(legacyMeters, meters);
}
// Every send and effect returns through the orbit sum. Gate it separately from the output fader.
const codeGate = 'export function ensureCodeStemGate(id) { return id >= 96 && id <= 100 ? gt?.getOrbit(id)?.summingNode ?? null : null; }';
if (!next.includes(codeGate)) next = `${next.trimEnd()}\n\n${codeGate}\n`;
// The channel strip (EQ, filter, stutter) goes between a stem's duck and its fader.
const codeInsert = 'export function ensureCodeStemInsert(id) { const orbit = id >= 96 && id <= 100 ? gt?.getOrbit(id) : null; return orbit ? { from: orbit.duckNode, to: orbit.output } : null; }';
// Set Home mixer levels before its first note creates an orbit.
const homeRouting = 'export function ensureWorkstationOrbitOutput(id) { return id >= 11 && id <= 15 ? gt?.getOrbit(id)?.output ?? null : null; }';
// Code uses dedicated stem gains. The stereo sum is the dry signal before master gain.
const codeRouting = [
    'export function getCodeMixerInput() { return gt?.output?.channelMerger ?? null; }',
    'export function ensureCodeStemOutput(id) { return id >= 96 && id <= 100 ? gt?.getOrbit(id)?.output ?? null : null; }',
].join('\n');
// The SONG mixer owns a separate set of orbits so its controls cannot alter PAT or DJ playback.
const arrangementRouting = [
    'const arrangementOrbitDestinations = new WeakMap();',
    'export function routeArrangementOrbit(id, target) {',
    '  if (!gt || !Number.isInteger(id) || id < 128 || target.context !== gt.audioContext) return;',
    '  const source = gt.getOrbit(id).output;',
    '  if (arrangementOrbitDestinations.get(source) === target) return;',
    '  source.disconnect();',
    '  source.connect(target);',
    '  arrangementOrbitDestinations.set(source, target);',
    '}',
].join('\n');
for (const addition of [meters, djRouting, homeRouting, codeRouting, vowelGain, codeInsert, rehearsal, arrangementRouting]) {
    if (!next.includes(addition)) next = `${next.trimEnd()}\n\n${addition}\n`;
}
// Chrome's 10 ms default on Windows falls silent whenever a dense score makes the audio thread miss
// one buffer. 30 ms was the smallest size that kept a full DJ set clean. The DJ decks share this
// context and answer about 30 ms later than before, so measure them before raising it.
const AUDIO_BUFFER_SECONDS = 0.03;
const openContext = /const Rn = \(\) => \(Lt = new AudioContext\((?:\{[^}]*\})?\), Lt\)/g;
if (next.match(openContext)?.length !== 1) {
    throw new Error('SuperDough 1.2.6 layout differs from the studio audio buffer.');
}
next = next.replace(openContext, `const Rn = () => (Lt = new AudioContext({ latencyHint: ${AUDIO_BUFFER_SECONDS} }), Lt)`);
if (source !== next) writeFileSync(entry, next);

// F-015 & Live DJ v2 Phase 1: Cyclist emits one console.log per late query (4k+ lines per take).
// Collapse late-query messages into at most one warning per second with a count AND expose
// rolling timestamps (__aetherLateQueryLog) so readStudioTimingHealth reports lateQueriesLastSec.
const legacyThrottledLateQuery = [
    '{',
    'globalThis.__aetherLateQuery ??= (() => {',
    '  let count = 0;',
    '  let since = 0;',
    '  return () => {',
    '    const now = Date.now();',
    '    count += 1;',
    '    if (now - since >= 1000) {',
    '      console.warn(`[strudel] ${count} late queries skipped in the last second (timing at risk).`);',
    '      since = now;',
    '      count = 0;',
    '    }',
    '  };',
    '})();',
    'globalThis.__aetherLateQuery();',
    '}',
].join(' ');
const previousThrottledLateQuery = [
    '{',
    'globalThis.__aetherLateQuery ??= (() => {',
    '  let count = 0;',
    '  let since = 0;',
    '  const log = (globalThis.__aetherLateQueryLog = globalThis.__aetherLateQueryLog || []);',
    '  globalThis.__aetherLateQueryTotal = globalThis.__aetherLateQueryTotal || 0;',
    '  return () => {',
    '    const now = Date.now();',
    '    count += 1;',
    '    globalThis.__aetherLateQueryTotal += 1;',
    '    log.push(now);',
    '    const cutoff = now - 2500;',
    '    while (log.length > 0 && log[0] < cutoff) log.shift();',
    '    if (now - since >= 1000) {',
    '      console.warn(`[strudel] ${count} late queries skipped in the last second (timing at risk).`);',
    '      since = now;',
    '      count = 0;',
    '    }',
    '  };',
    '})();',
    'globalThis.__aetherLateQuery();',
    '}',
].join(' ');
const throttledLateQuery = [
    '{',
    'globalThis.__aetherLateQuery ??= (() => {',
    '  let count = 0;',
    '  let since = 0;',
    '  const log = (globalThis.__aetherLateQueryLog = globalThis.__aetherLateQueryLog || []);',
    '  globalThis.__aetherLateQueryTotal = globalThis.__aetherLateQueryTotal || 0;',
    '  globalThis.__aetherLateQueryWarnings = globalThis.__aetherLateQueryWarnings || 0;',
    '  return () => {',
    '    const now = Date.now();',
    '    count += 1;',
    '    globalThis.__aetherLateQueryTotal += 1;',
    '    log.push(now);',
    '    const cutoff = now - 2500;',
    '    while (log.length > 0 && log[0] < cutoff) log.shift();',
    '    if (now - since >= 1000) {',
    '      globalThis.__aetherLateQueryWarnings += 1;',
    '      console.warn(`[strudel] ${count} late queries skipped in the last second (timing at risk).`);',
    '      since = now;',
    '      count = 0;',
    '    }',
    '  };',
    '})();',
    'globalThis.__aetherLateQuery();',
    '}',
].join(' ');
const defaultZyklusWindow = [
    '      interval, // duration of each cycle',
    '      0.1,',
    '      0.1,',
    '      setInterval,',
    '      clearInterval,',
].join('\n');
const bufferedZyklusWindow = [
    '      interval, // duration of each cycle',
    '      0.1,',
    '      0.25, // Aether Sonic: 350ms Web Audio pre-schedule buffer (zero added latency)',
    '      setInterval,',
    '      clearInterval,',
].join('\n');
const defaultZyklusWindowDist = [
    '      // duration of each cycle',
    '      0.1,',
    '      0.1,',
    '      u,',
    '      a',
].join('\n');
const bufferedZyklusWindowDist = [
    '      // duration of each cycle',
    '      0.1,',
    '      0.25, // Aether Sonic: 350ms Web Audio pre-schedule buffer (zero added latency)',
    '      u,',
    '      a',
].join('\n');
const defaultZyklusWindowCrlf = defaultZyklusWindow.replace(/\n/g, '\r\n');
const defaultZyklusWindowDistCrlf = defaultZyklusWindowDist.replace(/\n/g, '\r\n');
// A tempo map (src/lib/strudel/tempoMap.ts) in `scheduler.tempo` says when each cycle sounds, so the tempo can change
// inside a take without moving a bar. Without a map the scheduler keeps its own steady clock.
const tempoPatches = {
    source: [
        ['const end = this.num_cycles_at_cps_change + num_cycles_since_cps_change;',
            'const end = this.tempo ? this.tempo.cycleAt(phase + duration) : this.num_cycles_at_cps_change + num_cycles_since_cps_change;'],
        ["{ _cps: this.cps, cyclist: 'cyclist' }", "{ _cps: this.tempo ? this.tempo.cpsAt(begin) : this.cps, cyclist: 'cyclist' }"],
        ['(hap.whole.begin - this.num_cycles_at_cps_change) / this.cps + this.seconds_at_cps_change + latency;',
            '(this.tempo ? this.tempo.timeAt(Number(hap.whole.begin)) : (hap.whole.begin - this.num_cycles_at_cps_change) / this.cps + this.seconds_at_cps_change) + latency;'],
        ['const duration = hap.duration / this.cps;',
            'const duration = this.tempo ? this.tempo.timeAt(Number(hap.whole.begin) + Number(hap.duration)) - this.tempo.timeAt(Number(hap.whole.begin)) : hap.duration / this.cps;'],
        ['onTrigger?.(hap, deadline, duration, this.cps, targetTime);', 'onTrigger?.(hap, deadline, duration, this.tempo ? this.tempo.cpsAt(Number(hap.whole.begin)) : this.cps, targetTime);'],
        ['if (hap.value.cps !== undefined && this.cps != hap.value.cps) {', 'if (!this.tempo && hap.value.cps !== undefined && this.cps != hap.value.cps) {'],
        ['this.num_cycles_at_cps_change = 0;\n    if (!this.pattern) {', 'this.num_cycles_at_cps_change = 0;\n    this.tempo = null;\n    if (!this.pattern) {'],
        ['const secondsSinceLastTick = this.getTime()', 'if (this.tempo) return this.tempo.cycleAt(this.getTime() - this.clock.duration);\n    const secondsSinceLastTick = this.getTime()'],
    ],
    dist: [
        ['const P = this.num_cycles_at_cps_change + q;', 'const P = this.tempo ? this.tempo.cycleAt(m + y) : this.num_cycles_at_cps_change + q;'],
        ['{ _cps: this.cps, cyclist: "cyclist" }', '{ _cps: this.tempo ? this.tempo.cpsAt(M) : this.cps, cyclist: "cyclist" }'],
        ['const J = (T.whole.begin - this.num_cycles_at_cps_change) / this.cps + this.seconds_at_cps_change + c, Q = T.duration / this.cps, V = J - m;',
            'const at = Number(T.whole.begin), J = (this.tempo ? this.tempo.timeAt(at) : (at - this.num_cycles_at_cps_change) / this.cps + this.seconds_at_cps_change) + c, Q = this.tempo ? this.tempo.timeAt(at + Number(T.duration)) - this.tempo.timeAt(at) : T.duration / this.cps, V = J - m;'],
        ['n?.(T, V, Q, this.cps, J), T.value.cps !== void 0', 'n?.(T, V, Q, this.tempo ? this.tempo.cpsAt(at) : this.cps, J), !this.tempo && T.value.cps !== void 0'],
        ['this.num_cycles_at_cps_change = 0, !this.pattern)', 'this.num_cycles_at_cps_change = 0, this.tempo = null, !this.pattern)'],
        ['const e = this.getTime() - this.lastTick - this.clock.duration;', 'if (this.tempo) return this.tempo.cycleAt(this.getTime() - this.clock.duration);\n    const e = this.getTime() - this.lastTick - this.clock.duration;'],
    ],
};
const withTempo = (text, patches, modulePath) => patches.reduce((code, [from, to]) => {
    if (code.includes(to)) return code;
    if (code.split(from).length !== 2) throw new Error(`${modulePath} no longer matches the tempo patch: ${from}`);
    return code.replace(from, () => to);
}, text);
for (const [modulePath, tempo] of [[require.resolve('@strudel/core/cyclist.mjs'), tempoPatches.source], [require.resolve('@strudel/core'), tempoPatches.dist]]) {
    const original = readFileSync(modulePath, 'utf8');
    const patched = withTempo(original, tempo, modulePath)
        .replace(legacyThrottledLateQuery, throttledLateQuery)
        .replace(previousThrottledLateQuery, throttledLateQuery)
        .replace('console.log(`skip query: too late`);', throttledLateQuery)
        .replace('console.log("skip query: too late");', throttledLateQuery)
        .replace(defaultZyklusWindow, bufferedZyklusWindow)
        .replace(defaultZyklusWindowCrlf, bufferedZyklusWindow)
        .replace(defaultZyklusWindowDist, bufferedZyklusWindowDist)
        .replace(defaultZyklusWindowDistCrlf, bufferedZyklusWindowDist);
    if (patched !== original) writeFileSync(modulePath, patched);
}

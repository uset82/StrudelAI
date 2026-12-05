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

if (!source.includes('function Je() {') || !source.includes('return gt == null && (gt = new ao(x())), gt;')) {
    throw new Error('SuperDough 1.2.6 layout differs from the studio output adapter.');
}

let next = source;
for (const [original, replacement] of [[oldOrbit, routedOrbit], [oldReset, routedReset]]) {
    if (next.includes(replacement)) continue;
    if (next.split(original).length !== 2) {
        throw new Error('SuperDough 1.2.6 layout differs from the DJ routing adapter.');
    }
    next = next.replace(original, replacement);
}
if (next.includes(legacyMeters)) {
    next = next.replace(legacyMeters, meters);
}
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
for (const addition of [meters, djRouting, homeRouting, arrangementRouting, codeRouting]) {
    if (!next.includes(addition)) next = `${next.trimEnd()}\n\n${addition}\n`;
}
if (source !== next) writeFileSync(entry, next);

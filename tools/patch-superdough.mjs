// SuperDough 1.2.6 keeps its post-effects buses private. Export read-only access
// to the existing AudioNodes without intercepting browser APIs or duplicating the
// playback graph. Licensed upstream code stays in the installed dependency.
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
const patch = [
    '// Aether Sonic studio output adapter (SuperDough 1.2.6).',
    'export function getStudioAudioOutput() { return Je().output.destinationGain; }',
    'export function getStudioOrbitOutput(id) { return gt?.nodes[id]?.output ?? null; }',
].join('\n');
if (!source.includes(patch)) {
    if (!source.includes('function Je() {') || !source.includes('return gt == null && (gt = new ao(x())), gt;')) {
        throw new Error('SuperDough 1.2.6 layout differs from the studio output adapter.');
    }
    writeFileSync(entry, `${source.trimEnd()}\n\n${patch}\n`);
}

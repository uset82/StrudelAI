import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Expose the pinned upstream Emscripten factory to both a render worker and an
// AudioWorklet without duplicating WASM, running a realtime device for export,
// or depending on Blob worklet URLs. The DSP implementation is unmodified.
const output = new URL('../public/worklets/voice/vendor/', import.meta.url);
await mkdir(output, { recursive: true });
const source = await readFile(fileURLToPath(import.meta.resolve('signalsmith-stretch')), 'utf8');
const end = source.indexOf("if (typeof exports === 'object' && typeof module === 'object')");
if (end < 0 || !source.slice(0, end).includes('_setTransposeSemitones')) throw new Error('Unsupported Signalsmith WASM release.');
await writeFile(new URL('stretch.mjs', output), source.slice(0, end) + '\nexport default SignalsmithStretch;\n');
await copyFile(fileURLToPath(import.meta.resolve('@jitsi/rnnoise-wasm/dist/rnnoise-sync.js')), new URL('denoise.mjs', output));
await copyFile(fileURLToPath(import.meta.resolve('@jitsi/rnnoise-wasm/LICENSE')), new URL('jitsi-LICENSE.txt', output));

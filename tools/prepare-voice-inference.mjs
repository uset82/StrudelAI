import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const source = path => fileURLToPath(new URL(path, root));
const target = 'public/worklets/voice/vendor/';
await mkdir(source(target), { recursive: true });
await cp(source('node_modules/kokoro-js/dist/kokoro.web.js'), source(target + 'kokoro.mjs'));
await cp(source('node_modules/@spotify/basic-pitch/model'), source(target + 'basic-pitch'), { recursive: true });
await cp(source('node_modules/@spotify/basic-pitch/LICENSE'), source(target + 'basic-pitch/LICENSE'));
await build({
    entryPoints: [source('tools/voice/melody.worker.ts')],
    outfile: source(target + 'melody.mjs'), platform: 'browser', format: 'esm',
    target: 'es2022', bundle: true, minify: true, legalComments: 'eof',
});

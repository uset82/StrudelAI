/*
 * WorkBuddy Grow harness.
 *
 * Mounts GardenRadialControl + GardenComparisonBar in the real Studio token
 * context (.wb-studio > .instrument > .garden-map-well), with the real
 * stylesheets, so the captured frames show the actual palette and type.
 *
 * The CSS Modules are bundled with esbuild's `local-css` loader, which emits a
 * sibling stylesheet. It has to be written out and linked, or the component
 * renders completely unstyled.
 *
 * Usage: node scratch_grow_harness.mjs [outDir]
 */
import { build } from 'esbuild';
import { mkdir, writeFile, cp, readdir, readFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const REPO = 'D:/Proyectos/StrudelAI-main/StrudelAI-main';
const out = resolve(process.argv[2] ?? 'D:/Proyectos/StrudelAI-main/qa/workbuddy/grow-harness');
await mkdir(out, { recursive: true });

await writeFile(join(out, 'entry.tsx'), `
import { createRoot } from 'react-dom/client';
import { GardenRadialControl } from '${REPO}/src/components/GardenRadialControl.tsx';
import { GardenComparisonBar } from '${REPO}/src/components/GardenComparisonBar.tsx';
import { GARDEN_COMPARISON_FIXTURE } from '${REPO}/src/components/homeGardenContracts.ts';

/*
 * One branch held at 50 % while the other eleven keep fixed, distinct growth
 * values, so the specimen shows the same plant with a single branch at the
 * requested height. Branch 3 is the one under test (B in the fixture).
 */
const HELD = 3;
const others = [0.62, 0.18, 0.9, 0, 1, 0.45, 0.75, 0.22, 0.55, 0.3, 0.85];
function radiiFor(growthValue) {
    return Array.from({ length: 12 }, (_, index) => (index === HELD ? growthValue : others[index] ?? 0.4));
}

function Specimen({ figure, growthValue = 0.5, listening = false, view = 'ready', selectedSlot = 'Original', playing = false }) {
    return <div className="harness-specimen" data-figure={figure}>
        <div className="garden-map-well" style={{ containerType: 'inline-size', overflow: 'visible', minHeight: 372, padding: '16px 10px' }}>
            <GardenRadialControl
                branch={HELD}
                radius={growthValue}
                radii={radiiFor(growthValue)}
                listening={listening}
                onGesture={() => {}}
                onSelect={() => {}}
                onSeed={() => {}}
            />
        </div>
        <GardenComparisonBar
            view={view}
            selected={selectedSlot}
            onSelect={() => {}}
            candidates={view === 'ready' || view === 'stale' ? GARDEN_COMPARISON_FIXTURE.candidates : null}
            playing={playing}
            phrase={GARDEN_COMPARISON_FIXTURE.phrase}
            onPlay={() => {}}
            onStop={() => {}}
            onCapturePhrase={() => {}}
            onApply={() => {}}
        />
    </div>;
}

function App() {
    return <div className="wb-studio" style={{ height: 'auto', overflow: 'visible', minHeight: '100vh' }}>
        <div className="instrument garden-instrument harness-shell">
            <div className="harness-grid">
                <Specimen figure="growth-0" growthValue={0}/>
                <Specimen figure="growth-50" growthValue={0.5}/>
                <Specimen figure="growth-100" growthValue={1}/>
                <Specimen figure="selected-b" growthValue={0.5} selectedSlot="B"/>
                <Specimen figure="sounding-b" growthValue={0.5} selectedSlot="B" listening playing/>
                <Specimen figure="pending" growthValue={0.5} view="pending"/>
                <Specimen figure="stale" growthValue={0.5} view="stale"/>
                <Specimen figure="disconnected" growthValue={0.5} view="disconnected"/>
            </div>
        </div>
    </div>;
}

createRoot(document.getElementById('root')).render(<App/>);
`);

/*
 * esbuild 0.25 has no `local-css` loader, so a CSS Module import has to be
 * handled by a plugin: the class names are scoped to a hash and the styles
 * are collected into one stylesheet the page links. Without this the
 * component renders completely unstyled and every measurement is a lie.
 */
const cssModules = new Map();
const cssPlugin = {
    name: 'css-modules',
    setup(build) {
        build.onLoad({ filter: /\.module\.css$/ }, async args => {
            const source = await readFile(args.path, 'utf8');
            const scope = `_${createHash('sha1').update(args.path).digest('hex').slice(0, 8)}`;
            const map = {};
            const body = source.replace(/\.([A-Za-z][A-Za-z0-9_-]*)/g, (match, name) => {
                const local = `${scope}_${name}`;
                map[name] = local;
                return `.${local}`;
            });
            cssModules.set(args.path, body);
            return {
                contents: `export default ${JSON.stringify(map)};`,
                loader: 'js',
                resolveDir: dirname(args.path),
            };
        });
    },
};

await build({
    entryPoints: [join(out, 'entry.tsx')],
    bundle: true,
    outfile: join(out, 'harness.js'),
    format: 'esm',
    jsx: 'automatic',
    loader: { '.css': 'css' },
    plugins: [cssPlugin],
    define: { 'process.env.NODE_ENV': '"production"' },
    absWorkingDir: REPO,
    nodePaths: [join(REPO, 'node_modules')],
    logLevel: 'warning',
});

/* The plugin collected each module's styles; write them as one stylesheet. */
await writeFile(join(out, 'harness-modules.css'), [...cssModules.values()].join('\n'));
console.log(`module css: ${cssModules.size} file(s), ${[...cssModules.values()].join('').length} bytes`);

// The real stylesheets, in the order the app loads them.
await cp(`${REPO}/src/app/globals.css`, join(out, 'app-globals.css'));
await cp(`${REPO}/src/components/instruments.css`, join(out, 'instruments.css'));
await cp(`${REPO}/src/components/workstation.css`, join(out, 'workstation.css'));

await writeFile(join(out, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8">
<link rel="stylesheet" href="app-globals.css">
<link rel="stylesheet" href="instruments.css">
<link rel="stylesheet" href="workstation.css">
<link rel="stylesheet" href="harness-modules.css">
<link rel="stylesheet" href="harness.css">
<body style="margin:0;background:#1b2227">
<div id="root"></div>
<script type="module" src="harness.js"></script>
</body></html>`);

await writeFile(join(out, 'harness.css'), `
.harness-shell { padding: 16px; background: var(--studio-canvas, #273239); }
.harness-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 18px; }
.harness-specimen { display: grid; gap: 10px; align-content: start; }
`);

console.log('harness written to', out);

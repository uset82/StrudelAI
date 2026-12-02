import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { FORBIDDEN_COLD_HEXES, GROW, growThemeVars, isForbiddenColdHex } from './src/lib/studio/growThemeTokens';
import { SHOWCASE_STARTER_IDS, WORKSTATION_STARTER_PILLS } from './src/lib/studio/strudelShowcase';

const read = (path: string) => readFileSync(new URL(`./${path}`, import.meta.url), 'utf8');
const OWNED = [
    'src/components/oled/TurntableOledScreen.tsx',
    'src/components/oled/TurntableOledScreen.module.css',
    'src/components/oled/OledCodeMirrorEditor.tsx',
    'src/components/oled/OledSpectrumAndMeters.tsx',
    'src/components/oled/OledSubViews.tsx',
    'src/components/HomeWorkstationChrome.tsx',
    'src/components/HomeWorkstationChrome.module.css',
    'src/components/HomeRequestPanel.tsx',
    'src/components/HomeRequestPanel.module.css',
    'src/components/HomeDeckTransport.tsx',
    'src/components/HomeDeckTransport.module.css',
    'src/components/StudioChatDock.tsx',
    'src/components/StudioChatDock.module.css',
];

test('ZC3D-1 · the locked palette is complete and no cold blue is allowed', () => {
    for (const token of ['subsoil', 'ground', 'well', 'surface', 'raised', 'canopy', 'border', 'emerald', 'amber', 'brass', 'text', 'muted']) {
        assert.match((GROW as Record<string, string>)[token], /^#[0-9a-f]{6}$/, token);
    }
    assert.equal(isForbiddenColdHex('#0E1218'), true);
    assert.equal(isForbiddenColdHex('#7ee058'), false);
    assert.deepEqual(growThemeVars()['--grow-emerald'], GROW.emerald);
    assert.equal(FORBIDDEN_COLD_HEXES.length, 15);
});

test('ZC3D-2 · no owned Home, chat or OLED file keeps a forbidden hex', () => {
    for (const file of OWNED) {
        const source = read(file).toLowerCase();
        for (const hex of FORBIDDEN_COLD_HEXES) {
            assert.equal(source.includes(hex), false, `${file} still contains ${hex}`);
        }
    }
});

test('ZC3D-3 · every starter pill points at real showcase data', () => {
    assert.equal(WORKSTATION_STARTER_PILLS.length, 3);
    assert.deepEqual(WORKSTATION_STARTER_PILLS.map(pill => pill.label), ['90 BPM Boom-Bap', '132 BPM Recorded Rock', 'Acid 303 Groove']);
    assert.deepEqual(SHOWCASE_STARTER_IDS, WORKSTATION_STARTER_PILLS.map(pill => pill.id));
    for (const pill of WORKSTATION_STARTER_PILLS) {
        assert.ok(pill.prompt.length > 3);
        assert.ok(pill.bpm >= 60 && pill.bpm <= 200);
    }
});

test('ZC3D-4 · Home gives the composer room while retaining its header and request actions', () => {
    const chrome = read('src/components/HomeWorkstationChrome.tsx');
    assert.match(chrome, /Turn a sentence into live <em>Strudel<\/em> music\./);
    assert.match(chrome, /Describe your musical idea\. Watch AI transform it into live code, expressive sounds, and interactive music\./);
    assert.match(chrome, /LIVE ALGORITHMIC MUSIC STUDIO/);
    assert.match(chrome, /aria-current="page"/);
    for (const card of ['Prompt → Beat', 'Live Strudel Code', '16-Bar Arrange DAW', '3D Sound Garden', 'What Is Strudel?']) {
        assert.ok(!chrome.includes(card), card);
    }

    const panel = read('src/components/HomeRequestPanel.tsx');
    assert.match(panel, /inputId = 'home-music-request'/);
    assert.match(panel, /aria-label="Send"/);
    assert.match(panel, /\bUse example\b/);
    assert.match(panel, /\bSee code\b/);
    assert.doesNotMatch(panel, /WORKSTATION_STARTER_PILLS|Starter grooves/);
    assert.match(panel, /HOME_EXAMPLE_PROMPT/);
});

test('ZC3D-5 · the display and off-glass deck controls share the workstation store', () => {
    const screen = read('src/components/oled/TurntableOledScreen.tsx');
    const controls = read('src/components/HomeDeckTransport.tsx');
    for (const action of ['play', 'stop', 'toggleRecord', 'setBpm', 'setMusicalKey', 'setBars', 'setOledTab']) {
        assert.match(controls, new RegExp(`\\.(?:${action})\\b`));
    }
    assert.match(screen, /state\.evaluateLiveCode/);
    assert.doesNotMatch(screen, /styles\.(?:rail|transport)\b/);
    assert.match(controls, /WORKSTATION_KEYS/);
    assert.match(controls, /WORKSTATION_BAR_OPTIONS/);
    for (const tab of ['Code', 'Mix', 'Arrange', 'Garden']) assert.ok(controls.includes(`label: '${tab}'`), tab);

    const meters = read('src/components/oled/OledSpectrumAndMeters.tsx');
    assert.match(meters, /getStudioMasterAnalyser/);
    assert.match(meters, /getMeterChannels/);
    assert.equal(/Math\.random/.test(meters), false, 'meters never fake data');

    const subviews = read('src/components/oled/OledSubViews.tsx');
    assert.match(subviews, /readStudioStemLevel/);
    assert.match(subviews, /toggleStemMute/);
    assert.match(subviews, /toggleStemSolo/);
});

test('ZC3D-6 · meters move with transforms only, bottoms anchored', () => {
    const css = read('src/components/oled/TurntableOledScreen.module.css');
    assert.match(css, /\.bandFill \{[^}]*transform: scaleY\(0\)/);
    assert.match(css, /\.bandFill \{[^}]*transform-origin: bottom/);
    assert.match(css, /\.stereoFill \{[^}]*transform: scaleY\(0\)/);
    assert.match(css, /\.segment \{[^}]*transform: scaleX\(0\.35\)/);
    assert.match(css, /\.segment \{[^}]*transform-origin: left/);
    // No level animation through height.
    assert.equal(/height:[^;]*calc\([^)]*%/.test(css), false);
});

test('ZC3D-7 · pointer and key events stay on the glass', () => {
    const screen = read('src/components/oled/TurntableOledScreen.tsx');
    assert.match(screen, /onPointerDown=\{swallow\}/);
    assert.match(screen, /onKeyDown=\{swallow\}/);
    const editor = read('src/components/oled/OledCodeMirrorEditor.tsx');
    assert.match(editor, /onKeyDown=\{event => event\.stopPropagation\(\)\}/);
    assert.match(editor, /Mod-Enter/);
    assert.match(editor, /lineNumbers\(\)/);
});

test('ZC3D-8 · diagnostics are wired and non-blocking', () => {
    const screen = read('src/components/oled/TurntableOledScreen.tsx');
    assert.match(screen, /validationError/);
    assert.match(screen, /Format \/ Reset/);
    // The editor renders the store's verdict; the screen owns validation.
    const editor = read('src/components/oled/OledCodeMirrorEditor.tsx');
    assert.match(editor, /validationError/);
    assert.match(editor, /invalidDoc/);
    assert.match(screen, /validateStrudelDraft\(code\)/);
});

test('ZC3D-9 · phone targets reach 44 px and scroll stays horizontal-free', () => {
    const css = read('src/components/oled/TurntableOledScreen.module.css');
    const mobile = /@media \(max-width: 560px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    assert.match(mobile, /min-height: 44px/);
    assert.match(css, /max-width: 560px/);
    const chrome = read('src/components/HomeWorkstationChrome.module.css');
    assert.match(chrome, /overflow-x: hidden/);
    assert.match(chrome, /min-height: 44px/);
    const panel = read('src/components/HomeRequestPanel.module.css');
    assert.match(panel, /min-height: 44px/);
});

test('ZC3D-10 · reduced motion is honoured on every animated surface', () => {
    for (const file of ['src/components/oled/TurntableOledScreen.module.css', 'src/components/HomeWorkstationChrome.module.css', 'src/components/HomeRequestPanel.module.css']) {
        assert.match(read(file), /prefers-reduced-motion: reduce/, file);
    }
});

test('ZC3D-11 · Garden chrome keeps its contracts while taking the palette', () => {
    const css = read('src/components/instruments.css');
    const garden = css.slice(css.indexOf('.garden-map {'));
    assert.match(garden, /var\(--grow-emerald/);
    assert.match(garden, /var\(--grow-amber/);
    assert.match(garden, /min-height: 44px/);
    // Test hooks the suites rely on.
    assert.match(garden, /\.garden-patch-row\[data-selected="true"\]/);
    assert.match(garden, /\.garden-library-tabs/);
});

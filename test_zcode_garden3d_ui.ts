import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * ZC-09 · static contract checks for the Garden 3D chrome.
 *
 * No DOM and no audio: these guard the things a visual pass cannot see — the
 * palette, the selectors the browser suites click, 44 px targets, reduced
 * motion, and the rule that meters/waveforms are real and transform-driven.
 */

const read = (path: string) => readFileSync(new URL(`./${path}`, import.meta.url), 'utf8');

const MY_FILES = [
    'src/components/StudioTopBar.tsx',
    'src/components/StudioTopBar.module.css',
    'src/components/StudioLedMeters.tsx',
    'src/components/StudioLedMeters.module.css',
    'src/components/StudioSettingsPopover.tsx',
    'src/components/StudioSettingsPopover.module.css',
    'src/components/MainFrontUI.tsx',
    'src/components/MainFrontUI.module.css',
    'src/components/StudioChatDock.tsx',
    'src/components/StudioChatDock.module.css',
    'src/components/garden3d/panels/GardenHeader.tsx',
    'src/components/garden3d/panels/GardenPanels.module.css',
    'src/components/garden3d/panels/GardenSeedAndVariations.tsx',
    'src/components/garden3d/panels/GardenChatPatchCard.tsx',
    'src/components/garden3d/panels/MutationLibrary.tsx',
    'src/components/garden3d/panels/MiniWaveform.tsx',
    'src/components/garden3d/panels/MiniWaveform.module.css',
];

const FORBIDDEN = [
    '#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d',
    '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0',
];

test('ZC-09 · no forbidden cold-blue hex appears in a lane file', () => {
    for (const file of MY_FILES) {
        const source = read(file).toLowerCase();
        for (const hex of FORBIDDEN) assert.equal(source.includes(hex), false, `${file} contains ${hex}`);
    }
});

test('ZC-09 · panel hooks render exactly as panels/types.ts declares them', () => {
    const header = read('src/components/garden3d/panels/GardenHeader.tsx');
    for (const text of ['Enable Garden audio', 'Audio ready', 'Audio unavailable']) assert.ok(header.includes(text), text);
    for (const text of ['Drums', 'Bass', 'Melody', 'Voice', 'FX']) assert.ok(header.includes(text), text);
    assert.match(header, /garden-library-open/);
    assert.match(header, /aria-label=\{GARDEN_PANEL_HOOKS\.header\.libraryOpenLabel\}/);
    assert.match(header, /garden-mobile-track/);
    assert.match(header, /patches: 'Patches', grow: 'Grow', dna: 'DNA', genopatch: 'Genopatch', perform: 'Perform'/);
    assert.match(header, /\{PAGE_LABEL\[option\]\}/);
    assert.match(header, /role=\{GARDEN_PANEL_HOOKS\.modeTabs\.statusRole\}/);
    assert.match(header, /aria-label=\{GARDEN_PANEL_HOOKS\.modeTabs\.stopLabel\}/);
    assert.match(header, /Stop audition/);
    assert.match(header, /'Idle'/);

    const library = read('src/components/garden3d/panels/MutationLibrary.tsx');
    assert.match(library, /GARDEN_PANEL_HOOKS\.library\.listClass/);
    assert.match(library, /GARDEN_PANEL_HOOKS\.library\.rowClass/);
    assert.match(library, /GARDEN_PANEL_HOOKS\.library\.rowSelectClass/);
    assert.match(library, /GARDEN_PANEL_HOOKS\.library\.starClass/);
    assert.match(library, /data-selected=\{row\.selected/);
    assert.match(library, /GARDEN_PANEL_HOOKS\.library\.starLabel/);
    for (const text of ['Grow Forest', 'Variants', 'Favorites', 'Audition', 'Breed', 'Plant', 'Apply patch']) {
        assert.ok(library.includes(text), text);
    }

    const seed = read('src/components/garden3d/panels/GardenSeedAndVariations.tsx');
    for (const text of ['Plant seed', 'New Seed', 'Grow 3', 'Capture phrase', 'Apply sound', 'Apply branch', 'Replant', 'Audition']) {
        assert.ok(seed.includes(text), text);
    }
    assert.match(seed, /GARDEN_PANEL_HOOKS\.seedTools\.rootClass/);
    const panelCss = read('src/components/garden3d/panels/GardenPanels.module.css');
    assert.match(panelCss, /\.selected \{/);
    assert.match(panelCss, /\.growth \{/);
    assert.match(seed, /garden-comparison-bar/);
    assert.match(seed, /data-slot=\{slot\.id\}/);

    const chat = read('src/components/garden3d/panels/GardenChatPatchCard.tsx');
    assert.match(chat, /aria-label=\{`Patch \$\{name\}`\}/);
    for (const text of ['Apply to Arrange', 'Play', 'Audition']) assert.ok(chat.includes(text), text);
    assert.match(chat, /sourceLabel/);
    assert.match(chat, /data-source=\{source\}/);
});

test('ZC-09 · studio chrome exposes its slots and keeps transport hooks', () => {
    const bar = read('src/components/StudioTopBar.tsx');
    assert.match(bar, /className=\{`wb-transport \$\{styles\.bar\}`\}/);
    assert.match(bar, /\{\.\.\.transportAttributes\}/);
    assert.match(bar, /transportAttributes/);
    assert.match(read('src/components/StudioTopBar.module.css'), /wb-tabs/);
    assert.match(bar, /StudioKeyReadout/);
    assert.match(bar, /Key unassigned/);

    const settings = read('src/components/StudioSettingsPopover.tsx');
    assert.match(settings, /aria-expanded=\{open\}/);
    assert.match(settings, /event\.key === 'Escape'/);
    assert.match(settings, /Auto/);
    assert.match(settings, /Test audio output/);
    assert.match(settings, /onQualityChange/);
    assert.match(settings, /onReducedMotionChange/);
    assert.match(settings, /onToggleChat/);
});

test('ZC-09 · the browser preserves every click and adds real menus', () => {
    const browser = read('src/components/MainFrontUI.tsx');
    for (const hook of ['wb-dock-title', 'wb-project-file', 'wb-folder', 'wb-browser-items', 'wb-role-', 'wb-browser-scroll']) {
        assert.ok(browser.includes(hook), hook);
    }
    assert.match(browser, /onChoose\(row\.prompt\)/);
    assert.match(browser, /onChoose\(prompt\)/);
    assert.match(browser, /onTrack\(/);
    assert.match(browser, /projectActions/);
    assert.match(browser, /readChannelLevel/);
    assert.match(browser, /channelActions/);
    assert.match(browser, /wb-row-menu/);
    assert.match(browser, /role="menu"/);
    assert.match(browser, /event\.key === 'Escape'/);
});

test('ZC-09 · chat additions are optional, contextual and never hide the input', () => {
    const dock = read('src/components/StudioChatDock.tsx');
    const ext = read('src/components/studioChromeTypes.ts');
    assert.match(dock, /\} & StudioChatDockExtensionProps;/);
    assert.match(ext, /export interface StudioChatDockExtensionProps/);
    assert.match(ext, /connected\?: boolean/);
    assert.match(ext, /instrument\?: string \| null/);
    assert.match(ext, /placeholder\?: string/);
    assert.match(ext, /gardenCard\?: ReactNode/);
    assert.match(ext, /menuTools\?: ReactNode/);
    assert.match(dock, /id=\{inputId\}/);
    assert.match(dock, /aria-label="Chat command input"/);
    assert.match(dock, /placeholder \?\? 'Message StrudelAI…'/);
    assert.match(dock, /gardenCard && <div/);
    assert.match(dock, /menuTools && <details/);
});

test('ZC-09 · 44 px targets and reduced motion exist in every interactive stylesheet', () => {
    const expectations: Array<[string, RegExp]> = [
        ['src/components/StudioTopBar.module.css', /min-width: 44px; min-height: 44px/],
        ['src/components/StudioLedMeters.module.css', /@media \(prefers-reduced-motion: reduce\)/],
        ['src/components/StudioSettingsPopover.module.css', /min-height: 44px/],
        ['src/components/MainFrontUI.module.css', /min-height: 44px/],
        ['src/components/StudioChatDock.module.css', /@media \(prefers-reduced-motion: reduce\)/],
        ['src/components/garden3d/panels/GardenPanels.module.css', /min-height: 44px/],
        ['src/components/garden3d/panels/MiniWaveform.module.css', /@media \(prefers-reduced-motion: reduce\)/],
        ['src/components/workstation.css', /@media \(max-width: 480px\)/],
        ['src/components/instruments.css', /min-height: 44px/],
    ];
    for (const [file, pattern] of expectations) assert.match(read(file), pattern, file);

    const panel = read('src/components/garden3d/panels/GardenPanels.module.css');
    assert.match(panel, /@media \(prefers-reduced-motion: reduce\)/);
    // ZC3D-11 must keep passing for the instruments.css Garden section.
    const instruments = read('src/components/instruments.css');
    const garden = instruments.slice(instruments.indexOf('.garden-map {'));
    assert.match(garden, /var\(--grow-emerald/);
    assert.match(garden, /var\(--grow-amber/);
    assert.match(garden, /\.garden-patch-row\[data-selected="true"\]/);
    assert.match(garden, /\.garden-library-tabs/);
});

test('ZC-09 · meters and waveforms are real, deterministic, transform-only', () => {
    const led = read('src/components/StudioLedMeters.tsx');
    assert.match(led, /getAnalyser\(\)/);
    assert.match(led, /getChannels\(analyser\)/);
    assert.match(led, /requestAnimationFrame/);
    assert.match(led, /style\.opacity/);
    assert.equal(/Math\.random/.test(led), false);
    assert.equal(/style\.(width|height)\s*=/.test(led), false);

    const wave = read('src/components/garden3d/panels/MiniWaveform.tsx');
    assert.match(wave, /data\.length > 0/);
    assert.equal(/Math\.random/.test(wave), false);
    assert.match(wave, /viewBox=/);
    const waveCss = read('src/components/garden3d/panels/MiniWaveform.module.css');
    assert.match(waveCss, /prefers-reduced-motion: reduce/);

    const metersCss = read('src/components/StudioLedMeters.module.css');
    assert.match(metersCss, /prefers-reduced-motion: reduce/);
    const bars = read('src/components/MainFrontUI.module.css');
    assert.match(bars, /\.meterSlot\s*\{[^}]*background:/);
    assert.match(bars, /\.meterBar\s*\{[^}]*opacity:\s*0\s*;/);
    assert.match(bars, /transition:\s*opacity/);
    assert.match(bars, /prefers-reduced-motion: reduce/);
    assert.equal(/Math\.random/.test(read('src/components/MainFrontUI.tsx')), false);
});

test('ZC-09 · the reference grid is explicit and the shell cannot scroll sideways', () => {
    const shell = read('src/components/workstation.css');
    assert.match(shell, /@media \(min-width: 1600px\)/);
    assert.match(shell, /grid-template-columns: 15\.2% minmax\(0, 1fr\) 25\.2%/);
    assert.match(shell, /grid-template-columns: minmax\(0, 2\.075fr\) minmax\(260px, 1fr\)/);
    for (const width of ['1599px', '1279px', '1099px', '900px', '480px']) {
        assert.ok(shell.includes(`max-width: ${width}`), width);
    }
    assert.match(shell, /max-width: 100%/);
});

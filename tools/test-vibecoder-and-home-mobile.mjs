import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE_URL = process.env.STRUDEL_TEST_URL || 'http://127.0.0.1:3163';
const OUT_DIR = process.env.STRUDEL_SHOT_DIR || fileURLToPath(new URL('../scratch/home-chat-mobile-evidence/vibecoder/', import.meta.url));
const EDGE_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const failures = [];
function check(condition, message) {
    if (!condition) {
        failures.push(message);
        console.error('  FAIL:', message);
    } else {
        console.log('  PASS:', message);
    }
}

async function run() {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const browser = await chromium.launch({
        executablePath: EDGE_PATH,
        headless: true,
        args: [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-webgl',
            '--autoplay-policy=no-user-gesture-required',
        ],
    });

    try {
        // ============================================================
        // 1. HOME (/) ACROSS ALL WIDTHS & ORIENTATIONS + REAL AUDIO
        // ============================================================
        const homeViewports = [
            { label: 'home-320x568-portrait', w: 320, h: 568, touch: true, shot: 'after_header_320x568.png' },
            { label: 'home-360x780-portrait', w: 360, h: 780, touch: true, shot: 'after_header_360x780.png' },
            { label: 'home-390x844-portrait', w: 390, h: 844, touch: true, shot: 'after_header_390x844.png' },
            { label: 'home-430x932-portrait', w: 430, h: 932, touch: true, shot: 'after_header_430x932.png' },
            { label: 'home-667x375-landscape', w: 667, h: 375, touch: true },
            { label: 'home-844x390-landscape', w: 844, h: 390, touch: true, shot: 'after_header_844x390_landscape.png' },
            { label: 'home-768x1024-tablet', w: 768, h: 1024, touch: true, shot: 'after_header_768x1024.png' },
            { label: 'home-1024x768-tablet-land', w: 1024, h: 768, touch: true, shot: 'after_header_1024x768.png' },
            { label: 'home-1440x900-desktop', w: 1440, h: 900, touch: false, shot: 'after_home_desktop_1440x900.png' },
        ];

        for (const vp of homeViewports) {
            console.log(`\n[Home] ${vp.label} (${vp.w}x${vp.h})`);
            const ctx = await browser.newContext({
                viewport: { width: vp.w, height: vp.h },
                hasTouch: vp.touch,
                isMobile: vp.touch && vp.w < 700,
            });
            const page = await ctx.newPage();
            await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle', timeout: 30000 });
            await page.waitForSelector('[data-testid="home-header"]', { timeout: 15000 });
            await page.waitForTimeout(700);

            const metrics = await page.evaluate(() => {
                const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
                const header = document.querySelector('[data-testid="home-header"]');
                const hero = document.querySelector('h1');
                const brand = header?.querySelector('span');
                const navLinks = header?.querySelector('nav');
                const navButtons = Array.from(navLinks?.querySelectorAll('button') || []).filter(b => b.getBoundingClientRect().width > 0);
                const openBtn = header?.querySelector('button[aria-label="Open Studio"]');
                const gearBtn = header?.querySelector('button[aria-label="Studio settings"]');

                const br = brand?.getBoundingClientRect();
                const gr = gearBtn?.getBoundingClientRect();
                const or = openBtn?.getBoundingClientRect();
                const hr = header?.getBoundingClientRect();
                const heroRect = hero?.getBoundingClientRect();
                const headerStyle = header ? window.getComputedStyle(header) : null;
                const headerOverlapsHero = Boolean(hr && heroRect && heroRect.height > 0 && hr.bottom > heroRect.top + 2);
                const heroGapPx = (hr && heroRect && heroRect.height > 0) ? (heroRect.top - hr.bottom) : null;
                const headerSticky = headerStyle?.position === 'sticky';
                const headerOpaque = Boolean(headerStyle && /^rgb\(/.test(headerStyle.backgroundColor));
                const headerNoNegMargins = Boolean(
                    headerStyle
                    && parseFloat(headerStyle.marginLeft) >= -0.5
                    && parseFloat(headerStyle.marginRight) >= -0.5,
                );
                const headerButtons = Array.from(header?.querySelectorAll('button') || []).filter(b => b.getBoundingClientRect().width > 0);
                const minHeaderTargetH = headerButtons.reduce((min, b) => Math.min(min, b.getBoundingClientRect().height), Infinity);
                const minHeaderTargetW = headerButtons.reduce((min, b) => Math.min(min, b.getBoundingClientRect().width), Infinity);
                const studioBtn = navButtons.find(b => b.textContent?.trim() === 'Studio');
                const projectsBtn = navButtons.find(b => b.textContent?.trim() === 'My Projects');
                const equalSegmentedTabs = Boolean(
                    studioBtn && projectsBtn
                    && Math.abs(studioBtn.getBoundingClientRect().width - projectsBtn.getBoundingClientRect().width) <= 2.5,
                );

                const brandOverlapsGear = Boolean(br && gr && br.right > gr.left + 1 && Math.abs(br.top - gr.top) < 20);
                let tabOverlapsBrand = false;
                let truncatedTabs = [];
                for (const btn of navButtons) {
                    const r = btn.getBoundingClientRect();
                    if (br && Math.abs(br.top - r.top) < 20 && br.right > r.left + 1) {
                        tabOverlapsBrand = true;
                    }
                    if (btn.scrollWidth > btn.clientWidth + 2) {
                        truncatedTabs.push(btn.textContent?.trim());
                    }
                }

                const chatPanel = document.querySelector('[data-testid="home-chat-panel"]');
                const chatHasTransport = Boolean(chatPanel?.querySelector('[data-testid="home-deck-transport"]'));
                const textarea = document.getElementById('home-music-request');
                const taRect = textarea?.getBoundingClientRect();
                const sendBtn = chatPanel?.querySelector('button[aria-label="Send"]');
                const sendRect = sendBtn?.getBoundingClientRect();

                return {
                    docOverflow,
                    headerHeight: hr?.height ?? 0,
                    headerOverlapsHero,
                    heroGapPx,
                    headerSticky,
                    headerOpaque,
                    headerNoNegMargins,
                    minHeaderTargetH,
                    minHeaderTargetW,
                    equalSegmentedTabs,
                    brandOverlapsGear,
                    tabOverlapsBrand,
                    truncatedTabs,
                    visibleTabLabels: navButtons.map(b => b.textContent?.trim()),
                    openBtnRightOverflow: or ? or.right - window.innerWidth : 0,
                    chatHasTransport,
                    textareaWidth: taRect?.width ?? 0,
                    sendBtnVisible: Boolean(sendRect && sendRect.width >= 44 && sendRect.right <= window.innerWidth + 1),
                };
            });

            check(metrics.docOverflow <= 1, `${vp.label}: no horizontal page scroll (overflow=${metrics.docOverflow})`);
            check(metrics.headerSticky, `${vp.label}: header is sticky`);
            check(metrics.headerOpaque, `${vp.label}: header has opaque background`);
            check(metrics.headerNoNegMargins, `${vp.label}: header has zero negative horizontal margins`);
            check(metrics.minHeaderTargetH >= 43.5 && metrics.minHeaderTargetW >= 43.5, `${vp.label}: all header touch targets >= 44x44px (min ${metrics.minHeaderTargetW.toFixed(0)}x${metrics.minHeaderTargetH.toFixed(0)})`);
            check(!metrics.headerOverlapsHero, `${vp.label}: sticky header never overlaps hero heading`);
            check(!metrics.brandOverlapsGear, `${vp.label}: brand does not overlap settings icon`);
            check(!metrics.tabOverlapsBrand, `${vp.label}: nav tabs do not overlap brand wordmark`);
            check(metrics.truncatedTabs.length === 0, `${vp.label}: no truncated nav tabs (${JSON.stringify(metrics.truncatedTabs)})`);
            check(metrics.openBtnRightOverflow <= 1, `${vp.label}: Open Studio button fits inside viewport (delta=${metrics.openBtnRightOverflow.toFixed(1)})`);
            check(!metrics.chatHasTransport, `${vp.label}: Chat panel is cleanly separated from transport/deck controls`);
            check(metrics.textareaWidth >= 140, `${vp.label}: chat textarea has usable width (${metrics.textareaWidth.toFixed(1)}px)`);
            check(metrics.sendBtnVisible, `${vp.label}: Generate/Send button is fully visible`);

            if (vp.w < 600 && vp.h >= 500) {
                check(
                    metrics.visibleTabLabels.includes('Studio') && metrics.visibleTabLabels.includes('My Projects'),
                    `${vp.label}: full Studio & My Projects labels visible (${JSON.stringify(metrics.visibleTabLabels)})`,
                );
                check(metrics.equalSegmentedTabs, `${vp.label}: Studio & My Projects are equal-width segmented columns`);
                if (vp.h <= 620) {
                    check(metrics.heroGapPx === null, `${vp.label}: short viewport reserves hero space for the chat`);
                } else {
                    check(metrics.heroGapPx !== null && metrics.heroGapPx >= 15.5, `${vp.label}: >= 16px breathing space before hero (${metrics.heroGapPx?.toFixed(1)}px)`);
                }
            }
            if (vp.h < 500) {
                check(metrics.headerHeight >= 46 && metrics.headerHeight <= 50, `${vp.label}: single 48px landscape header (${metrics.headerHeight.toFixed(1)}px)`);
            }

            if (vp.w <= 899 || (vp.touch && vp.w <= 1024) || (vp.h < 500 && vp.w > vp.h)) {
                await page.getByTestId('home-chat-meter').waitFor({ state: 'visible' });
                await page.getByTestId('home-chat-transport').getByRole('button', { name: 'Deck', exact: true }).click();
                const sheet = page.getByRole('dialog', { name: 'Deck controls' });
                await sheet.waitFor({ state: 'visible' });
                const count = await sheet.locator('[data-pad-stem]:visible').count();
                check(count === 5, `${vp.label}: all 5 stem pads are reachable from Deck (count=${count})`);
                await sheet.getByRole('button', { name: 'Close Deck' }).click();
            }

            if (vp.shot) {
                await page.screenshot({ path: path.join(OUT_DIR, vp.shot), fullPage: false });
            }
            await ctx.close();
        }

        // ============================================================
        // 2. HOME REAL TOUCH AUDIO UNLOCK & STEM PAD SOUND VERIFICATION
        // ============================================================
        console.log('\n[Home Audio] Verifying first-tap WebAudio unlock + real PCM signal on DRUMS, BASS, MELODY, VOICE, FX');
        {
            const ctx = await browser.newContext({
                viewport: { width: 390, height: 844 },
                hasTouch: true,
                isMobile: true,
            });
            const page = await ctx.newPage();

            // Intercept AudioContext.prototype.createGain / destination connections to tap real PCM RMS!
            await page.addInitScript(() => {
                const OrigAC = window.AudioContext || window.webkitAudioContext;
                if (!OrigAC) return;
                const contexts = [];
                window.__qaAudioContexts = contexts;
                window.__qaPeakRms = 0;

                const origConnect = AudioNode.prototype.connect;
                AudioNode.prototype.connect = function (...args) {
                    const target = args[0];
                    try {
                        if (target && this.context && target === this.context.destination) {
                            if (!this.context.__qaAnalyser) {
                                const analyser = this.context.createAnalyser();
                                analyser.fftSize = 256;
                                origConnect.call(analyser, this.context.destination);
                                this.context.__qaAnalyser = analyser;
                                contexts.push(this.context);
                                const buf = new Float32Array(analyser.fftSize);
                                const sample = () => {
                                    if (this.context.state === 'running') {
                                        analyser.getFloatTimeDomainData(buf);
                                        let sum = 0;
                                        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
                                        const rms = Math.sqrt(sum / buf.length);
                                        if (rms > window.__qaPeakRms) window.__qaPeakRms = rms;
                                    }
                                    requestAnimationFrame(sample);
                                };
                                requestAnimationFrame(sample);
                            }
                            return origConnect.call(this, this.context.__qaAnalyser);
                        }
                    } catch {
                        /* fallback */
                    }
                    return origConnect.apply(this, args);
                };
            });

            await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle', timeout: 30000 });
            await page.getByTestId('home-chat-meter').waitFor({ state: 'visible' });
            await page.getByTestId('home-chat-transport').getByRole('button', { name: 'Deck', exact: true }).click();
            await page.waitForSelector('[data-testid="home-stem-pad-strip"]', { timeout: 15000 });
            await page.waitForTimeout(500);

            // Test Enable Audio button first
            await page.locator('[data-testid="home-enable-audio"]').click();
            await page.waitForTimeout(300);
            const afterEnable = await page.evaluate(() => ({
                peakRms: window.__qaPeakRms,
                states: (window.__qaAudioContexts || []).map(c => c.state),
                status: document.querySelector('[data-testid="home-audio-status"]')?.textContent || '',
            }));
            check(afterEnable.states.includes('running'), `Enable audio unlocks AudioContext (${JSON.stringify(afterEnable.states)})`);
            check(afterEnable.peakRms > 0.001, `Enable audio test tone produces audible PCM output (peakRms=${afterEnable.peakRms.toFixed(4)})`);

            // Now test every single stem button via pointerdown/tap
            for (const stem of ['drums', 'bass', 'melody', 'voice', 'fx']) {
                await page.evaluate(() => { window.__qaPeakRms = 0; });
                const pad = page.locator(`[data-testid="home-stem-pad-strip"] [data-pad-stem="${stem}"]`);
                await pad.scrollIntoViewIfNeeded();
                await pad.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch', isPrimary: true });
                await page.waitForTimeout(350);
                const stemResult = await page.evaluate((s) => {
                    const btn = document.querySelector(`[data-testid="home-stem-pad-strip"] [data-pad-stem="${s}"]`);
                    return {
                        peakRms: window.__qaPeakRms,
                        pressed: btn?.getAttribute('aria-pressed'),
                        cueing: btn?.getAttribute('data-cueing'),
                        states: (window.__qaAudioContexts || []).map(c => c.state),
                    };
                }, stem);
                check(stemResult.states.includes('running'), `Stem ${stem.toUpperCase()}: AudioContext running`);
                check(stemResult.peakRms > 0.001, `Stem ${stem.toUpperCase()}: produces real audible PCM audio on first tap (peakRms=${stemResult.peakRms.toFixed(4)})`);
                check(stemResult.pressed === 'true' || stemResult.cueing === 'true', `Stem ${stem.toUpperCase()}: visual active/cueing feedback set (pressed=${stemResult.pressed}, cueing=${stemResult.cueing})`);
            }

            // Live rotation while Home audio is playing
            await page.setViewportSize({ width: 844, height: 390 });
            await page.waitForTimeout(450);
            const afterRotate = await page.evaluate(() => ({
                states: (window.__qaAudioContexts || []).map(c => c.state),
                overflow: document.documentElement.scrollWidth - window.innerWidth,
            }));
            check(afterRotate.states.includes('running'), `Home live rotation keeps AudioContext running`);
            check(afterRotate.overflow <= 1, `Home live rotation produces zero horizontal scroll`);

            await ctx.close();
        }

        // ============================================================
        // 3. VIBECODER (#studio=code) ACROSS ALL WIDTHS + ROTATION
        // ============================================================
        const vibeViewports = [
            { label: 'vibe-320x568-portrait', w: 320, h: 568, touch: true },
            { label: 'vibe-360x780-portrait', w: 360, h: 780, touch: true, shot: 'after_vibecoder_portrait_360x780.png' },
            { label: 'vibe-390x844-portrait', w: 390, h: 844, touch: true, shot: 'after_vibecoder_portrait_390x844.png' },
            { label: 'vibe-430x932-portrait', w: 430, h: 932, touch: true },
            { label: 'vibe-667x375-landscape', w: 667, h: 375, touch: true },
            { label: 'vibe-844x390-landscape', w: 844, h: 390, touch: true, shot: 'after_vibecoder_landscape_844x390.png' },
            { label: 'vibe-768x1024-tablet', w: 768, h: 1024, touch: true },
            { label: 'vibe-1440x900-desktop', w: 1440, h: 900, touch: false, shot: 'after_vibecoder_desktop_1440x900.png' },
        ];

        for (const vp of vibeViewports) {
            console.log(`\n[VibeCoder] ${vp.label} (${vp.w}x${vp.h})`);
            const ctx = await browser.newContext({
                viewport: { width: vp.w, height: vp.h },
                hasTouch: vp.touch,
                isMobile: vp.touch && vp.w < 700,
            });
            const page = await ctx.newPage();
            await page.goto(`${BASE_URL}/#studio=code`, { waitUntil: 'networkidle', timeout: 30000 });
            await page.waitForSelector('[data-vibecoder-workspace="true"]', { timeout: 15000 });
            await page.waitForTimeout(800);

            const metrics = await page.evaluate(() => {
                const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
                const modeGroup = document.querySelector('[aria-label="Code workspace views"]');
                const wrench = document.querySelector('summary[aria-label="Studio IDE pairing and mixer drafts"]');
                const mgRect = modeGroup?.getBoundingClientRect();
                const wrRect = wrench?.getBoundingClientRect();
                const wrenchSameRow = Boolean(mgRect && wrRect && Math.abs(mgRect.top - wrRect.top) < 18);

                const toolbar = document.querySelector('[data-testid="vibecoder-editor-toolbar"]');
                const tbRect = toolbar?.getBoundingClientRect();
                const codeCanvas = document.querySelector('[data-code-canvas="true"]');
                const ccRect = codeCanvas?.getBoundingClientRect();
                const softWrap = codeCanvas?.getAttribute('data-soft-wrap');
                const shortcut = Array.from(document.querySelectorAll('span')).find(el => el.textContent?.includes('Ctrl / Cmd + Enter'));
                const shortcutVisible = shortcut ? window.getComputedStyle(shortcut).display !== 'none' : false;

                // Check Tree / Spectrum / Oscilloscope buttons exist and are reachable
                const treeBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Tree');
                const oscBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Oscilloscope');

                // Check split columns in landscape
                const editorCol = codeCanvas?.closest('[class*="editorCol"]');
                const visCol = treeBtn?.closest('[class*="visualizerCol"]');
                const edRect = editorCol?.getBoundingClientRect();
                const visRect = visCol?.getBoundingClientRect();
                const sideBySide = Boolean(edRect && visRect && visRect.left >= edRect.right - 4 && Math.abs(edRect.top - visRect.top) < 20);

                // Check audio unlock banner does not overlap workspace nav tabs (2D intersection)
                const banner = document.querySelector('[data-ios-audio-banner="true"]');
                const navTabs = document.querySelector('.wb-tabs');
                const br = banner?.getBoundingClientRect();
                const nr = navTabs?.getBoundingClientRect();
                const bannerOverlapsTabs = Boolean(
                    br && nr && br.height > 0 && br.width > 0
                    && br.left < nr.right - 1 && br.right > nr.left + 1
                    && br.top < nr.bottom - 1 && br.bottom > nr.top + 1,
                );

                return {
                    docOverflow,
                    wrenchSameRow,
                    toolbarHeight: tbRect?.height ?? 0,
                    codeCanvasHeight: ccRect?.height ?? 0,
                    visibleCodeLines: Math.floor(((ccRect?.height ?? 0) - 20) / 24),
                    softWrap,
                    shortcutVisible,
                    hasVisualChips: Boolean(treeBtn && oscBtn),
                    sideBySide,
                    bannerOverlapsTabs,
                };
            });

            check(metrics.docOverflow <= 1, `${vp.label}: zero horizontal page scroll (overflow=${metrics.docOverflow})`);
            check(metrics.wrenchSameRow, `${vp.label}: wrench tools button stays on same row as view switcher`);
            check(!metrics.bannerOverlapsTabs, `${vp.label}: audio banner does not overlap workspace tabs`);
            check(metrics.hasVisualChips, `${vp.label}: Tree & Oscilloscope visual buttons present`);

            if (vp.w < 768 && vp.h >= 500) {
                check(metrics.toolbarHeight <= 112, `${vp.label}: compact <=2-row toolbar (${metrics.toolbarHeight.toFixed(1)}px)`);
                check(metrics.visibleCodeLines >= 10, `${vp.label}: at least 10 visible code lines (${metrics.visibleCodeLines} lines, ${metrics.codeCanvasHeight.toFixed(1)}px)`);
                check(metrics.softWrap === 'true', `${vp.label}: soft line wrapping ON by default on phone`);
                check(!metrics.shortcutVisible, `${vp.label}: Ctrl/Cmd+Enter hint hidden on phone`);
            }
            if (vp.h < 500) {
                check(metrics.toolbarHeight <= 56, `${vp.label}: single-row landscape toolbar (${metrics.toolbarHeight.toFixed(1)}px)`);
                check(metrics.sideBySide, `${vp.label}: 2-column Editor | Visualizer split in landscape`);
                check(!metrics.shortcutVisible, `${vp.label}: Ctrl/Cmd+Enter hint hidden in phone landscape`);
            }
            if (vp.w >= 1440) {
                check(metrics.softWrap === 'false', `${vp.label}: desktop preserves default non-wrap`);
                check(metrics.sideBySide, `${vp.label}: desktop preserves side-by-side split`);
                check(metrics.shortcutVisible, `${vp.label}: desktop keeps Ctrl/Cmd+Enter shortcut hint`);
            }

            if (vp.shot) {
                await page.screenshot({ path: path.join(OUT_DIR, vp.shot), fullPage: false });
            }

            // Live rotation & wrap toggle check on 390x844
            if (vp.label === 'vibe-390x844-portrait') {
                // Toggle wrap off and back on
                const wrapBtn = page.locator('[data-wrap-toggle="true"]');
                await wrapBtn.click();
                const wrappedAfterOff = await page.locator('[data-code-canvas="true"]').getAttribute('data-soft-wrap');
                check(wrappedAfterOff === 'false', 'VibeCoder: soft-wrap toggle turns wrapping OFF cleanly');
                await wrapBtn.click();
                const wrappedAfterOn = await page.locator('[data-code-canvas="true"]').getAttribute('data-soft-wrap');
                check(wrappedAfterOn === 'true', 'VibeCoder: soft-wrap toggle turns wrapping back ON cleanly');

                // Edit text & set cursor selection, then rotate portrait -> landscape -> portrait
                const editor = page.locator('#strudel-code-editor');
                await editor.focus();
                const marker = '// live-rotation-check\n';
                await page.evaluate((m) => {
                    const ta = document.getElementById('strudel-code-editor');
                    if (!ta) return;
                    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
                    setter.call(ta, m + ta.value);
                    ta.dispatchEvent(new Event('input', { bubbles: true }));
                    ta.setSelectionRange(8, 16);
                }, marker);
                await page.waitForTimeout(200);

                await page.setViewportSize({ width: 844, height: 390 });
                await page.waitForTimeout(400);
                const stateLand = await page.evaluate(() => {
                    const ta = document.getElementById('strudel-code-editor');
                    return {
                        hasMarker: ta?.value.startsWith('// live-rotation-check'),
                        selStart: ta?.selectionStart,
                        selEnd: ta?.selectionEnd,
                    };
                });
                check(stateLand.hasMarker, 'VibeCoder rotation to landscape preserves edited code');
                check(stateLand.selStart === 8 && stateLand.selEnd === 16, `VibeCoder rotation preserves cursor/selection (${stateLand.selStart}..${stateLand.selEnd})`);

                await page.setViewportSize({ width: 390, height: 844 });
                await page.waitForTimeout(400);
                const stateBack = await page.evaluate(() => {
                    const ta = document.getElementById('strudel-code-editor');
                    return {
                        hasMarker: ta?.value.startsWith('// live-rotation-check'),
                        selStart: ta?.selectionStart,
                        selEnd: ta?.selectionEnd,
                    };
                });
                check(stateBack.hasMarker && stateBack.selStart === 8 && stateBack.selEnd === 16, 'VibeCoder rotation back to portrait preserves code & selection');
            }

            await ctx.close();
        }
    } finally {
        await browser.close();
    }

    console.log('\n========================================');
    if (failures.length > 0) {
        console.error(`FAILED ${failures.length} check(s):`);
        for (const f of failures) console.error(' -', f);
        process.exit(1);
    }
    console.log('ALL VIBECODER + HOME MOBILE & AUDIO CHECKS PASSED!');
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});

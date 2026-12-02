// Optical key proof sheet: opens the static sheet in headless Chromium, checks the recipe
// against the style rules, and writes a 2x screenshot next to it.
//   node tools/capture-optical-button-sheet.mjs
import assert from 'node:assert/strict';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHEET = path.join(ROOT, 'docs/design/studio-ui/verification/optical-button/zcode');
const executable = process.env.AETHER_QA_BROWSER ?? [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(candidate => { try { return statSync(candidate).isFile(); } catch { return false; } });
assert.ok(executable, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const FORBIDDEN = ['#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d', '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0'];
const toHex = value => '#' + value.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');

mkdirSync(SHEET, { recursive: true });
const browser = await chromium.launch({ executablePath: executable, headless: true, args: ['--no-first-run', '--no-default-browser-check'] });
const report = { testedAt: new Date().toISOString(), errors: [] };
try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    page.on('pageerror', error => report.errors.push(String(error)));
    await page.goto('file:///' + SHEET.replace(/\\/g, '/') + '/optical-button-sheet.html', { waitUntil: 'load' });
    await page.waitForTimeout(300);

    report.keys = await page.evaluate(() => [...document.querySelectorAll('.optical-key')].map(key => {
        const style = getComputedStyle(key);
        const rect = key.getBoundingClientRect();
        const face = getComputedStyle(key, '::before');
        return {
            text: key.textContent.trim(), width: Math.round(rect.width), height: Math.round(rect.height),
            color: style.color, background: style.backgroundColor, radius: style.borderRadius,
            faceRadius: face.borderRadius, shadow: style.boxShadow, faceShadow: face.boxShadow,
            transition: style.transitionProperty, overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
    }));
    report.options = await page.evaluate(() => [...document.querySelectorAll('.command-option, .command-row')].map(option => {
        const style = getComputedStyle(option);
        return { text: option.textContent.trim().slice(0, 30), height: Math.round(option.getBoundingClientRect().height), shadow: style.boxShadow, background: style.backgroundImage };
    }));

    // Reduced motion removes every transition; measure the states with it on, so the
    // settled geometry is read deterministically rather than mid-tween.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    report.reducedMotion = await page.evaluate(() => getComputedStyle(document.querySelector('.optical-key')).transitionDuration);
    // Hover must not lift the key; a press must travel down, never up.
    report.motion = await page.evaluate(async () => {
        const settle = () => new Promise(resolve => setTimeout(resolve, 60));
        const key = document.querySelector('.optical-key:not(.is-hover):not(.is-active):not(.is-focus)');
        const rest = key.getBoundingClientRect().top;
        key.classList.add('is-hover');
        await settle();
        const hover = key.getBoundingClientRect().top;
        key.classList.remove('is-hover');
        key.classList.add('is-active');
        await settle();
        const active = key.getBoundingClientRect().top;
        key.classList.remove('is-active');
        await settle();
        return { rest, hover, active };
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const png = await page.screenshot({ fullPage: true, path: path.join(SHEET, 'optical-button-sheet.png') });
    const { data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const seen = new Set();
    for (let i = 0; i < data.length; i += 3 * 97) seen.add('#' + [data[i], data[i + 1], data[i + 2]].map(v => v.toString(16).padStart(2, '0')).join(''));
    report.coldPixels = [...seen].filter(hex => FORBIDDEN.includes(hex));
} finally {
    await browser.close();
}

const colours = report.keys.flatMap(key => [key.color, key.background, ...key.shadow.match(/rgb\([^)]*\)/g) ?? [], ...key.faceShadow.match(/rgb\([^)]*\)/g) ?? []]).map(toHex);
report.coldComputed = colours.filter(hex => FORBIDDEN.includes(hex));
report.minHeight = Math.min(...report.keys.map(key => key.height));
report.minOptionHeight = Math.min(...report.options.map(option => option.height));
writeFileSync(path.join(SHEET, 'sheet-run.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
    keys: report.keys.length, minHeight: report.minHeight, minOptionHeight: report.minOptionHeight,
    motion: report.motion, reducedMotion: report.reducedMotion, coldComputed: report.coldComputed,
    coldPixels: report.coldPixels, errors: report.errors, overflow: report.keys.some(key => key.overflow),
}, null, 2));

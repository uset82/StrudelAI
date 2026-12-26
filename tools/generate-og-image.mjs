#!/usr/bin/env node

/**
 * Generate Open Graph image for StrudelAI (1200x630 PNG).
 * Uses StrudelAI's forest-olive anodized, CNC brass, and chlorophyll palette (zero cold blue).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outputPath = join(__dirname, '..', 'public', 'static', 'og-image.png');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }

    body {
      width: 1200px;
      height: 630px;
      background: linear-gradient(145deg, #0c130f 0%, #101814 55%, #18231d 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      position: relative;
      overflow: hidden;
      color: #eef2eb;
    }

    /* Subtle upper-left chlorophyll ambient glow + lower-right warm brass glow (zero cold blue). */
    body::before {
      content: "";
      position: absolute;
      width: 680px;
      height: 680px;
      background: radial-gradient(circle, rgba(126, 224, 88, 0.11) 0%, rgba(79, 154, 50, 0.03) 45%, transparent 72%);
      top: -260px;
      left: -180px;
      border-radius: 50%;
    }

    body::after {
      content: "";
      position: absolute;
      width: 560px;
      height: 560px;
      background: radial-gradient(circle, rgba(230, 166, 82, 0.12) 0%, rgba(185, 130, 61, 0.03) 48%, transparent 72%);
      bottom: -240px;
      right: -120px;
      border-radius: 50%;
    }

    .chassis {
      position: relative;
      z-index: 1;
      width: 1080px;
      height: 520px;
      padding: 46px 58px 42px;
      border-radius: 22px;
      background: linear-gradient(160deg, #1d2922 0%, #18231d 50%, #101814 100%);
      border: 1px solid #35483e;
      box-shadow:
        0 26px 64px rgba(3, 8, 5, 0.72),
        inset 0 1px 0 rgba(238, 242, 235, 0.08),
        inset 0 -1px 0 rgba(3, 8, 5, 0.55);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }

    .top-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .brand-mark {
      display: inline-flex;
      align-items: center;
      gap: 16px;
    }

    .emblem {
      width: 58px;
      height: 58px;
      border-radius: 14px;
      background: linear-gradient(180deg, #f6b765 0%, #e6a652 100%);
      border: 1px solid #b9823d;
      box-shadow:
        inset 0 1px 0 #ffe0ae,
        0 3px 0 #6b4a1f,
        0 10px 24px rgba(3, 8, 5, 0.55);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 32px;
      font-weight: 800;
      color: #101814;
      letter-spacing: -0.04em;
    }

    .eyebrow {
      font-size: 15px;
      font-weight: 600;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #b9c8ba;
    }

    .live-pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 10px 18px;
      border-radius: 999px;
      background: #0c130f;
      border: 1px solid #35483e;
      box-shadow: inset 0 2px 5px rgba(3, 8, 5, 0.6);
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #aee078;
    }

    .live-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #7ee058;
      box-shadow: 0 0 12px rgba(126, 224, 88, 0.75);
    }

    .hero {
      display: flex;
      flex-direction: column;
      gap: 18px;
      margin: 6px 0;
    }

    h1 {
      font-size: 92px;
      font-weight: 800;
      line-height: 1;
      letter-spacing: -0.03em;
      color: #eef2eb;
    }

    h1 .chlorophyll {
      color: #aee078;
    }

    .brass-rule {
      width: 240px;
      height: 3px;
      border-radius: 2px;
      background: linear-gradient(90deg, #f6b765 0%, #e6a652 55%, transparent 100%);
    }

    .tagline {
      font-size: 38px;
      font-weight: 500;
      line-height: 1.25;
      color: #eef2eb;
    }

    .workspaces {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 4px;
    }

    .chip {
      padding: 8px 15px;
      border-radius: 8px;
      background: #0c130f;
      border: 1px solid #35483e;
      box-shadow: inset 0 2px 4px rgba(3, 8, 5, 0.5);
      font-size: 18px;
      font-weight: 500;
      color: #b9c8ba;
    }

    .bottom-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-top: 20px;
      border-top: 1px solid #35483e;
    }

    .url {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 28px;
      font-weight: 700;
      color: #f6b765;
      letter-spacing: 0.01em;
    }

    .meta {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 18px;
      color: #8fa293;
    }
  </style>
</head>
<body>
  <div class="chassis">
    <div class="top-row">
      <div class="brand-mark">
        <div class="emblem">S</div>
        <span class="eyebrow">Music Workstation</span>
      </div>
      <div class="live-pill">
        <span class="live-dot"></span>
        <span>Live Strudel Audio</span>
      </div>
    </div>

    <div class="hero">
      <h1><span class="chlorophyll">Strudel</span>AI</h1>
      <div class="brass-rule"></div>
      <div class="tagline">Turn a sentence into live Strudel music</div>
      <div class="workspaces">
        <span class="chip">Code</span>
        <span class="chip">Arrange</span>
        <span class="chip">Garden</span>
        <span class="chip">DJ</span>
        <span class="chip">SSNN</span>
        <span class="chip">Voice Lab</span>
      </div>
    </div>

    <div class="bottom-row">
      <div class="url">strudelai.party</div>
      <div class="meta">Browser workstation · AGPL-3.0</div>
    </div>
  </div>
</body>
</html>
`;

async function launchBrowser() {
  const args = ['--disable-gpu', '--no-sandbox'];
  if (process.env.AETHER_QA_BROWSER && existsSync(process.env.AETHER_QA_BROWSER)) {
    return chromium.launch({ headless: true, executablePath: process.env.AETHER_QA_BROWSER, args });
  }
  const browserCache = process.env.LOCALAPPDATA && join(
    process.env.LOCALAPPDATA,
    'ms-playwright',
    'chromium-1248',
    'chrome-win64',
    'chrome.exe',
  );
  try {
    return await chromium.launch({ headless: true, channel: 'msedge', args });
  } catch {
    if (browserCache && existsSync(browserCache)) {
      return chromium.launch({ headless: true, executablePath: browserCache, args });
    }
    return chromium.launch({ headless: true, args });
  }
}

async function generateImage() {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });
    await page.setContent(html, { waitUntil: 'load' });
    const screenshot = await page.screenshot({ type: 'png', omitBackground: false });
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, screenshot);
    console.log(`OG image generated (1200x630): ${outputPath} (${screenshot.length} bytes)`);
  } finally {
    await browser.close();
  }
}

generateImage().catch((err) => {
  console.error('Error generating OG image:', err);
  process.exit(1);
});

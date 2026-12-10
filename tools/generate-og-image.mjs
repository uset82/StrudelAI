#!/usr/bin/env node

/**
 * Generate Open Graph image for StrudelAI
 * Creates a 1200x630 image matching the app's dark, neon visual style
 */

import { chromium } from 'playwright-core';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { writeFileSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outputPath = join(__dirname, '..', 'public', 'static', 'og-image.png');

const html = `
<!DOCTYPE html>
<html>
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
      background: linear-gradient(135deg, #090b10 0%, #151922 100%);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      position: relative;
      overflow: hidden;
    }
    
    /* Neon glow background effect */
    body::before {
      content: '';
      position: absolute;
      width: 600px;
      height: 600px;
      background: radial-gradient(circle, rgba(16, 185, 129, 0.15) 0%, transparent 70%);
      top: -200px;
      right: -100px;
      border-radius: 50%;
    }
    
    body::after {
      content: '';
      position: absolute;
      width: 400px;
      height: 400px;
      background: radial-gradient(circle, rgba(59, 130, 246, 0.1) 0%, transparent 70%);
      bottom: -100px;
      left: -50px;
      border-radius: 50%;
    }
    
    .container {
      z-index: 1;
      text-align: center;
      padding: 60px;
    }
    
    .logo-area {
      margin-bottom: 40px;
    }
    
    .logo {
      width: 120px;
      height: 120px;
      background: linear-gradient(135deg, #10b981 0%, #3b82f6 100%);
      border-radius: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 64px;
      font-weight: 800;
      color: #fff;
      text-shadow: 0 2px 20px rgba(16, 185, 129, 0.5);
      box-shadow: 0 10px 40px rgba(16, 185, 129, 0.3);
      margin: 0 auto;
    }
    
    h1 {
      font-size: 92px;
      font-weight: 800;
      color: #f1f5f9;
      margin-bottom: 24px;
      letter-spacing: -0.02em;
      text-shadow: 0 2px 30px rgba(16, 185, 129, 0.3);
    }
    
    .tagline {
      font-size: 40px;
      color: #94a3b8;
      margin-bottom: 32px;
      font-weight: 400;
      line-height: 1.4;
    }
    
    .url {
      font-size: 32px;
      color: #10b981;
      font-weight: 600;
      text-shadow: 0 0 20px rgba(16, 185, 129, 0.5);
    }
    
    .accent-line {
      width: 200px;
      height: 4px;
      background: linear-gradient(90deg, transparent, #10b981, transparent);
      margin: 32px auto;
      border-radius: 2px;
      box-shadow: 0 0 20px rgba(16, 185, 129, 0.5);
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="logo-area">
      <div class="logo">S</div>
    </div>
    <h1>StrudelAI</h1>
    <div class="accent-line"></div>
    <div class="tagline">Turn a sentence into live Strudel music</div>
    <div class="url">strudelai.party</div>
  </div>
</body>
</html>
`;

async function generateImage() {
  console.log('Launching browser...');
  const browser = await chromium.launch();
  
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 2, // High DPI for crisp image
    });
    
    await page.setContent(html);
    
    console.log('Taking screenshot...');
    const screenshot = await page.screenshot({
      type: 'png',
      omitBackground: false,
    });
    
    writeFileSync(outputPath, screenshot);
    console.log(`✓ OG image generated: ${outputPath}`);
    
  } finally {
    await browser.close();
  }
}

generateImage().catch(err => {
  console.error('Error generating OG image:', err);
  process.exit(1);
});

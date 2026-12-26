import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

/** SHA-256 of the official text, https://www.gnu.org/licenses/agpl-3.0.txt. */
const AGPL_3_SHA256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0';

function readPngDimensions(buffer: Buffer): { width: number; height: number } {
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(buffer.length >= 24, 'PNG file is unexpectedly short');
    assert.ok(buffer.subarray(0, 8).equals(pngSignature), 'File is not a valid PNG');
    assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR', 'PNG missing IHDR chunk');
    return {
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
    };
}

test('LICENSE is the official GNU AGPL-3.0 text, word for word, and matches package.json', () => {
    assert.ok(existsSync('LICENSE'), 'LICENSE file must exist at repo root');
    const licenseText = readFileSync('LICENSE', 'utf8').replace(/\r\n/g, '\n');
    assert.equal(
        createHash('sha256').update(licenseText).digest('hex'),
        AGPL_3_SHA256,
        'LICENSE must be the unchanged text of https://www.gnu.org/licenses/agpl-3.0.txt',
    );

    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { license?: string };
    assert.equal(pkg.license, 'AGPL-3.0-or-later', 'package.json license must match AGPL-3.0-or-later');

    const readme = readFileSync('README.md', 'utf8');
    assert.match(readme, /AGPL-3\.0-or-later/);
    assert.doesNotMatch(readme, /MIT License - See \[LICENSE\]/);
    assert.doesNotMatch(readme, /strudelzeroai\.app\.canner\.ca/);
    assert.match(readme, /https:\/\/strudelai\.party\//);
    assert.match(readme, /https:\/\/uset82\.github\.io\/StrudelAI\//);
});

test('Open Graph preview image exists, is 1200x630 PNG, and uses zero cold-blue palette', () => {
    const imagePath = 'public/static/og-image.png';
    assert.ok(existsSync(imagePath), 'public/static/og-image.png must exist');
    const dims = readPngDimensions(readFileSync(imagePath));
    assert.deepEqual(dims, { width: 1200, height: 630 }, 'OG preview image must be exactly 1200x630');

    const generator = readFileSync('tools/generate-og-image.mjs', 'utf8');
    const layout = readFileSync('src/app/layout.tsx', 'utf8');
    const forbiddenBlue = /#(?:3b82f6|090b10|f1f5f9|94a3b8|0e1218|151922|11161d|191f28|1a2029|262d37|20262d|2b333c|303640|0f1319|181d25|0d1117|0b0f14|afb6c0|9aa4b0)\b/i;
    assert.doesNotMatch(generator, forbiddenBlue, 'generate-og-image.mjs must not contain cold-blue hexes');
    assert.doesNotMatch(layout, forbiddenBlue, 'layout.tsx must not contain cold-blue hexes');
    assert.match(layout, /metadataBase:\s*new URL\(["']https:\/\/strudelai\.party["']\)/);
    assert.match(layout, /\/static\/og-image\.png/);
});

test('studio settings exposes a visible AGPL-3.0 source code link', () => {
    const popover = readFileSync('src/components/StudioSettingsPopover.tsx', 'utf8');
    assert.match(popover, /Source code \(AGPL-3\.0\)/);
    assert.match(popover, /https:\/\/github\.com\/uset82\/StrudelAI/);
});

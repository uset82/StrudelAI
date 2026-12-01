// Checks the DJ hardware token sheet, console scoping, and quick-prompt data.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STUDIO_QUICK_PROMPTS } from './src/lib/dj/djQuickPrompts';

async function main() {
  const tokens = readFileSync('src/styles/dj-hardware-tokens.css', 'utf8');
  for (const token of ['--dj-surface-0', '--dj-deck-a', '--dj-deck-b', '.dj-touch-lock']) {
    assert.ok(tokens.includes(token), `missing token: ${token}`);
  }

  const instruments = readFileSync('src/components/instruments.css', 'utf8');
  assert.ok(instruments.includes(':not(.dj-console-pro)'), 'console rules must be scoped');

  const strudel = STUDIO_QUICK_PROMPTS.filter((item) => item.mode === 'strudel');
  const dj = STUDIO_QUICK_PROMPTS.filter((item) => item.mode === 'dj');
  assert.equal(strudel.length, 4);
  assert.equal(dj.length, 5);
  assert.ok(strudel.every((item) => item.label && item.prompt));
  assert.ok(dj.every((item) => item.label && item.prompt));
  assert.equal(
    dj.filter((item) => item.listenFirst === true).length,
    1,
    'only the preview prompt should listen first',
  );

  console.log('DJ tokens and quick prompts assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

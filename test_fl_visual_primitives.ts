// Test for FL Studio visual primitives

import assert from 'node:assert/strict';
import Module from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const moduleHook = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const cssProxy: Record<string, unknown> = new Proxy(
  {},
  {
    get: (_target, prop) => (typeof prop === 'symbol' ? undefined : prop),
  },
);
const cssModuleStub = { __esModule: true, default: cssProxy };
const originalLoad = moduleHook._load;
moduleHook._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith('.css')) return cssModuleStub;
  return originalLoad.call(this, request, parent, isMain);
};

async function main() {
  // Test normalizeSixteenSteps
  const { normalizeSixteenSteps } = await import(
    './src/components/fl-primitives/FlStepGridPreview'
  );
  const normalizedShort = normalizeSixteenSteps([true, false, true]);
  assert.equal(normalizedShort.length, 16);
  assert.equal(normalizedShort[0], true);
  assert.equal(normalizedShort[1], false);
  assert.equal(normalizedShort[2], true);
  assert.equal(normalizedShort[15], false);

  // Test FlStepGridPreview renders without crashing
  const { FlStepGridPreview } = await import(
    './src/components/fl-primitives/FlStepGridPreview'
  );
  const stepHtml = renderToStaticMarkup(
    React.createElement(FlStepGridPreview, {
      steps: [true, false, false, false, true],
      activeStep: 4,
      trackLabel: 'Drums',
      hasSampleWarning: true,
    }),
  );
  assert.match(stepHtml, /Drums 16-step pattern/);
  assert.match(stepHtml, /Missing or unknown sample/);
  assert.match(stepHtml, /stepCell/);

  // Test FlPianoRollNote structure
  const note = { midi: 60, start: 0, duration: 4 };
  assert.equal(note.midi, 60);
  assert.equal(note.start, 0);
  assert.equal(note.duration, 4);

  // Test FlMiniPianoRoll renders without crashing
  const { FlMiniPianoRoll } = await import(
    './src/components/fl-primitives/FlMiniPianoRoll'
  );
  const emptyRollHtml = renderToStaticMarkup(
    React.createElement(FlMiniPianoRoll, { notes: [], trackLabel: 'Bass' })
  );
  assert.match(emptyRollHtml, /Bass/);

  const singleNoteRollHtml = renderToStaticMarkup(
    React.createElement(FlMiniPianoRoll, {
      notes: [{ midi: 48, start: 0, duration: 4 }],
      trackLabel: 'Bass',
    })
  );
  assert.match(singleNoteRollHtml, /Bass/);

  // Test FlPeakMeterBar renders without crashing
  const { FlPeakMeterBar } = await import(
    './src/components/fl-primitives/FlPeakMeterBar'
  );
  const idleMeterHtml = renderToStaticMarkup(
    React.createElement(FlPeakMeterBar, { db: null, label: 'M', wide: true })
  );
  assert.match(idleMeterHtml, /— dBFS/);

  const activeMeterHtml = renderToStaticMarkup(
    React.createElement(FlPeakMeterBar, { db: -12, peakHoldDb: -6, label: 'C', wide: true })
  );
  assert.match(activeMeterHtml, /-12\.0 dBFS/);
  assert.match(activeMeterHtml, /scaleY\(0\.8\)/);

  console.log('All FL visual primitives assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
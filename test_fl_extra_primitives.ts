// Test for the FL Studio extra primitives: hint bar, Edison header strip,
// FX slot badge, channel rack row controls, and the barrel re-exports.

import assert from 'node:assert/strict';
import Module from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Next.js bundles CSS modules; stub every `.css` import with an identity proxy
// so the components can render under plain tsx + react-dom/server.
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

const noop = () => {};

async function main() {
  // ── formatEdisonDuration ────────────────────────────────────────────
  const { formatEdisonDuration, FlEdisonHeader } = await import(
    './src/components/fl-primitives/FlEdisonHeader'
  );
  assert.equal(formatEdisonDuration(undefined), '00:00.000');
  assert.equal(formatEdisonDuration(Number.NaN), '00:00.000');
  assert.equal(formatEdisonDuration(Number.POSITIVE_INFINITY), '00:00.000');
  assert.equal(formatEdisonDuration(-5), '00:00.000');
  assert.equal(formatEdisonDuration(0), '00:00.000');
  assert.equal(formatEdisonDuration(65.432), '01:05.432');
  assert.equal(formatEdisonDuration(59.9995), '01:00.000');
  assert.equal(formatEdisonDuration(120), '02:00.000');
  assert.equal(formatEdisonDuration(3599.001), '59:59.001');

  // ── FlHintBar ───────────────────────────────────────────────────────
  const { FlHintBar } = await import('./src/components/fl-primitives/FlHintBar');

  const patHtml = renderToStaticMarkup(
    React.createElement(FlHintBar, {
      mode: 'PAT',
      onModeChange: noop,
      hintText: 'Audition the channel pattern',
      shortcutHint: 'L',
    }),
  );
  assert.match(patHtml, /role="group" aria-label="Transport mode"/);
  assert.match(patHtml, /data-hint="Audition the channel pattern"/);
  assert.match(patHtml, /data-hint="Play the Playlist arrangement"/);
  assert.match(patHtml, /data-shortcut="L"/);
  assert.match(patHtml, /aria-pressed="true">PAT</);
  assert.match(patHtml, /aria-pressed="false">SONG</);
  assert.match(patHtml, /class="flHintButton flHintButtonActive"/);
  assert.match(patHtml, /Audition the channel pattern/);
  assert.match(patHtml, /<kbd class="flHintKbd">L<\/kbd>/);

  const songHtml = renderToStaticMarkup(
    React.createElement(FlHintBar, { mode: 'SONG', onModeChange: noop }),
  );
  assert.match(songHtml, /aria-pressed="false">PAT</);
  assert.match(songHtml, /aria-pressed="true">SONG</);
  assert.match(songHtml, /class="flHintButton flHintButtonSongActive"/);
  assert.match(songHtml, /class="flHintText"><\/span>/);
  assert.doesNotMatch(songHtml, /<kbd/);

  // ── FlEdisonHeader ──────────────────────────────────────────────────
  const edisonHtml = renderToStaticMarkup(
    React.createElement(FlEdisonHeader, {
      clipTitle: 'Take 01 — Rhodes',
      sampleRateHz: 48000,
      channels: 1,
      bpm: 128,
      durationSec: 65.432,
      displayMode: 'spectral',
      onDisplayModeChange: noop,
    }),
  );
  assert.match(edisonHtml, /aria-label="Edison clip info"/);
  assert.match(edisonHtml, /Take 01 — Rhodes/);
  assert.match(edisonHtml, /48000 Hz/);
  assert.match(edisonHtml, /Mono/);
  assert.doesNotMatch(edisonHtml, /Stereo/);
  assert.match(edisonHtml, /128 BPM/);
  assert.match(edisonHtml, /01:05\.432/);
  assert.match(edisonHtml, /type="button"/);
  assert.match(edisonHtml, /aria-pressed="true">Spectral</);
  assert.match(edisonHtml, /aria-pressed="false">Waveform</);
  assert.match(edisonHtml, /flEdisonModeButton flEdisonModeButtonActive/);

  const defaultEdisonHtml = renderToStaticMarkup(
    React.createElement(FlEdisonHeader, {
      clipTitle: 'Voice Lab',
      bpm: 90,
      displayMode: 'waveform',
      onDisplayModeChange: noop,
    }),
  );
  assert.match(defaultEdisonHtml, /44100 Hz/);
  assert.match(defaultEdisonHtml, /Stereo/);
  assert.match(defaultEdisonHtml, /90 BPM/);
  assert.match(defaultEdisonHtml, /00:00\.000/);
  assert.match(defaultEdisonHtml, /aria-pressed="true">Waveform</);

  // ── FlFxSlotBadge ───────────────────────────────────────────────────
  const { FlFxSlotBadge } = await import(
    './src/components/fl-primitives/FlFxSlotBadge'
  );
  const activeSlotHtml = renderToStaticMarkup(
    React.createElement(
      FlFxSlotBadge,
      {
        slotIndex: 2,
        name: 'Reverb',
        valueText: '42.5%',
        active: true,
      },
      React.createElement('input', {
        type: 'range',
        className: 'fx-slot-slider',
        readOnly: true,
      }),
    ),
  );
  assert.match(activeSlotHtml, /Slot 02/);
  assert.match(activeSlotHtml, /data-active="true"/);
  assert.match(activeSlotHtml, /flFxSlotLed flGreen/);
  assert.match(activeSlotHtml, /Reverb/);
  assert.match(activeSlotHtml, /fx-slot-slider/);
  assert.match(activeSlotHtml, /42\.5%/);

  const bypassedSlotHtml = renderToStaticMarkup(
    React.createElement(FlFxSlotBadge, {
      slotIndex: 6,
      name: 'Delay',
      valueText: 'Bypass',
      active: false,
    }),
  );
  assert.match(bypassedSlotHtml, /Slot 06/);
  assert.match(bypassedSlotHtml, /data-active="false"/);
  assert.match(bypassedSlotHtml, /flFxSlotLed flEdge/);
  assert.doesNotMatch(bypassedSlotHtml, /flGreen/);
  assert.doesNotMatch(bypassedSlotHtml, /flFxSlotControl/);
  assert.match(bypassedSlotHtml, /Bypass/);

  // ── FlChannelRackButtons ───────────────────────────────────────────
  const { FlChannelRackButtons } = await import(
    './src/components/fl-primitives/FlChannelRackButtons'
  );
  const warnHtml = renderToStaticMarkup(
    React.createElement(FlChannelRackButtons, {
      routeNumber: 3,
      channelName: 'Kick',
      selected: true,
      muted: false,
      volumePercent: 74.6,
      hasSampleWarning: true,
      hasDraft: true,
      onSelect: noop,
      onToggleMute: noop,
    }),
  );
  assert.match(warnHtml, /aria-label="Mute Kick"/);
  assert.match(warnHtml, /aria-label="Select Kick source"/);
  assert.match(warnHtml, /aria-pressed="true"/);
  assert.match(warnHtml, /75%/);
  assert.match(warnHtml, /<span class="flChannelRoute">03<\/span>/);
  assert.match(warnHtml, /flChannelMuteLed flChannelMuteLedLive/);
  assert.match(warnHtml, /flChannelButton flChannelSelected/);
  assert.match(warnHtml, /data-sample-warning="true"/);
  assert.match(warnHtml, /flChannelSelection/);
  assert.match(warnHtml, /Draft/);

  const mutedHtml = renderToStaticMarkup(
    React.createElement(FlChannelRackButtons, {
      routeNumber: 12,
      channelName: 'Snare',
      selected: false,
      muted: true,
      volumePercent: 25,
      hasSampleWarning: false,
      hasDraft: false,
      onSelect: noop,
      onToggleMute: noop,
    }),
  );
  assert.match(mutedHtml, /aria-label="Mute Snare"/);
  assert.match(mutedHtml, /flChannelMuteLed flChannelMuteLedMuted/);
  assert.match(mutedHtml, /25%/);
  assert.match(mutedHtml, /<span class="flChannelRoute">12<\/span>/);
  assert.match(mutedHtml, /aria-pressed="false"/);
  assert.doesNotMatch(mutedHtml, /data-sample-warning/);
  assert.doesNotMatch(mutedHtml, /flChannelSelected/);
  assert.doesNotMatch(mutedHtml, /flChannelSelection/);
  assert.doesNotMatch(mutedHtml, /Draft/);

  // ── Barrel re-exports ───────────────────────────────────────────────
  const barrel = (await import('./src/components/fl-primitives')) as unknown as Record<
    string,
    unknown
  >;
  for (const name of [
    'FlStepGridPreview',
    'FlMiniPianoRoll',
    'FlPeakMeterBar',
    'FlHintBar',
    'FlEdisonHeader',
    'FlFxSlotBadge',
    'FlChannelRackButtons',
    'normalizeSixteenSteps',
    'formatEdisonDuration',
  ]) {
    assert.equal(typeof barrel[name], 'function', `${name} should be re-exported`);
  }

  console.log('All FL extra primitives assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

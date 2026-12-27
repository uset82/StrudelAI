// ZCode Wave 1 of the Live AI DJ & Championship plan (DJ4.30-DJ4.36).
//   npx tsx --test test_dj4_zcode_w1.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { CommandUpdateItemResult, DeckStemControlState, DjStemId, HybridDeckSnapshot } from './src/lib/dj/dj4Contracts';
import type { HostedCommandUpdate } from './src/lib/studio/hostedLanes';
import {
    MAX_REFUSED_SYNCS, controllerOwnershipLabel, countRefusedSync, deriveControllerOwnership, emptyPairingSyncTrace, readCommandUpdateResults,
    readControllerState, refusedCommandUpdates, rejectedUpdateRow, settleCommandUpdates, traceControlGranted, traceMusicianOverride, tracePaired,
    traceRejectedCommandUpdates, traceSyncFailed, traceSyncSucceeded,
} from './src/components/dj/pairingSyncTrace';
import {
    FOH_STALE_AFTER_MS, amberScale, beforeAfterLabel, dbToScale, fohHudNote, fohHudState, formatDb, missingSamplesLabel, missingSamplesTitle,
    overCeiling, speakerHealthLabel, speakerHealthTone, tapLabel, windowLabel,
} from './src/components/dj/fohEarsHudModel';
import { allStemsDefault, cueIsolation, dbToGain, deckSourceLock, formatGainDb, gainToDb, gainToTrimDb, keyLockPitchCents, masterSummary, stemAudibility } from './src/components/dj/stemStripModel';
import {
    PITCH_LOCK_MAX_SHIFT_PERCENT, bpmShiftPercent, camelotMatch, clip, downbeatVerified, parseCamelot, pickLoadDeck, safeLicenseUrl, shiftLabel,
} from './src/components/dj/crateBrowserModel';
import {
    DEFAULT_ROLL_BARS_PER_STEP, LOOP_ROLL_DIVISIONS, MIN_SWITCH_LEAD_BEATS, STRUDEL_DECK_SCENE_IDS, createStrudelDeck, formatKnobValue, loopRollBeats,
    loopRollLabel, nextStrudelDeckScene, planLoopRoll, planStrudelDeckSceneSwitch, quantizeDeckMove, sceneHasPattern, sceneOf, secondsPerBar,
    beatsBetween,
} from './src/lib/dj/strudelDeckPerformance';
import { FORBIDDEN_COLD_HEXES } from './src/lib/studio/growThemeTokens';

const read = (path: string) => readFileSync(new URL(`./${path}`, import.meta.url), 'utf8');

/** Every file this wave wrote or restyled. The cold-blue and fake-level scans run over all of them. */
const TOUCHED = [
    'src/components/StudioPairingPanel.tsx',
    'src/components/code3d/LiveTakePanel.tsx',
    'src/components/code3d/LiveTakePanel.module.css',
    'src/components/code3d/VibeCoderWorkspace.module.css',
    'src/components/dj/DjCrateBrowserPanel.module.css',
    'src/components/dj/DjCrateBrowserPanel.tsx',
    'src/components/dj/DjFohEarsHud.module.css',
    'src/components/dj/DjFohEarsHud.tsx',
    'src/components/dj/DjHybridMasterHud.module.css',
    'src/components/dj/DjHybridMasterHud.tsx',
    'src/components/dj/DjKeyLockBadge.module.css',
    'src/components/dj/DjKeyLockBadge.tsx',
    'src/components/dj/DjStemStrip.module.css',
    'src/components/dj/DjStemStrip.tsx',
    'src/components/dj/crateBrowserModel.ts',
    'src/components/dj/fohEarsHudModel.ts',
    'src/components/dj/pairingSyncTrace.ts',
    'src/components/dj/stemStripModel.ts',
    'src/lib/dj/strudelDeckPerformance.ts',
];

// ── DJ4.30: the pairing queue ─────────────────────────────────────────────────────────────────────

const done = (requestId: string): HostedCommandUpdate => ({ requestId, status: 'completed' });
const expired = (requestId: string): HostedCommandUpdate => ({ requestId, status: 'expired' });
const refusedResult = (requestId: string, reason = 'The browser cannot move this command to that status.'): CommandUpdateItemResult =>
    ({ requestId, accepted: false, errorCode: 'invalid_ack', reason });

test('DJ4.30 a refused update leaves the queue, so it cannot hold back the ones behind it', () => {
    const bad = expired('cue-1');
    const good = done('cue-2');
    const next = done('cue-3');
    const settled = settleCommandUpdates([bad, good, next], [bad], [refusedResult('cue-1')], 5000);
    assert.deepEqual(settled.queue, [good, next], 'the refused update is not left at index 0');
    assert.deepEqual(settled.rejected, [{ requestId: 'cue-1', errorCode: 'invalid_ack', reason: 'The browser cannot move this command to that status.', atMs: 5000 }]);
});

test('DJ4.30 accepted and terminal updates leave the queue without a diagnostic', () => {
    const a = done('a');
    const b = expired('b');
    const c = done('c');
    const results: CommandUpdateItemResult[] = [
        { requestId: 'a', accepted: true, status: 'completed' },
        { requestId: 'b', accepted: true, status: 'expired' },
    ];
    const settled = settleCommandUpdates([a, b, c], [a, b], results, 1);
    assert.deepEqual(settled.queue, [c]);
    assert.deepEqual(settled.rejected, []);
});

test('DJ4.30 a verdict settles only the update it rules on', () => {
    // An unsent update that shares a request id is a later fact about that command, not a copy.
    const first = { requestId: 'dj-1', status: 'applied', actualBar: 17 } as HostedCommandUpdate;
    const last = done('dj-1');
    const pushedWhileInFlight = done('late');
    assert.deepEqual(settleCommandUpdates([first, last, pushedWhileInFlight], [first], [{ requestId: 'dj-1', accepted: true, status: 'applied' }]).queue,
        [last, pushedWhileInFlight]);
    // A result for a request this tab never sent is not reported as its own refusal.
    const sent = done('mine');
    assert.deepEqual(settleCommandUpdates([sent], [sent], [refusedResult('not-mine')]).rejected, []);
});

test('DJ4.30 a reply with no per-item results still clears the batch, as an older server expects', () => {
    const a = done('a');
    const b = done('b');
    assert.deepEqual(settleCommandUpdates([a, b], [a, b], []).queue, []);
    assert.deepEqual(settleCommandUpdates([a, b], [a, b], readCommandUpdateResults(undefined)).queue, []);
});

test('DJ4.30 per-item results from the wire are read, bounded and dropped when malformed', () => {
    assert.deepEqual(readCommandUpdateResults('nope'), []);
    assert.deepEqual(readCommandUpdateResults([null, 7, { requestId: 12 }, { requestId: 'x'.repeat(200), accepted: true }, { requestId: 'ok', accepted: 'yes' }]), []);
    assert.deepEqual(readCommandUpdateResults([{ requestId: 'ok', accepted: false, status: 'scheduled', errorCode: 42 }]),
        [{ requestId: 'ok', accepted: false }]);
    const [long] = readCommandUpdateResults([{ requestId: 'ok', accepted: false, status: 'expired', errorCode: ' E '.repeat(30), reason: 'r'.repeat(400) }]);
    assert.equal(long.status, 'expired');
    assert.ok(long.errorCode !== undefined && long.errorCode.length <= 40, 'the code is kept and cut to 40');
    assert.ok(long.reason !== undefined && long.reason.length <= 160, 'the reason is kept and cut to 160');
});

test('DJ4.30 a batch the server keeps refusing is dropped on a bounded try, never on a passing fault', () => {
    const head = done('head');
    const other = done('other');
    assert.equal(MAX_REFUSED_SYNCS, 3);
    let memory = { head: null as HostedCommandUpdate | null, count: 0 };
    memory = countRefusedSync(memory, [head], 400);
    assert.deepEqual(memory, { head, count: 1, drop: false });
    memory = countRefusedSync(memory, [head], 400);
    assert.deepEqual(memory, { head, count: 2, drop: false });
    assert.deepEqual(countRefusedSync(memory, [head], 409), { head: null, count: 0, drop: true });
    // A different batch at the head starts the count again.
    assert.deepEqual(countRefusedSync({ head, count: 2 }, [other], 400), { head: other, count: 1, drop: false });
    // A network fault, a rate limit or a server error clears on its own: the queue is kept.
    for (const status of [null, 429, 500, 503]) assert.deepEqual(countRefusedSync({ head, count: 2 }, [head], status), { head: null, count: 0, drop: false });
    assert.deepEqual(countRefusedSync({ head, count: 2 }, [], 400), { head: null, count: 0, drop: false });
    assert.deepEqual(refusedCommandUpdates([head], 409, 9), [{
        requestId: 'head', errorCode: 'sync_refused', reason: 'The Studio pairing service refused this update 3 times (HTTP 409).', atMs: 9,
    }]);
    assert.match(rejectedUpdateRow({ requestId: 'head', errorCode: 'sync_refused' }), /^Command update head rejected \(sync_refused\): /);
});

test('DJ4.30 the timeline stamps pairing once and a reconnect only after a drop', () => {
    const empty = emptyPairingSyncTrace();
    assert.equal(traceSyncFailed(empty), empty, 'a failed sync before anything paired is not a drop');
    const paired = traceSyncSucceeded(empty, { paired: true, controllerState: 'ai_active' }, 1000);
    assert.equal(paired.pairedAtMs, 1000);
    assert.equal(paired.reconnectedAtMs, null);
    const again = traceSyncSucceeded(paired, { paired: true, controllerState: 'ai_active' }, 1750);
    assert.equal(again, paired, 'an ordinary poll changes nothing, so the panel does not redraw');
    const dropped = traceSyncFailed(paired);
    assert.equal(dropped.linkDown, true);
    const back = traceSyncSucceeded(dropped, { paired: true, controllerState: 'ai_active' }, 4000);
    assert.equal(back.pairedAtMs, 1000);
    assert.equal(back.reconnectedAtMs, 4000);
    assert.equal(back.linkDown, false);
    // A reply that stops reporting the pairing is a drop too, and the next one is a reconnect.
    const unpaired = traceSyncSucceeded(back, { paired: false, controllerState: 'idle' }, 5000);
    assert.equal(unpaired.linkDown, true);
    assert.equal(traceSyncSucceeded(unpaired, { paired: true, controllerState: 'idle' }, 9000).reconnectedAtMs, 9000);
});

test('DJ4.30 the trace keeps the newest refusals, a manual override, and clears it when control is granted', () => {
    let trace = emptyPairingSyncTrace();
    for (let i = 0; i < 9; i += 1) trace = traceRejectedCommandUpdates(trace, [{ requestId: `r${i}`, atMs: i }]);
    assert.deepEqual(trace.rejected.map(entry => entry.requestId), ['r8', 'r7', 'r6', 'r5', 'r4', 'r3']);
    assert.equal(traceRejectedCommandUpdates(trace, []), trace);
    const paired = tracePaired(trace, 50);
    assert.equal(paired.pairedAtMs, 50);
    assert.equal(tracePaired(paired, 99), paired, 'paired once: a second stamp is the same object');
    const stopped = traceMusicianOverride(trace, true);
    assert.equal(stopped.musicianOverride, true);
    assert.equal(traceControlGranted(stopped, 60).musicianOverride, false);
    assert.equal(traceControlGranted(trace, 60).pairedAtMs, 60);
});

test('DJ4.30 who is in control: the musician first, then a dropped link, then the AI', () => {
    const base = { controlActive: true, clientLabel: 'Claude Code', expiresAt: 9000, controlExpiresAt: 8000 };
    const idle = emptyPairingSyncTrace();
    assert.equal(deriveControllerOwnership({ ...base, trace: idle }).state, 'ai_active', 'control granted here reads as in control before the server answers');
    assert.equal(deriveControllerOwnership({ ...base, trace: idle, controlActive: false }).state, 'idle');
    const serverIdle = { ...idle, serverState: 'idle' as const };
    assert.equal(deriveControllerOwnership({ ...base, trace: serverIdle }).state, 'ai_active', 'never say no AI while control is still granted');
    const down = traceSyncFailed(tracePaired(idle, 1));
    assert.equal(deriveControllerOwnership({ ...base, trace: down }).state, 'disconnected_holding');
    const override = traceMusicianOverride(down, true);
    assert.equal(deriveControllerOwnership({ ...base, trace: override }).state, 'musician_override', 'the musician outranks a dropped link');
    assert.deepEqual(deriveControllerOwnership({ ...base, trace: override }), {
        state: 'musician_override', clientLabel: 'Claude Code', expiresAt: 9000, controlExpiresAt: 8000,
    });
    assert.equal(deriveControllerOwnership({ controlActive: false, clientLabel: '  Zed IDE  ', expiresAt: null, controlExpiresAt: null, trace: idle }).clientLabel, 'Zed IDE');
    assert.equal(deriveControllerOwnership({ controlActive: false, clientLabel: 'y'.repeat(80), expiresAt: null, controlExpiresAt: null, trace: idle }).clientLabel, 'y'.repeat(60));
});

test('DJ4.30 the ownership line says who holds the mix in words a musician reads', () => {
    assert.equal(controllerOwnershipLabel({ state: 'ai_active', clientLabel: 'Claude Code' }), 'AI in control · Claude Code');
    assert.equal(controllerOwnershipLabel({ state: 'ai_active' }), 'AI in control · Paired IDE');
    assert.equal(controllerOwnershipLabel({ state: 'disconnected_holding' }), 'Disconnected — last mix holding');
    assert.equal(controllerOwnershipLabel({ state: 'musician_override' }), 'Musician manual override');
    assert.equal(controllerOwnershipLabel({ state: 'idle' }), 'No AI in control');
    assert.equal(readControllerState('ai_active'), 'ai_active');
    assert.equal(readControllerState('musician_override'), 'musician_override');
    assert.equal(readControllerState('in_control'), null);
    assert.equal(readControllerState(undefined), null);
});

/** A JSX tag with its attributes cut away, so a `=>` inside a handler never ends the tag early. */
const stripSource = (source: string): string => source.replace(/=(?:\{[^}]*\}|"[^"]*")/g, '');

test('DJ4.30 the panel consumes the per-item results and keeps every hook the suites read', () => {
    const panel = read('src/components/StudioPairingPanel.tsx');
    assert.match(panel, /readCommandUpdateResults\(result\.commandUpdateResults\)/);
    assert.match(panel, /settleCommandUpdates\(/);
    assert.match(panel, /countRefusedSync\(/);
    assert.match(panel, /data-pairing-controller=\{ownership\.state\}/);
    assert.match(panel, /data-pairing-paired-at=\{trace\.pairedAtMs\}/);
    assert.match(panel, /data-pairing-reconnected-at=\{trace\.reconnectedAtMs\}/);
    assert.match(panel, /data-command-update-rejected=\{entry\.requestId\}/);
    assert.match(panel, /aria-label="Rejected command updates"/);
    assert.match(panel, /onPairingTimeline\?: \(marks: PairingTimelineMarks\) => void/);
    // The suites read the panel's first `status` row as its notice, so the new lines carry no such role.
    assert.equal(panel.match(/role="status"/g)?.length, 2);
    for (const hook of [
        'data-studio-pairing-panel', 'data-pairing-summary', 'data-studio-pairing-control', 'data-studio-pairing-perform',
        'aria-label="IDE pairing code"', 'aria-label="Recent remote actions"', 'aria-label="Granted scopes"',
        '>Create pairing code<', '>Disconnect IDE<', "'IDE paired'", "'The IDE pairing was revoked.'", 'The IDE pairing expired. Start a new one to reconnect.',
        'data-pairing-revoke-control', 'data-pairing-renew', 'data-pairing-new-code',
    ]) assert.ok(panel.includes(hook), `the panel lost "${hook}"`);
    assert.match(stripSource(panel), /data-pairing-revoke-control[^>]*>\s*Stop AI\s*<\/button>/, 'the Stop AI key keeps its label');
});

// ── DJ4.31: the Code editor keeps its height ──────────────────────────────────────────────────────

test('DJ4.31 the Code view floors the editor at ten lines above its own chrome', () => {
    const css = read('src/components/code3d/VibeCoderWorkspace.module.css');
    // Measured in Chromium: the editor's toolbar and status bars are 156 px, and a line is 24 px.
    const CHROME_PX = 156, LINE_PX = 24, LINES = 10;
    assert.match(css, /\.shell \{ --code-stage-floor: clamp\(9\.5rem, calc\(100dvh - 257px\), 25rem\); \}/);
    assert.ok(25 * 16 >= CHROME_PX + LINE_PX * LINES, 'the floor covers the chrome and ten lines');
    assert.match(css, /grid-template-rows: repeat\(4, auto\) minmax\(var\(--code-stage-floor\), 1fr\) auto;/);
    // While a proposal waits, the stage is floored by the same variable in both layouts, never by the old 152 px.
    assert.match(css, /\.shell:has\(> \[data-setlist-review\], > \[data-code-draft-review\]\) > \.stageArea \{ min-height: var\(--code-stage-floor\); \}/);
    assert.doesNotMatch(css, /> \.stageArea \{ min-height: 9\.5rem; \}/);
    assert.match(css, /--code-stage-floor: clamp\(9\.5rem, calc\(100dvh - 437px\), 25rem\)/);
    assert.match(css, /--code-stage-floor: clamp\(9\.5rem, calc\(100dvh - 401px\), 25rem\)/);
    // A long card is capped to the room above the mixer dock, and the dock gives way by scrolling.
    assert.match(css, /\.shell > \[data-setlist-review\],\s*\.shell > \[data-code-draft-review\] \{ max-height: max\(9rem, calc\(100dvh - 435px - var\(--code-stage-floor\)\)\); \}/);
    assert.match(css, /\.shell:has\(> \[data-live-take\]\[open\]\) > \.stageArea ~ \* \{ min-height: 0; overflow: auto; \}/);
});

test('DJ4.31 the floor only steps down where the header, a card and the dock cannot all fit', () => {
    const floor = (offset: string, viewportHeight: number) => Math.min(400, Math.max(152, viewportHeight - Number(offset)));
    // 1600x1000 and 1440x900, with a proposal waiting: the full floor in either panel state.
    for (const height of [1000, 900, 1080, 941]) {
        assert.ok(floor('437', height) - 156 >= 240, `${height}px tall, panel closed: ${(floor('437', height) - 156)}px of code`);
        assert.ok(floor('401', height) - 156 >= 240, `${height}px tall, panel open: ${(floor('401', height) - 156)}px of code`);
    }
    // 1280x720 with nothing waiting and the panel open: still ten lines, taken from the dock.
    assert.ok(floor('257', 720) - 156 >= 240);
    // A very short window keeps the old 152 px floor instead of pushing the header and the dock off screen.
    assert.equal(floor('437', 500), 152);
});

// ── DJ4.32: the FOH ears bar ──────────────────────────────────────────────────────────────────────

test('DJ4.32 a level lights its share of the meter and nothing else', () => {
    assert.equal(dbToScale(-60), 0);
    assert.equal(dbToScale(0), 1);
    assert.equal(dbToScale(-30), 0.5);
    assert.equal(dbToScale(-70), 0, 'below the floor reads empty');
    assert.ok(Math.abs(dbToScale(-3) - 0.95) < 1e-9, '-3 dBFS is a twentieth short of full');
    assert.equal(dbToScale(2), 1, 'above full reads full');
    for (const unknown of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(dbToScale(unknown), 0, 'no reading is an empty meter');
    assert.equal(amberScale(0), 0);
    assert.equal(amberScale(5 / 6), 0, 'the amber end stays dark until the level reaches it');
    assert.ok(Math.abs(amberScale(11 / 12) - 0.5) < 1e-9);
    assert.equal(amberScale(1), 1);
});

test('DJ4.32 the bar says when it has no reading, and dims a stale one', () => {
    const summary = (ageMs: number, staleDuringReconnect?: boolean) => ({
        mix: { loudness: -12, peak: -2, low: -14, mid: -20, high: -28, bands: { sub: -18.4, lowMid: -12, mid: -22, high: -30 } },
        meta: { tapPoint: 'pre_limiter' as const, windowSec: 8, ageMs, coverageRatio: 0.98, missingSamples: [], silentStems: [], ...(staleDuringReconnect ? { staleDuringReconnect: true } : {}) },
        subBassCollapseWarning: false,
    });
    assert.equal(fohHudState(null, false), 'unwired');
    assert.equal(fohHudState(null), 'waiting');
    assert.equal(fohHudState(summary(100)), 'live');
    assert.equal(fohHudState(summary(FOH_STALE_AFTER_MS)), 'live');
    assert.equal(fohHudState(summary(FOH_STALE_AFTER_MS + 1)), 'stale');
    assert.equal(fohHudState(summary(100, true)), 'stale');
    assert.equal(fohHudNote('live'), '');
    assert.match(fohHudNote('unwired'), /not connected/);
    assert.match(fohHudNote('waiting'), /No reading yet/);
    assert.match(fohHudNote('stale'), /Stale/);
});

test('DJ4.32 the readouts: dB, taps, the ceiling, speaker health, missing samples, the two-bar change', () => {
    assert.equal(formatDb(-18.4), '-18.4 dB');
    assert.equal(formatDb(1.5), '+1.5 dB');
    assert.equal(formatDb(undefined), '-- dB');
    assert.equal(formatDb(-1, 'dBFS'), '-1.0 dBFS');
    assert.deepEqual(
        (['pre_limiter', 'post_limiter_master', 'speaker_clock', 'decoded_capture'] as const).map(tapLabel),
        ['Pre-limiter', 'Post-limiter master', 'Speaker clock', 'Decoded capture'],
    );
    assert.equal(overCeiling(-2.1), false);
    assert.equal(overCeiling(-1), false);
    assert.equal(overCeiling(-0.5), true);
    assert.equal(overCeiling(undefined), false);
    const health = { underrunCount: 0, underrunTotalMs: 0, lastUnderrunAtMs: null, intentionalRestCount: 2, captureMode: 'off' as const, latencyHintSec: 0.03, status: 'healthy' as const };
    assert.equal(speakerHealthLabel(health), '0 underruns · healthy · 2 rests not counted', 'a musical rest is never added to the underruns');
    assert.equal(speakerHealthLabel({ ...health, underrunCount: 1, status: 'degraded', intentionalRestCount: 0 }), '1 underrun · degraded');
    assert.equal(speakerHealthLabel({ ...health, underrunCount: 4, status: 'stalled' }), '4 underruns · stalled');
    assert.equal(speakerHealthLabel(undefined), 'Speaker health: not measured');
    assert.deepEqual([health, { ...health, status: 'degraded' as const }, { ...health, status: 'stalled' as const }, undefined].map(speakerHealthTone), ['ok', 'warn', 'fault', 'none']);
    assert.equal(missingSamplesLabel([]), '0 samples missing');
    assert.equal(missingSamplesLabel(['bd']), '1 sample missing');
    assert.equal(missingSamplesLabel(['bd', 'cp']), '2 samples missing');
    assert.equal(missingSamplesTitle(['bd', 'cp', 'hh']), 'bd, cp, hh');
    assert.equal(missingSamplesTitle(Array.from({ length: 10 }, (_, i) => `s${i}`)), 's0, s1, s2, s3, s4, s5, s6, s7 +2 more');
    assert.equal(
        beforeAfterLabel({ affectedPart: 'melody', actualBar: 17, deltaLufs: -1.2, deltaSubDb: 0.5, uncertainty: 'low' }),
        '2-bar change at bar 17, melody: -1.2 LUFS, +0.5 dB sub-bass · certain',
    );
    assert.equal(
        beforeAfterLabel({ affectedPart: 'deck_a', actualBar: 21, deltaLufs: 2, deltaSubDb: -3, uncertainty: 'high', staleDuringReconnect: true }),
        '2-bar change at bar 21, Deck A: +2.0 LUFS, -3.0 dB sub-bass · high certainty',
    );
    assert.equal(windowLabel({ tapPoint: 'pre_limiter', windowSec: 8, ageMs: 100, coverageRatio: 0.98, missingSamples: [], silentStems: [] }), '8 s window · 0.1 s old · 98% coverage');
});

test('DJ4.32 the meters move by transform only, rest under reduced motion, and never show a made-up level', () => {
    const css = read('src/components/dj/DjFohEarsHud.module.css');
    const bar = read('src/components/dj/DjFohEarsHud.tsx');
    assert.match(css, /\.fill \{[^}]*transform: scaleX\(0\);[^}]*transform-origin: left;/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.doesNotMatch(css, /transition:[^;]*\b(width|height)\b/, 'nothing animates width or height');
    assert.doesNotMatch(css, /@keyframes/);
    assert.match(bar, /data-live-foh-ears-v3/);
    assert.match(bar, /data-foh-band=\{id\}/);
    assert.match(bar, /transform: `scaleX\(\$\{scale\}\)`/);
    assert.doesNotMatch(bar, /Math\.random/);
    assert.doesNotMatch(bar, /style=\{\{[^}]*(width|height):/);
    // The take panel mounts the bar behind an optional getter, so nothing changes until the lead wires the ears.
    const panel = read('src/components/code3d/LiveTakePanel.tsx');
    assert.match(panel, /fohEars\?: \(\) => HearingV3Summary \| null/);
    assert.match(panel, /<DjFohEarsHud read=\{fohEars\} active=\{panelOpen\} \/>/);
});

// ── DJ4.33-DJ4.34: stem strips, crate, key lock, master bus ───────────────────────────────────────

const unity = (): DeckStemControlState => ({ muted: false, solo: false, gain: 1 });
const stemsOf = (patch: Partial<Record<DjStemId, Partial<DeckStemControlState>>> = {}): Record<DjStemId, DeckStemControlState> => ({
    drums: { ...unity(), ...patch.drums }, bass: { ...unity(), ...patch.bass }, vocals: { ...unity(), ...patch.vocals }, other: { ...unity(), ...patch.other },
});
const deck = (patch: Partial<HybridDeckSnapshot> = {}): HybridDeckSnapshot => ({
    deck: 'A', trackId: 'trk_a', title: 'Track', playing: true, mode: 'stems', bpm: 120, effectiveBpm: 120, musicalKey: 'D minor', camelotKey: '7A', keyLock: true,
    positionSec: 0, durationSec: 180, cueSec: null, loopActive: false, eq: { low: 1, mid: 1, high: 1 }, filter: 0, fader: 1,
    stems: stemsOf(), onAir: true, ...patch,
});

test('DJ4.33 solo and mute decide which stems can be heard', () => {
    const all = stemsOf();
    assert.deepEqual((['drums', 'bass', 'vocals', 'other'] as const).map(stem => stemAudibility(all, stem)), ['audible', 'audible', 'audible', 'audible']);
    const vocalSolo = stemsOf({ vocals: { solo: true } });
    assert.equal(stemAudibility(vocalSolo, 'vocals'), 'solo');
    assert.deepEqual((['drums', 'bass', 'other'] as const).map(stem => stemAudibility(vocalSolo, stem)), ['held', 'held', 'held'], 'the others wait behind the solo');
    assert.equal(stemAudibility(stemsOf({ bass: { muted: true } }), 'bass'), 'muted');
    assert.equal(stemAudibility(stemsOf({ bass: { muted: true }, vocals: { solo: true } }), 'bass'), 'muted', 'a mute is a mute, solo or not');
    assert.equal(allStemsDefault(all), true);
    assert.equal(allStemsDefault(stemsOf({ bass: { gain: 0.5 } })), false);
    assert.equal(allStemsDefault(undefined), false);
});

test('DJ4.33 the gain trim reads in dB and silence reads as silence', () => {
    assert.equal(gainToDb(1), 0);
    const six = gainToDb(2);
    assert.ok(six !== null && Math.abs(six - 6.0206) < 0.0001, 'doubling a gain adds 6 dB');
    assert.equal(gainToDb(0), null);
    assert.equal(gainToDb(-1), null);
    assert.equal(gainToDb(Number.NaN), null);
    assert.ok(Math.abs(dbToGain(-6) - 0.501187) < 0.00001);
    const quiet = gainToDb(0.37);
    assert.ok(quiet !== null && Math.abs(dbToGain(quiet) - 0.37) < 1e-9, 'dB and gain are each other\'s inverse');
    assert.equal(formatGainDb(1), '0.0 dB');
    assert.equal(formatGainDb(2), '+6.0 dB');
    assert.equal(formatGainDb(0.5), '-6.0 dB');
    assert.equal(formatGainDb(0), '-inf dB');
    assert.equal(formatGainDb(undefined), '-inf dB');
    assert.equal(gainToTrimDb(100), 12, 'the slider stops at its top');
    assert.equal(gainToTrimDb(0), -24, 'silence sits at the bottom');
    assert.equal(gainToTrimDb(0.5), -6);
});

test('DJ4.33 a deck that is live on air cannot change its source while a recording runs', () => {
    assert.deepEqual(deckSourceLock(null, false, 'A'), { locked: true, reason: 'Load a track on Deck A first' });
    assert.deepEqual(deckSourceLock(deck(), true, 'A'), { locked: true, reason: 'Deck A is live on air while recording. Stop the deck to change its source.' });
    assert.deepEqual(deckSourceLock(deck(), false, 'A'), { locked: false }, 'with no recording the source may change');
    assert.deepEqual(deckSourceLock(deck({ onAir: false }), true, 'B'), { locked: false }, 'an idle deck may change while the other is recorded');
});

test('DJ4.34 the key-lock badge reports the pitch a tempo change causes, and zero while locked', () => {
    assert.equal(keyLockPitchCents(120, 126, true), 0);
    assert.equal(keyLockPitchCents(120, 120, false), 0);
    assert.equal(keyLockPitchCents(120, 126, false), 84);
    assert.equal(keyLockPitchCents(126, 120, false), -84);
    assert.equal(keyLockPitchCents(null, 120, false), null);
    assert.equal(keyLockPitchCents(120, 0, false), null);
});

test('DJ4.34 the master bar names what reaches the one limiter, and says whether the cue is private', () => {
    const playing = deck();
    const five = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
    assert.equal(masterSummary({ deckA: playing, deckB: deck({ deck: 'B', trackId: 'trk_b' }), codeStemsActive: [...five] }),
        'Deck A + Deck B + 5 Code Stems → -1.0 dBFS Master');
    assert.equal(masterSummary({ deckA: playing, deckB: deck({ playing: false }), codeStemsActive: ['bass'] }),
        'Deck A + 1 Code Stem → -1.0 dBFS Master', 'a deck that is only loaded is not in the mix');
    assert.equal(masterSummary({ deckA: deck({ playing: false }), deckB: deck({ playing: false }), codeStemsActive: [] }),
        'Nothing playing · -1.0 dBFS ceiling');
    assert.deepEqual(cueIsolation({ deckA: playing, deckB: deck({ cueSec: 12 }), cueIsolated: true }), { label: 'Cue isolated · headphones only', tone: 'ok' });
    assert.deepEqual(cueIsolation({ deckA: playing, deckB: deck({ cueSec: 12 }), cueIsolated: false }), { label: 'Cue not isolated', tone: 'warn' });
    assert.deepEqual(cueIsolation({ deckA: playing, deckB: deck(), cueIsolated: false }), { label: 'No private cue set', tone: 'none' });
});

test('DJ4.34 Camelot keys match on the wheel, and nothing matches a key that is not there', () => {
    assert.deepEqual(parseCamelot('8B'), { number: 8, letter: 'B' });
    assert.deepEqual(parseCamelot('11a'), { number: 11, letter: 'A' });
    for (const bad of ['13A', '0B', '8', 'B8', '', null, undefined]) assert.equal(parseCamelot(bad), null, String(bad));
    assert.equal(camelotMatch('8B', '8B'), 'same');
    assert.equal(camelotMatch('8B', '8A'), 'compatible', 'the same number in the other letter');
    assert.equal(camelotMatch('8B', '7B'), 'compatible');
    assert.equal(camelotMatch('8B', '9B'), 'compatible');
    assert.equal(camelotMatch('1A', '12A'), 'compatible', 'the wheel closes');
    assert.equal(camelotMatch('8B', '7A'), 'none');
    assert.equal(camelotMatch('8B', '9A'), 'none');
    assert.equal(camelotMatch('8B', '10B'), 'none');
    assert.equal(camelotMatch('8B', ''), 'none');
});

test('DJ4.34 the tempo shift says when a track leaves the pitch-lock range', () => {
    assert.equal(PITCH_LOCK_MAX_SHIFT_PERCENT, 6);
    assert.equal(bpmShiftPercent(120, 120), 0);
    assert.equal(bpmShiftPercent(120, 123.84), 3.2);
    assert.equal(bpmShiftPercent(128, 120), -6.2);
    for (const bad of [0, -1, Number.NaN, null]) assert.equal(bpmShiftPercent(120, bad), null);
    assert.equal(shiftLabel(0), 'in time');
    assert.equal(shiftLabel(3.2), '+3.2%');
    assert.equal(shiftLabel(-5), '-5.0%');
    assert.equal(shiftLabel(-6.2), '-6.2%, outside key lock', 'a shift past 6% leaves the pitch-lock range');
    assert.equal(shiftLabel(8), '+8.0%, outside key lock');
    assert.equal(shiftLabel(null), '');
});

test('DJ4.34 a track loads onto the one idle deck, never onto a deck that is live on air in a recording', () => {
    const idleA = deck({ playing: false, trackId: 'trk_a' });
    const idleB = deck({ deck: 'B', playing: false, trackId: 'trk_b' });
    const playingA = deck();
    const playingB = deck({ deck: 'B', trackId: 'trk_b' });
    const track = { trackId: 'trk_new' };
    assert.deepEqual(pickLoadDeck(track, { A: null, B: null }, false), { deck: 'A', reason: 'Load on Deck A' });
    assert.equal(pickLoadDeck(track, { A: playingA, B: idleB }, false).deck, 'B');
    assert.deepEqual(pickLoadDeck(track, { A: playingA, B: playingB }, false), { deck: null, reason: 'No idle deck: both decks are playing' });
    // Deck B is idle but audible to the room: while a recording runs it is locked, and Deck A is busy.
    const liveB = deck({ deck: 'B', trackId: 'trk_b', playing: false, onAir: true });
    assert.deepEqual(pickLoadDeck(track, { A: playingA, B: liveB }, true),
        { deck: null, reason: 'No idle deck: Deck A is playing, Deck B is live on air while recording' });
    assert.equal(pickLoadDeck(track, { A: playingA, B: liveB }, false).deck, 'B', 'with no recording the same deck may take it');
    // A deck that already holds the track is not a target: the other one is.
    assert.equal(pickLoadDeck({ trackId: 'trk_a' }, { A: idleA, B: idleB }, false).deck, 'B');
    assert.deepEqual(pickLoadDeck({ trackId: 'trk_a' }, { A: idleA, B: playingB }, false),
        { deck: null, reason: 'No idle deck: Deck B is playing, the track is already on Deck A' });
});

test('DJ4.34 crate text is shown and never followed: licence links over http(s) only, long text cut', () => {
    assert.equal(safeLicenseUrl('https://creativecommons.org/licenses/by/4.0/'), 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(safeLicenseUrl('javascript:alert(1)'), null);
    assert.equal(safeLicenseUrl('data:text/html,x'), null);
    assert.equal(safeLicenseUrl('not a url'), null);
    assert.equal(safeLicenseUrl(undefined), null);
    assert.equal(clip('  Midnight  '), 'Midnight');
    assert.equal(clip('x'.repeat(200)).length, 120);
    assert.equal(clip(undefined), '');
    const track = { downbeatSec: 0.32, durationSec: 185, bpmVerified: true };
    assert.equal(downbeatVerified(track), true);
    assert.equal(downbeatVerified({ ...track, bpmVerified: false }), false);
    assert.equal(downbeatVerified({ ...track, downbeatSec: 200 }), false, 'a downbeat past the end of the file was not verified');
    assert.equal(downbeatVerified({ ...track, downbeatSec: Number.NaN }), false);
});

test('DJ4.33-DJ4.34 the keys are optical keys, and exactly one source mode is ever pressed', () => {
    for (const file of ['DjStemStrip.tsx', 'DjCrateBrowserPanel.tsx', 'DjKeyLockBadge.tsx']) {
        const source = read(`src/components/dj/${file}`);
        assert.match(source, /import '@\/styles\/optical-key\.css';/, `${file} brings the optical key sheet`);
        assert.match(source, /className="optical-key/, `${file} builds its keys as optical keys`);
    }
    const strip = read('src/components/dj/DjStemStrip.tsx');
    assert.match(strip, /data-dj-stem-strip=\{deck\}/);
    assert.match(strip, /data-dj-stem-mode=\{mode\}/);
    assert.match(strip, /data-dj-stem-pad=\{stem\}/);
    assert.match(strip, /data-dj-stem-solo=\{stem\}/);
    assert.match(strip, /data-dj-stem-gain=\{stem\}/);
    assert.match(strip, /data-dj-stem-restore[\s\S]*?>\s*Restore all\s*<\/button>/);
    assert.match(strip, /const active = mode === option;/);
    assert.match(strip, /aria-pressed=\{active\}/, 'one mode key is pressed: the one the deck is in');
    for (const hook of ['data-dj-crate-panel', 'data-dj-crate-track', 'data-dj-crate-load']) assert.ok(read('src/components/dj/DjCrateBrowserPanel.tsx').includes(hook), hook);
    assert.match(read('src/components/dj/DjCrateBrowserPanel.tsx'), /Load idle deck/);
    assert.match(read('src/components/dj/DjCrateBrowserPanel.tsx'), /rel="noopener noreferrer"/);
    for (const hook of ['data-dj-key-lock={deck}', 'aria-pressed={locked}']) assert.ok(read('src/components/dj/DjKeyLockBadge.tsx').includes(hook), hook);
    for (const hook of ['data-dj-hybrid-master', 'data-dj-cue-isolated', 'data-dj-transition']) assert.ok(read('src/components/dj/DjHybridMasterHud.tsx').includes(hook), hook);
    // The stem pads keep the 44 px floor of the optical key; nothing in the strip undercuts it.
    assert.doesNotMatch(read('src/components/dj/DjStemStrip.module.css'), /min-height:\s*(?:[0-3]?[0-9]|4[0-3])px\b/);
    assert.match(read('src/components/dj/DjStemStrip.module.css'), /\.trim \{[^}]*height: 44px;/);
});

// ── DJ4.35: Strudel deck scenes, loop rolls, knob values ──────────────────────────────────────────

test('DJ4.35 a Strudel deck has four scenes and switches them round', () => {
    const full = createStrudelDeck('code-1', ['Main groove', '', 'Breakdown', 'Drop'].map(label => ({ label, source: `// ${label}` })));
    assert.ok(full.ok);
    if (!full.ok) return;
    const made = full.value;
    assert.deepEqual([...STRUDEL_DECK_SCENE_IDS], ['A', 'B', 'C', 'D']);
    assert.deepEqual(made.scenes.map(scene => scene.id), ['A', 'B', 'C', 'D']);
    assert.equal(made.scenes.length, 4);
    assert.equal(made.active, 'A');
    assert.equal(sceneOf(made, 'C').label, 'Breakdown');
    assert.equal(sceneOf(made, 'B').label, 'Scene B', 'an unnamed scene is named by its letter');
    assert.ok(Object.isFrozen(made.scenes) && made.scenes.every(Object.isFrozen));
    for (const count of [0, 3, 5]) {
        const refused = createStrudelDeck('x', Array.from({ length: count }, () => ({ label: '', source: '' })));
        assert.deepEqual(refused, { ok: false, reason: `A Strudel deck has 4 scenes. ${count} were given.` });
    }
    assert.equal(nextStrudelDeckScene('A'), 'B');
    assert.equal(nextStrudelDeckScene('D'), 'A');
    assert.equal(nextStrudelDeckScene('A', -1), 'D');
    assert.equal(nextStrudelDeckScene('B', 2), 'D');
});

test('DJ4.35 a scene switch lands on the next bar line that can still be reached', () => {
    // Scenes A to C hold a pattern each; D holds only a comment, which is as good as empty.
    const created = createStrudelDeck('code-1', ['a', 'b', 'c', ''].map(label => ({ label, source: label ? `s("${label}")` : '// ' })));
    assert.ok(created.ok);
    if (!created.ok) return;
    const made = created.value;
    // Plenty of lead: the next bar line.
    const planned = planStrudelDeckSceneSwitch(made, 'B', { bar: 9, beat: 1 }, { bpm: 120 });
    assert.ok(planned.ok);
    if (!planned.ok) return;
    const plan = planned.value;
    assert.deepEqual(plan.target, { bar: 10, beat: 1 });
    assert.equal(plan.leadBeats, 4);
    assert.equal(plan.leadSeconds, 2);
    assert.equal(plan.deck.active, 'B', 'the deck that comes back already plays the new scene');
    assert.equal(made.active, 'A', 'the deck it was given is left alone');
    // A tenth of a beat from the bar line: the one after, so it is never scheduled onto a bar that has begun.
    // (Beats count from 1, so 4.9 is nine tenths of the way through beat 4.)
    const latePlanned = planStrudelDeckSceneSwitch(made, 'B', { bar: 9, beat: 4.9 }, { bpm: 120 });
    assert.ok(latePlanned.ok);
    if (!latePlanned.ok) return;
    const late = latePlanned.value;
    assert.deepEqual(late.target, { bar: 11, beat: 1 });
    assert.equal(late.leadBeats, 4.1);
    assert.equal(MIN_SWITCH_LEAD_BEATS, 0.5);
    // Nine tenths into beat 3 still leaves more than half a beat: that line can be reached.
    const soonPlanned = planStrudelDeckSceneSwitch(made, 'B', { bar: 9, beat: 3.9 }, { bpm: 120 });
    assert.ok(soonPlanned.ok);
    if (!soonPlanned.ok) return;
    const soon = soonPlanned.value;
    assert.deepEqual(soon.target, { bar: 10, beat: 1 });
    assert.ok(Math.abs(soon.leadBeats - 1.1) < 1e-9);
    // Not quantized: it goes at once with no lead, even a tenth of a beat from the line.
    const nowPlanned = planStrudelDeckSceneSwitch(made, 'B', { bar: 9, beat: 4.9 }, { grid: 'now' });
    assert.ok(nowPlanned.ok);
    if (!nowPlanned.ok) return;
    const now = nowPlanned.value;
    assert.deepEqual(now.target, { bar: 9, beat: 4.9 });
    assert.equal(now.leadBeats, 0);
    assert.equal(now.leadSeconds, null, 'no tempo, no seconds');
    // Refusals that say why. Scene D holds only a comment, which is not a pattern.
    assert.deepEqual(planStrudelDeckSceneSwitch(made, 'A', { bar: 9, beat: 1 }, {}), { ok: false, reason: 'Scene A is already playing.' });
    assert.deepEqual(planStrudelDeckSceneSwitch(made, 'D', { bar: 9, beat: 1 }, {}), { ok: false, reason: 'Scene D has no pattern yet.' });
    for (const blank of ['', '   \n\t', '// TODO: drop', '/* draft */', '// a\n  // b']) assert.equal(sceneHasPattern(blank), false, JSON.stringify(blank));
    for (const filled of ['s("bd")', 's("hh") // hat', '/* kick */ s("bd")', 's("http://x")', 'note("c a f")']) assert.equal(sceneHasPattern(filled), true, filled);
    // In 7/8 the beat still counts quarters: a bar line is 3.5 beats away, and its length follows the tempo.
    const oddPlanned = planStrudelDeckSceneSwitch(made, 'B', { bar: 9, beat: 1 }, { meter: '7/8', bpm: 120 });
    assert.ok(oddPlanned.ok);
    if (!oddPlanned.ok) return;
    assert.deepEqual([oddPlanned.value.target, oddPlanned.value.leadBeats, oddPlanned.value.leadSeconds], [{ bar: 10, beat: 1 }, 3.5, 1.75]);
});

test('DJ4.35 a beat is a quarter in any meter: 3.5 of them in 7/8', () => {
    assert.equal(beatsBetween({ bar: 1, beat: 1 }, { bar: 3, beat: 1 }, '7/8'), 7);
    assert.equal(beatsBetween({ bar: 4, beat: 2 }, { bar: 5, beat: 1 }, '4/4'), 3);
    assert.equal(secondsPerBar(120, '4/4'), 2);
    assert.equal(secondsPerBar(120, '7/8'), 1.75);
    assert.equal(secondsPerBar(0, '4/4'), null);
    assert.equal(secondsPerBar(null, '4/4'), null);
    assert.deepEqual(quantizeDeckMove({ bar: 5, beat: 2.25 }, '7/8', 'beat'), { bar: 5, beat: 3 });
    assert.deepEqual(quantizeDeckMove({ bar: 5, beat: 3.5 }, '7/8', 'beat'), { bar: 6, beat: 1 }, 'the eighth in 7/8 is not a whole beat');
    assert.deepEqual(quantizeDeckMove({ bar: 5, beat: 4 }, '4/4', 'beat'), { bar: 6, beat: 1 });
    assert.deepEqual(quantizeDeckMove({ bar: 5, beat: 4 }, '4/4', 'now'), { bar: 5, beat: 4 });
    assert.deepEqual(quantizeDeckMove({ bar: 5, beat: 4.5 }, '4/4', 'bar'), { bar: 6, beat: 1 });
});

test('DJ4.35 a loop roll is cut from the bar, a whole number of bars each, the same every time', () => {
    assert.deepEqual([...LOOP_ROLL_DIVISIONS], ['1/8', '1/4', '1/2', '1']);
    assert.equal(loopRollBeats('1', '4/4'), 4);
    assert.equal(loopRollBeats('1/8', '4/4'), 0.5);
    assert.equal(loopRollBeats('1/8', '7/8'), 0.4375, 'an eighth of a 7/8 bar still cuts the bar exactly');
    assert.equal(loopRollLabel('1/8'), '⅛ bar');
    const built = planLoopRoll({ startBar: 9, from: '1', to: '1/8', bpm: 120 });
    assert.ok(built.ok);
    if (!built.ok) return;
    const build = built.value;
    assert.equal(build.direction, 'build');
    assert.equal(build.totalBars, 8);
    assert.deepEqual(build.steps.map(step => [step.division, step.startBar, step.bars, step.beats, step.seconds]),
        [['1', 9, 2, 8, 4], ['1/2', 11, 2, 8, 4], ['1/4', 13, 2, 8, 4], ['1/8', 15, 2, 8, 4]]);
    assert.deepEqual(planLoopRoll({ startBar: 9, from: '1', to: '1/8', bpm: 120 }), built, 'the same plan twice');
    assert.ok(Object.isFrozen(build) && Object.isFrozen(build.steps) && build.steps.every(Object.isFrozen));
    const released = planLoopRoll({ startBar: 25, from: '1/8', to: '1/2', barsPerStep: 1, meter: '7/8', bpm: 120 });
    assert.ok(released.ok);
    if (!released.ok) return;
    const release = released.value;
    assert.equal(release.direction, 'release');
    assert.equal(release.totalBars, 3);
    assert.deepEqual(release.steps.map(step => [step.division, step.startBar, step.bars, step.beats, step.seconds]),
        [['1/8', 25, 1, 3.5, 1.75], ['1/4', 26, 1, 3.5, 1.75], ['1/2', 27, 1, 3.5, 1.75]]);
    assert.equal(DEFAULT_ROLL_BARS_PER_STEP, 2);
    assert.deepEqual(planLoopRoll({ startBar: 9, from: '1/4', to: '1/4' }), { ok: false, reason: 'The roll already cuts ¼ bar.' });
    assert.equal(planLoopRoll({ startBar: 9, from: '1', to: '1/2', barsPerStep: 0.5 }).ok, false, 'a step lasts whole bars');
    const untimed = planLoopRoll({ startBar: 9, from: '1', to: '1/2', bpm: null });
    assert.ok(untimed.ok);
    if (!untimed.ok) return;
    assert.equal(untimed.value.steps[0].seconds, null, 'no tempo, no seconds, and the bars are still planned');
    assert.equal(untimed.value.steps[0].startBar, 9);
});

test('DJ4.35 knob values read in the units a musician uses', () => {
    assert.equal(formatKnobValue('fader', 1), '0.0 dB');
    assert.equal(formatKnobValue('fader', 0.5), '-6.0 dB');
    assert.equal(formatKnobValue('fader', 0), 'muted');
    assert.equal(formatKnobValue('gain', 1.25), '+1.9 dB');
    assert.equal(formatKnobValue('low', 1), '0.0 dB');
    assert.equal(formatKnobValue('high', 2), '+6.0 dB', 'the EQ bands are multipliers: 2 adds 6 dB');
    assert.equal(formatKnobValue('mid', 0), 'cut');
    assert.equal(formatKnobValue('filter', 0), 'off');
    assert.equal(formatKnobValue('filter', -0.65), 'low-pass 65%');
    assert.equal(formatKnobValue('filter', 0.4), 'high-pass 40%');
    assert.equal(formatKnobValue('echo', 0), 'off');
    assert.equal(formatKnobValue('reverb', 0.35), '35%');
    assert.equal(formatKnobValue('stutter', 0), 'off');
    assert.equal(formatKnobValue('stutter', 0.25), '¼-beat slice');
    assert.equal(formatKnobValue('stutter', 0.125), '⅛-beat slice');
    assert.equal(formatKnobValue('pan', 0), 'center');
    assert.equal(formatKnobValue('pan', -0.4), 'left 40%');
    assert.equal(formatKnobValue('pan', 0.7), 'right 70%');
    assert.equal(formatKnobValue('tempo', 128), '128 BPM');
    assert.equal(formatKnobValue('tuning', 12), '+12 cents');
    assert.equal(formatKnobValue('tuning', -5.5), '-5.5 cents');
    for (const knob of ['fader', 'filter', 'tempo'] as const) {
        assert.equal(formatKnobValue(knob, Number.NaN), '--');
        assert.equal(formatKnobValue(knob, null), '--');
    }
});

// ── every file: no cold blue, no fake levels ──────────────────────────────────────────────────────

test('DJ4.36 no forbidden cold-blue hex in any file this wave touched', () => {
    assert.equal(FORBIDDEN_COLD_HEXES.length, 15);
    for (const file of TOUCHED) {
        const source = read(file).toLowerCase();
        for (const hex of FORBIDDEN_COLD_HEXES) assert.equal(source.includes(hex), false, `${file} carries ${hex}`);
    }
});

test('DJ4.36 the new interface uses the warm tokens only: no cold Tailwind palette, no random meter', () => {
    const coldClass = /\b(?:bg|text|border|from|to|via|ring|fill|stroke|accent)-(?:slate|gray|zinc|neutral|stone|blue|cyan|sky|indigo|violet|purple|fuchsia|teal)-\d{2,3}\b/;
    for (const file of TOUCHED.filter(name => /\.tsx?$/.test(name))) {
        const source = read(file);
        assert.doesNotMatch(source, coldClass, `${file} uses a cold palette class`);
    }
    for (const file of [...TOUCHED.filter(name => name.includes('/dj/')), 'src/components/code3d/LiveTakePanel.tsx']) {
        assert.doesNotMatch(read(file), /Math\.random/, `${file} invents a value`);
    }
});

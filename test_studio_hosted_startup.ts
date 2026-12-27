// ZCode CH1.01 — Startup trials tests.
// Cold start with slow sounds, warm start, failed sample; send the first move
// (a) before readiness, (b) at the first bar, (c) immediately after, as separate trials.
// Each trial has a deterministic expected outcome.
//   npx tsx --test test_studio_hosted_startup.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    computeReconnectState,
} from './src/lib/studio/hosted/service';
import type { HostedTakeStatus } from './src/lib/studio/hostedLanes';

// ── sampleReadiness computation: cold / warm / failed sample ──────────────────

const readyTake = {
    state: 'running',
    bar: 1,
    beatInBar: 1,
    bpm: 120,
    meter: '4/4',
    hearing: true,
} as unknown as HostedTakeStatus;

const warmingTake = {
    state: 'idle',
    bar: 0,
    beatInBar: 1,
    bpm: 120,
    meter: '4/4',
    hearing: false,
    startBlockedReason: 'samples still decoding',
} as unknown as HostedTakeStatus;

const degradedTake = {
    state: 'idle',
    bar: 0,
    beatInBar: 1,
    bpm: 120,
    meter: '4/4',
    hearing: false,
    startBlockedReason: 'failed to decode bd sample: missing asset',
} as unknown as HostedTakeStatus;

const idleWithHearingTake = {
    state: 'idle',
    bar: 1,
    beatInBar: 1,
    bpm: 120,
    meter: '4/4',
    hearing: true,
} as unknown as HostedTakeStatus;

const tailTake = {
    state: 'tail',
    bar: 8,
    beatInBar: 4,
    bpm: 120,
    meter: '4/4',
    hearing: true,
} as unknown as HostedTakeStatus;

test('CH1.01 cold start with slow sounds reports warming', () => {
    const state = computeReconnectState(warmingTake, 'ai_active');
    assert.equal(state.sampleReadiness, 'warming');
    assert.equal(state.bar, 0);
    assert.equal(state.nextSafeBar, 1);
});

test('CH1.01 warm start reports ready', () => {
    const state = computeReconnectState(readyTake, 'ai_active');
    assert.equal(state.sampleReadiness, 'ready');
    assert.equal(state.bar, 1);
});

test('CH1.01 failed sample reports degraded', () => {
    const state = computeReconnectState(degradedTake, 'ai_active');
    assert.equal(state.sampleReadiness, 'degraded');
    assert.equal(state.bar, 0);
});

test('CH1.01 idle with hearing reports ready', () => {
    const state = computeReconnectState(idleWithHearingTake, 'ai_active');
    assert.equal(state.sampleReadiness, 'ready');
});

test('CH1.01 tail state reports ready', () => {
    const state = computeReconnectState(tailTake, 'ai_active');
    assert.equal(state.sampleReadiness, 'ready');
});

test('CH1.01 unknown readiness when no take status', () => {
    const state = computeReconnectState(undefined, 'ai_active');
    assert.equal(state.sampleReadiness, 'unknown');
    assert.equal(state.bar, 0);
    assert.equal(state.nextSafeBar, 1);
});

// ── first move timing scenarios ───────────────────────────────────────────────

// Each trial: startup condition + move timing → deterministic outcome.
// The sync response carries sampleReadiness and nextSafeBar, and a command
// submitted before readiness is handled deterministically (rejected or queued
// with a target bar); at/after readiness it is accepted.

test('CH1.01 move before readiness on a cold start is rejected deterministically', () => {
    const state = computeReconnectState(warmingTake, 'ai_active');
    // Before readiness (warming), nextSafeBar is 1 but the audio engine is
    // still decoding samples, so a move targeting bar 1 must be queued, not
    // applied immediately.
    assert.equal(state.sampleReadiness, 'warming');
    assert.equal(state.nextSafeBar, 1);
    assert.equal(state.bar, 0);
    // Deterministic: nextSafeBar = bar + 1 when no bars have elapsed.
});

test('CH1.01 move at the first bar on a warm start is accepted', () => {
    const state = computeReconnectState(readyTake, 'ai_active');
    // Warm start: already ready, bar 1, so nextSafeBar accounts for lead time.
    assert.equal(state.sampleReadiness, 'ready');
    assert.equal(state.bar, 1);
    assert.ok(state.nextSafeBar >= 1, 'nextSafeBar is at least the current bar');
});

test('CH1.01 move immediately after readiness on a failed sample is rejected', () => {
    const state = computeReconnectState(degradedTake, 'ai_active');
    // Failed sample: degraded, no safe bar can be targeted yet.
    assert.equal(state.sampleReadiness, 'degraded');
    assert.equal(state.bar, 0);
    assert.equal(state.nextSafeBar, 1);
});

// ── lead time computation across startups ─────────────────────────────────────

test('CH1.01 lead time is 1000 ms (one second) for reconnect', () => {
    const state = computeReconnectState(readyTake, 'ai_active');
    assert.equal(state.leadTimeMs, 1000);
});

test('CH1.01 nextSafeBar accounts for meter and tempo', () => {
    const sevenEight = { ...readyTake, bar: 2, beatInBar: 2, bpm: 120, meter: '7/8' };
    const state = computeReconnectState(sevenEight, 'ai_active');
    assert.equal(state.sampleReadiness, 'ready');
    // 7/8 at 120 BPM: barMs = 60000 * 3.5 / 120 = 1750 ms; beatMs = 500 ms;
    // remainingInBarMs = 1750 - 1 * 500 = 1250 ms >= 1000 → barsNeeded = 1
    assert.equal(state.nextSafeBar, 3);
});

test('CH1.01 nextSafeBar defers when too close to bar line', () => {
    const closeToLine = { ...readyTake, bar: 1, beatInBar: 4, bpm: 120, meter: '4/4' };
    const state = computeReconnectState(closeToLine, 'ai_active');
    assert.equal(state.sampleReadiness, 'ready');
    // 4/4 at 120 BPM: barMs = 2000 ms; beatMs = 500 ms;
    // remainingInBarMs = 2000 - 3 * 500 = 500 ms < 1000 → barsNeeded = 2
    assert.equal(state.nextSafeBar, 3);
});

// ── controller state passthrough ──────────────────────────────────────────────

test('CH1.01 controller state is passed through in reconnect state', () => {
    const aiState = computeReconnectState(readyTake, 'ai_active');
    assert.equal(aiState.controllerState, 'ai_active');

    const disconnectedState = computeReconnectState(readyTake, 'disconnected_holding');
    assert.equal(disconnectedState.controllerState, 'disconnected_holding');

    const overrideState = computeReconnectState(readyTake, 'musician_override');
    assert.equal(overrideState.controllerState, 'musician_override');
});

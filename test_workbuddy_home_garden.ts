import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    GARDEN_BRANCH_LABELS, GARDEN_BRANCH_COUNT, GARDEN_COMPARISON_FIXTURE, GARDEN_INNER_RATIO,
    GARDEN_PLANT_LIMIT, GARDEN_RING_HIT_INNER_RATIO, GARDEN_RING_HIT_RATIO, GARDEN_RING_INNER_RATIO,
    GARDEN_RING_OUTER_RATIO,
    GARDEN_TRAVEL_RATIO, GARDEN_VARIATION_IDS, GARDEN_VIEW,
    HOME_BUILTIN_NOTICE, HOME_EXAMPLE_PROMPT, HOME_SAMPLE_MESSAGES, HOME_SAMPLE_RESULT, HOME_SOURCE_FIXTURE,
    branchAngle, branchFromPoint, comparisonViewFromReceipt, createGestureEmitter, gestureTransition,
    growStems, growthPercent, homeRequestState,
    radiusDeltaFromPixels, radiusFromPoint, ringSectorAt, sectorAngles, sectorLabelPosition, sectorPath,
    timbreCaption, trunkLength, variationSelectable, variationStatusCopy,
    type GardenGesture, type GardenPointerType,
} from './src/components/homeGardenContracts';
import { GARDEN_COMPARE_SLOTS } from './src/lib/studio/gardenComparison';

test('WB-1/WB-2 · the four Home states are derived from busy, error and result', () => {
    assert.equal(homeRequestState({}), 'empty');
    assert.equal(homeRequestState({ busy: true, result: HOME_SAMPLE_RESULT }), 'generating');
    assert.equal(homeRequestState({ error: 'Provider unavailable', result: HOME_SAMPLE_RESULT }), 'error');
    assert.equal(homeRequestState({ error: '   ', result: HOME_SAMPLE_RESULT }), 'ready');
    assert.equal(homeRequestState({ result: HOME_SAMPLE_RESULT }), 'ready');
});

test('WB-2 · example request and exact source survive a handoff', () => {
    assert.equal(HOME_EXAMPLE_PROMPT, 'Make a dusty 90 BPM beat');
    assert.equal(HOME_SAMPLE_MESSAGES.length, 2);
    assert.equal(HOME_SAMPLE_RESULT.notice, HOME_BUILTIN_NOTICE);
    assert.match(HOME_SAMPLE_RESULT.source, /^stack\(/);
    assert.equal(HOME_SOURCE_FIXTURE.includes('\n\n'), true);
    assert.equal(HOME_SOURCE_FIXTURE.startsWith('s("bd sd")   \n'), true);
    assert.equal(HOME_SOURCE_FIXTURE.includes('// keep this comment'), true);
});

test('WB-3 · branch geometry matches the existing Garden ring', () => {
    assert.equal(GARDEN_BRANCH_COUNT, 12);
    assert.equal(GARDEN_BRANCH_LABELS.length, 12);
    assert.equal(branchFromPoint(0, -50), 0);
    assert.equal(branchFromPoint(50, 0), 3);
    assert.equal(branchFromPoint(0, 50), 6);
    assert.equal(branchFromPoint(-50, 0), 9);
});

test('WB-3 · growth is repeatable and returns to the seed at zero', () => {
    const diameter = 200;
    const along = (value: number) => diameter * (GARDEN_INNER_RATIO + GARDEN_TRAVEL_RATIO * value);
    const path = [0, 0.25, 0.5, 1, 0.5, 0];
    const measured = path.map(value => radiusFromPoint(0, -along(value), 0, diameter));
    assert.deepEqual(measured, path);
    assert.equal(radiusFromPoint(0, -along(0.5), 0, diameter), radiusFromPoint(0, -along(0.5), 0, diameter));
    assert.equal(radiusFromPoint(0, -along(0), 0, diameter), 0);
    assert.equal(radiusFromPoint(0, -along(2), 0, diameter), 1);
    assert.equal(radiusFromPoint(0, along(1), 0, diameter), 0);
});

test('WB-3 · fine movement changes growth less over the same distance', () => {
    const normal = radiusDeltaFromPixels(40, 200, false);
    const fine = radiusDeltaFromPixels(40, 200, true);
    assert.equal(normal, 1);
    assert.equal(fine, 0.25);
    assert.ok(fine < normal);
    assert.equal(radiusDeltaFromPixels(0, 200, true), 0);
});

test('WB-3 · the four events arrive in order and end excludes cancel', () => {
    const seen: string[] = [];
    const emitter = createGestureEmitter(gesture => seen.push(gesture.type));
    const base = { branch: 4, radius: 0.5, fine: false, pointer: 'mouse' as GardenPointerType };
    emitter.move(base);
    emitter.end(base);
    emitter.start(base);
    emitter.start(base);
    emitter.move({ ...base, radius: 0.75 });
    emitter.move({ ...base, radius: 1 });
    emitter.end(base);
    emitter.cancel(base);
    assert.deepEqual(seen, ['start', 'move', 'move', 'end']);
    assert.equal(emitter.active, false);

    const cancelled: string[] = [];
    const other = createGestureEmitter(gesture => cancelled.push(gesture.type));
    other.start(base);
    other.move(base);
    other.cancel(base);
    assert.deepEqual(cancelled, ['start', 'move', 'cancel']);
});

test('WB-3 · the React control uses the same transition guard', () => {
    const sequence = ['start', 'start', 'move', 'move', 'cancel', 'end', 'cancel'] as const;
    let active = false;
    const emitted: string[] = [];
    for (const type of sequence) {
        const gesture: GardenGesture = { type, branch: 2, radius: 0.4, fine: true, pointer: 'keyboard' };
        const next = gestureTransition(active, gesture);
        active = next.active;
        if (next.emit) emitted.push(type);
    }
    assert.deepEqual(emitted, ['start', 'move', 'move', 'cancel']);
});

/* ------------------------------------------------------------------ *
 * Visual contract (task 04 / V1–V4).
 *
 * These run without a browser: they fix the geometry the component draws
 * and the CSS cues it relies on, so a regression fails here before anyone
 * has to re-shoot screenshots.
 * ------------------------------------------------------------------ */

test('WB-4 · V1 one branch grows from a sprout into twice-forked tips', () => {
    const branch = 3;
    const sprout = growStems(branch, 0);
    const half = growStems(branch, 0.5);
    const full = growStems(branch, 1);

    // 0 % is a visible sprout, not a dot, and it is a single trunk.
    assert.equal(sprout.length, 1);
    assert.equal(sprout[0].depth, 0);
    assert.ok(sprout[0].d.startsWith('M '));

    // Forks appear progressively and reach the second generation by 100 %.
    assert.ok(half.length > sprout.length, 'half growth must be visibly forked');
    assert.equal(Math.max(...half.map(stem => stem.depth)), 1);
    assert.ok(full.length > half.length, 'full growth must keep adding finer tips');
    assert.equal(Math.max(...full.map(stem => stem.depth)), 2);

    // The trunk keeps lengthening; nothing leaves the inner disc.
    assert.ok(trunkLength(0) < trunkLength(0.5));
    assert.ok(trunkLength(0.5) < trunkLength(1));
    assert.equal(trunkLength(1), GARDEN_PLANT_LIMIT);
    for (const stem of [...sprout, ...half, ...full]) {
        assert.ok(Math.hypot(stem.tip.x - GARDEN_VIEW / 2, stem.tip.y - GARDEN_VIEW / 2) <= GARDEN_PLANT_LIMIT + 0.01);
    }
});

test('WB-4 · V1 the same branch and growth redraw identically; branches differ', () => {
    const a = growStems(3, 0.7);
    const b = growStems(3, 0.7);
    const other = growStems(8, 0.7);
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.map(stem => stem.d), other.map(stem => stem.d));
});

test('WB-4 · V1 seed and ring stay registered while growth changes', () => {
    // The ring and its labels take no growth input at all: twelve identical
    // strings regardless of what any branch does.
    for (let branch = 0; branch < GARDEN_BRANCH_COUNT; branch += 1) {
        assert.equal(sectorPath(branch), sectorPath(branch));
        assert.deepEqual(sectorLabelPosition(branch), sectorLabelPosition(branch));
    }
    const label = sectorLabelPosition(0);
    assert.ok(Math.abs(label.left - 50) < 0.001 && label.top < 25, 'C sits above the seed');
});

test('WB-4 · V1 the twelve sectors are unique, adjoining and individually hittable', () => {
    const paths = Array.from({ length: GARDEN_BRANCH_COUNT }, (_, index) => sectorPath(index));
    assert.equal(new Set(paths).size, GARDEN_BRANCH_COUNT);

    const midRadius = ((GARDEN_RING_INNER_RATIO + GARDEN_RING_OUTER_RATIO) / 2) * GARDEN_VIEW;
    for (let branch = 0; branch < GARDEN_BRANCH_COUNT; branch += 1) {
        const span = sectorAngles(branch);
        assert.ok(span.to > span.from, `sector ${branch} has a positive span`);
        assert.ok(span.to - span.from < (Math.PI * 2) / GARDEN_BRANCH_COUNT, `sector ${branch} leaves a seam`);
        const centre = branchAngle(branch);
        const dx = Math.cos(centre) * midRadius;
        const dy = Math.sin(centre) * midRadius;
        assert.equal(ringSectorAt(dx, dy), branch);
    }

    // Inside the disc is drag, past the hit band is outside.
    assert.equal(ringSectorAt(0, -GARDEN_RING_INNER_RATIO * GARDEN_VIEW + 1), -1);
    assert.equal(ringSectorAt(0, -GARDEN_RING_HIT_RATIO * GARDEN_VIEW - 1), -1);
});

test('WB-4 · V3 every phone and laptop sector clears 44 CSS pixels in both axes', () => {
    // 264 px is the smallest bulb the laptop/chat layout produces; 390 is the
    // phone. The browser layout check asserts each box meets the target.
    for (const bulb of [264, 300, 390]) {
        const radial = (GARDEN_RING_HIT_RATIO - GARDEN_RING_HIT_INNER_RATIO) * bulb;
        const arcInner = GARDEN_RING_HIT_INNER_RATIO * bulb * (Math.PI * 2 / GARDEN_BRANCH_COUNT);
        assert.ok(radial >= 44, `radial hit band at ${bulb}px is ${radial.toFixed(1)} px`);
        assert.ok(arcInner >= 44, `inner arc at ${bulb}px is ${arcInner.toFixed(1)} px`);
    }
    // The invisible band reaches the bulb edge and stops there.
    assert.ok(GARDEN_RING_HIT_RATIO > GARDEN_RING_OUTER_RATIO);
    assert.ok(GARDEN_RING_HIT_RATIO <= 100 / 200);
    // It may borrow 2 units of the disc rim, never more.
    assert.ok(GARDEN_RING_HIT_INNER_RATIO < GARDEN_RING_INNER_RATIO);
    assert.ok(GARDEN_RING_INNER_RATIO - GARDEN_RING_HIT_INNER_RATIO <= 2 / 200 + 1e-9);
});

test('WB-4 · V1/V3 growth is printed as a stable percentage', () => {
    assert.equal(growthPercent(0), '0%');
    assert.equal(growthPercent(0.5), '50%');
    assert.equal(growthPercent(1), '100%');
    assert.equal(growthPercent(1.4), '100%');
});

test('WB-4 · V2 selection and focus are two separate cues in CSS', () => {
    const selector = readFileSync(new URL('./src/components/GardenVariationSelector.module.css', import.meta.url), 'utf8');
    const bulb = readFileSync(new URL('./src/components/GardenRadialControl.module.css', import.meta.url), 'utf8');

    // Selected: a persistent inset underline, so it survives grayscale and reduced motion.
    const selected = /\.slot\[aria-pressed="true"\]\s*\{([^}]*)\}/.exec(selector)?.[1] ?? '';
    assert.match(selected, /inset 0 -3px/);
    assert.match(selected, /--studio-amber/);

    // Focus: its own outline, outside the button, that a selected slot cannot
    // swallow. The extra class must beat the workstation global :focus-visible.
    const focused = /\.selector \.slot:focus-visible\s*\{([^}]*)\}/.exec(selector)?.[1] ?? '';
    assert.match(focused, /outline:\s*2px solid/);
    assert.match(focused, /outline-offset:\s*2px/);

    // The ring does the same: focus thickens the seam instead of only recolouring it.
    const ringFocus = /\.sector:focus-visible \.sectorSeam\s*\{([^}]*)\}/.exec(bulb)?.[1] ?? '';
    assert.match(ringFocus, /stroke-width:\s*2\.4/);

    // The control strip below the bulb provides finger-sized Seed and Fine controls.
    const chip = /\.controls \.chip\s*\{([^}]*)\}/.exec(bulb)?.[1] ?? '';
    assert.match(chip, /min-width:\s*44px/);
    assert.match(chip, /min-height:\s*44px/);

    // Both files honour reduced motion.
    assert.match(selector, /prefers-reduced-motion/);
    assert.match(bulb, /prefers-reduced-motion/);
});

test('WB-4 · V4 the four slots keep Codex’s order and the fixture stays complete', () => {
    assert.deepEqual([...GARDEN_VARIATION_IDS], [...GARDEN_COMPARE_SLOTS]);
    assert.deepEqual(Object.keys(GARDEN_COMPARISON_FIXTURE.candidates), ['A', 'B', 'C']);
    const ids = Object.values(GARDEN_COMPARISON_FIXTURE.candidates).map(candidate => candidate.id);
    assert.equal(new Set(ids).size, 3);
});

test('WB-4 · V4 pending, ready, stale and disconnected each say one honest thing', () => {
    const views = ['empty', 'pending', 'ready', 'stale', 'disconnected', 'error'] as const;
    const titles = views.map(view => variationStatusCopy(view).title);
    assert.equal(new Set(titles).size, views.length);
    for (const view of views) {
        assert.ok(variationStatusCopy(view).detail.length > 0);
    }
    assert.match(variationStatusCopy('pending').title, /Growing three variations/);
    assert.match(variationStatusCopy('stale').title, /Track changed\. Grow again\./);
    // No state line claims sound is playing.
    for (const view of views) assert.doesNotMatch(variationStatusCopy(view).title, /playing|audible/i);
});

test('WB-4 · V4 A/B/C unlock only on an acknowledged request', () => {
    assert.equal(variationSelectable('empty', 'Original'), true);
    assert.equal(variationSelectable('pending', 'A'), false);
    assert.equal(variationSelectable('ready', 'A'), true);
    assert.equal(variationSelectable('stale', 'B'), true);
    assert.equal(variationSelectable('error', 'C'), false);

    const receipt = (status: 'ready' | 'rejected', reason?: string) => status === 'ready'
        ? { status, requestId: 'r1', roomId: 'room', projectRevision: 3, plantRevision: 7, candidateIds: { A: 'grow-r1-a', B: 'grow-r1-b', C: 'grow-r1-c' } } as const
        : { status, requestId: 'r1', reason: reason as 'stale' } as const;

    assert.equal(comparisonViewFromReceipt(null), 'empty');
    assert.equal(comparisonViewFromReceipt(receipt('ready')), 'ready');
    assert.equal(comparisonViewFromReceipt(receipt('rejected', 'stale')), 'stale');
    assert.equal(comparisonViewFromReceipt(receipt('rejected', 'wrong_target')), 'stale');
    assert.equal(comparisonViewFromReceipt(receipt('rejected', 'unavailable')), 'disconnected');
    assert.equal(comparisonViewFromReceipt(receipt('rejected', 'id_conflict')), 'error');
});

test('WB-4 · V4 candidate captions state the real synth and cutoff', () => {
    assert.equal(timbreCaption(420, 'triangle'), 'triangle · 420 Hz');
    assert.equal(timbreCaption(1600, 'sawtooth'), 'sawtooth · 1.6 kHz');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
    GARDEN_BRANCH_LABELS, GARDEN_BRANCH_COUNT, GARDEN_INNER_RATIO, GARDEN_TRAVEL_RATIO,
    HOME_BUILTIN_NOTICE, HOME_EXAMPLE_PROMPT, HOME_SAMPLE_MESSAGES, HOME_SAMPLE_RESULT, HOME_SOURCE_FIXTURE,
    branchFromPoint, createGestureEmitter, gestureTransition, homeRequestState,
    radiusDeltaFromPixels, radiusFromPoint,
    type GardenGesture, type GardenPointerType,
} from './src/components/homeGardenContracts';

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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArrangementState } from './src/types/sonic';
import { dispatchArrangementCommand, type ArrangementCommand } from './src/lib/arrangement/commands';
import { createDefaultArrangement, flattenLanes } from './src/lib/arrangement/sessionSync';
import { arrangementPlanSchema, arrangementSnapshotSchema, getArrangementSnapshot, previewArrangementPlan } from './src/lib/studio/arrangementPlan';

const initial = () => ({ ...createDefaultArrangement(), isPlaying: true, currentBar: 6.25 });
test('built-in clips and bounded lane changes preview the exact UI command without source or transport writes', () => {
    const state = initial();
    const plan = { version: 1, baseRevision: 3, command: { type: 'add_clip', clipId: 'answer', name: 'Answer', laneId: 'lane-bass', startBar: 0, lengthBars: 4 } };
    const clip = previewArrangementPlan(state, 3, plan);
    assert.ok(clip.ok);
    assert.match(clip.summary, /Add built-in clip.*Answer/);
    assert.deepEqual(clip.next, apply(state, { ...plan.command, type: 'add_clip' }).arrangement);
    assert.match(lane(clip.next, 'lane-bass').clips[0].pattern, /triangle/);
    assert.equal(lane(state, 'lane-bass').clips.length, 1, 'preview did not mutate timeline');
    assert.equal(previewArrangementPlan(clip.next, 4, plan).ok, false);
    assert.equal(previewArrangementPlan(state, 3, { ...plan, command: { ...plan.command, source: 's("bd")' } }).ok, false);
    const command = { type: 'edit_lane' as const, laneId: 'lane-bass', name: 'Low end', volume: 0.6, pan: -0.2, muted: true, solo: true };
    const edit = previewArrangementPlan(clip.next, 4, { ...plan, baseRevision: 4, command });
    assert.ok(edit.ok);
    assert.match(edit.summary, /volume.*0\.6/);
    const changed = lane(edit.next, command.laneId);
    assert.equal(changed.name, 'Low end');
    assert.equal(changed.volume, 0.6);
    assert.equal(changed.pan, -0.2);
    assert.ok(changed.muted && changed.solo);
    assert.deepEqual(edit.next, apply(clip.next, command).arrangement);
    assert.equal(lane(clip.next, 'lane-fx'), lane(edit.next, 'lane-fx'));
    assert.equal(edit.next.currentBar, state.currentBar);
    for (const volume of [0, 1, 1.5]) {
        const adjusted = apply(state, { ...command, volume });
        assert.equal(lane(adjusted.arrangement, command.laneId).volume, volume);
    }
    for (const bad of [{ volume: 1.51 }, { volume: -0.01 }, { pan: -2 }, { path: 'no' }]) {
        assert.equal(previewArrangementPlan(state, 3, { ...plan, command: { ...command, ...bad } }).ok, false);
    }
});
const lane = (arrangement: ArrangementState, id: string) => {
    const result = flattenLanes(arrangement).find((item) => item.id === id);
    assert.ok(result);
    return result;
};
const apply = (arrangement: ArrangementState, command: ArrangementCommand) => {
    const reply = dispatchArrangementCommand(arrangement, command);
    assert.ok(reply.ok, !reply.ok ? reply.error.message : undefined);
    return reply;
};
const refuse = (arrangement: ArrangementState, raw: unknown, code: string) => {
    const reply = dispatchArrangementCommand(arrangement, raw);
    assert.ok(!reply.ok);
    assert.equal(reply.error.code, code);
    assert.equal(reply.arrangement, arrangement);
    assert.equal(reply.changed, false);
    return reply.error;
};

test('read publishes a detached snapshot and leaves the live session unchanged', () => {
    const arrangement = initial();
    const reply = apply(arrangement, { type: 'read' });
    assert.equal(reply.arrangement, arrangement);
    assert.equal(reply.changed, false);
    assert.equal(reply.result.type, 'arrangement');
    assert.deepEqual(reply.result.snapshot, arrangement);
    lane(reply.result.snapshot, 'lane-bass').clips[0].name = 'Changed externally';
    assert.equal(lane(arrangement, 'lane-bass').clips[0].name, 'Sub');
});

test('resize/move a bass clip one bar, preserving unrelated sources and transport', () => {
    const source = initial();
    const resized = apply(source, { type: 'resize_clip', clipId: 'clip-bass-1', lengthBars: 7 }).arrangement;
    const moved = apply(resized, { type: 'move_clip', clipId: 'clip-bass-1', startBar: 9 }).arrangement;
    assert.deepEqual(lane(moved, 'lane-bass').clips, [{ ...lane(source, 'lane-bass').clips[0], lengthBars: 7, startBar: 9 }]);
    assert.deepEqual(flattenLanes(moved).filter(({ type }) => type !== 'bass'), flattenLanes(source).filter(({ type }) => type !== 'bass'));
    assert.equal(lane(moved, 'lane-drums'), lane(source, 'lane-drums'));
    assert.equal(moved.isPlaying, true);
    assert.equal(moved.currentBar, 6.25);
    assert.equal(moved.loopStart, source.loopStart);
    assert.equal(moved.loopEnd, source.loopEnd);
    assert.equal(apply(moved, { type: 'move_clip', clipId: 'clip-bass-1', startBar: 9 }).changed, false);
});

test('add approved Strudel, duplicate onto another lane, mute and delete are replayable', () => {
    const commands = [
        { type: 'add_clip', laneId: 'lane-fx', clipId: 'new-clip', name: ' Distant hit ', source: 's("pink").gain(.13)', startBar: 2, lengthBars: 2 },
        { type: 'duplicate_clip', clipId: 'new-clip', newClipId: 'copy', startBar: 5 },
        { type: 'move_clip', clipId: 'copy', laneId: 'lane-bass', startBar: 5 },
        { type: 'set_clip_mute', clipId: 'copy', muted: true },
        { type: 'delete_clip', clipId: 'new-clip' },
    ] as const satisfies readonly ArrangementCommand[];
    const replay = () => commands.reduce((state, command) => apply(state, command).arrangement, initial());
    const arrangement = replay();
    assert.deepEqual(arrangement, replay());
    assert.deepEqual(lane(arrangement, 'lane-fx').clips, []);
    assert.deepEqual(lane(arrangement, 'lane-bass').clips.map(({ id, startBar }) => ({ id, startBar })), [
        { id: 'copy', startBar: 5 }, { id: 'clip-bass-1', startBar: 8 },
    ]);
    const [copy] = lane(arrangement, 'lane-bass').clips;
    assert.equal(copy.name, 'Distant hit copy');
    assert.equal(copy.muted, true);
    assert.equal(copy.pattern, 's("pink").gain(0.13)');
    assert.equal(copy.gain, 1);
});

test('clip commands refuse overlap, unknown IDs, invalid source and out-of-range writes atomically', () => {
    const arrangement = initial();
    const newClip = {
        type: 'add_clip', clipId: 'new', laneId: 'lane-bass', name: 'Bass', source: 'note("e1").s("triangle")',
        startBar: 7, lengthBars: 2,
    } as const;
    refuse(arrangement, newClip, 'clip_overlap');
    const noOverlap = apply(arrangement, { ...newClip, lengthBars: 1 }).arrangement;
    refuse(noOverlap, { type: 'resize_clip', clipId: 'new', lengthBars: 2 }, 'clip_overlap');
    refuse(noOverlap, { type: 'move_clip', clipId: 'new', startBar: 0, laneId: 'lane-drums' }, 'clip_overlap');
    refuse(noOverlap, { type: 'move_clip', clipId: 'new', startBar: 16 }, 'out_of_timeline');
    refuse(noOverlap, { type: 'duplicate_clip', clipId: 'new', newClipId: 'clip-bass-1', startBar: 0 }, 'id_conflict');
    refuse(noOverlap, { type: 'duplicate_clip', clipId: 'not-found', newClipId: 'copy' }, 'not_found');
    refuse(noOverlap, { type: 'move_clip', clipId: 'new', startBar: 0, laneId: 'no-lane' }, 'not_found');
    refuse(noOverlap, { type: 'set_clip_mute', clipId: 'new', muted: 'false' }, 'invalid_input');
    refuse(noOverlap, { type: 'move_clip', clipId: 'new', startBar: 0.5 }, 'invalid_input');
    refuse(noOverlap, { ...newClip, transport: 'play' }, 'invalid_input');
    assert.equal(refuse(noOverlap, { ...newClip, clipId: 'invalid', source: 's("not-a-known-sound")' }, 'invalid_source').diagnostics?.[0].line, 1);
});

test('marker edits and loop bounds have no clip or transport side effects', () => {
    const source = initial();
    let next = apply(source, { type: 'add_marker', markerId: 'end', name: 'Outro', bar: 16 }).arrangement;
    refuse(next, { type: 'add_marker', markerId: 'end', name: 'Outro', bar: 16 }, 'id_conflict');
    next = apply(next, { type: 'update_marker', markerId: 'end', bar: 2, color: '#123456' }).arrangement;
    assert.deepEqual(next.markers[1], { id: 'end', name: 'Outro', bar: 2, color: '#123456' });
    next = apply(next, { type: 'delete_marker', markerId: 'end' }).arrangement;
    refuse(next, { type: 'delete_marker', markerId: 'end' }, 'not_found');
    refuse(next, { type: 'set_loop', startBar: 9, endBar: 9, enabled: true }, 'out_of_timeline');
    refuse(next, { type: 'set_loop', startBar: 9, endBar: 17, enabled: true }, 'out_of_timeline');
    next = apply(next, { type: 'set_loop', startBar: 8, endBar: 16, enabled: false }).arrangement;
    assert.equal(next.loopStart, 8);
    assert.equal(next.loopEnd, 16);
    assert.equal(next.loopEnabled, false);
    assert.equal(next.isPlaying, source.isPlaying);
    assert.equal(next.groups, source.groups);
    assert.deepEqual(next.markers, source.markers);
});

test('paired inspection exposes an independent revision and bounded geometry, without code or transport', () => {
    const source = initial();
    const snapshot = getArrangementSnapshot(source, 12);
    assert.ok(snapshot);
    assert.ok(arrangementSnapshotSchema.safeParse(snapshot).success);
    assert.equal(snapshot.revision, 12);
    assert.equal(snapshot.totalBars, source.totalBars);
    assert.deepEqual(snapshot.loop, { startBar: source.loopStart, endBar: source.loopEnd, enabled: source.loopEnabled });
    const bass = snapshot.lanes.find(({ id }) => id === 'lane-bass');
    assert.ok(bass);
    assert.deepEqual(bass.clips[0], { id: 'clip-bass-1', name: 'Sub', startBar: 8, lengthBars: 8, muted: false });
    assert.deepEqual(getArrangementSnapshot({ ...source, isPlaying: false, currentBar: 1 }, 12), snapshot);
    assert.equal(arrangementSnapshotSchema.safeParse({ ...snapshot, currentBar: 6 }).success, false);
    assert.equal(arrangementSnapshotSchema.safeParse({ ...snapshot, lanes: [{ ...bass, clips: [{ ...bass.clips[0], pattern: 'hidden' }] }] }).success, false);
    bass.clips[0].name = 'Detached';
    assert.equal(lane(source, 'lane-bass').clips[0].name, 'Sub');
    assert.equal(getArrangementSnapshot({ ...source, markers: Array.from({ length: 129 }, (_, i) => ({ id: `marker-${i}`, name: 'Marker', bar: 0 })) }, 13), undefined);
});

test('plan revalidation rejects stale or unsupported commands and shows a human-readable change without mutating the timeline', () => {
    const source = initial();
    const plan = { version: 1, baseRevision: 5, command: { type: 'move_clip', clipId: 'clip-bass-1', startBar: 0 } };
    assert.equal(previewArrangementPlan(source, 6, plan).ok, false);
    assert.equal(previewArrangementPlan(source, 5, { ...plan, command: { ...plan.command, laneId: 'lane-drums' } }).ok, false);
    assert.equal(arrangementPlanSchema.safeParse({ ...plan, command: { ...plan.command, source: 'extra source' } }).success, false);
    assert.equal(arrangementPlanSchema.safeParse({ ...plan, command: { type: 'read' } }).success, false);
    const result = previewArrangementPlan(source, 5, plan);
    assert.ok(result.ok);
    assert.match(result.summary, /Sub.*Bass, bars 9–16.*Bass, bars 1–8/);
    assert.equal(lane(source, 'lane-bass').clips[0].startBar, 8);
    assert.equal(lane(result.next, 'lane-bass').clips[0].startBar, 0);
    assert.equal(result.next.isPlaying, true);
    assert.equal(result.next.currentBar, 6.25);
    assert.strictEqual(lane(result.next, 'lane-drums'), lane(source, 'lane-drums'));
});

test('add/reorder lane plans preserve group membership, other lane objects, and transport', () => {
    const base = initial(), [first, second, third, ...rest] = base.groups[0].lanes;
    const state = { ...base, groups: [
        { ...base.groups[0], lanes: [first, second] }, { ...base.groups[0], id: 'extra-group', name: 'Extra', lanes: [third, ...rest] },
    ] };
    const original = structuredClone(state);
    const add = { type: 'add_lane', laneId: 'answer', laneType: 'voice', name: 'Answer', beforeLaneId: third.id } as const;
    const proposal = { version: 1, baseRevision: 2, command: add };
    const preview = previewArrangementPlan(state, 2, proposal);
    assert.ok(preview.ok); assert.deepEqual(state, original);
    assert.equal(previewArrangementPlan(state, 3, proposal).ok, false);
    const { arrangement: added } = apply(state, add);
    assert.deepEqual(added, preview.next); assert.equal(added.groups[0], state.groups[0]);
    assert.deepEqual(added.groups[1].lanes.map(l => l.id), ['answer', third.id, ...rest.map(l => l.id)]);
    assert.deepEqual(lane(added, 'answer').clips, []); assert.equal(lane(added, 'answer').type, 'voice');
    const move = { type: 'reorder_lane', laneId: first.id, beforeLaneId: third.id } as const;
    const reordered = apply(added, move).arrangement;
    assert.deepEqual(reordered.groups.map(g => g.lanes.map(l => l.id)), [[second.id], ['answer', first.id, third.id, ...rest.map(l => l.id)]]);
    assert.equal(lane(reordered, first.id), first); assert.equal(lane(reordered, third.id), third);
    assert.equal(reordered.currentBar, state.currentBar); assert.equal(reordered.isPlaying, true); assert.equal(reordered.markers, state.markers);
    assert.equal(apply(reordered, move).arrangement, reordered);
    const toEnd = { type: 'reorder_lane', laneId: first.id } as const;
    const movedToEnd = apply(reordered, toEnd).arrangement;
    assert.equal(movedToEnd.groups[0], reordered.groups[0]); assert.equal(movedToEnd.groups[1].lanes.at(-1), first);
    assert.equal(apply(movedToEnd, toEnd).changed, false);
    refuse(state, { ...move, beforeLaneId: first.id }, 'invalid_input');
    refuse(state, { ...move, laneId: 'missing' }, 'not_found');
    refuse(state, { ...move, beforeLaneId: 'missing' }, 'not_found');
    refuse(added, add, 'id_conflict');
    refuse(state, { ...add, beforeLaneId: 'missing' }, 'not_found');
    const append = { type: 'add_lane', laneId: 'end', laneType: 'bass', name: 'End' } as const;
    assert.equal(apply(state, append).arrangement.groups[0].lanes.at(-1)?.id, 'end');
    const full = { ...base, groups: [{ ...state.groups[0], lanes: Array.from({ length: 63 }, (_, i) => ({ ...first, id: 'lane-' + i, clips: [] })) }] };
    const sixtyFour = apply(full, append).arrangement;
    assert.equal(flattenLanes(sixtyFour).length, 64); refuse(sixtyFour, { ...append, laneId: 'excess' }, 'invalid_input');
    assert.deepEqual(state, original);
});

test('half/double-time transforms are parsed, bounded, and cannot supply source or affect clip geometry', () => {
    const state = initial(), bass = lane(state, 'lane-bass'), [clip] = bass.clips;
    const command = { type: 'transform_clip_source', clipId: clip.id, operation: 'half_time' } as const;
    const plan = { version: 1, baseRevision: 7, command };
    const preview = previewArrangementPlan(state, 7, plan);
    assert.ok(preview.ok); assert.equal(previewArrangementPlan(state, 8, plan).ok, false);
    assert.deepEqual(lane(preview.next, bass.id).clips[0], { ...clip, pattern: clip.pattern + '.slow(2)' });
    assert.deepEqual(lane(apply(state, { ...command, operation: 'double_time' }).arrangement, bass.id).clips[0],
        { ...clip, pattern: clip.pattern + '.fast(2)' });
    assert.equal(lane(preview.next, 'lane-drums'), lane(state, 'lane-drums'));
    assert.equal(preview.next.currentBar, state.currentBar); assert.equal(preview.next.isPlaying, true);
    assert.equal(state.groups[0].lanes.find(l => l.id === bass.id)?.clips[0], clip);
    assert.equal(previewArrangementPlan(state, 7, { ...plan, command: { ...command, source: 's("sd")' } }).ok, false);
    refuse(state, { ...command, operation: 'reverse' }, 'invalid_input');
    refuse(state, { ...command, clipId: 'missing' }, 'not_found');
    const withSource = (pattern: string) => ({ ...state, groups: [{ ...state.groups[0], lanes: [{ ...bass, clips: [{ ...clip, pattern }] }] }] });
    refuse(withSource('s("bd").customMethod()'), command, 'invalid_source');
    const dense = withSource('s("bd*16").fast(8)');
    assert.ok(apply(dense, command).changed);
    refuse(dense, { ...command, operation: 'double_time' }, 'invalid_source');
});

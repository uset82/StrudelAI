import { z } from 'zod';
import { arrangementEditSchema, dispatchArrangementCommand } from '../arrangement/commands';
import type { ArrangementState } from '../../types/sonic';

export { arrangementEditSchema };

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const arrangementPlanInputSchema = z.strictObject({ baseRevision: revision, command: arrangementEditSchema });
export const arrangementPlanSchema = arrangementPlanInputSchema.extend({ version: z.literal(1) });
export type StudioArrangementPlan = z.infer<typeof arrangementPlanSchema>;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const name = z.string().max(120);
const bar = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const length = bar.min(1);
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const clip = z.strictObject({ id, name, startBar: bar, lengthBars: length, muted: z.boolean() });
const lane = z.strictObject({ id, name, type: z.enum(['synth', 'drums', 'bass', 'melody', 'fx', 'voice', 'audio']), clips: z.array(clip).max(256) });
const marker = z.strictObject({ id, name, bar, color: color.optional() });

/** The loopback bridge exposes an allowlisted projection, never the complete arrangement. */
export const arrangementSnapshotSchema = z.strictObject({
    revision,
    totalBars: length,
    bpm: z.number().finite().positive(),
    timeSignature: z.strictObject({ beats: length, noteValue: length }),
    loop: z.strictObject({ startBar: bar, endBar: length, enabled: z.boolean() }),
    lanes: z.array(lane).max(64),
    markers: z.array(marker).max(128),
}).refine((snapshot) => JSON.stringify(snapshot).length <= 16_000, 'The timeline is too large to share.');
export type StudioArrangementSnapshot = z.infer<typeof arrangementSnapshotSchema>;

export function getArrangementSnapshot(arrangement: ArrangementState, version: number): StudioArrangementSnapshot | undefined {
    const snapshot = arrangementSnapshotSchema.safeParse({
        revision: version, totalBars: arrangement.totalBars, bpm: arrangement.bpm,
        timeSignature: { beats: arrangement.timeSignature.beats, noteValue: arrangement.timeSignature.noteValue },
        loop: { startBar: arrangement.loopStart, endBar: arrangement.loopEnd, enabled: arrangement.loopEnabled },
        lanes: arrangement.groups.flatMap((group) => group.lanes.map((lane) => ({
            id: lane.id, name: lane.name, type: lane.type,
            clips: lane.clips.map(({ id, name, startBar, lengthBars, muted }) => ({ id, name, startBar, lengthBars, muted })),
        }))),
        markers: arrangement.markers.map(({ id, name, bar, color }) => ({ id, name, bar, ...(color === undefined ? {} : { color }) })),
    });
    return snapshot.success ? snapshot.data : undefined;
}

type Preview = { ok: true; plan: StudioArrangementPlan; next: ArrangementState; summary: string; sourceChange?: { before: string; after: string } }
    | { ok: false; message: string };

/** Re-run on Apply, with the current revision; the UI never accepts a supplied result state. */
export function previewArrangementPlan(arrangement: ArrangementState, revision: number, raw: unknown): Preview {
    const parsed = arrangementPlanSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, message: 'Enter a version 1 arrangement plan with a valid edit and base revision.' };
    const plan = parsed.data;
    if (plan.baseRevision !== revision) return { ok: false, message: 'The arrangement changed. Read the current revision and request a new plan.' };
    const { command } = plan;
    const edit = dispatchArrangementCommand(arrangement, command);
    if (!edit.ok) return { ok: false, message: edit.error.message };
    if (!edit.changed) return { ok: false, message: 'This edit would not change the arrangement.' };

    const lanes = arrangement.groups.flatMap(({ lanes }) => lanes);
    const nextLanes = edit.arrangement.groups.flatMap(({ lanes }) => lanes);
    const positions = (start: number, length: number) => length === 1 ? `bar ${start + 1}` : `bars ${start + 1}–${start + length}`;
    const clip = 'clipId' in command ? lanes.flatMap(({ clips }) => clips).find(({ id }) => id === command.clipId) : undefined;
    const previousLane = clip ? lanes.find(({ clips }) => clips.includes(clip)) : undefined;
    const result = edit.result;
    let summary: string;
    if (result.type === 'clip') {
        const clipName = `“${clip?.name ?? result.clip.name}”`;
        const destination = nextLanes.find(({ id }) => id === result.laneId)?.name ?? result.laneId;
        const target = `${destination}, ${positions(result.clip.startBar, result.clip.lengthBars)}`;
        if (command.type === 'add_clip') summary = `Add built-in clip ${clipName} to ${target}.`;
        else if (command.type === 'set_clip_mute') summary = `${command.muted ? 'Mute' : 'Unmute'} ${clipName} on ${destination}.`;
        else if (command.type === 'duplicate_clip') summary = `Duplicate ${clipName} to ${target}.`;
        else if (command.type === 'transform_clip_source' && clip) {
            summary = `Play the pattern in ${clipName} at ${command.operation === 'half_time' ? 'half' : 'double'} time on ${target}. Its timeline position and length stay the same.`;
            return { ok: true, plan, next: edit.arrangement, summary, sourceChange: { before: clip.pattern, after: result.clip.pattern } };
        }
        else if (command.type === 'move_clip' || command.type === 'resize_clip') {
            const origin = clip && previousLane ? `${previousLane.name}, ${positions(clip.startBar, clip.lengthBars)}` : 'its current position';
            summary = `${command.type === 'move_clip' ? 'Move' : 'Resize'} ${clipName}: ${origin} → ${target}.`;
        } else return { ok: false, message: 'That clip operation is not available in a proposal.' };
    } else if (result.type === 'lane' && command.type === 'edit_lane') {
        const before = lanes.find(l => l.id === result.laneId)!;
        const next = nextLanes.find(l => l.id === result.laneId)!;
        const changes = (['name', 'volume', 'pan', 'muted', 'solo'] as const).filter(k => next[k] !== before[k]);
        summary = `Edit lane “${before.name}”: ${changes.map(k => `${k} ${before[k]} → ${next[k]}`).join(', ')}.`;
    } else if (result.type === 'lane' && (command.type === 'add_lane' || command.type === 'reorder_lane')) {
        const group = edit.arrangement.groups.find(({ lanes }) => lanes.some(({ id }) => id === result.laneId))!;
        const position = group.lanes.findIndex(({ id }) => id === result.laneId);
        const lane = group.lanes[position];
        const location = group.lanes[position + 1] ? `before “${group.lanes[position + 1].name}”` : 'at the end';
        summary = command.type === 'add_lane' ? `Add an empty ${lane.type} lane “${lane.name}” ${location} in “${group.name}”.`
            : `Move lane “${lane.name}” to position ${position + 1} in “${group.name}” (${location}). Its clips move with it.`;
    } else if (result.type === 'deleted') {
        const previousMarker = arrangement.markers.find(({ id }) => id === result.id);
        summary = clip && previousLane ? `Delete “${clip.name}” from ${previousLane.name}, ${positions(clip.startBar, clip.lengthBars)}.`
            : `Delete marker “${previousMarker?.name ?? result.id}”.`;
    } else if (result.type === 'marker') {
        const next = edit.arrangement.markers.find(({ id }) => id === result.markerId);
        const before = arrangement.markers.find(({ id }) => id === result.markerId);
        summary = before ? `Change marker “${before.name}” at bar ${before.bar + 1} to “${next?.name}” at bar ${(next?.bar ?? 0) + 1}${before.color !== next?.color && next?.color ? ` (color ${next.color})` : ''}.`
            : `Add marker “${next?.name}” at bar ${(next?.bar ?? 0) + 1}.`;
    } else if (result.type === 'loop') {
        summary = `Set loop to ${positions(result.startBar, result.endBar - result.startBar)} (${result.enabled ? 'on' : 'off'}).`;
    } else return { ok: false, message: 'Choose a timeline edit to preview.' };
    return { ok: true, plan, next: edit.arrangement, summary };
}

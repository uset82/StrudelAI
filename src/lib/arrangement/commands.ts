import { z } from 'zod';
import type { ArrangementState, Clip, Lane } from '../../types/sonic';
import { validateStrudelDraft, type StudioDraftDiagnostic } from '../studio/strudelDraft';
import { flattenLanes, getArrangementLanePreset, updateLaneInArrangement } from './sessionSync';

const id = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const name = z.string().trim().min(1).max(120);
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const bar = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const duration = bar.min(1);
const op = <T extends string, Shape extends z.ZodRawShape>(type: T, shape: Shape) =>
    z.strictObject({ type: z.literal(type), ...shape });

const addClipFields = { laneId: id, clipId: id, name, startBar: bar, lengthBars: duration };
const otherEdits = [
    op('add_lane', { laneId: id, laneType: z.enum(['synth', 'drums', 'bass', 'melody', 'fx', 'voice', 'audio']), name, beforeLaneId: id.optional() }),
    op('reorder_lane', { laneId: id, beforeLaneId: id.optional() }),
    op('transform_clip_source', { clipId: id, operation: z.enum(['half_time', 'double_time']) }),
    op('edit_lane', { laneId: id, name: name.optional(), volume: z.number().min(0).max(1.5).optional(),
        pan: z.number().min(-1).max(1).optional(), muted: z.boolean().optional(), solo: z.boolean().optional() }),
    op('move_clip', { clipId: id, startBar: bar, laneId: id.optional() }),
    op('resize_clip', { clipId: id, lengthBars: duration, startBar: bar.optional() }),
    op('duplicate_clip', { clipId: id, newClipId: id, startBar: bar.optional(), laneId: id.optional() }),
    op('set_clip_mute', { clipId: id, muted: z.boolean() }),
    op('delete_clip', { clipId: id }),
    op('add_marker', { markerId: id, name, bar, color: color.optional() }),
    op('update_marker', { markerId: id, name: name.optional(), bar: bar.optional(), color: color.optional() }),
    op('delete_marker', { markerId: id }),
    op('set_loop', { startBar: bar, endBar: duration, enabled: z.boolean() }),
] as const;
// Paired proposals may add a built-in lane clip, never send arbitrary source.
export const arrangementEditSchema = z.discriminatedUnion('type', [op('add_clip', addClipFields), ...otherEdits]);

const laneFilterCommandSchema = z.strictObject({
    type: z.enum(['lpf', 'hpf', 'bpf']),
    cutoff: z.number().int().min(20).max(20000),
    q: z.number().min(0.1).max(24).optional(),
});

const automationPointSchema = z.strictObject({
    id,
    bar: z.number().min(0).max(256),
    value: z.number().min(0).max(1),
    curve: z.enum(['linear', 'smooth']).optional(),
});

const laneAutomationCommandSchema = z.strictObject({
    parameter: z.enum(['volume', 'pan', 'reverb', 'delay', 'filterCutoff']),
    enabled: z.boolean(),
    points: z.array(automationPointSchema).min(2).max(64),
});

const commandSchema = z.discriminatedUnion('type', [
    op('read', {}),
    op('add_clip', { ...addClipFields, source: z.string().max(4096).optional() }),
    op('update_clip_source', {
        clipId: id,
        source: z.string().min(1).max(4096),
        name: name.optional(),
        gain: z.number().min(0).max(1.5).optional(),
    }),
    op('split_clip', {
        clipId: id,
        splitBar: bar.min(1),
        rightClipId: id,
    }),
    op('set_clip_gain', {
        clipId: id,
        gain: z.number().min(0).max(1.5),
    }),
    op('set_lane_filter', {
        laneId: id,
        filter: laneFilterCommandSchema.nullable(),
    }),
    op('set_lane_fx', {
        laneId: id,
        reverb: z.number().min(0).max(1).optional(),
        delay: z.number().min(0).max(1).optional(),
        trimDb: z.number().min(-24).max(12).optional(),
        filter: laneFilterCommandSchema.nullable().optional(),
    }),
    op('set_lane_automation', {
        laneId: id,
        automation: laneAutomationCommandSchema.nullable(),
    }),
    op('set_total_bars', {
        totalBars: z.number().int().min(4).max(256),
    }),
    ...otherEdits,
]);

/** All bar arguments are zero-based integers. Clip/loop end is exclusive. */
export type ArrangementCommand = z.infer<typeof commandSchema>;
type ArrangementError = {
    code: 'invalid_input' | 'not_found' | 'id_conflict' | 'out_of_timeline' | 'clip_overlap' | 'invalid_source';
    message: string;
    diagnostics?: StudioDraftDiagnostic[];
};
type ArrangementResult =
    | { type: 'arrangement'; snapshot: ArrangementState }
    | { type: 'clip'; laneId: string; clip: Clip }
    | { type: 'lane'; laneId: string }
    | { type: 'marker'; markerId: string }
    | { type: 'deleted'; id: string }
    | { type: 'loop'; startBar: number; endBar: number; enabled: boolean };
export type ArrangementCommandReply =
    | { ok: true; arrangement: ArrangementState; changed: boolean; result: ArrangementResult }
    | { ok: false; arrangement: ArrangementState; changed: false; error: ArrangementError };

export function readArrangement(arrangement: ArrangementState): ArrangementState {
    return structuredClone(arrangement);
}

function replaceLaneClips(arrangement: ArrangementState, replacements: ReadonlyMap<string, Clip[]>): ArrangementState {
    return {
        ...arrangement,
        groups: arrangement.groups.map((group) => {
            if (!group.lanes.some((lane) => replacements.has(lane.id))) return group;
            return {
                ...group,
                lanes: group.lanes.map((lane) => {
                    const clips = replacements.get(lane.id);
                    return clips ? { ...lane, clips } : lane;
                }),
            };
        }),
    };
}

function validatePlacement(totalBars: number, lane: Lane, clip: Clip, ignoresSource: boolean): ArrangementError | null {
    if (clip.startBar < 0 || clip.lengthBars < 1 || clip.startBar >= totalBars || clip.lengthBars > totalBars - clip.startBar) {
        return { code: 'out_of_timeline', message: 'The clip must fit entirely inside the arrangement.' };
    }
    if (lane.clips.some((other) => (other.id !== clip.id || !ignoresSource) &&
        clip.startBar < other.startBar + other.lengthBars && other.startBar < clip.startBar + clip.lengthBars
    )) {
        return { code: 'clip_overlap', message: 'Choose space without another clip on this lane.' };
    }
    return null;
}

function sortedClips(clips: Clip[]) {
    return clips.sort((a, b) => a.startBar - b.startBar);
}

const defaultPatterns: Record<Lane['type'], string> = {
    drums: 'stack(note(m("c2*4")).s("square").decay(0.1).lpf(200), note(m("~ c3 ~ c3")).s("square").hpf(500).decay(0.08), note(m("c5*8")).s("pink").hpf(6000).decay(0.02).gain(0.4))',
    bass: 'note(m("c2 ~ g1 ~")).s("triangle").decay(0.15).sustain(0.2)',
    melody: 'note(m("c4 e4 g4 b4")).s("sawtooth").decay(0.2).slow(2)',
    voice: 'note(m("c4 ~ e4 ~")).s("sawtooth").vowel("a").decay(0.25).slow(2)',
    fx: 'note(m("<c5 g5> ~")).s("sine").room(0.6).slow(4)',
    audio: 'silence',
    synth: 'note(m("c4")).s("sine").decay(0.2)',
};

/**
 * Validate input and update an immutable arrangement. No audio, file, network
 * or transport side effects. The caller manages revision and authorization.
 */
export function dispatchArrangementCommand(arrangement: ArrangementState, raw: unknown): ArrangementCommandReply {
    function fail(error: ArrangementError): ArrangementCommandReply {
        return { ok: false, changed: false, arrangement, error };
    }
    function succeed(next: ArrangementState, result: ArrangementResult): ArrangementCommandReply {
        return { ok: true, changed: next !== arrangement, arrangement: next, result };
    }
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) {
        return fail({
            code: 'invalid_input',
            message: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'command'}: ${issue.message}`).join('; '),
        });
    }
    const command = parsed.data;
    if (command.type === 'read') return succeed(arrangement, { type: 'arrangement', snapshot: readArrangement(arrangement) });
    if (command.type === 'set_total_bars') {
        const minRequired = Math.max(
            4,
            arrangement.loopEnd,
            ...flattenLanes(arrangement).flatMap(l => l.clips.map(c => c.startBar + c.lengthBars)),
        );
        if (command.totalBars < minRequired) {
            return fail({ code: 'out_of_timeline', message: `Timeline cannot be shorter than ${minRequired} bars while clips or loop extend that far.` });
        }
        return succeed(
            command.totalBars === arrangement.totalBars ? arrangement : { ...arrangement, totalBars: command.totalBars },
            { type: 'arrangement', snapshot: { ...arrangement, totalBars: command.totalBars } },
        );
    }
    if (command.type === 'set_loop') {
        const { startBar, endBar, enabled } = command;
        if (startBar >= endBar || endBar > arrangement.totalBars) {
            return fail({ code: 'out_of_timeline', message: 'Choose a loop start before its end, both inside the arrangement.' });
        }
        const same = arrangement.loopStart === startBar && arrangement.loopEnd === endBar && arrangement.loopEnabled === enabled;
        return succeed(same ? arrangement : { ...arrangement, loopStart: startBar, loopEnd: endBar, loopEnabled: enabled },
            { type: 'loop', startBar, endBar, enabled });
    }

    if (command.type === 'add_marker' || command.type === 'update_marker' || command.type === 'delete_marker') {
        const { markerId } = command;
        const marker = arrangement.markers.find(({ id }) => id === markerId);
        if (command.type === 'delete_marker') {
            if (!marker) return fail({ code: 'not_found', message: 'The timeline marker no longer exists.' });
            return succeed({ ...arrangement, markers: arrangement.markers.filter(({ id }) => id !== markerId) }, { type: 'deleted', id: markerId });
        }
        if (command.bar !== undefined && command.bar > arrangement.totalBars) {
            return fail({ code: 'out_of_timeline', message: 'Choose a marker position on the timeline.' });
        }
        if (command.type === 'add_marker') {
            if (marker) return fail({ code: 'id_conflict', message: 'That marker ID is already in use.' });
            const next = { id: markerId, name: command.name, bar: command.bar, color: command.color ?? '#eab308' };
            const markers = [...arrangement.markers, next].sort((a, b) => a.bar - b.bar);
            return succeed({ ...arrangement, markers }, { type: 'marker', markerId });
        }
        if (!marker) return fail({ code: 'not_found', message: 'The timeline marker no longer exists.' });
        const next = { ...marker, name: command.name ?? marker.name, bar: command.bar ?? marker.bar, color: command.color ?? marker.color };
        if (next.name === marker.name && next.bar === marker.bar && next.color === marker.color) {
            return succeed(arrangement, { type: 'marker', markerId });
        }
        const markers = arrangement.markers.map((item) => item === marker ? next : item).sort((a, b) => a.bar - b.bar);
        return succeed({ ...arrangement, markers }, { type: 'marker', markerId });
    }

    const lanes = flattenLanes(arrangement);
    const lookupLane = (laneId: string) => lanes.find((lane) => lane.id === laneId);
    const lookupSource = (clipId: string) => lanes.find(({ clips }) => clips.some((clip) => clip.id === clipId));
    const saveClip = (replacements: ReadonlyMap<string, Clip[]>, laneId: string, clip: Clip) =>
        succeed(replaceLaneClips(arrangement, replacements), { type: 'clip', laneId, clip: { ...clip } });

    if (command.type === 'add_lane' || command.type === 'reorder_lane') {
        const anchorId = command.beforeLaneId;
        const ownGroup = arrangement.groups.find(g => g.lanes.some(l => l.id === command.laneId));
        const anchorGroup = anchorId === undefined ? (command.type === 'add_lane' ? arrangement.groups[0] : ownGroup)
            : arrangement.groups.find(g => g.lanes.some(l => l.id === anchorId));
        if (anchorId !== undefined && !anchorGroup) return fail({ code: 'not_found', message: 'The lane to insert before no longer exists.' });
        const old = lookupLane(command.laneId);
        let lane: Lane;
        if (command.type === 'add_lane') {
            if (old) return fail({ code: 'id_conflict', message: 'That lane ID is already in use.' });
            if (lanes.length >= 64) return fail({ code: 'invalid_input', message: 'An arrangement can have at most 64 lanes.' });
            lane = { ...getArrangementLanePreset(command.laneType), id: command.laneId, name: command.name, clips: [] };
        } else {
            if (!old) return fail({ code: 'not_found', message: 'The lane to move no longer exists.' });
            if (anchorId === old.id) return fail({ code: 'invalid_input', message: 'Choose another lane as the destination.' });
            if (anchorGroup && (anchorId === undefined ? anchorGroup.lanes.at(-1) : anchorGroup.lanes[anchorGroup.lanes.findIndex(l => l.id === anchorId) - 1]) === old) {
                return succeed(arrangement, { type: 'lane', laneId: old.id });
            }
            lane = old;
        }
        const groups = arrangement.groups.map(g => {
            if (g !== anchorGroup && (!old || !g.lanes.includes(old))) return g;
            const groupLanes = g.lanes.filter(l => l !== old);
            if (g === anchorGroup) groupLanes.splice(anchorId === undefined ? groupLanes.length : groupLanes.findIndex(l => l.id === anchorId), 0, lane);
            return { ...g, lanes: groupLanes };
        });
        // Match the workstation's empty-timeline behavior on the first lane.
        if (!groups.length) groups.push({ id: 'group-main', name: 'Session', collapsed: false, color: '#4f7d42', muted: false, solo: false, volume: 1, lanes: [lane] });
        return succeed({ ...arrangement, groups }, { type: 'lane', laneId: lane.id });
    }

    if (command.type === 'set_lane_fx') {
        const lane = lookupLane(command.laneId);
        if (!lane) return fail({ code: 'not_found', message: 'The lane no longer exists.' });
        const nextFx = { ...lane.fx };
        if (command.reverb !== undefined) nextFx.reverb = command.reverb;
        if (command.delay !== undefined) nextFx.delay = command.delay;
        if (command.filter !== undefined) {
            if (command.filter === null) delete nextFx.filter;
            else nextFx.filter = command.filter;
        }
        const cleanedFx = Object.keys(nextFx).length > 0 ? nextFx : undefined;
        const nextTrim = command.trimDb !== undefined ? command.trimDb : lane.trimDb;
        const nextLane: Lane = { ...lane, trimDb: nextTrim, fx: cleanedFx };
        return succeed(updateLaneInArrangement(arrangement, lane.id, () => nextLane), { type: 'lane', laneId: lane.id });
    }

    if (command.type === 'set_lane_automation') {
        const lane = lookupLane(command.laneId);
        if (!lane) return fail({ code: 'not_found', message: 'The lane no longer exists.' });
        const automation = command.automation
            ? {
                ...command.automation,
                points: [...command.automation.points]
                    .map(p => ({ ...p, bar: Math.min(arrangement.totalBars, Math.max(0, p.bar)) }))
                    .sort((a, b) => a.bar - b.bar),
            }
            : undefined;
        const nextLane: Lane = { ...lane, automation };
        return succeed(updateLaneInArrangement(arrangement, lane.id, () => nextLane), { type: 'lane', laneId: lane.id });
    }

    if (command.type === 'set_lane_filter') {
        const lane = lookupLane(command.laneId);
        if (!lane) return fail({ code: 'not_found', message: 'The lane no longer exists.' });
        const prevFilter = lane.fx?.filter ?? null;
        const nextFilter = command.filter;
        const same = prevFilter === nextFilter || Boolean(
            prevFilter && nextFilter &&
            prevFilter.type === nextFilter.type &&
            prevFilter.cutoff === nextFilter.cutoff &&
            prevFilter.q === nextFilter.q
        );
        if (same) return succeed(arrangement, { type: 'lane', laneId: lane.id });
        const nextFx = { ...lane.fx };
        if (nextFilter) nextFx.filter = nextFilter;
        else delete nextFx.filter;
        const nextLane: Lane = { ...lane, fx: Object.keys(nextFx).length > 0 ? nextFx : undefined };
        return succeed(updateLaneInArrangement(arrangement, lane.id, () => nextLane), { type: 'lane', laneId: lane.id });
    }

    if (command.type === 'edit_lane') {
        const { laneId, name, volume, pan, muted, solo } = command;
        const lane = lookupLane(laneId);
        if (!lane) return fail({ code: 'not_found', message: 'The lane no longer exists.' });
        const next = { ...lane, name: name ?? lane.name, volume: volume ?? lane.volume, pan: pan ?? lane.pan,
            muted: muted ?? lane.muted, solo: solo ?? lane.solo };
        const changed = (['name', 'volume', 'pan', 'muted', 'solo'] as const).some(k => next[k] !== lane[k]);
        return succeed(changed ? updateLaneInArrangement(arrangement, laneId, () => next) : arrangement, { type: 'lane', laneId });
    }

    if (command.type === 'add_clip') {
        const lane = lookupLane(command.laneId);
        if (!lane) return fail({ code: 'not_found', message: 'The destination lane no longer exists.' });
        if (lookupSource(command.clipId)) return fail({ code: 'id_conflict', message: 'That clip ID is already in use.' });
        const validation = command.source === undefined ? { ok: true as const, code: defaultPatterns[lane.type] } : validateStrudelDraft(command.source);
        if (!validation.ok) return fail({
            code: 'invalid_source',
            message: 'Enter a supported Strudel pattern for the clip.',
            diagnostics: validation.diagnostics,
        });
        const clip: Clip = {
            id: command.clipId, name: command.name, pattern: validation.code, startBar: command.startBar,
            lengthBars: command.lengthBars, color: lane.color, muted: false, gain: 1, phaseInverted: false,
        };
        const placementError = validatePlacement(arrangement.totalBars, lane, clip, false);
        if (placementError) return fail(placementError);
        return saveClip(new Map([[lane.id, sortedClips([...lane.clips, clip])]]), lane.id, clip);
    }

    const lane = lookupSource(command.clipId);
    const source = lane?.clips.find(({ id }) => id === command.clipId);
    if (!lane || !source) return fail({ code: 'not_found', message: 'The clip no longer exists in this arrangement.' });
    if (command.type === 'update_clip_source') {
        const checked = validateStrudelDraft(command.source);
        if (!checked.ok) {
            return fail({
                code: 'invalid_source',
                message: 'Enter a supported Strudel pattern for the clip.',
                diagnostics: checked.diagnostics,
            });
        }
        const nextName = command.name ?? source.name;
        const nextGain = command.gain ?? source.gain ?? 1;
        if (checked.code === source.pattern && nextName === source.name && nextGain === (source.gain ?? 1)) {
            return succeed(arrangement, { type: 'clip', laneId: lane.id, clip: { ...source } });
        }
        const clip: Clip = { ...source, pattern: checked.code, name: nextName, gain: nextGain };
        return saveClip(new Map([[lane.id, lane.clips.map(c => c === source ? clip : c)]]), lane.id, clip);
    }
    if (command.type === 'transform_clip_source') {
        const before = validateStrudelDraft(source.pattern);
        if (!before.ok) return fail({ code: 'invalid_source', message: 'This clip is outside the supported Studio pattern subset.', diagnostics: before.diagnostics });
        const after = validateStrudelDraft(before.code + (command.operation === 'half_time' ? '.slow(2)' : '.fast(2)'));
        if (!after.ok) return fail({ code: 'invalid_source', message: 'The transformed clip exceeds Studio pattern limits.', diagnostics: after.diagnostics });
        const clip = { ...source, pattern: after.code };
        return saveClip(new Map([[lane.id, lane.clips.map(c => c === source ? clip : c)]]), lane.id, clip);
    }
    if (command.type === 'delete_clip') {
        return succeed(replaceLaneClips(arrangement, new Map([[lane.id, lane.clips.filter((clip) => clip !== source)]])),
            { type: 'deleted', id: command.clipId });
    }
    if (command.type === 'set_clip_gain') {
        if ((source.gain ?? 1) === command.gain) return succeed(arrangement, { type: 'clip', laneId: lane.id, clip: { ...source } });
        const clip = { ...source, gain: command.gain };
        return saveClip(new Map([[lane.id, lane.clips.map((other) => other === source ? clip : other)]]), lane.id, clip);
    }
    if (command.type === 'split_clip') {
        if (lookupSource(command.rightClipId)) return fail({ code: 'id_conflict', message: 'That split clip ID is already in use.' });
        const clipEnd = source.startBar + source.lengthBars;
        if (command.splitBar <= source.startBar || command.splitBar >= clipEnd) {
            return fail({ code: 'out_of_timeline', message: 'Choose a split bar strictly inside the clip.' });
        }
        const leftLen = command.splitBar - source.startBar;
        const rightLen = clipEnd - command.splitBar;
        const leftClip: Clip = { ...source, lengthBars: leftLen };
        const rightClip: Clip = {
            ...source,
            id: command.rightClipId,
            name: `${source.name.slice(0, 114)} B`,
            startBar: command.splitBar,
            lengthBars: rightLen,
            trimStartBars: (source.trimStartBars ?? 0) + leftLen,
            ...(source.audioDurationSeconds ? { sourceOffsetSeconds: (source.sourceOffsetSeconds ?? 0)
                + leftLen * 60 * arrangement.timeSignature.beats * 4 / (arrangement.timeSignature.noteValue * arrangement.bpm) } : {}),
        };
        const updated = sortedClips(lane.clips.flatMap((other) => other === source ? [leftClip, rightClip] : [other]));
        return saveClip(new Map([[lane.id, updated]]), lane.id, rightClip);
    }
    if (command.type === 'set_clip_mute') {
        if (source.muted === command.muted) return succeed(arrangement, { type: 'clip', laneId: lane.id, clip: { ...source } });
        const clip = { ...source, muted: command.muted };
        return saveClip(new Map([[lane.id, lane.clips.map((other) => other === source ? clip : other)]]), lane.id, clip);
    }

    const targetLane = 'laneId' in command && command.laneId !== undefined ? lookupLane(command.laneId) : lane;
    if (!targetLane) return fail({ code: 'not_found', message: 'The destination lane no longer exists.' });
    if (command.type === 'duplicate_clip' && lookupSource(command.newClipId)) {
        return fail({ code: 'id_conflict', message: 'The duplicate clip ID is already in use.' });
    }
    const clip: Clip = {
        ...source,
        startBar: command.startBar ?? (command.type === 'duplicate_clip' && targetLane === lane ? source.startBar + source.lengthBars : source.startBar),
        lengthBars: command.type === 'resize_clip' ? command.lengthBars : source.lengthBars,
        ...(source.audioDurationSeconds && command.type === 'resize_clip' && command.startBar !== undefined ? {
            sourceOffsetSeconds: Math.max(0, (source.sourceOffsetSeconds ?? 0) + (command.startBar - source.startBar)
                * 60 * arrangement.timeSignature.beats * 4 / (arrangement.timeSignature.noteValue * arrangement.bpm)),
        } : {}),
        ...(command.type === 'duplicate_clip' ? { id: command.newClipId, name: `${source.name.slice(0, 115)} copy` } : {}),
    };
    if (command.type !== 'duplicate_clip' && targetLane === lane
        && clip.startBar === source.startBar && clip.lengthBars === source.lengthBars
    ) return succeed(arrangement, { type: 'clip', laneId: lane.id, clip: { ...source } });
    const placementError = validatePlacement(arrangement.totalBars, targetLane, clip, command.type !== 'duplicate_clip');
    if (placementError) return fail(placementError);
    if (command.type === 'duplicate_clip') {
        return saveClip(new Map([[targetLane.id, sortedClips([...targetLane.clips, clip])]]), targetLane.id, clip);
    }
    const remaining = lane.clips.filter((other) => other !== source);
    const replacements = new Map([[lane.id, remaining]]);
    replacements.set(targetLane.id, sortedClips([...(targetLane === lane ? remaining : targetLane.clips), clip]));
    return saveClip(replacements, targetLane.id, clip);
}

import type { StudioChatMessage } from './StudioChatDock';

/** Pure contracts shared by the WorkBuddy presentation components and their integrators. No React or DOM dependencies. */

export type HomeRequestState = 'empty' | 'generating' | 'ready' | 'error';

/** Shape used by Codex's Home presentation: `HomeTake = HomeMusicResult & { prompt: string }`. */
export type HomeMusicResult = {
    /** Stable id for the selected result. Codex uses it to identify the source. */
    id?: string;
    prompt?: string;
    /** Short human label shown above the result. */
    label?: string;
    /** Human-readable assistant response (`thought` from `/api/agent`). */
    thought?: string;
    /** Display alias for `thought`; either field is accepted. */
    body?: string;
    /** Exact Strudel source handed to the editor. Never trimmed or reformatted here. */
    source: string;
    bpm?: number;
    /** Short notice shown next to the result, e.g. a built-in generator fallback. */
    notice?: string;
    /** Optional audio preparation owned by Codex's presentation layer. */
    prepareAudio?: () => Promise<void> | void;
};

export type HomeResult = HomeMusicResult;

export const HOME_EXAMPLE_PROMPT = 'Make a dusty 90 BPM beat';
export const HOME_BUILTIN_NOTICE = 'Made with the built-in generator.';

export const HOME_SAMPLE_MESSAGES: StudioChatMessage[] = [
    { role: 'user', label: 'You', body: HOME_EXAMPLE_PROMPT },
    { role: 'assistant', label: 'StrudelAI', body: 'Dusty drums and a muted Rhodes bass at 90 BPM.' },
];

/** Multiline fixture: blank line, comment, and trailing spaces before the first newline. */
export const HOME_SOURCE_FIXTURE = 's("bd sd")   \n// keep this comment\n\nnote("c2 ~ eb2")';

export const HOME_SAMPLE_RESULT: HomeResult = {
    id: 'sample-dusty-90',
    label: 'Dusty boom-bap · 90 BPM',
    body: 'Dusty drums, a muted Rhodes bass and a soft vinyl tail at 90 BPM.',
    bpm: 90,
    notice: HOME_BUILTIN_NOTICE,
    source: 'stack(\n  // drums\n  s("bd ~ sd ~").gain(0.8),\n\n  s("hh*8").gain(0.16),\n  note("c2 ~ eb2 g1").s("triangle").lpf(700)\n)',
};

export function homeRequestState(input: { busy?: boolean; error?: string | null; result?: HomeResult | null }): HomeRequestState {
    if (input.busy) return 'generating';
    if (typeof input.error === 'string' && input.error.trim()) return 'error';
    return input.result ? 'ready' : 'empty';
}

/** Branch labels follow the existing Garden ring: index 0 at the top, then clockwise. */
export const GARDEN_BRANCH_LABELS: readonly string[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const GARDEN_BRANCH_COUNT = GARDEN_BRANCH_LABELS.length;
/** Same 200-unit geometry as the existing Garden BranchMap: inner ring 27, travel 40. */
export const GARDEN_INNER_RATIO = 27 / 200;
export const GARDEN_TRAVEL_RATIO = 40 / 200;

export function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}

export function branchFromPoint(dx: number, dy: number, branchCount = GARDEN_BRANCH_COUNT): number {
    const step = (Math.PI * 2) / branchCount;
    const index = Math.round((Math.atan2(dy, dx) + Math.PI / 2) / step);
    return ((index % branchCount) + branchCount) % branchCount;
}

export function branchAngle(branch: number, branchCount = GARDEN_BRANCH_COUNT): number {
    return (branch * Math.PI * 2) / branchCount - Math.PI / 2;
}

/** Project a pointer onto the selected branch axis and normalise to 0–1. */
export function radiusFromPoint(dx: number, dy: number, branch: number, diameter: number, branchCount = GARDEN_BRANCH_COUNT): number {
    const angle = branchAngle(branch, branchCount);
    const along = dx * Math.cos(angle) + dy * Math.sin(angle);
    return Math.round(clamp01((along - GARDEN_INNER_RATIO * diameter) / (GARDEN_TRAVEL_RATIO * diameter)) * 100) / 100;
}

/** Fine movement changes growth by a quarter of the normal amount over the same distance. */
export function radiusDeltaFromPixels(pixels: number, diameter: number, fine: boolean): number {
    const normal = pixels / (GARDEN_TRAVEL_RATIO * diameter);
    return clamp01(Math.round(normal * (fine ? 0.25 : 1) * 1000) / 1000);
}

export type GardenGestureType = 'start' | 'move' | 'end' | 'cancel';
export type GardenPointerType = 'mouse' | 'touch' | 'pen' | 'keyboard';

export type GardenGesture = {
    type: GardenGestureType;
    /** Selected branch, 0–11. */
    branch: number;
    /** Growth on that branch, 0–1. */
    radius: number;
    fine: boolean;
    pointer: GardenPointerType;
};

/**
 * One start per gesture, moves only while active, and exactly one terminal
 * event: end or cancel. Shared by the emitter and the React control.
 */
export function gestureTransition(active: boolean, gesture: GardenGesture): { active: boolean; emit: boolean } {
    switch (gesture.type) {
        case 'start': return active ? { active: true, emit: false } : { active: true, emit: true };
        case 'move': return { active, emit: active };
        case 'end':
        case 'cancel': return active ? { active: false, emit: true } : { active: false, emit: false };
    }
}

/* ------------------------------------------------------------------ *
 * Botanical Grow geometry (WorkBuddy task 04).
 *
 * One 200-unit frame holds the whole instrument: a recessed bulb, an inner
 * disc where the plant lives, and a band of twelve adjoining pitch sectors
 * around it. Everything here is pure, deterministic and free of React so the
 * integrator can assert the same numbers the component draws.
 * ------------------------------------------------------------------ */

export const GARDEN_VIEW = 200;
export const GARDEN_CENTER = GARDEN_VIEW / 2;
/** The whole recessed bulb, including the band under the ring. */
export const GARDEN_WELL_RATIO = 98 / 200;
/** Inner disc: the plant never crosses it, and it is the drag surface. */
export const GARDEN_PLANT_RATIO = 68 / 200;
/** How far a trunk may reach: just inside the disc, so tips stay on the floor. */
export const GARDEN_PLANT_LIMIT = 64;
export const GARDEN_RING_INNER_RATIO = 68 / 200;
export const GARDEN_RING_OUTER_RATIO = 96 / 200;
/**
 * Transparent extension of each sector: out to the bulb edge and two units
 * into the disc, so a finger always has ≥44 px radially even when the bulb is
 * clamped to its smallest (264 px) width on a laptop with the chat open.
 * The painted face still stops at the ring band.
 */
export const GARDEN_RING_HIT_INNER_RATIO = 66 / 200;
export const GARDEN_RING_HIT_RATIO = 100 / 200;
export const GARDEN_SEED_RATIO = 11 / 200;
/** Trunks leave the seed from here, so growth 0 is a sprout and not a dot. */
export const GARDEN_ROOT_RATIO = 7 / 200;
/** A zero-growth branch still clears the seed: the sprout is visible, never absent. */
export const GARDEN_SPROUT_RATIO = 17 / 200;
/** Gap between adjoining sectors, in view units. */
export const GARDEN_SEAM = 0.9;

/** mulberry32: same seed, same sequence, on every render and every machine. */
export function seededUnit(seed: number): () => number {
    let state = (seed | 0) >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

/** A stable seed per branch: branch 0 is C at the top, then clockwise. */
export function branchSeed(branch: number): number {
    return 0x9e3779b1 + Math.trunc(branch) * 2654435761;
}

export type GardenSector = { from: number; to: number };

/** Half-open angular span of one sector, with the seam already removed. */
export function sectorAngles(branch: number, count = GARDEN_BRANCH_COUNT, inner = GARDEN_RING_INNER_RATIO * GARDEN_VIEW, outer = GARDEN_RING_OUTER_RATIO * GARDEN_VIEW): GardenSector {
    const half = Math.PI / count;
    const gap = GARDEN_SEAM / Math.max(1, (inner + outer) / 2) / 2;
    const centre = branchAngle(branch, count);
    return { from: centre - half + gap, to: centre + half - gap };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function polar(radius: number, angle: number): string {
    return `${round2(GARDEN_CENTER + Math.cos(angle) * radius)} ${round2(GARDEN_CENTER + Math.sin(angle) * radius)}`;
}

/** One adjoining annular sector: a playable pitch, not a square note button. */
export function sectorPath(branch: number, count = GARDEN_BRANCH_COUNT, inner = GARDEN_RING_INNER_RATIO * GARDEN_VIEW, outer = GARDEN_RING_OUTER_RATIO * GARDEN_VIEW): string {
    const { from, to } = sectorAngles(branch, count, inner, outer);
    return [
        `M ${polar(inner, from)}`,
        `L ${polar(outer, from)}`,
        `A ${round2(outer)} ${round2(outer)} 0 0 1 ${polar(outer, to)}`,
        `L ${polar(inner, to)}`,
        `A ${round2(inner)} ${round2(inner)} 0 0 0 ${polar(inner, from)}`,
        'Z',
    ].join(' ');
}

/** Which sector a local point belongs to, or -1 when it is outside the band. */
export function ringSectorAt(dx: number, dy: number, count = GARDEN_BRANCH_COUNT): number {
    const distance = Math.hypot(dx, dy);
    if (distance < GARDEN_RING_INNER_RATIO * GARDEN_VIEW || distance > GARDEN_RING_HIT_RATIO * GARDEN_VIEW) return -1;
    return branchFromPoint(dx, dy, count);
}

/** Where the note label sits, as a percentage of the square container. */
export function sectorLabelPosition(branch: number, count = GARDEN_BRANCH_COUNT, radius = ((GARDEN_RING_INNER_RATIO + GARDEN_RING_OUTER_RATIO) / 2) * GARDEN_VIEW): { left: number; top: number } {
    const angle = branchAngle(branch, count);
    return {
        left: 50 + (Math.cos(angle) * radius) / GARDEN_VIEW * 100,
        top: 50 + (Math.sin(angle) * radius) / GARDEN_VIEW * 100,
    };
}

/**
 * Tip radius of a trunk, measured from the centre.
 *
 * The plant grows on the inner disc, which ends at `GARDEN_PLANT_RATIO`. At
 * growth 0 the branch is a short sprout that has left the seed and is still
 * drawn (the earlier start sat exactly on the root, so a zero-length trunk was
 * skipped and 0 % looked like an empty bulb). At growth 1 it reaches the rim
 * of the disc. The scale used to start from the old ring's inner ratio, which
 * compressed the whole travel into the middle of the disc and made 0 % and
 * 100 % look almost the same.
 */
export function trunkLength(growth: number): number {
    const value = clamp01(growth);
    const start = GARDEN_SPROUT_RATIO * GARDEN_VIEW;
    const end = GARDEN_PLANT_LIMIT;
    return start + (end - start) * value;
}

export type GardenStem = { d: string; depth: number; tip: { x: number; y: number } };

type Point = { x: number; y: number };

function quadPoint(a: Point, control: Point, b: Point, t: number): Point {
    const u = 1 - t;
    return {
        x: u * u * a.x + 2 * u * t * control.x + t * t * b.x,
        y: u * u * a.y + 2 * u * t * control.y + t * t * b.y,
    };
}

/** A tapered ribbon: wide at the root, narrow at the tip, bent along its length. */
function stemPath(a: Point, control: Point, b: Point, widthBase: number, widthTip: number): string {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const bend = { x: control.x - mid.x, y: control.y - mid.y };
    const left = {
        a: { x: a.x + nx * widthBase, y: a.y + ny * widthBase },
        c: { x: control.x + nx * widthBase * 0.55 + bend.x * 0.2, y: control.y + ny * widthBase * 0.55 + bend.y * 0.2 },
        b: { x: b.x + nx * widthTip, y: b.y + ny * widthTip },
    };
    const right = {
        a: { x: a.x - nx * widthBase, y: a.y - ny * widthBase },
        c: { x: control.x - nx * widthBase * 0.55 + bend.x * 0.2, y: control.y - ny * widthBase * 0.55 + bend.y * 0.2 },
        b: { x: b.x - nx * widthTip, y: b.y - ny * widthTip },
    };
    return [
        `M ${round2(left.a.x)} ${round2(left.a.y)}`,
        `Q ${round2(left.c.x)} ${round2(left.c.y)} ${round2(left.b.x)} ${round2(left.b.y)}`,
        `L ${round2(right.b.x)} ${round2(right.b.y)}`,
        `Q ${round2(right.c.x)} ${round2(right.c.y)} ${round2(right.a.x)} ${round2(right.a.y)}`,
        'Z',
    ].join(' ');
}

/**
 * The plant for one branch at one growth value. At 0 it is a single sprout; by
 * 100% it has forked twice into finer tips. Same branch and growth always
 * produce the same paths, so two captures can be compared pixel for pixel.
 * The finished geometry is scaled about the seed if any tip would reach the
 * ring, so forks can never overlap the playable sectors.
 */
export function growStems(branch: number, growth: number, count = GARDEN_BRANCH_COUNT): GardenStem[] {
    const value = clamp01(growth);
    const random = seededUnit(branchSeed(branch));
    const segments: { a: Point; control: Point; b: Point; width: number; depth: number }[] = [];
    const angle = branchAngle(branch, count);
    const root: Point = { x: GARDEN_CENTER + Math.cos(angle) * GARDEN_ROOT_RATIO * GARDEN_VIEW, y: GARDEN_CENTER + Math.sin(angle) * GARDEN_ROOT_RATIO * GARDEN_VIEW };

    const add = (a: Point, direction: number, length: number, width: number, depth: number, bendScale: number) => {
        if (length < 1.2) return;
        const b: Point = { x: a.x + Math.cos(direction) * length, y: a.y + Math.sin(direction) * length };
        const control: Point = {
            x: (a.x + b.x) / 2 - Math.sin(direction) * length * bendScale,
            y: (a.y + b.y) / 2 + Math.cos(direction) * length * bendScale,
        };
        segments.push({ a, control, b, width, depth });
        if (depth >= 2) return;
        // Forks appear progressively: nothing below 30%, the first pair by 45%,
        // and the second generation only past 62% so 0 / 50 / 100 differ clearly.
        const threshold = depth === 0 ? 0.3 : 0.62;
        if (value <= threshold) return;
        const share = Math.min(1, (value - threshold) / (1 - threshold));
        const branches = depth === 0 ? 2 : (random() > 0.45 ? 2 : 1);
        for (let index = 0; index < branches; index += 1) {
            const at = quadPoint(a, control, b, depth === 0 ? (index === 0 ? 0.58 : 0.78) : 0.55 + index * 0.28);
            const spread = (0.42 + random() * 0.34) * (index === 0 ? -1 : 1);
            const childLength = length * (0.34 + random() * 0.22) * share;
            add(at, direction + spread, childLength, Math.max(0.5, width * 0.62), depth + 1, (random() - 0.5) * 0.5);
        }
    };

    add(root, angle, trunkLength(value) - GARDEN_ROOT_RATIO * GARDEN_VIEW, 3.1, 0, (random() - 0.5) * 0.34);

    const reach = segments.reduce((furthest, segment) => Math.max(
        furthest,
        Math.hypot(segment.a.x - GARDEN_CENTER, segment.a.y - GARDEN_CENTER),
        Math.hypot(segment.b.x - GARDEN_CENTER, segment.b.y - GARDEN_CENTER),
    ), 0);
    const scale = reach > GARDEN_PLANT_LIMIT ? GARDEN_PLANT_LIMIT / reach : 1;
    const fit = (point: Point): Point => ({
        x: GARDEN_CENTER + (point.x - GARDEN_CENTER) * scale,
        y: GARDEN_CENTER + (point.y - GARDEN_CENTER) * scale,
    });

    return segments.map(segment => {
        const a = fit(segment.a);
        const control = fit(segment.control);
        const b = fit(segment.b);
        return {
            d: stemPath(a, control, b, segment.width * scale, Math.max(0.32, segment.width * 0.3) * scale),
            depth: segment.depth,
            tip: b,
        };
    });
}

/** 0–1 growth as the percentage the Grow view prints. */
export function growthPercent(growth: number): string {
    return `${Math.round(clamp01(growth) * 100)}%`;
}

/* ------------------------------------------------------------------ *
 * Comparison presentation (tasks 04 / 08 / 13).
 *
 * The facts belong to Codex (`src/lib/studio/gardenComparison.ts`) and to
 * DeepSeek's paired request. This module only maps them to the one-line state
 * the selector may show, so no owner has to invent a second state format.
 * Types are imported, never redefined: same slots, same candidate ids.
 * ------------------------------------------------------------------ */

import type { GardenCandidates, GardenSlot, GardenVariationReceipt } from '../lib/studio/gardenComparison';

export type GardenVariationId = GardenSlot;

/** Same order as `GARDEN_COMPARE_SLOTS`; a test asserts they cannot drift. */
export const GARDEN_VARIATION_IDS: readonly GardenVariationId[] = ['Original', 'A', 'B', 'C'];

/** What the selector can truthfully say. `pending` and `ready` are different facts. */
export type GardenComparisonView = 'empty' | 'pending' | 'ready' | 'stale' | 'disconnected' | 'error';

/** Bass, plant revision 7, request r1 — the specimen named in the checklist. */
export const GARDEN_COMPARISON_FIXTURE = {
    track: 'bass' as const,
    trackLabel: 'Bass',
    plantRevision: 7,
    requestId: 'r1',
    phrase: 'Two-bar bass riff · 90 BPM',
    candidates: {
        A: { id: 'grow-r1-a', timbre: { synth: 'triangle', cutoffHz: 420, resonance: 3, attack: 0.01, decay: 0.28 } },
        B: { id: 'grow-r1-b', timbre: { synth: 'triangle', cutoffHz: 860, resonance: 5.5, attack: 0.008, decay: 0.24 } },
        C: { id: 'grow-r1-c', timbre: { synth: 'sawtooth', cutoffHz: 1600, resonance: 7, attack: 0.006, decay: 0.2 } },
    } satisfies GardenCandidates,
};

/** Compact, honest caption for a slot: the actual synth and cutoff, tabular. */
export function timbreCaption(cutoffHz: number, synth: string): string {
    const hz = cutoffHz >= 1000 ? `${(cutoffHz / 1000).toFixed(1)} kHz` : `${Math.round(cutoffHz)} Hz`;
    return `${synth} · ${hz}`;
}

/** Only an acknowledged request may offer A/B/C; Original is always available. */
export function variationSelectable(view: GardenComparisonView, id: GardenVariationId): boolean {
    if (id === 'Original') return true;
    return view === 'ready' || view === 'stale';
}

export type GardenStatusCopy = { title: string; detail: string };

/**
 * One honest sentence per state. None of them imply sound: an acknowledged
 * response says which candidates exist, never that anything is playing.
 */
export function variationStatusCopy(view: GardenComparisonView): GardenStatusCopy {
    switch (view) {
        case 'pending':
            return { title: 'Growing three variations…', detail: 'The plant stays as it is until the browser confirms three candidates.' };
        case 'ready':
            return { title: 'Three variations ready', detail: 'All four use the same phrase. Applying one changes only the tone.' };
        case 'stale':
            return { title: 'Track changed. Grow again.', detail: 'The bass changed while this request was open, so these candidates no longer match it.' };
        case 'disconnected':
            return { title: 'IDE disconnected', detail: 'Reconnect to grow again. Local auditions keep working.' };
        case 'error':
            return { title: 'Grow failed', detail: 'Nothing was applied. The current sound is untouched.' };
        case 'empty':
        default:
            return { title: 'No variations yet', detail: 'Ask the paired IDE for three sounds, or play Original as it is.' };
    }
}

/**
 * The only translation between Codex's receipt and the visible state. A
 * rejected receipt is never shown as ready, and `wrong_target` is a stale
 * comparison rather than a crash.
 */
export function comparisonViewFromReceipt(receipt: GardenVariationReceipt | null): GardenComparisonView {
    if (!receipt) return 'empty';
    if (receipt.status === 'ready') return 'ready';
    switch (receipt.reason) {
        case 'stale':
        case 'wrong_target':
            return 'stale';
        case 'unavailable':
            return 'disconnected';
        case 'wrong_room':
        case 'invalid_request':
        case 'id_conflict':
        default:
            return 'error';
    }
}

export function createGestureEmitter(emit: (gesture: GardenGesture) => void) {
    let active = false;
    const send = (partial: Omit<GardenGesture, 'type'>, type: GardenGestureType) => {
        const gesture: GardenGesture = { ...partial, type };
        const next = gestureTransition(active, gesture);
        active = next.active;
        if (next.emit) emit(gesture);
    };
    return {
        get active() { return active; },
        start: (gesture: Omit<GardenGesture, 'type'>) => send(gesture, 'start'),
        move: (gesture: Omit<GardenGesture, 'type'>) => send(gesture, 'move'),
        end: (gesture: Omit<GardenGesture, 'type'>) => send(gesture, 'end'),
        cancel: (gesture: Omit<GardenGesture, 'type'>) => send(gesture, 'cancel'),
    };
}

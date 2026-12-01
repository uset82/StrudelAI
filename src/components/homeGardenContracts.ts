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

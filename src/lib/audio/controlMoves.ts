/**
 * The movements armed for one mixer control: a jump, a ramp, or a move that goes back after a while.
 * No audio code, so it can be tested alone.
 */
export type ControlMove = {
    id: string; from: number; to: number; start: number; end: number; cancelled: boolean;
    /** The second half of a move with a length: the control goes back to where it was. */
    returns?: boolean;
};
/** Two moves may touch, but not share more than this. */
export const touch = .0005;

/** Where the control stands at `now`, when it stood at `value` before its moves. */
export function levelAt(value: number, moves: readonly ControlMove[], now: number) {
    let level = value;
    for (const { from, to, start, end } of moves) {
        if (now < start) return level;
        if (now < end) return from + (to - from) * ((now - start) / (end - start));
        level = to;
    }
    return level;
}

/** Is the control between a move with a length and its return at any moment of this stretch? */
function isHeld(moves: readonly ControlMove[], start: number, end: number) {
    return moves.some(back => {
        if (!back.returns) return false;
        const move = moves.find(item => item.id === back.id && !item.returns);
        return start < back.start - touch && end > (move?.start ?? -Infinity) + touch;
    });
}

/** Add a move between `start` and `end`. With `until` the control then goes back to where it was before the move. */
export function armMove(
    value: number, moves: readonly ControlMove[],
    { id, from, to, start, end, until }: { id: string; from: number; to: number; start: number; end: number; until?: number },
    now: number,
) {
    if (until !== undefined && !(until > start && until >= end - touch)) throw Error('The fader has to arrive before it can go back. Use a longer length or a shorter ramp.');
    const waiting = moves.filter(move => now < move.end);
    const last = until ?? end;
    // Two jumps at the same moment contradict each other as well.
    const overlaps = waiting.some(move => (start < move.end - touch && last > move.start + touch) ||
        (Math.abs(move.start - start) < touch && move.end - move.start < touch && end - start < touch && !move.returns));
    if (overlaps || isHeld(waiting, start, last)) throw Error('This control already has another move armed at that time.');
    const move: ControlMove = { id, from, to, start, end, cancelled: false };
    const next = [...waiting, move];
    if (until !== undefined) {
        const home = waiting.filter(item => item.end <= start + touch).at(-1)?.to ?? levelAt(value, waiting, now);
        const back = Math.max(until, end);
        next.push({ id, from: home, to: home, start: back, end: back, cancelled: false, returns: true });
    }
    // Where one move goes back just as another begins, the new one has the last word.
    next.sort((a, b) => Math.abs(a.start - b.start) < touch ? Number(Boolean(b.returns)) - Number(Boolean(a.returns)) : a.start - b.start);
    return { move, moves: next };
}

/** Take back one move, or all of them. The control stays where it is now, unless a move with a length was holding it. */
export function takeBackMoves(value: number, moves: readonly ControlMove[], now: number, id?: string) {
    const mine = moves.filter(move => id === undefined || move.id === id);
    const back = mine.find(move => move.returns && now < move.start && !mine.some(item => item.id === move.id && !item.returns && now < item.start));
    const next = id !== undefined && back ? back.to : levelAt(value, moves, now);
    for (const move of mine) if (now < move.start) move.cancelled = true;
    return { value: next, moves: moves.filter(move => !mine.includes(move)) };
}

/** Where the armed moves will have a control at `at`, and the ramp it is in then. What is only held for a while is let go. */
export function planLevel(value: number, moves: readonly ControlMove[], at: number): { value: number; to?: number; end?: number } {
    const before = at - touch;
    const held = moves.find(back => back.returns && before < back.start && moves.some(move => move.id === back.id && !move.returns && move.start <= before));
    if (held) return { value: held.to };
    const ramp = moves.find(move => move.start <= before && at + touch < move.end);
    return { value: levelAt(value, moves, ramp ? at : before), ...(ramp ? { to: ramp.to, end: ramp.end } : {}) };
}

/** Where everything that has begun will end, so a control is never stranded halfway. Nothing has begun: undefined. */
export function settledLevel(moves: readonly ControlMove[], now: number): number | undefined {
    let level: number | undefined;
    for (const move of moves) {
        const held = move.returns && !moves.some(item => item.id === move.id && !item.returns && now < item.start);
        if (now >= move.start || held) level = move.to;
        else move.cancelled = true;
    }
    return level;
}

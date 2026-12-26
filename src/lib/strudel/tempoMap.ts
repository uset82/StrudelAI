import { barBeats } from './meter';

/** From `cycle` on the tempo goes to `bpm`: at once, or in a straight line over `bars`. */
export type TempoStep = { cycle: number; bpm: number; bars?: number };

export const bpmToCps = (bpm: number) => bpm / 60 / barBeats();
export const cpsToBpm = (cps: number) => cps * 60 * barBeats();

/** One stretch of the map: it starts at `cycle`, which sounds at `time`, with `cps`, which changes by `slope` per cycle. */
type Stretch = { cycle: number; time: number; cps: number; slope: number };

/**
 * When every cycle sounds, while the tempo jumps and glides. Without audio code, so it can be tested alone.
 * One cycle is one bar, and bars keep their number: a change of tempo only makes them shorter or longer.
 */
export class TempoMap {
    private constructor(private stretches: readonly Stretch[]) {}

    static steady(cycle: number, time: number, cps: number) {
        return new TempoMap([{ cycle, time, cps, slope: 0 }]);
    }

    private stretchAt(at: number, key: 'cycle' | 'time') {
        let found = this.stretches[0];
        for (const stretch of this.stretches) if (stretch[key] <= at) found = stretch;
        return found;
    }

    cpsAt(cycle: number) {
        const { cycle: start, cps, slope } = this.stretchAt(cycle, 'cycle');
        // Before the first stretch there was no change yet.
        return cycle < start ? cps : cps + slope * (cycle - start);
    }

    timeAt(cycle: number) {
        const { cycle: start, time, cps, slope } = this.stretchAt(cycle, 'cycle'), cycles = cycle - start;
        return time + (slope && cycles > 0 ? Math.log1p(slope * cycles / cps) / slope : cycles / cps);
    }

    cycleAt(time: number) {
        const { cycle, time: start, cps, slope } = this.stretchAt(time, 'time'), seconds = time - start;
        return cycle + (slope && seconds > 0 ? cps * Math.expm1(slope * seconds) / slope : seconds * cps);
    }

    /** The same music, heard `seconds` later. */
    later(seconds: number) {
        return new TempoMap(this.stretches.map(stretch => ({ ...stretch, time: stretch.time + seconds })));
    }

    /** The same past, and these changes from `after` on. A glide that has begun goes on, unless it isn't in the list any more. */
    plan(after: number, steps: readonly TempoStep[]) {
        const sorted = [...steps].sort((a, b) => a.cycle - b.cycle);
        const next = this.stretches.filter(({ cycle }) => cycle < after);
        const add = (cycle: number, change: (cps: number) => Partial<Stretch>) => {
            const last = next[next.length - 1], map = new TempoMap([last]), cps = map.cpsAt(cycle);
            const stretch = { cycle, time: map.timeAt(cycle), cps, slope: 0, ...change(cps) };
            if (last.cycle === cycle) next[next.length - 1] = stretch;
            else next.push(stretch);
        };
        next.push({ cycle: after, time: this.timeAt(after), cps: this.cpsAt(after), slope: 0 });
        sorted.forEach(({ cycle, bpm, bars = 0 }, i) => {
            const until = sorted[i + 1]?.cycle ?? Infinity, goal = bpmToCps(bpm), end = cycle + bars, from = Math.max(cycle, after);
            if (Math.min(end, until) <= after && cycle < after) return;
            if (!bars) return add(cycle, () => ({ cps: goal }));
            add(from, cps => ({ slope: (goal - cps) / (end - from) }));
            // The goal is reached exactly, whatever the rounding was on the way.
            if (end < until) add(end, () => ({ cps: goal }));
        });
        return new TempoMap(next);
    }

    /** The tempo at `from` and at every moment after it where it changes. During a glide there is one moment per bar, and `glides` leads there in a line. */
    points(from: number) {
        const points = [{ time: from, cps: this.cpsAt(this.cycleAt(from)), glides: false }];
        this.stretches.forEach(({ cycle, time, cps, slope }, i) => {
            const end = this.stretches[i + 1]?.cycle;
            if (time > from) points.push({ time, cps, glides: false });
            if (!slope || end === undefined) return;
            for (let at = cycle; at < end;) {
                at = Math.min(at + 1, end);
                const seconds = time + Math.log1p(slope * (at - cycle) / cps) / slope;
                if (seconds > from) points.push({ time: seconds, cps: cps + slope * (at - cycle), glides: true });
            }
        });
        return points;
    }
}

/** Where the music is on the audio clock. Without a map every bar lasts `secondsPerBar`. */
export type MusicClock = { cycle: number; audioTime: number; secondsPerBar: number; map?: TempoMap };
/** The audio time at which a cycle is heard. */
export const timeOf = ({ map, audioTime, cycle, secondsPerBar }: MusicClock, at: number) =>
    map ? map.timeAt(at) : audioTime + (at - cycle) * secondsPerBar;
/** The cycle that is heard at an audio time. */
export const cycleOf = ({ map, audioTime, cycle, secondsPerBar }: MusicClock, at: number) =>
    map ? map.cycleAt(at) : cycle + (at - audioTime) / secondsPerBar;
/** How long this many cycles last from an audio time on. None last exactly 0: there and back, rounding would leave a trace. */
export const lengthOf = (clock: MusicClock, cycles: number, from: number) => cycles ? timeOf(clock, cycleOf(clock, from) + cycles) - from : 0;

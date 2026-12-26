import * as core from '@strudel/core';

type Signal = { early(cycles: number): unknown };
const strudel = core as unknown as Record<string, Signal>;

/**
 * Saws, triangles and squares that keep to their range at any time.
 *
 * They repeat every cycle, but before time zero Strudel's own go on past their range: isaw.range(0, 1) reaches 2 there, and
 * .late(1) or .ribbon(-1, 2) play from there. Begun many cycles earlier, they are the same and stay between 0 and 1.
 */
export const rampSignals: Readonly<Record<string, unknown>> = Object.fromEntries(['saw', 'isaw', 'tri', 'itri', 'square']
    .flatMap(name => [name, `${name}2`]).map(name => [name, strudel[name].early(1024)]));

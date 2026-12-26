const ratios = (text: string) => text.split(' ').map(ratio => { const [over, under = 1] = ratio.split('/').map(Number); return 1200 * Math.log2(over / under); });
const equal = (parts: number, steps = Array.from({ length: parts }, (_, i) => i)) => steps.map(step => 1200 * step / parts);

/**
 * Scales with a tuning of their own, which a piano can't play: the cents of each step above the root.
 *
 * Maqamat are written the way the Cairo congress of 1932 agreed on, in quarter tones. Players place some steps a little
 * higher or lower, depending on the region. Ragas and pure scales are ratios between frequencies. Every gamelan is
 * tuned by its maker: slendro is modelled as five equal steps, pelog as seven of nine equal steps.
 */
export const TUNINGS: Readonly<Record<string, readonly number[]>> = {
    rast: [0, 200, 350, 500, 700, 900, 1050],
    bayati: [0, 150, 300, 500, 700, 800, 1000],
    husayni: [0, 150, 300, 500, 700, 850, 1000],
    saba: [0, 150, 300, 400, 700, 800, 1000],
    sikah: [0, 150, 350, 550, 700, 850, 1050],
    huzam: [0, 150, 350, 450, 750, 850, 1050],
    hijaz: [0, 100, 400, 500, 700, 800, 1000],
    'quarter:tones': equal(24),
    slendro: equal(5),
    selisir: equal(9, [0, 1, 2, 5, 6]),
    'gamelan:pelog': equal(9, [0, 1, 2, 4, 5, 6, 7]),
    thai: equal(7),
    yaman: ratios('1 9/8 5/4 45/32 3/2 5/3 15/8'),
    bhairav: ratios('1 16/15 5/4 4/3 3/2 8/5 15/8'),
    bhairavi: ratios('1 16/15 6/5 4/3 3/2 8/5 9/5'),
    todi: ratios('1 16/15 6/5 45/32 3/2 8/5 15/8'),
    kafi: ratios('1 9/8 6/5 4/3 3/2 5/3 9/5'),
    'pure:major': ratios('1 9/8 5/4 4/3 3/2 5/3 15/8'),
    'pure:minor': ratios('1 9/8 6/5 4/3 3/2 8/5 9/5'),
    pythagorean: ratios('1 9/8 81/64 4/3 3/2 27/16 243/128'),
};

// Browseable "tracks" (synthetic only — no external samples required).
export const TRACK_LIBRARY: Array<{ name: string; bpm: number; pattern: string }> = [
    {
        name: 'Techno Tool',
        bpm: 128,
        pattern:
            'stack(' +
            'note("c2*4").s("square").decay(0.12).lpf(140).gain(1.1),' +
            'note("~ c4 ~ c4").s("pink").hpf(1400).decay(0.04).gain(0.45),' +
            'note("c6*8").s("pink").hpf(7500).decay(0.02).gain(0.35),' +
            'note("c2 ~ c2 ~").s("sawtooth").lpf(260).decay(0.2).gain(0.55)' +
            ')',
    },
    {
        name: 'Hard Groove',
        bpm: 132,
        pattern:
            'stack(' +
            'note("c2*4").s("square").decay(0.11).lpf(150).gain(1.1),' +
            'note("~ ~ c3 ~ ~ ~ c3 ~").s("square").hpf(500).decay(0.08).gain(0.55),' +
            'note("c6*16").s("pink").hpf(9000).decay(0.01).gain(0.25),' +
            'note("c2 eb2 g2 bb2").s("sawtooth").lpf(320).decay(0.18).gain(0.5)' +
            ')',
    },
    {
        name: 'Electro Pulse',
        bpm: 124,
        pattern:
            'stack(' +
            'note("c2 ~ c2 c2").s("square").decay(0.12).lpf(140).gain(1.1),' +
            'note("~ c3 ~ c3").s("square").hpf(500).decay(0.08).gain(0.6),' +
            'note("c6*16").s("pink").hpf(8000).decay(0.01).gain(0.35),' +
            'note("c4 ~ e4 ~ g4 ~ e4 ~").s("triangle").decay(0.05).hpf(500).gain(0.28)' +
            ')',
    },
    {
        name: 'Acid Driver',
        bpm: 140,
        pattern:
            'stack(' +
            'note("c2*4").s("square").decay(0.12).lpf(140).gain(1.1),' +
            'note("c6*16").s("pink").hpf(8500).decay(0.01).gain(0.3),' +
            'note("c3 c3 g3 c4").s("sawtooth").lpf(sine.range(300, 2200).slow(2)).decay(0.12).gain(0.45).distort(0.22),' +
            'note("~ ~ c5 ~ ~ ~ c5 ~").s("pink").hpf(1800).decay(0.02).gain(0.18)' +
            ')',
    },
];

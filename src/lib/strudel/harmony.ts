import { Pattern } from '@strudel/core';
import * as tonal from '@strudel/tonal';

/** Common ways to write the chords that Strudel's dictionary knows by another symbol. */
const SPELLINGS: Record<string, string> = {
    '^': 'maj', '^7': 'maj7', '^9': 'maj9', '^13': 'maj13', '^7#11': 'maj7#11', '^7#5': 'maj7#5', '^9#11': 'maj9#11',
    '-': 'min', '-6': 'min6', '-7': 'min7', '-9': 'min9', '-11': 'min11', '-7b5': 'min7b5', '-^7': 'mM7 mmaj7 mMaj7',
    o: 'dim', o7: 'dim7', '7#5': 'aug7', '2': 'sus2', sus: 'sus4', '7sus': '7sus4', '9sus': '9sus4', '13sus': '13sus4',
};
for (const [symbol, spellings] of Object.entries(SPELLINGS)) {
    for (const spelling of spellings.split(' ')) tonal.voicingAlias(symbol, spelling, [tonal.simple, tonal.complex]);
}

/** "C4 minor pentatonic": one scale. The studio reads every string as a pattern, where spaces separate steps. */
const SPACED_SCALE = /^\s*[a-g][#b]*\d?(?:\s+[a-z][\w#-]*)+\s*$/i;
const scale = Pattern.prototype.scale;
Pattern.prototype.scale = function (this: unknown, name: unknown) {
    return scale.call(this, typeof name === 'string' && SPACED_SCALE.test(name) ? name.trim().replace(/\s+/g, ':') : name);
};

export { tonal };

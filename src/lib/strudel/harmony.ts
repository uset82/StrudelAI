import { Pattern } from '@strudel/core';
import * as tonal from '@strudel/tonal';
import { CHORD_SPELLINGS } from '../studio/strudelVocabulary';

for (const [symbol, spellings] of Object.entries(CHORD_SPELLINGS)) {
    for (const spelling of spellings.split(' ')) tonal.voicingAlias(symbol, spelling, [tonal.simple, tonal.complex]);
}

/** "C4 minor pentatonic": one scale. The studio reads every string as a pattern, where spaces separate steps. */
const SPACED_SCALE = /^\s*[a-g][#b]*\d?(?:\s+[a-z][\w#-]*)+\s*$/i;
const scale = Pattern.prototype.scale;
Pattern.prototype.scale = function (this: unknown, name: unknown) {
    return scale.call(this, typeof name === 'string' && SPACED_SCALE.test(name) ? name.trim().replace(/\s+/g, ':') : name);
};

export { tonal };

import { Pattern, reify } from '@strudel/core';

/** `.acidenv(0.8)`: a low-pass filter snaps open on each note and closes again, as on a TB-303. 1 opens it nine octaves above 100 Hz. */
Pattern.prototype.acidenv = function (amount: unknown = 0.5) {
    return this.lpf(100).lpenv(reify(amount).mul(9)).lpdecay(0.12).lpsustain(0.2);
};

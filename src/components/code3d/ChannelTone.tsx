'use client';

import type { CodeMixerStrip } from '@/lib/audio/codePlaybackMixer';
import { SLICE_NAMES, STRIP_CONTROL_NAMES, STRIP_CONTROLS, STUTTER_SLICES, type StripControl } from '@/lib/studio/stripControls';
import styles from './LiveSoundLaboratory.module.css';

export function gainToDbLabel(gain: number): string {
    if (gain <= 0.001) return '-∞dB';
    const db = 20 * Math.log10(gain);
    const formatted = `${db >= 0 ? '+' : ''}${db.toFixed(1)}`;
    return Math.abs(db) >= 10 ? `${formatted}dB` : `${formatted} dB`;
}

const inHertz = (hz: number) => hz >= 1000 ? `${(hz / 1000).toFixed(1)}k` : String(Math.round(hz));

function readout(control: StripControl, value: number) {
    if (control === 'low' || control === 'mid' || control === 'high') return value <= .001 ? 'cut' : gainToDbLabel(value);
    if (!value) return 'off';
    if (control === 'filter') return value < 0 ? `LP ${inHertz(20_000 * (80 / 20_000) ** -value)}` : `HP ${inHertz(10 * 800 ** value)}`;
    if (control === 'stutter') return `${SLICE_NAMES[value] ?? value} beat`;
    return `${Math.round(value * 100)}%`;
}

/** One channel's strip: a three-band EQ, a filter, the sends into the echo and the room, and the stutter. */
export function ChannelTone({ label, strip, enabled, onSet }: {
    label: string;
    strip: CodeMixerStrip;
    enabled: boolean;
    onSet: (control: StripControl, value: number) => void;
}) {
    return (
        <div className={styles.mixerBank} role="group" aria-label={`${label} tone`}>
            {STRIP_CONTROL_NAMES.map(control => {
                const { label: name, min, max, rest, hint } = STRIP_CONTROLS[control];
                const value = strip[control] ?? rest, isBand = rest === 1;
                return (
                    <div key={control} className={styles.strip} data-strip-control={control} title={enabled ? hint : 'Only a Code score with labelled tracks has separate stems.'}>
                        <span className={styles.stripHead}><span>{name}</span></span>
                        {control === 'stutter' ? (
                            <div className={styles.slices} role="group" aria-label={`${label} stutter`}>
                                {STUTTER_SLICES.map(slice => (
                                    <button key={slice} type="button" className={styles.msKey} data-kind="solo" disabled={!enabled}
                                        aria-pressed={value === slice} aria-label={`Repeat ${slice === 1 ? 'one beat' : `${SLICE_NAMES[slice]} beat`} of ${label}`}
                                        onClick={() => onSet(control, value === slice ? 0 : slice)}>{SLICE_NAMES[slice]}</button>
                                ))}
                            </div>
                        ) : (
                            <div className={styles.faderRow}>
                                <input type="range" className={styles.fader} id={`lab-tone-${control}`} name={`lab-tone-${control}`}
                                    min={min} max={max} step={.01} value={value} disabled={!enabled}
                                    aria-label={`${label} ${name.toLowerCase()}`} aria-valuetext={readout(control, value)}
                                    // A double click brings the control back to rest, as on other mixers.
                                    onDoubleClick={() => onSet(control, rest)}
                                    onChange={event => {
                                        const next = event.target.valueAsNumber;
                                        // A small catch in the middle, so rest is easy to find.
                                        onSet(control, min < rest && Math.abs(next - rest) < .03 ? rest : next);
                                    }}/>
                            </div>
                        )}
                        <span className={styles.dbReadout}>{enabled ? readout(control, value) : '—'}</span>
                        {control !== 'stutter' && (
                            <button type="button" className={`${styles.msKey} ${styles.wideKey}`} data-kind="mute" disabled={!enabled || (!isBand && value === rest)}
                                aria-pressed={isBand ? value === 0 : undefined} aria-label={isBand ? `Cut the ${name.toLowerCase()} of ${label}` : `Turn off the ${name.toLowerCase()} of ${label}`}
                                onClick={() => onSet(control, isBand && value !== 0 ? 0 : rest)}>{isBand ? 'Cut' : 'Off'}</button>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

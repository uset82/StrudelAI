import type { VoiceEffectSettings } from '@/lib/voice-synthesizer/types';
import styles from './VoiceProcessing.module.css';

const knobs = [
    ['correction', 'Pitch correction', 0, 1, 0.01, '%'],
    ['formant', 'Formant shift', -1, 1, 0.01, 'st'],
    ['harmony', 'Harmony level', 0, 1, 0.01, '%'],
    ['harmonyInterval', 'Harmony interval', -12, 12, 1, 'st'],
    ['denoise', 'Noise reduction', 0, 1, 0.01, '%'],
    ['eqHz', 'EQ frequency', 80, 10000, 10, 'Hz'],
    ['eqDb', 'EQ gain', -12, 12, 0.5, 'dB'],
    ['eqQ', 'EQ bandwidth Q', 0.3, 8, 0.1, ''],
    ['compression', 'Compression', 0, 1, 0.01, '%'],
    ['deEss', 'De-essing', 0, 1, 0.01, '%'],
    ['ceilingDb', 'Limiter ceiling', -12, 0, 0.1, 'dBFS'],
    ['wetDry', 'Effects mix', 0, 1, 0.01, '%'],
] as const;

export function VoiceAdvancedRack({ effects, change }: { effects: VoiceEffectSettings; change(key: keyof VoiceEffectSettings, val: number): void }) {
    return <details className={styles.advanced}><summary>Advanced processing</summary><div className={styles.controls}>
        <label>Key<select value={effects.keyRoot} onChange={e => change('keyRoot', +e.target.value)}>
            {['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'].map((note, i) => <option key={note} value={i}>{note}</option>)}
        </select></label>
        <label>Scale<select value={effects.keyMode} onChange={e => change('keyMode', +e.target.value)}>
            <option value={0}>Chromatic</option><option value={1}>Major</option><option value={2}>Minor</option>
        </select></label>
        {knobs.map(([id, label, min, max, step, unit]) => {
            const val = effects[id];
            const shown = unit === '%' ? Math.round(val * 100) : id === 'formant' ? Number((6 * val).toFixed(1)) : Number(val.toFixed(1));
            return <label key={id}><span>{label}<output>{shown} {unit}</output></span>
                <input aria-label={label} type="range" min={min} max={max} step={step} value={val} onChange={e => change(id, +e.target.value)}/>
            </label>;
        })}
    </div></details>;
}

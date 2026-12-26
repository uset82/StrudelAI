'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Dna } from 'lucide-react';
import { readStudioStemLevel } from '@/lib/audio/studioMeter';
import { readWorkstationScore } from '@/lib/audio/workstationScore';
import {
    applyOledGardenTimbreSeed,
    resolveOledGardenKey,
    rootSemitoneOfKey,
    transposeOledScoreToKey,
    tryTransposeOledScoreToKey,
} from '@/lib/audio/oledScoreEdits';
import { useWorkstationStore } from '@/store/useWorkstationStore';
import type { InstrumentType } from '@/types/sonic';
import styles from './TurntableOledScreen.module.css';

export { applyOledGardenTimbreSeed, resolveOledGardenKey, transposeOledScoreToKey, tryTransposeOledScoreToKey };

const STEMS: Array<{ id: InstrumentType; label: string; track: InstrumentType }> = [
    { id: 'drums', label: 'Drums', track: 'drums' },
    { id: 'bass', label: 'Bass', track: 'bass' },
    { id: 'melody', label: 'Melody', track: 'melody' },
    { id: 'voice', label: 'Voice', track: 'voice' },
    { id: 'fx', label: 'FX', track: 'fx' },
];

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

/** MIX: five stem strips with live scaleY meters, mutes and gain/filter readouts. */
export function OledMixView() {
    const stemMuted = useWorkstationStore(state => state.stemMuted);
    const stemSolo = useWorkstationStore(state => state.stemSolo);
    const toggleStemMute = useWorkstationStore(state => state.toggleStemMute);
    const toggleStemSolo = useWorkstationStore(state => state.toggleStemSolo);
    const stemGain = useWorkstationStore(state => state.stemGain);
    const setStemGain = useWorkstationStore(state => state.setStemGain);
    const playing = useWorkstationStore(state => state.isPlaying);
    const fills = useRef<Array<HTMLSpanElement | null>>([]);

    useEffect(() => {
        let frame = 0;
        let last = -100;
        const tick = (time: number) => {
            if (time - last < 50) { frame = requestAnimationFrame(tick); return; }
            last = time;
            fills.current.forEach((bar, index) => {
                if (!bar) return;
                const stem = STEMS[index];
                const measured = playing ? readStudioStemLevel(stem.track) : null;
                // rmsDbfs → linear, boosted so a healthy stem fills the column.
                const level = measured ? Math.min(1, 10 ** (measured.rmsDbfs / 20) * 2.4) : 0;
                bar.style.transform = `scaleY(${level.toFixed(3)})`;
            });
            if (playing) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [playing]);

    return <div className={styles.mixGrid} role="group" aria-label="Stem mixer">
        {STEMS.map((stem, index) => <div key={stem.id} className={styles.stem} data-muted={stemMuted[stem.id] || undefined} data-solo={stemSolo[stem.id] || undefined}>
            <span className={styles.stemName}>{stem.label}</span>
            <div className={styles.faderWell}>
                <input type="range" className={styles.channelFader} aria-label={`${stem.label} gain`} min={0} max={100}
                    value={Math.round(stemGain[stem.id] * 100)} onChange={event => setStemGain(stem.id, Number(event.target.value) / 100)}/>
                <span className={styles.stemMeter} aria-hidden="true"><span ref={node => { fills.current[index] = node; }} className={styles.stemFill}/></span>
            </div>
            <span className={styles.stemPills}>
                <button type="button" className={styles.stemMute} aria-pressed={stemMuted[stem.id]}
                    aria-label={`Mute ${stem.id}`} onPointerDown={stop} onClick={() => toggleStemMute(stem.id)}>Mute</button>
                <button type="button" className={styles.stemSolo} aria-pressed={stemSolo[stem.id]}
                    aria-label={`Solo ${stem.id}`} onPointerDown={stop} onClick={() => toggleStemSolo(stem.id)}>Solo</button>
            </span>
            <output className={styles.stemReadout}>{stemGain[stem.id] > 0 ? (20 * Math.log10(stemGain[stem.id])).toFixed(1) : '−∞'} dB</output>
        </div>)}
    </div>;
}

/** ARRANGE: a 16-bar overview of the live session rows, with a way into the DAW. */
export function OledArrangeView() {
    const bars = Math.min(16, useWorkstationStore(state => state.bars));
    const stemMuted = useWorkstationStore(state => state.stemMuted);
    const bpm = useWorkstationStore(state => state.bpm);
    return <div className={styles.arrange}>
        <div className={styles.arrangeHead}>
            <span><strong>Session</strong> · {bars} bars · {bpm} BPM</span>
            <a className={styles.oledLink} href="#studio=arrange" onPointerDown={stop} aria-label="Expand full Arrange DAW">
                Expand Full Arrange DAW <ArrowUpRight aria-hidden="true"/>
            </a>
        </div>
        <div className={styles.matrix} role="img" aria-label={`Session overview, ${bars} bars`}>
            {STEMS.map(stem => <div key={stem.id} className={styles.matrixRow}>
                <span className={styles.matrixLabel}>{stem.label}</span>
                {Array.from({ length: 16 }, (_, bar) =>
                    <span key={bar} className={styles.matrixCell}
                        data-on={bar < bars && !stemMuted[stem.id] ? 'true' : undefined}
                        data-beat={bar % 4 === 0 ? 'true' : undefined}/>)}
            </div>)}
        </div>
    </div>;
}

const GARDEN_NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const GARDEN_KEY_MAP: Record<(typeof GARDEN_NOTES)[number], string> = {
    C: 'C minor', 'C#': 'C# minor', D: 'D minor', Eb: 'Eb minor',
    E: 'E minor', F: 'F minor', 'F#': 'F# minor', G: 'G minor',
    Ab: 'Ab minor', A: 'A minor', Bb: 'Bb minor', B: 'B minor',
};

/** GARDEN: 2-column botanical harmonic rosette + 4 live timbre controls + seed presets. */
export function OledGardenView() {
    const knobs = useWorkstationStore(state => state.knobs);
    const setKnob = useWorkstationStore(state => state.setKnob);
    const code = useWorkstationStore(state => state.code);
    const setCode = useWorkstationStore(state => state.setCode);
    const selectedStem = useWorkstationStore(state => state.selectedStem);
    const isPlaying = useWorkstationStore(state => state.isPlaying);
    const evaluateLiveCode = useWorkstationStore(state => state.evaluateLiveCode);
    const musicalKey = useWorkstationStore(state => state.musicalKey);
    const setMusicalKey = useWorkstationStore(state => state.setMusicalKey);
    const setValidationError = useWorkstationStore(state => state.setValidationError);
    const [keyNotice, setKeyNotice] = useState<string | null>(null);
    const parsedScore = readWorkstationScore(code);
    const focusPattern = (selectedStem && selectedStem !== 'drums' ? parsedScore.tracks[selectedStem] : '') || parsedScore.tracks.melody || parsedScore.tracks.bass || code;
    const seed = /\.s\(\s*["']([^"']+)["']/.exec(focusPattern)?.[1] ?? 'subsoil';
    const activeRootSemitone = rootSemitoneOfKey(musicalKey);

    const applyTimbreSeed = (synth: string) => {
        const next = applyOledGardenTimbreSeed(code, synth, selectedStem);
        setKeyNotice(null);
        setCode(next);
        if (isPlaying) {
            void evaluateLiveCode(next);
        }
    };

    const selectRosetteNote = (note: (typeof GARDEN_NOTES)[number]) => {
        const defaultRoot = GARDEN_KEY_MAP[note].split(' ')[0];
        const nextKey = resolveOledGardenKey(defaultRoot, musicalKey, code);
        const result = tryTransposeOledScoreToKey(code, musicalKey, nextKey);
        if (!result.ok) {
            const msg = `Kept ${musicalKey}: ${result.reason}`;
            setKeyNotice(msg);
            setValidationError(msg);
            return;
        }
        setKeyNotice(null);
        setValidationError(null);
        setMusicalKey(nextKey);
        if (result.code !== code) {
            setCode(result.code);
            if (isPlaying) {
                void evaluateLiveCode(result.code);
            }
        }
    };

    return <div className={styles.garden}>
        <div className={styles.gardenRosette}>
            <svg viewBox="0 0 140 140" className={styles.gardenSvg} role="group" aria-label="Musical key selector">
                <circle cx="70" cy="70" r="62" fill="#070f0b" stroke="#294033" strokeWidth="1.5"/>
                <circle cx="70" cy="70" r="46" fill="none" stroke="#1b2c22" strokeWidth="1" strokeDasharray="2 2"/>
                {GARDEN_NOTES.map((note, idx) => {
                    const ang = -Math.PI / 2 + (idx / 12) * Math.PI * 2;
                    const reach = 18 + (knobs.filter * 22) + ((idx % 3 === 0 ? knobs.resonance : knobs.reverb) * 14);
                    const tx = 70 + Math.cos(ang) * reach;
                    const ty = 70 + Math.sin(ang) * reach;
                    const lx = 70 + Math.cos(ang) * 55;
                    const ly = 70 + Math.sin(ang) * 55;
                    const active = rootSemitoneOfKey(note) === activeRootSemitone;
                    return <g key={note} role="button" tabIndex={0} aria-label={`Transpose key to ${note}`}
                        aria-pressed={active} data-key-petal={note}
                        onClick={() => selectRosetteNote(note)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectRosetteNote(note);
                            }
                        }}
                        style={{ cursor: 'pointer' }}>
                        <path
                            d={`M 70 70 Q ${70 + Math.cos(ang + 0.22) * (reach * 0.6)} ${70 + Math.sin(ang + 0.22) * (reach * 0.6)} ${tx} ${ty}`}
                            fill="none"
                            stroke={active ? '#f5b85c' : '#6be84c'}
                            strokeWidth={active ? '2.4' : '1.5'}
                            strokeOpacity={active ? 1 : 0.78}
                        />
                        <circle cx={tx} cy={ty} r={active ? 3.2 : 2.1} fill={active ? '#ffd484' : '#8ef570'}/>
                        <text x={lx} y={ly + 2.5} textAnchor="middle" fontSize="7" fill={active ? '#f5b85c' : '#7ea088'} fontFamily="monospace">{note}</text>
                    </g>;
                })}
                <circle cx="70" cy="70" r="10" fill="#5a3d1e" stroke="#e2a850" strokeWidth="1.8"/>
                <circle cx="67" cy="67" r="3" fill="#f5c97a" fillOpacity="0.65"/>
            </svg>
        </div>

        <div className={styles.gardenControls}>
            <div className={styles.arrangeHead}>
                <span><Dna aria-hidden="true"/> <strong>{seed}</strong> · {musicalKey}</span>
                <a className={styles.oledLink} href="#studio=garden" onPointerDown={stop} aria-label="Open full 3D Sound Garden">
                    Open Full 3D Sound Garden <ArrowUpRight aria-hidden="true"/>
                </a>
            </div>
            <div className={styles.knobRow}>
                {(['filter', 'resonance', 'delay', 'reverb'] as const).map(knob =>
                    <label key={knob} className={styles.knob}>
                        <span>{knob}</span>
                        <input type="range" min={0} max={100} value={Math.round(knobs[knob] * 100)} aria-label={`Garden ${knob}`}
                            onPointerDown={stop} onChange={event => setKnob(knob, Number(event.target.value) / 100)}/>
                        <output>{Math.round(knobs[knob] * 100)}%</output>
                    </label>)}
            </div>
            <div className={styles.seedBar}>
                <span className={styles.gardenHint}>Timbre seeds:</span>
                {(['sawtooth', 'rhodes', 'triangle'] as const).map(timbre =>
                    <button key={timbre} type="button" className={styles.seedChip} onPointerDown={stop} onClick={() => applyTimbreSeed(timbre)}>
                        {timbre}
                    </button>)}
            </div>
            {keyNotice && <p className={styles.gardenNotice} role="status" data-testid="oled-garden-notice">{keyNotice}</p>}
        </div>
    </div>;
}

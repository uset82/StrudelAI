'use client';

import { useEffect, useRef } from 'react';
import { ArrowUpRight, Dna, Pause, Volume2 } from 'lucide-react';
import { readStudioStemLevel } from '@/lib/audio/studioMeter';
import { knobToFilterHz, knobToLevelGain, useWorkstationStore } from '@/store/useWorkstationStore';
import type { InstrumentType } from '@/types/sonic';
import styles from './TurntableOledScreen.module.css';

const STEMS: Array<{ id: InstrumentType; label: string; track: InstrumentType }> = [
    { id: 'drums', label: 'Drs', track: 'drums' },
    { id: 'bass', label: 'Bas', track: 'bass' },
    { id: 'melody', label: 'Mel', track: 'melody' },
    { id: 'voice', label: 'Vox', track: 'voice' },
    { id: 'fx', label: 'FX', track: 'fx' },
];

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

/** MIX: five stem strips with live scaleY meters, mutes and gain/filter readouts. */
export function OledMixView() {
    const stemMuted = useWorkstationStore(state => state.stemMuted);
    const stemSolo = useWorkstationStore(state => state.stemSolo);
    const toggleStemMute = useWorkstationStore(state => state.toggleStemMute);
    const toggleStemSolo = useWorkstationStore(state => state.toggleStemSolo);
    const knobs = useWorkstationStore(state => state.knobs);
    const fills = useRef<Array<HTMLSpanElement | null>>([]);

    useEffect(() => {
        let frame = 0;
        const tick = () => {
            fills.current.forEach((bar, index) => {
                if (!bar) return;
                const stem = STEMS[index];
                const measured = stemMuted[stem.id] ? null : readStudioStemLevel(stem.track);
                // rmsDbfs → linear, boosted so a healthy stem fills the column.
                const level = measured ? Math.min(1, 10 ** (measured.rmsDbfs / 20) * 2.4) : 0;
                bar.style.transform = `scaleY(${level.toFixed(3)})`;
            });
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [stemMuted]);

    return <div className={styles.mixGrid} role="group" aria-label="Stem mixer">
        {STEMS.map((stem, index) => <div key={stem.id} className={styles.stem} data-muted={stemMuted[stem.id] || undefined} data-solo={stemSolo[stem.id] || undefined}>
            <span className={styles.stemName}>{stem.label}</span>
            <span className={styles.stemMeter}><span ref={node => { fills.current[index] = node; }} className={styles.stemFill}/></span>
            <span className={styles.stemPills}>
                <button type="button" className={styles.stemMute} aria-pressed={stemMuted[stem.id]}
                    aria-label={`Mute ${stem.id}`} onPointerDown={stop} onClick={() => toggleStemMute(stem.id)}>
                    {stemMuted[stem.id] ? <Pause aria-hidden="true"/> : <Volume2 aria-hidden="true"/>}
                </button>
                <button type="button" className={styles.stemSolo} aria-pressed={stemSolo[stem.id]}
                    aria-label={`Solo ${stem.id}`} onPointerDown={stop} onClick={() => toggleStemSolo(stem.id)}>S</button>
            </span>
            <span className={styles.stemReadout}>{(20 * Math.log10(Math.max(0.001, knobToLevelGain(knobs.level)))).toFixed(1)} dB · {Math.round(knobToFilterHz(knobs.filter))} Hz</span>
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

/** GARDEN: seed identity plus the two timbre knobs, then the full 3D garden. */
export function OledGardenView() {
    const knobs = useWorkstationStore(state => state.knobs);
    const setKnob = useWorkstationStore(state => state.setKnob);
    const code = useWorkstationStore(state => state.code);
    const seed = /s\("([^"]+)"/.exec(code)?.[1] ?? 'subsoil';
    return <div className={styles.garden}>
        <div className={styles.arrangeHead}>
            <span><Dna aria-hidden="true"/> <strong>{seed}</strong> · harmonic seed</span>
            <a className={styles.oledLink} href="#studio=garden" onPointerDown={stop} aria-label="Open full 3D Sound Garden">
                Open Full 3D Sound Garden <ArrowUpRight aria-hidden="true"/>
            </a>
        </div>
        <div className={styles.knobRow}>
            {(['filter', 'resonance'] as const).map(knob =>
                <label key={knob} className={styles.knob}>
                    <span>{knob}</span>
                    <input type="range" min={0} max={100} value={Math.round(knobs[knob] * 100)} aria-label={`Garden ${knob}`}
                        onPointerDown={stop} onChange={event => setKnob(knob, Number(event.target.value) / 100)}/>
                    <output>{Math.round(knobs[knob] * 100)}</output>
                </label>)}
        </div>
        <p className={styles.gardenHint}>Growth, audition and Apply live in the garden workspace.</p>
    </div>;
}

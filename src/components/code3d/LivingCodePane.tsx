'use client';

import React, { useCallback, useState } from 'react';
import dynamic from 'next/dynamic';
import { Activity, AudioWaveform, BarChart3, Drum, Sparkles, Sprout, Waves } from 'lucide-react';
import type { InstrumentType } from '@/types/sonic';
import { BotanicalSpectrumCanvas, StereoOscilloscopeCanvas } from './AudioTelemetryCanvases';
import type { LivingStemId } from './LivingCodeTree3D';
import styles from './LivingCodePane.module.css';
import '@/styles/optical-key.css';

const LivingCodeTree3D = dynamic(
    () => import('./LivingCodeTree3D').then((m) => m.LivingCodeTree3D),
    { ssr: false },
);

export type LivingVisualizerMode = 'tree' | 'spectrum' | 'oscilloscope';

export interface LivingCodePaneProps {
    selectedTrack: InstrumentType;
    onSelectStem: (stem: InstrumentType) => void;
    playing: boolean;
    analyser: AnalyserNode | null;
    bpm: number;
    musicalKey: string | null;
    activePatternCount: number;
    reducedMotion?: boolean;
}

const HUD_STEMS: Array<{
    id: LivingStemId;
    label: string;
    slotClass: string;
    Icon: React.ComponentType<{ className?: string }>;
}> = [
    { id: 'drums', label: 'DRUMS', slotClass: 'hudDrums', Icon: Drum },
    { id: 'bass', label: 'BASS', slotClass: 'hudBass', Icon: AudioWaveform },
    { id: 'melody', label: 'MELODY', slotClass: 'hudMelody', Icon: Activity },
    { id: 'fx', label: 'FX', slotClass: 'hudFx', Icon: Sparkles },
];

export function LivingCodePane({
    selectedTrack,
    onSelectStem,
    playing,
    analyser,
    bpm,
    musicalKey,
    activePatternCount,
    reducedMotion = false,
}: LivingCodePaneProps) {
    const [mode, setMode] = useState<LivingVisualizerMode>('tree');
    const [levels, setLevels] = useState<Record<LivingStemId, number>>({
        drums: 0,
        bass: 0,
        melody: 0,
        fx: 0,
    });

    const handleTelemetry = useCallback((next: Record<LivingStemId, number>) => {
        setLevels((prev) => {
            if (
                Math.abs(prev.drums - next.drums) < 0.03 &&
                Math.abs(prev.bass - next.bass) < 0.03 &&
                Math.abs(prev.melody - next.melody) < 0.03 &&
                Math.abs(prev.fx - next.fx) < 0.03
            ) {
                return prev;
            }
            return next;
        });
    }, []);

    const activeStem: LivingStemId =
        selectedTrack === 'drums' || selectedTrack === 'bass' || selectedTrack === 'melody' || selectedTrack === 'fx'
            ? selectedTrack
            : 'melody';

    return (
        <section className={styles.pane} aria-label="Living Code visualizer" data-living-code-pane="true">
            <div className={styles.subTabs} role="tablist" aria-label="Visualizer mode">
                <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'tree'}
                    className={`optical-key ${mode === 'tree' ? 'optical-key--alive' : 'optical-key--secondary'} ${styles.subTab}`}
                    onClick={() => setMode('tree')}
                >
                    <Sprout aria-hidden="true" />
                    <span>Tree</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'spectrum'}
                    className={`optical-key ${mode === 'spectrum' ? 'optical-key--alive' : 'optical-key--secondary'} ${styles.subTab}`}
                    onClick={() => setMode('spectrum')}
                >
                    <BarChart3 aria-hidden="true" />
                    <span>Spectrum</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'oscilloscope'}
                    className={`optical-key ${mode === 'oscilloscope' ? 'optical-key--alive' : 'optical-key--secondary'} ${styles.subTab}`}
                    onClick={() => setMode('oscilloscope')}
                >
                    <Waves aria-hidden="true" />
                    <span>Oscilloscope</span>
                </button>
            </div>

            <div className={styles.stage}>
                {mode === 'tree' && (
                    <>
                        <div className={styles.canvasWrap}>
                            <LivingCodeTree3D
                                selectedTrack={selectedTrack}
                                playing={playing}
                                reducedMotion={reducedMotion}
                                onSelectStem={(stem) => onSelectStem(stem)}
                                onTelemetry={handleTelemetry}
                            />
                        </div>

                        <div className={styles.hudLayer} aria-label="Interactive stem branches">
                            {HUD_STEMS.map(({ id, label, slotClass, Icon }) => {
                                const isSelected = activeStem === id;
                                const lvl = playing ? levels[id] : isSelected ? 0.45 : 0.18;
                                const lit = Math.round(Math.min(1, lvl) * 6);
                                return (
                                    <button
                                        key={id}
                                        type="button"
                                        className={`${styles.hudBadge} ${styles[slotClass]}`}
                                        data-stem-hud={id}
                                        data-selected={isSelected ? 'true' : undefined}
                                        aria-pressed={isSelected}
                                        aria-label={`Select ${label} branch`}
                                        onClick={() => onSelectStem(id)}
                                    >
                                        <span className={styles.hudIcon}>
                                            <Icon />
                                        </span>
                                        <span className={styles.hudBody}>
                                            <strong>{label}</strong>
                                            <span className={styles.hudMeter} aria-hidden="true">
                                                {Array.from({ length: 6 }, (_, seg) => (
                                                    <i
                                                        key={seg}
                                                        className={styles.hudSeg}
                                                        data-lit={seg < lit ? 'true' : undefined}
                                                        data-warm={seg >= 4 ? 'true' : undefined}
                                                        style={{ transform: `scaleY(${seg < lit ? 1 : 0.35})` }}
                                                    />
                                                ))}
                                            </span>
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </>
                )}

                {mode === 'spectrum' && (
                    <div className={styles.fullTelemetry}>
                        <BotanicalSpectrumCanvas
                            analyser={analyser}
                            active={playing}
                            reducedMotion={reducedMotion}
                            className={styles.telemetryCanvas}
                        />
                    </div>
                )}

                {mode === 'oscilloscope' && (
                    <div className={styles.fullTelemetry}>
                        <StereoOscilloscopeCanvas
                            analyser={analyser}
                            active={playing}
                            reducedMotion={reducedMotion}
                            className={styles.telemetryCanvas}
                        />
                    </div>
                )}
            </div>

            <footer className={styles.caption}>
                <strong>
                    {activePatternCount} active {activePatternCount === 1 ? 'pattern' : 'patterns'} · {Math.round(bpm)} BPM
                    {musicalKey ? ` · ${musicalKey}` : ''}
                </strong>
                <span>Select a branch to explore its code.</span>
            </footer>
        </section>
    );
}

'use client';

import React, { useEffect, useRef } from 'react';
import {
    Activity,
    AudioLines,
    BarChart3,
    Drum,
    Guitar,
    Headphones,
    Keyboard,
    LayoutGrid,
    Mic,
    SlidersHorizontal,
    Waves,
} from 'lucide-react';
import { getStudioMasterAnalyser, readStudioMixerLevels, readStudioStemLevel } from '@/lib/audio/studioMeter';
import type { InstrumentType, SonicSessionState, TrackState } from '@/types/sonic';
import { BotanicalSpectrumCanvas, StereoOscilloscopeCanvas } from './AudioTelemetryCanvases';
import styles from './LiveSoundLaboratory.module.css';

export interface LiveSoundLaboratoryProps {
    analyser: AnalyserNode | null;
    playing: boolean;
    tracks?: SonicSessionState['tracks'];
    selectedTrack: InstrumentType;
    onSelectTrack: (track: InstrumentType) => void;
    onVolumeChange: (track: InstrumentType, value: number) => void;
    onMute: (track: InstrumentType) => void;
    onSolo: (track: InstrumentType) => void;
    onTrackFx?: (track: InstrumentType, effect: keyof NonNullable<TrackState['fx']>, value: number) => void;
    reducedMotion?: boolean;
}

type LabChannelDef = {
    id: string;
    label: string;
    orbitTrack: InstrumentType | 'master' | 'reverb';
    selectRole: InstrumentType;
    Icon: React.ComponentType<{ className?: string }>;
};

const LAB_CHANNELS: LabChannelDef[] = [
    { id: 'audio', label: 'Audio', orbitTrack: 'master', selectRole: 'fx', Icon: Headphones },
    { id: 'vocals', label: 'Vocals', orbitTrack: 'voice', selectRole: 'voice', Icon: Mic },
    { id: 'drums', label: 'Drums', orbitTrack: 'drums', selectRole: 'drums', Icon: Drum },
    { id: 'bass', label: 'Bass', orbitTrack: 'bass', selectRole: 'bass', Icon: AudioLines },
    { id: 'guitar', label: 'Guitar', orbitTrack: 'melody', selectRole: 'melody', Icon: Guitar },
    { id: 'piano', label: 'Piano', orbitTrack: 'melody', selectRole: 'melody', Icon: Keyboard },
    { id: 'other', label: 'Other', orbitTrack: 'fx', selectRole: 'fx', Icon: LayoutGrid },
    { id: 'reverb', label: 'Reverb', orbitTrack: 'reverb', selectRole: 'fx', Icon: Waves },
];

function gainToDbLabel(gain: number): string {
    if (gain <= 0.001) return '-∞ dB';
    const db = 20 * Math.log10(gain);
    return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function LiveSoundLaboratory({
    analyser,
    playing,
    tracks,
    selectedTrack,
    onSelectTrack,
    onVolumeChange,
    onMute,
    onSolo,
    onTrackFx,
    reducedMotion = false,
}: LiveSoundLaboratoryProps) {
    const meterFills = useRef<Record<string, HTMLSpanElement | null>>({});

    // Real-time GPU transform-only (scaleY) vertical meter loop — zero cold AudioContext, real telemetry only
    useEffect(() => {
        const fills = meterFills.current;
        if (!playing) {
            for (const ch of LAB_CHANNELS) {
                const el = fills[ch.id];
                if (el) {
                    el.style.transform = 'scaleY(0.04)';
                    delete el.dataset.warm;
                }
            }
            return;
        }

        let raf = 0;
        let last = 0;
        const tick = (now: number) => {
            if (!document.hidden && now - last >= (reducedMotion ? 100 : 33)) {
                last = now;
                const liveAnalyser = analyser ?? getStudioMasterAnalyser();
                const mix = readStudioMixerLevels(liveAnalyser);
                const masterRms = mix?.master ? Math.min(1, Math.pow(10, mix.master.rmsDbfs / 20) * 3.2) : 0;

                for (const ch of LAB_CHANNELS) {
                    const el = fills[ch.id];
                    if (!el) continue;
                    let norm = 0;
                    if (ch.orbitTrack === 'master') {
                        norm = masterRms;
                    } else if (ch.orbitTrack === 'reverb') {
                        const revSend = tracks?.[selectedTrack]?.fx?.reverb ?? 0.25;
                        norm = masterRms * Math.max(0.25, revSend);
                    } else {
                        const reading = mix?.tracks?.[ch.orbitTrack] ?? readStudioStemLevel(ch.orbitTrack);
                        norm = reading ? Math.min(1, Math.pow(10, reading.rmsDbfs / 20) * 3.4) : 0;
                    }
                    const clamped = Math.max(0.04, Math.min(1, norm));
                    el.style.transform = `scaleY(${clamped.toFixed(3)})`;
                    if (clamped > 0.78) el.dataset.warm = 'true';
                    else delete el.dataset.warm;
                }
            }
            raf = requestAnimationFrame(tick);
        };

        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [analyser, playing, tracks, selectedTrack, reducedMotion]);

    return (
        <section className={styles.lab} aria-label="Live Sound Laboratory" data-live-sound-lab="true">
            <header className={styles.labHeader}>
                <span className={styles.labTitle}>
                    <AudioLines aria-hidden="true" />
                    <strong>Live Sound Laboratory</strong>
                </span>
            </header>

            <div className={styles.labGrid}>
                {/* Col 1: Stereo L / R Oscilloscope */}
                <div className={styles.card}>
                    <div className={styles.cardHeading}>
                        <Activity aria-hidden="true" />
                        <span>Oscilloscope (L / R)</span>
                    </div>
                    <div className={styles.canvasWell}>
                        <StereoOscilloscopeCanvas
                            analyser={analyser}
                            active={playing}
                            reducedMotion={reducedMotion}
                            className={styles.canvas}
                        />
                    </div>
                </div>

                {/* Col 2: 32-Band Botanical Spectrum */}
                <div className={styles.card}>
                    <div className={styles.cardHeading}>
                        <BarChart3 aria-hidden="true" />
                        <span>Spectrum (32-band)</span>
                    </div>
                    <div className={styles.canvasWell}>
                        <BotanicalSpectrumCanvas
                            analyser={analyser}
                            active={playing}
                            reducedMotion={reducedMotion}
                            className={styles.canvas}
                        />
                    </div>
                </div>

                {/* Col 3: 8-Channel CNC Brass Hardware Mixer */}
                <div className={styles.card}>
                    <div className={styles.cardHeading}>
                        <SlidersHorizontal aria-hidden="true" />
                        <span>Mixer</span>
                    </div>
                    <div className={styles.mixerBank} role="group" aria-label="Studio channel mixer">
                        {LAB_CHANNELS.map((ch) => {
                            const Icon = ch.Icon;
                            const roleState = tracks?.[ch.selectRole];
                            const isReverb = ch.orbitTrack === 'reverb';
                            const isPrimaryTrack =
                                (ch.id === 'drums' && selectedTrack === 'drums') ||
                                (ch.id === 'bass' && selectedTrack === 'bass') ||
                                (ch.id === 'guitar' && selectedTrack === 'melody') ||
                                (ch.id === 'vocals' && selectedTrack === 'voice') ||
                                (ch.id === 'other' && selectedTrack === 'fx');
                            const value = isReverb
                                ? (tracks?.[selectedTrack]?.fx?.reverb ?? 0.45)
                                : (roleState?.volume ?? 0.8);
                            const isMuted = Boolean(roleState?.muted);
                            const isSolo = Boolean(roleState?.solo);

                            return (
                                <div
                                    key={ch.id}
                                    className={styles.strip}
                                    data-lab-channel={ch.id}
                                    data-selected={isPrimaryTrack ? 'true' : undefined}
                                >
                                    <button
                                        type="button"
                                        className={styles.stripHead}
                                        aria-pressed={isPrimaryTrack}
                                        title={`Select ${ch.label}`}
                                        onClick={() => onSelectTrack(ch.selectRole)}
                                    >
                                        <Icon className={styles.stripIcon} />
                                        <span>{ch.label}</span>
                                    </button>

                                    <div className={styles.faderRow}>
                                        <input
                                            type="range"
                                            className={styles.fader}
                                            min={0}
                                            max={1}
                                            step={0.01}
                                            value={value}
                                            aria-label={`${ch.label} ${isReverb ? 'reverb send' : 'level'}`}
                                            onChange={(e) => {
                                                const next = Number(e.target.value);
                                                if (isReverb && onTrackFx) {
                                                    onTrackFx(selectedTrack, 'reverb', next);
                                                } else {
                                                    onVolumeChange(ch.selectRole, next);
                                                }
                                            }}
                                        />
                                        <span className={styles.meterTrack} aria-hidden="true">
                                            <span
                                                ref={(el) => {
                                                    meterFills.current[ch.id] = el;
                                                }}
                                                className={styles.meterFill}
                                            />
                                        </span>
                                    </div>

                                    <span className={styles.dbReadout}>
                                        {isReverb ? `${Math.round(value * 100)}%` : gainToDbLabel(value)}
                                    </span>

                                    <div className={styles.stripMs}>
                                        <button
                                            type="button"
                                            className={styles.msKey}
                                            data-kind="mute"
                                            aria-pressed={isMuted}
                                            aria-label={`Mute ${ch.label}`}
                                            onClick={() => onMute(ch.selectRole)}
                                        >
                                            M
                                        </button>
                                        <button
                                            type="button"
                                            className={styles.msKey}
                                            data-kind="solo"
                                            aria-pressed={isSolo}
                                            aria-label={`Solo ${ch.label}`}
                                            onClick={() => onSolo(ch.selectRole)}
                                        >
                                            S
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </section>
    );
}

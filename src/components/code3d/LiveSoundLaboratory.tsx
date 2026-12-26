'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
    Activity,
    AudioLines,
    BarChart3,
    Drum,
    Headphones,
    Keyboard,
    LayoutGrid,
    Mic,
    SlidersHorizontal,
    Waves,
} from 'lucide-react';
import { readStudioStemLevel } from '@/lib/audio/studioMeter';
import type { CodeMixChannel, CodeMixerStrip, CodePlaybackMixer } from '@/lib/audio/codePlaybackMixer';
import { CODE_CHANNELS, movedTone, type CodeChannel } from '@/lib/studio/stripControls';
import type { InstrumentType, SonicSessionState } from '@/types/sonic';
import { ChannelTone, gainToDbLabel } from './ChannelTone';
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
    mixer: CodePlaybackMixer;
    onSetStrip?: (channel: CodeMixChannel, changes: Partial<CodeMixerStrip>) => void;
    codeStems: readonly InstrumentType[] | null;
    reducedMotion?: boolean;
}

type LabChannelDef = {
    id: CodeMixChannel;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
};

const LAB_CHANNELS: LabChannelDef[] = [
    { id: 'master', label: 'Master', Icon: Headphones },
    { id: 'voice', label: 'Vocals', Icon: Mic },
    { id: 'drums', label: 'Drums', Icon: Drum },
    { id: 'bass', label: 'Bass', Icon: AudioLines },
    { id: 'melody', label: 'Melody', Icon: Keyboard },
    { id: 'fx', label: 'FX', Icon: LayoutGrid },
    { id: 'reverb', label: 'Reverb', Icon: Waves },
];

const nameOf = (id: CodeMixChannel) => LAB_CHANNELS.find(channel => channel.id === id)!.label;

export function LiveSoundLaboratory({
    analyser,
    playing,
    tracks,
    selectedTrack,
    onSelectTrack,
    onVolumeChange,
    onMute,
    onSolo,
    mixer,
    onSetStrip,
    codeStems,
    reducedMotion = false,
}: LiveSoundLaboratoryProps) {
    const meterFills = useRef<Record<string, HTMLSpanElement | null>>({});
    const mix = useSyncExternalStore(mixer.subscribe, mixer.snapshot, mixer.snapshot);
    const [view, setView] = useState<'levels' | 'tone'>('levels');
    const [onMaster, setOnMaster] = useState(false);
    const toneChannel: CodeChannel = onMaster ? 'master' : selectedTrack;
    // The master's reverb is the Reverb fader: how much of the whole mix goes into the room.
    const toneOf = (channel: CodeChannel) => channel === 'master' ? { ...mix.master, reverb: mix.reverb.volume } : mix[channel];
    const setStrip = (channel: CodeMixChannel, changes: Partial<CodeMixerStrip>) => {
        if (onSetStrip) onSetStrip(channel, changes);
        else mixer.set(channel, changes);
    };

    // Real-time GPU transform-only (scaleY) vertical meter loop — zero cold AudioContext, real telemetry only
    useEffect(() => {
        const fills = meterFills.current;
        if (!playing) {
            for (const ch of LAB_CHANNELS) {
                const el = fills[ch.id];
                if (el) {
                    el.style.transform = 'scaleY(0)';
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
                for (const ch of LAB_CHANNELS) {
                    const el = fills[ch.id];
                    if (!el) continue;
                    const reading = ch.id === 'master' || ch.id === 'reverb' || codeStems
                        ? mixer.level(ch.id) : readStudioStemLevel(ch.id);
                    const clamped = reading ? Math.max(0, Math.min(1, Math.pow(10, reading.rmsDbfs / 20) * 3.4)) : 0;
                    el.style.transform = `scaleY(${clamped.toFixed(3)})`;
                    if (clamped > 0.78) el.dataset.warm = 'true';
                    else delete el.dataset.warm;
                }
            }
            raf = requestAnimationFrame(tick);
        };

        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [mixer, playing, codeStems, reducedMotion]);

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

                {/* Master, five stem outputs and the stereo reverb return. */}
                <div className={styles.card}>
                    <div className={styles.cardHeading}>
                        <SlidersHorizontal aria-hidden="true" />
                        <span>Mixer</span>
                        <div className={styles.views} role="group" aria-label="Mixer view">
                            {(['levels', 'tone'] as const).map(name => (
                                <button key={name} type="button" className="optical-key optical-key--tab" data-lab-view={name}
                                    aria-pressed={view === name} onClick={() => setView(name)}>{name === 'levels' ? 'Levels' : 'Tone'}</button>
                            ))}
                        </div>
                        {view === 'tone' && (
                            <select aria-label="Channel to shape" data-lab-tone-channel value={toneChannel} onChange={event => {
                                const next = event.target.value as CodeChannel;
                                setOnMaster(next === 'master');
                                if (next !== 'master') onSelectTrack(next);
                            }}>
                                {CODE_CHANNELS.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
                            </select>
                        )}
                    </div>
                    {view === 'tone' ? (
                        <ChannelTone label={nameOf(toneChannel)} strip={toneOf(toneChannel)}
                            enabled={toneChannel === 'master' || Boolean(codeStems?.includes(toneChannel))}
                            onSet={(control, value) => toneChannel === 'master' && control === 'reverb'
                                ? setStrip('reverb', { volume: value }) : setStrip(toneChannel, { [control]: value })}/>
                    ) : <div className={styles.mixerBank} role="group" aria-label="Studio channel mixer">
                        {LAB_CHANNELS.map((ch) => {
                            const Icon = ch.Icon;
                            const stem = ch.id === 'master' || ch.id === 'reverb' ? null : ch.id;
                            const isReverb = ch.id === 'reverb';
                            const enabled = !stem || (codeStems ? codeStems.includes(stem) : Boolean(tracks?.[stem]));
                            const roleState = !stem || codeStems ? mix[ch.id] : tracks?.[stem];
                            const isPrimaryTrack = stem === selectedTrack;
                            const value = roleState?.volume ?? 1;
                            const isMuted = Boolean(roleState?.muted);
                            const isSolo = Boolean(roleState?.solo);
                            const isShaped = ch.id !== 'reverb' && Object.keys(movedTone(mix[ch.id])).length > 0;

                            return (
                                <div
                                    key={ch.id}
                                    className={styles.strip}
                                    data-lab-channel={ch.id}
                                    title={enabled ? undefined : 'No separate stem in this source. Use the Master fader.'}
                                    data-selected={enabled && isPrimaryTrack ? 'true' : undefined}
                                    data-shaped={isShaped || undefined}
                                >
                                    {stem ? <button type="button"
                                        className={styles.stripHead}
                                        aria-pressed={isPrimaryTrack}
                                        title={`Select ${ch.label}`}
                                        disabled={!enabled}
                                        onClick={() => onSelectTrack(stem)}
                                    >
                                        <Icon className={styles.stripIcon} />
                                        <span>{ch.label}</span>
                                    </button> : <span className={styles.stripHead}><Icon className={styles.stripIcon}/><span>{ch.label}</span></span>}

                                    <div className={styles.faderRow}>
                                        <input
                                            type="range"
                                            id={`lab-fader-${ch.id}`}
                                            name={`lab-fader-${ch.id}`}
                                            className={styles.fader}
                                            min={0}
                                            max={1}
                                            step={0.01}
                                            value={value}
                                            disabled={!enabled}
                                            aria-label={`${ch.label} ${isReverb ? 'return' : 'level'}`}
                                            onChange={(e) => {
                                                const next = Number(e.target.value);
                                                if (stem && !codeStems) onVolumeChange(stem, next);
                                                else setStrip(ch.id, { volume: next });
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
                                        {!enabled ? '—' : isReverb ? `${Math.round(value * 100)}%` : gainToDbLabel(value)}
                                    </span>

                                    <div className={styles.stripMs}>
                                        <button
                                            type="button"
                                            className={styles.msKey}
                                            data-kind="mute"
                                            aria-pressed={isMuted}
                                            aria-label={`Mute ${ch.label}`}
                                            disabled={!enabled}
                                            onClick={() => stem && !codeStems ? onMute(stem) : setStrip(ch.id, { muted: !isMuted })}
                                        >
                                            M
                                        </button>
                                        {stem && <button
                                            type="button"
                                            className={styles.msKey}
                                            data-kind="solo"
                                            aria-pressed={isSolo}
                                            aria-label={`Solo ${ch.label}`}
                                            disabled={!enabled}
                                            onClick={() => !codeStems ? onSolo(stem) : setStrip(ch.id, { solo: !isSolo })}
                                        >
                                            S
                                        </button>}
                                    </div>
                                </div>
                            );
                        })}
                    </div>}
                </div>
            </div>
        </section>
    );
}

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Braces, ChevronRight } from 'lucide-react';
import { getStudioMasterAnalyser, readStudioMixerLevels, readStudioStemLevel } from '@/lib/audio/studioMeter';
import { STUDIO_TRACKS, type StudioTrack } from '@/lib/studio/commands';
import { CHANNEL_NAMES, createDefaultTracks } from '@/lib/studio/defaultTracks';
import { deriveStudioRackVisuals } from '@/lib/studio/rackVisualAdapter';
import type { InstrumentType, SonicSessionState } from '@/types/sonic';
import { FlMiniPianoRoll } from './fl-primitives/FlMiniPianoRoll';
import { FlPeakMeterBar } from './fl-primitives/FlPeakMeterBar';
import { FlStepGridPreview } from './fl-primitives/FlStepGridPreview';
import { StudioDraftPanel, type StudioDraftPanelProps } from './StudioDraftPanel';
import { TrackStrip, type TrackControls, type TrackEffect } from './TrackStrip';
import styles from './StudioChannels.module.css';

type ChannelSelection = {
    tracks?: SonicSessionState['tracks'];
    selectedTrack?: StudioTrack;
    onSelectTrack?: (track: StudioTrack) => void;
    onMute?: (id: InstrumentType) => void;
    onVolumeChange?: (id: InstrumentType, volume: number) => void;
    activeStep?: number;
};

function useChannelSelection({ selectedTrack, onSelectTrack }: ChannelSelection) {
    const [local, setLocal] = useState<StudioTrack>('drums');
    const select = (track: StudioTrack) => {
        if (selectedTrack === undefined) setLocal(track);
        onSelectTrack?.(track);
    };
    return [selectedTrack ?? local, select] as const;
}

type RackProps = ChannelSelection & {
    drafts: Omit<StudioDraftPanelProps, 'placement' | 'channelRows'>;
};

export function StudioChannelRack({ drafts, ...selection }: RackProps) {
    const [selected, select] = useChannelSelection(selection);
    const { draft, multiDraft, tracks } = drafts.project;
    const visuals = useMemo(() => deriveStudioRackVisuals(tracks), [tracks]);

    const channelRows = (
        <div className={styles.rackBody}>
            <div className={styles.rackLegend} aria-hidden="true">
                <span>MUTE · VOL · INS</span>
                <span>CHANNEL</span>
                <span>PATTERN (16 STEPS / PIANO ROLL)</span>
                <span>STRUDEL SOURCE</span>
            </div>
            <div role="group" aria-label="Track sources" className={styles.rackRows}>
                {STUDIO_TRACKS.map((id, index) => {
                    const source = tracks[id].replace(/^expr:/, '').trim();
                    const trackState = selection.tracks?.[id];
                    const label = trackState?.name ?? CHANNEL_NAMES[id];
                    const isMuted = Boolean(trackState?.muted);
                    const volumePct = Math.round((trackState?.volume ?? 1) * 100);
                    const isSelected = selected === id;
                    const visual = visuals[id];

                    return (
                        <div
                            key={id}
                            data-channel={id}
                            data-selected={isSelected}
                            data-visual-mode={visual.mode}
                            className={styles.rackRow}
                        >
                            <div className={styles.rackControlsCell}>
                                <button
                                    type="button"
                                    className={styles.rackMuteLed}
                                    data-active={!isMuted}
                                    aria-label={`Toggle ${label} rack mute`}
                                    aria-pressed={isMuted}
                                    disabled={!selection.onMute}
                                    title={isMuted ? `${label} muted` : `${label} active`}
                                    onClick={() => selection.onMute?.(id)}
                                />
                                <span className={styles.rackGainReadout} title={`${label} channel gain ${volumePct}%`}>
                                    {volumePct}%
                                </span>
                                <span className={styles.channelNumber} title={`Mixer Insert ${index + 1}`}>
                                    {String(index + 1).padStart(2, '0')}
                                </span>
                            </div>

                            <button
                                type="button"
                                aria-label={`Select ${label} source`}
                                aria-pressed={isSelected}
                                data-sample-warning={visual.hasMissingSample || undefined}
                                title={visual.hasMissingSample ? visual.missingSampleMessage : `Select ${label} channel`}
                                className={styles.channelButton}
                                onClick={() => select(id)}
                            >
                                <span className={styles.channelName}>{label}</span>
                                {draft?.trackId === id && <span className={styles.draftMark}>Draft</span>}
                            </button>

                            <span className={styles.selectPill} data-selected={isSelected} aria-hidden="true" />

                            <div className={styles.rackPatternCell}>
                                {visual.mode === 'steps' ? (
                                    <FlStepGridPreview
                                        steps={visual.steps}
                                        activeStep={selection.activeStep}
                                        trackLabel={label}
                                        hasSampleWarning={visual.hasMissingSample}
                                    />
                                ) : visual.mode === 'notes' ? (
                                    <FlMiniPianoRoll
                                        notes={visual.notes}
                                        trackLabel={label}
                                    />
                                ) : (
                                    <span className={styles.exprBadge}>EXPR</span>
                                )}
                            </div>

                            <code
                                className={styles.sourceLine}
                                data-empty={!source}
                                title={source || 'Empty'}
                                onClick={() => select(id)}
                            >
                                {source || 'Empty'}
                            </code>

                            <button
                                type="button"
                                className={styles.rowArrowBtn}
                                aria-label={`Open ${label} draft editor`}
                                title={`Edit ${label} Strudel pattern`}
                                onClick={() => {
                                    select(id);
                                    drafts.onOpen(id);
                                }}
                            >
                                <ChevronRight aria-hidden="true" size={13} className={styles.rowArrow} />
                            </button>
                        </div>
                    );
                })}
            </div>
            {!draft && !multiDraft && (
                <button type="button" className={styles.editSource} onClick={() => drafts.onOpen(selected)}>
                    <Braces aria-hidden="true" size={14} /> Edit {CHANNEL_NAMES[selected]} source
                </button>
            )}
        </div>
    );

    return <div className={styles.rack}><StudioDraftPanel {...drafts} placement="code" channelRows={channelRows} /></div>;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const effects: { id: TrackEffect; name: string; initial: number; format: (value: number) => string }[] = [
    { id: 'lpf', name: 'Low-pass', initial: 0, format: value => value === 0 ? 'Bypass' : `${((20000 - value * 19500) / 1000).toFixed(1)} kHz` },
    { id: 'reverb', name: 'Reverb', initial: 0, format: percent },
    { id: 'delay', name: 'Delay', initial: 0, format: percent },
    { id: 'distortion', name: 'Drive', initial: 0, format: percent },
    { id: 'speed', name: 'Speed', initial: 0.5, format: value => `${(2 ** ((value - 0.5) * 2)).toFixed(2)}×` },
    { id: 'pitch', name: 'Pitch', initial: 0.5, format: value => `${Math.round((value - 0.5) * 24)} st` },
];
const initialTracks = createDefaultTracks();

interface MasterMeterState {
    currentDb: number | null;
    currentHoldDb: number | null;
    masterDb: number | null;
    masterHoldDb: number | null;
}

const IDLE_METER_STATE: MasterMeterState = {
    currentDb: null,
    currentHoldDb: null,
    masterDb: null,
    masterHoldDb: null,
};

function MasterSelectedMeterBay({
    selected,
    selectedName,
    metering,
    masterAnalyser,
}: {
    selected: StudioTrack;
    selectedName: string;
    metering: boolean;
    masterAnalyser?: AnalyserNode | null;
}) {
    const [levels, setLevels] = useState<MasterMeterState>(IDLE_METER_STATE);
    const holdRef = useRef<{
        cPeak: number;
        cAt: number;
        mPeak: number;
        mAt: number;
        lastCommit: number;
    }>({ cPeak: -60, cAt: 0, mPeak: -60, mAt: 0, lastCommit: 0 });

    useEffect(() => {
        if (!metering) {
            holdRef.current = { cPeak: -60, cAt: 0, mPeak: -60, mAt: 0, lastCommit: 0 };
            return;
        }

        let rafId = 0;
        const sample = (now: number) => {
            const analyser = masterAnalyser !== undefined ? masterAnalyser : getStudioMasterAnalyser();
            const mix = readStudioMixerLevels(analyser);
            const stem = mix?.tracks?.[selected] ?? readStudioStemLevel(selected);

            const nextMaster = mix?.master && Number.isFinite(mix.master.peakDbfs) ? mix.master.peakDbfs : null;
            const nextCurrent = stem && Number.isFinite(stem.peakDbfs) ? stem.peakDbfs : null;

            const h = holdRef.current;
            if (nextCurrent !== null) {
                if (nextCurrent >= h.cPeak || now - h.cAt > 650) {
                    h.cPeak = nextCurrent;
                    h.cAt = now;
                } else {
                    h.cPeak = Math.max(nextCurrent, h.cPeak - 0.22);
                }
            } else {
                h.cPeak = -60;
            }

            if (nextMaster !== null) {
                if (nextMaster >= h.mPeak || now - h.mAt > 650) {
                    h.mPeak = nextMaster;
                    h.mAt = now;
                } else {
                    h.mPeak = Math.max(nextMaster, h.mPeak - 0.22);
                }
            } else {
                h.mPeak = -60;
            }

            if (now - h.lastCommit >= 32) {
                h.lastCommit = now;
                const nextHoldC = nextCurrent !== null && h.cPeak > -59.5 ? h.cPeak : null;
                const nextHoldM = nextMaster !== null && h.mPeak > -59.5 ? h.mPeak : null;

                setLevels((prev) => {
                    const sameC =
                        prev.currentDb === nextCurrent ||
                        (prev.currentDb !== null && nextCurrent !== null && Math.abs(prev.currentDb - nextCurrent) < 0.15);
                    const sameM =
                        prev.masterDb === nextMaster ||
                        (prev.masterDb !== null && nextMaster !== null && Math.abs(prev.masterDb - nextMaster) < 0.15);
                    if (sameC && sameM) return prev;
                    return {
                        currentDb: nextCurrent,
                        currentHoldDb: nextHoldC,
                        masterDb: nextMaster,
                        masterHoldDb: nextHoldM,
                    };
                });
            }

            rafId = window.requestAnimationFrame(sample);
        };

        rafId = window.requestAnimationFrame(sample);
        return () => window.cancelAnimationFrame(rafId);
    }, [metering, selected, masterAnalyser]);

    const displayed = metering ? levels : IDLE_METER_STATE;

    return (
        <div className={styles.masterBay} data-channel={selected} aria-label="Selected and Master peak meters">
            <div className={styles.masterBayHeader}>
                <span>C · M</span>
                <small title={`Current insert: ${selectedName}`}>{selectedName}</small>
            </div>
            <div className={styles.masterBayMeters}>
                <FlPeakMeterBar
                    db={displayed.currentDb}
                    peakHoldDb={displayed.currentHoldDb}
                    label="C"
                    wide
                />
                <FlPeakMeterBar
                    db={displayed.masterDb}
                    peakHoldDb={displayed.masterHoldDb}
                    label="M"
                    wide
                />
            </div>
        </div>
    );
}

type MixerProps = ChannelSelection & TrackControls & {
    metering?: boolean;
    masterAnalyser?: AnalyserNode | null;
};

export function StudioLiveMixer({
    tracks = initialTracks,
    onMute,
    onSolo,
    onVolumeChange,
    onTrackFx,
    metering = false,
    masterAnalyser,
    ...selection
}: MixerProps) {
    const [selected, select] = useChannelSelection(selection);
    const channel = tracks[selected];
    const activeFxCount = effects.reduce((count, { id, initial }) => {
        const value = channel.fx?.[id] ?? initial;
        return count + (Math.abs(value - initial) > 0.005 ? 1 : 0);
    }, 0);

    return (
        <section className={styles.mixer} aria-label="Live mixer">
            <div className={styles.mixerHeader}>
                <h2>Mixer</h2>
                <span>C / Master Stereo dBFS · 5 Inserts · 6 FX Slots</span>
            </div>
            <div className={styles.console}>
                <MasterSelectedMeterBay
                    selected={selected}
                    selectedName={channel.name}
                    metering={metering}
                    masterAnalyser={masterAnalyser}
                />
                <div className={styles.bank}>
                    {STUDIO_TRACKS.map((id, index) => (
                        <TrackStrip
                            key={id}
                            routeIndex={index + 1}
                            track={tracks[id]}
                            selected={selected === id}
                            onSelect={select}
                            metering={metering}
                            onMute={onMute}
                            onSolo={onSolo}
                            onVolumeChange={onVolumeChange}
                        />
                    ))}
                </div>
                {onTrackFx && (
                    <div className={styles.inspector} data-channel={selected}>
                        <div className={styles.inspectorHeader}>
                            <h3>{channel.name} effects</h3>
                            <span>{activeFxCount}/6 active</span>
                        </div>
                        {effects.map(({ id, name, initial, format }, slotIdx) => {
                            const value = channel.fx?.[id] ?? initial;
                            const isActive = Math.abs(value - initial) > 0.005;
                            return (
                                <label
                                    className={styles.effect}
                                    data-fx-slot={slotIdx + 1}
                                    data-active={isActive}
                                    key={id}
                                >
                                    <span className={styles.fxSlotMeta}>
                                        <i className={styles.fxLed} data-active={isActive} aria-hidden="true" />
                                        <small className={styles.fxSlotIndex}>S{slotIdx + 1}</small>
                                        <span>{name}</span>
                                    </span>
                                    <input
                                        type="range"
                                        min="0"
                                        max="1"
                                        step="0.01"
                                        value={value}
                                        aria-label={`${channel.name} ${name.toLowerCase()}`}
                                        aria-valuetext={format(value)}
                                        onChange={event => onTrackFx(selected, id, Number(event.currentTarget.value))}
                                    />
                                    <span className={styles.fxValue}>{format(value)}</span>
                                </label>
                            );
                        })}
                    </div>
                )}
            </div>
        </section>
    );
}

'use client';

import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';
import { AudioLines, Drum, Guitar, Mic, Music2, SlidersHorizontal, Waves } from 'lucide-react';
import type { ArrangementState, Lane } from '@/types/sonic';
import type { ArrangementCommand } from '@/lib/arrangement/commands';
import { flattenLanes } from '@/lib/arrangement/sessionSync';
import {
    dbToGain,
    formatDbReadout,
    gainToDb,
    getMasterConsoleSettings,
    isAutomationSend,
    readArrangementLaneLevel,
    readArrangementMasterTelemetry,
    subscribeMasterConsoleSettings,
    updateMasterConsoleSettings,
} from '@/lib/audio/arrangementAudioBus';
import { RotaryBrassKnob } from './RotaryBrassKnob';
import styles from './ArrangementConsoleMixer.module.css';

export interface ArrangementConsoleMixerProps {
    arrangement: ArrangementState;
    onCommand: (command: ArrangementCommand) => void;
    active?: boolean;
}

const LANE_ICONS = {
    drums: Drum,
    bass: Guitar,
    melody: Guitar,
    voice: Mic,
    fx: Waves,
    synth: AudioLines,
    audio: Waves,
};

// Each engraved division gets equal physical travel, with more resolution around unity.
const CHANNEL_FADER_SCALE = [-60, -36, -24, -18, -12, -6, 0, 20 * Math.log10(1.5)];
const MASTER_FADER_SCALE = [-60, -36, -24, -18, -12, -6, 0, 6];
const CHANNEL_LED_COUNT = 14;
const STEREO_LED_COUNT = 10;
const SPECTRUM_BAND_COUNT = 16;

function clamp(v: number, min: number, max: number) {
    return Math.min(max, Math.max(min, v));
}

function formatPan(pan: number): string {
    if (Math.abs(pan) < 0.03) return 'C';
    const pct = Math.round(Math.abs(pan) * 100);
    return pan < 0 ? `L${pct}` : `R${pct}`;
}

function scalePosition(db: number, scale: readonly number[]): number {
    const upper = scale.findIndex(stop => stop >= db);
    if (upper === -1) return scale.length - 1;
    if (upper === 0) return 0;
    return upper - 1 + (db - scale[upper - 1]) / (scale[upper] - scale[upper - 1]);
}

function dbAtPosition(position: number, scale: readonly number[]): number {
    const index = Math.min(Math.floor(position), scale.length - 2);
    return scale[index] + (position - index) * (scale[index + 1] - scale[index]);
}

function formatFaderDb(db: number): string {
    if (db <= -59.5) return '−∞ dB';
    return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

function FaderScale({ scale }: { scale: readonly number[] }) {
    return (
        <div className={styles.dbScale} aria-hidden="true">
            {scale.slice().reverse().map(db => (
                <span key={db}>{db <= -60 ? '−∞' : db > 0 ? `+${Number(db.toFixed(1))}` : db}</span>
            ))}
        </div>
    );
}

function BrassVerticalFader({ db, scale, ariaLabel, onChange }: {
    db: number;
    scale: readonly number[];
    ariaLabel: string;
    onChange: (db: number) => void;
}) {
    const max = scale[scale.length - 1];
    const value = clamp(db, scale[0], max);
    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        const step = event.shiftKey ? 0.1 : 1;
        let next: number;
        switch (event.key) {
            case 'ArrowUp': case 'ArrowRight': next = value + step; break;
            case 'ArrowDown': case 'ArrowLeft': next = value - step; break;
            case 'PageUp': next = value + 6; break;
            case 'PageDown': next = value - 6; break;
            case 'Home': next = scale[0]; break;
            case 'End': next = max; break;
            case 'Enter': next = 0; break;
            default: return;
        }
        event.preventDefault();
        onChange(clamp(next, scale[0], max));
    };

    return (
        <div className={styles.faderTrack}>
            <div className={styles.faderSlot} aria-hidden="true" />
            <input
                type="range"
                className={styles.faderInput}
                aria-label={ariaLabel}
                aria-orientation="vertical"
                aria-valuetext={formatFaderDb(value)}
                min={0}
                max={scale.length - 1}
                step="any"
                value={scalePosition(value, scale)}
                onChange={event => onChange(dbAtPosition(event.currentTarget.valueAsNumber, scale))}
                onKeyDown={handleKeyDown}
                onDoubleClick={() => onChange(0)}
                title={`${ariaLabel} · ${formatFaderDb(value)} · Double-click for unity`}
            />
        </div>
    );
}

/** Real 14-segment vertical LED ladder driven by Superdough orbit analyser (opacity only). */
function ChannelLedLadder({
    lane,
    laneIndex,
    active,
}: {
    lane: Lane;
    laneIndex: number;
    active: boolean;
}) {
    const segRefs = useRef<Array<HTMLSpanElement | null>>([]);
    useEffect(() => {
        const segs = segRefs.current.slice();
        if (!active || lane.muted) {
            for (const seg of segs) {
                if (seg) seg.style.opacity = '0.14';
            }
            return;
        }
        let raf = 0;
        let peakIndex = -1;
        let peakHoldFrames = 0;
        const tick = () => {
            const level = readArrangementLaneLevel(lane, laneIndex);
            const lit = Math.round((level?.rms ?? 0) * CHANNEL_LED_COUNT);
            const peak = Math.round((level?.peak ?? 0) * CHANNEL_LED_COUNT) - 1;
            if (peak >= peakIndex) {
                peakIndex = peak;
                peakHoldFrames = 20;
            } else if (peakHoldFrames > 0) {
                peakHoldFrames -= 1;
            } else if (peakIndex >= 0) {
                peakIndex -= 1;
            }
            for (let i = 0; i < CHANNEL_LED_COUNT; i++) {
                const seg = segs[i];
                if (!seg) continue;
                const isLit = i < lit || i === peakIndex;
                seg.style.opacity = isLit ? '1' : '0.14';
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [lane, laneIndex, active]);

    return (
        <div className={styles.ledLadder} aria-hidden="true" data-meter-lane={lane.id}>
            {Array.from({ length: CHANNEL_LED_COUNT }, (_, idx) => {
                const posFromBottom = CHANNEL_LED_COUNT - 1 - idx;
                const zone = posFromBottom >= 12 ? 'peak' : posFromBottom >= 10 ? 'warm' : 'safe';
                return (
                    <span
                        key={posFromBottom}
                        ref={el => { segRefs.current[posFromBottom] = el; }}
                        className={styles.ledSeg}
                        data-zone={zone}
                        style={{ opacity: 0.14 }}
                    />
                );
            })}
        </div>
    );
}

/** Real Master vertical LED + Stereo L/R bars + 16-Band logarithmic FFT Spectrum. */
function MasterMeterCluster({
    active,
    muted,
    knobsAndSwitches,
    faderElement,
    readout,
}: {
    active: boolean;
    muted: boolean;
    knobsAndSwitches: React.ReactNode;
    faderElement: React.ReactNode;
    readout: string;
}) {
    const vSegRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const leftSegRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const rightSegRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const specRefs = useRef<Array<HTMLSpanElement | null>>([]);

    useEffect(() => {
        const vSegs = vSegRefs.current.slice();
        const lSegs = leftSegRefs.current.slice();
        const rSegs = rightSegRefs.current.slice();
        const specs = specRefs.current.slice();

        const dimAll = () => {
            for (const s of vSegs) if (s) s.style.opacity = '0.14';
            for (const s of lSegs) if (s) s.style.opacity = '0.15';
            for (const s of rSegs) if (s) s.style.opacity = '0.15';
            for (const b of specs) if (b) b.style.transform = 'scaleY(0)';
        };

        if (!active || muted) {
            dimAll();
            return;
        }

        let raf = 0;
        const smooth = new Float32Array(SPECTRUM_BAND_COUNT);
        const tick = () => {
            const telemetry = readArrangementMasterTelemetry();
            const masterLevel = telemetry ? Math.max(telemetry.leftNorm, telemetry.rightNorm) : 0;
            const vLit = Math.round(masterLevel * CHANNEL_LED_COUNT);
            const lLit = telemetry ? Math.round(telemetry.leftNorm * STEREO_LED_COUNT) : 0;
            const rLit = telemetry ? Math.round(telemetry.rightNorm * STEREO_LED_COUNT) : 0;

            for (let i = 0; i < CHANNEL_LED_COUNT; i++) {
                const s = vSegs[i];
                if (s) s.style.opacity = i < vLit ? '1' : '0.14';
            }
            for (let i = 0; i < STEREO_LED_COUNT; i++) {
                const l = lSegs[i];
                const r = rSegs[i];
                if (l) l.style.opacity = i < lLit ? '1' : '0.15';
                if (r) r.style.opacity = i < rLit ? '1' : '0.15';
            }
            for (let i = 0; i < SPECTRUM_BAND_COUNT; i++) {
                const target = telemetry ? (telemetry.bands[i] ?? 0) : 0;
                smooth[i] = target > smooth[i] ? target : smooth[i] * 0.84 + target * 0.16;
                const bar = specs[i];
                if (bar) {
                    const scale = clamp(smooth[i], 0, 1);
                    bar.style.transform = `scaleY(${scale.toFixed(3)})`;
                }
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [active, muted]);

    return (
        <div className={styles.masterBodyGrid}>
            <div className={styles.masterLeftCol}>
                {knobsAndSwitches}
                <div className={styles.faderBay}>
                    <FaderScale scale={MASTER_FADER_SCALE} />
                    {faderElement}
                    <div className={styles.ledLadder} aria-hidden="true" data-meter-master="vertical">
                        {Array.from({ length: CHANNEL_LED_COUNT }, (_, idx) => {
                            const posFromBottom = CHANNEL_LED_COUNT - 1 - idx;
                            const zone = posFromBottom >= 12 ? 'peak' : posFromBottom >= 10 ? 'warm' : 'safe';
                            return (
                                <span
                                    key={posFromBottom}
                                    ref={el => { vSegRefs.current[posFromBottom] = el; }}
                                    className={styles.ledSeg}
                                    data-zone={zone}
                                    style={{ opacity: 0.14 }}
                                />
                            );
                        })}
                    </div>
                </div>
                <output className={styles.masterReadout} aria-label="Master output level">
                    {readout}
                </output>
            </div>

            <div className={styles.masterTelemetry}>
                <div className={styles.outputBox} data-master-output-meters="true">
                    <div className={styles.boxHeading}>OUTPUT</div>
                    <div className={styles.stereoRow}>
                        <span>L</span>
                        <div className={styles.stereoTrack} aria-hidden="true">
                            {Array.from({ length: STEREO_LED_COUNT }, (_, i) => (
                                <span
                                    key={i}
                                    ref={el => { leftSegRefs.current[i] = el; }}
                                    className={styles.stereoSeg}
                                    data-zone={i >= 8 ? 'peak' : i >= 6 ? 'warm' : 'safe'}
                                    style={{ opacity: 0.15 }}
                                />
                            ))}
                        </div>
                    </div>
                    <div className={styles.stereoRow}>
                        <span>R</span>
                        <div className={styles.stereoTrack} aria-hidden="true">
                            {Array.from({ length: STEREO_LED_COUNT }, (_, i) => (
                                <span
                                    key={i}
                                    ref={el => { rightSegRefs.current[i] = el; }}
                                    className={styles.stereoSeg}
                                    data-zone={i >= 8 ? 'peak' : i >= 6 ? 'warm' : 'safe'}
                                    style={{ opacity: 0.15 }}
                                />
                            ))}
                        </div>
                    </div>
                </div>

                <div className={styles.spectrumBox} data-master-spectrum="16-band">
                    <div className={styles.spectrumBars} aria-hidden="true">
                        {Array.from({ length: SPECTRUM_BAND_COUNT }, (_, i) => (
                            <span key={i} className={styles.spectrumWell}>
                                <span
                                    ref={el => { specRefs.current[i] = el; }}
                                    className={styles.spectrumBar}
                                    style={{ transform: 'scaleY(0)' }}
                                />
                            </span>
                        ))}
                    </div>
                    <div className={styles.spectrumCaption}>SPECTRUM (16-BAND)</div>
                </div>
            </div>
        </div>
    );
}

/**
 * Hardware-grade botanical industrial console mixer bay docked beneath the
 * Arrangement timeline. Every knob, fader, Mute/Solo toggle, and LED meter
 * connects directly to ArrangementState and live Web Audio / Superdough orbits.
 */
export function ArrangementConsoleMixer({
    arrangement,
    onCommand,
    active = false,
}: ArrangementConsoleMixerProps) {
    const lanes = flattenLanes(arrangement);
    const master = useSyncExternalStore(subscribeMasterConsoleSettings, getMasterConsoleSettings, getMasterConsoleSettings);

    const editLane = (laneId: string, patch: { volume?: number; pan?: number; muted?: boolean; solo?: boolean }) => {
        onCommand({ type: 'edit_lane', laneId, ...patch });
    };

    const editLaneTrim = (laneId: string, trimDb: number) => {
        onCommand({ type: 'set_lane_fx', laneId, trimDb });
    };

    const masterTotalDb = master.gainDb <= -59.5 ? -Infinity : master.gainDb + master.trimDb;

    return (
        <section
            className={styles.console}
            aria-label="Arrangement hardware mixer"
            data-testid="arrangement-console-mixer"
        >
            <div className={styles.stripsScroll}>
                {lanes.map((lane, laneIndex) => {
                    const Icon = LANE_ICONS[lane.type] ?? Music2;
                    const trimDb = lane.trimDb ?? 0;
                    const pan = lane.pan ?? 0;
                    const isSend = isAutomationSend(lane);
                    const totalLinear = lane.muted || lane.volume <= 0.001
                        ? 0
                        : lane.volume * dbToGain(trimDb);
                    const readout = lane.muted ? 'MUTE' : formatDbReadout(totalLinear);

                    return (
                        <div
                            key={lane.id}
                            className={styles.strip}
                            data-mixer-strip={lane.id}
                            data-muted={lane.muted ? 'true' : undefined}
                            data-solo={lane.solo ? 'true' : undefined}
                        >
                            <header className={styles.stripHeader}>
                                <Icon size={13} className={styles.stripIcon} aria-hidden="true" />
                                <span className={styles.stripTitle} title={lane.name}>{lane.name}</span>
                            </header>

                            <div className={styles.knobsRow}>
                                <RotaryBrassKnob
                                    label={isSend ? "SEND TRIM" : "GAIN"}
                                    ariaLabel={`${lane.name} ${isSend ? 'send' : 'gain'} trim`}
                                    value={trimDb}
                                    min={-24}
                                    max={12}
                                    step={0.5}
                                    defaultValue={0}
                                    accent="emerald"
                                    formatValue={v => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
                                    onChange={next => editLaneTrim(lane.id, next)}
                                />
                                {!isSend && (
                                    <RotaryBrassKnob
                                        label="PAN"
                                        ariaLabel={`${lane.name} pan`}
                                        value={pan}
                                        min={-1}
                                        max={1}
                                        step={0.02}
                                        defaultValue={0}
                                        bipolar
                                        accent="brass"
                                        formatValue={formatPan}
                                        onChange={next => editLane(lane.id, { pan: next })}
                                    />
                                )}
                            </div>

                            <div className={styles.switchesRow}>
                                <button
                                    type="button"
                                    className={styles.muteKey}
                                    aria-label={`Mute ${lane.name}${isSend ? ' send' : ''}`}
                                    title={`Mute ${lane.name}${isSend ? ' send' : ''}`}
                                    aria-pressed={lane.muted}
                                    onClick={() => editLane(lane.id, { muted: !lane.muted })}
                                >
                                    M
                                </button>
                                {!isSend && (
                                    <button
                                        type="button"
                                        className={styles.soloKey}
                                        aria-label={`Solo ${lane.name}`}
                                        title={`Solo ${lane.name}`}
                                        aria-pressed={lane.solo}
                                        onClick={() => editLane(lane.id, { solo: !lane.solo })}
                                    >
                                        S
                                    </button>
                                )}
                            </div>

                            <div className={styles.faderBay}>
                                <FaderScale scale={CHANNEL_FADER_SCALE} />
                                <BrassVerticalFader
                                    db={gainToDb(lane.volume)}
                                    scale={CHANNEL_FADER_SCALE}
                                    ariaLabel={`${lane.name} ${isSend ? 'send level' : 'volume'}`}
                                    onChange={db => editLane(lane.id, { volume: Math.min(1.5, dbToGain(db)) })}
                                />
                                {!isSend && <ChannelLedLadder lane={lane} laneIndex={laneIndex} active={active} />}
                            </div>

                            <output className={styles.dbReadout} aria-label={`${lane.name} level`}>
                                {readout}
                            </output>
                        </div>
                    );
                })}

                <div className={styles.masterStrip} data-mixer-master="true">
                    <header className={`${styles.stripHeader} ${styles.masterHeader}`}>
                        <SlidersHorizontal size={13} className={styles.masterIcon} aria-hidden="true" />
                        <span className={styles.masterTitle}>MASTER</span>
                    </header>

                    <MasterMeterCluster
                        active={active}
                        muted={master.muted}
                        readout={master.muted ? 'MUTE' : formatFaderDb(masterTotalDb)}
                        knobsAndSwitches={
                            <>
                                <div className={styles.knobsRow}>
                                    <RotaryBrassKnob
                                        label="GAIN"
                                        ariaLabel="Master trim gain"
                                        value={master.trimDb}
                                        min={-12}
                                        max={6}
                                        step={0.5}
                                        defaultValue={0}
                                        accent="emerald"
                                        formatValue={v => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
                                        onChange={next => updateMasterConsoleSettings({ trimDb: next })}
                                    />
                                    <RotaryBrassKnob
                                        label="PAN"
                                        ariaLabel="Master stereo balance"
                                        value={master.pan}
                                        min={-1}
                                        max={1}
                                        step={0.02}
                                        defaultValue={0}
                                        bipolar
                                        accent="brass"
                                        formatValue={formatPan}
                                        onChange={next => updateMasterConsoleSettings({ pan: next })}
                                    />
                                </div>
                                <div className={styles.switchesRow}>
                                    <button
                                        type="button"
                                        className={styles.muteKey}
                                        aria-label="Mute master output"
                                        title="Mute master output"
                                        aria-pressed={master.muted}
                                        onClick={() => updateMasterConsoleSettings({ muted: !master.muted })}
                                    >
                                        M
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.soloKey}
                                        aria-label="Master mono check"
                                        title="Monitor the master in mono"
                                        aria-pressed={master.mono}
                                        onClick={() => updateMasterConsoleSettings({ mono: !master.mono })}
                                    >
                                        <span className={styles.monoLabel}>MONO</span>
                                    </button>
                                </div>
                            </>
                        }
                        faderElement={
                            <BrassVerticalFader
                                db={master.gainDb}
                                scale={MASTER_FADER_SCALE}
                                ariaLabel="Master volume"
                                onChange={db => updateMasterConsoleSettings({ gainDb: db })}
                            />
                        }
                    />
                </div>
            </div>
        </section>
    );
}

export default ArrangementConsoleMixer;

'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { AudioLines, Drum, Guitar, Mic, Music2, SlidersHorizontal, Waves } from 'lucide-react';
import type { ArrangementState, Lane } from '@/types/sonic';
import { dispatchArrangementCommand } from '@/lib/arrangement/commands';
import { flattenLanes } from '@/lib/arrangement/sessionSync';
import {
    applyLiveMasterGain,
    dbToGain,
    formatDbReadout,
    getMasterConsoleSettings,
    readArrangementLaneLevel,
    readArrangementMasterTelemetry,
    syncLiveArrangementOrbitGains,
    updateMasterConsoleSettings,
    type MasterConsoleSettings,
} from '@/lib/audio/arrangementAudioBus';
import { RotaryBrassKnob } from './RotaryBrassKnob';
import styles from './ArrangementConsoleMixer.module.css';

export interface ArrangementConsoleMixerProps {
    arrangement: ArrangementState;
    onUpdate: (next: ArrangementState) => void;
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

const DB_TICKS = ['0', '-6', '-12', '-18', '-24', '-36', '-∞'] as const;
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

/** Converts normalized fader position [0..1] (0=bottom, 1=top) to linear lane volume [0..1.5]. */
function faderPosToVolume(pos: number): number {
    const p = clamp(pos, 0, 1);
    if (p <= 0.005) return 0;
    // Map p = 0.78 -> 1.0 (0 dB), p = 1.0 -> 1.5 (+3.5 dB), curve below 0.78 feels logarithmic
    if (p >= 0.78) {
        return Number((1 + ((p - 0.78) / 0.22) * 0.5).toFixed(3));
    }
    const norm = p / 0.78;
    return Number((Math.pow(norm, 1.85)).toFixed(3));
}

function volumeToFaderPos(volume: number): number {
    const v = clamp(volume, 0, 1.5);
    if (v <= 0.001) return 0;
    if (v >= 1) {
        return clamp(0.78 + ((v - 1) / 0.5) * 0.22, 0, 1);
    }
    return clamp(Math.pow(v, 1 / 1.85) * 0.78, 0, 1);
}

function masterDbToFaderPos(db: number): number {
    const clamped = clamp(db, -60, 6);
    if (clamped <= -59.5) return 0;
    if (clamped >= 0) return 0.78 + (clamped / 6) * 0.22;
    return Math.pow((clamped + 60) / 60, 1.45) * 0.78;
}

function faderPosToMasterDb(pos: number): number {
    const p = clamp(pos, 0, 1);
    if (p <= 0.005) return -60;
    if (p >= 0.78) return Number((((p - 0.78) / 0.22) * 6).toFixed(1));
    const norm = Math.pow(p / 0.78, 1 / 1.45);
    return Number((norm * 60 - 60).toFixed(1));
}

function BrassVerticalFader({
    pos,
    ariaLabel,
    valueNow,
    min,
    max,
    step,
    valueText,
    defaultPos,
    onPosChange,
    onRangeChange,
}: {
    pos: number;
    ariaLabel: string;
    valueNow: number;
    min: number;
    max: number;
    step: number;
    valueText: string;
    defaultPos: number;
    onPosChange: (nextPos: number) => void;
    onRangeChange: (val: number) => void;
}) {
    const trackRef = useRef<HTMLDivElement>(null);

    const updateFromClientY = (clientY: number) => {
        const track = trackRef.current;
        if (!track) return;
        const rect = track.getBoundingClientRect();
        const pad = 16;
        const usable = Math.max(24, rect.height - pad * 2);
        const rel = 1 - (clientY - (rect.top + pad)) / usable;
        onPosChange(clamp(rel, 0, 1));
    };

    const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        updateFromClientY(e.clientY);
    };

    const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        updateFromClientY(e.clientY);
    };

    const handlePointerEnd = (e: PointerEvent<HTMLDivElement>) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };

    const pctBottom = clamp(pos, 0, 1) * 100;

    return (
        <div
            ref={trackRef}
            className={styles.faderTrack}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onDoubleClick={() => onPosChange(defaultPos)}
            title={`${ariaLabel}: ${valueText} (drag or double-click to reset)`}
        >
            <div className={styles.faderSlot} aria-hidden="true" />
            <div
                className={styles.faderFill}
                aria-hidden="true"
                style={{ transform: `scaleY(${clamp(pos, 0, 1).toFixed(3)})` }}
            />
            <div
                className={styles.faderCapWrap}
                aria-hidden="true"
                style={{ bottom: `calc(${pctBottom.toFixed(2)}% - 12px)` }}
            >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                    src="/models/arrange/fader-cap-brass.webp"
                    alt=""
                    draggable={false}
                    className={styles.faderCap}
                />
            </div>
            <input
                type="range"
                className={styles.srRange}
                aria-label={ariaLabel}
                aria-valuetext={valueText}
                min={min}
                max={max}
                step={step}
                value={valueNow}
                onChange={e => onRangeChange(Number(e.target.value))}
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
            const lit = level ? Math.round(Math.min(1, level.rms * 1.45) * CHANNEL_LED_COUNT) : 0;
            if (lit >= peakIndex) {
                peakIndex = lit - 1;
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
            for (const b of specs) if (b) b.style.transform = 'scaleY(0.04)';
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
            const vLit = Math.round(Math.min(1, masterLevel * 1.18) * CHANNEL_LED_COUNT);
            const lLit = telemetry ? Math.round(Math.min(1, telemetry.leftNorm * 1.2) * STEREO_LED_COUNT) : 0;
            const rLit = telemetry ? Math.round(Math.min(1, telemetry.rightNorm * 1.2) * STEREO_LED_COUNT) : 0;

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
                    const scale = Math.max(0.04, Math.min(1, smooth[i]));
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
                    <div className={styles.dbScale} aria-hidden="true">
                        {DB_TICKS.map(tick => <span key={tick}>{tick}</span>)}
                    </div>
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
                                    style={{ transform: 'scaleY(0.04)' }}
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
    onUpdate,
    active = false,
}: ArrangementConsoleMixerProps) {
    const lanes = flattenLanes(arrangement);
    const [master, setMaster] = useState<MasterConsoleSettings>(() => getMasterConsoleSettings());

    useEffect(() => {
        if (active) {
            syncLiveArrangementOrbitGains(arrangement);
            applyLiveMasterGain();
        }
    }, [arrangement, active]);

    const patchMaster = (patch: Partial<MasterConsoleSettings>) => {
        const next = updateMasterConsoleSettings(patch);
        setMaster(next);
    };

    const editLane = (laneId: string, patch: { volume?: number; pan?: number; muted?: boolean; solo?: boolean }) => {
        const res = dispatchArrangementCommand(arrangement, { type: 'edit_lane', laneId, ...patch });
        if (res.ok && res.changed) {
            onUpdate(res.arrangement);
            syncLiveArrangementOrbitGains(res.arrangement);
        }
    };

    const editLaneTrim = (laneId: string, trimDb: number) => {
        const res = dispatchArrangementCommand(arrangement, { type: 'set_lane_fx', laneId, trimDb });
        if (res.ok && res.changed) {
            onUpdate(res.arrangement);
            syncLiveArrangementOrbitGains(res.arrangement);
        }
    };

    const masterTotalDb = master.muted ? -Infinity : master.gainDb + master.trimDb;
    const formatDbValue = (db: number) => {
        if (!Number.isFinite(db) || db <= -59.5) return '-∞ dB';
        const rounded = Math.round(db * 10) / 10;
        const normalized = Math.abs(rounded) < 0.05 ? 0 : rounded;
        return `${normalized > 0 ? '+' : ''}${normalized.toFixed(1)} dB`;
    };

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
                    const faderPos = volumeToFaderPos(lane.volume);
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
                                    label="GAIN"
                                    ariaLabel={`${lane.name} gain trim`}
                                    value={trimDb}
                                    min={-24}
                                    max={12}
                                    step={0.5}
                                    defaultValue={0}
                                    accent="emerald"
                                    formatValue={v => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
                                    onChange={next => editLaneTrim(lane.id, next)}
                                />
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
                            </div>

                            <div className={styles.switchesRow}>
                                <button
                                    type="button"
                                    className={styles.muteKey}
                                    aria-label={`Mute ${lane.name}`}
                                    aria-pressed={lane.muted}
                                    onClick={() => editLane(lane.id, { muted: !lane.muted })}
                                >
                                    M
                                </button>
                                <button
                                    type="button"
                                    className={styles.soloKey}
                                    aria-label={`Solo ${lane.name}`}
                                    aria-pressed={lane.solo}
                                    onClick={() => editLane(lane.id, { solo: !lane.solo })}
                                >
                                    S
                                </button>
                            </div>

                            <div className={styles.faderBay}>
                                <div className={styles.dbScale} aria-hidden="true">
                                    {DB_TICKS.map(tick => <span key={tick}>{tick}</span>)}
                                </div>
                                <BrassVerticalFader
                                    pos={faderPos}
                                    defaultPos={0.78}
                                    ariaLabel={`${lane.name} volume`}
                                    valueNow={Number(lane.volume.toFixed(2))}
                                    min={0}
                                    max={1.5}
                                    step={0.01}
                                    valueText={readout}
                                    onPosChange={p => editLane(lane.id, { volume: faderPosToVolume(p) })}
                                    onRangeChange={v => editLane(lane.id, { volume: v })}
                                />
                                <ChannelLedLadder lane={lane} laneIndex={laneIndex} active={active} />
                            </div>

                            <output className={styles.dbReadout} aria-label={`${lane.name} level`}>
                                {readout}
                            </output>
                        </div>
                    );
                })}
            </div>

            <div className={styles.masterStrip} data-mixer-master="true">
                <header className={`${styles.stripHeader} ${styles.masterHeader}`}>
                    <SlidersHorizontal size={13} className={styles.masterIcon} aria-hidden="true" />
                    <span className={styles.masterTitle}>MASTER</span>
                </header>

                <MasterMeterCluster
                    active={active}
                    muted={master.muted}
                    readout={master.muted ? 'MUTE' : formatDbValue(masterTotalDb)}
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
                                    onChange={next => patchMaster({ trimDb: next })}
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
                                    onChange={next => patchMaster({ pan: next })}
                                />
                            </div>
                            <div className={styles.switchesRow}>
                                <button
                                    type="button"
                                    className={styles.muteKey}
                                    aria-label="Mute master output"
                                    aria-pressed={master.muted}
                                    onClick={() => patchMaster({ muted: !master.muted })}
                                >
                                    M
                                </button>
                                <button
                                    type="button"
                                    className={styles.soloKey}
                                    aria-label="Master mono check"
                                    aria-pressed={master.mono}
                                    onClick={() => patchMaster({ mono: !master.mono })}
                                >
                                    S
                                </button>
                            </div>
                        </>
                    }
                    faderElement={
                        <BrassVerticalFader
                            pos={masterDbToFaderPos(master.gainDb)}
                            defaultPos={0.78}
                            ariaLabel="Master volume"
                            valueNow={Number(master.gainDb.toFixed(1))}
                            min={-60}
                            max={6}
                            step={0.5}
                            valueText={master.muted ? 'MUTE' : formatDbValue(masterTotalDb)}
                            onPosChange={p => patchMaster({ gainDb: faderPosToMasterDb(p) })}
                            onRangeChange={db => patchMaster({ gainDb: db })}
                        />
                    }
                />
            </div>
        </section>
    );
}

export default ArrangementConsoleMixer;

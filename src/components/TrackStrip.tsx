'use client';

import { useEffect, useRef } from 'react';
import { readStudioStemLevel } from '@/lib/audio/studioMeter';
import { CHANNEL_NAMES } from '@/lib/studio/defaultTracks';
import type { InstrumentType, TrackState } from '@/types/sonic';
import styles from './StudioChannels.module.css';

export type TrackEffect = keyof NonNullable<TrackState['fx']>;

export type TrackControls = {
    onMute: (id: InstrumentType) => void;
    onSolo: (id: InstrumentType) => void;
    onVolumeChange: (id: InstrumentType, volume: number) => void;
    onTrackFx?: (id: InstrumentType, effect: TrackEffect, value: number) => void;
};

type TrackStripProps = TrackControls & {
    track: TrackState;
    routeIndex?: number;
    selected?: boolean;
    onSelect?: (id: InstrumentType) => void;
    metering?: boolean;
};

const ROUTE_NUMBERS: Record<InstrumentType, string> = {
    drums: '01',
    bass: '02',
    melody: '03',
    voice: '04',
    fx: '05',
};

function ChannelMeter({ track, metering }: { track: InstrumentType; metering: boolean }) {
    const output = useRef<HTMLOutputElement>(null);
    const fill = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        let rafId = 0;
        let lastTextAt = 0;
        let lastHadSignal: boolean | null = null;

        const renderFrame = (now: number, forceText = false) => {
            const level = metering ? readStudioStemLevel(track) : null;
            const hasSignal = Boolean(level && Number.isFinite(level.peakDbfs));

            if (fill.current) {
                const fraction = hasSignal ? Math.max(0, Math.min(1, (level!.peakDbfs + 60) / 60)) : 0;
                fill.current.style.transform = `scaleY(${fraction})`;
                fill.current.dataset.clipping = String(Boolean(hasSignal && level!.peakDbfs >= -0.5));
                fill.current.dataset.warm = String(Boolean(hasSignal && level!.peakDbfs >= -6 && level!.peakDbfs < -0.5));
            }

            if (output.current && (forceText || hasSignal !== lastHadSignal || now - lastTextAt >= 85)) {
                output.current.textContent = hasSignal ? `${level!.peakDbfs.toFixed(1)} dBFS` : '— dBFS';
                lastTextAt = now;
                lastHadSignal = hasSignal;
            }
        };

        renderFrame(performance.now(), true);
        if (!metering) return;

        const tick = (now: number) => {
            renderFrame(now, false);
            rafId = window.requestAnimationFrame(tick);
        };
        rafId = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(rafId);
    }, [track, metering]);

    return <>
        <span className={styles.meter} aria-hidden="true"><span ref={fill} /></span>
        <output aria-live="off" aria-label={`${CHANNEL_NAMES[track]} peak level`} title="Post-effects sample peak" ref={output} className={styles.peak}>— dBFS</output>
    </>;
}

export function TrackStrip({ track, routeIndex, selected, onSelect, metering = true, onMute, onSolo, onVolumeChange }: TrackStripProps) {
    const { id, name, muted, solo, volume } = track;
    const insertCode = routeIndex !== undefined ? String(routeIndex).padStart(2, '0') : ROUTE_NUMBERS[id];

    return (
        <div className={styles.strip} data-channel={id} data-selected={Boolean(selected)}>
            <span className={styles.insertBadge} aria-hidden="true">INS {insertCode}</span>
            {onSelect
                ? <button type="button" className={styles.stripName} onClick={() => onSelect(id)} aria-label={`Inspect ${name} effects`} aria-pressed={Boolean(selected)}>{name}</button>
                : <span className={styles.stripName}>{name}</span>}
            <div className={styles.switches}>
                <button type="button" data-switch="mute" aria-label={`Mute ${name}`} title={`Mute ${name}`} aria-pressed={muted} onClick={() => onMute(id)}>M</button>
                <button type="button" data-switch="solo" aria-label={`Solo ${name}`} title={`Solo ${name}`} aria-pressed={Boolean(solo)} onClick={() => onSolo(id)}>S</button>
            </div>
            <div className={styles.faderWell}>
                <input aria-label={`${name} gain`} aria-orientation="vertical" aria-valuetext={`${Math.round(volume * 100)} percent`} type="range" min="0" max="1" step="0.01" value={volume}
                    className={styles.fader} onChange={event => onVolumeChange(id, Number(event.currentTarget.value))} />
                <ChannelMeter track={id} metering={metering} />
            </div>
            <span className={styles.gainValue}>{Math.round(volume * 100)}%</span>
        </div>
    );
}

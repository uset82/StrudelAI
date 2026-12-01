import React from 'react';
import styles from './DjPrimitives.module.css';

export interface DjPreListenBadgeProps {
  label: string;
  durationSec?: number;
  peakDbfs?: number | null;
  integratedLufs?: number | null;
  isPlayingPreview: boolean;
  splitCueActive?: boolean;
  onTogglePreview: () => void;
  onApplyLive?: () => void;
}

export function formatPreListenDuration(durationSec?: number): string {
  if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec < 0) return '00:00.000';
  const totalMs = Math.round(durationSec * 1000);
  const minutes = Math.floor(totalMs / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const milliseconds = totalMs % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}`;
}

function formatPeak(peakDbfs?: number | null): string {
  if (peakDbfs === null || peakDbfs === undefined || !Number.isFinite(peakDbfs)) return '— dBFS';
  return `${peakDbfs.toFixed(1)} dBFS`;
}

function formatLufs(integratedLufs?: number | null): string {
  if (integratedLufs === null || integratedLufs === undefined || !Number.isFinite(integratedLufs)) return '— LUFS';
  return `${integratedLufs.toFixed(1)} LUFS`;
}

export function DjPreListenBadge({
  label,
  durationSec,
  peakDbfs,
  integratedLufs,
  isPlayingPreview,
  splitCueActive,
  onTogglePreview,
  onApplyLive,
}: DjPreListenBadgeProps) {
  return (
    <div
      className={styles.preListenBadge}
      role="group"
      aria-label="Pre-listen monitor"
      data-previewing={isPlayingPreview || undefined}
      data-split-cue={splitCueActive || undefined}
    >
      <span className={styles.preListenTag}>{label}</span>
      <span className={styles.preListenDuration}>{formatPreListenDuration(durationSec)}</span>
      <span className={styles.preListenPeak}>{formatPeak(peakDbfs)}</span>
      <span className={styles.preListenLufs}>{formatLufs(integratedLufs)}</span>
      {splitCueActive ? <span className={styles.preListenSplitCue}>Split cue</span> : null}
      <button
        type="button"
        className={styles.preListenToggle}
        data-playing={isPlayingPreview || undefined}
        aria-pressed={isPlayingPreview}
        aria-label={isPlayingPreview ? 'Stop pre-listen preview' : 'Start pre-listen preview'}
        onClick={onTogglePreview}
      >
        {isPlayingPreview ? 'Stop' : 'Preview'}
      </button>
      {onApplyLive ? (
        <button type="button" className={styles.preListenApply} onClick={onApplyLive}>
          Apply live
        </button>
      ) : null}
    </div>
  );
}

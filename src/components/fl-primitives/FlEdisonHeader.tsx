import React from 'react';
import styles from './FlPrimitivesExtra.module.css';

export interface FlEdisonHeaderProps {
  clipTitle: string;
  sampleRateHz?: number;
  channels?: number;
  bpm: number;
  durationSec?: number;
  displayMode: 'waveform' | 'spectral';
  onDisplayModeChange: (mode: 'waveform' | 'spectral') => void;
}

export function formatEdisonDuration(durationSec?: number): string {
  if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec < 0) {
    return '00:00.000';
  }
  const totalMs = Math.round(durationSec * 1000);
  const minutes = Math.floor(totalMs / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const milliseconds = totalMs % 1000;
  return [
    String(minutes).padStart(2, '0'),
    ':',
    String(seconds).padStart(2, '0'),
    '.',
    String(milliseconds).padStart(3, '0'),
  ].join('');
}

const DISPLAY_MODES = [
  { id: 'waveform' as const, label: 'Waveform' },
  { id: 'spectral' as const, label: 'Spectral' },
];

export function FlEdisonHeader({
  clipTitle,
  sampleRateHz,
  channels,
  bpm,
  durationSec,
  displayMode,
  onDisplayModeChange,
}: FlEdisonHeaderProps) {
  return (
    <header
      className={styles.flEdisonHeader}
      role="group"
      aria-label="Edison clip info"
    >
      <span className={styles.flEdisonTitle}>{clipTitle}</span>
      <div className={styles.flEdisonPills}>
        <span className={styles.flEdisonPill}>{sampleRateHz ?? 44100} Hz</span>
        <span className={styles.flEdisonPill}>{channels === 1 ? 'Mono' : 'Stereo'}</span>
        <span className={styles.flEdisonPill}>{bpm} BPM</span>
      </div>
      <span className={styles.flEdisonDuration}>
        {formatEdisonDuration(durationSec)}
      </span>
      <div
        className={styles.flEdisonModeToggle}
        role="group"
        aria-label="Sample display mode"
      >
        {DISPLAY_MODES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={[
              styles.flEdisonModeButton,
              displayMode === item.id ? styles.flEdisonModeButtonActive : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={displayMode === item.id}
            onClick={() => onDisplayModeChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </header>
  );
}

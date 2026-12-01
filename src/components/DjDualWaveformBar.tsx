import React from 'react';
import styles from './DjPrimitives.module.css';

export interface DjWaveformDeckSummary {
  deckId: 'A' | 'B';
  trackName: string;
  bpm: number | null;
  peaks: ReadonlyArray<number>;
  progress: number; // 0..1
  isPlaying: boolean;
}

export interface DjDualWaveformBarProps {
  deckA: DjWaveformDeckSummary;
  deckB: DjWaveformDeckSummary;
  phaseOffsetMs?: number | null;
  onSeek?: (deckId: 'A' | 'B', ratio: number) => void;
}

const MAX_PEAKS = 72;

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function formatBpm(bpm: number | null): string {
  if (bpm === null || !Number.isFinite(bpm)) return '—';
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
}

function formatPhaseOffset(offsetMs?: number | null): string {
  if (offsetMs === null || offsetMs === undefined || !Number.isFinite(offsetMs)) return '—';
  return `${offsetMs < 0 ? '−' : '+'}${Math.abs(offsetMs).toFixed(1)} ms`;
}

function DeckLane({ deck, onSeek }: { deck: DjWaveformDeckSummary; onSeek?: DjDualWaveformBarProps['onSeek'] }) {
  const progress = clampRatio(deck.progress);
  const label = `Deck ${deck.deckId} waveform, ${deck.trackName || 'no track'}, ${Math.round(progress * 100)}% ${deck.isPlaying ? 'playing' : 'paused'}`;
  const handleSeek = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    onSeek?.(deck.deckId, clampRatio(rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0));
  };
  return (
    <div className={styles.deckLane} data-deck={deck.deckId} data-playing={deck.isPlaying || undefined}>
      <div className={styles.deckHeader}>
        <span className={styles.deckTag}>DECK {deck.deckId}</span>
        <span className={styles.deckTrack}>{deck.trackName || 'No track loaded'}</span>
        <span className={styles.deckBpm}>{formatBpm(deck.bpm)} BPM</span>
      </div>
      <button type="button" className={styles.waveformButton} aria-label={label} onClick={handleSeek}>
        <span className={styles.waveformProgress} style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />
        <span className={styles.waveformPeaks} aria-hidden="true">
          {deck.peaks.slice(0, MAX_PEAKS).map((peak, index) => (
            <span key={index} className={styles.waveformPeak} style={{ height: `${Math.round(clampRatio(peak) * 100)}%` }} />
          ))}
        </span>
        <span className={styles.waveformPlayhead} style={{ left: `${progress * 100}%` }} aria-hidden="true" />
      </button>
      <div className={styles.deckFooter}>
        <span>{Math.round(progress * 100)}%</span>
        <span className={styles.deckState}>{deck.isPlaying ? 'Playing' : 'Paused'}</span>
      </div>
    </div>
  );
}

export function DjDualWaveformBar({ deckA, deckB, phaseOffsetMs, onSeek }: DjDualWaveformBarProps) {
  return (
    <div className={styles.dualWaveform} role="group" aria-label="Dual deck waveforms">
      <DeckLane deck={deckA} onSeek={onSeek} />
      <div className={styles.phaseBadge}>
        <span>Phase</span>
        <strong>{formatPhaseOffset(phaseOffsetMs)}</strong>
      </div>
      <DeckLane deck={deckB} onSeek={onSeek} />
    </div>
  );
}

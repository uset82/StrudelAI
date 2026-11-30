import React from 'react';
import styles from './FlVisualPrimitives.module.css';

export interface FlPianoRollNote {
  midi: number;
  start: number;
  duration: number;
}

export interface FlMiniPianoRollProps {
  notes: ReadonlyArray<FlPianoRollNote>;
  totalSteps?: number;
  trackLabel: string;
}

const BEAT_SPLITS = [25, 50, 75] as const;

export function FlMiniPianoRoll({
  notes,
  totalSteps = 16,
  trackLabel,
}: FlMiniPianoRollProps) {
  const safeTotal = Math.max(1, totalSteps);

  if (notes.length === 0) {
    return (
      <div
        role="img"
        aria-label={`${trackLabel} empty piano roll`}
        className={styles.pianoRollLane}
      >
        {BEAT_SPLITS.map((pct) => (
          <span key={pct} className={styles.beatGuide} style={{ left: `${pct}%` }} />
        ))}
        <span className={styles.pianoEmpty}>—</span>
      </div>
    );
  }

  const midis = notes.map((n) => n.midi);
  const minMidi = Math.min(...midis);
  const maxMidi = Math.max(...midis);
  const span = maxMidi - minMidi;

  return (
    <div
      role="img"
      aria-label={`${trackLabel} piano roll (${notes.length} notes)`}
      className={styles.pianoRollLane}
    >
      {BEAT_SPLITS.map((pct) => (
        <span key={pct} className={styles.beatGuide} style={{ left: `${pct}%` }} />
      ))}
      {notes.map((note, index) => {
        const leftPct = Math.min(98, (Math.max(0, note.start) / safeTotal) * 100);
        const widthPct = Math.max(3.5, Math.min(100 - leftPct, (Math.max(0.25, note.duration) / safeTotal) * 100));
        const topPct = span === 0 ? 42 : 14 + ((maxMidi - note.midi) / span) * 62;

        return (
          <span
            key={`${index}-${note.midi}-${note.start}`}
            className={styles.noteBar}
            style={{
              left: `${leftPct.toFixed(2)}%`,
              width: `${widthPct.toFixed(2)}%`,
              top: `${topPct.toFixed(2)}%`,
            }}
          />
        );
      })}
    </div>
  );
}

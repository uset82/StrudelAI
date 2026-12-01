import React from 'react';
import styles from './DjPrimitives.module.css';

export type DjDeckFxId = 'echo' | 'reverb' | 'flanger' | 'roll';

export interface DjEqKillClusterProps {
  deckId: 'A' | 'B';
  killLow: boolean;
  killMid: boolean;
  killHigh: boolean;
  activeFx: ReadonlyArray<DjDeckFxId>;
  onToggleKill: (band: 'low' | 'mid' | 'high') => void;
  onToggleFx: (fx: DjDeckFxId) => void;
}

const KILL_BANDS = [
  { id: 'low', label: 'Low' },
  { id: 'mid', label: 'Mid' },
  { id: 'high', label: 'High' },
] as const;

const DECK_FX = [
  { id: 'echo', label: 'Echo' },
  { id: 'reverb', label: 'Reverb' },
  { id: 'flanger', label: 'Flanger' },
  { id: 'roll', label: 'Roll' },
] as const;

export function DjEqKillCluster({
  deckId,
  killLow,
  killMid,
  killHigh,
  activeFx,
  onToggleKill,
  onToggleFx,
}: DjEqKillClusterProps) {
  const killed = { low: killLow, mid: killMid, high: killHigh };
  return (
    <div className={styles.eqCluster} role="group" aria-label={`Deck ${deckId} EQ kill and FX`}>
      <span className={styles.eqDeckTag}>DECK {deckId}</span>
      <div className={styles.eqKillRow} role="group" aria-label={`Deck ${deckId} EQ kill`}>
        {KILL_BANDS.map((band) => {
          const isKilled = killed[band.id];
          return (
            <button
              key={band.id}
              type="button"
              className={styles.eqKillButton}
              data-killed={isKilled || undefined}
              aria-pressed={isKilled}
              aria-label={`${isKilled ? 'Restore' : 'Kill'} ${band.label.toLowerCase()} band on deck ${deckId}`}
              onClick={() => onToggleKill(band.id)}
            >
              {band.label}
            </button>
          );
        })}
      </div>
      <div className={styles.eqFxRow} role="group" aria-label={`Deck ${deckId} FX`}>
        {DECK_FX.map((fx) => {
          const isActive = activeFx.includes(fx.id);
          return (
            <button
              key={fx.id}
              type="button"
              className={styles.eqFxButton}
              data-active={isActive || undefined}
              aria-pressed={isActive}
              aria-label={`${isActive ? 'Disable' : 'Enable'} ${fx.label} on deck ${deckId}`}
              onClick={() => onToggleFx(fx.id)}
            >
              {fx.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

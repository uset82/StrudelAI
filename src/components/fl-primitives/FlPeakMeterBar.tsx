import React from 'react';
import styles from './FlVisualPrimitives.module.css';

export interface FlPeakMeterBarProps {
  db: number | null;
  peakHoldDb?: number | null;
  label: string;
  wide?: boolean;
}

export function dbToMeterScale(db: number | null | undefined): number {
  if (db === null || db === undefined || !Number.isFinite(db) || db <= -60) {
    return 0;
  }
  if (db >= 0) {
    return 1;
  }
  return (db + 60) / 60;
}

function resolveMeterColor(db: number | null): string {
  if (db === null || !Number.isFinite(db)) return '#aee078';
  if (db >= -0.5) return '#f29789';
  if (db >= -6) return '#f6b765';
  return '#aee078';
}

export function FlPeakMeterBar({
  db,
  peakHoldDb,
  label,
  wide = false,
}: FlPeakMeterBarProps) {
  const scale = dbToMeterScale(db);
  const holdScale = dbToMeterScale(peakHoldDb);
  const hasSignal = db !== null && Number.isFinite(db);
  const readout = hasSignal ? `${db.toFixed(1)} dBFS` : '— dBFS';
  const trackClass = wide
    ? `${styles.meterTrack} ${styles.meterTrackWide}`
    : styles.meterTrack;

  return (
    <div className={styles.meterWrap} aria-label={`${label} peak meter ${readout}`}>
      <span className={styles.meterLabel}>{label}</span>
      <div className={trackClass}>
        <div
          className={styles.meterFill}
          style={{
            transform: `scaleY(${scale})`,
            backgroundColor: resolveMeterColor(db),
          }}
        />
        {holdScale > 0 && (
          <div
            className={styles.meterPeakHold}
            style={{ transform: `scaleY(${holdScale})` }}
          />
        )}
      </div>
      <span className={styles.meterReadout}>{readout}</span>
    </div>
  );
}

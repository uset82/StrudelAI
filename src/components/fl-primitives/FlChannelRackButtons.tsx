import React from 'react';
import styles from './FlPrimitivesExtra.module.css';

export interface FlChannelRackButtonsProps {
  routeNumber: number;
  channelName: string;
  selected: boolean;
  muted: boolean;
  volumePercent: number;
  hasSampleWarning?: boolean;
  hasDraft?: boolean;
  onSelect: () => void;
  onToggleMute?: () => void;
}

export function FlChannelRackButtons({
  routeNumber,
  channelName,
  selected,
  muted,
  volumePercent,
  hasSampleWarning,
  hasDraft,
  onSelect,
  onToggleMute,
}: FlChannelRackButtonsProps) {
  const routeLabel = String(routeNumber).padStart(2, '0');
  const channelClasses = [styles.flChannelButton, selected ? styles.flChannelSelected : '']
    .filter(Boolean)
    .join(' ');
  const muteLedClasses = [
    styles.flChannelMuteLed,
    muted ? styles.flChannelMuteLedMuted : styles.flChannelMuteLedLive,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={styles.flChannelRow}
      role="group"
      aria-label={`Channel ${routeLabel}`}
    >
      <button
        type="button"
        className={muteLedClasses}
        aria-label={`Mute ${channelName}`}
        aria-pressed={muted}
        onClick={onToggleMute}
      />
      <span className={styles.flChannelVolume}>{Math.round(volumePercent)}%</span>
      <span className={styles.flChannelRoute}>{routeLabel}</span>
      {selected ? (
        <span className={styles.flChannelSelection} aria-hidden="true" />
      ) : null}
      <button
        type="button"
        className={channelClasses}
        aria-label={`Select ${channelName} source`}
        aria-pressed={selected}
        data-sample-warning={hasSampleWarning || undefined}
        onClick={onSelect}
      >
        {channelName}
      </button>
      {hasDraft && <span className={styles.flChannelDraftBadge}>Draft</span>}
    </div>
  );
}

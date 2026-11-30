import React from 'react';
import styles from './FlPrimitivesExtra.module.css';

export interface FlFxSlotBadgeProps {
  slotIndex: number;
  name: string;
  valueText: string;
  active: boolean;
  children?: React.ReactNode;
}

export function FlFxSlotBadge({
  slotIndex,
  name,
  valueText,
  active,
  children,
}: FlFxSlotBadgeProps) {
  return (
    <div
      className={styles.flFxSlotRow}
      role="group"
      aria-label={`Slot ${slotIndex}`}
    >
      <span className={`${styles.flFxSlotIndex} ${styles.flMuted}`}>
        Slot {String(slotIndex).padStart(2, '0')}
      </span>
      <span
        className={`${styles.flFxSlotLed} ${active ? styles.flGreen : styles.flEdge}`}
        data-active={active}
        aria-hidden="true"
      />
      <span className={`${styles.flFxSlotLabel} ${styles.flText}`}>{name}</span>
      {children ? <span className={styles.flFxSlotControl}>{children}</span> : null}
      <span className={styles.flFxSlotValue}>{valueText}</span>
    </div>
  );
}

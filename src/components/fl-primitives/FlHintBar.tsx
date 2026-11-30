import React from 'react';
import styles from './FlPrimitivesExtra.module.css';

export interface FlHintBarProps {
  mode: 'PAT' | 'SONG';
  onModeChange: (mode: 'PAT' | 'SONG') => void;
  hintText?: string;
  shortcutHint?: string;
}

const MODES = [
  {
    id: 'PAT' as const,
    hint: 'Audition the channel pattern',
    activeClass: styles.flHintButtonActive,
  },
  {
    id: 'SONG' as const,
    hint: 'Play the Playlist arrangement',
    activeClass: styles.flHintButtonSongActive,
  },
];

export function FlHintBar({
  mode,
  onModeChange,
  hintText,
  shortcutHint,
}: FlHintBarProps) {
  return (
    <div className={styles.flHintBar}>
      <div role="group" aria-label="Transport mode">
        {MODES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={[styles.flHintButton, mode === item.id ? item.activeClass : '']
              .filter(Boolean)
              .join(' ')}
            data-hint={item.hint}
            data-shortcut="L"
            aria-pressed={mode === item.id}
            onClick={() => onModeChange(item.id)}
          >
            {item.id}
          </button>
        ))}
      </div>
      <div className={styles.flHintReadout}>
        <span className={styles.flHintText}>{hintText || ''}</span>
        {shortcutHint ? <kbd className={styles.flHintKbd}>{shortcutHint}</kbd> : null}
      </div>
    </div>
  );
}

import React from 'react';
import styles from './DjPrimitives.module.css';

export interface DjMobileCrossfaderDockProps {
  crossfader: number; // -1..1
  deckAPlaying: boolean;
  deckBPlaying: boolean;
  cueDeck: 'A' | 'B' | null;
  chatOpen?: boolean;
  onCrossfaderChange: (value: number) => void;
  onTogglePlay: (deckId: 'A' | 'B') => void;
  onToggleCue: (deckId: 'A' | 'B') => void;
  onToggleChat?: () => void;
}

function clampCrossfader(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(-1, value));
}

function crossfaderReadout(value: number): string {
  if (value === 0) return 'CENTER';
  return value < 0 ? `A ${Math.round(Math.abs(value) * 100)}%` : `B ${Math.round(value * 100)}%`;
}

type DeckButtonsProps = {
  deckId: 'A' | 'B';
  playing: boolean;
  cueActive: boolean;
  onTogglePlay: (deckId: 'A' | 'B') => void;
  onToggleCue: (deckId: 'A' | 'B') => void;
};

function DeckButtons({ deckId, playing, cueActive, onTogglePlay, onToggleCue }: DeckButtonsProps) {
  return (
    <div className={styles.dockDeck} data-deck={deckId} data-playing={playing || undefined}>
      <button type="button" className={styles.dockPlay} data-playing={playing || undefined}
        aria-pressed={playing} aria-label={`${playing ? 'Pause' : 'Play'} deck ${deckId}`}
        onClick={() => onTogglePlay(deckId)}>{deckId}</button>
      <button type="button" className={styles.dockCue} data-cue-active={cueActive || undefined}
        aria-pressed={cueActive} aria-label={`Cue deck ${deckId}`}
        onClick={() => onToggleCue(deckId)}>CUE</button>
    </div>
  );
}

export function DjMobileCrossfaderDock({
  crossfader, deckAPlaying, deckBPlaying, cueDeck, chatOpen,
  onCrossfaderChange, onTogglePlay, onToggleCue, onToggleChat,
}: DjMobileCrossfaderDockProps) {
  const value = clampCrossfader(crossfader);
  const readout = crossfaderReadout(value);
  return (
    <div className={styles.mobileDock} role="group" aria-label="Mobile DJ dock">
      <DeckButtons deckId="A" playing={deckAPlaying} cueActive={cueDeck === 'A'}
        onTogglePlay={onTogglePlay} onToggleCue={onToggleCue} />
      <div className={styles.dockMix}>
        <input type="range" className={styles.dockCrossfaderInput} min={-1} max={1} step={0.01}
          value={value} aria-label="Crossfader" aria-valuetext={readout}
          onChange={(event) => onCrossfaderChange(Number(event.target.value))} />
        <span className={styles.dockCrossfaderReadout} data-centered={value === 0 || undefined}>{readout}</span>
      </div>
      <DeckButtons deckId="B" playing={deckBPlaying} cueActive={cueDeck === 'B'}
        onTogglePlay={onTogglePlay} onToggleCue={onToggleCue} />
      {onToggleChat ? (
        <button type="button" className={styles.dockChat} data-chat-open={Boolean(chatOpen) || undefined}
          aria-pressed={Boolean(chatOpen)} onClick={onToggleChat}>Chat</button>
      ) : null}
    </div>
  );
}

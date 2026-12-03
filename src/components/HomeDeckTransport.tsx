'use client';

import { useEffect, useId, useState } from 'react';
import { leaveHomeVoice, pressHomeVoicePad } from '@/lib/studio/homeVoiceSession';
import { ChevronDown, Circle, Download, Play, Square } from 'lucide-react';
import {
    WORKSTATION_BAR_OPTIONS, WORKSTATION_KEYS, useWorkstationStore, type OledTab,
} from '@/store/useWorkstationStore';
import '@/styles/optical-key.css';
import styles from './HomeDeckTransport.module.css';

const VIEWS: { id: OledTab; label: string }[] = [
    { id: 'code', label: 'Code' },
    { id: 'mix', label: 'Mix' },
    { id: 'arrange', label: 'Arrange' },
    { id: 'garden', label: 'Garden' },
];
const opticalKey = 'optical-key optical-key--tab';

function DeckMenu({ id, isCueing }: { id: string; isCueing: boolean }) {
    const bpm = useWorkstationStore(state => state.bpm);
    const key = useWorkstationStore(state => state.musicalKey);
    const bars = useWorkstationStore(state => state.bars);
    const view = useWorkstationStore(state => state.oledTab);
    const isRecording = useWorkstationStore(state => state.isRecording);
    const recordedBlobUrl = useWorkstationStore(state => state.recordedBlobUrl);
    const [bpmDraft, setBpmDraft] = useState<string | null>(null);
    const applyTempo = (nextBpm: number) => {
        if (Number.isFinite(nextBpm) && nextBpm !== bpm) useWorkstationStore.getState().setBpm(nextBpm);
        setBpmDraft(null);
    };

    return <div id={id} className={styles.menu} popover="auto" role="dialog" aria-label="Deck controls">
        <fieldset className={styles.group}>
            <legend>LCD view</legend>
            <div className={styles.views}>
                {VIEWS.map(({ id: viewId, label }) => <button key={viewId} type="button" className={opticalKey}
                    aria-label={`${label.toUpperCase()} view`} aria-pressed={viewId === view}
                    onClick={() => useWorkstationStore.getState().setOledTab(viewId)}>{label}</button>)}
            </div>
        </fieldset>

        <fieldset className={styles.group}>
            <legend>Settings</legend>
            <div className={styles.settings}>
                <label className={styles.field}>
                    <span>BPM</span>
                    <input type="number" min={40} max={240} value={bpmDraft ?? bpm} aria-label="Deck tempo in beats per minute"
                        onChange={event => setBpmDraft(event.currentTarget.value)}
                        onBlur={event => applyTempo(event.currentTarget.valueAsNumber)}
                        onKeyDown={event => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                applyTempo(event.currentTarget.valueAsNumber);
                            }
                        }}/>
                </label>

                <label className={styles.field}>
                    <span>Key</span>
                    <select value={key} aria-label="Deck key"
                        onChange={event => useWorkstationStore.getState().setMusicalKey(event.currentTarget.value)}>
                        {!WORKSTATION_KEYS.some(option => option === key) && <option value={key}>{key}</option>}
                        {WORKSTATION_KEYS.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                </label>

                <label className={styles.field}>
                    <span>Bars</span>
                    <select value={bars} aria-label="Deck bars"
                        onChange={event => useWorkstationStore.getState().setBars(Number(event.currentTarget.value))}>
                        {!WORKSTATION_BAR_OPTIONS.some(option => option === bars) && <option value={bars}>{bars}</option>}
                        {WORKSTATION_BAR_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                </label>
            </div>
            <div className={styles.recording}>
                <button type="button" className={isRecording ? `${opticalKey} optical-key--alive` : opticalKey}
                    aria-pressed={isRecording} disabled={isCueing && !isRecording}
                    onClick={() => void useWorkstationStore.getState().toggleRecord()}>
                    <Circle aria-hidden="true" fill="currentColor" />{isRecording ? 'Stop recording' : 'Record'}
                </button>
                {recordedBlobUrl && <a className={opticalKey} href={recordedBlobUrl} download="strudel-take.webm"
                    aria-label="Download the recorded take"><Download aria-hidden="true" />Download</a>}
            </div>
        </fieldset>
    </div>;
}

export function HomeDeckTransport() {
    const deckMenuId = useId();
    useEffect(() => {
        window.addEventListener('aether:workstation-voice-pad', pressHomeVoicePad);
        window.addEventListener('pagehide', leaveHomeVoice);
        return () => {
            window.removeEventListener('aether:workstation-voice-pad', pressHomeVoicePad);
            window.removeEventListener('pagehide', leaveHomeVoice);
            leaveHomeVoice();
        };
    }, []);
    const isPlaying = useWorkstationStore(state => state.isPlaying);
    const isCueing = useWorkstationStore(state => state.isCueing);
    const play = useWorkstationStore(state => state.play);
    const stop = useWorkstationStore(state => state.stop);

    return <div className={styles.toolbar} role="group" aria-label="Deck transport" data-testid="home-deck-transport"
        data-state={isPlaying ? 'playing' : isCueing ? 'cueing' : 'idle'}>
        <button type="button" className={opticalKey} disabled={isPlaying || isCueing} onClick={() => void play()}>
            <Play aria-hidden="true" />Play
        </button>
        <button type="button" className={opticalKey} disabled={!isPlaying && !isCueing} onClick={stop}>
            <Square aria-hidden="true" />Stop
        </button>
        <button type="button" className={opticalKey} popoverTarget={deckMenuId} aria-haspopup="dialog">
            Deck<ChevronDown aria-hidden="true" />
        </button>
        <DeckMenu id={deckMenuId} isCueing={isCueing} />
    </div>;
}

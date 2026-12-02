'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { useWorkstationStore } from '@/store/useWorkstationStore';
import {
    applyHomeVoiceEffects, leaveHomeVoice, recordHomeVoice, stopHomeVoiceRecording,
    useHomeVoiceSession, type HomeVoiceEffects,
} from '@/lib/studio/homeVoiceSession';
import styles from './HomeVoiceControls.module.css';

const key = 'optical-key optical-key--tab';
const effectControls = [
    { id: 'pitch', label: 'Pitch', min: -12, max: 12, step: 1 },
    { id: 'delay', label: 'Delay', min: 0, max: 1, step: 0.01 },
    { id: 'reverb', label: 'Reverb', min: 0, max: 1, step: 0.01 },
] as const;

function VoiceEffects({ effects }: { effects: HomeVoiceEffects }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [draft, setDraft] = useState(effects);
    return <>
        <button type="button" className={key} onClick={() => { setDraft(effects); dialog.current?.showModal(); }}>Voice effects</button>
        <dialog ref={dialog} className={styles.dialog} aria-label="Voice effects">
            <form method="dialog" onSubmit={event => {
                if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'apply') void applyHomeVoiceEffects(draft);
            }}>
                <h2>Voice effects</h2>
                {effectControls.map(({ id, label, ...range }) => <label key={id}>
                    <span>{label}</span>
                    <input type="range" {...range} value={draft[id]}
                        onChange={event => setDraft({ ...draft, [id]: event.currentTarget.valueAsNumber })}/>
                    <output>{id === 'pitch' ? `${draft[id]} st` : `${Math.round(draft[id] * 100)}%`}</output>
                </label>)}
                <footer><button className={key} value="cancel">Cancel</button>
                    <button className="optical-key optical-key--commit" value="apply">Apply effects</button></footer>
            </form>
        </dialog>
    </>;
}

export function HomeVoiceControls() {
    const { phase, started, error, take } = useHomeVoiceSession();
    const selected = useWorkstationStore(state => state.selectedStem);
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        if (phase !== 'recording') return;
        const tick = () => setSeconds(Math.floor((performance.now() - started) / 1000));
        const timer = window.setInterval(tick, 200);
        return () => window.clearInterval(timer);
    }, [phase, started]);
    if (phase === 'idle' && !error && !(selected === 'voice' && take)) return null;
    return <div className={styles.strip} role="group" aria-label="Voice take" data-voice-phase={phase}>
        {phase === 'requesting' && <><span role="status">Waiting for microphone…</span>
            <button className={key} onClick={leaveHomeVoice}>Cancel</button></>}
        {phase === 'recording' && <><Mic size={16} aria-hidden="true"/>
            <span>Recording <time>{seconds}s</time></span>
            <button className="optical-key optical-key--alive" aria-label="Stop voice recording" onClick={stopHomeVoiceRecording}><Square size={14}/> Stop</button></>}
        {phase === 'processing' && <span role="status">Preparing voice sample…</span>}
        {phase === 'idle' && <>
            {error && <span role="alert">{error}</span>}
            {take && <VoiceEffects effects={take.effects}/>}
            <button className={key} onClick={() => void recordHomeVoice()}>{take ? 'Record again' : 'Retry microphone'}</button>
            {take && <a className={key} href={take.wavUrl} download="voice-take.wav">Download WAV</a>}
        </>}
    </div>;
}

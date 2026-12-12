'use client';
import { useEffect, useRef, useState } from 'react';
import { checkVoiceSafety } from '@/lib/voice-synthesizer/safety';
import type { SpeechProvenance } from '@/lib/voice-synthesizer/takeEdits';

const voices = { af_heart: 'Heart · US', af_bella: 'Bella · US', am_michael: 'Michael · US', bf_emma: 'Emma · UK', bm_george: 'George · UK' };
export function VoiceSpeechGenerator({ text, active, onGenerated, recipe, onEdit }: {
    text: string; active: boolean; onGenerated: (wav: Blob, recipe: SpeechProvenance) => Promise<void>;
    recipe?: SpeechProvenance; onEdit: (text: string) => void;
}) {
    const worker = useRef<Worker | null>(null);
    const [voice, setVoice] = useState('af_heart');
    const [speed, setSpeed] = useState(1);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    // Reset on deactivation before rendering the controls. Keep the chosen voice and speed.
    if (!active && (busy || status)) {
        setBusy(false);
        setStatus('');
    }
    useEffect(() => () => { worker.current?.terminate(); worker.current = null; }, [active]);
    const stop = () => { worker.current?.terminate(); worker.current = null; setBusy(false); };
    function generate() {
        const phrase = text.trim();
        if (!phrase || worker.current || !active) return;
        const safety = checkVoiceSafety('', phrase);
        if (!safety.approved) { setStatus(safety.reason || 'Choose another text.'); return; }
        try {
            const job = new Worker('/worklets/voice/speech.mjs', { type: 'module' });
            worker.current = job;
            setBusy(true); setStatus('Loading the English voice model on this device…');
            const fail = (message: string) => { if (job === worker.current) { stop(); setStatus(message); } };
            job.onerror = () => fail('Speech engine could not load. Check the model connection and retry.');
            job.onmessage = async ({ data }) => {
                if (job !== worker.current) return;
                if (data.error) { fail('Speech generation failed. ' + data.error); return; }
                if (data.wav instanceof Blob) {
                    try {
                        await onGenerated(data.wav, { text: phrase, voice, speed });
                        if (job === worker.current) { stop(); setStatus('Speech rendered.'); }
                    } catch (error) { fail(error instanceof Error ? error.message : 'Could not save speech.'); }
                } else if (data.synthesizing) setStatus('Synthesizing English speech on this device…');
                else if (Number.isFinite(data.progress)) setStatus('Loading ' + data.file + ' · ' + data.progress + '%');
            };
            job.postMessage({ text: phrase, voice, speed });
        } catch { stop(); setStatus('This browser could not start the speech worker.'); }
    }
    return <div className="voice-tool">
        <label>English voice <select aria-label="Kokoro English voice" value={voice} onChange={e => setVoice(e.target.value)}>
            {Object.entries(voices).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>Speech speed <input type="range" min=".6" max="1.5" step=".05" value={speed} onChange={e => setSpeed(+e.target.value)}/> {speed.toFixed(2)}×</label>
        {recipe && <button type="button" onClick={() => { onEdit(recipe.text); setVoice(recipe.voice); setSpeed(recipe.speed); }}>Edit selected transcript</button>}
        <button type="button" disabled={busy || !text.trim() || text.trim().length > 500} onClick={generate}>Generate speech clip</button>
        {busy && <button type="button" onClick={() => { stop(); setStatus('Speech generation canceled.'); }}>Cancel speech</button>}
        <small>On-device Kokoro · English · 500 characters · first use downloads the model</small>
        {status && <output role="status">{status}</output>}
    </div>;
}

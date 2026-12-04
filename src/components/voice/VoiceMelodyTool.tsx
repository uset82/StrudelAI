'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { melodyInstruments, melodyPhraseBars, melodyRate, writeMelodyPattern, type MelodyInstrument, type MelodyNote } from '@/lib/voice-synthesizer/melody';
import { updateAudioLayer } from '@/lib/strudel/engine';

export type VoiceMelodyDestination = (destination: 'garden' | 'arrange', code: string, bars: number) => string;
export function VoiceMelodyTool({ blob, active, bpm, duration, unlock, send, trigger }: {
    blob?: Blob; active: boolean; bpm: number; duration: number; unlock: () => Promise<boolean>; send: VoiceMelodyDestination;
    trigger: RefObject<((instrument?: MelodyInstrument) => void) | null>;
}) {
    const [instrument, setInstrument] = useState<MelodyInstrument>('Electric guitar');
    const [method, setMethod] = useState('basic'), [start, setStart] = useState(0);
    const [code, setCode] = useState(''), [bars, setBars] = useState(1);
    const [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [playing, setPlaying] = useState(false);
    const job = useRef<Worker | null>(null), generation = useRef(0);
    const playingRef = useRef(false), auditionId = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const result = useRef<{ notes: MelodyNote[]; bpm: number; seconds: number } | null>(null);
    function stop() {
        auditionId.current++; clearTimeout(timer.current);
        if (playingRef.current) void updateAudioLayer('voice-melody', 'silence').catch(() => {});
        playingRef.current = false; setPlaying(false);
    }
    function cancel() { generation.current++; job.current?.terminate(); job.current = null; setBusy(false); }
    useEffect(() => () => { cancel(); stop(); }, [active, bpm, blob]);
    function write(notes: MelodyNote[], tempo: number, seconds: number, sound: MelodyInstrument) {
        const data = writeMelodyPattern(notes, tempo, seconds, sound);
        setCode(data.code); setBars(data.bars);
    }
    async function analyze(sound = instrument) {
        if (!blob || busy || !active || start >= duration) return;
        cancel(); stop(); const token = generation.current;
        result.current = null; setBusy(true); setCode(''); setInstrument(sound); setStatus('Decoding the selected phrase…');
        try {
            const decoder = new OfflineAudioContext(1, 1, melodyRate);
            const source = await decoder.decodeAudioData(await blob.arrayBuffer());
            if (generation.current !== token) return;
            const offset = Math.floor(start * melodyRate);
            const count = Math.min(source.length - offset, Math.round(melodyRate * melodyPhraseBars * 240 / bpm));
            if (count < 1024) throw Error('Choose a longer phrase.');
            const samples = new Float32Array(count);
            for (let ch = 0; ch < source.numberOfChannels; ch++) {
                const buffer = source.getChannelData(ch);
                for (let i = 0; i < count; i++) samples[i] += buffer[offset + i] / source.numberOfChannels;
            }
            const worker = new Worker('/worklets/voice/vendor/melody.mjs', { type: 'module' }); job.current = worker;
            const fail = (message: string) => { if (token === generation.current) { cancel(); setStatus(message); } };
            worker.onerror = () => fail('Could not load the local pitch detector.');
            worker.onmessage = ({ data }) => {
                if (token !== generation.current) return;
                if (data.error) { fail(data.error); return; }
                if (!data.notes) { setStatus('Analyzing locally · ' + data.progress + '%'); return; }
                try {
                    write(data.notes, bpm, count / melodyRate, sound);
                    result.current = { notes: data.notes, bpm, seconds: count / melodyRate };
                    setStatus(data.notes.length + ' detected notes · ' + bpm + ' BPM · sixteenth-note grid'); cancel();
                } catch (error) { fail(error instanceof Error ? error.message : 'No melody found.'); }
            };
            setStatus('Analyzing the phrase on this device…'); worker.postMessage({ samples, method }, [samples.buffer]);
        } catch (error) { if (token === generation.current) { cancel(); setStatus(error instanceof Error ? error.message : 'Analysis failed.'); } }
    }
    useEffect(() => { trigger.current = sound => { void analyze(sound); }; return () => { trigger.current = null; }; });
    async function audition() {
        const checked = validateStrudelDraft(code);
        if (!checked.ok) { setStatus(checked.diagnostics[0].message); return; }
        stop(); const id = auditionId.current;
        try {
            if (!await unlock() || auditionId.current !== id) return;
            playingRef.current = true; setPlaying(true);
            await updateAudioLayer('voice-melody', checked.code);
            if (id === auditionId.current) timer.current = setTimeout(stop, bars * 240000 / bpm);
        } catch (error) { if (id === auditionId.current) { stop(); setStatus(error instanceof Error ? error.message : 'Audition failed.'); } }
    }
    function transfer(destination: 'garden' | 'arrange') {
        try {
            const checked = validateStrudelDraft(code);
            if (!checked.ok) throw Error(checked.diagnostics[0].message);
            stop(); setStatus(send(destination, checked.code, bars));
        } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not send melody.'); }
    }
    return <details className="voice-tool" open={code || busy ? true : undefined}><summary>Voice to Strudel</summary>
        <label>Instrument <select value={instrument} disabled={busy} onChange={e => {
            const sound = e.target.value as MelodyInstrument; setInstrument(sound); stop();
            const take = result.current; if (take) write(take.notes, take.bpm, take.seconds, sound);
        }}>{Object.keys(melodyInstruments).map(name => <option key={name}>{name}</option>)}</select></label>
        <label>Detector <select value={method} onChange={e => setMethod(e.target.value)}><option value="basic">Basic Pitch</option><option value="yin">PitchFinder · single voice</option></select></label>
        <label>Phrase start (seconds) <input type="number" min="0" max={duration} step=".1" value={start} onChange={e => setStart(Math.max(0, Number(e.target.value) || 0))}/></label>
        <small>Up to four bars from the phrase start at {bpm} BPM.</small>
        <button type="button" disabled={busy || !blob || start >= duration} onClick={() => void analyze()}>Transcribe melody</button>
        {busy && <button type="button" onClick={() => { cancel(); setStatus('Analysis canceled.'); }}>Cancel analysis</button>}
        {code !== '' || result.current ? <><label>Melody code<textarea maxLength={4096} value={code} onChange={e => { stop(); setCode(e.target.value); }}/></label>
        <button type="button" onClick={playing ? stop : () => void audition()}>{playing ? 'Stop melody' : 'Audition melody'}</button>
        <button type="button" onClick={() => transfer('arrange')}>Send melody to Arrange</button>
        <button type="button" onClick={() => transfer('garden')}>Send melody to Garden</button></> : null}
        <output role="status">{status}</output>
    </details>;
}

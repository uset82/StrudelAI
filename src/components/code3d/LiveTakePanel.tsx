'use client';

import { useState, useSyncExternalStore } from 'react';
import type { InstrumentType } from '@/types/sonic';
import type { LiveReceipt, LiveTake } from '@/lib/studio/liveTake';
import type { TakeArchive } from '@/lib/studio/takeArchive';
import { triggerFileDownload } from '@/lib/arrangement/arrangementExport';
import { CODE_STEMS } from '@/lib/studio/codeMixerRouting';
import styles from './LiveTakePanel.module.css';

export type TakeSetup = { bars: number; tailSeconds: number; sections: { bar: number; name: string }[] };
export type TakeGrid = 'next_bar' | 'next_phrase';
export type TakeMove =
    | { type: 'edit'; grid: TakeGrid; label: string }
    | { type: 'gate'; grid: TakeGrid; track: InstrumentType; control: 'mute' | 'solo'; enabled: boolean }
    | { type: 'ramp'; grid: TakeGrid; track: InstrumentType; from: number; to: number; bars: number };

function readSections(text: string, endBar: number) {
    const result = text.split('\n').filter(line => line.trim()).map(line => {
        const match = line.trim().match(/^(\d+)\s+(.+)$/);
        if (!match) throw Error('Enter each section as its first bar followed by its name.');
        return { bar: Number(match[1]), name: match[2].trim() };
    });
    if (result.some((s, i) => s.bar < 1 || s.bar > endBar || (i > 0 && s.bar <= result[i - 1].bar))) {
        throw Error('Section bars must be in ascending order and within the take.');
    }
    return result;
}

export function LiveTakePanel({ take, archive, onStart, onMove, onExport, masterRecording, takeBpm }: {
    take: LiveTake; onStart(config: TakeSetup): Promise<void>; onMove(move: TakeMove): LiveReceipt;
    archive: TakeArchive; onExport(): void; masterRecording: boolean; takeBpm: number;
}) {
    const snap = useSyncExternalStore(take.subscribe, take.snapshot, take.snapshot);
    const savedTakes = useSyncExternalStore(archive.subscribe, archive.snapshot, archive.snapshot);
    const [savedId, setSavedId] = useState('');
    const [lastMove, setLastMove] = useState('');
    const moveReceipt = lastMove ? take.receipt(lastMove) : undefined;
    const selected = savedTakes.find(item => item.takeId === savedId) ?? savedTakes[0];
    const [bars, setBars] = useState(208);
    const [tail, setTail] = useState(2);
    const [sections, setSections] = useState('');
    const [grid, setGrid] = useState<TakeGrid>('next_bar');
    const [track, setTrack] = useState<InstrumentType>('bass');
    const [moveKind, setMoveKind] = useState('ramp');
    const [from, setFrom] = useState(0.44);
    const [to, setTo] = useState(1);
    const [rampBars, setRampBars] = useState(2);
    const [label, setLabel] = useState('');
    const [error, setError] = useState('');
    const [starting, setStarting] = useState(false);
    const active = snap.state === 'running' || snap.state === 'tail';
    const showCurrentLog = Boolean(snap.takeId && (active || !savedTakes.some(item => item.takeId === snap.takeId)));
    const downloadSaved = async (audio: boolean) => {
        if (!selected) return;
        try {
            const files = await archive.get(selected.takeId);
            if (audio && files.audio) triggerFileDownload(files.audio, files.filename);
            else if (!audio) triggerFileDownload(JSON.stringify(files.log, null, 2), 'take-' + selected.takeId.slice(0,8) + '-ledger.json', 'application/json');
            setError('');
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not read the saved take.'); }
    };
    const start = async () => {
        setError(''); setLastMove(''); setStarting(true);
        try {
            if (!Number.isInteger(bars) || bars < 1 || bars > 4096 || !Number.isFinite(tail) || tail < 0 || tail > 60) {
                throw Error('Use 1-4096 bars and a tail between 0 and 60 seconds.');
            }
            await onStart({ bars, tailSeconds: tail, sections: readSections(sections, bars) });
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not start the take.');
        } finally {
            setStarting(false);
        }
    };
    const arm = (move: TakeMove) => {
        setError('');
        try {
            if (move.type === 'ramp' && (![move.from, move.to].every(x => Number.isFinite(x) && x >= 0 && x <= 1)
                || !Number.isInteger(move.bars) || move.bars < 1 || move.bars > 64)) {
                throw Error('Use gains from 0 to 1 and a ramp of 1-64 bars.');
            }
            setLastMove(onMove(move).requestId);
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not arm the change.'); }
    };
    return <details className={styles.panel} data-live-take={snap.state}>
        <summary aria-label="Live take controls">
            <strong>Live take</strong>
            <span>{takeBpm} BPM</span>
            {snap.takeId && <><span>Bar {snap.bar} / {snap.endBar}</span><span>{snap.section}</span></>}
            <span data-recording={masterRecording || undefined}>{masterRecording ? 'Recording' : snap.state === 'ended' ? 'Ended' : 'Standby'}</span>
            {snap.next && <span>Armed · {snap.next.label} · bar {snap.next.targetBar}</span>}
        </summary>
        <div className={styles.controls}>
            <div className={styles.row}>
                <label>Length (bars)<input type="number" min={1} max={4096} value={bars} disabled={active || starting} onChange={e => setBars(e.target.valueAsNumber)}/></label>
                <label>Echo tail (s)<input type="number" min={0} max={60} step={0.1} value={tail} disabled={active || starting} onChange={e => setTail(e.target.valueAsNumber)}/></label>
                <label>Section map<textarea rows={2} placeholder={'1 Intro\n17 First drop'} value={sections} disabled={active || starting} onChange={e => setSections(e.target.value)}/></label>
                <button type="button" className={'optical-key ' + (active ? 'optical-key--alive' : 'optical-key--commit')} disabled={starting || (!active && masterRecording)} onClick={() => active ? take.stop() : void start()}>{active ? 'Stop and save take' : 'Start recorded take'}</button>
                {showCurrentLog && <button type="button" className="optical-key optical-key--secondary" onClick={onExport}>Download take log</button>}
            </div>
            {snap.state === 'running' && <div className={styles.row}>
                <label>Change on<select value={grid} onChange={e => setGrid(e.target.value as TakeGrid)}><option value="next_bar">Next bar</option><option value="next_phrase">Next 8-bar phrase</option></select></label>
                <label>Edit label<input type="text" maxLength={80} placeholder="Tunnel answer" value={label} onChange={e => setLabel(e.target.value)}/></label>
                <button type="button" className="optical-key optical-key--secondary" onClick={() => arm({type:'edit', grid, label:label.trim() || 'Editor change'})}>Arm editor change</button>
                <label>Fader<select value={track} onChange={e => setTrack(e.target.value as InstrumentType)}>{CODE_STEMS.map(id => <option key={id} value={id}>{id}</option>)}</select></label>
                <label>Mix change<select value={moveKind} onChange={e => setMoveKind(e.target.value)}>
                    <option value="ramp">Fader ramp</option><option value="mute">Mute</option><option value="unmute">Unmute</option>
                    <option value="solo">Solo</option><option value="unsolo">Clear solo</option>
                </select></label>
                {moveKind === 'ramp' ? <><label>From<input type="number" min={0} max={1} step=".01" value={from} onChange={e => setFrom(e.target.valueAsNumber)}/></label>
                <label>To<input type="number" min={0} max={1} step=".01" value={to} onChange={e => setTo(e.target.valueAsNumber)}/></label>
                <label>Ramp bars<input type="number" min={1} max={64} value={rampBars} onChange={e => setRampBars(e.target.valueAsNumber)}/></label>
                <button type="button" className="optical-key optical-key--secondary" onClick={() => arm({type:'ramp', grid, track, from, to, bars:rampBars})}>Arm fader ramp</button></> :
                    <button type="button" className="optical-key optical-key--secondary" onClick={() => arm({type:'gate', grid, track,
                        control: moveKind === 'mute' || moveKind === 'unmute' ? 'mute' : 'solo', enabled: moveKind === 'mute' || moveKind === 'solo'})}>
                        Arm {moveKind === 'unsolo' ? 'clear solo' : moveKind}
                    </button>}
            </div>}
            {selected && <div className={styles.row}>
                <label>Saved take<select aria-label="Saved take" value={selected.takeId} onChange={event => setSavedId(event.target.value)}>
                    {savedTakes.map(item => <option value={item.takeId} key={item.takeId}>{new Date(item.savedAt).toLocaleString()} · {item.takeId.slice(0,8)}</option>)}
                </select></label>
                <button type="button" className="optical-key optical-key--secondary" onClick={() => void downloadSaved(false)}>{showCurrentLog ? 'Download saved log' : 'Download take log'}</button>
                <button type="button" className="optical-key optical-key--secondary" disabled={!selected.filename} onClick={() => void downloadSaved(true)}>Download master</button>
                {!selected.filename && <span>The audio is unavailable for this take.</span>}
                {archive.isTemporary(selected.takeId) && <p role="status">Browser storage is unavailable. Download this take before closing the tab.</p>}
            </div>}
            {(error || moveReceipt?.status === 'expired') && <p role="alert">{error || moveReceipt?.reason}</p>}
        </div>
    </details>;
}

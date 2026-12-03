'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AudioLines, Play, Scissors, Square, X } from 'lucide-react';
import { createSsnnGenePatch, growSsnnGenePatch, plantSsnnGeneBranch, type SsnnGeneKey, type SsnnGenePatch } from '@/lib/ssnn/genes';
import { getSsnnGeneVoiceDuration, renderSsnnGene } from '@/lib/ssnn/geneVoice';
import { startSsnnGeneMatch, type SsnnGeneMatchProgress } from '@/lib/ssnn/geneMatchClient';
import { startSsnnAudition } from '@/lib/ssnn/genePreviewAudio';
import { openSsnnAudioReference, type SsnnAudioReference } from '@/lib/ssnn/referenceAudio';
import { autoTrimSsnnReference, SSNN_TRIM_MAX_SECONDS, SSNN_TRIM_MIN_SECONDS, type SsnnReferenceTrim } from '@/lib/ssnn/referenceTrim';
import { registerSsnnMatchBrowserPort, type StudioSsnnMatchOptions, type StudioSsnnMatchSnapshot } from '@/lib/studio/ssnnMatchBridge';
import SsnnGeneEditor from './SsnnGeneEditor';
import SsnnReferenceWave from './SsnnReferenceWave';
import styles from './SsnnSoundLab.module.css';

type Editor = { patch: SsnnGenePatch; base: SsnnGenePatch; history: SsnnGenePatch[] };
type Status = StudioSsnnMatchSnapshot['status'];
type MatchHandle = ReturnType<typeof startSsnnGeneMatch>;
type ReferenceDetail = SsnnReferenceTrim & { reference: SsnnAudioReference; peaks: Float32Array };

function TrimTimeField({ label, value, min, max, onCommit }: {
    label: string; value: number; min: number; max: number; onCommit: (seconds: number) => void;
}) {
    const [draft, setDraft] = useState<string>();
    return <label className={styles.timeField}><span>{label}</span>
        <span className={styles.timeValue}><input type="number" min={min} max={max} step="0.001" inputMode="decimal"
            aria-label={`Reference ${label.toLowerCase()}`} value={draft ?? value.toFixed(3)}
            onChange={event => setDraft(event.currentTarget.value)}
            onBlur={() => {
                if (draft?.trim() && Number.isFinite(Number(draft))) onCommit(Math.min(max, Math.max(min, Number(draft))));
                setDraft(undefined);
            }}
            onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(undefined); }
            }} /><span>s</span></span>
    </label>;
}

interface Props {
    column: number;
    columnCount: number;
    savedPatch?: SsnnGenePatch;
    onColumnChange: (column: number) => void;
    onApply: (column: number, patch: SsnnGenePatch) => boolean;
}

export default function SsnnSoundLab({ column, columnCount, savedPatch, onColumnChange, onApply }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const audio = useRef<AudioContext | null>(null);
    const voice = useRef<AudioBufferSourceNode | null>(null);
    const previewToken = useRef(0);
    const fileRead = useRef<AbortController | null>(null);
    const detailRead = useRef<(SsnnReferenceTrim & { reference: SsnnAudioReference }) | null>(null);
    const search = useRef<MatchHandle | null>(null);
    const searchToken = useRef(0);
    const touchedDraft = useRef(false);
    const dragGroup = useRef(false);
    const title = useId();

    const [reference, setReference] = useState<SsnnAudioReference>();
    const [referenceId, setReferenceId] = useState('');
    const [kind, setKind] = useState<SsnnGenePatch['kind']>('pitched');
    const [trim, setTrim] = useState<SsnnReferenceTrim>({ start: 0, end: SSNN_TRIM_MAX_SECONDS });
    const [detail, setDetail] = useState<ReferenceDetail>();
    const [pitch, setPitch] = useState('');
    const [reading, setReading] = useState(false);
    const [progress, setProgress] = useState<SsnnGeneMatchProgress>();
    const [status, setStatus] = useState<Status>('ready');
    const [error, setError] = useState('');
    const [playing, setPlaying] = useState(false);
    const [editor, setEditor] = useState<Editor>();
    const [branch, setBranch] = useState(0);
    const [growth, setGrowth] = useState(0);
    const clipSeconds = trim.end - trim.start;
    const currentDetail = detail?.reference === reference ? detail : undefined;
    const workingPatch = editor?.patch ?? savedPatch;
    const matched = progress?.candidates ?? [];
    const running = status === 'running';

    const stopPreview = useCallback(() => {
        previewToken.current++;
        const source = voice.current;
        if (source) {
            voice.current = null;
            try { source.stop(); } catch {}
        }
        setPlaying(false);
    }, []);

    const stopMatch = useCallback(() => {
        searchToken.current++;
        search.current?.cancel();
        search.current = null;
    }, []);

    useEffect(() => () => {
        fileRead.current?.abort();
        detailRead.current = null;
        previewToken.current++;
        stopMatch();
        if (audio.current && audio.current.state !== 'closed') void audio.current.close().catch(() => {});
    }, [stopMatch]);

    const cancelMatch = useCallback(() => {
        if (!search.current) return false;
        stopMatch();
        setStatus('cancelled');
        return true;
    }, [stopMatch]);

    const close = () => {
        stopPreview();
        dialog.current?.close();
        trigger.current?.focus();
    };

    function clearReferenceResults() {
        stopMatch();
        stopPreview();
        setProgress(undefined);
        setStatus('ready');
        setError('');
        setReferenceId(crypto.randomUUID());
    }

    function changeTrim(next: SsnnReferenceTrim) {
        if (Math.abs(next.start - trim.start) < 0.0001 && Math.abs(next.end - trim.end) < 0.0001) return;
        clearReferenceResults();
        setTrim(next);
    }

    const readDetail = useCallback((range: SsnnReferenceTrim) => {
        if (!reference) return;
        const previous = detailRead.current;
        if (previous?.reference === reference && previous.start === range.start && previous.end === range.end) return;
        const request = { ...range, reference };
        detailRead.current = request;
        void reference.readClip(range.start, range.end).then(({ samples }) => {
            if (detailRead.current !== request) return;
            const peaks = new Float32Array(Math.min(400, samples.length));
            for (let frame = 0; frame < samples.length; frame++) {
                const index = Math.floor(frame * peaks.length / samples.length);
                peaks[index] = Math.max(peaks[index], Math.abs(samples[frame]));
            }
            setDetail({ ...request, peaks });
        }).catch(() => {
            // The overview still provides waveform data while detail is unavailable.
            if (detailRead.current === request) detailRead.current = null;
        });
    }, [reference]);

    async function openFile(file?: File) {
        if (!file) return;
        fileRead.current?.abort();
        const controller = new AbortController();
        fileRead.current = controller;
        clearReferenceResults();
        setReading(true);
        try {
            const opened = await openSsnnAudioReference(file, controller.signal);
            if (controller.signal.aborted) return;
            setReference(opened);
            setTrim(autoTrimSsnnReference(opened.activity, opened.activityStep, opened.duration));
            setPitch('');
        } catch (failure) {
            if (!controller.signal.aborted) setError(failure instanceof Error
                ? failure.message : 'This audio file could not be opened. Try an uncompressed WAV file.');
        } finally {
            if (fileRead.current === controller) {
                fileRead.current = null;
                setReading(false);
            }
        }
    }

    const start = useCallback((override?: StudioSsnnMatchOptions) => {
        if (!reference || search.current || running || reading) return false;
        const mode = override?.mode === 'pitched' || override?.mode === 'drum' ? override.mode : kind;
        const rootHz = mode === 'pitched' ? (override?.rootHz ?? (pitch.trim() ? Number(pitch) : undefined)) : undefined;
        if (rootHz !== undefined && (!Number.isFinite(rootHz) || rootHz < 20 || rootHz > 4000)) {
            setError('Enter a root pitch from 20 to 4000 Hz or leave it blank for automatic detection.');
            return false;
        }
        const token = ++searchToken.current;
        touchedDraft.current = false;
        setKind(mode);
        if (override?.rootHz !== undefined) setPitch(String(override.rootHz));
        setStatus('running');
        setError('');
        setProgress(undefined);
        const fail = (message: string) => {
            if (searchToken.current !== token) return;
            search.current = null;
            setStatus('error');
            setError(message);
        };
        let handle: MatchHandle | undefined;
        search.current = { cancel: () => handle?.cancel() };
        void reference.readClip(trim.start, trim.end).then(({ samples, sampleRate }) => {
            if (searchToken.current !== token) return;
            handle = startSsnnGeneMatch({ samples, sampleRate, kind: mode, rootHz }, {
                onProgress: result => {
                    if (searchToken.current !== token) return;
                    setProgress(result);
                    if (!result.done) return;
                    search.current = null;
                    setStatus('complete');
                    const first = result.candidates[0];
                    if (first && !touchedDraft.current) {
                        setEditor({ patch: first.patch, base: first.patch, history: [] });
                        setGrowth(0);
                    }
                },
                onError: fail,
            });
        }).catch(() => fail('The selected audio could not be read. Choose another range or reopen the file.'));
        return true;
    }, [kind, pitch, reading, reference, running, trim]);

    useEffect(() => registerSsnnMatchBrowserPort({
        read: () => reference && !reading ? {
            referenceId, status, evaluated: progress?.evaluated,
            candidates: progress?.candidates.map(({ id, score, patch }) => ({ id, score, patch })),
        } : undefined,
        start: options => {
            if (!start(options)) return false;
            if (dialog.current && !dialog.current.open) dialog.current.showModal();
            return true;
        },
        cancel: cancelMatch,
    }), [cancelMatch, progress, reading, reference, referenceId, start, status]);

    async function play(load: () => Promise<{ samples: Float32Array<ArrayBufferLike>; sampleRate: number }>) {
        stopPreview();
        const token = previewToken.current;
        try {
            const context = audio.current ?? new AudioContext();
            audio.current = context;
            if (context.state === 'suspended') await context.resume();
            if (token !== previewToken.current) return;
            if (context.state !== 'running') throw new Error('Audio output unavailable');
            const { samples, sampleRate } = await load();
            if (token !== previewToken.current) return;
            voice.current = startSsnnAudition(context, samples, sampleRate, () => {
                if (token === previewToken.current) {
                    voice.current = null;
                    setPlaying(false);
                }
            });
            setPlaying(true);
        } catch {
            if (token === previewToken.current) setError('Audio preview is unavailable in this browser.');
        }
    }

    function audition(patch: SsnnGenePatch, semitones = 0, compare = false) {
        const rate = 32000;
        const seconds = compare && reference ? clipSeconds : getSsnnGeneVoiceDuration(patch);
        void play(async () => ({
            samples: renderSsnnGene(patch, { duration: seconds, sampleRate: rate, frequency: patch.rootHz * 2 ** (semitones / 12) }),
            sampleRate: rate,
        }));
    }

    function updateDraft(patch: SsnnGenePatch) {
        touchedDraft.current = true;
        setEditor(current => {
            const previous = current?.patch ?? savedPatch;
            const history = current?.history ?? [];
            return {
                patch,
                base: current?.base ?? previous ?? patch,
                history: previous && !dragGroup.current ? [...history, previous].slice(-30) : history,
            };
        });
    }

    function beginEdit() {
        dragGroup.current = true;
        if (!workingPatch) return;
        setEditor(current => ({
            patch: workingPatch,
            base: current?.base ?? workingPatch,
            history: [...(current?.history ?? []), workingPatch].slice(-30),
        }));
    }

    function editGene(key: SsnnGeneKey, value: number) {
        if (workingPatch) updateDraft({ ...workingPatch, genes: { ...workingPatch.genes, [key]: value } });
    }

    function choosePatch(patch: SsnnGenePatch) {
        touchedDraft.current = true;
        setEditor({ patch, base: patch, history: workingPatch ? [workingPatch] : [] });
        setGrowth(0);
    }

    function apply() {
        if (!workingPatch || !onApply(column, workingPatch)) return;
        touchedDraft.current = true;
        setEditor(undefined);
        setGrowth(0);
        close();
    }

    const stopAudio = playing
        ? <button className="optical-key optical-key--fit" type="button" onClick={stopPreview}><Square size={14} aria-hidden="true" /> Stop preview</button>
        : null;

    return <>
        <button ref={trigger} type="button" className="optical-key optical-key--fit" aria-haspopup="dialog"
            onClick={() => dialog.current?.showModal()}>
            <AudioLines size={15} aria-hidden="true" /> Match sound
        </button>
        <dialog ref={dialog} className={styles.dialog} aria-labelledby={title}
            onCancel={event => { event.preventDefault(); close(); }}>
            <div className={styles.shell}>
                <header className={styles.header}>
                    <div><h2 id={title}>Match sound</h2><p>Turn a synth note or drum hit into a playable patch.</p></div>
                    <button className="optical-key optical-key--square" type="button" aria-label="Close sound match"
                        onClick={close}><X size={18} aria-hidden="true" /></button>
                </header>
                <div className={styles.matchGrid}>
                    <section className={styles.reference} aria-label="Reference sound" aria-busy={reading}
                        onDragOver={event => {
                            if (event.dataTransfer.types.includes('Files')) {
                                event.preventDefault();
                                event.dataTransfer.dropEffect = 'copy';
                            }
                        }}
                        onDrop={event => {
                            if (!event.dataTransfer.files.length) return;
                            event.preventDefault();
                            void openFile(event.dataTransfer.files[0]);
                        }}>
                        <div className={styles.sectionHeader}>
                            <h3>Reference</h3>
                            <input type="file" hidden aria-label="Reference audio file" ref={fileInput}
                                accept="audio/*,.wav,.aiff,.aif,.flac" onChange={event => {
                                    const file = event.currentTarget.files?.[0];
                                    event.currentTarget.value = '';
                                    void openFile(file);
                                }} />
                            <button type="button" className="optical-key optical-key--fit" onClick={() => fileInput.current?.click()} disabled={reading}>
                                {reading ? 'Opening…' : reference ? 'Replace audio' : 'Open audio'}
                            </button>
                        </div>
                        {reading ? <div className={styles.empty}>
                            <span role="status">Reading the waveform…</span>
                            <button type="button" className="optical-key optical-key--fit" onClick={() => {
                                fileRead.current?.abort();
                                fileRead.current = null;
                                setReading(false);
                            }}>Cancel import</button>
                        </div> : reference ? <>
                            <div className={styles.referenceInfo}><p className={styles.filename}>{reference.name}</p>
                                <span>{reference.duration.toFixed(2)} s</span>
                            </div>
                            <SsnnReferenceWave peaks={reference.peaks} duration={reference.duration} start={trim.start} end={trim.end}
                                detailPeaks={currentDetail?.peaks} detailStart={currentDetail?.start} detailEnd={currentDetail?.end}
                                onDetailRangeChange={readDetail} onTrimChange={changeTrim} />
                            <div className={styles.trim} role="group" aria-label="Trim times">
                                <TrimTimeField label="Start" value={trim.start} min={Math.max(0, trim.end - SSNN_TRIM_MAX_SECONDS)}
                                    max={trim.end - SSNN_TRIM_MIN_SECONDS} onCommit={start => changeTrim({ ...trim, start })} />
                                <TrimTimeField label="End" value={trim.end} min={trim.start + SSNN_TRIM_MIN_SECONDS}
                                    max={Math.min(reference.duration, trim.start + SSNN_TRIM_MAX_SECONDS)} onCommit={end => changeTrim({ ...trim, end })} />
                                <output aria-label="Selection length" className={styles.selectionLength}>
                                    {clipSeconds.toFixed(3)} s <span>selected</span>
                                </output>
                            </div>
                            <div className={styles.actions}>
                                <button type="button" className="optical-key optical-key--fit" onClick={() => {
                                    changeTrim(autoTrimSsnnReference(reference.activity, reference.activityStep, reference.duration,
                                        Math.max(0, trim.start - 0.1)));
                                }}><Scissors size={14} aria-hidden="true" /> Auto trim</button>
                                <button type="button" className="optical-key optical-key--fit" onClick={() => {
                                    void play(() => reference.readClip(trim.start, trim.end));
                                }}><Play size={14} aria-hidden="true" /> Play selection</button>
                                {stopAudio}
                            </div>
                        </> : <p className={styles.empty}>Drop an audio file here or choose Open audio. Select up to 2 seconds to match. Audio stays on this device.</p>}
                        <div className={styles.kind} role="group" aria-label="Reference type">
                            {(['pitched', 'drum'] as const).map(mode => (
                                <button key={mode} type="button" className="optical-key optical-key--fit" aria-pressed={kind === mode}
                                    onClick={() => { if (mode !== kind) { setKind(mode); clearReferenceResults(); } }}>
                                    {mode === 'pitched' ? 'Synth note' : 'Drum hit'}
                                </button>
                            ))}
                        </div>
                        {kind === 'pitched' && <label className={styles.pitch}>Root pitch
                            <input type="number" min="20" max="4000" step="any" value={pitch} placeholder="Auto"
                                onChange={event => { setPitch(event.currentTarget.value); clearReferenceResults(); }} /> <span>Hz</span>
                        </label>}
                        <div className={styles.actions}>
                            <button type="button" className="optical-key optical-key--fit optical-key--commit"
                                onClick={() => start()} disabled={!reference || running || reading}>Find matches</button>
                            {running && <button type="button" className="optical-key optical-key--fit" onClick={cancelMatch}>Cancel search</button>}
                        </div>
                    </section>
                    <section className={styles.results} aria-label="Candidate matches">
                        <div className={styles.sectionHeader}><h3>Matches</h3>
                            {progress && <span className={styles.count}>{progress.evaluated} / {progress.budget} renders</span>}
                        </div>
                        {progress && <progress max={progress.budget} value={progress.evaluated} aria-label="Match progress" />}
                        {progress?.analysis && <p className={styles.analysis}>
                            {progress.analysis.kind === 'pitched' && (pitch.trim()
                                ? `Root ${pitch} Hz · `
                                : progress.analysis.pitchHz
                                    ? `${progress.analysis.pitchHz.toFixed(1)} Hz · ${Math.round(progress.analysis.pitchConfidence * 100)}% pitch confidence · `
                                    : 'Pitch unclear · Enter a root for a tuned comparison · ')}
                            {progress.analysis.attackMs.toFixed(0)} ms attack · {progress.analysis.decayMs.toFixed(0)} ms decay
                        </p>}
                        <div role="status" className={styles.status}>
                            {running ? 'Searching for editable patches…' : status === 'cancelled' ? 'Search cancelled.'
                                : status === 'complete' ? `${matched.length} matches ready.` : 'Rendered candidates appear here.'}
                        </div>
                        {status === 'complete' && matched[0] && matched[0].score < 0.65
                            && <p className={styles.analysis}>Weak match. Listen to the alternatives or try a different excerpt.</p>}
                        {matched.length > 0 && <ol className={styles.matchList}>
                            {matched.map((candidate, index) => (
                                <li key={candidate.id}>
                                    <div><strong>{index === 0 ? 'Best match' : `Alternative ${index}`}</strong>
                                        <span>{Math.round(candidate.score * 100)}% fit · Spectrum {Math.round(candidate.metrics.spectral * 100)} · Envelope {Math.round(candidate.metrics.envelope * 100)}
                                            {candidate.metrics.pitch !== null && ` · Pitch ${Math.round(candidate.metrics.pitch * 100)}`}</span></div>
                                    <div className={styles.actions}>
                                        <button type="button" className="optical-key optical-key--square"
                                            aria-label={`Play match ${index + 1}`} onClick={() => audition(candidate.patch, 0, true)}>
                                            <Play size={14} aria-hidden="true" />
                                        </button>
                                        <button type="button" className="optical-key optical-key--fit"
                                            aria-label={`Use match ${index + 1}`} onClick={() => choosePatch(candidate.patch)}>Edit</button>
                                    </div>
                                </li>
                            ))}
                        </ol>}
                    </section>
                </div>
                {error && <p role="alert" className={styles.error}>{error}</p>}
                {workingPatch
                    ? <SsnnGeneEditor patch={workingPatch} canUndo={Boolean(editor?.history.length)} canReset={Boolean(editor && editor.patch !== editor.base)}
                        branch={branch} growth={growth} onGeneChange={editGene} onBeginEdit={beginEdit}
                        onEndEdit={() => { dragGroup.current = false; }}
                        onUndo={() => setEditor(current => current?.history.length
                            ? { ...current, patch: current.history.at(-1)!, history: current.history.slice(0, -1) } : current)}
                        onReset={() => { if (editor) updateDraft(editor.base); }}
                        onAudition={semitones => audition(workingPatch, semitones)}
                        onAuditionBranch={() => audition(growSsnnGenePatch(workingPatch, branch, growth))}
                        onBranchChange={setBranch} onGrowthChange={setGrowth} onPlant={() => {
                            updateDraft(plantSsnnGeneBranch(workingPatch, branch, growth));
                            setGrowth(0);
                        }} />
                    : <div className={styles.actions}><button type="button" className="optical-key optical-key--fit"
                        onClick={() => choosePatch(createSsnnGenePatch(kind))}>New gene patch</button></div>}
                <footer className={styles.footer}>
                    <label>Apply to <select aria-label="Target mixer column" value={column} onChange={event => onColumnChange(Number(event.currentTarget.value))}>
                        {Array.from({ length: columnCount }, (_, index) => <option value={index} key={index}>Column {index + 1}</option>)}
                    </select></label>
                    <button type="button" className="optical-key optical-key--fit optical-key--commit" onClick={apply}
                        disabled={!workingPatch}>Apply patch</button>
                </footer>
            </div>
        </dialog>
    </>;
}

'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DJ_MIX_MAX_SECONDS, getDjRecordingBlocker, startDjMixRecording, type DjMixCueSheet, type DjMixRecorder, type DjRecordingAsset } from '@/lib/dj/mixRecording';
import { startDjProjectJournal, type DjProjectExport, type DjProjectState } from '@/lib/dj/projectExport';
import { TakeArchive } from '@/lib/studio/takeArchive';

const controls = 'optical-key optical-key--secondary';
const noTakes: ReturnType<TakeArchive['snapshot']> = [];
const emptyTakes = () => noTakes;
const noSubscription = () => () => {};
type DjTakeLog = { takeId: string; cueSheet: DjMixCueSheet; project: DjProjectExport };
type DeckId = 'A' | 'B';
type MixState = { playingA: boolean; playingB: boolean; crossfader: number };

interface Props extends MixState {
    deckA: DjRecordingAsset | null;
    deckB: DjRecordingAsset | null;
    mediaBusy: boolean;
    getSource: () => Promise<AudioNode>;
    listenPrivately: (wav: Blob) => Promise<{ok: boolean; message: string}>;
    lockDeckSources: (locked: boolean) => void;
    projectState: DjProjectState;
    getPositions: (audioTime: number) => Record<DeckId, number>;
}

function download(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function DJRecordingPanel({ deckA, deckB, mediaBusy, getSource, listenPrivately, lockDeckSources, playingA, playingB, crossfader, projectState, getPositions }: Props) {
    const [authorizedSources, setAuthorizedSources] = useState<string | null>(null);
    const [status, setStatus] = useState<'idle' | 'arming' | 'recording' | 'stopping'>('idle');
    const [notice, setNotice] = useState('');
    const [durationSeconds, setDurationSeconds] = useState(120);
    const [archive, setArchive] = useState<TakeArchive<DjTakeLog> | null>(null);
    const [selectedId, setSelectedId] = useState('');
    const savedTakes = useSyncExternalStore(archive?.subscribe ?? noSubscription, archive?.snapshot ?? emptyTakes, emptyTakes);
    const selected = savedTakes.find(take => take.takeId === selectedId) ?? savedTakes[0];
    const currentProject = useRef(projectState);
    const capture = useRef<{ journal: ReturnType<typeof startDjProjectJournal>; clock: BaseAudioContext } | null>(null);
    const pending = useRef<AbortController | null>(null);
    const recorder = useRef<DjMixRecorder | null>(null);
    const previous = useRef<{ a?: boolean; b?: boolean; crossfader?: number; fadeTime: number }>({ fadeTime: -Infinity });
    const assets = [deckA, deckB].filter((asset): asset is DjRecordingAsset => asset !== null);
    const assetIdentities = JSON.stringify([deckA?.id, deckB?.id]);
    const allowsLocalExport = authorizedSources === assetIdentities;
    const active = status !== 'idle';
    const blocker = getDjRecordingBlocker(assets, allowsLocalExport);
    const validDuration = Number.isFinite(durationSeconds) && durationSeconds >= .25 && durationSeconds <= DJ_MIX_MAX_SECONDS;

    useEffect(() => {
        const query = new URLSearchParams(location.search);
        const room = (query.get('room') || query.get('roomId') || 'default').trim() || 'default';
        const takeArchive = new TakeArchive<DjTakeLog>('dj:' + room);
        setArchive(takeArchive);
        void takeArchive.restore();
    }, []);

    useEffect(() => {
        currentProject.current = projectState;
        const take = capture.current;
        if (take) take.journal.observe(projectState, take.clock.currentTime);
    }, [projectState]);

    useEffect(() => () => {
        const request = pending.current;
        pending.current = null;
        request?.abort();
        recorder.current?.cancel();
        recorder.current = null;
    }, []);

    useEffect(() => {
        const handle = recorder.current;
        if (status !== 'recording' || !handle) return;
        const last = previous.current;
        const markTransport = (deck: DeckId, asset: DjRecordingAsset | null, playing: boolean, prior?: boolean) => {
            if (asset && prior !== playing) handle.mark({ type: playing ? 'play' : 'pause', deck, assetId: asset.id });
        };
        markTransport('A', deckA, playingA, last.a);
        markTransport('B', deckB, playingB, last.b);
        last.a = playingA;
        last.b = playingB;
        const time = performance.now();
        if (last.crossfader !== crossfader && (time - last.fadeTime >= 100 || Math.abs(crossfader) === 1)) {
            handle.mark({ type: 'crossfade', value: crossfader });
            last.crossfader = crossfader;
            last.fadeTime = time;
        }
    }, [crossfader, deckA, deckB, playingA, playingB, status]);

    const start = async () => {
        if (pending.current || mediaBusy || blocker || !archive || !validDuration) return;
        const request = new AbortController();
        pending.current = request;
        lockDeckSources(true);
        setStatus('arming');
        setNotice('Preparing the DJ master capture…');
        try {
            const source = await getSource();
            if (request.signal.aborted) return;
            const handle = await startDjMixRecording({
                source, assets, confirmLocalRecordExport: allowsLocalExport,
                maxSeconds: durationSeconds, signal: request.signal,
            });
            if (request.signal.aborted) { handle.cancel(); return; }
            const journal = startDjProjectJournal(currentProject.current, source.context.currentTime, getPositions(handle.audioStartTime));
            capture.current = { journal, clock: source.context };
            setAuthorizedSources(null);
            recorder.current = handle;
            previous.current = { fadeTime: -Infinity };
            setStatus('recording');
            setNotice(`Recording the DJ master, including crossfader, EQ and level changes (up to ${Math.floor(handle.maxDurationSeconds)} seconds).`);
            const result = await handle.finished;
            if (pending.current !== request) return;
            const takeId = crypto.randomUUID();
            const project = journal.finish(result.cueSheet, handle.audioStartTime);
            await archive.save({takeId, cueSheet:result.cueSheet, project},
                new Blob([result.wav], {type:'audio/wav'}), 'strudel-dj-mix.wav');
            if (pending.current !== request) return;
            setSelectedId(takeId);
            setNotice('Mix ready. Download the WAV, cue sheet and editable project. Relink local audio files when reopening the project.');
        } catch (error) {
            if (pending.current === request && !request.signal.aborted) {
                setNotice(error instanceof Error ? error.message : 'The mix could not be recorded.');
            }
        } finally {
            if (pending.current === request) {
                capture.current = null;
                pending.current = null;
                recorder.current = null;
                lockDeckSources(false);
                setStatus('idle');
            }
        }
    };

    const stop = () => {
        const handle = recorder.current;
        if (!handle) return;
        setStatus('stopping');
        setNotice('Finishing the WAV and cue sheet…');
        void handle.stop().catch(() => { /* the finished promise reports the error */ });
    };

    async function reviewMaster(saveClip: boolean) {
        if (!recorder.current) return;
        const lead = playingB && (!playingA || crossfader > 0) ? 'B' : 'A';
        const {bpm, speed} = projectState.decks[lead];
        try {
            const clip = recorder.current.recentBars((bpm ?? 0) * speed);
            if (saveClip) download(clip, 'strudel-dj-last-eight-bars.wav');
            else setNotice((await listenPrivately(clip)).message);
        } catch (error) {
            setNotice(error instanceof Error ? error.message : 'The recent master could not be read.');
        }
    }

    const cancel = () => {
        capture.current = null;
        const request = pending.current;
        pending.current = null;
        request?.abort();
        recorder.current?.cancel();
        recorder.current = null;
        lockDeckSources(false);
        setStatus('idle');
        setNotice('Recording cancelled. Nothing was saved.');
    };

    async function downloadTake(format: 'wav' | 'cue' | 'project') {
        if (!archive || !selected) return;
        try {
            const {audio, filename, log} = await archive.get(selected.takeId);
            if (format === 'wav') {
                if (!audio) throw Error('The audio for this mix is unavailable.');
                return download(audio, filename);
            }
            const data = format === 'cue' ? log.cueSheet : log.project;
            const name = format === 'cue' ? 'strudel-dj-cue-sheet.json' : 'strudel-dj-project.json';
            download(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}), name);
        } catch (error) {
            setNotice(error instanceof Error ? error.message : 'The saved mix could not be downloaded.');
        }
    }

    return (
        <section aria-label="DJ mix recorder" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#10161d] p-3">
            <div className="min-w-[220px] flex-1 space-y-1 text-xs text-slate-400">
                <h3 className="font-semibold text-slate-100">Record DJ mix</h3>
                <p>Record the DJ master with both decks, EQ, effects and pads. Headphone cue uses a separate output.</p>
                <label className="flex flex-wrap items-center gap-2">
                    Recording duration (seconds)
                    <input aria-label="Recording duration (seconds)" type="number" min={.25} max={DJ_MIX_MAX_SECONDS} step="any"
                        className="w-24 rounded border border-white/15 bg-black/20 px-2 py-1 tabular-nums"
                        value={Number.isFinite(durationSeconds) ? durationSeconds : ''} disabled={active}
                        onChange={event => setDurationSeconds(event.currentTarget.valueAsNumber)}/>
                </label>
                {assets.some(({ origin }) => origin.kind === 'local') && (
                    <label className="flex items-start gap-2 text-slate-300">
                        <input type="checkbox" checked={allowsLocalExport} disabled={active} className="mt-0.5 accent-cyan-300"
                            onChange={event => setAuthorizedSources(event.currentTarget.checked ? assetIdentities : null)} />
                        I have permission to record and export a mix containing the local files on these decks.
                    </label>
                )}
                <p role="status" className="text-slate-300">{active || !blocker ? notice : blocker}</p>
                {!active && !validDuration && <p role="alert">Enter a duration between 0.25 and {DJ_MIX_MAX_SECONDS} seconds.</p>}
                {selected && archive?.isTemporary(selected.takeId) && <p role="status">Browser storage is unavailable. Download this mix before closing the tab.</p>}
            </div>
            <div className="flex flex-wrap gap-2">
                {!active && <button type="button" className="optical-key optical-key--commit" disabled={!archive || Boolean(blocker) || mediaBusy || !validDuration} onClick={() => void start()}>Start recording</button>}
                {status === 'recording' && <button type="button" className={controls} onClick={stop}>Stop recording</button>}
                {status === 'recording' && <>
                    <button type="button" className={controls} onClick={() => void reviewMaster(false)}>Hear last 8 bars in headphones</button>
                    <button type="button" className={controls} onClick={() => void reviewMaster(true)}>Download last 8 bars</button>
                </>}
                {active && <button type="button" className={controls} onClick={cancel}>Cancel recording</button>}
                {selected && !active && (
                    <>
                        <label className="flex items-center gap-2 text-xs">
                            Saved DJ take
                            <select value={selected.takeId} onChange={event => setSelectedId(event.currentTarget.value)}
                                className="max-w-48 rounded border border-white/15 bg-black/20 px-2 py-1 tabular-nums">
                                {savedTakes.map(take => <option key={take.takeId} value={take.takeId}>{new Date(take.savedAt).toLocaleString()} · {take.takeId.slice(0,8)}</option>)}
                            </select>
                        </label>
                        <button type="button" className={controls} onClick={() => void downloadTake('wav')}>Download WAV</button>
                        <button type="button" className={controls} onClick={() => void downloadTake('cue')}>Download cue sheet</button>
                        <button type="button" className={controls} onClick={() => void downloadTake('project')}>Download project JSON</button>
                    </>
                )}
            </div>
        </section>
    );
}

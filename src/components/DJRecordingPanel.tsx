'use client';

import { useEffect, useRef, useState } from 'react';
import { syncUnlockAudioContextWithPromise } from '@/lib/audio/mobileAudioUnlock';
import { getDjRecordingBlocker, startDjMixRecording, type DjMixCueEvent, type DjMixExport, type DjMixRecorder, type DjRecordingAsset } from '@/lib/dj/mixRecording';
import { startDjProjectJournal, type DjProjectExport, type DjProjectState } from '@/lib/dj/projectExport';

const MAX_RECORDING_SECONDS = 120;
const controls = 'rounded-md border border-white/15 px-3 py-1.5 text-xs text-slate-100 hover:border-cyan-300/60 disabled:opacity-40';
type DeckId = 'A' | 'B';
type MixState = { playingA: boolean; playingB: boolean; crossfader: number };

export type DjRecordingEventSink = {
    mark: (event: DjMixCueEvent, atAudioTime?: number) => void;
    getAudioStartTime: () => number;
};

interface Props extends MixState {
    deckA: DjRecordingAsset | null;
    deckB: DjRecordingAsset | null;
    mediaBusy: boolean;
    getSource: () => Promise<AudioNode>;
    lockDeckSources: (locked: boolean) => void;
    projectState: DjProjectState;
    getPositions: (audioTime: number) => Record<DeckId, number>;
    onRecorderSink?: (sink: DjRecordingEventSink | null) => void;
}

function download(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function DJRecordingPanel({ deckA, deckB, mediaBusy, getSource, lockDeckSources, playingA, playingB, crossfader, projectState, getPositions, onRecorderSink }: Props) {
    const [authorizedSources, setAuthorizedSources] = useState<string | null>(null);
    const [status, setStatus] = useState<'idle' | 'arming' | 'recording' | 'stopping'>('idle');
    const [notice, setNotice] = useState('');
    const [completed, setCompleted] = useState<(DjMixExport & { project: DjProjectExport }) | null>(null);
    const currentProject = useRef(projectState);
    const onRecorderSinkRef = useRef(onRecorderSink);
    onRecorderSinkRef.current = onRecorderSink;
    const capture = useRef<{ journal: ReturnType<typeof startDjProjectJournal>; clock: BaseAudioContext } | null>(null);
    const pending = useRef<AbortController | null>(null);
    const recorder = useRef<DjMixRecorder | null>(null);
    const previous = useRef<{ a?: boolean; b?: boolean; crossfader?: number; fadeTime: number }>({ fadeTime: -Infinity });
    const assets = [deckA, deckB].filter((asset): asset is DjRecordingAsset => asset !== null);
    const assetIdentities = JSON.stringify([deckA?.id, deckB?.id]);
    const allowsLocalExport = authorizedSources === assetIdentities;
    const active = status !== 'idle';
    const blocker = getDjRecordingBlocker(assets, allowsLocalExport);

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
        onRecorderSinkRef.current?.(null);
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
        if (pending.current || mediaBusy || blocker) return;
        // Unlock Web Audio synchronously inside the click gesture before any await.
        syncUnlockAudioContextWithPromise();
        const request = new AbortController();
        pending.current = request;
        lockDeckSources(true);
        setStatus('arming');
        setCompleted(null);
        setNotice('Preparing the DJ master capture…');
        try {
            const source = await getSource();
            if (request.signal.aborted) return;
            const handle = await startDjMixRecording({
                source, assets, confirmLocalRecordExport: allowsLocalExport,
                maxSeconds: MAX_RECORDING_SECONDS, signal: request.signal,
            });
            if (request.signal.aborted) { handle.cancel(); return; }
            const journal = startDjProjectJournal(currentProject.current, source.context.currentTime, getPositions(handle.audioStartTime));
            capture.current = { journal, clock: source.context };
            setAuthorizedSources(null);
            recorder.current = handle;
            onRecorderSinkRef.current?.({
                mark: (event, atAudioTime) => handle.mark(event, atAudioTime),
                getAudioStartTime: () => handle.audioStartTime,
            });
            previous.current = { fadeTime: -Infinity };
            setStatus('recording');
            setNotice(`Recording the DJ master, including crossfader, EQ and level changes (up to ${Math.floor(handle.maxDurationSeconds)} seconds).`);
            const result = await handle.finished;
            if (pending.current !== request) return;
            setCompleted({ ...result, project: journal.finish(result.cueSheet, handle.audioStartTime) });
            setNotice('Mix ready. Download the WAV, cue sheet and editable project separately. Local recordings must be relinked.');
        } catch (error) {
            if (pending.current === request && !request.signal.aborted) {
                setNotice(error instanceof Error ? error.message : 'The mix could not be recorded.');
            }
        } finally {
            if (pending.current === request) {
                capture.current = null;
                pending.current = null;
                recorder.current = null;
                onRecorderSinkRef.current?.(null);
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

    const cancel = () => {
        capture.current = null;
        const request = pending.current;
        pending.current = null;
        request?.abort();
        recorder.current?.cancel();
        recorder.current = null;
        onRecorderSinkRef.current?.(null);
        lockDeckSources(false);
        setStatus('idle');
        setNotice('Recording cancelled. Nothing was saved.');
    };

    return (
        <section aria-label="DJ mix recorder" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#10161d] p-3">
            <div className="min-w-[220px] flex-1 space-y-1 text-xs text-slate-400">
                <h3 className="font-semibold text-slate-100">Record DJ mix</h3>
                <p>Capture up to two minutes from the file decks, built-in DJ patterns and pads. Headphone cue and other Studio views are excluded.</p>
                {assets.some(({ origin }) => origin.kind === 'local') && (
                    <label className="flex items-start gap-2 text-slate-300">
                        <input type="checkbox" checked={allowsLocalExport} disabled={active} className="mt-0.5 accent-cyan-300"
                            onChange={event => setAuthorizedSources(event.currentTarget.checked ? assetIdentities : null)} />
                        I have permission to record and export a mix containing the local files on these decks.
                    </label>
                )}
                <p role="status" className="text-slate-300">{active || !blocker ? notice : blocker}</p>
            </div>
            <div className="flex flex-wrap gap-2">
                {!active && <button type="button" className={controls} disabled={Boolean(blocker) || mediaBusy} onClick={() => void start()}>Start recording</button>}
                {status === 'recording' && <button type="button" className={controls} onClick={stop}>Stop recording</button>}
                {active && <button type="button" className={controls} onClick={cancel}>Cancel recording</button>}
                {completed && !active && (
                    <>
                        <button type="button" className={controls} onClick={() => download(new Blob([completed.wav], { type: 'audio/wav' }), 'strudel-dj-mix.wav')}>Download WAV</button>
                        <button type="button" className={controls} onClick={() => download(new Blob([JSON.stringify(completed.cueSheet, null, 2)], { type: 'application/json' }), 'strudel-dj-cue-sheet.json')}>Download cue sheet</button>
                        <button type="button" className={controls} onClick={() => download(new Blob([JSON.stringify(completed.project, null, 2)], { type: 'application/json' }), 'strudel-dj-project.json')}>Download project JSON</button>
                    </>
                )}
            </div>
        </section>
    );
}

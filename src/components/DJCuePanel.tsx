'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Headphones, Play, Square } from 'lucide-react';
import { openDjCueOutput, supportsDjCueOutput, type DjCueOutput } from '@/lib/dj/cueOutput';
import type { DjPreListenResult, DjSmartTransitionStyle } from '@/lib/dj/preListenRender';
import type { createDjSplitCueRouter } from '@/lib/dj/splitCueOutput';
import type { DjPreviewPlaybackResult } from '@/lib/studio/djChat';
import '@/styles/optical-key.css';

type Deck = 'A' | 'B';
type PreviewTarget = Deck | 'transition';
type CueGraph = {
    context: AudioContext;
    sourceA: AudioNode;
    sourceB: AudioNode;
    openSplitCue: ReturnType<typeof createDjSplitCueRouter>['open'];
};
type CueSession = {
    graph: CueGraph;
    source?: AudioNode;
} & (
    { kind: 'device'; output: DjCueOutput } |
    { kind: 'split'; output: ReturnType<CueGraph['openSplitCue']> }
);
type PreviewRequest = { controller: AbortController; origin: 'panel' | 'chat'; onEnded?: () => void };

export type DjCuePreviewHandle = {
    playPrivateMaster: (wav: Blob) => Promise<DjPreviewPlaybackResult>;
    playPreview: (wav: Blob, onEnded?: () => void) => Promise<DjPreviewPlaybackResult>;
    stopPreview: () => void;
};

const btnClass = 'optical-key optical-key--tab !min-h-11 !min-w-11 !px-2.5 !text-xs';

function disconnectDeck(session: CueSession) {
    if (!session.source) return;
    try {
        session.source.disconnect(session.output.input);
    } catch {
        // The mixer may already have torn the deck graph down.
    }
    session.source = undefined;
}

export function DJCuePanel({
    active,
    getGraph,
    onListenPreview,
    playbackRef,
}: {
    active: boolean;
    getGraph: () => Promise<CueGraph>;
    playbackRef?: Ref<DjCuePreviewHandle>;
    onListenPreview?: (input: {
        target: PreviewTarget;
        bars?: 2 | 4 | 8;
        style?: DjSmartTransitionStyle;
    }) => Promise<DjPreListenResult>;
}) {
    const [supported, setSupported] = useState<boolean | null>(null);
    const [sessionKind, setSessionKind] = useState<CueSession['kind'] | null>(null);
    const [confirmed, setConfirmed] = useState(false);
    const [testPlayed, setTestPlayed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [deck, setDeck] = useState<Deck | null>(null);
    const [notice, setNotice] = useState('');
    const [previewBusy, setPreviewBusy] = useState(false);
    const [previewPlaying, setPreviewPlaying] = useState(false);
    const [previewResult, setPreviewResult] = useState<DjPreListenResult | null>(null);
    const [previewStyle, setPreviewStyle] = useState<DjSmartTransitionStyle>('bass_swap');

    const previewSource = useRef<AudioBufferSourceNode | null>(null);
    const previewUrl = useRef<string | null>(null);
    const rendering = useRef<AbortController | null>(null);
    const auditioning = useRef<PreviewRequest | null>(null);
    const current = useRef<CueSession | null>(null);
    const request = useRef<AbortController | null>(null);

    const stopPreviewPlayback = useCallback(() => {
        const audition = auditioning.current;
        auditioning.current = null;
        audition?.controller.abort();
        const source = previewSource.current;
        previewSource.current = null;
        if (source) {
            source.onended = null;
            try { source.stop(); } catch { /* The source did not start. */ }
            source.disconnect();
        }
        setPreviewPlaying(false);
        audition?.onEnded?.();
    }, []);

    const discardPreview = useCallback(() => {
        rendering.current?.abort();
        rendering.current = null;
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = null;
        setPreviewResult(null);
        setPreviewBusy(false);
    }, []);

    const release = useCallback(() => {
        request.current?.abort();
        request.current = null;
        stopPreviewPlayback();
        const session = current.current;
        current.current = null;
        if (session) {
            disconnectDeck(session);
            session.output.close();
        }
        setDeck(null);
        setSessionKind(null);
        setConfirmed(false);
        setTestPlayed(false);
        setBusy(false);
    }, [stopPreviewPlayback]);

    useEffect(() => {
        setSupported(supportsDjCueOutput());
        return () => {
            release();
            discardPreview();
        };
    }, [release, discardPreview]);

    useEffect(() => {
        if (active) return;
        release();
        discardPreview();
        setNotice('');
    }, [active, release, discardPreview]);

    useEffect(() => {
        const session = current.current;
        if (!session?.output.active || !confirmed || !deck || previewPlaying) return;
        const source = deck === 'A' ? session.graph.sourceA : session.graph.sourceB;
        source.connect(session.output.input);
        session.source = source;
        return () => disconnectDeck(session);
    }, [confirmed, deck, previewPlaying]);

    const loseCue = useCallback(() => {
        release();
        discardPreview();
        setNotice('The output changed or audio was interrupted. Cue is off. Set up headphones again.');
    }, [release, discardPreview]);

    async function chooseOutput() {
        if (!active || !supported || request.current || current.current) return;
        stopPreviewPlayback();
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice('');
        const graph = getGraph();
        try {
            const output = await openDjCueOutput(
                graph.then(({ context }) => context),
                undefined,
                { signal: controller.signal, onLost: loseCue },
            );
            const ready = await graph;
            if (controller.signal.aborted) {
                output.close();
                return;
            }
            current.current = { kind: 'device', output, graph: ready };
            setSessionKind('device');
            setNotice('Select Test cue, then confirm that only your headphones played the tone.');
        } catch (error) {
            if (!controller.signal.aborted) {
                setNotice(error instanceof Error ? error.message : 'The separate cue output could not open.');
            }
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    async function chooseSplit(nextDeck: Deck) {
        const session = current.current;
        if (!active || request.current || session?.kind === 'device') return;
        if (session?.kind === 'split') {
            if (nextDeck === deck) {
                stopCue();
            } else {
                setDeck(nextDeck);
            }
            return;
        }
        stopPreviewPlayback();
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice('');
        try {
            const graph = await getGraph();
            if (controller.signal.aborted) return;
            if (graph.context.state !== 'running') await graph.context.resume();
            if (controller.signal.aborted) return;
            const output = graph.openSplitCue(loseCue);
            current.current = { kind: 'split', output, graph };
            setSessionKind('split');
            setDeck(nextDeck);
            setNotice('Connect a wired DJ splitter. Left is the master and right is headphones. Test the right output before cueing.');
        } catch (error) {
            if (!controller.signal.aborted) {
                setNotice(error instanceof Error ? error.message : 'Split cue could not start. Check the audio output and try again.');
            }
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    function stopCue() {
        release();
        setNotice('Headphone cue is off. The master uses stereo output.');
    }

    function confirmCue(next: boolean) {
        const session = current.current;
        if (!session?.output.active || (next && !testPlayed)) return;
        if (!next) {
            stopPreviewPlayback();
            disconnectDeck(session);
            if (session.kind === 'device') setDeck(null);
        }
        if (session.kind === 'split') session.output.setConfirmed(next);
        setConfirmed(next);
        setNotice(next ? 'Headphone cue is ready.' : 'Confirm your headphone connection to hear the cue again.');
    }

    function testCue() {
        const session = current.current;
        if (!session?.output.active) return;
        try {
            session.output.testTone();
            setTestPlayed(true);
        } catch {
            loseCue();
        }
    }

    async function handleRenderPreListen(target: PreviewTarget) {
        if (!onListenPreview || rendering.current) return;
        stopPreviewPlayback();
        discardPreview();
        const controller = new AbortController();
        rendering.current = controller;
        setPreviewBusy(true);
        try {
            const result = await onListenPreview({
                target,
                bars: target === 'transition' ? 4 : 2,
                style: previewStyle,
            });
            if (controller.signal.aborted) {
                if (result.previewUrl) URL.revokeObjectURL(result.previewUrl);
                return;
            }
            previewUrl.current = result.previewUrl ?? null;
            setPreviewResult(result);
            setNotice(result.message);
        } catch {
            if (!controller.signal.aborted) setNotice('Could not render pre-listen preview.');
        } finally {
            if (rendering.current === controller) {
                rendering.current = null;
                setPreviewBusy(false);
            }
        }
    }

    async function playPreview(wav: Blob, origin: PreviewRequest['origin'], onEnded?: () => void): Promise<DjPreviewPlaybackResult> {
        const session = current.current;
        if (!active || navigator.userActivation?.isActive === false) return { ok: false, message: 'Click the audition button in the DJ workspace to play this preview.' };
        if (request.current || (session && (!confirmed || !session.output.active))) {
            return { ok: false, message: 'Finish verifying the headphone output before auditioning.' };
        }
        stopPreviewPlayback();
        const controller = new AbortController();
        auditioning.current = { controller, origin, onEnded };
        setPreviewPlaying(true);
        try {
            const { context } = session?.graph ?? await getGraph();
            if (context.state !== 'running') await context.resume();
            const decoded = await context.decodeAudioData(await wav.arrayBuffer());
            if (controller.signal.aborted) return { ok: false, message: 'Preview stopped.' };
            if (current.current !== session || (session && !session.output.active)) {
                throw new Error('Cue output changed. Choose the output and audition again.');
            }
            const source = context.createBufferSource();
            source.buffer = decoded;
            previewSource.current = source;
            source.connect(session ? session.output.input : context.destination);
            source.start();
            source.onended = stopPreviewPlayback;
            return { ok: true, message: session ? 'Preview playing in headphones.' : 'Preview playing on the main output.' };
        } catch (error) {
            if (controller.signal.aborted) return { ok: false, message: 'Preview stopped.' };
            stopPreviewPlayback();
            return { ok: false, message: error instanceof Error ? error.message : 'Could not play preview.' };
        }
    }

    useImperativeHandle(playbackRef, () => ({
        async playPrivateMaster(wav) {
            if (!current.current?.output.active || !confirmed) {
                return {ok: false, message: 'Choose and verify a headphone cue output first.'};
            }
            return playPreview(wav, 'panel');
        },
        playPreview: (wav, onEnded) => playPreview(wav, 'chat', onEnded),
        stopPreview() {
            if (auditioning.current?.origin === 'chat') stopPreviewPlayback();
        },
    }));

    async function toggleAuditionPreview() {
        if (auditioning.current) stopPreviewPlayback();
        else if (previewResult?.wavBlob) {
            const result = await playPreview(previewResult.wavBlob, 'panel');
            if (!result.ok && result.message !== 'Preview stopped.') setNotice(result.message);
        }
    }

    return (
        <section
            aria-label="DJ headphone cue"
            className="flex flex-col gap-2.5 rounded-md border border-[var(--g3d-seam)] bg-[var(--g3d-subsoil)] p-3 text-[var(--g3d-bone)]"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider">
                    <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
                    Cue &amp; Listen First
                </h3>
                <div className="flex items-center gap-1" role="group" aria-label="Wired DJ splitter">
                    {(['A', 'B'] as const).map((target) => {
                        const selected = sessionKind === 'split' && deck === target;
                        return (
                            <button
                                key={target}
                                type="button"
                                aria-pressed={selected}
                                disabled={busy || sessionKind === 'device'}
                                onClick={() => void chooseSplit(target)}
                                title={`Wired splitter. Master left, Deck ${target} cue right.`}
                                className={btnClass}
                            >
                                Split {target}
                            </button>
                        );
                    })}
                </div>
            </div>

            {onListenPreview && (
                <div className="flex flex-wrap items-center gap-1.5">
                    <select
                        aria-label="Pre-listen transition style"
                        value={previewStyle}
                        onChange={(event) => setPreviewStyle(event.currentTarget.value as DjSmartTransitionStyle)}
                        className="min-h-11 rounded border border-[var(--g3d-seam)] bg-[var(--g3d-loam)] px-2 text-xs"
                    >
                        <option value="bass_swap">Bass Swap</option>
                        <option value="filter_sweep">Filter Sweep</option>
                        <option value="echo_out">Echo Out</option>
                        <option value="smooth_blend">Smooth Blend</option>
                    </select>
                    {(['A', 'B', 'transition'] as const).map((target) => (
                        <button
                            key={target}
                            type="button"
                            disabled={previewBusy}
                            onClick={() => void handleRenderPreListen(target)}
                            className={btnClass}
                        >
                            {target === 'transition' ? (previewBusy ? 'Rendering…' : 'Listen Mix') : `Listen ${target}`}
                        </button>
                    ))}
                    {previewResult?.ok && previewResult.wavBlob && (
                        <button
                            type="button"
                            aria-pressed={previewPlaying}
                            disabled={busy || Boolean(sessionKind && !confirmed)}
                            onClick={() => void toggleAuditionPreview()}
                            className={`${btnClass}${previewPlaying ? ' optical-key--alive' : ''}`}
                        >
                            {previewPlaying ? <Square className="h-3 w-3 fill-current" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}
                            {previewPlaying ? 'Stop Preview' : sessionKind ? 'Audition in headphones' : 'Audition on main output'}
                            {previewResult.peakDbfs !== undefined && (
                                <span aria-hidden="true" className="font-mono text-[10px] tabular-nums">
                                    {previewResult.peakDbfs.toFixed(1)} dB
                                </span>
                            )}
                        </button>
                    )}
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-[170px] flex-1 space-y-1 text-xs">
                    {supported === false && !sessionKind && !notice && (
                        <p role="status">Stereo master is active. Use a wired DJ splitter for private cue.</p>
                    )}
                    {notice && <p role="status">{notice}</p>}
                    {sessionKind && (
                        <label className="flex min-h-11 items-center gap-2">
                            <input
                                type="checkbox"
                                className="size-4 accent-[var(--g3d-brass)]"
                                disabled={!testPlayed}
                                checked={confirmed}
                                onChange={(event) => confirmCue(event.currentTarget.checked)}
                            />
                            I hear the test only in my headphones.
                        </label>
                    )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                    {!sessionKind && supported !== false && (
                        <button type="button" className={btnClass} onClick={() => void chooseOutput()} disabled={!supported || busy}>
                            Choose headphones
                        </button>
                    )}
                    {busy && <button type="button" className={btnClass} onClick={stopCue}>Cancel cue setup</button>}
                    {sessionKind && (
                        <>
                            <button type="button" className={btnClass} onClick={testCue}>
                                Test cue
                            </button>
                            {sessionKind === 'device' && (['A', 'B'] as const).map((target) => (
                                <button
                                    key={target}
                                    type="button"
                                    className={btnClass}
                                    disabled={!confirmed}
                                    aria-pressed={deck === target}
                                    onClick={() => setDeck(deck === target ? null : target)}
                                >
                                    Cue {target}
                                </button>
                            ))}
                            <button type="button" className={btnClass} onClick={stopCue}>
                                Turn cue off
                            </button>
                        </>
                    )}
                </div>
            </div>
        </section>
    );
}

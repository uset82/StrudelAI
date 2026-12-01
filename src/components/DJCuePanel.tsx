'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones, Play, Square } from 'lucide-react';
import { openDjCueOutput, supportsDjCueOutput, type DjCueOutput } from '@/lib/dj/cueOutput';
import type { DjPreListenResult, DjSmartTransitionStyle } from '@/lib/dj/preListenRender';

type Deck = 'A' | 'B';
type CueGraph = { context: AudioContext; sourceA: AudioNode; sourceB: AudioNode };

const btnClass =
    'inline-flex min-h-9 items-center gap-1.5 rounded border border-white/12 bg-[#151922] px-2.5 py-1 text-xs font-medium text-slate-100 transition-colors hover:border-sky-400/50 disabled:opacity-40';

export function DJCuePanel({
    active,
    canCueA,
    canCueB,
    getGraph,
    onListenPreview,
    splitCueDeck,
    onToggleSplitCue,
}: {
    active: boolean;
    canCueA: boolean;
    canCueB: boolean;
    getGraph: () => Promise<CueGraph>;
    onListenPreview?: (input: {
        target: 'A' | 'B' | 'transition';
        bars?: 2 | 4 | 8;
        style?: DjSmartTransitionStyle;
    }) => Promise<DjPreListenResult>;
    splitCueDeck?: Deck | null;
    onToggleSplitCue?: (deck: Deck) => void;
}) {
    const [supported, setSupported] = useState<boolean | null>(null);
    const [connected, setConnected] = useState(false);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [deck, setDeck] = useState<Deck | null>(null);
    const [notice, setNotice] = useState('');

    // Universal Offline "Listen First" state (works on 100% of phones, tablets & laptops)
    const [previewBusy, setPreviewBusy] = useState(false);
    const [previewPlaying, setPreviewPlaying] = useState(false);
    const [previewResult, setPreviewResult] = useState<DjPreListenResult | null>(null);
    const previewStyleRef = useRef<DjSmartTransitionStyle>('bass_swap');
    const [previewStyle, setPreviewStyle] = useState<DjSmartTransitionStyle>('bass_swap');
    const previewAudioCtxRef = useRef<AudioContext | null>(null);
    const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
    const previewUrlRef = useRef<string | null>(null);

    const current = useRef<{ graph: CueGraph; output: DjCueOutput; source?: AudioNode } | null>(null);
    const request = useRef<AbortController | null>(null);

    const stopPreviewPlayback = useCallback(() => {
        const src = previewSourceRef.current;
        const ctx = previewAudioCtxRef.current;
        previewSourceRef.current = null;
        previewAudioCtxRef.current = null;
        if (src) {
            src.onended = null;
            try {
                src.stop();
            } catch {}
            try {
                src.disconnect();
            } catch {}
        }
        if (ctx && ctx.state !== 'closed') {
            void ctx.close().catch(() => {});
        }
        setPreviewPlaying(false);
    }, []);

    const releasePreviewUrl = useCallback(() => {
        if (previewUrlRef.current) {
            URL.revokeObjectURL(previewUrlRef.current);
            previewUrlRef.current = null;
        }
    }, []);

    const release = useCallback(() => {
        request.current?.abort();
        request.current = null;
        const old = current.current;
        current.current = null;
        if (old?.source) {
            try {
                old.source.disconnect(old.output.input);
            } catch {
                /* already disconnected */
            }
        }
        old?.output.close();
        stopPreviewPlayback();
    }, [stopPreviewPlayback]);

    useEffect(() => {
        setSupported(supportsDjCueOutput());
        return () => {
            release();
            releasePreviewUrl();
        };
    }, [release, releasePreviewUrl]);

    useEffect(() => {
        if (active) return;
        release();
        releasePreviewUrl();
        setPreviewResult(null);
        setDeck(null);
        setConnected(false);
        setConfirmed(false);
        setBusy(false);
        setNotice('');
    }, [active, release, releasePreviewUrl]);

    useEffect(() => {
        const outlet = current.current;
        if (!outlet || !connected) return;
        if (outlet.source) {
            try {
                outlet.source.disconnect(outlet.output.input);
            } catch {
                /* already disconnected */
            }
            outlet.source = undefined;
        }
        const source =
            confirmed && deck === 'A' && canCueA
                ? outlet.graph.sourceA
                : confirmed && deck === 'B' && canCueB
                  ? outlet.graph.sourceB
                  : undefined;
        if (source) {
            source.connect(outlet.output.input);
            outlet.source = source;
        }
        return () => {
            if (!source || outlet.source !== source) return;
            try {
                source.disconnect(outlet.output.input);
            } catch {
                /* already disconnected */
            }
            outlet.source = undefined;
        };
    }, [deck, connected, confirmed, canCueA, canCueB]);

    async function chooseOutput() {
        if (!active || !supported || request.current || current.current) return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice('');
        const graph = getGraph();
        try {
            const output = await openDjCueOutput(
                graph.then(({ context }) => context),
                undefined,
                {
                    signal: controller.signal,
                    onLost: () => {
                        release();
                        setDeck(null);
                        setConnected(false);
                        setConfirmed(false);
                        setBusy(false);
                        setNotice('The device changed. Cue audio is off; choose an output again.');
                    },
                },
            );
            if (controller.signal.aborted) {
                output.close();
                return;
            }
            current.current = { output, graph: await graph };
            setConnected(true);
            setNotice('Confirm that Test cue sounds only in your headphones, then select a deck.');
        } catch (error) {
            void graph.catch(() => {});
            if (!controller.signal.aborted) {
                setNotice(error instanceof Error ? error.message : 'The separate cue output could not be opened.');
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
        setDeck(null);
        setConnected(false);
        setConfirmed(false);
        setBusy(false);
        setNotice('Headphone cue is off.');
    }

    function testCue() {
        try {
            current.current?.output.testTone();
        } catch {
            setNotice('The test tone could not play. Disconnect and select your output again.');
        }
    }

    async function handleRenderPreListen(target: 'A' | 'B' | 'transition') {
        if (!onListenPreview || previewBusy) return;
        stopPreviewPlayback();
        setPreviewBusy(true);
        try {
            const res = await onListenPreview({
                target,
                bars: target === 'transition' ? 4 : 2,
                style: previewStyleRef.current,
            });
            releasePreviewUrl();
            if (res.previewUrl) previewUrlRef.current = res.previewUrl;
            setPreviewResult(res);
            setNotice(res.message);
        } catch {
            setNotice('Could not render pre-listen preview.');
        } finally {
            setPreviewBusy(false);
        }
    }

    async function toggleAuditionPreview() {
        if (previewPlaying) {
            stopPreviewPlayback();
            return;
        }
        if (!previewResult?.wavBlob) return;
        try {
            const ctx = new AudioContext();
            previewAudioCtxRef.current = ctx;
            if (ctx.state === 'suspended') await ctx.resume();
            const raw = await previewResult.wavBlob.arrayBuffer();
            const decoded = await ctx.decodeAudioData(raw);
            if (previewAudioCtxRef.current !== ctx) return;
            const src = ctx.createBufferSource();
            previewSourceRef.current = src;
            src.buffer = decoded;
            // Route to isolated headphones if active, otherwise local monitor
            if (current.current && connected && confirmed) {
                src.connect(current.current.output.input);
            } else {
                src.connect(ctx.destination);
            }
            src.onended = () => stopPreviewPlayback();
            setPreviewPlaying(true);
            src.start();
        } catch {
            stopPreviewPlayback();
            setNotice('Could not play pre-listen buffer.');
        }
    }

    return (
        <section
            aria-label="DJ headphone cue"
            className="flex flex-col gap-2.5 rounded-md border border-white/10 bg-[#0e1218] p-3"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Headphones className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                        Cue &amp; Listen First
                    </h3>
                </div>

                {onToggleSplitCue && (
                    <div className="flex items-center gap-1" role="group" aria-label="Split ear cue">
                        {(['A', 'B'] as const).map((d) => (
                            <button
                                key={d}
                                type="button"
                                aria-pressed={splitCueDeck === d}
                                onClick={() => onToggleSplitCue(d)}
                                title={`Split-Cue Deck ${d} to Right Ear (Master Left)`}
                                className={`min-h-8 rounded border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                                    splitCueDeck === d
                                        ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                                        : 'border-white/10 bg-[#151922] text-slate-400 hover:text-slate-200'
                                }`}
                            >
                                Split {d}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {/* Universal Offline Listen-First Bar (Phone / Tablet / Laptop / IDE) */}
            {onListenPreview && (
                <div className="flex flex-wrap items-center gap-1.5 rounded border border-white/8 bg-[#080a0d] p-2">
                    <select
                        aria-label="Pre-listen transition style"
                        value={previewStyle}
                        onChange={(e) => {
                            const next = e.currentTarget.value as DjSmartTransitionStyle;
                            previewStyleRef.current = next;
                            setPreviewStyle(next);
                        }}
                        className="min-h-8 rounded border border-white/12 bg-[#151922] px-2 text-[11px] text-slate-200"
                    >
                        <option value="bass_swap">Bass Swap</option>
                        <option value="filter_sweep">Filter Sweep</option>
                        <option value="echo_out">Echo Out</option>
                        <option value="smooth_blend">Smooth Blend</option>
                    </select>
                    <button
                        type="button"
                        disabled={previewBusy}
                        onClick={() => void handleRenderPreListen('A')}
                        className={btnClass}
                    >
                        Listen A
                    </button>
                    <button
                        type="button"
                        disabled={previewBusy}
                        onClick={() => void handleRenderPreListen('B')}
                        className={btnClass}
                    >
                        Listen B
                    </button>
                    <button
                        type="button"
                        disabled={previewBusy}
                        onClick={() => void handleRenderPreListen('transition')}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded border border-sky-400/40 bg-sky-400/15 px-2.5 py-1 text-xs font-semibold text-sky-100 hover:border-sky-300"
                    >
                        {previewBusy ? 'Rendering…' : 'Listen Mix'}
                    </button>

                    {previewResult?.ok && previewResult.wavBlob && (
                        <button
                            type="button"
                            aria-pressed={previewPlaying}
                            onClick={() => void toggleAuditionPreview()}
                            className="ml-auto inline-flex min-h-9 items-center gap-1.5 rounded border border-emerald-400/50 bg-emerald-400/15 px-2.5 py-1 text-xs font-semibold text-emerald-100"
                        >
                            {previewPlaying ? <Square className="h-3 w-3 fill-current" /> : <Play className="h-3 w-3 fill-current" />}
                            {previewPlaying ? 'Stop Preview' : 'Audition'}
                            {previewResult.peakDbfs !== undefined && (
                                <span className="font-mono text-[10px] text-emerald-200/90 tabular-nums">
                                    {previewResult.peakDbfs.toFixed(1)} dB
                                </span>
                            )}
                        </button>
                    )}
                </div>
            )}

            {/* Dedicated Dual-DAC Hardware Headphone Output */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <div className="min-w-[180px] flex-1 space-y-1">
                    {supported === false && (
                        <p role="status">Single audio output detected — use Listen Mix or Split A/B above.</p>
                    )}
                    {notice && (
                        <p role="status" className="text-slate-200 tabular-nums">
                            {notice}
                        </p>
                    )}
                    {connected && (
                        <label className="flex items-center gap-2 text-slate-200">
                            <input
                                type="checkbox"
                                checked={confirmed}
                                onChange={(event) => {
                                    setConfirmed(event.currentTarget.checked);
                                    if (!event.currentTarget.checked) setDeck(null);
                                }}
                            />{' '}
                            I hear the test only in my headphones.
                        </label>
                    )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                    {!connected && (
                        <button
                            type="button"
                            className={btnClass}
                            onClick={() => void chooseOutput()}
                            disabled={!supported || busy}
                        >
                            Choose headphones
                        </button>
                    )}
                    {busy && (
                        <button type="button" className={btnClass} onClick={stopCue}>
                            Cancel cue setup
                        </button>
                    )}
                    {connected && (
                        <>
                            <button type="button" className={btnClass} onClick={testCue}>
                                Test cue
                            </button>
                            <button
                                type="button"
                                className={btnClass}
                                disabled={!confirmed || !canCueA}
                                aria-pressed={deck === 'A' && canCueA}
                                onClick={() => setDeck(deck === 'A' ? null : 'A')}
                            >
                                Cue A
                            </button>
                            <button
                                type="button"
                                className={btnClass}
                                disabled={!confirmed || !canCueB}
                                aria-pressed={deck === 'B' && canCueB}
                                onClick={() => setDeck(deck === 'B' ? null : 'B')}
                            >
                                Cue B
                            </button>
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

'use client';

import { useState } from 'react';
import type { DjTransitionIntent, DjTransitionPlan } from '@/lib/dj/transition';
import type { DjSmartTransitionStyle } from '@/lib/dj/preListenRender';

type Preview = { note: string; stamp: string; ready: boolean };
type Props = {
    proposal?: DjTransitionIntent;
    names: { A: string; B: string };
    grids: string;
    unlock: () => void;
    cuedFollower: 'A' | 'B' | null;
    prepareCue: (deck: 'A' | 'B') => string;
    running: DjTransitionPlan | null;
    status: string;
    style?: DjSmartTransitionStyle;
    onStyleChange?: (style: DjSmartTransitionStyle) => void;
    preview: (intent: DjTransitionIntent) => Preview;
    confirm: (intent: DjTransitionIntent, stamp: string) => boolean;
    cancel: () => void;
    stop: () => void;
    canStop: boolean;
};

const button =
    'min-h-8 rounded border border-white/14 bg-[#141f19] px-2.5 py-1 text-xs font-medium text-[#eef2eb] transition-colors hover:border-[#e6a652]/60 disabled:opacity-40';

export function DJTransitionPanel({
    proposal,
    names,
    grids,
    unlock,
    cuedFollower,
    prepareCue,
    running,
    status,
    style = 'smooth_blend',
    onStyleChange,
    preview,
    confirm,
    cancel,
    stop,
    canStop,
}: Props) {
    const [intent, setIntent] = useState<DjTransitionIntent>(proposal ?? { version: 1, from: 'A', bars: 8 });
    const [review, setReview] = useState<Preview | null>(null);
    const [portable, setPortable] = useState('');
    const [problem, setProblem] = useState('');
    const [notice, setNotice] = useState('');
    const destination = intent.from === 'A' ? 'B' : 'A';

    const update = (next: DjTransitionIntent) => {
        setIntent(next);
        setReview(null);
        setProblem('');
        setNotice('');
    };

    const importPlan = () => {
        try {
            const root = JSON.parse(portable) as { result?: unknown } | null;
            if (!root || typeof root !== 'object') throw new Error();
            const plan = ('result' in root ? root.result : root) as Partial<DjTransitionIntent> | undefined;
            if (
                !plan ||
                plan.version !== 1 ||
                (plan.from !== 'A' && plan.from !== 'B') ||
                (plan.bars !== 4 && plan.bars !== 8 && plan.bars !== 16)
            ) {
                throw new Error();
            }
            update({ version: 1, from: plan.from, bars: plan.bars });
            setNotice('Plan loaded for review. Nothing was played.');
            setPortable('');
        } catch {
            setProblem('Use a version 1 plan with from A/B and 4, 8, or 16 bars.');
        }
    };

    return (
        <section
            aria-label="DJ phrase transition"
            className="flex flex-wrap items-start justify-between gap-2.5 rounded-md border border-white/10 bg-[#0c140f] p-3 text-xs text-[#b9c8ba]"
        >
            <div className="min-w-[220px] flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#eef2eb]">
                        Phrase Transition
                    </h3>
                    <span className="text-[11px] text-[#8ca08e] tabular-nums">
                        {names[intent.from]} ({intent.from}) → {names[destination]} ({destination}) · {intent.bars} bars
                    </span>
                </div>

                <p aria-label="DJ deck grids" className="text-[11px] text-[#8ca08e] tabular-nums">
                    {grids}
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <label className="inline-flex items-center gap-1 text-[11px] text-[#b9c8ba]">
                        From
                        <select
                            aria-label="Transition source deck"
                            className="min-h-8 rounded border border-white/12 bg-[#141f19] px-2 py-0.5 text-[#eef2eb]"
                            disabled={!!running}
                            value={intent.from}
                            onChange={(event) =>
                                update({ ...intent, from: event.target.value === 'B' ? 'B' : 'A' })
                            }
                        >
                            <option value="A">Deck A</option>
                            <option value="B">Deck B</option>
                        </select>
                    </label>

                    <label className="inline-flex items-center gap-1 text-[11px] text-[#b9c8ba]">
                        Bars
                        <select
                            aria-label="Transition length in bars"
                            className="min-h-8 rounded border border-white/12 bg-[#141f19] px-2 py-0.5 text-[#eef2eb]"
                            disabled={!!running}
                            value={intent.bars}
                            onChange={(event) =>
                                update({
                                    ...intent,
                                    bars: Number(event.target.value) as DjTransitionIntent['bars'],
                                })
                            }
                        >
                            <option value={4}>4</option>
                            <option value={8}>8</option>
                            <option value={16}>16</option>
                        </select>
                    </label>

                    {onStyleChange && (
                        <label className="inline-flex items-center gap-1 text-[11px] text-[#b9c8ba]">
                            Curve
                            <select
                                aria-label="Transition mix style"
                                className="min-h-8 rounded border border-white/12 bg-[#141f19] px-2 py-0.5 text-[#eef2eb]"
                                disabled={!!running}
                                value={style}
                                onChange={(event) =>
                                    onStyleChange(event.target.value as DjSmartTransitionStyle)
                                }
                            >
                                <option value="smooth_blend">Smooth Blend</option>
                                <option value="bass_swap">Bass Swap</option>
                                <option value="filter_sweep">Filter Sweep</option>
                                <option value="echo_out">Echo Out</option>
                            </select>
                        </label>
                    )}
                </div>

                {review && (
                    <p className={review.ready ? 'text-emerald-200 tabular-nums' : 'text-amber-200'}>
                        {review.note}
                    </p>
                )}
                {status && (
                    <p role="status" className="text-[#eef2eb] tabular-nums">
                        {status}
                    </p>
                )}
                {notice && (
                    <p role="status" className="text-[#eef2eb] tabular-nums">
                        {notice}
                    </p>
                )}

                <details className="pt-0.5">
                    <summary className="cursor-pointer text-[11px] text-[#8ca08e] hover:text-[#eef2eb]">
                        Import CLI or MCP transition plan
                    </summary>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                        <textarea
                            aria-label="Transition plan JSON"
                            rows={2}
                            maxLength={4096}
                            className="min-w-[180px] flex-1 rounded border border-white/10 bg-[#080e0b] p-2 font-mono text-[#eef2eb]"
                            value={portable}
                            disabled={!!running}
                            onChange={(event) => {
                                setPortable(event.target.value);
                                setProblem('');
                            }}
                            placeholder={'{"version":1,"from":"A","bars":8}'}
                        />
                        <button
                            type="button"
                            className={button}
                            onClick={importPlan}
                            disabled={!!running || !portable.trim()}
                        >
                            Load plan
                        </button>
                    </div>
                    {problem && (
                        <p role="alert" className="mt-1 text-rose-300">
                            {problem}
                        </p>
                    )}
                </details>
            </div>

            <div className="flex flex-wrap gap-1.5">
                {!running && (
                    <button type="button" className={button} onClick={unlock}>
                        Enable DJ audio
                    </button>
                )}
                {!running && (
                    <button
                        type="button"
                        className={button}
                        onClick={() => {
                            setReview(null);
                            setNotice(prepareCue(destination));
                        }}
                    >
                        Prepare {destination} at cue 1
                    </button>
                )}
                {!running && (
                    <button
                        type="button"
                        className={button}
                        onClick={() => {
                            setReview(preview(intent));
                            setNotice('');
                        }}
                    >
                        Preview transition
                    </button>
                )}
                {!running && (
                    <button
                        type="button"
                        className="min-h-8 rounded border border-emerald-400/50 bg-emerald-400/15 px-2.5 py-1 text-xs font-semibold text-emerald-100 transition-colors hover:border-emerald-300 disabled:opacity-40"
                        disabled={!review?.ready}
                        onClick={() => {
                            if (review) {
                                confirm(intent, review.stamp);
                                setReview(null);
                            }
                        }}
                    >
                        {cuedFollower === destination ? 'Confirm next phrase' : 'Confirm next bar'}
                    </button>
                )}
                {running && (
                    <button type="button" className={button} onClick={cancel}>
                        Cancel transition
                    </button>
                )}
                {canStop && (
                    <button
                        type="button"
                        className="min-h-8 rounded border border-rose-400/50 bg-rose-400/15 px-2.5 py-1 text-xs font-semibold text-rose-100 transition-colors hover:border-rose-300"
                        onClick={stop}
                    >
                        Stop DJ decks
                    </button>
                )}
            </div>
        </section>
    );
}

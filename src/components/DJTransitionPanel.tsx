'use client';

import { useState } from 'react';
import type { DjTransitionIntent, DjTransitionPlan } from '@/lib/dj/transition';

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
    preview: (intent: DjTransitionIntent) => Preview;
    confirm: (intent: DjTransitionIntent, stamp: string) => boolean;
    cancel: () => void;
    stop: () => void;
    canStop: boolean;
};
const button = 'rounded border border-white/15 px-2.5 py-1.5 text-xs text-slate-100 hover:border-cyan-300/60 disabled:opacity-40';

export function DJTransitionPanel({ proposal, names, grids, unlock, cuedFollower, prepareCue, running, status, preview, confirm, cancel, stop, canStop }: Props) {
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
            if (!plan || plan.version !== 1 || (plan.from !== 'A' && plan.from !== 'B') || (plan.bars !== 4 && plan.bars !== 8 && plan.bars !== 16)) throw new Error();
            update({ version: 1, from: plan.from, bars: plan.bars });
            setNotice('Plan loaded for review. Nothing was played.');
            setPortable('');
        } catch {
            setProblem('Use a version 1 plan with from A/B and 4, 8, or 16 bars.');
        }
    };

    return (
        <section aria-label="DJ phrase transition" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#10161d] p-3 text-xs text-slate-300">
            <div className="min-w-[240px] flex-1 space-y-2">
                <h3 className="font-semibold text-slate-100">Phrase transition</h3>
                <p>Verify both grids, prepare the incoming deck at cue 1 and play the leader. The incoming deck starts with the fade on the next eight-bar phrase. For two playing decks, Beat Match first.</p>
                <p aria-label="DJ deck grids">{grids}</p>
                <div className="flex flex-wrap items-center gap-2">
                    <label>From <select aria-label="Transition source deck" className="rounded bg-[#111827] px-2 py-1" disabled={!!running} value={intent.from}
                        onChange={event => update({ ...intent, from: event.target.value === 'B' ? 'B' : 'A' })}>
                        <option value="A">Deck A</option><option value="B">Deck B</option>
                    </select></label>
                    <label>Bars <select aria-label="Transition length in bars" className="rounded bg-[#111827] px-2 py-1" disabled={!!running} value={intent.bars}
                        onChange={event => update({ ...intent, bars: Number(event.target.value) as DjTransitionIntent['bars'] })}>
                        <option value={4}>4</option><option value={8}>8</option><option value={16}>16</option>
                    </select></label>
                </div>
                <p>{names[intent.from]} ({intent.from}) → {names[destination]} ({destination}) · {intent.bars} bars · {cuedFollower === destination ? 'next eight-bar phrase' : 'next safe bar'} after approval</p>
                {review && <p className={review.ready ? 'text-cyan-100' : 'text-amber-200'}>{review.note}</p>}
                {status && <p role="status">{status}</p>}
                {notice && <p role="status">{notice}</p>}
                <details>
                    <summary className="cursor-pointer text-slate-400">Import CLI or MCP transition plan</summary>
                    <div className="mt-2 flex flex-wrap gap-1">
                        <textarea aria-label="Transition plan JSON" rows={2} maxLength={4096} className="min-w-[180px] flex-1 rounded bg-slate-950 p-2 font-mono" value={portable} disabled={!!running}
                            onChange={event => { setPortable(event.target.value); setProblem(''); }} placeholder={'{"version":1,"from":"A","bars":8}'} />
                        <button type="button" className={button} onClick={importPlan} disabled={!!running || !portable.trim()}>Load plan</button>
                    </div>
                    {problem && <p role="alert" className="mt-1 text-rose-300">{problem}</p>}
                </details>
            </div>
            <div className="flex flex-wrap gap-2">
                {!running && <button type="button" className={button} onClick={unlock}>Enable DJ audio</button>}
                {!running && <button type="button" className={button} onClick={() => {
                    setReview(null); setNotice(prepareCue(destination));
                }}>Prepare {destination} at cue 1</button>}
                {!running && <button type="button" className={button} onClick={() => {
                    setReview(preview(intent));
                    setNotice('');
                }}>Preview transition</button>}
                {!running && <button type="button" className={button} disabled={!review?.ready}
                    onClick={() => { if (review) { confirm(intent, review.stamp); setReview(null); } }}>{cuedFollower === destination ? 'Confirm next phrase' : 'Confirm next bar'}</button>}
                {running && <button type="button" className={button} onClick={cancel}>Cancel transition</button>}
                {canStop && <button type="button" className={button} onClick={stop}>Stop DJ decks</button>}
            </div>
        </section>
    );
}

'use client';

import { useId, useState } from 'react';
import type { useMixerDraft } from '@/hooks/useMixerDraft';

type Props = ReturnType<typeof useMixerDraft>['controls'];
const button = 'min-h-8 rounded border border-white/15 px-2.5 py-1 text-xs font-medium text-slate-100 hover:border-blue-300/50 focus-visible:outline-2 focus-visible:outline-blue-300 disabled:opacity-50';

export function MixerDraftPanel({ snapshot, draft, notice, canUndo, stage, apply, discard, undoLastEdit }: Props) {
    const headingId = useId();
    const [source, setSource] = useState('');
    const [inputError, setInputError] = useState('');
    const stale = draft && snapshot?.revision !== draft.plan.baseRevision;
    return (
        <section aria-labelledby={headingId} className="max-h-[35vh] shrink-0 overflow-y-auto border-b border-white/10 bg-[#141822] px-3 py-2 text-xs text-slate-300 studio-scrollbar">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 id={headingId} className="font-semibold text-slate-100">Mixer drafts</h3>
                <span className="font-mono tabular-nums text-slate-400">Mixer revision {snapshot?.revision ?? 'unavailable'}</span>
                {canUndo && <button type="button" className={button} onClick={undoLastEdit}>Undo mixer edit</button>}
            </div>
            {draft && <div className="mt-2 flex flex-wrap items-start gap-2 border-l-2 border-blue-400/55 bg-[#1b202c] p-2">
                <ul className="min-w-36 flex-1 space-y-0.5 font-mono text-slate-100">
                    {draft.changes.map(change => <li key={change}>{change}</li>)}
                </ul>
                <button type="button" disabled={Boolean(stale)} onClick={apply} className={`${button} border-blue-400/50 bg-blue-400/10`}>Apply mixer draft</button>
                <button type="button" onClick={discard} className={button}>Discard mixer draft</button>
                {stale && <p className="basis-full text-amber-200">The mixer changed. Prepare a fresh draft.</p>}
            </div>}
            {snapshot && <details className="mt-1">
                <summary className="w-fit cursor-pointer text-slate-300 focus-visible:outline-2 focus-visible:outline-blue-300">Current mixer settings</summary>
                <p className="mt-1 tabular-nums">Tempo <output aria-label="Mixer tempo">{snapshot.bpm} BPM</output></p>
                <p>Scale <output aria-label="Mixer scale">{snapshot.scale ?? 'Not set'}</output></p>
                <dl className="my-1 grid gap-1 sm:grid-cols-2 xl:grid-cols-3">
                    {Object.entries(snapshot.tracks).map(([id, track]) => <div key={id} className="rounded border border-white/10 p-1.5">
                        <dt className="capitalize text-slate-100">{id}</dt>
                        <dd className="font-mono tabular-nums"><output aria-label={`${id} gain`}>{Math.round(track.gain * 100)}%</output> · Mute <output aria-label={`${id} mute`}>{track.muted ? 'On' : 'Off'}</output> · Solo <output aria-label={`${id} solo`}>{track.solo ? 'On' : 'Off'}</output></dd>
                    </div>)}
                </dl>
            </details>}
            <details className="mt-1">
                <summary className="w-fit cursor-pointer text-slate-300 focus-visible:outline-2 focus-visible:outline-blue-300">Import an IDE mixer plan</summary>
                <label className="mt-1 block max-w-xl">Mixer plan JSON<textarea rows={2} maxLength={4096} spellCheck={false} value={source} onChange={event => setSource(event.currentTarget.value)}
                    className="mt-1 block w-full rounded border border-white/15 bg-[#080a0d] p-2 font-mono text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-300" /></label>
                <button type="button" className={`${button} mt-1`} disabled={!source.trim()} onClick={() => {
                    setInputError('');
                    try {
                        const raw: unknown = JSON.parse(source);
                        const result = raw && typeof raw === 'object' && 'result' in raw ? raw.result : raw;
                        const plan = result && typeof result === 'object' && 'plan' in result ? result.plan : result;
                        if (stage(plan).ok) setSource('');
                    } catch { setInputError('Paste valid JSON for a versioned mixer plan.'); }
                }}>Preview mixer draft</button>
            </details>
            {(notice || inputError) && <p role="status" className="mt-1">{inputError || notice}</p>}
        </section>
    );
}

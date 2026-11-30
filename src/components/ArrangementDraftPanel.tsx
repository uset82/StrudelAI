'use client';

import { useRef, useState } from 'react';
import type { useArrangementDraft } from '@/hooks/useArrangementDraft';

type Props = ReturnType<typeof useArrangementDraft>['controls'];
const button = 'rounded border border-white/15 px-2 py-1 text-xs text-slate-200 hover:border-blue-300/60 focus-visible:outline-2 focus-visible:outline-blue-300 disabled:opacity-40';

export function ArrangementDraftPanel({ revision, isPlaying, draft, feedback, canUndo, previewJson, apply, discard, undoLastEdit }: Props) {
    const [source, setSource] = useState('');
    const applyButton = useRef<HTMLButtonElement>(null);
    const discardButton = useRef<HTMLButtonElement>(null);
    const stale = draft !== null && draft.plan.baseRevision !== revision;
    return (
        <section aria-labelledby="arrangement-drafts-title" className="shrink-0 border-b border-white/10 bg-[#10131a] px-3 py-2 text-xs text-slate-300">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 id="arrangement-drafts-title" className="font-semibold text-slate-100">Arrangement drafts</h3>
                <span className="font-mono tabular-nums text-slate-400">Arrangement revision {revision}</span>
                {canUndo && <button type="button" disabled={isPlaying} className={button} onClick={undoLastEdit}>Undo arrangement edit</button>}
            </div>
            {draft && (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-l-2 border-amber-400/50 bg-[#151922] px-2 py-1.5">
                    <p className="min-w-0 break-words text-slate-100">{draft.summary}</p>
                    {draft.sourceChange && <dl className="basis-full space-y-1">
                        <dt>Current clip source</dt>
                        <dd><code aria-label="Current clip source" className="block max-h-24 overflow-auto whitespace-pre-wrap break-all">{draft.sourceChange.before}</code></dd>
                        <dt>Proposed clip source</dt>
                        <dd><code aria-label="Proposed clip source" className="block max-h-24 overflow-auto whitespace-pre-wrap break-all">{draft.sourceChange.after}</code></dd>
                    </dl>}
                    <button type="button" ref={applyButton} disabled={stale || isPlaying} className={`${button} border-blue-400/50 text-blue-100`} onClick={apply}>Apply to arrangement</button>
                    <button type="button" ref={discardButton} className={button} onClick={discard}>Discard arrangement draft</button>
                </div>
            )}
            {stale && <p className="mt-1 text-amber-200">The arrangement changed. Read the current revision and request a new plan.</p>}
            {!stale && isPlaying && (draft || canUndo) && <p className="mt-1 text-amber-200">Pause Arrange to apply or undo an edit.</p>}
            <details className="mt-1">
                <summary className="w-fit cursor-pointer text-slate-300 focus-visible:outline-2 focus-visible:outline-blue-300">Import an IDE arrangement plan</summary>
                <label htmlFor="arrangement-plan-json" className="mt-2 block text-slate-300">Arrangement plan JSON</label>
                <textarea id="arrangement-plan-json" value={source} onChange={(event) => setSource(event.currentTarget.value)} maxLength={4096} rows={3}
                    spellCheck={false} className="mt-1 block max-h-32 w-full max-w-2xl resize-y rounded border border-white/10 bg-[#080a0d] p-2 font-mono text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-300" />
                <button type="button" className={`${button} mt-1`} disabled={!source.trim()} onClick={(event) => {
                    if (!previewJson(source)) return;
                    setSource('');
                    const details = event.currentTarget.closest('details');
                    if (details) details.open = false;
                    requestAnimationFrame(() => (applyButton.current?.disabled ? discardButton.current : applyButton.current)?.focus());
                }}>Preview arrangement edit</button>
            </details>
            {feedback && <p role="status" className="mt-1 text-slate-300">{feedback}</p>}
        </section>
    );
}

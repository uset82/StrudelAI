'use client';

import { useRef, type ReactNode } from 'react';
import { STUDIO_TRACKS, type StudioProject, type StudioTrack } from '@/lib/studio/commands';

export type StudioDraftPanelProps = {
    project: StudioProject;
    feedback: string;
    auditioning: boolean;
    placement: 'chat' | 'code' | 'garden';
    onOpen: (track: StudioTrack) => void;
    onEdit: (source: string) => void;
    onAction: (action: 'test' | 'audition' | 'apply' | 'discard' | 'undo' | 'redo') => void;
    onImport: (file: File) => void;
    onShowCode?: () => void;
    channelRows?: ReactNode;
};

const button = 'rounded border border-white/15 px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-300/60 disabled:opacity-40 disabled:hover:border-white/15';

export function StudioDraftPanel({ project, feedback, auditioning, placement, onOpen, onEdit, onAction, onImport, onShowCode, channelRows }: StudioDraftPanelProps) {
    const fileInput = useRef<HTMLInputElement>(null);
    const draft = project.draft;
    const batch = project.multiDraft;
    const stale = draft && draft.baseRevision !== project.revision;
    if (!draft && !batch && placement === 'chat' && !feedback && !project.undo.length && !project.redo.length) return null;
    const surface = placement === 'chat' ? 'chat' : placement === 'garden' ? 'Garden' : 'Code';

    function exportSnapshot() {
        const portable = { ...project, undo: [], redo: [], receipts: [] };
        const url = URL.createObjectURL(new Blob([JSON.stringify(portable, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'studio-project.json';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return (
        <section aria-label={`Track drafts in ${surface}`} className="max-h-[45vh] shrink-0 overflow-auto border-b border-white/10 bg-[#121721] p-2.5 text-xs text-slate-200">
            <div className="flex flex-wrap items-center gap-2">
                <strong>{batch ? `Multi-track draft · ${batch.edits.length} tracks` : draft ? `${draft.trackId.toUpperCase()} · track draft` : channelRows ? 'Channel rack' : 'Track drafts'}</strong>
                <span className="text-[10px] text-slate-400">Revision {project.revision}</span>
                <button type="button" className={button} onClick={() => onAction('undo')} disabled={!project.undo.length}>Undo</button>
                <button type="button" className={button} onClick={() => onAction('redo')} disabled={!project.redo.length}>Redo</button>
                {onShowCode && (draft || batch) && <button type="button" className={button} onClick={onShowCode}>Open in Code</button>}
            </div>
            {placement === 'code' && (
                <div className="mt-2 flex flex-wrap gap-1">
                    {!channelRows && STUDIO_TRACKS.map((track) => <button type="button" className={button} aria-pressed={draft?.trackId === track} disabled={Boolean(batch)} key={track} onClick={() => onOpen(track)}>{track}</button>)}
                    <button type="button" className={button} onClick={exportSnapshot}>Export snapshot</button>
                    <button type="button" className={button} onClick={() => fileInput.current?.click()}>Import CLI draft</button>
                    <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = '';
                        if (file) onImport(file);
                    }} />
                </div>
            )}
            {channelRows}
            {batch && <div id={`studio-draft-${placement}`} tabIndex={-1} className="my-2 space-y-2">
                <p>Review all changes against revision {batch.baseRevision}. Apply and Undo affect these tracks together.</p>
                {batch.edits.map(edit => <section key={edit.trackId} aria-label={`${edit.trackId} comparison`}>
                    <strong>{edit.trackId}</strong>
                    <div className="grid gap-2 sm:grid-cols-2">
                        <div>Applied<pre className="whitespace-pre-wrap break-words text-rose-300">{project.tracks[edit.trackId] || 'silence'}</pre></div>
                        <div>Proposed<pre className="whitespace-pre-wrap break-words text-emerald-300">{edit.source}</pre></div>
                    </div>
                </section>)}
                {batch.baseRevision !== project.revision && <p className="text-amber-300">The project changed. Discard and prepare a fresh draft.</p>}
                <div className="flex flex-wrap gap-1">
                    <button type="button" className={button} disabled={batch.baseRevision !== project.revision} onClick={() => onAction('apply')}>Apply all tracks</button>
                    <button type="button" className={button} onClick={() => onAction('discard')}>Discard all changes</button>
                </div>
            </div>}
            {draft && (
                <>
                    {draft.range && <p>Replace characters [{draft.range.start}, {draft.range.end}): <code>{draft.range.expected || '(insert)'}</code> → <code>{draft.range.replacement || '(delete)'}</code>. Apply or discard this selection before editing again.</p>}
                    <textarea id={`studio-draft-${placement}`} aria-label={`${draft.trackId} Strudel draft`} readOnly={!!draft.range} spellCheck={false} maxLength={4096} value={draft.source} onChange={(event) => onEdit(event.target.value)} rows={3}
                        className="mt-2 block w-full resize-y rounded border border-white/15 bg-[#0b1018] p-2 font-mono text-xs text-slate-100" />
                    <details className="my-1 text-slate-400">
                        <summary className="cursor-pointer">Compare with applied track</summary>
                        <div className="my-1 grid gap-2 sm:grid-cols-2">
                            <div>Applied<pre className="whitespace-pre-wrap break-words text-rose-300">{project.tracks[draft.trackId] || 'silence'}</pre></div>
                            <div>Draft<pre className="whitespace-pre-wrap break-words text-emerald-300">{draft.source}</pre></div>
                        </div>
                    </details>
                    {stale && <p className="my-1 text-amber-300">{draft.range ? 'The session changed. Discard and select the range again.' : 'The session changed. Review the comparison, then Test to rebase.'}</p>}
                    {draft.diagnostics.map(({ line, column, message }) => (
                        <p key={`${line}:${column}:${message}`} className="my-1 text-rose-300">{line}:{column} · {message}</p>
                    ))}
                    <div className="flex flex-wrap gap-1">
                        {!draft.range && <button type="button" className={button} onClick={() => onAction('test')}>Test</button>}
                        <button type="button" className={button} disabled={Boolean(stale || draft.diagnostics.length)} onClick={() => onAction('audition')}>{auditioning ? 'Return to original' : 'Audition next bar'}</button>
                        <button type="button" className={button} disabled={Boolean(stale || draft.diagnostics.length)} onClick={() => onAction('apply')}>Apply draft</button>
                        <button type="button" className={button} onClick={() => onAction('discard')}>Discard</button>
                    </div>
                </>
            )}
            {feedback && <p role="status" className="mt-1.5 text-[11px] text-slate-300">{feedback}</p>}
        </section>
    );
}

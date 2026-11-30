'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { buildStudioDjSetPlan, type StudioDjSetPlan } from '@/lib/studio/djSetPlan';
import { DEFAULT_DJ_SET } from '@/lib/studio/djChat';

export type DJSetProposal = { id: string; plan: StudioDjSetPlan; review?: import('@/lib/studio/browser-dj-session').DjReview };
type ReviewedSet = Extract<ReturnType<typeof buildStudioDjSetPlan>, { ok: true }>;

const button = 'min-h-8 rounded border border-white/15 px-2.5 py-1 text-xs font-medium text-slate-100 hover:border-amber-300/50 focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-45';

function downloadSetPlan(plan: StudioDjSetPlan) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'strudel-dj-set.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DJSetDraftPanel({ proposal, active, blocked, mediaBusy, names, sourceIds, load, dismiss }: {
    proposal?: DJSetProposal | null;
    active: boolean;
    blocked: boolean;
    mediaBusy: boolean;
    names: { A: string; B: string };
    sourceIds: { A: string; B: string };
    load: (plan: StudioDjSetPlan, signal: AbortSignal) => Promise<boolean>;
    dismiss?: (id: string) => void;
}) {
    const initial = proposal ? buildStudioDjSetPlan(proposal.plan) : null;
    const [draft, setDraft] = useState<ReviewedSet | null>(initial?.ok ? initial : null);
    const [portable, setPortable] = useState('');
    const [notice, setNotice] = useState(initial?.ok ? 'Set ready for review. Nothing has loaded or played.' : '');
    const [error, setError] = useState(false);
    const [loading, setLoading] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const consumedId = useRef(proposal?.id);
    const requestRef = useRef<AbortController | null>(null);
    const reviewed = proposal?.review;

    useEffect(() => {
        if (!reviewed) return;
        const abort = () => { requestRef.current?.abort(); setDraft(null); setNotice('IDE review ended. No new approval is possible.'); };
        if (reviewed.signal.aborted || reviewed.expiresAt <= Date.now()) abort();
        else reviewed.signal.addEventListener('abort', abort, { once: true });
        const timer = window.setTimeout(() => { abort(); reviewed.settle(false); }, Math.max(0, reviewed.expiresAt - Date.now()));
        return () => { clearTimeout(timer); reviewed.signal.removeEventListener('abort', abort); };
    }, [reviewed]);

    const preview = useCallback((raw: unknown) => {
        const result = buildStudioDjSetPlan(raw);
        if (!result.ok) { setNotice(`Invalid DJ set. ${result.message}`); setError(true); return false; }
        setDraft(result);
        setLoaded(false);
        setError(false);
        setNotice('Set ready for review. Nothing has loaded or played.');
        return true;
    }, []);

    useEffect(() => {
        if (!active || !proposal || proposal.review?.signal.aborted || consumedId.current === proposal.id || requestRef.current) return;
        consumedId.current = proposal.id;
        preview(proposal.plan);
    }, [active, loading, preview, proposal]);

    useEffect(() => {
        if (!active) return;
        return () => { requestRef.current?.abort(); };
    }, [active]);

    const importPlan = () => {
        try {
            const parsed: unknown = JSON.parse(portable);
            const payload = parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : parsed;
            const plan = payload && typeof payload === 'object' && 'plan' in payload ? payload.plan : payload;
            if (preview(plan)) setPortable('');
        } catch {
            setError(true);
            setNotice('Paste a valid version 1 DJ set plan or CLI/MCP result.');
        }
    };

    const loadPlan = async () => {
        if (!active || !draft || blocked || mediaBusy || requestRef.current || reviewed?.signal.aborted || (reviewed && reviewed.expiresAt <= Date.now())) return;
        if (reviewed && (consumedId.current !== proposal?.id || JSON.stringify(draft.plan) !== JSON.stringify(reviewed.plan))) return;
        const request = new AbortController();
        requestRef.current = request;
        setLoading(true);
        setError(false);
        setNotice('Preparing both recordings. Neither deck starts while loading.');
        try {
            const didLoad = await load(draft.plan, request.signal);
            reviewed?.settle(didLoad && !request.signal.aborted);
            if (request.signal.aborted) {
                setNotice('Set load cancelled. Your current decks were left in place.');
            } else if (didLoad) {
                setLoaded(true);
                setNotice('Both decks loaded and stopped. Phrase transition settings are ready below; no fade has been scheduled.');
            } else {
                setError(true);
                setNotice('The set wasn’t loaded. See DJ audio sources for details.');
            }
        } catch {
            reviewed?.settle(false);
            if (!request.signal.aborted) { setError(true); setNotice('The set could not load. Your decks are unchanged.'); }
        } finally {
            if (requestRef.current === request) { requestRef.current = null; setLoading(false); }
        }
    };

    const deckIdsMatch = !!draft && (['A', 'B'] as const).every(deck => sourceIds[deck] === draft.plan.decks[deck]);

    return (
        <section aria-labelledby="dj-set-drafts" className="space-y-2 rounded-lg border border-white/10 bg-[#141822] p-3 text-xs text-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h3 id="dj-set-drafts" className="font-semibold text-slate-100">DJ set drafts</h3>
                    <p className="mt-0.5 text-slate-400">Review a two-track plan before replacing the decks. This doesn’t play, record, or export.</p>
                </div>
                <button type="button" className={button} disabled={loading || !!reviewed} onClick={() => preview(DEFAULT_DJ_SET)}>Prepare demo set</button>
            </div>
            {draft && <div className="flex flex-wrap items-start justify-between gap-3 border-l-2 border-amber-400/60 bg-[#1b202c] p-2">
                <div className="min-w-[190px] flex-1 space-y-1">
                    <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                        {(['A', 'B'] as const).map(deck => (
                            <div key={deck} className="contents">
                                <dt className="font-semibold text-slate-100">Deck {deck}</dt>
                                <dd>{draft.tracks[deck].title} <span className="text-slate-400">· {draft.tracks[deck].artist} · {draft.tracks[deck].bpm} BPM (artist) · </span>
                                    <a className="underline" href={draft.tracks[deck].licenseUrl} target="_blank" rel="noreferrer">CC0</a></dd>
                            </div>
                        ))}
                    </dl>
                    <p>{draft.plan.transition.bars} bars from Deck {draft.plan.transition.from} to Deck {draft.plan.transition.from === 'A' ? 'B' : 'A'}. Set or verify both downbeats before beat matching.</p>
                    <p className="text-slate-400">{loaded && deckIdsMatch ? 'The planned pair is loaded.' : `Currently: ${names.A} on A, ${names.B} on B.`}</p>
                    {blocked && <p className="text-amber-200">Stop both decks, pads and any recording before loading.</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                    {loading ? <button type="button" className={button} onClick={() => requestRef.current?.abort()}>Cancel set load</button> : <>
                        <button type="button" className={`${button} border-amber-400/50 bg-amber-400/10`} disabled={blocked || mediaBusy} onClick={() => void loadPlan()}>Load planned decks</button>
                        <button type="button" className={button} onClick={() => downloadSetPlan(draft.plan)}>Download set plan</button>
                        <button type="button" className={button} onClick={() => {
                            reviewed?.settle(false);
                            if (consumedId.current) dismiss?.(consumedId.current);
                            setDraft(null); setNotice('Set draft discarded.'); setError(false);
                        }}>Discard set draft</button>
                    </>}
                </div>
            </div>}
            <details>
                <summary className="w-fit cursor-pointer text-slate-400 focus-visible:outline-2 focus-visible:outline-amber-300">Import an IDE DJ set plan</summary>
                <label className="mt-1 block">DJ set plan JSON<textarea value={portable} onChange={event => setPortable(event.currentTarget.value)} maxLength={4096} rows={3} spellCheck={false}
                    className="mt-1 block w-full max-w-xl rounded border border-white/15 bg-[#080a0d] p-2 font-mono focus-visible:outline-2 focus-visible:outline-amber-300" /></label>
                <button type="button" className={`${button} mt-1`} disabled={loading || !!reviewed || !portable.trim()} onClick={importPlan}>Preview DJ set</button>
            </details>
            {notice && <p role={error ? 'alert' : 'status'} className={error ? 'text-rose-300' : 'text-slate-300'}>{notice}</p>}
        </section>
    );
}

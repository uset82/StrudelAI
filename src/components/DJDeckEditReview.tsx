'use client';

import { useState } from 'react';
import type { DjDeckEditPlan, DjDeckEditState } from '@/lib/studio/djDeckEditPlan';

export type DeckReview = { plan: DjDeckEditPlan; base: DjDeckEditState; generation: number };
const button = 'rounded border border-white/20 px-2 py-1 text-xs disabled:opacity-40';
export function DJDeckEditReview({ draft, stage, apply, discard, blocked }: {
    draft: DeckReview | null; stage: (json: string) => string; apply: () => string; discard: () => void; blocked: boolean;
}) {
    const [json, setJson] = useState(''), [notice, setNotice] = useState('');
    return <section aria-label="DJ deck edit draft" className="space-y-2 rounded-lg border border-white/10 bg-[#141822] p-3 text-xs text-slate-200">
        <h3 className="font-semibold">DJ deck edit draft</h3>
        {draft ? <>
            <p>Review every change before applying. Times refer to the start of the loaded recording.</p>
            <ul>{draft.plan.edits.map(e => {
                const old = draft.base[e.deck];
                const label = e.type === 'set_cue' ? `cue ${e.slot}: ${old.cues[e.slot - 1] ?? 'unset'} → ${e.positionSec ?? 'unset'} (s)`
                    : [e.bpm !== undefined && `BPM: ${old.bpm ?? 'unset'} → ${e.bpm}`, e.downbeatSec !== undefined && `downbeat: ${old.downbeatSec ?? 'unset'} → ${e.downbeatSec} (s)`].filter(Boolean).join('; ');
                return <li key={e.deck + (e.type === 'set_cue' ? e.slot : 'grid')}>Deck {e.deck} · {label}</li>;
            })}</ul>
            {blocked && <p>Decks changed or are busy. Stop and review a fresh proposal if the source or settings changed.</p>}
            <button type="button" className={button} disabled={blocked} onClick={() => setNotice(apply())}>Apply deck edits</button>{' '}
            <button type="button" className={button} onClick={() => { discard(); setNotice('Deck edits discarded.'); }}>Discard deck edits</button>
        </> : <details><summary>Import cue/grid edits from an IDE</summary>
            <label>Deck edit plan JSON<textarea className="block w-full rounded bg-black/30 p-2" value={json} maxLength={4096} onChange={e => setJson(e.target.value)} /></label>
            <button type="button" className={button} disabled={!json.trim()} onClick={() => setNotice(stage(json))}>Review deck edits</button>
        </details>}
        {notice && !draft && <p role="status">{notice}</p>}
    </section>;
}

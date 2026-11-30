'use client';

import { useState } from 'react';
import { listStudioVoicePresets } from '@/lib/studio/voicePlan';
import type { VoiceStyle } from '@/lib/voice-synthesizer/types';
import type { useVoicePresetDraft } from '@/hooks/useVoicePresetDraft';

const presets = listStudioVoicePresets();
const button = 'min-h-8 rounded border border-white/15 px-2.5 py-1 text-xs font-medium text-slate-100 hover:border-blue-300/50 focus-visible:outline-2 focus-visible:outline-blue-300 disabled:opacity-50';
type Props = ReturnType<typeof useVoicePresetDraft>['controls'];

export function VoicePresetDraftPanel({ presetId, revision, draft, notice, canUndo, stage, apply, discard, undoLast }: Props) {
    const [selectedId, setSelectedId] = useState<VoiceStyle>('old_telephone');
    const [json, setJson] = useState('');
    const [badJson, setBadJson] = useState(false);
    const stale = draft !== null && draft.plan.baseRevision !== revision;
    return (
        <section aria-labelledby="voice-drafts-title" className="shrink-0 rounded border border-white/10 bg-[#141822] p-3 text-xs text-slate-300">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 id="voice-drafts-title" tabIndex={-1} className="text-sm font-semibold text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-300">Voice effect drafts</h3>
                <span>Current preset: <strong className="text-slate-100">{presets.find(({ id }) => id === presetId)?.label ?? presetId}</strong></span>
                <span className="font-mono tabular-nums text-slate-400">Voice revision {revision}</span>
            </div>
            <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
                event.preventDefault(); setBadJson(false); stage({ presetId: selectedId }, true);
            }}>
                <label className="flex items-center gap-2">Factory voice preset<select value={selectedId} onChange={event => setSelectedId(event.currentTarget.value as VoiceStyle)}
                    className="min-h-8 rounded border border-white/15 bg-[#080a0d] px-2 text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-300">
                    {presets.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select></label>
                <button type="submit" className={button}>Preview voice preset</button>
                {canUndo && <button type="button" onClick={undoLast} className={button}>Undo voice preset</button>}
            </form>
            {draft && <div className="mt-2 flex flex-wrap items-center gap-2 border-l-2 border-blue-400/60 bg-[#1b202c] px-2 py-1.5">
                <div className="flex-1 basis-[230px]">
                    <p className="text-slate-100">{draft.preset.label} · {draft.preset.effects.pitch} st · {draft.preset.effects.speed.toFixed(2)}×</p>
                    <details>
                        <summary className="w-fit cursor-pointer text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-300">Review effect values</summary>
                        <p className="mt-1 font-mono">Band {draft.preset.effects.lowCut}–{draft.preset.effects.highCut} Hz · distortion {draft.preset.effects.distortion} · reverb {draft.preset.effects.reverb} · delay {draft.preset.effects.delay} · gain {draft.preset.effects.gain}</p>
                        <p>Chorus {draft.preset.effects.chorus} · bitcrusher {draft.preset.effects.bitcrusher}
                            {draft.plan.ambience && ` · ambience ${draft.plan.ambience.type} at ${Math.round(draft.plan.ambience.volume * 100)}% (local audition only)`}</p>
                    </details>
                </div>
                <button type="button" onClick={apply} className={`${button} border-blue-400/50 bg-blue-400/10`} disabled={stale}>Apply voice preset</button>
                <button type="button" onClick={discard} className={button}>Discard voice draft</button>
                {stale && <p className="text-amber-200">Voice settings changed. Prepare a fresh draft.</p>}
            </div>}
            <details className="mt-2">
                <summary className="w-fit cursor-pointer text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-300">Import an IDE voice plan</summary>
                <label className="mt-1 block">Voice plan JSON<textarea value={json} onChange={event => setJson(event.currentTarget.value)} maxLength={2048} rows={2} spellCheck={false}
                    className="mt-1 block w-full max-w-xl rounded border border-white/15 bg-[#080a0d] p-2 font-mono focus-visible:outline-2 focus-visible:outline-blue-300" /></label>
                <button type="button" className={`${button} mt-1`} disabled={!json.trim()} onClick={() => {
                    try { setBadJson(false); if (stage(JSON.parse(json) as unknown).ok) setJson(''); } catch { setBadJson(true); }
                }}>Preview imported voice preset</button>
            </details>
            {(notice || badJson) && <p role="status" className="mt-1">{badJson ? 'Paste a valid versioned voice plan JSON object.' : notice}</p>}
        </section>
    );
}

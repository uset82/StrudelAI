'use client';

import { useState } from 'react';
import { STUDIO_TRACKS, type StudioTrack } from '@/lib/studio/commands';
import { type buildStudioGardenPatch, type StudioGardenPatchPlan } from '@/lib/studio/gardenPlan';
import { GardenPatchFavorites } from './GardenPatchFavorites';

type Depth = StudioGardenPatchPlan['depth'];
type StagePatch = (raw: unknown) => ReturnType<typeof buildStudioGardenPatch>;
const control = 'mt-1 min-h-8 w-full rounded border border-white/15 bg-[#080a0d] px-2 text-xs text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-300';
const button = 'rounded border border-blue-400/50 bg-blue-300/10 px-3 py-1.5 text-xs font-semibold text-blue-100 hover:bg-blue-300/20 focus-visible:outline-2 focus-visible:outline-blue-300';

export function GardenPatchPanel({ stagePatch }: { stagePatch: StagePatch }) {
    const [trackId, setTrackId] = useState<StudioTrack>('bass');
    const [seed, setSeed] = useState('subsoil');
    const [depth, setDepth] = useState<Depth>('gentle');
    const [branch, setBranch] = useState(0);
    const [json, setJson] = useState('');
    const [notice, setNotice] = useState('');

    function fillForm(plan: StudioGardenPatchPlan) {
        setTrackId(plan.trackId); setSeed(plan.seed); setDepth(plan.depth); setBranch(plan.branch);
        setNotice('');
    }

    function prepare(raw: unknown) {
        const result = stagePatch(raw);
        if (!result.ok) { setNotice(result.message); return false; }
        const { plan, summary } = result;
        fillForm(plan);
        setNotice(`${plan.trackId} · ${plan.seed} / ${plan.depth} / branch ${plan.branch} · ${summary.synth}. Ready in Track drafts; no audio started.`);
        return true;
    }

    return (
        <section aria-labelledby="garden-patches-title" className="border-b border-white/10 bg-[#10151c] px-3 py-2 text-xs text-slate-300">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h4 id="garden-patches-title" className="font-semibold text-slate-100">Garden patch drafts</h4>
                <span className="text-slate-400">Same seed and settings, same patch. Pitched patches use C minor.</span>
            </div>
            <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(event) => {
                event.preventDefault();
                prepare({ version: 1, trackId, seed, depth, branch });
            }}>
                <label className="min-w-20">Patch track<select className={control} value={trackId} onChange={(event) => setTrackId(event.currentTarget.value as StudioTrack)}>
                    {STUDIO_TRACKS.map((track) => <option key={track} value={track}>{track}</option>)}
                </select></label>
                <label className="max-w-32 flex-1">Patch seed<input className={`${control} font-mono`} value={seed} maxLength={40} required onChange={(event) => setSeed(event.currentTarget.value)} /></label>
                <label className="min-w-24">Mutation depth<select className={control} value={depth} onChange={(event) => setDepth(event.currentTarget.value as Depth)}>
                    <option value="gentle">Gentle</option><option value="wild">Wild</option><option value="chaos">Chaos</option>
                </select></label>
                <label className="w-24">Patch branch<select className={`${control} font-mono`} value={branch} onChange={(event) => setBranch(Number(event.currentTarget.value))}>
                    {Array.from({ length: 9 }, (_, index) => <option key={index} value={index}>{index}</option>)}
                </select></label>
                <button type="submit" className={button}>Prepare Garden patch</button>
            </form>
            <GardenPatchFavorites current={{ version: 1, trackId, seed, depth, branch }} onRecall={fillForm} button={button} control={control} />
            <details className="mt-1 text-slate-400">
                <summary className="w-fit cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-300">Import an IDE Garden plan</summary>
                <label className="mt-1 block max-w-2xl">Garden plan JSON<textarea className={`${control} block py-1.5 font-mono`} rows={2} spellCheck={false} maxLength={2048} value={json} onChange={(event) => setJson(event.currentTarget.value)} /></label>
                <button type="button" className={`${button} mt-1`} onClick={() => {
                    try { if (prepare(JSON.parse(json) as unknown)) setJson(''); }
                    catch { setNotice('Paste the versioned Garden plan as JSON.'); }
                }}>Prepare imported patch</button>
            </details>
            {notice && <p role="status" className="mt-1 text-slate-200">{notice}</p>}
        </section>
    );
}

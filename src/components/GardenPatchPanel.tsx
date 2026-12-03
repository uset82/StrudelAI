'use client';

import { useState } from 'react';
import { STUDIO_TRACKS, type StudioTrack } from '@/lib/studio/commands';
import { type buildStudioGardenPatch, type StudioGardenPatchPlan } from '@/lib/studio/gardenPlan';
import { GardenPatchFavorites } from './GardenPatchFavorites';

type Depth = StudioGardenPatchPlan['depth'];
type StagePatch = (raw: unknown) => ReturnType<typeof buildStudioGardenPatch>;
const control = 'mt-1 min-h-11 sm:min-h-9 w-full rounded border border-[#35483e] bg-[#0c130f] px-2.5 text-sm sm:text-xs text-[#eef2eb] focus-visible:outline-2 focus-visible:outline-[#f6b765]';
const button = 'min-h-11 sm:min-h-9 w-full sm:w-auto rounded border border-[#b9823d] bg-[#223029] px-3 py-1.5 text-sm sm:text-xs font-semibold text-[#eef2eb] hover:bg-[#2a3b32] focus-visible:outline-2 focus-visible:outline-[#f6b765]';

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
        <section aria-labelledby="garden-patches-title" className="border-b border-[#35483e] bg-[#101814] px-3 py-3 text-xs text-[#b9c8ba]">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h4 id="garden-patches-title" className="text-sm font-semibold text-[#eef2eb]">Garden patch drafts</h4>
                <span className="text-xs text-[#b9c8ba]">Same seed and settings, same patch. Pitched patches use C minor.</span>
            </div>
            <form className="mt-3 grid grid-cols-1 gap-2.5 sm:flex sm:flex-wrap sm:items-end" onSubmit={(event) => {
                event.preventDefault();
                prepare({ version: 1, trackId, seed, depth, branch });
            }}>
                <label className="block w-full sm:w-auto sm:min-w-24">Patch track<select className={control} value={trackId} onChange={(event) => setTrackId(event.currentTarget.value as StudioTrack)}>
                    {STUDIO_TRACKS.map((track) => <option key={track} value={track}>{track}</option>)}
                </select></label>
                <label className="block w-full sm:max-w-40 sm:flex-1">Patch seed<input className={`${control} font-mono`} value={seed} maxLength={40} required onChange={(event) => setSeed(event.currentTarget.value)} /></label>
                <label className="block w-full sm:w-auto sm:min-w-28">Mutation depth<select className={control} value={depth} onChange={(event) => setDepth(event.currentTarget.value as Depth)}>
                    <option value="gentle">Gentle</option><option value="wild">Wild</option><option value="chaos">Chaos</option>
                </select></label>
                <label className="block w-full sm:w-24">Patch branch<select className={`${control} font-mono`} value={branch} onChange={(event) => setBranch(Number(event.currentTarget.value))}>
                    {Array.from({ length: 9 }, (_, index) => <option key={index} value={index}>{index}</option>)}
                </select></label>
                <button type="submit" className={button}>Prepare Garden patch</button>
            </form>
            <GardenPatchFavorites current={{ version: 1, trackId, seed, depth, branch }} onRecall={fillForm} button={button} control={control} />
            <details className="mt-2 text-[#b9c8ba]">
                <summary className="flex min-h-11 w-fit cursor-pointer items-center text-xs focus-visible:outline-2 focus-visible:outline-[#f6b765]">Import an IDE Garden plan</summary>
                <label className="mt-1 block max-w-2xl">Garden plan JSON<textarea className={`${control} block py-2 font-mono`} rows={3} spellCheck={false} maxLength={2048} value={json} onChange={(event) => setJson(event.currentTarget.value)} /></label>
                <button type="button" className={`${button} mt-2`} onClick={() => {
                    try { if (prepare(JSON.parse(json) as unknown)) setJson(''); }
                    catch { setNotice('Paste the versioned Garden plan as JSON.'); }
                }}>Prepare imported patch</button>
            </details>
            {notice && <p role="status" className="mt-2 text-xs text-[#eef2eb]">{notice}</p>}
        </section>
    );
}

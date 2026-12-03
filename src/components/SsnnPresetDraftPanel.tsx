'use client';

import { useEffect, useRef, useState } from 'react';
import type { useSsnnPresetDraft } from '@/hooks/useSsnnPresetDraft';
import type { SsnnGenePatch } from '@/lib/ssnn/genes';
import { renderSsnnGene } from '@/lib/ssnn/geneVoice';
import { startSsnnAudition } from '@/lib/ssnn/genePreviewAudio';
import { listStudioSsnnPresets } from '@/lib/studio/ssnnPlan';
import '@/styles/optical-key.css';

const presets = listStudioSsnnPresets();
const button = 'min-h-8 rounded border border-white/15 px-2.5 py-1 font-medium text-slate-100 hover:border-amber-300/50 focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-50';
type Props = ReturnType<typeof useSsnnPresetDraft>['controls'];

function SsnnGeneDraftAudition({ patch }: { patch: SsnnGenePatch }) {
    const context = useRef<AudioContext | null>(null);
    const source = useRef<AudioBufferSourceNode | null>(null);
    const request = useRef(0);
    const [playing, setPlaying] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => () => {
        request.current++;
        source.current?.stop();
        if (context.current) void context.current.close().catch(() => {});
        source.current = null;
        context.current = null;
    }, []);

    function stop() {
        request.current++;
        source.current?.stop();
        source.current = null;
        setPlaying(false);
    }

    async function audition() {
        if (playing) { stop(); return; }
        const id = ++request.current;
        setPlaying(true);
        setError('');
        try {
            context.current ??= new AudioContext();
            const audio = context.current;
            if (audio.state !== 'running') await audio.resume();
            if (id !== request.current) return;
            const samples = renderSsnnGene(patch, { sampleRate: audio.sampleRate, duration: 1.35 });
            source.current = startSsnnAudition(audio, samples, audio.sampleRate, () => {
                if (id === request.current) {
                    source.current = null;
                    setPlaying(false);
                }
            });
        } catch {
            if (id === request.current) {
                setPlaying(false);
                setError('Audio preview is unavailable in this browser.');
            }
        }
    }

    return <>
        <button type="button" className={playing ? 'optical-key optical-key--alive' : 'optical-key'}
            aria-pressed={playing} onClick={() => void audition()}>
            {playing ? 'Stop gene preview' : 'Listen to gene patch'}
        </button>
        {error && <span role="status" className="text-[var(--g3d-sage)]">{error}</span>}
    </>;
}

export function SsnnPresetDraftPanel({ currentName, enabled, revision, draft, notice, canUndo, preview, apply, discard, undoLast }: Props) {
    const [presetId, setPresetId] = useState(2);
    const [json, setJson] = useState('');
    const [badJson, setBadJson] = useState(false);
    const stale = draft !== null && draft.plan.baseRevision !== revision;
    const operation = draft?.plan.version === 2 ? draft.plan.operation : undefined;
    const column = operation && 'column' in operation ? operation.column : null;
    const genePatch = draft?.kind === 'preset' && column !== null ? draft.preset.state.columns[column - 1]?.genePatch : undefined;
    return (
        <section aria-labelledby="ssnn-preset-drafts" className="select-text shrink-0 border-b border-white/10 bg-[#141822] px-4 py-2 text-xs text-slate-300">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 id="ssnn-preset-drafts" className="font-semibold text-slate-100">SSNN preset drafts</h3>
                <span className="text-slate-400">Current preset: <strong className="text-slate-200">{currentName}</strong></span>
                <span className="font-mono tabular-nums text-slate-400">SSNN revision {revision}</span>
            </div>
            <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
                event.preventDefault(); setBadJson(false); preview({ presetId }, true);
            }}>
                <label className="flex items-center gap-2">Factory SSNN preset<select value={presetId} onChange={(event) => setPresetId(Number(event.currentTarget.value))}
                    className="min-h-8 rounded border border-white/15 bg-[#080a0d] px-2 text-slate-100 focus-visible:outline-2 focus-visible:outline-amber-300">
                    {presets.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select></label>
                <button className={button} type="submit">Preview SSNN preset</button>
                {canUndo && <button type="button" className={button} disabled={enabled} onClick={undoLast}>Undo SSNN preset</button>}
            </form>
            {draft?.kind === 'match' && <div className="mt-2 flex flex-wrap items-center gap-2 border-l-2 border-[var(--g3d-brass)] bg-[var(--g3d-canopy)] px-2 py-1.5">
                <p className="min-w-0 flex-1 text-[var(--g3d-bone)]">
                    {draft.plan.operation.kind === 'match-start' ? 'Match the sound selected in SSNN.' : 'Cancel the current SSNN match.'}
                </p>
                <button type="button" className="optical-key optical-key--commit" disabled={stale} onClick={apply}>
                    {draft.plan.operation.kind === 'match-start' ? 'Start proposed match' : 'Cancel current match'}
                </button>
                <button type="button" className="optical-key" onClick={discard}>Discard SSNN draft</button>
                {stale && <span className="text-[var(--g3d-amber)]">Settings changed. Prepare a new draft.</span>}
            </div>}
            {draft?.kind === 'preset' && <div className="mt-2 flex flex-wrap items-center gap-2 border-l-2 border-amber-400/60 bg-[#1b202c] px-2 py-1.5">
                <div className="min-w-0 flex-1 basis-[220px]">
                    <p><strong className="text-slate-100">{draft.preset.name}</strong> · {draft.preset.state.activeEngines.join(', ')} · <span className="font-mono">gain {draft.preset.state.mgain.toFixed(2)}</span></p>
                    {genePatch && <p className="mt-1 text-[var(--g3d-sage)]">Column {column} · {genePatch.kind} gene patch · {genePatch.rootHz.toFixed(1)} Hz</p>}
                    <details className="mt-0.5 text-slate-400">
                        <summary className="w-fit cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-300">Review sound settings</summary>
                        <p className="mt-1 font-mono">Morph {draft.preset.state.morph.toFixed(2)} · Randomness {draft.preset.state.bernoulli.toFixed(2)} · Decay {draft.preset.state.decay.toFixed(2)} · Wet/dry {draft.preset.state.wetDry.toFixed(2)}</p>
                        <p className="font-mono">Tau {draft.preset.state.tau} · spectral shift {draft.preset.state.spectralShift} · timing jitter {draft.preset.state.qntRnd}% · resonance {draft.preset.state.reson} · modulation {draft.preset.state.modDepth} · comb feedback {draft.preset.state.cfGain} · delay feedback {draft.preset.state.decayFact}</p>
                        <ol className="mt-1 grid gap-0.5 font-mono sm:grid-cols-2">
                            {draft.preset.state.columns.map((column, index) => <li key={index}>Col {index + 1}: {column.activeEngine} · gain {column.gain.toFixed(2)} · pan {column.pan.toFixed(2)}{column.gainMod && ' · gain mod'}{column.pitchMod && ' · pitch mod'}</li>)}
                        </ol>
                    </details>
                </div>
                {!stale && genePatch && <SsnnGeneDraftAudition key={JSON.stringify(genePatch)} patch={genePatch} />}
                <button type="button" className={`${button} border-amber-400/50 bg-amber-400/10`} disabled={enabled || stale} onClick={apply}>Apply SSNN preset</button>
                <button type="button" className={button} onClick={discard}>Discard SSNN draft</button>
                {stale && <span className="text-amber-200">Settings changed. Prepare a new draft.</span>}
                {!stale && enabled && <span className="text-amber-200">Stop SSNN to apply the draft.</span>}
            </div>}
            <details className="mt-1">
                <summary className="w-fit cursor-pointer text-slate-400 focus-visible:outline-2 focus-visible:outline-amber-300">Import an IDE SSNN plan</summary>
                <label className="mt-1 block">SSNN plan JSON<textarea value={json} onChange={(event) => setJson(event.currentTarget.value)} rows={2} maxLength={2048} spellCheck={false}
                    className="mt-1 block w-full max-w-xl rounded border border-white/15 bg-[#080a0d] p-2 font-mono text-slate-100 focus-visible:outline-2 focus-visible:outline-amber-300" /></label>
                <button type="button" className={`${button} mt-1`} disabled={!json.trim()} onClick={() => {
                    try { setBadJson(false); if (preview(JSON.parse(json) as unknown).ok) setJson(''); }
                    catch { setBadJson(true); }
                }}>Preview imported preset</button>
            </details>
            {(notice || badJson) && <p role="status" className="mt-1">{badJson ? 'Paste a valid versioned SSNN plan JSON object.' : notice}</p>}
        </section>
    );
}

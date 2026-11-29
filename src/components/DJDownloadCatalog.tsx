'use client';

import React, { useId } from 'react';
import { listDjDownloads } from '@/lib/dj/downloadCatalog';

const catalog = listDjDownloads();
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300';
const link = `inline-flex min-h-8 items-center rounded-sm text-slate-200 underline decoration-white/40 underline-offset-2 hover:text-cyan-100 ${focus}`;
const licenseLabels = { 'CC-BY-4.0': 'CC BY 4.0', 'CC0-1.0': 'CC0 1.0' } as const;

type Props = { selectedId: string; onSelect: (id: string) => void; disabled?: boolean };

export function DJDownloadCatalog({ selectedId, onSelect, disabled }: Props) {
    const selectId = useId();
    const selected = catalog.find(entry => entry.id === selectedId);

    return (
        <details className="min-w-0 basis-full rounded-md border border-white/10 bg-[#141822] px-3 py-2 text-xs text-slate-300">
            <summary className={`cursor-pointer rounded-sm font-semibold text-slate-100 ${focus}`}>
                Find downloadable music
                {selected && <span className="ml-2 font-normal text-cyan-100">· Next file credit: {selected.title}</span>}
            </summary>
            <p className="mt-2 text-slate-400">
                Download from the artist or label’s page, then choose or drop the saved audio file here. Studio doesn’t stream or download tracks for you.
            </p>
            <ul className="my-2 divide-y divide-white/10 border-y border-white/10">
                {catalog.map(entry => (
                    <li key={entry.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                        <div className="min-w-0">
                            <p className="font-medium text-slate-100">{entry.title} <span className="font-normal text-slate-300">· {entry.artist}</span></p>
                            <p className="text-slate-400">
                                {entry.provider} · {entry.country} · <span className="font-mono tabular-nums">{entry.format} · {Math.floor(entry.durationSeconds / 60)}:{String(entry.durationSeconds % 60).padStart(2, '0')}{entry.bpm ? ` · ${entry.bpm} BPM listed` : ''}</span>
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <a href={entry.sourcePage} target="_blank" rel="noopener noreferrer" className={link} aria-label={`Open artist download page for ${entry.title} (new tab)`}>Artist download page ↗</a>
                            <a href={entry.licenseUrl} target="_blank" rel="noopener noreferrer" className={link} aria-label={`Read the ${licenseLabels[entry.license]} license for ${entry.title} (new tab)`}>{licenseLabels[entry.license]} ↗</a>
                        </div>
                    </li>
                ))}
            </ul>
            <label htmlFor={selectId} className="font-medium text-slate-100">Credit for the next file (optional)</label>
            <select id={selectId} value={selected?.id ?? ''} onChange={event => onSelect(event.currentTarget.value)} disabled={disabled}
                aria-describedby={`${selectId}-help`}
                className={`mt-1 block min-h-9 w-full max-w-sm rounded-md border border-white/15 bg-[#1e2430] px-2 py-1 text-slate-100 disabled:opacity-45 ${focus}`}>
                <option value="">No catalog credit</option>
                {catalog.map(entry => <option key={entry.id} value={entry.id}>{entry.title} — {entry.artist}</option>)}
            </select>
            <p id={`${selectId}-help`} className="mt-1 text-slate-400">
                Select a credit only if the local file is that exact recording. It adds attribution to your mix cue sheet; it doesn’t verify the file, grant permission, or start playback.
            </p>
        </details>
    );
}

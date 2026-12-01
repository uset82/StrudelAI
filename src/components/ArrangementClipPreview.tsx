'use client';

import { memo, useMemo } from 'react';
import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import { interpretStrudelDraft, type StudioDraftRuntime } from '@/lib/studio/strudelDraft';
import { applyStudioSineRange } from '@/lib/studio/strudelDraftSignal';
import type { Lane } from '@/types/sonic';

type PatternEvent = {
    whole?: { begin: { valueOf(): number } };
    endClipped: { valueOf(): number };
    hasOnset(): boolean;
    value: { s?: string; n?: number; note?: string | number };
};
type PreviewPattern = { queryArc(start: number, end: number): PatternEvent[] };
type PatternMethod = (value: unknown) => PreviewPattern;
const mini = (value: string | number) => typeof value === 'string' ? m(value) : value;

// Query Strudel's scheduler data without creating an audio context or running source as JS.
const previewRuntime: StudioDraftRuntime<PreviewPattern> = {
    sound: value => core.s(m(value)),
    note: value => core.note(mini(value)),
    index: value => core.n(mini(value)),
    stack: patterns => core.stack(...patterns),
    slowcat: patterns => core.slowcat(...patterns),
    sineRange: applyStudioSineRange,
    method(pattern, name, value) {
        const method = (pattern as unknown as Record<string, PatternMethod>)[name];
        return method.call(pattern, name === 's' || name === 'n' ? mini(value) : value);
    },
};

function pitch(value: string | number | undefined): number | undefined {
    if (typeof value === 'number') return value;
    if (!value) return undefined;
    if (/^\d+$/.test(value)) return Number(value);
    const match = /^([a-g])([#bsf]?)(-?\d+)?$/i.exec(value);
    if (!match) return undefined;
    const semitones: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
    const offset = { '#': 1, s: 1, b: -1, f: -1, '': 0 }[match[2]] ?? 0;
    return (Number(match[3] ?? 4) + 1) * 12 + semitones[match[1].toLowerCase()] + offset;
}

function clipEvents(source: string, start: number, bars: number) {
    try {
        // If a clip exceeds the preview budget, show its source instead of an incomplete score.
        if (bars > 64) return null;
        const pattern = interpretStrudelDraft(source, previewRuntime);
        const events = [];
        for (let bar = start; bar < start + bars; bar++) {
            for (const event of pattern.queryArc(bar, bar + 1)) {
                // A held note may appear in several queries. Draw it once at its real onset.
                if (!event.whole || !event.hasOnset()) continue;
                const begin = event.whole.begin.valueOf() - start;
                const end = Math.min(bars, event.endClipped.valueOf() - start);
                const { s, n, note } = event.value;
                events.push({ begin, end, pitch: pitch(note), sound: `${s ?? ''}:${n ?? ''}:${note ?? ''}` });
                if (events.length > 2048) return null;
            }
        }
        return events;
    } catch {
        // Live code may use a wider grammar than Studio drafts. Display its source instead.
        return null;
    }
}

export const ArrangementClipPreview = memo(function ArrangementClipPreview({
    pattern, startBar, bars, barWidth, laneType,
}: { pattern: string; startBar: number; bars: number; barWidth: number; laneType: Lane['type'] }) {
    const events = useMemo(() => clipEvents(pattern, startBar, bars), [pattern, startBar, bars]);
    if (!events) return <div className="playlist-clip-source"><span>{bars} {bars === 1 ? 'bar' : 'bars'}</span><code>{pattern.replace(/^expr:/, '')}</code></div>;
    if (!events.length) return null;
    const ticks = laneType === 'drums' || laneType === 'fx' || events.some(event => event.pitch === undefined);
    const sounds = new Map<string, number>();
    const rows = events.map(event => {
        if (!ticks && event.pitch !== undefined) return event.pitch;
        if (!sounds.has(event.sound)) sounds.set(event.sound, sounds.size);
        return sounds.get(event.sound)!;
    });
    const low = Math.min(...rows), high = Math.max(...rows);
    const path = events.map(({ begin, end }, index) => {
        const y = high === low ? 12 : 4 + 16 * (high - rows[index]) / (high - low);
        const x = begin * barWidth;
        if (ticks) return `M${(x + 1).toFixed(2)} ${(y - 2.5).toFixed(2)}v5`;
        const width = Math.max(0.5, (end - begin) * barWidth - 1);
        return `M${x.toFixed(2)} ${y.toFixed(2)}h${width.toFixed(2)}`;
    }).join(' ');
    return (
        <svg className="playlist-clip-events" data-events={ticks ? 'steps' : 'notes'} data-event-count={events.length}
            width={bars * barWidth} viewBox={`0 0 ${bars * barWidth} 24`} preserveAspectRatio="none" aria-hidden="true">
            <path d={path} fill="none" stroke="currentColor" strokeWidth={ticks ? 2 : 3} vectorEffect="non-scaling-stroke" />
        </svg>
    );
});

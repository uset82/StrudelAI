'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import { interpretStrudelDraft, type StudioDraftRuntime } from '@/lib/studio/strudelDraft';
import { DRUM_VOICE_ROWS, drumTickPath, drumVoiceFor, type DrumVoice } from '@/lib/studio/arrangeClipRows';
import { applyStudioGardenEvent, applyStudioSineRange } from '@/lib/studio/strudelDraftSignal';
import { ArrangementWaveformCanvas } from './arrange/ArrangementWaveformCanvas';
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
    gardenEvent: applyStudioGardenEvent,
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
        if (bars > 64) return null;
        const pattern = interpretStrudelDraft(source, previewRuntime);
        const events = [];
        for (let bar = start; bar < start + bars; bar++) {
            for (const event of pattern.queryArc(bar, bar + 1)) {
                if (!event.whole || !event.hasOnset()) continue;
                const begin = event.whole.begin.valueOf() - start;
                const end = Math.min(bars, event.endClipped.valueOf() - start);
                const { s, n, note } = event.value;
                events.push({ begin, end, pitch: pitch(note), sample: s, sound: `${s ?? ''}:${n ?? ''}:${note ?? ''}` });
                if (events.length > 2048) return null;
            }
        }
        return events;
    } catch {
        return null;
    }
}

export const ArrangementClipPreview = memo(function ArrangementClipPreview({
    pattern,
    startBar,
    bars,
    barWidth,
    laneType,
    waveformPeaks,
    audioAssetId,
    gain,
}: {
    pattern: string;
    startBar: number;
    bars: number;
    barWidth: number;
    laneType: Lane['type'];
    waveformPeaks?: number[];
    audioAssetId?: string;
    gain?: number;
}) {
    const events = useMemo(() => clipEvents(pattern, startBar, bars), [pattern, startBar, bars]);

    const previous = useRef(pattern);
    const [updated, setUpdated] = useState(false);
    useEffect(() => {
        if (previous.current === pattern) return;
        previous.current = pattern;
        const frame = requestAnimationFrame(() => setUpdated(true));
        const timer = setTimeout(() => setUpdated(false), 700);
        return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
    }, [pattern]);

    const isWaveformRole = laneType === 'voice' || laneType === 'audio' || Boolean(audioAssetId || waveformPeaks?.length);
    if (isWaveformRole) {
        return (
            <ArrangementWaveformCanvas
                bars={bars}
                barWidth={barWidth}
                events={events ?? []}
                waveformPeaks={waveformPeaks}
                audioAssetId={audioAssetId}
                gain={gain}
                updated={updated}
            />
        );
    }

    if (!events) {
        return (
            <div className="playlist-clip-source">
                <span>{bars} {bars === 1 ? 'bar' : 'bars'}</span>
                <code>{pattern.replace(/^expr:/, '')}</code>
            </div>
        );
    }
    if (!events.length) return null;

    const drums = laneType === 'drums';
    const ticks = drums || laneType === 'fx' || events.some(event => event.pitch === undefined);
    const sounds = new Map<string, number>();
    const rows = events.map(event => {
        if (!ticks && event.pitch !== undefined) return event.pitch;
        if (!sounds.has(event.sound)) sounds.set(event.sound, sounds.size);
        return sounds.get(event.sound)!;
    });
    const low = Math.min(...rows);
    const high = Math.max(...rows);
    const path = drums
        ? drumTickPath(events.map(({ begin, sample, sound, pitch: p }) => ({ begin, voice: drumVoiceFor(sample ?? sound, p) })), barWidth)
        : events.map(({ begin, end }, index) => {
            const y = high === low ? 12 : 4 + 16 * (high - rows[index]) / (high - low);
            const x = begin * barWidth;
            if (ticks) return `M${(x + 1).toFixed(2)} ${(y - 2.5).toFixed(2)}v5`;
            const width = Math.max(3, (end - begin) * barWidth - 2);
            return `M${x.toFixed(2)} ${y.toFixed(2)}h${width.toFixed(2)}`;
        }).join(' ');
    const voiceCounts = drums
        ? events.reduce<Record<DrumVoice, number>>((counts, event) => {
            counts[drumVoiceFor(event.sample ?? event.sound, event.pitch)] += 1;
            return counts;
        }, { fill: 0, hat: 0, other: 0, snare: 0, kick: 0 })
        : null;

    return (
        <svg
            className="playlist-clip-events"
            data-events={ticks ? 'steps' : 'notes'}
            data-event-count={events.length}
            data-voices={voiceCounts ? Object.entries(voiceCounts).map(([voice, count]) => `${voice}:${count}`).join(' ') : undefined}
            data-updated={updated || undefined}
            width={bars * barWidth}
            viewBox={`0 0 ${bars * barWidth} ${drums ? 28 : 24}`}
            preserveAspectRatio="none"
            aria-hidden="true"
        >
            {drums && (
                <>
                    {Object.values(DRUM_VOICE_ROWS).map(y => (
                        <path key={y} className="playlist-clip-row-guide" d={`M0 ${y}h${bars * barWidth}`} vectorEffect="non-scaling-stroke" />
                    ))}
                </>
            )}
            <path
                d={path}
                fill="none"
                stroke="currentColor"
                strokeWidth={drums ? 3 : ticks ? 2.2 : 3.4}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
            />
        </svg>
    );
});

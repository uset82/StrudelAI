'use client';

import { useEffect, useRef, useState } from 'react';
import { analyseDjBeatgrid } from '@/lib/dj/beatAnalysisClient';
import type { DjBeatgrid } from '@/lib/dj/beatgrid';

type Suggestion = Awaited<ReturnType<typeof analyseDjBeatgrid>>;
const button = 'rounded border border-cyan-300/25 bg-cyan-300/8 px-2 py-1 text-xs text-cyan-100 disabled:opacity-40';

export function DJBeatSuggestion({ audio, onApply }: { audio: AudioBuffer; onApply: (grid: DjBeatgrid) => void }) {
    const [result, setResult] = useState<Suggestion | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const job = useRef<AbortController | null>(null);

    useEffect(() => () => {
        job.current?.abort();
        job.current = null;
    }, []);

    async function estimate() {
        if (job.current) return;
        const controller = new AbortController();
        job.current = controller;
        setBusy(true);
        setResult(null);
        setError('');
        try {
            const estimated = await analyseDjBeatgrid(audio, { signal: controller.signal });
            if (!controller.signal.aborted) setResult(estimated);
        } catch {
            if (!controller.signal.aborted) setError('Analysis is unavailable here. You can still set the grid by ear.');
        } finally {
            if (job.current === controller) {
                job.current = null;
                setBusy(false);
            }
        }
    }

    return (
        <div className="mt-3 space-y-2 border-t border-white/10 pt-2" aria-label="DJ beat estimate">
            <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={button} disabled={busy} onClick={() => void estimate()}>Suggest beatgrid</button>
                {busy && <button type="button" className={button} onClick={() => job.current?.abort()}>Cancel analysis</button>}
            </div>
            {busy && <p role="status">Listening for a repeating pulse on this device…</p>}
            {error && <p role="status">{error}</p>}
            {result && (
                <>
                    {result.bpm === null
                        ? <p role="status">{result.reason === 'too_short' ? 'This file is too short to estimate a stable beat.' : 'No reliable tempo found. Set the grid by ear.'}</p>
                        : (
                            <div className="space-y-2">
                                <p role="status">
                                    Estimated {result.bpm.toFixed(1)} BPM
                                    {result.beatOffsetSec !== null ? ` · beat offset ${result.beatOffsetSec.toFixed(3)} s` : ''}
                                    {'. '}Confidence {Math.round(result.confidence * 100)}%. Check against the track; this is not a verified downbeat.
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    <button type="button" className={button} onClick={() => onApply({ bpm: result.bpm, downbeatSec: null })}>Use estimated BPM</button>
                                    {result.beatOffsetSec !== null && <button type="button" className={button} onClick={() => onApply({ bpm: result.bpm, downbeatSec: result.beatOffsetSec })}>Use estimate as grid</button>}
                                </div>
                            </div>
                        )}
                </>
            )}
        </div>
    );
}

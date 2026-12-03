'use client';

import { memo, useEffect, useMemo, useRef } from 'react';
import { getImportedAudioAsset } from '@/lib/audio/arrangementAudioBus';

export interface WaveformEvent {
    begin: number;
    end: number;
    pitch?: number;
}

interface ArrangementWaveformCanvasProps {
    bars: number;
    barWidth: number;
    events: WaveformEvent[];
    waveformPeaks?: number[];
    audioAssetId?: string;
    gain?: number;
    updated?: boolean;
}

/**
 * Deterministic HiDPI waveform envelope renderer for Vocals & Audio clips.
 * - Uses real decoded AudioBuffer peaks when an imported/recorded asset is attached.
 * - Otherwise synthesizes deterministic formant-modulated acoustic peaks directly from
 *   the clip's parsed Strudel onset timings (never Math.random).
 */
export const ArrangementWaveformCanvas = memo(function ArrangementWaveformCanvas({
    bars,
    barWidth,
    events,
    waveformPeaks,
    audioAssetId,
    gain = 1,
    updated,
}: ArrangementWaveformCanvasProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = Math.max(24, Math.round(bars * barWidth));
    const height = 34;

    const peaks = useMemo(() => {
        const asset = getImportedAudioAsset(audioAssetId);
        if (asset && asset.peaks.length > 0) return asset.peaks;
        if (waveformPeaks && waveformPeaks.length > 0) return waveformPeaks;

        const buckets = Math.max(48, Math.min(240, Math.round(width / 2.5)));
        const out = new Array<number>(buckets).fill(0.03);
        if (events.length === 0) return out;

        for (let i = 0; i < buckets; i++) {
            const barPos = (i / buckets) * bars;
            let amp = 0.04;
            for (const ev of events) {
                const dur = Math.max(0.28, ev.end - ev.begin);
                const dt = barPos - ev.begin;
                if (dt >= 0 && dt <= dur * 1.15) {
                    const phase = dt / (dur * 1.15);
                    // Attack-sustain-release vocal/acoustic syllable envelope
                    const attack = Math.min(1, phase / 0.14);
                    const release = Math.pow(Math.max(0, 1 - phase), 1.35);
                    const pitchFactor = ev.pitch ? 1 + ((ev.pitch % 12) / 24) : 1.05;
                    const carrier = 0.58 + 0.42 * Math.abs(Math.sin(i * 0.72 * pitchFactor + ev.begin * 3.1));
                    const micro = 0.78 + 0.22 * Math.cos(i * 1.85 + (ev.pitch ?? 60) * 0.4);
                    const env = attack * release * carrier * micro;
                    if (env > amp) amp = env;
                }
            }
            out[i] = Math.max(0.03, Math.min(1, amp * Math.min(1.35, gain)));
        }
        return out;
    }, [audioAssetId, waveformPeaks, events, bars, width, gain]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const midY = height * 0.5;
        // Center zero-crossing reference hairline
        ctx.strokeStyle = 'rgba(230, 166, 82, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(width, midY);
        ctx.stroke();

        const grad = ctx.createLinearGradient(0, 2, 0, height - 2);
        grad.addColorStop(0, '#c8ea85');
        grad.addColorStop(0.5, '#e8ba68');
        grad.addColorStop(1, '#84cc58');

        const stepX = width / peaks.length;
        const barW = Math.max(1.2, stepX * 0.68);
        ctx.fillStyle = grad;
        for (let i = 0; i < peaks.length; i++) {
            const p = peaks[i];
            const h = Math.max(1.5, p * (height * 0.44));
            const x = i * stepX;
            ctx.fillRect(x, midY - h, barW, h * 2);
        }
    }, [peaks, width, height]);

    return (
        <canvas
            ref={canvasRef}
            className="playlist-clip-waveform"
            data-events="waveform"
            data-event-count={events.length || peaks.length}
            data-updated={updated || undefined}
            style={{ width, height: 'calc(100% - 22px)' }}
            aria-hidden="true"
        />
    );
});

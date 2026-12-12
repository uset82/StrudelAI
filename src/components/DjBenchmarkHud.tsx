'use client';

import { useEffect, useState } from 'react';
import {
    isDjBenchmarkEnabled,
    startDjBenchmarkCollector,
    type DjBenchmarkSample,
    type DjBenchmarkScorecard,
} from '@/lib/benchmark/djBenchmarkTelemetry';

function formatClock(totalSec: number): string {
    const whole = Math.max(0, Math.floor(totalSec));
    const mins = String(Math.floor(whole / 60)).padStart(2, '0');
    const secs = String(whole % 60).padStart(2, '0');
    return `${mins}:${secs}`;
}

/**
 * Opt-in (?benchmark=1) real-time closed-loop telemetry pill for AI / IDE DJ Benchmark evaluations.
 * Renders null in normal sessions so regular users incur zero DOM or CPU overhead.
 */
export function DjBenchmarkHud() {
    const [enabled] = useState<boolean>(() =>
        typeof window !== 'undefined' ? isDjBenchmarkEnabled(window.location.search) : false,
    );
    const [hudState, setHudState] = useState<{
        sample: DjBenchmarkSample | null;
        scorecard: DjBenchmarkScorecard | null;
    }>({ sample: null, scorecard: null });

    useEffect(() => {
        if (!enabled) return;
        const params = new URLSearchParams(window.location.search);
        const targetSec = Math.max(15, Math.min(600, Number(params.get('duration')) || 120));
        const { handle, stop } = startDjBenchmarkCollector(targetSec);
        const uiTimer = window.setInterval(() => {
            setHudState({
                sample: handle.getLatestSample(),
                scorecard: handle.getScorecard(),
            });
        }, 500);
        return () => {
            window.clearInterval(uiTimer);
            stop();
        };
    }, [enabled]);

    if (!enabled || !hudState.sample || !hudState.scorecard) return null;

    const { sample, scorecard } = hudState;
    const levelLabel = sample.rmsDbfs <= -90 ? 'SILENT (-inf)' : `${sample.rmsDbfs.toFixed(1)} dBFS`;

    return (
        <aside
            role="status"
            aria-live="off"
            aria-label="AI DJ benchmark telemetry"
            data-testid="dj-benchmark-hud"
            data-benchmark-score={scorecard.totalScore}
            data-benchmark-grade={scorecard.grade}
            style={{
                position: 'fixed',
                bottom: 10,
                left: 12,
                zIndex: 60,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '5px 11px',
                borderRadius: 999,
                border: '1px solid rgba(230, 166, 82, 0.48)',
                background: 'rgba(12, 19, 15, 0.92)',
                boxShadow: '0 6px 18px rgba(3, 8, 5, 0.55), inset 0 1px 0 rgba(238, 242, 235, 0.1)',
                color: '#eef2eb',
                font: '600 11px/1.2 var(--font-geist-mono), Consolas, monospace',
                fontVariantNumeric: 'tabular-nums',
                pointerEvents: 'none',
            }}
        >
            <span style={{ color: sample.rmsDbfs > -48 ? '#7ee058' : '#b9c8ba' }}>
                ● BENCHMARK {formatClock(sample.tSec)}/{formatClock(scorecard.targetDurationSec)}
            </span>
            <span style={{ color: '#b9c8ba' }}>|</span>
            <span>{levelLabel}</span>
            <span style={{ color: '#b9c8ba' }}>|</span>
            <span>{sample.activeStemCount} STEMS · {sample.bpm} BPM</span>
            <span style={{ color: '#b9c8ba' }}>|</span>
            <strong style={{ color: '#f6b765' }}>
                SCORE {scorecard.totalScore}/100 ({scorecard.grade})
            </strong>
        </aside>
    );
}

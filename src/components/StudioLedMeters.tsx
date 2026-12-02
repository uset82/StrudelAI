'use client';

import { useEffect, useRef } from 'react';
import type { StudioLedMetersProps } from './studioChromeTypes';
import styles from './StudioLedMeters.module.css';

/** Small real-stereo LED strip. Nothing random, nothing before unlock. */
export function StudioLedMeters({
    getAnalyser, getChannels, active, segments = 12,
}: StudioLedMetersProps) {
    const left = useRef<Array<HTMLSpanElement | null>>([]);
    const right = useRef<Array<HTMLSpanElement | null>>([]);
    const peak = useRef<HTMLSpanElement | null>(null);

    useEffect(() => {
        if (!active || typeof document === 'undefined' || document.hidden) return;
        let frame = 0;
        let peakHold = 0;
        let peakAt = 0;
        const buffer = new Float32Array(512);

        const read = (analyser: AnalyserNode | null) => {
            if (!analyser) return 0;
            const length = Math.min(buffer.length, analyser.fftSize);
            const data = buffer.subarray(0, length);
            analyser.getFloatTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
            return Math.min(1, Math.sqrt(sum / data.length) * 3.2);
        };

        const tick = (now: number) => {
            if (document.hidden) { frame = 0; return; }
            const analyser = getAnalyser();
            const channels = analyser ? getChannels(analyser) : null;
            const levels = [read(channels?.[0] ?? analyser), read(channels?.[1] ?? analyser)];
            for (const [index, refs] of [left, right].entries()) {
                const lit = Math.round((levels[index] ?? 0) * segments);
                refs.current.forEach((segment, position) => {
                    if (!segment) return;
                    const on = position < lit;
                    segment.dataset.on = on ? 'true' : 'false';
                    segment.style.opacity = on ? '1' : '0.18';
                });
            }
            const highest = Math.max(...levels);
            if (highest > peakHold || now - peakAt > 900) { peakHold = highest; peakAt = now; }
            if (peak.current) peak.current.style.left = `${Math.min(98, peakHold * 100).toFixed(1)}%`;
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [active, getAnalyser, getChannels, segments]);

    return <span className={styles.meter} role="img" aria-label="Master stereo level" data-active={active || undefined}>
        {(['L', 'R'] as const).map(channel => <span key={channel} className={styles.row} aria-hidden="true">
            {Array.from({ length: segments }, (_, index) =>
                <i key={index} ref={node => {
                    if (channel === 'L') left.current[index] = node;
                    else right.current[index] = node;
                }} className={styles.segment}/>)}
        </span>)}
        <i ref={peak} className={styles.peak} aria-hidden="true"/>
    </span>;
}

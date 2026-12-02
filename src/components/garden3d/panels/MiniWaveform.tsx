import type { CSSProperties } from 'react';
import type { MiniWaveformProps } from './types';
import styles from './MiniWaveform.module.css';

/**
 * A one-period waveform drawn from the samples Claude hands us. Pure SVG, no
 * audio, no randomness: the same samples always draw the same line, so a
 * static patch and its live audition agree.
 */
export function MiniWaveform({
    data, muted, tone = 'emerald', width = 96, height = 24, label,
}: MiniWaveformProps) {
    const stroke = muted
        ? 'var(--g3d-lichen-text, #8fa293)'
        : tone === 'amber' ? 'var(--g3d-amber, #f6b765)' : 'var(--g3d-chlorophyll, #7ee058)';
    const style = { width, height } as CSSProperties;

    let path = `M0 ${(height / 2).toFixed(2)}`;
    if (data && data.length > 0) {
        const samples = data.length > 256
            ? data.filter((_, index) => index % Math.ceil(data.length / 256) === 0)
            : data;
        const step = width / Math.max(1, samples.length - 1);
        path = Array.from(samples, (sample, index) => {
            const value = Math.max(-1, Math.min(1, sample));
            const x = index * step;
            const y = height / 2 - value * (height / 2 - 1.5);
            return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
        }).join(' ');
    }

    return <svg className={`${styles.wave}${muted ? ` ${styles.muted}` : ''}`} style={style}
        viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
        role="img" aria-label={label} data-tone={tone} data-muted={muted || undefined}>
        <path className={styles.line} d={path} stroke={stroke} fill="none" vectorEffect="non-scaling-stroke"/>
    </svg>;
}

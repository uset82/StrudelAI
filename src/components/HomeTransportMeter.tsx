'use client';

import { useEffect, useRef } from 'react';
import { normalizeSpectrumDb, SILENCE_FLOOR_DBFS } from '@/lib/audio/pcmMeasurement';
import { sampleMeterTaps } from '@/lib/audio/studioMixerLevels';
import {
    getWorkstationStereoAnalysers, readWorkstation16BandSpectrum, SPECTRUM_16_BANDS_HZ,
} from '@/lib/audio/workstationMasterBus';
import styles from './HomeDeckTransport.module.css';

const silence = '−∞ dBFS';

export function HomeTransportMeter({ active }: { active: boolean }) {
    const bands = useRef<HTMLDivElement>(null);
    const peakFill = useRef<HTMLSpanElement>(null);
    const readout = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        if (!active || !bands.current || !peakFill.current || !readout.current) return;
        const bandFills = Array.from(bands.current.querySelectorAll<HTMLElement>('[data-band-fill]'));
        const master = peakFill.current;
        const peakLabel = readout.current;
        const spectrum = new Float32Array(SPECTRUM_16_BANDS_HZ.length);
        const interval = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 80 : 33;
        let lastPaint = -Infinity;
        let frame = 0;

        const paint = (now: number) => {
            if (now - lastPaint >= interval) {
                readWorkstation16BandSpectrum(spectrum);
                bandFills.forEach((fill, index) => {
                    fill.style.transform = `scaleY(${spectrum[index]})`;
                });
                const peak = sampleMeterTaps(getWorkstationStereoAnalysers() ?? undefined)?.peakDbfs ?? SILENCE_FLOOR_DBFS;
                master.style.transform = `scaleX(${normalizeSpectrumDb(peak, -60, 0)})`;
                peakLabel.textContent = peak === SILENCE_FLOOR_DBFS ? silence : `${peak.toFixed(1)} dBFS`;
                lastPaint = now;
            }
            frame = requestAnimationFrame(paint);
        };
        const refresh = () => {
            cancelAnimationFrame(frame);
            if (!document.hidden) frame = requestAnimationFrame(paint);
        };
        document.addEventListener('visibilitychange', refresh);
        refresh();
        return () => {
            cancelAnimationFrame(frame);
            document.removeEventListener('visibilitychange', refresh);
            bandFills.forEach(fill => fill.style.removeProperty('transform'));
            master.style.removeProperty('transform');
            peakLabel.textContent = silence;
        };
    }, [active]);

    return <div className={styles.meter} data-testid="home-chat-meter" role="img" aria-label="16-band spectrum and master peak">
        <div className={styles.meterHeading} aria-hidden="true">
            <span>Spectrum</span>
            <span className={styles.masterHeading}>Master <span ref={readout}>{silence}</span></span>
        </div>
        <div className={styles.meterTracks} aria-hidden="true">
            <div className={styles.spectrum} ref={bands}>
                {SPECTRUM_16_BANDS_HZ.map(hz => <span className={styles.band} key={hz}>
                    <span className={styles.bandFill} data-band-fill="" />
                </span>)}
            </div>
            <span className={styles.masterTrack}><span className={styles.masterFill} ref={peakFill} /></span>
        </div>
    </div>;
}

'use client';

import { useEffect, useRef } from 'react';
import { getMeterChannels, getStudioMasterAnalyser } from '@/lib/audio/studioMeter';
import styles from './TurntableOledScreen.module.css';

const BANDS = [
    32, 45, 63, 90, 125, 180, 250, 355,
    500, 710, 1000, 1400, 2000, 4000, 8000, 16000,
] as const;
const AXIS_LABELS = ['32', '63', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'] as const;
const SEGMENTS = 18;

const rmsOf = (data: Uint8Array) => {
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
        const value = (data[i] - 128) / 128;
        sum += value * value;
    }
    return Math.sqrt(sum / Math.max(1, data.length));
};

/**
 * 16-band logarithmic spectrum, L/R stereo output bars + vertical peak columns,
 * and 18-segment master headroom meter fed strictly by the live Web Audio analyser.
 *
 * Every moving part is a GPU compositor `transform` (`scaleY` for spectrum bars
 * and stereo peak columns, `scaleX` for horizontal stereo bars and master segments).
 */
export function OledSpectrumAndMeters() {
    const bandRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const stereoRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const stereoBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const masterRefs = useRef<Array<HTMLSpanElement | null>>([]);
    const peakRef = useRef<HTMLSpanElement | null>(null);
    const readout = useRef<HTMLOutputElement | null>(null);

    useEffect(() => {
        let frame = 0;
        let peakHold = 0;
        let peakSettled = 0;
        let lastA11yUpdate = 0;
        const freq = new Uint8Array(1024);
        const time = new Uint8Array(512);
        const peak = new Uint8Array(512);

        const binFor = (hz: number, sampleRate: number, size: number) => Math.min(1023, Math.max(1, Math.round(hz / (sampleRate / size))));

        const tick = (now: number) => {
            const analyser = getStudioMasterAnalyser();
            if (analyser) {
                const rate = analyser.context.sampleRate;
                const size = analyser.frequencyBinCount * 2;
                analyser.getByteFrequencyData(freq.subarray(0, analyser.frequencyBinCount));
                bandRefs.current.forEach((bar, index) => {
                    if (!bar) return;
                    const from = binFor(BANDS[index], rate, size);
                    const to = Math.max(from + 1, binFor(BANDS[index] * 1.34, rate, size));
                    let sum = 0;
                    for (let bin = from; bin < to; bin += 1) sum += freq[bin] ?? 0;
                    const level = Math.min(1, (sum / (to - from)) / 205);
                    bar.style.transform = `scaleY(${level.toFixed(3)})`;
                });
                const channels = getMeterChannels(analyser);
                channels.slice(0, 2).forEach((channel, index) => {
                    channel.getByteTimeDomainData(time.subarray(0, channel.fftSize < time.length ? channel.fftSize : time.length));
                    const level = Math.min(1, rmsOf(time) * 3.2);
                    const column = stereoRefs.current[index];
                    if (column) column.style.transform = `scaleY(${level.toFixed(3)})`;
                    const horiz = stereoBarRefs.current[index];
                    if (horiz) horiz.style.transform = `scaleX(${level.toFixed(3)})`;
                });
                analyser.getByteTimeDomainData(peak.subarray(0, Math.min(peak.length, analyser.fftSize)));
                const master = Math.min(1, rmsOf(peak) * 3.4);
                const lit = Math.round(master * SEGMENTS);
                masterRefs.current.forEach((segment, index) => {
                    if (!segment) return;
                    const on = index < lit;
                    segment.dataset.on = on ? 'true' : 'false';
                    segment.style.transform = on ? 'scaleX(1)' : 'scaleX(0.35)';
                });
                if (master > peakHold || now - peakSettled > 900) {
                    peakHold = master;
                    peakSettled = now;
                }
                if (peakRef.current) peakRef.current.style.left = `${Math.min(99, peakHold * 100).toFixed(1)}%`;
                if (readout.current && now - lastA11yUpdate >= 220) {
                    lastA11yUpdate = now;
                    const formatted = master > 0.0001 ? `${(20 * Math.log10(master)).toFixed(1)}` : '-inf';
                    if (readout.current.value !== formatted) {
                        readout.current.value = formatted;
                        readout.current.setAttribute(
                            'aria-valuetext',
                            formatted === '-inf' ? 'Silent (-inf dBFS)' : `${formatted} dBFS`,
                        );
                    }
                }
            }
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, []);

    return <div className={styles.meters}>
        <div className={styles.meterCard} aria-hidden="true">
            <div className={styles.meterHeading}>
                <span>SPECTRUM (16-BAND)</span>
            </div>
            <div className={styles.spectrumRow}>
                <div className={styles.spectrum}>
                    {BANDS.map((hz, index) => <span key={hz} className={styles.band} title={`${hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`}`}>
                        <span ref={node => { bandRefs.current[index] = node; }} className={styles.bandFill}/>
                    </span>)}
                </div>
                <div className={styles.stereo}>
                    {['L', 'R'].map((side, index) => <span key={side} className={styles.stereoColumn}>
                        <span ref={node => { stereoRefs.current[index] = node; }} className={styles.stereoFill}/>
                    </span>)}
                </div>
            </div>
            <div className={styles.axisLabels}>
                {AXIS_LABELS.map(tick => <i key={tick}>{tick}</i>)}
            </div>
        </div>

        <div className={styles.outputBlock} aria-hidden="true">
            <span className={styles.outputHeading}>OUTPUT (L/R)</span>
            {(['L', 'R'] as const).map((side, index) => <div key={side} className={styles.lrRow}>
                <i className={styles.lrSide}>{side}</i>
                <span className={styles.lrTrack}>
                    <span ref={node => { stereoBarRefs.current[index] = node; }} className={styles.lrFill}/>
                </span>
            </div>)}
        </div>

        <div className={styles.master}>
            <span className={styles.masterLabel} aria-hidden="true">MASTER</span>
            <span className={styles.masterTrack} aria-hidden="true">
                {Array.from({ length: SEGMENTS }, (_, index) =>
                    <span key={index} ref={node => { masterRefs.current[index] = node; }} className={styles.segment}/>)}
                <span ref={peakRef} className={styles.peak}/>
            </span>
            <output ref={readout} className={styles.headroom} aria-label="Master output level dBFS" data-testid="oled-master-dbfs">-inf</output>
        </div>
    </div>;
}

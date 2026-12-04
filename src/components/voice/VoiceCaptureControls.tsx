'use client';
import { useEffect, useRef, useState } from 'react';
import styles from './VoiceProcessing.module.css';

function PcmMeter({ name, analyser }: { name: string; analyser: AnalyserNode | null }) {
    const meter = useRef<HTMLMeterElement>(null);
    useEffect(() => {
        const target = meter.current;
        if (!target) return;
        target.value = -60;
        if (!analyser) return;
        const samples = new Float32Array(analyser.fftSize);
        let frame = 0;
        const tick = () => {
            analyser.getFloatTimeDomainData(samples);
            let peak = 0;
            for (const v of samples) peak = Math.max(peak, Math.abs(v));
            target.value = Math.max(-60, 20 * Math.log10(Math.max(1e-6, peak)));
            frame = requestAnimationFrame(tick);
        };
        tick();
        return () => cancelAnimationFrame(frame);
    }, [analyser]);
    return <label className={styles.meter}>{name}<meter ref={meter} min={-60} max={0} low={-18} high={-3} optimum={-12}
        defaultValue={-60} aria-label={`${name} peak in dBFS`}/></label>;
}

export function VoiceCaptureControls({ active, deviceId, choose, recording, monitor, toggle, input, output }: {
    active: boolean; deviceId: string; choose(id: string): void; recording: boolean;
    monitor: boolean; toggle(value: boolean): void; input: AnalyserNode | null; output: AnalyserNode | null;
}) {
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    useEffect(() => {
        if (!active || !navigator.mediaDevices?.enumerateDevices) return;
        let alive = true;
        const refresh = () => { void navigator.mediaDevices.enumerateDevices().then(list => {
            if (alive) setDevices(list.filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'));
        }).catch(() => {}); };
        refresh(); navigator.mediaDevices.addEventListener('devicechange', refresh);
        return () => { alive = false; navigator.mediaDevices.removeEventListener('devicechange', refresh); };
    }, [active, recording]);
    return <div className={styles.capture}>
        <select aria-label="Microphone input device" disabled={recording} value={deviceId} onChange={e => choose(e.target.value)}>
            <option value="">Default microphone</option>
            {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
        </select>
        <label className={styles.headphones}><input type="checkbox" checked={monitor} onChange={e => toggle(e.target.checked)}/>Headphone monitor</label>
        <PcmMeter name="Input" analyser={input}/><PcmMeter name="Output" analyser={output}/>
    </div>;
}

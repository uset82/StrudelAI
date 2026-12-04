'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { AudioLines, MousePointer2, Scan, ZoomIn, ZoomOut } from 'lucide-react';
import type WaveSurfer from 'wavesurfer.js';
import type { VoiceDisplayAnalysis } from '../../lib/voice-synthesizer/displayAnalysis';
import styles from '../VoiceLab.module.css';

export type VoiceDisplayMode = 'waveform' | 'spectral' | 'formants';
type Selection = [number, number] | null;

type Props = {
    url?: string;
    duration: number;
    mode: VoiceDisplayMode;
    progress: number;
    playing: boolean;
    selection: Selection;
    onSelectionChange: (range: Selection) => void;
    playerRef: RefObject<WaveSurfer | null>;
    onProgress: (fraction: number) => void;
    onCleanPlaying: (active: boolean) => void;
    onSeek: () => void;
    onError: (message: string) => void;
};

function clamp(value: number, low = 0, high = 1) {
    return Math.min(high, Math.max(low, value));
}

function rulerLabel(seconds: number, fractional: boolean) {
    const minutes = Math.floor(seconds / 60);
    const remainder = (seconds % 60).toFixed(fractional ? 1 : 0);
    return `${minutes}:${remainder.padStart(fractional ? 4 : 2, '0')}`;
}

/** A measured spectral surface on the same full-width time axis as the waveform. */
function SpectralCanvas({ data, mode }: { data: VoiceDisplayAnalysis | null; mode: VoiceDisplayMode }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = canvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) return;
        canvas.width = data?.columns ?? 1;
        canvas.height = data?.bins ?? 1;
        if (!data) return;
        const { columns, bins, spectrum, formants, nyquist } = data;
        const image = context.createImageData(columns, bins);
        for (let x = 0; x < columns; x++) {
            for (let y = 0; y < bins; y++) {
                const t = spectrum[x * bins + y] / 255;
                const i = ((bins - y - 1) * columns + x) * 4;
                const dim = mode === 'formants' ? 0.4 : 1;
                image.data[i] = 10 + 236 * t ** 2.3 * dim;
                image.data[i + 1] = 23 + 211 * t ** 1.45 * dim;
                image.data[i + 2] = 12 + 42 * t ** 2 * dim;
                image.data[i + 3] = 255;
            }
        }
        context.putImageData(image, 0, 0);
        if (mode !== 'formants') return;
        const colors = ['#f6c765', '#c1ee7e', '#f1ead4'];
        colors.forEach((color, band) => {
            context.strokeStyle = color;
            context.fillStyle = color;
            context.lineWidth = 1.8;
            let previous = 0;
            context.beginPath();
            for (let x = 0; x < columns; x++) {
                const hz = formants[x * 3 + band];
                const y = (1 - hz / nyquist) * bins;
                if (hz) {
                    if (previous && Math.abs(hz - previous) < 380) context.lineTo(x + 0.5, y);
                    else { context.moveTo(x + 0.5, y); context.fillRect(x, y, 1, 1.5); }
                }
                previous = hz;
            }
            context.stroke();
        });
    }, [data, mode]);
    return <canvas className={styles.spectralCanvas} ref={canvasRef} aria-label={mode === 'formants' ? 'Estimated voiced formant tracks F1, F2 and F3 in hertz' : 'Spectral frequency view'} />;
}

export function VoiceTimeline({ url, duration, mode, progress, playing, selection, onSelectionChange, playerRef,
    onProgress, onCleanPlaying, onSeek, onError }: Props) {
    const waveform = useRef<HTMLDivElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const fullWidth = useRef<HTMLDivElement>(null);
    const [analysis, setAnalysis] = useState<VoiceDisplayAnalysis | null>(null);
    const [zoom, setZoom] = useState(1);
    const [left, setLeft] = useState(0);
    const [visibleWidth, setVisibleWidth] = useState(800);
    const [tool, setTool] = useState<'cursor' | 'range'>('cursor');
    const gesture = useRef<{ anchor: number; range: boolean } | null>(null);
    const zoomFocus = useRef<number | null>(null);
    const callbacks = useRef({ onProgress, onCleanPlaying, onError });
    useEffect(() => { callbacks.current = { onProgress, onCleanPlaying, onError }; }, [onProgress, onCleanPlaying, onError]);

    useEffect(() => {
        let disposed = false;
        let player: WaveSurfer | undefined;
        let worker: Worker | undefined;
        setAnalysis(null);
        setLeft(0);
        setZoom(1);
        if (scroll.current) scroll.current.scrollLeft = 0;
        if (!url || !waveform.current) return;
        void import('wavesurfer.js').then(async ({ default: Wave }) => {
            if (disposed || !waveform.current) return;
            player = Wave.create({
                container: waveform.current, height: 'auto', sampleRate: 12000, normalize: false,
                waveColor: ['#a8dd5d', '#dbf899', '#a6d863'], progressColor: ['#a8dd5d', '#dbf899', '#a6d863'],
                cursorWidth: 0, interact: false, autoScroll: false, hideScrollbar: true,
            });
            playerRef.current = player;
            player.on('play', () => callbacks.current.onCleanPlaying(true));
            player.on('pause', () => callbacks.current.onCleanPlaying(false));
            player.on('timeupdate', time => {
                const seconds = player?.getDuration() ?? 0;
                if (seconds > 0) callbacks.current.onProgress(clamp(time / seconds));
            });
            await player.load(url);
            const decoded = player.getDecodedData();
            if (disposed || !decoded) return;
            // Analyze the stronger channel in each frame so out-of-phase stereo
            // and single-sided recordings retain their acoustic content.
            const pcm = decoded.getChannelData(0).slice();
            if (decoded.numberOfChannels > 1) {
                const other = decoded.getChannelData(1);
                for (let start = 0; start < pcm.length; start += 512) {
                    const end = Math.min(start + 512, pcm.length);
                    let e0 = 0, e1 = 0;
                    for (let i = start; i < end; i++) { e0 += pcm[i] ** 2; e1 += other[i] ** 2; }
                    if (e1 > e0) pcm.set(other.subarray(start, end), start);
                }
            }
            worker = new Worker(new URL('./voiceDisplay.worker.ts', import.meta.url));
            worker.onmessage = (event: MessageEvent<VoiceDisplayAnalysis>) => {
                if (!disposed) setAnalysis(event.data);
                worker?.terminate();
            };
            worker.onerror = () => { if (!disposed) callbacks.current.onError('Could not analyze the spectrum of this take.'); };
            worker.postMessage({ pcm, sampleRate: decoded.sampleRate }, [pcm.buffer]);
        }).catch(() => { if (!disposed) callbacks.current.onError('Could not load this take in the waveform editor.'); });
        return () => {
            disposed = true;
            worker?.terminate();
            if (playerRef.current === player) playerRef.current = null;
            player?.destroy();
        };
    }, [url, playerRef]);

    useEffect(() => {
        const element = scroll.current;
        if (!element) return;
        const observer = new ResizeObserver(() => setVisibleWidth(element.clientWidth));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    useLayoutEffect(() => {
        const element = scroll.current;
        if (!element || zoomFocus.current === null) return;
        element.scrollLeft = zoomFocus.current * element.scrollWidth - element.clientWidth / 2;
        setLeft(element.scrollLeft / Math.max(1, element.scrollWidth));
        zoomFocus.current = null;
    }, [zoom]);

    useEffect(() => {
        const element = scroll.current;
        if (!playing || !element || zoom === 1) return;
        const position = progress * element.scrollWidth;
        if (position < element.scrollLeft || position > element.scrollLeft + element.clientWidth) element.scrollLeft = position;
    }, [progress, playing, zoom]);

    const seek = useCallback((fraction: number) => {
        if (!url || !duration) return;
        const p = clamp(fraction);
        onSeek();
        playerRef.current?.setTime(p * duration);
        onProgress(p);
    }, [url, duration, onSeek, playerRef, onProgress]);
    const positionAt = (event: PointerEvent<HTMLDivElement>) => {
        const rect = fullWidth.current!.getBoundingClientRect();
        return clamp((event.clientX - rect.left) / rect.width);
    };
    const drag = (event: PointerEvent<HTMLDivElement>) => {
        if (!gesture.current) return;
        const fraction = positionAt(event);
        if (gesture.current.range) {
            const anchor = gesture.current.anchor;
            onSelectionChange([Math.min(anchor, fraction) * duration, Math.max(anchor, fraction) * duration]);
        } else seek(fraction);
    };
    const endDrag = (event: PointerEvent<HTMLDivElement>) => {
        if (gesture.current?.range && Math.abs(gesture.current.anchor - positionAt(event)) < 0.00001) onSelectionChange(null);
        gesture.current = null;
    };
    const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!duration || !url) return;
        const step = Math.max(0.01, duration / zoom / 100);
        const time = progress * duration;
        let next: number;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = duration;
        else if (event.key === 'ArrowLeft') next = time - step;
        else if (event.key === 'ArrowRight') next = time + step;
        else if (event.key === 'Escape') { event.preventDefault(); onSelectionChange(null); return; }
        else return;
        event.preventDefault(); event.stopPropagation();
        next = clamp(next, 0, duration);
        if (event.shiftKey) {
            const anchor = selection ? (Math.abs(time - selection[0]) < Math.abs(time - selection[1]) ? selection[1] : selection[0]) : time;
            onSelectionChange([Math.min(anchor, next), Math.max(anchor, next)]);
        }
        seek(next / duration);
    };
    const chooseZoom = (factor: number) => {
        zoomFocus.current = progress >= left && progress <= left + 1 / zoom ? progress : left + 0.5 / zoom;
        setZoom(factor);
    };
    const visibleSeconds = duration / zoom;
    const spacing = visibleSeconds / Math.max(2, Math.floor(visibleWidth / 76));
    const tick = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(v => v >= spacing) ?? 600;
    const tickCount = duration > 0 ? Math.ceil(duration / tick) : 0;
    const timeLabel = rulerLabel(progress * duration, true);

    return <div className={styles.timeline}>
        <div className={styles.editorBoard}>
            <div className={styles.toolRail} role="group" aria-label="Waveform tools">
                <button type="button" aria-label="Seek tool" title="Seek" aria-pressed={tool === 'cursor'} onClick={() => setTool('cursor')}><MousePointer2 size={16} /></button>
                <button type="button" aria-label="Select time range" title="Select time range" aria-pressed={tool === 'range'} onClick={() => setTool('range')}><Scan size={16} /></button>
                <button type="button" aria-label="Zoom in" title="Zoom in" disabled={!url || zoom === 8} onClick={() => chooseZoom(zoom * 2)}><ZoomIn size={16} /></button>
                <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!url || zoom === 1} onClick={() => chooseZoom(zoom / 2)}><ZoomOut size={16} /></button>
            </div>
            <div className={styles.timelineScroll} ref={scroll} onScroll={e => setLeft(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.scrollWidth))}>
                <div className={styles.timeContent} ref={fullWidth} style={{ width: `${zoom * 100}%` }}>
                    <div className={styles.timeRuler} aria-hidden="true">{Array.from({ length: tickCount }, (_, i) =>
                        <span key={i} style={{ left: `${100 * i * tick / duration}%` }}>{rulerLabel(i * tick, tick < 1)}</span>)}</div>
                    <div className={styles.trackSurface} data-mode={mode} role="slider" tabIndex={url ? 0 : -1} aria-label="Waveform playhead"
                        aria-description="Use left and right arrows to seek. Hold Shift to select a range. Escape clears the range."
                        aria-valuemin={0} aria-valuemax={duration} aria-valuenow={Number((progress * duration).toFixed(3))} aria-valuetext={timeLabel}
                        aria-disabled={!url} onKeyDown={keyboard} style={{ backgroundSize: duration ? `${tick / duration * 100}% 100%` : '12.5% 100%' }}
                        onPointerDown={e => {
                            if (!url || e.button !== 0) return;
                            e.currentTarget.focus({ preventScroll: true });
                            e.currentTarget.setPointerCapture(e.pointerId);
                            gesture.current = { anchor: positionAt(e), range: tool === 'range' || e.shiftKey };
                            drag(e);
                        }} onPointerMove={drag} onPointerUp={endDrag} onPointerCancel={() => { gesture.current = null; }}>
                        <div className={styles.waveArea} ref={waveform} />
                        <div className={styles.spectralArea}><SpectralCanvas data={analysis} mode={mode} /></div>
                        {selection && duration > 0 && <div className={styles.timeSelection} style={{ left: `${selection[0] / duration * 100}%`, width: `${(selection[1] - selection[0]) / duration * 100}%` }} />}
                        {!!url && <i className={styles.playhead} style={{ left: `${clamp(progress) * 100}%` }} />}
                        {!url && <div className={styles.emptyEditor}><AudioLines size={30} strokeWidth={1.1} /><strong>No take loaded</strong><span>Record your voice or import an audio file.</span></div>}
                        {url && mode === 'formants' && <span className={styles.frequencyKey}>F1 · F2 · F3 &nbsp; / &nbsp; 0–{((analysis?.nyquist ?? 6000) / 1000).toFixed(0)} kHz</span>}
                    </div>
                </div>
            </div>
        </div>
        <div className={styles.overviewBar}>
            <div className={styles.minimapTrack}>
                {analysis && Array.from(analysis.peaks, (v, i) => <i key={i} style={{ height: `${v * 100}%` }} />)}
                {url && <span className={styles.minimapWindow} style={{ width: `${100 / zoom}%`, left: `${left * 100}%` }} />}
                <input type="range" aria-label="Waveform overview position" min={0} max={1} step="0.0001" value={clamp(progress)} disabled={!url} onChange={e => {
                    const next = Number(e.target.value);
                    seek(next);
                    if (scroll.current && zoom > 1) scroll.current.scrollLeft = next * scroll.current.scrollWidth - scroll.current.clientWidth / 2;
                }} />
            </div>
            <div className={styles.zoomControls} role="group" aria-label="Waveform zoom"><span>Zoom</span>{[1, 2, 4, 8].map(value => <button type="button" key={value}
                disabled={!url} aria-pressed={zoom === value} onClick={() => chooseZoom(value)}>{value}×</button>)}</div>
        </div>
    </div>;
}

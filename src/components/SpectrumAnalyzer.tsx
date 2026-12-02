import React, { useEffect, useRef, useState } from 'react';
import { getMeterChannels } from '@/lib/audio/studioMeter';
import { analyserBinToDbfs, measurePcmLevel, normalizeSpectrumDb, SILENCE_FLOOR_DBFS } from '@/lib/audio/pcmMeasurement';

interface SpectrumAnalyzerProps {
    analyser: AnalyserNode | null;
    compact?: boolean;
}

const MIN_HZ = 20;
const MIN_SPECTRUM_DB = -90;
const MAX_SPECTRUM_DB = 0;
const FREQUENCY_TICKS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const SPECTRUM_TICKS = [0, -18, -36, -54, -72, -90];

function formatDbfs(level: number) {
    return level === SILENCE_FLOOR_DBFS ? '−∞' : level.toFixed(1);
}

function TransportScope({ analyser }: Pick<SpectrumAnalyzerProps, 'analyser'>) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const audio = analyser?.context;
        const samples = new Float32Array(analyser ? Math.min(analyser.fftSize, Math.ceil(analyser.context.sampleRate * 0.012)) : 0);
        let frame = 0;
        let lastPaint = -Infinity;

        const paint = () => {
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            if (!width || !height) return;
            const dpr = window.devicePixelRatio || 1;
            const pixelsX = Math.round(width * dpr);
            const pixelsY = Math.round(height * dpr);
            if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
                canvas.width = pixelsX;
                canvas.height = pixelsY;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = '#0c130f';
            ctx.fillRect(0, 0, width, height);
            ctx.beginPath();
            const center = height / 2;
            if (analyser && audio?.state === 'running') {
                analyser.getFloatTimeDomainData(samples);
                for (let i = 0; i < width; i++) {
                    const value = samples[Math.floor(i * samples.length / width)];
                    const y = center - Math.min(1, Math.max(-1, value)) * (center - 1);
                    if (i === 0) ctx.moveTo(i, y);
                    else ctx.lineTo(i, y);
                }
            } else {
                ctx.moveTo(0, center);
                ctx.lineTo(width, center);
            }
            ctx.strokeStyle = '#7ee058';
            ctx.lineWidth = 1.35;
            ctx.stroke();
        };

        const animate = (time: number) => {
            if (time - lastPaint >= 1000 / 30) {
                paint();
                lastPaint = time;
            }
            frame = requestAnimationFrame(animate);
        };
        const refresh = () => {
            cancelAnimationFrame(frame);
            paint();
            if (!document.hidden && canvas.clientWidth && audio?.state === 'running') {
                frame = requestAnimationFrame(animate);
            }
        };
        const resize = new ResizeObserver(refresh);
        resize.observe(canvas, {
            box: 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype ? 'device-pixel-content-box' : 'content-box',
        });
        window.addEventListener('resize', refresh);
        document.addEventListener('visibilitychange', refresh);
        audio?.addEventListener('statechange', refresh);
        refresh();
        return () => {
            cancelAnimationFrame(frame);
            resize.disconnect();
            window.removeEventListener('resize', refresh);
            document.removeEventListener('visibilitychange', refresh);
            audio?.removeEventListener('statechange', refresh);
        };
    }, [analyser]);

    return <canvas ref={canvasRef} width={120} height={28}
        className="wb-transport-scope" style={{ width: 120, height: 28 }}
        role="img" aria-label="Master output waveform" />;
}

export function SpectrumAnalyzer({ analyser, compact = false }: SpectrumAnalyzerProps) {
    return compact ? <TransportScope analyser={analyser} /> : <FullSpectrumAnalyzer analyser={analyser} />;
}

const FullSpectrumAnalyzer: React.FC<Pick<SpectrumAnalyzerProps, 'analyser'>> = ({ analyser }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [peakHold, setPeakHold] = useState(true);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;

        const analyses = analyser ? getMeterChannels(analyser) : [];
        const bins = analyses.map((node) => new Float32Array(node.frequencyBinCount));
        const samples = analyses.map((node) => new Float32Array(node.fftSize));
        const peaks = new Float32Array(bins[0]?.length ?? 0).fill(MIN_SPECTRUM_DB);
        const magnitudes = new Float32Array(peaks.length);
        const sampleRate = analyser?.context.sampleRate ?? 48000;
        const maxHz = Math.min(20000, sampleRate / 2);
        const logRange = Math.log(maxHz / MIN_HZ);
        let raf: number | undefined;
        let previousDraw = 0;

        function draw(time: number) {
            if (!canvas || !ctx) return;
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            const scale = window.devicePixelRatio || 1;
            const pixelWidth = Math.round(width * scale);
            const pixelHeight = Math.round(height * scale);
            if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
                canvas.width = pixelWidth;
                canvas.height = pixelHeight;
            }
            ctx.setTransform(scale, 0, 0, scale, 0, 0);
            if (width < 60 || height < 36) return;

            const left = 10;
            const top = 28;
            const bottom = height - 18;
            const plotWidth = width - left - 52;
            const plotHeight = bottom - top;
            if (plotHeight < 1) return;
            const x = (hz: number) => left + Math.log(hz / MIN_HZ) / logRange * plotWidth;
            const y = (db: number) => bottom - normalizeSpectrumDb(db, MIN_SPECTRUM_DB, MAX_SPECTRUM_DB) * plotHeight;

            const bg = ctx.createLinearGradient(0, 0, 0, height);
            bg.addColorStop(0, '#0c130f');
            bg.addColorStop(1, '#101814');
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, width, height);
            ctx.font = '10px "Geist Mono", monospace';
            ctx.strokeStyle = 'rgba(174, 224, 120, 0.14)';
            ctx.fillStyle = 'rgba(185, 200, 186, 0.85)';
            ctx.textAlign = 'right';
            SPECTRUM_TICKS.forEach((db, i) => {
                if (height < 125 && i % 2 !== 0 && i !== SPECTRUM_TICKS.length - 1) return;
                ctx.beginPath();
                ctx.moveTo(left, y(db));
                ctx.lineTo(left + plotWidth, y(db));
                ctx.stroke();
                ctx.fillText(String(db), width - 12, y(db) + 3);
            });
            ctx.textAlign = 'center';
            FREQUENCY_TICKS.forEach((hz, i) => {
                if (hz > maxHz || (width < 490 && i % 2 !== 0)) return;
                const position = x(hz);
                ctx.beginPath();
                ctx.moveTo(position, top);
                ctx.lineTo(position, bottom);
                ctx.stroke();
                ctx.fillText(hz < 1000 ? String(hz) : `${hz / 1000}k`, position, height - 4);
            });
            ctx.fillText('Hz', width - 16, height - 4);
            ctx.textAlign = 'left';

            if (!analyser || analyser.context.state !== 'running') {
                ctx.fillText(analyser ? 'Audio paused' : 'Meter unavailable', left, 16);
                return;
            }

            analyses.forEach((node, index) => {
                node.getFloatFrequencyData(bins[index]);
                node.getFloatTimeDomainData(samples[index]);
            });
            const { peakDbfs, rmsDbfs } = measurePcmLevel(samples);
            ctx.fillStyle = peakDbfs >= 0 ? '#f29789' : '#aee078';
            ctx.fillText(`Peak ${formatDbfs(peakDbfs)} / RMS ${formatDbfs(rmsDbfs)} dBFS`, left, 16);

            const decay = Math.min(0.25, (time - previousDraw) / 1000) * 40;
            for (let bin = 1; bin < peaks.length; bin++) {
                let max = -Infinity;
                for (const channel of bins) max = Math.max(max, channel[bin]);
                magnitudes[bin] = analyserBinToDbfs(max, bin);
                peaks[bin] = Math.max(magnitudes[bin], peaks[bin] - decay);
            }
            const count = Math.max(16, Math.min(192, Math.floor(plotWidth / 3)));
            const binAtX = (fraction: number) => Math.floor(MIN_HZ * Math.exp(logRange * fraction) * analyser.fftSize / sampleRate);
            const barWidth = plotWidth / count;
            const gradient = ctx.createLinearGradient(0, top, 0, bottom);
            gradient.addColorStop(0, '#f6b765');
            gradient.addColorStop(0.42, '#aee078');
            gradient.addColorStop(1, '#3b732b');
            for (let i = 0; i < count; i++) {
                const start = Math.max(1, binAtX(i / count));
                const end = Math.min(peaks.length - 1, Math.max(start, binAtX((i + 1) / count)));
                let db = MIN_SPECTRUM_DB;
                let peak = MIN_SPECTRUM_DB;
                for (let bin = start; bin <= end; bin++) {
                    db = Math.max(db, magnitudes[bin]);
                    peak = Math.max(peak, peaks[bin]);
                }
                const barX = left + i * barWidth;
                const barY = y(db);
                ctx.fillStyle = gradient;
                ctx.fillRect(barX, barY, barWidth - 0.5, bottom - barY);
                if (peakHold && peak > MIN_SPECTRUM_DB) {
                    ctx.fillStyle = '#e6a652';
                    ctx.fillRect(barX, y(peak), barWidth - 0.5, 1);
                }
            }
            previousDraw = time;
        }

        if (analyser) {
            const animate = (time: number) => {
                if (time - previousDraw >= 1000 / 30) {
                    draw(time);
                    previousDraw = time;
                }
                raf = requestAnimationFrame(animate);
            };
            raf = requestAnimationFrame(animate);
        } else {
            draw(performance.now());
        }
        const resize = new ResizeObserver(() => draw(performance.now()));
        resize.observe(canvas);
        return () => {
            resize.disconnect();
            if (raf !== undefined) cancelAnimationFrame(raf);
        };
    }, [analyser, peakHold]);

    return (
        <div className="spectrum-container relative h-full w-full">
            <canvas
                ref={canvasRef}
                className="spectrum-canvas spectrum-canvas-container"
                aria-label="Stereo master spectrum in hertz, sample peak and RMS in dBFS"
            />
            <button
                type="button"
                aria-pressed={peakHold}
                onClick={() => setPeakHold(!peakHold)}
                className="absolute right-3 top-1 rounded-md border border-white/10 bg-[#0b0e12]/85 px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-cyan-300/40 hover:text-cyan-100 max-sm:hidden"
            >
                {peakHold ? 'Peak on' : 'Peak off'}
            </button>
        </div>
    );
};

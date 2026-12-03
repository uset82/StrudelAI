'use client';

import { useCallback, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { AutomationParameter, AutomationPoint, LaneAutomation } from '@/types/sonic';

const PARAM_OPTIONS: ReadonlyArray<{ id: AutomationParameter; label: string; format: (v: number) => string }> = [
    { id: 'reverb', label: 'Reverb', format: (v) => `${Math.round(v * 100)}%` },
    { id: 'volume', label: 'Volume', format: (v) => (v <= 0.01 ? '-∞ dB' : `${(20 * Math.log10(v)).toFixed(1)} dB`) },
    { id: 'filterCutoff', label: 'Filter', format: (v) => `${Math.round(140 * Math.pow(100, v))} Hz` },
    { id: 'delay', label: 'Delay', format: (v) => `${Math.round(v * 100)}%` },
    { id: 'pan', label: 'Pan', format: (v) => (Math.abs(v - 0.5) < 0.04 ? 'C' : v < 0.5 ? `L${Math.round((0.5 - v) * 200)}` : `R${Math.round((v - 0.5) * 200)}`) },
];

interface ArrangementAutomationLaneProps {
    laneName: string;
    automation: LaneAutomation;
    totalBars: number;
    barWidth: number;
    drawMode?: boolean;
    onChange: (next: LaneAutomation) => void;
}

const LANE_H = 56;
const PAD_Y = 7;

function buildSmoothPath(points: ReadonlyArray<{ x: number; y: number }>, width: number, height: number): { stroke: string; area: string } {
    if (points.length === 0) return { stroke: '', area: '' };
    const sorted = [...points].sort((a, b) => a.x - b.x);
    let d = `M ${sorted[0].x.toFixed(1)} ${sorted[0].y.toFixed(1)}`;
    for (let i = 0; i < sorted.length - 1; i++) {
        const p0 = sorted[i];
        const p1 = sorted[i + 1];
        const cx = (p0.x + p1.x) * 0.5;
        d += ` C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const stroke = first.x > 0 ? `M 0 ${first.y.toFixed(1)} L ${first.x.toFixed(1)} ${first.y.toFixed(1)} ${d.slice(1)}` : d;
    const endLine = last.x < width ? ` L ${width.toFixed(1)} ${last.y.toFixed(1)}` : '';
    const fullStroke = `${stroke}${endLine}`;
    const area = `${fullStroke} L ${width.toFixed(1)} ${height} L 0 ${height} Z`;
    return { stroke: fullStroke, area };
}

export function ArrangementAutomationLane({
    laneName,
    automation,
    totalBars,
    barWidth,
    drawMode = false,
    onChange,
}: ArrangementAutomationLaneProps) {
    const gradId = useId();
    const svgRef = useRef<SVGSVGElement>(null);
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [activeTip, setActiveTip] = useState<{ x: number; y: number; text: string } | null>(null);
    const width = Math.max(120, totalBars * barWidth);

    const paramMeta = PARAM_OPTIONS.find((p) => p.id === automation.parameter) ?? PARAM_OPTIONS[0];
    const toX = useCallback((bar: number) => Math.max(0, Math.min(width, bar * barWidth)), [barWidth, width]);
    const toY = useCallback((val: number) => PAD_Y + (1 - Math.max(0, Math.min(1, val))) * (LANE_H - PAD_Y * 2), []);

    const coords = useMemo(
        () => automation.points.map((pt) => ({ ...pt, x: toX(pt.bar), y: toY(pt.value) })),
        [automation.points, toX, toY],
    );
    const { stroke, area } = useMemo(() => buildSmoothPath(coords, width, LANE_H), [coords, width]);

    const pointerToPoint = (clientX: number, clientY: number) => {
        const rect = svgRef.current?.getBoundingClientRect();
        if (!rect) return null;
        const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
        const relY = Math.max(PAD_Y, Math.min(rect.height - PAD_Y, clientY - rect.top));
        const rawBar = (relX / Math.max(1, rect.width)) * totalBars;
        const snappedBar = Math.round(rawBar * 4) / 4; // quarter-bar beat snap
        const value = Math.max(0, Math.min(1, 1 - (relY - PAD_Y) / Math.max(1, rect.height - PAD_Y * 2)));
        return { bar: Math.max(0, Math.min(totalBars, snappedBar)), value: Math.round(value * 1000) / 1000, relX, relY };
    };

    const updatePoint = (id: string, bar: number, value: number) => {
        const nextPoints = automation.points
            .map((p) => (p.id === id ? { ...p, bar, value } : p))
            .sort((a, b) => a.bar - b.bar);
        onChange({ ...automation, points: nextPoints });
    };

    const handleSurfacePointerDown = (e: PointerEvent<SVGSVGElement>) => {
        if (e.button !== 0) return;
        const target = e.target as Element;
        if (target.closest('[data-auto-node]')) return;
        // Insert new automation breakpoint on click in Draw mode or Shift+click / direct click on empty automation lane
        if (!drawMode && !e.shiftKey && e.detail < 2) return;
        e.stopPropagation();
        const mapped = pointerToPoint(e.clientX, e.clientY);
        if (!mapped) return;
        const newPoint: AutomationPoint = {
            id: `auto-${crypto.randomUUID().slice(0, 8)}`,
            bar: mapped.bar,
            value: mapped.value,
            curve: 'smooth',
        };
        const nextPoints = [...automation.points, newPoint].sort((a, b) => a.bar - b.bar);
        onChange({ ...automation, points: nextPoints });
        setDraggingId(newPoint.id);
        e.currentTarget.setPointerCapture(e.pointerId);
        setActiveTip({ x: mapped.relX, y: mapped.relY, text: `Bar ${(mapped.bar + 1).toFixed(1)} · ${paramMeta.format(mapped.value)}` });
    };

    const handleSurfacePointerMove = (e: PointerEvent<SVGSVGElement>) => {
        if (!draggingId) return;
        e.stopPropagation();
        const mapped = pointerToPoint(e.clientX, e.clientY);
        if (!mapped) return;
        updatePoint(draggingId, mapped.bar, mapped.value);
        setActiveTip({ x: mapped.relX, y: mapped.relY, text: `Bar ${(mapped.bar + 1).toFixed(1)} · ${paramMeta.format(mapped.value)}` });
    };

    const stopDrag = (e: PointerEvent<SVGSVGElement>) => {
        if (!draggingId) return;
        e.stopPropagation();
        setDraggingId(null);
        setActiveTip(null);
    };

    return (
        <div
            className="playlist-automation-overlay"
            data-automation-lane={automation.parameter}
            onClick={(e) => e.stopPropagation()}
        >
            <label className="playlist-automation-badge" title={`Automated parameter for ${laneName}`}>
                <span className="sr-only">{laneName} automation parameter</span>
                <select
                    aria-label={`${laneName} automation parameter`}
                    value={automation.parameter}
                    onChange={(e) => onChange({ ...automation, parameter: e.target.value as AutomationParameter })}
                    onPointerDown={(e) => e.stopPropagation()}
                >
                    {PARAM_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                </select>
            </label>
            <svg
                ref={svgRef}
                className="playlist-automation-svg"
                viewBox={`0 0 ${width} ${LANE_H}`}
                preserveAspectRatio="none"
                role="group"
                aria-label={`${laneName} ${paramMeta.label} automation curve (${automation.points.length} nodes)`}
                onPointerDown={handleSurfacePointerDown}
                onPointerMove={handleSurfacePointerMove}
                onPointerUp={stopDrag}
                onPointerCancel={stopDrag}
            >
                <defs>
                    <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#7ee058" stopOpacity="0.34" />
                        <stop offset="100%" stopColor="#7ee058" stopOpacity="0.02" />
                    </linearGradient>
                </defs>
                {area && <path d={area} fill={`url(#${gradId})`} />}
                {stroke && (
                    <path
                        d={stroke}
                        fill="none"
                        stroke="#8ee866"
                        strokeWidth={2}
                        vectorEffect="non-scaling-stroke"
                        className="playlist-automation-stroke"
                    />
                )}
                {coords.map((pt) => (
                    <g
                        key={pt.id}
                        data-auto-node={pt.id}
                        className={`playlist-automation-node${draggingId === pt.id ? ' is-dragging' : ''}`}
                        onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            setDraggingId(pt.id);
                            svgRef.current?.setPointerCapture(e.pointerId);
                            setActiveTip({ x: pt.x, y: pt.y, text: `Bar ${(pt.bar + 1).toFixed(1)} · ${paramMeta.format(pt.value)}` });
                        }}
                        onDoubleClick={(e) => {
                            e.stopPropagation();
                            if (automation.points.length <= 2) return;
                            onChange({ ...automation, points: automation.points.filter((item) => item.id !== pt.id) });
                        }}
                    >
                        <circle cx={pt.x} cy={pt.y} r={10} fill="transparent" />
                        <circle cx={pt.x} cy={pt.y} r={4} className="playlist-automation-dot" />
                    </g>
                ))}
            </svg>
            {activeTip && (
                <span
                    className="playlist-automation-tip"
                    style={{ left: Math.max(48, Math.min(width - 96, activeTip.x)), top: Math.max(4, activeTip.y - 24) }}
                >
                    {activeTip.text}
                </span>
            )}
        </div>
    );
}

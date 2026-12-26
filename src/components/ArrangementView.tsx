'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import {
    Activity,
    AudioLines,
    Braces,
    ChevronDown,
    Clipboard,
    Copy,
    Download,
    Drum,
    Flag,
    Guitar,
    Layers,
    Mic,
    MoreHorizontal,
    MousePointer2,
    Music2,
    Pause,
    Pencil,
    Play,
    Plus,
    Repeat2,
    Scissors,
    SlidersHorizontal,
    Square,
    Trash2,
    Waves,
    ZoomIn,
    ZoomOut,
} from 'lucide-react';
import type { ArrangementState, Clip, Lane, LaneAutomation, SonicSessionState } from '@/types/sonic';
import { ARRANGEMENT_TRACK_COLORS, createArrangementFromSession, createDefaultArrangement, flattenLanes, formatBarTime, hasSessionPatterns } from '@/lib/arrangement/sessionSync';
import { dispatchArrangementCommand, type ArrangementCommand } from '@/lib/arrangement/commands';
import { isAutomationSend, readArrangementLaneLevel } from '@/lib/audio/arrangementAudioBus';
import { getPlaylistSchedulerCycle } from '@/lib/strudel/engine';
import { ArrangementClipPreview } from './ArrangementClipPreview';
import { ArrangementAutomationLane } from './arrange/ArrangementAutomationLane';
import { ArrangementClipInspectorPopover } from './arrange/ArrangementClipInspectorPopover';
import './playlist.css';

export { createDefaultArrangement, createArrangementFromSession, hasSessionPatterns };

const icons = { drums: Drum, bass: Guitar, melody: Guitar, fx: Waves, voice: Mic, synth: AudioLines, audio: Waves };
export const ARRANGEMENT_LANE_CHOICES: ReadonlyArray<{ type: Lane['type']; name: string }> = [
    { type: 'drums', name: 'Drums' },
    { type: 'bass', name: 'Bass' },
    { type: 'melody', name: 'Guitar' },
    { type: 'voice', name: 'Vocals' },
    { type: 'fx', name: 'Reverb' },
    { type: 'synth', name: 'Synth' },
    { type: 'audio', name: 'Audio' },
];
const newId = () => crypto.randomUUID();
function colorStyle(color: string, role?: Lane['type']) {
    const normal = role && role !== 'synth' && role !== 'audio' && ARRANGEMENT_TRACK_COLORS[role];
    return { '--track-color': normal === color.toLowerCase() ? `var(--track-${role}, ${color})` : color } as CSSProperties;
}
const barAt = (clientX: number, left: number, width: number, total: number) => Math.min(total - 1, Math.max(0, Math.floor((clientX - left) / width)));

type EditTool = 'select' | 'draw' | 'split';
type Geometry = { startBar: number; lengthBars: number; laneId: string };
type ClipAction = 'inspect' | 'split' | 'copy' | 'cut' | 'paste' | 'duplicate' | 'delete' | 'mute' | 'slow' | 'fast' | 'phase' | 'gain' | 'shorter' | 'longer';

/** Honest 5-segment horizontal per-lane LED strip driven by real Superdough orbit analysers. */
function LaneMiniMeter({ lane, laneIndex, active }: { lane: Lane; laneIndex: number; active: boolean }) {
    const segRefs = useRef<Array<HTMLSpanElement | null>>([]);
    useEffect(() => {
        const segs = segRefs.current.slice();
        if (!active || lane.muted) {
            for (const el of segs) {
                if (el) el.style.opacity = '0.16';
            }
            return;
        }
        let raf = 0;
        const tick = () => {
            const level = readArrangementLaneLevel(lane, laneIndex);
            const lit = level ? Math.round(Math.min(1, level.rms * 1.45) * segs.length) : 0;
            for (let i = 0; i < segs.length; i++) {
                const el = segs[i];
                if (el) el.style.opacity = i < lit ? '1' : '0.16';
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [lane, laneIndex, active]);

    return (
        <span className="playlist-track-meter" aria-hidden="true" title="Live post-effects lane level">
            {Array.from({ length: 5 }, (_, i) => (
                <span
                    key={i}
                    ref={(node) => { segRefs.current[i] = node; }}
                    className={`playlist-track-meter-seg${i === 4 ? ' is-peak' : ''}`}
                />
            ))}
        </span>
    );
}

interface BlockProps {
    clip: Clip;
    lane: Lane;
    barWidth: number;
    selected: boolean;
    tool: EditTool;
    isPreviewHighlighted?: boolean;
    onSelect: () => void;
    onInspect: () => void;
    onSplitAt: (splitBar: number) => void;
    onMenu: (x: number, y: number) => void;
    onPlacement: (geometry: Geometry) => void;
}
function ClipBlock({
    clip,
    lane,
    barWidth,
    selected,
    tool,
    isPreviewHighlighted,
    onSelect,
    onInspect,
    onSplitAt,
    onMenu,
    onPlacement,
}: BlockProps) {
    const drag = useRef<{ x: number; y: number; resize: boolean; pointerId: number } | null>(null);
    const [offset, setOffset] = useState<{ dx: number; dy: number; resize: boolean } | null>(null);
    const handledDrag = useRef(false);

    const begin = (e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        e.stopPropagation();
        if (tool === 'split') {
            const rect = e.currentTarget.getBoundingClientRect();
            const relBars = Math.round((e.clientX - rect.left) / barWidth);
            const splitBar = Math.max(clip.startBar + 1, Math.min(clip.startBar + clip.lengthBars - 1, clip.startBar + relBars));
            onSelect();
            onSplitAt(splitBar);
            return;
        }
        handledDrag.current = false;
        e.currentTarget.focus({ preventScroll: true });
        onSelect();
        drag.current = { x: e.clientX, y: e.clientY, resize: (e.target as HTMLElement).classList.contains('playlist-handle'), pointerId: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
    };

    const end = (e: PointerEvent<HTMLDivElement>) => {
        const start = drag.current;
        drag.current = null;
        setOffset(null);
        if (!start || start.pointerId !== e.pointerId || e.type === 'pointercancel') return;
        const delta = Math.round((e.clientX - start.x) / barWidth);
        const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-lane-row]');
        const laneId = start.resize ? lane.id : row?.dataset.laneRow ?? lane.id;
        if (!delta && laneId === lane.id) return;
        handledDrag.current = true;
        onPlacement({
            startBar: start.resize ? clip.startBar : Math.max(0, clip.startBar + delta),
            lengthBars: start.resize ? Math.max(1, clip.lengthBars + delta) : clip.lengthBars,
            laneId,
        });
    };

    const previewBars = Math.max(1, clip.lengthBars + (offset?.resize ? offset.dx : 0));
    const roleTone = lane.type === 'drums' || lane.type === 'voice' ? 'is-brass-clip' : 'is-emerald-clip';
    return (
        <div
            className={`playlist-clip ${roleTone}${selected ? ' is-selected' : ''}${clip.muted ? ' is-muted' : ''}${offset ? ' is-dragging' : ''}${isPreviewHighlighted ? ' is-ai-preview' : ''}`}
            data-tool-cursor={tool}
            style={{
                ...colorStyle(clip.color, lane.type),
                left: clip.startBar * barWidth,
                width: previewBars * barWidth,
                transform: offset && !offset.resize ? `translate(${offset.dx * barWidth}px, ${offset.dy}px)` : undefined,
            }}
            data-clip-id={clip.id}
            role="button"
            tabIndex={0}
            aria-pressed={selected}
            aria-label={`${clip.name}, ${lane.name}, bars ${clip.startBar + 1}–${clip.startBar + clip.lengthBars}`}
            onFocus={onSelect}
            onClick={e => {
                e.stopPropagation();
                if (!handledDrag.current) onSelect();
                handledDrag.current = false;
            }}
            onDoubleClick={e => {
                e.stopPropagation();
                onSelect();
                onInspect();
            }}
            onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
                onSelect();
                onMenu(e.clientX, e.clientY);
            }}
            onKeyDown={e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                    e.preventDefault();
                    const bounds = e.currentTarget.getBoundingClientRect();
                    onMenu(bounds.left + 10, bounds.top + 12);
                }
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    const delta = e.key === 'ArrowRight' ? 1 : -1;
                    onPlacement({
                        laneId: lane.id,
                        startBar: e.shiftKey ? clip.startBar : Math.max(0, clip.startBar + delta),
                        lengthBars: e.shiftKey ? Math.max(1, clip.lengthBars + delta) : clip.lengthBars,
                    });
                }
            }}
            onPointerDown={begin}
            onPointerMove={e => {
                const start = drag.current;
                if (!start || start.pointerId !== e.pointerId) return;
                const dy = e.clientY - start.y;
                const dx = Math.round((e.clientX - start.x) / barWidth);
                if (dx || Math.abs(dy) > 3) setOffset({ dx, dy, resize: start.resize });
            }}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={() => { drag.current = null; setOffset(null); }}
        >
            <div className="playlist-clip-caption">
                <span className="truncate">{clip.name}</span>
                {clip.phaseInverted && <span title="Inverted phase">Ø</span>}
                {clip.muted && <span>Muted</span>}
                <button
                    type="button"
                    className="playlist-clip-options"
                    aria-label={`Actions for ${clip.name}`}
                    onClick={e => {
                        e.stopPropagation();
                        onSelect();
                        const r = e.currentTarget.getBoundingClientRect();
                        onMenu(r.left, r.bottom);
                    }}
                >
                    <MoreHorizontal size={13} />
                </button>
            </div>
            <ArrangementClipPreview
                pattern={clip.pattern}
                startBar={clip.startBar}
                bars={previewBars}
                barWidth={barWidth}
                laneType={lane.type}
                waveformPeaks={clip.waveformPeaks}
                audioAssetId={clip.audioAssetId}
                gain={clip.gain}
            />
            <span className="playlist-handle" title="Drag to resize clip" />
        </div>
    );
}

export interface ArrangementViewProps {
    arrangement: ArrangementState;
    onUpdate: (arrangement: ArrangementState, command?: ArrangementCommand) => void;
    onBuildCode: (arrangement: ArrangementState) => string;
    sessionState?: SonicSessionState | null;
    projectName?: string;
    isAudioReady?: boolean;
    active?: boolean;
    trackTransportWhileHidden?: boolean;
    mixerOpen?: boolean;
    shellTransport?: boolean;
    /** Optional staged AI arrangement shown as live preview when user clicks Preview changes. */
    previewArrangement?: ArrangementState | null;
    previewHighlightClipIds?: ReadonlyArray<string>;
    /** True while staged AI proposal audio preview is actively auditioning. */
    previewAudioPlaying?: boolean;
    /** Optional custom console mixer node (used by Phase A5 ArrangementConsoleMixer). */
    renderMixer?: (active: boolean) => React.ReactNode;
    onRequestPlay?: () => void;
    onPositionChange?: (bar: number) => void;
    onSessionSync?: () => void;
    onExportProject?: () => void;
    onExportStrudel?: () => void;
    onBounceWav?: () => void;
    onImportProject?: (file: File) => void;
    getCycleOrigin?: () => number;
}

export function ArrangementLaneMixer({ arrangement, onUpdate }: Pick<ArrangementViewProps, 'arrangement' | 'onUpdate'>) {
    const lanes = flattenLanes(arrangement);
    const changeVolume = (laneId: string, volume: number) => {
        const result = dispatchArrangementCommand(arrangement, { type: 'edit_lane', laneId, volume });
        if (result.ok && result.changed) {
            onUpdate(result.arrangement);
        }
    };
    return (
        <section className="playlist-mixer" aria-label="Arrangement lane mixer">
            <div className="playlist-mix-heading"><SlidersHorizontal size={16} /><strong>Playlist Mixer · SONG</strong></div>
            <div className="playlist-strips">{lanes.map(lane => (
                <div className="playlist-strip" key={lane.id} style={colorStyle(lane.color, lane.type)}>
                    <span className="playlist-strip-name">{lane.name}</span>
                    <input
                        type="range"
                        aria-label={`${lane.name} volume`}
                        min={0}
                        max={100}
                        step={1}
                        value={Math.round(lane.volume * 100)}
                        onChange={e => changeVolume(lane.id, Number(e.target.value) / 100)}
                    />
                    <output>{lane.volume > 0 ? `${(20 * Math.log10(lane.volume)).toFixed(1)} dB` : '−∞ dB'}</output>
                    {lane.fx?.filter && <span className="playlist-strip-filter" data-filter={lane.fx.filter.type} title={`${lane.fx.filter.type === 'lpf' ? 'Low-pass' : lane.fx.filter.type === 'hpf' ? 'High-pass' : 'Band-pass'} ${Math.round(lane.fx.filter.cutoff)} Hz`}>{lane.fx.filter.type.toUpperCase()} {Math.round(lane.fx.filter.cutoff)} Hz</span>}
                </div>
            ))}</div>
        </section>
    );
}

function ToolbarMenu({ label, alignEnd = false, children, onClose }: {
    label: string; alignEnd?: boolean; children: React.ReactNode; onClose: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const menu = ref.current;
        const trigger = menu?.previousElementSibling;
        if (!menu || !(trigger instanceof HTMLButtonElement)) return;
        menu.showPopover?.();
        const position = () => {
            const anchor = trigger.getBoundingClientRect();
            const width = menu.offsetWidth;
            const height = menu.offsetHeight;
            const left = alignEnd ? anchor.right - width : anchor.left;
            const below = anchor.bottom + 4;
            const top = below + height > window.innerHeight && anchor.top > height ? anchor.top - height - 4 : below;
            menu.style.left = `${Math.max(4, Math.min(left, window.innerWidth - width - 4))}px`;
            menu.style.top = `${Math.max(4, Math.min(top, window.innerHeight - height - 4))}px`;
        };
        position();
        menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
        const observer = new ResizeObserver(position);
        const toolbar = trigger.closest('.playlist-tools');
        if (toolbar) observer.observe(toolbar);
        window.addEventListener('resize', position);
        window.addEventListener('scroll', position, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', position);
            window.removeEventListener('scroll', position, true);
            if (menu.contains(document.activeElement)) trigger.focus({ preventScroll: true });
        };
    }, [alignEnd]);

    return <div ref={ref} popover="manual" className={`playlist-small-menu${alignEnd ? ' playlist-export-menu' : ''}`}
        role="menu" aria-label={label}
        onBlur={e => {
            if (e.relatedTarget && e.relatedTarget !== e.currentTarget.previousElementSibling && !e.currentTarget.contains(e.relatedTarget)) onClose();
        }}
        onKeyDown={e => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
            const index = items.indexOf(document.activeElement as HTMLElement);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
            items[next]?.focus();
        }}>{children}</div>;
}

export function ArrangementView({
    arrangement,
    onUpdate,
    onBuildCode,
    sessionState,
    projectName = 'Studio starter',
    isAudioReady = false,
    active = true,
    mixerOpen = true,
    shellTransport = false,
    trackTransportWhileHidden = false,
    previewArrangement = null,
    previewHighlightClipIds = [],
    previewAudioPlaying = false,
    renderMixer,
    onRequestPlay,
    onPositionChange,
    onSessionSync,
    onExportProject,
    onExportStrudel,
    onBounceWav,
    onImportProject,
    getCycleOrigin,
}: ArrangementViewProps) {
    const displayedArrangement = previewArrangement ?? arrangement;
    const isPreviewingAi = Boolean(previewArrangement);
    const previewClipSet = useMemo(() => new Set(previewHighlightClipIds), [previewHighlightClipIds]);
    const lanes = useMemo(() => flattenLanes(displayedArrangement), [displayedArrangement]);

    const [tool, setTool] = useState<EditTool>('select');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [laneId, setLaneId] = useState<string | null>(null);
    const [cursor, setCursor] = useState(0);
    const [clipboard, setClipboard] = useState<Clip | null>(null);
    const [feedback, setFeedback] = useState('');
    const [menu, setMenu] = useState<{ clip: Clip; x: number; y: number } | null>(null);
    const [inspectingClipId, setInspectingClipId] = useState<string | null>(null);
    const [laneMenu, setLaneMenu] = useState(false);
    const [loopMenu, setLoopMenu] = useState(false);
    const [exportMenu, setExportMenu] = useState(false);
    const [barWidth, setBarWidth] = useState(64);
    const [zoomFactor, setZoomFactor] = useState(1);
    const [baseBarWidth, setBaseBarWidth] = useState(64);
    const [clock, setClock] = useState(displayedArrangement.currentBar);
    const [rangeDrag, setRangeDrag] = useState<{ anchor: number; end: number } | null>(null);

    const viewport = useRef<HTMLDivElement>(null);
    const header = useRef<HTMLDivElement>(null);
    const guide = useRef<HTMLDivElement>(null);
    const ruler = useRef<HTMLDivElement>(null);
    const playPosition = useRef(displayedArrangement.currentBar);
    const popup = useRef<HTMLDivElement>(null);
    const addTrackRef = useRef<HTMLDivElement>(null);
    const loopMenuRef = useRef<HTMLDivElement>(null);
    const exportMenuRef = useRef<HTMLDivElement>(null);
    const callback = useRef(onPositionChange);
    const cycleOrigin = useRef(getCycleOrigin);
    const widthRef = useRef(barWidth);
    const pinchPointers = useRef<Map<number, { x: number; y: number }>>(new Map());
    const pinchOrigin = useRef<{ dist: number; zoom: number } | null>(null);
    const lanePressTimer = useRef<{ timer: number; x: number; y: number; pointerId: number } | null>(null);

    const selectedLane = lanes.find(lane => lane.clips.some(clip => clip.id === selectedId)) ?? lanes.find(lane => lane.id === laneId) ?? lanes[0];
    const selected = selectedLane?.clips.find(clip => clip.id === selectedId);
    // The toolbar can insert beside an existing clip. Drawing on the grid still uses the clicked bar.
    const insertBar = useMemo(() => selectedLane && Array.from({ length: displayedArrangement.totalBars }, (_, i) =>
        (cursor + i) % displayedArrangement.totalBars,
    ).find(bar => !selectedLane.clips.some(clip => clip.startBar <= bar && bar < clip.startBar + clip.lengthBars)),
    [cursor, displayedArrangement.totalBars, selectedLane]);
    const inspectingLane = lanes.find(l => l.clips.some(c => c.id === inspectingClipId)) ?? null;
    const inspectingClip = inspectingLane?.clips.find(c => c.id === inspectingClipId) ?? null;
    const timelineWidth = barWidth * displayedArrangement.totalBars;

    useLayoutEffect(() => {
        if (!active || !viewport.current || !header.current) return;
        const measure = () => {
            if (!viewport.current || !header.current) return;
            const available = viewport.current.clientWidth - header.current.getBoundingClientRect().width;
            if (available > 0) setBaseBarWidth(Math.max(44, Math.floor(available / Math.min(16, displayedArrangement.totalBars))));
        };
        const watcher = new ResizeObserver(measure);
        watcher.observe(viewport.current);
        measure();
        return () => watcher.disconnect();
    }, [active, displayedArrangement.totalBars]);

    useEffect(() => {
        setBarWidth(Math.max(36, Math.round(baseBarWidth * zoomFactor)));
    }, [baseBarWidth, zoomFactor]);

    useEffect(() => () => {
        if (lanePressTimer.current) window.clearTimeout(lanePressTimer.current.timer);
    }, []);

    useLayoutEffect(() => {
        callback.current = onPositionChange;
        cycleOrigin.current = getCycleOrigin;
        widthRef.current = barWidth;
        if (guide.current) guide.current.style.left = `${playPosition.current * barWidth}px`;
        ruler.current?.style.setProperty('--playhead-x', `${playPosition.current * barWidth}px`);
    }, [onPositionChange, barWidth, getCycleOrigin]);

    const { bpm, timeSignature, loopStart, loopEnd, loopEnabled, totalBars } = displayedArrangement;
    const isPlaying = arrangement.isPlaying || previewAudioPlaying;
    const currentBar = arrangement.currentBar;
    const shownLoopStart = rangeDrag ? Math.min(rangeDrag.anchor, rangeDrag.end) : loopStart;
    const shownLoopEnd = rangeDrag ? Math.max(rangeDrag.anchor, rangeDrag.end) + 1 : loopEnd;

    // Identify Drop section span for subtle warm ruler highlight matching the reference image
    const dropMarker = useMemo(
        () => displayedArrangement.markers.find(m => /drop|chorus/i.test(m.name)),
        [displayedArrangement.markers],
    );

    useEffect(() => {
        if (!active && !trackTransportWhileHidden) return;
        let frame = 0;
        let last = performance.now();
        let previousBeat = -1;
        let position = currentBar;
        const paint = () => {
            playPosition.current = position;
            if (active && guide.current) guide.current.style.left = `${position * widthRef.current}px`;
            if (active) ruler.current?.style.setProperty('--playhead-x', `${position * widthRef.current}px`);
            const beat = Math.floor(position * timeSignature.beats);
            if (beat !== previousBeat) {
                previousBeat = beat;
                callback.current?.(position);
                if (!shellTransport) setClock(position);
            }
        };
        paint();
        const tick = (now: number) => {
            position = cycleOrigin.current
                ? Math.max(0, getPlaylistSchedulerCycle() - cycleOrigin.current()) + (loopEnabled ? loopStart : 0)
                : position + ((now - last) / 1000) * bpm / 60 / timeSignature.beats;
            last = now;
            if (loopEnabled && loopEnd > loopStart && position >= loopEnd) position = loopStart + (position - loopStart) % (loopEnd - loopStart);
            else if (position >= totalBars) position %= totalBars;
            paint();
            frame = requestAnimationFrame(tick);
        };
        if (isPlaying) frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [active, trackTransportWhileHidden, isPlaying, currentBar, bpm, timeSignature.beats, loopStart, loopEnd, loopEnabled, totalBars, shellTransport]);

    const edit = useCallback((command: ArrangementCommand) => {
        const result = dispatchArrangementCommand(arrangement, command);
        setFeedback(result.ok ? '' : result.error.message);
        if (result.ok && result.changed) {
            onUpdate(result.arrangement, command);
        }
        return result.ok;
    }, [arrangement, onUpdate]);

    const play = useCallback(() => {
        if (onRequestPlay) return onRequestPlay();
        if (isAudioReady) onUpdate({ ...arrangement, isPlaying: !isPlaying, currentBar: isPlaying ? playPosition.current : currentBar });
    }, [arrangement, currentBar, isAudioReady, isPlaying, onRequestPlay, onUpdate]);

    const addClip = (lane: Lane, startBar: number) => {
        const isOccupied = (bar: number) =>
            lane.clips.some(clip => bar >= clip.startBar && bar < clip.startBar + clip.lengthBars);
        let targetBar = startBar;
        let shifted = false;
        if (isOccupied(targetBar)) {
            let candidate = -1;
            for (let b = startBar + 1; b < totalBars; b += 1) {
                if (!isOccupied(b)) { candidate = b; break; }
            }
            if (candidate < 0) {
                for (let b = 0; b < startBar; b += 1) {
                    if (!isOccupied(b)) { candidate = b; break; }
                }
            }
            if (candidate < 0) {
                setFeedback(`No free bars remain on ${lane.name}. Remove or resize a clip first.`);
                return;
            }
            targetBar = candidate;
            shifted = true;
        }
        const id = newId();
        const next = lane.clips.filter(clip => clip.startBar > targetBar).reduce((end, clip) => Math.min(end, clip.startBar), totalBars);
        if (edit({
            type: 'add_clip',
            laneId: lane.id,
            clipId: id,
            name: `${lane.name} ${lane.clips.length + 1}`,
            startBar: targetBar,
            lengthBars: Math.max(1, Math.min(4, next - targetBar)),
        })) {
            setLaneId(lane.id);
            setSelectedId(id);
            setCursor(targetBar);
            if (shifted) {
                setFeedback(`Bar ${startBar + 1} was occupied on ${lane.name}; added clip at bar ${targetBar + 1}.`);
            }
        }
    };

    const splitClip = useCallback((clip: Clip, splitBar?: number) => {
        const targetBar = splitBar ?? clip.startBar + Math.floor(clip.lengthBars / 2);
        if (targetBar <= clip.startBar || targetBar >= clip.startBar + clip.lengthBars) {
            setFeedback('Clip must be at least 2 bars long to split.');
            return;
        }
        const rightId = newId();
        if (edit({ type: 'split_clip', clipId: clip.id, splitBar: targetBar, rightClipId: rightId })) {
            setSelectedId(rightId);
            setFeedback(`Split ${clip.name} at bar ${targetBar + 1}.`);
        }
    }, [edit]);

    const toggleLaneAutomation = (lane: Lane) => {
        if (lane.automation?.enabled) {
            edit({ type: 'set_lane_automation', laneId: lane.id, automation: { ...lane.automation, enabled: false } });
            return;
        }
        const defaultParam = lane.type === 'fx' ? 'reverb' : lane.type === 'bass' ? 'filterCutoff' : 'volume';
        const existingPoints = lane.automation?.points;
        const automation: LaneAutomation = {
            parameter: lane.automation?.parameter ?? defaultParam,
            enabled: true,
            points: existingPoints && existingPoints.length >= 2
                ? existingPoints
                : [
                    { id: `auto-${lane.id}-0`, bar: 0, value: 0.45, curve: 'smooth' },
                    { id: `auto-${lane.id}-1`, bar: Math.round(totalBars * 0.5), value: 0.72, curve: 'smooth' },
                    { id: `auto-${lane.id}-2`, bar: totalBars, value: 0.52, curve: 'smooth' },
                ],
        };
        edit({ type: 'set_lane_automation', laneId: lane.id, automation });
    };

    const paste = useCallback((lane: Lane, startBar: number) => {
        if (!clipboard) return;
        const id = newId();
        const reply = dispatchArrangementCommand(arrangement, {
            type: 'add_clip',
            laneId: lane.id,
            clipId: id,
            name: `${clipboard.name.slice(0, 115)} copy`,
            startBar,
            lengthBars: clipboard.lengthBars,
        });
        if (!reply.ok) { setFeedback(reply.error.message); return; }
        onUpdate({
            ...reply.arrangement,
            groups: reply.arrangement.groups.map(group => ({
                ...group,
                lanes: group.lanes.map(item => item.id !== lane.id ? item : {
                    ...item,
                    clips: item.clips.map(clip => clip.id !== id ? clip : { ...clipboard, id, startBar, name: clip.name }),
                }),
            })),
        });
        setFeedback('');
        setLaneId(lane.id);
        setSelectedId(id);
    }, [clipboard, arrangement, onUpdate]);

    const action = (which: ClipAction, clip: Clip) => {
        setMenu(null);
        if (which === 'inspect') { setInspectingClipId(clip.id); return; }
        if (which === 'split') { splitClip(clip); return; }
        if (which === 'copy' || which === 'cut') setClipboard({ ...clip });
        if (which === 'delete' || which === 'cut') {
            if (edit({ type: 'delete_clip', clipId: clip.id })) setSelectedId(null);
        } else if (which === 'paste' && selectedLane) paste(selectedLane, clip.startBar + clip.lengthBars);
        else if (which === 'duplicate') {
            const id = newId();
            if (edit({ type: 'duplicate_clip', clipId: clip.id, newClipId: id })) {
                setSelectedId(id);
                setCursor(clip.startBar + clip.lengthBars);
            }
        }
        else if (which === 'mute') edit({ type: 'set_clip_mute', clipId: clip.id, muted: !clip.muted });
        else if (which === 'shorter' || which === 'longer') edit({ type: 'resize_clip', clipId: clip.id, lengthBars: Math.max(1, clip.lengthBars + (which === 'longer' ? 1 : -1)) });
        else if (which === 'fast' || which === 'slow') edit({ type: 'transform_clip_source', clipId: clip.id, operation: which === 'fast' ? 'double_time' : 'half_time' });
        else if (which === 'phase' || which === 'gain') {
            onUpdate({
                ...arrangement,
                groups: arrangement.groups.map(group => ({
                    ...group,
                    lanes: group.lanes.map(lane => ({
                        ...lane,
                        clips: lane.clips.map(item => item.id !== clip.id ? item : which === 'phase'
                            ? { ...item, phaseInverted: !item.phaseInverted }
                            : { ...item, gain: Math.min(1.5, (item.gain ?? 1) + 0.1) }),
                    })),
                })),
            });
        }
    };

    useEffect(() => {
        if (!active) return;
        const keys = (e: KeyboardEvent) => {
            if (e.defaultPrevented || (e.target as HTMLElement)?.closest('input,textarea,select,button,summary,a,[contenteditable],[role="slider"],[role="dialog"]')) return;
            if (e.code === 'Space' && !shellTransport) { e.preventDefault(); if (!e.repeat) play(); }
            if (!e.metaKey && !e.ctrlKey && !e.altKey) {
                const lower = e.key.toLowerCase();
                if (lower === 'v') setTool('select');
                if (lower === 'b') setTool('draw');
                if (lower === 'c') setTool('split');
            }
            if (selected && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') { e.preventDefault(); setClipboard({ ...selected }); }
            if (selectedLane && clipboard && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
                e.preventDefault();
                paste(selectedLane, selected ? selected.startBar + selected.lengthBars : cursor);
            }
            if (selected && (e.key === 'Delete' || e.key === 'Backspace')) {
                e.preventDefault();
                if (edit({ type: 'delete_clip', clipId: selected.id })) setSelectedId(null);
            }
        };
        window.addEventListener('keydown', keys);
        return () => window.removeEventListener('keydown', keys);
    }, [active, selected, selectedLane, clipboard, cursor, paste, edit, play, shellTransport]);

    useEffect(() => {
        if (!menu && !laneMenu && !loopMenu && !exportMenu) return;
        const close = (e: globalThis.PointerEvent) => {
            if (!popup.current?.contains(e.target as Node)) setMenu(null);
            if (!addTrackRef.current?.contains(e.target as Node)) setLaneMenu(false);
            if (!loopMenuRef.current?.contains(e.target as Node)) setLoopMenu(false);
            if (!exportMenuRef.current?.contains(e.target as Node)) setExportMenu(false);
        };
        const esc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setMenu(null);
                setLaneMenu(false);
                setLoopMenu(false);
                setExportMenu(false);
            }
        };
        if (menu) popup.current?.querySelector('button')?.focus();
        window.addEventListener('pointerdown', close);
        window.addEventListener('keydown', esc);
        return () => {
            window.removeEventListener('pointerdown', close);
            window.removeEventListener('keydown', esc);
        };
    }, [menu, laneMenu, loopMenu, exportMenu]);

    const addMarker = () => edit({
        type: 'add_marker',
        markerId: newId(),
        name: `Section ${arrangement.markers.length + 1}`,
        bar: Math.min(totalBars - 1, Math.floor(playPosition.current)),
        color: '#e6a652',
    });

    const choose = (lane: Lane, clip: Clip) => { setLaneId(lane.id); setSelectedId(clip.id); setCursor(clip.startBar); };
    const menuItems: Array<[ClipAction, string, typeof Copy]> = [
        ['inspect', 'Edit pattern / audio…', Pencil],
        ['split', 'Split clip at midpoint', Scissors],
        ['copy', 'Copy', Copy],
        ['cut', 'Cut', Scissors],
        ['paste', 'Paste after clip', Clipboard],
        ['duplicate', 'Duplicate', Plus],
        ['mute', menu?.clip.muted ? 'Unmute clip' : 'Mute clip', AudioLines],
        ['shorter', 'Shorten by one bar', Scissors],
        ['longer', 'Extend by one bar', Plus],
        ['slow', 'Half time', Repeat2],
        ['fast', 'Double time', Repeat2],
        ['phase', 'Invert phase', Waves],
        ['gain', 'Increase clip gain', SlidersHorizontal],
        ['delete', 'Delete clip', Trash2],
    ];

    return (
        <section
            className="studio-playlist"
            aria-label="Playlist"
            data-arrange-tool={tool}
            data-ai-preview={isPreviewingAi ? 'true' : undefined}
            style={{ '--playlist-bar': `${barWidth}px` } as CSSProperties}
        >
            <div className="playlist-tools">
                <div className="playlist-heading">
                    <Layers size={18} className="playlist-heading-icon" aria-hidden="true" />
                    <h2>Arrangement</h2>
                    <span className="playlist-meta">
                        {projectName} · {lanes.length} tracks · {totalBars} bars · {displayedArrangement.scale}
                    </span>
                </div>

                <div className="playlist-tool-cluster">
                    <div className="playlist-loop-wrap" ref={loopMenuRef}>
                        <button
                            type="button"
                            className="playlist-loop-btn"
                            title={`Loop bars ${loopStart + 1}–${loopEnd}`}
                            aria-label="Loop"
                            aria-pressed={loopEnabled}
                            onClick={() => edit({ type: 'set_loop', enabled: !loopEnabled, startBar: loopStart, endBar: loopEnd })}
                        >
                            <Repeat2 />
                            <span>Loop {loopStart + 1}–{loopEnd}</span>
                        </button>
                        <button
                            type="button"
                            className="playlist-loop-caret"
                            aria-label="Loop range presets"
                            aria-haspopup="menu"
                            aria-expanded={loopMenu}
                            onClick={() => setLoopMenu(v => !v)}
                        >
                            <ChevronDown size={12} />
                        </button>
                        {loopMenu && (
                            <ToolbarMenu label="Loop range presets" onClose={() => setLoopMenu(false)}>
                                {([
                                    ['Loop 1–4', 0, Math.min(4, totalBars)],
                                    ['Loop 1–8', 0, Math.min(8, totalBars)],
                                    ['Loop 9–16', Math.min(8, totalBars - 1), Math.min(16, totalBars)],
                                    [`Full 1–${totalBars}`, 0, totalBars],
                                ] as const).map(([label, start, end]) => (
                                    <button
                                        key={label}
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                            edit({ type: 'set_loop', startBar: start, endBar: Math.max(start + 1, end), enabled: true });
                                            setLoopMenu(false);
                                        }}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </ToolbarMenu>
                        )}
                    </div>

                    <button
                        type="button"
                        aria-label="Add clip"
                        title={insertBar === undefined ? 'No free bar on this track' : `Add clip at bar ${insertBar + 1}`}
                        disabled={!selectedLane}
                        onClick={() => selectedLane && addClip(selectedLane, cursor)}
                    >
                        <Plus /><span>Clip</span>
                    </button>

                    <div className="playlist-add-track" ref={addTrackRef}>
                        <button
                            type="button"
                            aria-label="Add track"
                            aria-haspopup="menu"
                            aria-expanded={laneMenu}
                            onClick={() => setLaneMenu(!laneMenu)}
                        >
                            <Plus /><span>Track</span>
                        </button>
                        {laneMenu && (
                            <ToolbarMenu label="Track type" onClose={() => setLaneMenu(false)}>
                                {ARRANGEMENT_LANE_CHOICES.map(choice => (
                                    <button
                                        type="button"
                                        key={choice.type}
                                        role="menuitem"
                                        onClick={() => {
                                            const id = newId();
                                            if (edit({ type: 'add_lane', laneId: id, laneType: choice.type, name: choice.name })) {
                                                setLaneId(id);
                                                setSelectedId(null);
                                            }
                                            setLaneMenu(false);
                                        }}
                                    >
                                        {choice.name}
                                    </button>
                                ))}
                            </ToolbarMenu>
                        )}
                    </div>

                    <button type="button" aria-label="Add marker at playhead" title="Add marker at playhead" onClick={addMarker}>
                        <Flag /><span>Marker</span>
                    </button>

                    <span className="playlist-tool-divider" />

                    <div className="playlist-edit-tools" role="group" aria-label="Timeline edit tools">
                        <button
                            type="button"
                            aria-label="Select tool"
                            title="Select & move clips (V)"
                            aria-pressed={tool === 'select'}
                            onClick={() => setTool('select')}
                        >
                            <MousePointer2 size={14} />
                        </button>
                        <button
                            type="button"
                            aria-label="Draw tool"
                            title="Draw clips & automation nodes (B)"
                            aria-pressed={tool === 'draw'}
                            onClick={() => setTool('draw')}
                        >
                            <Pencil size={14} />
                        </button>
                        <button
                            type="button"
                            aria-label="Split tool"
                            title="Split clip at bar (C)"
                            aria-pressed={tool === 'split'}
                            onClick={() => setTool('split')}
                        >
                            <Scissors size={14} />
                        </button>
                    </div>

                    <div className="playlist-zoom-group" role="group" aria-label="Timeline zoom">
                        <button
                            type="button"
                            aria-label="Zoom out timeline"
                            title="Zoom out timeline"
                            disabled={zoomFactor <= 0.65}
                            onClick={() => setZoomFactor(z => Math.max(0.6, Math.round((z - 0.2) * 100) / 100))}
                        >
                            <ZoomOut size={13} />
                        </button>
                        <input
                            type="range"
                            className="playlist-zoom-slider"
                            aria-label="Timeline zoom level"
                            min={0.6}
                            max={2.4}
                            step={0.05}
                            value={zoomFactor}
                            onChange={(e) => setZoomFactor(Number(e.target.value))}
                        />
                        <button
                            type="button"
                            aria-label="Zoom in timeline"
                            title="Zoom in timeline"
                            disabled={zoomFactor >= 2.35}
                            onClick={() => setZoomFactor(z => Math.min(2.4, Math.round((z + 0.2) * 100) / 100))}
                        >
                            <ZoomIn size={13} />
                        </button>
                    </div>
                </div>

                <div className="playlist-tool-end">
                    {sessionState && sessionState.bpm !== arrangement.bpm && (
                        <span
                            className="playlist-bpm-drift"
                            role="status"
                            aria-label={`Session plays at ${sessionState.bpm} BPM, playlist at ${arrangement.bpm} BPM`}
                            title="The session clock and the playlist clock differ. Sync the session or match the tempo."
                        >
                            PAT {sessionState.bpm} · SONG {arrangement.bpm} BPM
                        </span>
                    )}
                    <button
                        type="button"
                        disabled={!hasSessionPatterns(sessionState)}
                        aria-label="Sync session to Playlist"
                        title="Sync session to Playlist"
                        onClick={() => {
                            const next = createArrangementFromSession(sessionState ?? null, arrangement, 'explicit-sync');
                            if (next === arrangement) return;
                            onUpdate(next);
                            onSessionSync?.();
                            setSelectedId(null);
                            setCursor(0);
                        }}
                    >
                        <Repeat2 /><span>Sync</span>
                    </button>
                    <button
                        type="button"
                        title="Copy arrangement as Strudel code"
                        onClick={async () => {
                            try {
                                await navigator.clipboard.writeText(onBuildCode(displayedArrangement));
                                setFeedback('Arrangement code copied.');
                            } catch {
                                setFeedback('Clipboard access is unavailable. Allow clipboard access to copy the arrangement.');
                            }
                        }}
                    >
                        <Braces /><span>Code</span>
                    </button>
                    {(onExportProject || onExportStrudel || onBounceWav || onImportProject) && (
                        <div className="playlist-add-track" ref={exportMenuRef}>
                            <button
                                type="button"
                                aria-label="Export or import project"
                                aria-haspopup="menu"
                                aria-expanded={exportMenu}
                                onClick={() => setExportMenu(v => !v)}
                            >
                                <Download size={13} /><span>Export</span>
                            </button>
                            {exportMenu && (
                                <ToolbarMenu label="Project export options" alignEnd onClose={() => setExportMenu(false)}>
                                    {onBounceWav && (
                                        <button type="button" role="menuitem" onClick={() => { setExportMenu(false); onBounceWav(); }}>
                                            Bounce Stereo WAV (.wav)
                                        </button>
                                    )}
                                    {onExportProject && (
                                        <button type="button" role="menuitem" onClick={() => { setExportMenu(false); onExportProject(); }}>
                                            Export Project (.json)
                                        </button>
                                    )}
                                    {onExportStrudel && (
                                        <button type="button" role="menuitem" onClick={() => { setExportMenu(false); onExportStrudel(); }}>
                                            Export Strudel Score (.js)
                                        </button>
                                    )}
                                    {onImportProject && (
                                        <label className="playlist-menu-file" role="menuitem" tabIndex={0}
                                            onKeyDown={e => {
                                                if (e.key !== 'Enter' && e.key !== ' ') return;
                                                e.preventDefault();
                                                e.currentTarget.querySelector('input')?.click();
                                            }}>
                                            <span>Import Project (.json)</span>
                                            <input
                                                type="file"
                                                accept="application/json,.json"
                                                hidden
                                                onChange={(e) => {
                                                    const file = e.target.files?.[0];
                                                    if (file) {
                                                        setExportMenu(false);
                                                        onImportProject(file);
                                                    }
                                                }}
                                            />
                                        </label>
                                    )}
                                </ToolbarMenu>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {!shellTransport && (
                <div className="playlist-local-transport">
                    <div>
                        <button type="button" title="Play" disabled={!isAudioReady && !onRequestPlay} onClick={play}>
                            {isPlaying ? <Pause /> : <Play />}
                        </button>
                        <button type="button" title="Stop" onClick={() => onUpdate({ ...arrangement, isPlaying: false, currentBar: 0 })}>
                            <Square />
                        </button>
                    </div>
                    <output>{formatBarTime(clock, bpm, timeSignature.beats)}</output>
                    <input
                        type="number"
                        min={40}
                        max={240}
                        value={bpm}
                        aria-label="Arrangement tempo in beats per minute"
                        onChange={e => {
                            const value = e.currentTarget.valueAsNumber;
                            if (value >= 40 && value <= 240) onUpdate({ ...arrangement, bpm: value });
                        }}
                    />
                </div>
            )}

            <div
                className="playlist-scroll"
                ref={viewport}
                onPointerDown={e => {
                    if (e.pointerType !== 'touch') return;
                    pinchPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                    if (pinchPointers.current.size === 2) {
                        const [a, b] = Array.from(pinchPointers.current.values());
                        pinchOrigin.current = { dist: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)), zoom: zoomFactor };
                    }
                }}
                onPointerMove={e => {
                    if (e.pointerType !== 'touch' || !pinchPointers.current.has(e.pointerId)) return;
                    pinchPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                    if (pinchPointers.current.size === 2 && pinchOrigin.current) {
                        const [a, b] = Array.from(pinchPointers.current.values());
                        const dist = Math.hypot(a.x - b.x, a.y - b.y);
                        const ratio = dist / pinchOrigin.current.dist;
                        setZoomFactor(Math.max(0.6, Math.min(2.4, Math.round(pinchOrigin.current.zoom * ratio * 100) / 100)));
                    }
                }}
                onPointerUp={e => {
                    pinchPointers.current.delete(e.pointerId);
                    if (pinchPointers.current.size < 2) pinchOrigin.current = null;
                }}
                onPointerCancel={e => {
                    pinchPointers.current.delete(e.pointerId);
                    if (pinchPointers.current.size < 2) pinchOrigin.current = null;
                }}
            >
                <div className="playlist-sheet" style={{ width: `calc(var(--playlist-head-width) + ${timelineWidth}px)` }}>
                    <div className="playlist-rulers">
                        <div className="playlist-ruler-head" ref={header}>
                            <span><Flag size={11} /> Markers</span>
                            <span>Tracks</span>
                        </div>
                        <div className="playlist-ruler-right" style={{ width: timelineWidth }}>
                            <div className="playlist-markers">
                                {displayedArrangement.markers.map((marker, index) => (
                                    <span
                                        key={marker.id}
                                        className="playlist-marker"
                                        style={{
                                            ...colorStyle(marker.color ?? '#e6a652'),
                                            left: marker.bar * barWidth,
                                            width: Math.max(0, ((displayedArrangement.markers[index + 1]?.bar ?? totalBars) - marker.bar) * barWidth),
                                        }}
                                        title={`${marker.name} (bar ${marker.bar + 1})`}
                                    >
                                        <i />
                                        <span>{marker.name}</span>
                                    </span>
                                ))}
                            </div>
                            <div
                                className="playlist-ruler"
                                ref={ruler}
                                tabIndex={0}
                                role="group"
                                aria-label="Bar ruler and loop range"
                                title="Drag to set a loop. Use arrows to move the loop and Shift + arrow to change its end."
                                onPointerDown={e => {
                                    if (e.button !== 0) return;
                                    const bar = barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars);
                                    e.currentTarget.setPointerCapture(e.pointerId);
                                    setRangeDrag({ anchor: bar, end: bar });
                                }}
                                onPointerMove={e => {
                                    if (!rangeDrag) return;
                                    const bar = barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars);
                                    if (bar !== rangeDrag.end) setRangeDrag({ ...rangeDrag, end: bar });
                                }}
                                onPointerUp={e => {
                                    if (!rangeDrag) return;
                                    const bar = barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars);
                                    const startBar = Math.min(rangeDrag.anchor, bar);
                                    const endBar = Math.max(rangeDrag.anchor, bar) + 1;
                                    setRangeDrag(null);
                                    setCursor(bar);
                                    setSelectedId(null);
                                    if (startBar + 1 !== endBar || e.shiftKey) edit({ type: 'set_loop', startBar, endBar, enabled: true });
                                }}
                                onLostPointerCapture={() => setRangeDrag(null)}
                                onPointerCancel={() => setRangeDrag(null)}
                                onKeyDown={e => {
                                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                                    e.preventDefault();
                                    const delta = e.key === 'ArrowRight' ? 1 : -1;
                                    const startBar = e.shiftKey ? loopStart : Math.min(totalBars - (loopEnd - loopStart), Math.max(0, loopStart + delta));
                                    const endBar = e.shiftKey ? Math.min(totalBars, Math.max(startBar + 1, loopEnd + delta)) : startBar + loopEnd - loopStart;
                                    edit({ type: 'set_loop', startBar, endBar, enabled: true });
                                }}
                            >
                                {(loopEnabled || rangeDrag) && (
                                    <div
                                        className="playlist-loop-band"
                                        style={{ left: shownLoopStart * barWidth, width: (shownLoopEnd - shownLoopStart) * barWidth }}
                                        aria-hidden="true"
                                    />
                                )}
                                {dropMarker && (
                                    <div
                                        className="playlist-drop-band"
                                        style={{ left: dropMarker.bar * barWidth, width: Math.max(1, totalBars - dropMarker.bar) * barWidth }}
                                        aria-hidden="true"
                                    />
                                )}
                                {Array.from({ length: totalBars }, (_, bar) => (
                                    <span key={bar} className={bar % 4 === 0 ? 'is-major' : ''} style={{ width: barWidth }}>{bar + 1}</span>
                                ))}
                                {(loopEnabled || rangeDrag) && (
                                    <div
                                        className="playlist-loop-line"
                                        role="img"
                                        aria-label={`Loop bars ${shownLoopStart + 1}–${shownLoopEnd}`}
                                        style={{ left: shownLoopStart * barWidth, width: (shownLoopEnd - shownLoopStart) * barWidth }}
                                    />
                                )}
                            </div>
                        </div>
                    </div>

                    {lanes.map((lane, index) => {
                        const Icon = icons[lane.type] ?? Music2;
                        const isSend = isAutomationSend(lane);
                        const hasAutomation = Boolean(lane.automation?.enabled && lane.automation.points.length >= 2);
                        return (
                            <div
                                className={`playlist-row${lane.muted ? ' is-muted-lane' : ''}${hasAutomation && lane.clips.length === 0 ? ' is-automation-only' : ''}`}
                                data-lane-row={lane.id}
                                key={lane.id}
                            >
                                <div className="playlist-track-head" style={colorStyle(lane.color, lane.type)} data-active={selectedLane?.id === lane.id}>
                                    <button
                                        className="playlist-track-label"
                                        type="button"
                                        onClick={() => { setLaneId(lane.id); setSelectedId(null); }}
                                    >
                                        <span className="playlist-track-index">{String(index + 1).padStart(2, '0')}</span>
                                        <span className="playlist-track-name">
                                            <Icon size={13} />
                                            <strong className="truncate">{lane.name}</strong>
                                        </span>
                                    </button>
                                    {!isSend && <LaneMiniMeter lane={lane} laneIndex={index} active={active && isPlaying && isAudioReady} />}
                                    <div className="playlist-track-switches">
                                        <button
                                            type="button"
                                            className="playlist-auto-btn"
                                            aria-pressed={hasAutomation}
                                            aria-label={`Toggle automation curve for ${lane.name}`}
                                            title="Toggle automation curve"
                                            onClick={() => toggleLaneAutomation(lane)}
                                        >
                                            <Activity size={11} />
                                        </button>
                                        <button
                                            type="button"
                                            aria-pressed={lane.muted}
                                            aria-label={`Mute ${lane.name}`}
                                            onClick={() => edit({ type: 'edit_lane', laneId: lane.id, muted: !lane.muted })}
                                        >
                                            M
                                        </button>
                                        {!isSend && <button
                                            type="button"
                                            aria-pressed={lane.solo}
                                            aria-label={`Solo ${lane.name}`}
                                            onClick={() => edit({ type: 'edit_lane', laneId: lane.id, solo: !lane.solo })}
                                        >
                                            S
                                        </button>}
                                    </div>
                                </div>
                                <div
                                    className="lane-track-area playlist-lane"
                                    data-lane-id={lane.id}
                                    onPointerDown={e => {
                                        if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('.playlist-clip, .playlist-automation-overlay')) return;
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const bar = barAt(e.clientX, rect.left, barWidth, totalBars);
                                        if (lanePressTimer.current) window.clearTimeout(lanePressTimer.current.timer);
                                        const timer = window.setTimeout(() => {
                                            lanePressTimer.current = null;
                                            addClip(lane, bar);
                                        }, 420);
                                        lanePressTimer.current = { timer, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
                                    }}
                                    onPointerMove={e => {
                                        const pending = lanePressTimer.current;
                                        if (!pending || pending.pointerId !== e.pointerId) return;
                                        if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > 8) {
                                            window.clearTimeout(pending.timer);
                                            lanePressTimer.current = null;
                                        }
                                    }}
                                    onPointerUp={e => {
                                        const pending = lanePressTimer.current;
                                        if (pending && pending.pointerId === e.pointerId) {
                                            window.clearTimeout(pending.timer);
                                            lanePressTimer.current = null;
                                        }
                                    }}
                                    onPointerCancel={() => {
                                        if (lanePressTimer.current) {
                                            window.clearTimeout(lanePressTimer.current.timer);
                                            lanePressTimer.current = null;
                                        }
                                    }}
                                    onClick={e => {
                                        const bar = barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars);
                                        setLaneId(lane.id);
                                        setSelectedId(null);
                                        setCursor(bar);
                                        if (tool === 'draw' && !hasAutomation) {
                                            addClip(lane, bar);
                                        }
                                    }}
                                    onDoubleClick={e => {
                                        if (hasAutomation && lane.clips.length === 0) return;
                                        addClip(lane, barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars));
                                    }}
                                >
                                    {lane.id === selectedLane?.id && !selected && (
                                        <div className="playlist-edit-cursor" style={{ left: cursor * barWidth, width: barWidth }} />
                                    )}
                                    {lane.clips.map(clip => (
                                        <ClipBlock
                                            key={clip.id}
                                            clip={clip}
                                            lane={lane}
                                            barWidth={barWidth}
                                            selected={selectedId === clip.id}
                                            tool={tool}
                                            isPreviewHighlighted={isPreviewingAi && previewClipSet.has(clip.id)}
                                            onSelect={() => choose(lane, clip)}
                                            onInspect={() => setInspectingClipId(clip.id)}
                                            onSplitAt={(splitBar) => splitClip(clip, splitBar)}
                                            onMenu={(x, y) => setMenu({ clip, x, y })}
                                            onPlacement={g => {
                                                const accepted = g.lengthBars !== clip.lengthBars
                                                    ? edit({ type: 'resize_clip', clipId: clip.id, lengthBars: g.lengthBars })
                                                    : edit({ type: 'move_clip', clipId: clip.id, startBar: g.startBar, laneId: g.laneId });
                                                if (accepted) { setLaneId(g.laneId); setCursor(g.startBar); }
                                            }}
                                        />
                                    ))}
                                    {hasAutomation && lane.automation && (
                                        <ArrangementAutomationLane
                                            laneName={lane.name}
                                            automation={lane.automation}
                                            totalBars={totalBars}
                                            barWidth={barWidth}
                                            drawMode={tool === 'draw'}
                                            onChange={(nextAuto) => edit({ type: 'set_lane_automation', laneId: lane.id, automation: nextAuto })}
                                        />
                                    )}
                                </div>
                            </div>
                        );
                    })}

                    <div className="playlist-tail" aria-hidden="true">
                        <div className="playlist-tail-head" />
                        <div className="playlist-tail-grid" />
                    </div>
                    <div className="playlist-guide-area" aria-hidden="true">
                        <div ref={guide} className="playhead playlist-playhead" style={{ left: 0 }} />
                    </div>
                </div>
            </div>

            {mixerOpen && (
                renderMixer
                    ? renderMixer(active && isPlaying && isAudioReady)
                    : <ArrangementLaneMixer arrangement={displayedArrangement} onUpdate={onUpdate} />
            )}

            <div className="playlist-status" role="status">
                <span>
                    {isPreviewingAi && <em className="playlist-preview-pill" style={{ marginRight: 8, fontStyle: 'normal' }}>AI preview staged</em>}
                    {feedback || (selected
                        ? `${selected.name} · Bars ${selected.startBar + 1}–${selected.startBar + selected.lengthBars}`
                        : `${lanes.length} tracks · ${totalBars} bars · ${tool === 'split' ? 'Split mode: click clip to slice' : tool === 'draw' ? 'Draw mode: click lane or curve' : 'Select mode'}`)}
                </span>
                <span>{selected ? 'Double-click to inspect · ← → move · Shift + arrow resize' : 'V Select · B Draw · C Split · Double-click lane to add clip'}</span>
                {selected && (
                    <button
                        className="playlist-touch-actions"
                        type="button"
                        aria-label={`Actions for ${selected.name}`}
                        onClick={e => {
                            const b = e.currentTarget.getBoundingClientRect();
                            setMenu({ clip: selected, x: b.left, y: b.top });
                        }}
                    >
                        <MoreHorizontal size={16} />Clip actions
                    </button>
                )}
            </div>

            {menu && (
                <div
                    ref={popup}
                    role="dialog"
                    aria-label={`Actions for ${menu.clip.name}`}
                    className="playlist-clip-menu"
                    style={{
                        left: Math.max(4, Math.min(menu.x, window.innerWidth - 196)),
                        top: Math.max(4, Math.min(menu.y, window.innerHeight - Math.min(window.innerHeight * 0.8, window.innerWidth <= 650 ? 600 : 410) - 6)),
                    }}
                >
                    <strong>{menu.clip.name}</strong>
                    {menuItems.map(([key, name, Icon]) => (
                        <button
                            type="button"
                            key={key}
                            disabled={key === 'paste' && !clipboard}
                            onClick={() => action(key, menu.clip)}
                        >
                            <Icon size={13} />{name}
                        </button>
                    ))}
                </div>
            )}

            {inspectingClip && inspectingLane && (
                <ArrangementClipInspectorPopover
                    clip={inspectingClip}
                    lane={inspectingLane}
                    onClose={() => setInspectingClipId(null)}
                    onApply={({ name, source, gain, audioAssetId, waveformPeaks }) => {
                        const res = dispatchArrangementCommand(arrangement, {
                            type: 'update_clip_source',
                            clipId: inspectingClip.id,
                            source,
                            name,
                            gain,
                        });
                        if (!res.ok) {
                            setFeedback(res.error.message);
                            return;
                        }
                        if (audioAssetId !== inspectingClip.audioAssetId || waveformPeaks !== inspectingClip.waveformPeaks) {
                            onUpdate({
                                ...res.arrangement,
                                groups: res.arrangement.groups.map(g => ({
                                    ...g,
                                    lanes: g.lanes.map(l => l.id !== inspectingLane.id ? l : {
                                        ...l,
                                        clips: l.clips.map(c => c.id !== inspectingClip.id ? c : { ...c, audioAssetId, waveformPeaks }),
                                    }),
                                })),
                            });
                        } else if (res.changed) {
                            onUpdate(res.arrangement);
                        }
                        setFeedback(`Updated clip "${name}".`);
                    }}
                />
            )}
        </section>
    );
}

export default ArrangementView;

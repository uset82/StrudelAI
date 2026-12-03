'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { AudioLines, Braces, Clipboard, Copy, Drum, Flag, Guitar, ListMusic, Mic, MoreHorizontal, Music2, Pause, Play, Plus, Repeat2, Scissors, SlidersHorizontal, Square, Trash2, Waves, ZoomIn, ZoomOut } from 'lucide-react';
import type { ArrangementState, Clip, Lane, SonicSessionState } from '@/types/sonic';
import { ARRANGEMENT_TRACK_COLORS, createArrangementFromSession, createDefaultArrangement, flattenLanes, formatBarTime, hasSessionPatterns } from '@/lib/arrangement/sessionSync';
import { dispatchArrangementCommand, type ArrangementCommand } from '@/lib/arrangement/commands';
import { getPlaylistSchedulerCycle } from '@/lib/strudel/engine';
import { ArrangementClipPreview } from './ArrangementClipPreview';
import './playlist.css';

export { createDefaultArrangement, createArrangementFromSession, hasSessionPatterns };

const icons = { drums: Drum, bass: Guitar, melody: Music2, fx: Waves, voice: Mic, synth: AudioLines, audio: Waves };
export const ARRANGEMENT_LANE_CHOICES: ReadonlyArray<{ type: Lane['type']; name: string }> = [
    { type: 'drums', name: 'Drums' }, { type: 'bass', name: 'Bass' }, { type: 'melody', name: 'Melody' },
    { type: 'voice', name: 'Vocals' }, { type: 'fx', name: 'FX' }, { type: 'synth', name: 'Synth' }, { type: 'audio', name: 'Audio' },
];
const newId = () => crypto.randomUUID();
function colorStyle(color: string, role?: Lane['type']) {
    const normal = role && role !== 'synth' && role !== 'audio' && ARRANGEMENT_TRACK_COLORS[role];
    return { '--track-color': normal === color.toLowerCase() ? `var(--track-${role}, ${color})` : color } as CSSProperties;
}
const barAt = (clientX: number, left: number, width: number, total: number) => Math.min(total - 1, Math.max(0, Math.floor((clientX - left) / width)));

type Geometry = { startBar: number; lengthBars: number; laneId: string };
type ClipAction = 'copy' | 'cut' | 'paste' | 'duplicate' | 'delete' | 'mute' | 'slow' | 'fast' | 'phase' | 'gain' | 'shorter' | 'longer';
interface BlockProps {
    clip: Clip; lane: Lane; barWidth: number; selected: boolean;
    onSelect: () => void;
    onMenu: (x: number, y: number) => void;
    onPlacement: (geometry: Geometry) => void;
}
function ClipBlock({ clip, lane, barWidth, selected, onSelect, onMenu, onPlacement }: BlockProps) {
    const drag = useRef<{ x: number; y: number; resize: boolean; pointerId: number } | null>(null);
    const [offset, setOffset] = useState<{ dx: number; dy: number; resize: boolean } | null>(null);
    const handledDrag = useRef(false);
    const begin = (e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        handledDrag.current = false;
        e.stopPropagation();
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
        onPlacement({ startBar: start.resize ? clip.startBar : Math.max(0, clip.startBar + delta),
            lengthBars: start.resize ? Math.max(1, clip.lengthBars + delta) : clip.lengthBars, laneId });
    };
    const previewBars = Math.max(1, clip.lengthBars + (offset?.resize ? offset.dx : 0));
    return (
        <div className={`playlist-clip${selected ? ' is-selected' : ''}${clip.muted ? ' is-muted' : ''}${offset ? ' is-dragging' : ''}`}
            style={{ ...colorStyle(clip.color, lane.type), left: clip.startBar * barWidth,
                width: previewBars * barWidth,
                transform: offset && !offset.resize ? `translate(${offset.dx * barWidth}px, ${offset.dy}px)` : undefined }}
            data-clip-id={clip.id} role="button" tabIndex={0} aria-pressed={selected}
            aria-label={`${clip.name}, ${lane.name}, bars ${clip.startBar + 1}–${clip.startBar + clip.lengthBars}`}
            onFocus={onSelect} onClick={e => { e.stopPropagation(); if (!handledDrag.current) onSelect(); handledDrag.current = false; }}
            onDoubleClick={e => e.stopPropagation()}
            onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onSelect(); onMenu(e.clientX, e.clientY); }}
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
                    onPlacement({ laneId: lane.id, startBar: e.shiftKey ? clip.startBar : Math.max(0, clip.startBar + delta),
                        lengthBars: e.shiftKey ? Math.max(1, clip.lengthBars + delta) : clip.lengthBars });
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
            onPointerUp={end} onPointerCancel={end} onLostPointerCapture={() => { drag.current = null; setOffset(null); }}>
            <div className="playlist-clip-caption">
                <span className="truncate">{clip.name}</span>
                {clip.phaseInverted && <span title="Inverted phase">Ø</span>}
                {clip.muted && <span>Muted</span>}
                <button type="button" className="playlist-clip-options" aria-label={`Actions for ${clip.name}`}
                    onClick={e => { e.stopPropagation(); onSelect(); const r = e.currentTarget.getBoundingClientRect(); onMenu(r.left, r.bottom); }}>
                    <MoreHorizontal size={13} />
                </button>
            </div>
            <ArrangementClipPreview pattern={clip.pattern} startBar={clip.startBar} bars={previewBars} barWidth={barWidth} laneType={lane.type} />
            <span className="playlist-handle" title="Drag to resize clip" />
        </div>
    );
}

interface ArrangementViewProps {
    arrangement: ArrangementState;
    onUpdate: (arrangement: ArrangementState) => void;
    onBuildCode: (arrangement: ArrangementState) => string;
    sessionState?: SonicSessionState | null;
    isAudioReady?: boolean;
    active?: boolean;
    trackTransportWhileHidden?: boolean;
    mixerOpen?: boolean;
    shellTransport?: boolean;
    onRequestPlay?: () => void;
    onPositionChange?: (bar: number) => void;
    onSessionSync?: () => void;
    getCycleOrigin?: () => number;
}

export function ArrangementLaneMixer({ arrangement, onUpdate }: Pick<ArrangementViewProps, 'arrangement' | 'onUpdate'>) {
    const lanes = flattenLanes(arrangement);
    const changeVolume = (laneId: string, volume: number) => {
        const result = dispatchArrangementCommand(arrangement, { type: 'edit_lane', laneId, volume });
        if (result.ok && result.changed) onUpdate(result.arrangement);
    };
    return (
        <section className="playlist-mixer" aria-label="Arrangement lane mixer">
            <div className="playlist-mix-heading"><SlidersHorizontal size={16} /><strong>Playlist Mixer · SONG</strong></div>
            <div className="playlist-strips">{lanes.map(lane => <div className="playlist-strip" key={lane.id} style={colorStyle(lane.color, lane.type)}>
                <span className="playlist-strip-name">{lane.name}</span>
                <input type="range" aria-label={`${lane.name} volume`} min={0} max={100} step={1} value={Math.round(lane.volume * 100)}
                    onChange={e => changeVolume(lane.id, Number(e.target.value) / 100)} />
                <output>{lane.volume > 0 ? `${(20 * Math.log10(lane.volume)).toFixed(1)} dB` : '−∞ dB'}</output>
                {lane.fx?.filter && <span className="playlist-strip-filter" data-filter={lane.fx.filter.type}
                    title={`${lane.fx.filter.type === 'lpf' ? 'Low-pass' : lane.fx.filter.type === 'hpf' ? 'High-pass' : 'Band-pass'} ${Math.round(lane.fx.filter.cutoff)} Hz`}>
                    {lane.fx.filter.type.toUpperCase()} {Math.round(lane.fx.filter.cutoff)} Hz
                </span>}
            </div>)}</div>
        </section>
    );
}

export function ArrangementView({ arrangement, onUpdate, onBuildCode, sessionState, isAudioReady = false, active = true,
    mixerOpen = true, shellTransport = false, trackTransportWhileHidden = false,
    onRequestPlay, onPositionChange, onSessionSync, getCycleOrigin }: ArrangementViewProps) {
    const lanes = useMemo(() => flattenLanes(arrangement), [arrangement]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [laneId, setLaneId] = useState<string | null>(null);
    const [cursor, setCursor] = useState(0);
    const [clipboard, setClipboard] = useState<Clip | null>(null);
    const [feedback, setFeedback] = useState('');
    const [menu, setMenu] = useState<{ clip: Clip; x: number; y: number } | null>(null);
    const [laneMenu, setLaneMenu] = useState(false);
    const [barWidth, setBarWidth] = useState(64);
    const [zoomFactor, setZoomFactor] = useState(1);
    const [baseBarWidth, setBaseBarWidth] = useState(64);
    const [clock, setClock] = useState(arrangement.currentBar);
    const [rangeDrag, setRangeDrag] = useState<{ anchor: number; end: number } | null>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const header = useRef<HTMLDivElement>(null);
    const guide = useRef<HTMLDivElement>(null);
    const ruler = useRef<HTMLDivElement>(null);
    const playPosition = useRef(arrangement.currentBar);
    const popup = useRef<HTMLDivElement>(null);
    const addTrackRef = useRef<HTMLDivElement>(null);
    const callback = useRef(onPositionChange);
    const cycleOrigin = useRef(getCycleOrigin);
    const widthRef = useRef(barWidth);
    const pinchPointers = useRef<Map<number, { x: number; y: number }>>(new Map());
    const pinchOrigin = useRef<{ dist: number; zoom: number } | null>(null);
    const lanePressTimer = useRef<{ timer: number; x: number; y: number; pointerId: number } | null>(null);
    const selectedLane = lanes.find(lane => lane.clips.some(clip => clip.id === selectedId)) ?? lanes.find(lane => lane.id === laneId) ?? lanes[0];
    const selected = selectedLane?.clips.find(clip => clip.id === selectedId);
    const timelineWidth = barWidth * arrangement.totalBars;

    useLayoutEffect(() => {
        if (!active || !viewport.current || !header.current) return;
        const measure = () => {
            if (!viewport.current || !header.current) return;
            const available = viewport.current.clientWidth - header.current.getBoundingClientRect().width;
            if (available > 0) setBaseBarWidth(Math.max(46, Math.floor(available / Math.min(16, arrangement.totalBars))));
        };
        const watcher = new ResizeObserver(measure);
        watcher.observe(viewport.current);
        measure();
        return () => watcher.disconnect();
    }, [active, arrangement.totalBars]);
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
    const { isPlaying, currentBar, bpm, timeSignature, loopStart, loopEnd, loopEnabled, totalBars } = arrangement;
    const shownLoopStart = rangeDrag ? Math.min(rangeDrag.anchor, rangeDrag.end) : loopStart;
    const shownLoopEnd = rangeDrag ? Math.max(rangeDrag.anchor, rangeDrag.end) + 1 : loopEnd;
    useEffect(() => {
        if (!active && !trackTransportWhileHidden) return;
        let frame = 0, last = performance.now(), previousBeat = -1;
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
        if (result.ok && result.changed) onUpdate(result.arrangement);
        return result.ok;
    }, [arrangement, onUpdate]);

    const play = useCallback(() => {
        if (onRequestPlay) return onRequestPlay();
        if (isAudioReady) onUpdate({ ...arrangement, isPlaying: !isPlaying, currentBar: isPlaying ? playPosition.current : currentBar });
    }, [arrangement, currentBar, isAudioReady, isPlaying, onRequestPlay, onUpdate]);

    const addClip = (lane: Lane, startBar: number) => {
        const id = newId();
        const next = lane.clips.filter(clip => clip.startBar > startBar).reduce((end, clip) => Math.min(end, clip.startBar), totalBars);
        if (edit({ type: 'add_clip', laneId: lane.id, clipId: id, name: `${lane.name} ${lane.clips.length + 1}`,
            startBar, lengthBars: Math.max(1, Math.min(4, next - startBar)) })) {
            setLaneId(lane.id); setSelectedId(id);
        }
    };

    const paste = useCallback((lane: Lane, startBar: number) => {
        if (!clipboard) return;
        const id = newId();
        const reply = dispatchArrangementCommand(arrangement, { type: 'add_clip', laneId: lane.id, clipId: id,
            name: `${clipboard.name.slice(0, 115)} copy`, startBar, lengthBars: clipboard.lengthBars });
        if (!reply.ok) { setFeedback(reply.error.message); return; }
        // Placement is validated by the same command as a fresh clip. Preserve the copied source and mix.
        onUpdate({ ...reply.arrangement, groups: reply.arrangement.groups.map(group => ({ ...group, lanes: group.lanes.map(item => item.id !== lane.id ? item : {
            ...item, clips: item.clips.map(clip => clip.id !== id ? clip : { ...clipboard, id, startBar, name: clip.name }),
        }) })) });
        setFeedback(''); setLaneId(lane.id); setSelectedId(id);
    }, [clipboard, arrangement, onUpdate]);

    const action = (which: ClipAction, clip: Clip) => {
        setMenu(null);
        if (which === 'copy' || which === 'cut') setClipboard({ ...clip });
        if (which === 'delete' || which === 'cut') {
            if (edit({ type: 'delete_clip', clipId: clip.id })) setSelectedId(null);
        } else if (which === 'paste' && selectedLane) paste(selectedLane, clip.startBar + clip.lengthBars);
        else if (which === 'duplicate') {
            const id = newId();
            if (edit({ type: 'duplicate_clip', clipId: clip.id, newClipId: id })) {
                setSelectedId(id); setCursor(clip.startBar + clip.lengthBars);
            }
        }
        else if (which === 'mute') edit({ type: 'set_clip_mute', clipId: clip.id, muted: !clip.muted });
        else if (which === 'shorter' || which === 'longer') edit({ type: 'resize_clip', clipId: clip.id, lengthBars: Math.max(1, clip.lengthBars + (which === 'longer' ? 1 : -1)) });
        else if (which === 'fast' || which === 'slow') edit({ type: 'transform_clip_source', clipId: clip.id, operation: which === 'fast' ? 'double_time' : 'half_time' });
        else if (which === 'phase' || which === 'gain') onUpdate({ ...arrangement, groups: arrangement.groups.map(group => ({ ...group,
            lanes: group.lanes.map(lane => ({ ...lane, clips: lane.clips.map(item => item.id !== clip.id ? item : which === 'phase'
                ? { ...item, phaseInverted: !item.phaseInverted } : { ...item, gain: Math.min(1.5, (item.gain ?? 1) + 0.1) }) })) })) });
    };

    useEffect(() => {
        if (!active) return;
        const keys = (e: KeyboardEvent) => {
            if (e.defaultPrevented || (e.target as HTMLElement)?.closest('input,textarea,select,button,summary,a,[contenteditable],[role="slider"],[role="dialog"]')) return;
            if (e.code === 'Space' && !shellTransport) { e.preventDefault(); if (!e.repeat) play(); }
            if (selected && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') { e.preventDefault(); setClipboard({ ...selected }); }
            if (selectedLane && clipboard && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
                e.preventDefault(); paste(selectedLane, selected ? selected.startBar + selected.lengthBars : cursor);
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
        if (!menu && !laneMenu) return;
        const close = (e: globalThis.PointerEvent) => {
            if (!popup.current?.contains(e.target as Node)) setMenu(null);
            if (!addTrackRef.current?.contains(e.target as Node)) setLaneMenu(false);
        };
        const esc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { setMenu(null); setLaneMenu(false); }
        };
        if (menu) popup.current?.querySelector('button')?.focus();
        window.addEventListener('pointerdown', close); window.addEventListener('keydown', esc);
        return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc); };
    }, [menu, laneMenu]);

    const addMarker = () => edit({ type: 'add_marker', markerId: newId(), name: `Marker ${arrangement.markers.length + 1}`,
        bar: Math.min(totalBars - 1, Math.floor(playPosition.current)), color: '#bdab79' });
    const choose = (lane: Lane, clip: Clip) => { setLaneId(lane.id); setSelectedId(clip.id); setCursor(clip.startBar); };
    const menuItems: Array<[ClipAction, string, typeof Copy]> = [
        ['copy', 'Copy', Copy], ['cut', 'Cut', Scissors], ['paste', 'Paste after clip', Clipboard],
        ['duplicate', 'Duplicate', Plus], ['mute', menu?.clip.muted ? 'Unmute clip' : 'Mute clip', AudioLines],
        ['shorter', 'Shorten by one bar', Scissors], ['longer', 'Extend by one bar', Plus],
        ['slow', 'Half time', Repeat2], ['fast', 'Double time', Repeat2],
        ['phase', 'Invert phase', Waves], ['gain', 'Increase clip gain', SlidersHorizontal], ['delete', 'Delete clip', Trash2],
    ];

    return (
        <section className="studio-playlist" aria-label="Playlist" style={{ '--playlist-bar': `${barWidth}px` } as CSSProperties}>
            <div className="playlist-tools">
                <div className="playlist-heading"><ListMusic size={19} /><h2>Playlist</h2></div>
                <span className="playlist-tool-divider" />
                <button type="button" title={`Loop bars ${loopStart + 1}–${loopEnd}`} aria-label="Loop" aria-pressed={loopEnabled} onClick={() =>
                    edit({ type: 'set_loop', enabled: !loopEnabled, startBar: loopStart, endBar: loopEnd })}>
                    <Repeat2 /><span>Loop {loopStart + 1}–{loopEnd}</span>
                </button>
                <button type="button" aria-label="Add clip" title="Add clip at the selected bar" disabled={!selectedLane}
                    onClick={() => selectedLane && addClip(selectedLane, cursor)}><Plus /><span>Clip</span></button>
                <div className="playlist-add-track" ref={addTrackRef}>
                    <button type="button" aria-label="Add track" aria-expanded={laneMenu} onClick={() => setLaneMenu(!laneMenu)}>
                        <Plus /><span>Track</span>
                    </button>
                    {laneMenu && <div className="playlist-small-menu" aria-label="Track type">{ARRANGEMENT_LANE_CHOICES.map(choice => <button type="button"
                        key={choice.type} onClick={() => {
                            const id = newId();
                            if (edit({ type: 'add_lane', laneId: id, laneType: choice.type, name: choice.name })) { setLaneId(id); setSelectedId(null); }
                            setLaneMenu(false);
                        }}>{choice.name}</button>)}</div>}
                </div>
                <button type="button" aria-label="Add marker at playhead" title="Add marker at playhead" onClick={addMarker}><Flag /><span>Marker</span></button>
                <div className="playlist-zoom-group" role="group" aria-label="Timeline zoom">
                    <button type="button" aria-label="Zoom out timeline" title="Zoom out timeline"
                        disabled={zoomFactor <= 0.65}
                        onClick={() => setZoomFactor(z => Math.max(0.6, Math.round((z - 0.2) * 100) / 100))}>
                        <ZoomOut />
                    </button>
                    <button type="button" aria-label="Zoom in timeline" title="Zoom in timeline"
                        disabled={zoomFactor >= 2.4}
                        onClick={() => setZoomFactor(z => Math.min(2.5, Math.round((z + 0.2) * 100) / 100))}>
                        <ZoomIn />
                    </button>
                </div>
                <div className="playlist-tool-end">
                    {sessionState && sessionState.bpm !== arrangement.bpm &&
                        <span className="playlist-bpm-drift" role="status"
                            aria-label={`Session plays at ${sessionState.bpm} BPM, playlist at ${arrangement.bpm} BPM`}
                            title="The session clock and the playlist clock differ. Sync the session or match the tempo.">
                            PAT {sessionState.bpm} · SONG {arrangement.bpm} BPM
                        </span>}
                    <button type="button" disabled={!hasSessionPatterns(sessionState)} aria-label="Sync session to Playlist" title="Sync session to Playlist"
                        onClick={() => {
                            const next = createArrangementFromSession(sessionState ?? null, arrangement, 'explicit-sync');
                            if (next === arrangement) return;
                            onUpdate(next); onSessionSync?.(); setSelectedId(null); setCursor(0);
                        }}>
                        <Repeat2 /><span>Sync session to Playlist</span>
                    </button>
                    <button type="button" title="Copy arrangement as Strudel code" onClick={async () => {
                        try { await navigator.clipboard.writeText(onBuildCode(arrangement)); setFeedback('Arrangement code copied.'); }
                        catch { setFeedback('Clipboard access is unavailable. Allow clipboard access to copy the arrangement.'); }
                    }}><Braces /><span>Copy code</span></button>
                </div>
            </div>
            {!shellTransport && <div className="playlist-local-transport">
                <div><button type="button" title="Play" disabled={!isAudioReady && !onRequestPlay} onClick={play}>{isPlaying ? <Pause /> : <Play />}</button>
                    <button type="button" title="Stop" onClick={() => onUpdate({ ...arrangement, isPlaying: false, currentBar: 0 })}><Square /></button></div>
                <output>{formatBarTime(clock, bpm, timeSignature.beats)}</output>
                <input type="number" min={40} max={240} value={bpm} aria-label="Arrangement tempo in beats per minute"
                    onChange={e => { const value = e.currentTarget.valueAsNumber; if (value >= 40 && value <= 240) onUpdate({ ...arrangement, bpm: value }); }} />
            </div>}
            <div className="playlist-scroll" ref={viewport}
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
                        setZoomFactor(Math.max(0.6, Math.min(2.5, Math.round(pinchOrigin.current.zoom * ratio * 100) / 100)));
                    }
                }}
                onPointerUp={e => {
                    pinchPointers.current.delete(e.pointerId);
                    if (pinchPointers.current.size < 2) pinchOrigin.current = null;
                }}
                onPointerCancel={e => {
                    pinchPointers.current.delete(e.pointerId);
                    if (pinchPointers.current.size < 2) pinchOrigin.current = null;
                }}>
                <div className="playlist-sheet" style={{ width: `calc(var(--playlist-head-width) + ${timelineWidth}px)` }}>
                    <div className="playlist-rulers">
                        <div className="playlist-ruler-head" ref={header}><span><Flag size={12} /> Markers</span><span>Tracks</span></div>
                        <div className="playlist-ruler-right" style={{ width: timelineWidth }}>
                            <div className="playlist-markers">{arrangement.markers.map((marker, index) => <span key={marker.id} className="playlist-marker"
                                style={{ ...colorStyle(marker.color ?? '#bdab79'), left: marker.bar * barWidth,
                                    width: Math.max(0, ((arrangement.markers[index + 1]?.bar ?? totalBars) - marker.bar) * barWidth) }}
                                title={`${marker.name} (bar ${marker.bar + 1})`}><i /><span>{marker.name}</span></span>)}</div>
                            <div className="playlist-ruler" ref={ruler} tabIndex={0} role="group"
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
                                    const startBar = Math.min(rangeDrag.anchor, bar), endBar = Math.max(rangeDrag.anchor, bar) + 1;
                                    setRangeDrag(null); setCursor(bar); setSelectedId(null);
                                    if (startBar + 1 !== endBar || e.shiftKey) edit({ type: 'set_loop', startBar, endBar, enabled: true });
                                }}
                                onLostPointerCapture={() => setRangeDrag(null)} onPointerCancel={() => setRangeDrag(null)}
                                onKeyDown={e => {
                                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                                    e.preventDefault();
                                    const delta = e.key === 'ArrowRight' ? 1 : -1;
                                    const startBar = e.shiftKey ? loopStart : Math.min(totalBars - (loopEnd - loopStart), Math.max(0, loopStart + delta));
                                    const endBar = e.shiftKey ? Math.min(totalBars, Math.max(startBar + 1, loopEnd + delta)) : startBar + loopEnd - loopStart;
                                    edit({ type: 'set_loop', startBar, endBar, enabled: true });
                                }}>{Array.from({ length: totalBars }, (_, bar) =>
                                <span key={bar} className={bar % 4 === 0 ? 'is-major' : ''} style={{ width: barWidth }}>{bar + 1}</span>)}
                                {(loopEnabled || rangeDrag) && <div className="playlist-loop-line" role="img" aria-label={`Loop bars ${shownLoopStart + 1}–${shownLoopEnd}`}
                                    style={{ left: shownLoopStart * barWidth, width: (shownLoopEnd - shownLoopStart) * barWidth }} />}
                            </div>
                        </div>
                    </div>
                    {lanes.map((lane, index) => {
                        const Icon = icons[lane.type] ?? Music2;
                        return <div className={`playlist-row${lane.muted ? ' is-muted-lane' : ''}`} data-lane-row={lane.id} key={lane.id}>
                            <div className="playlist-track-head" style={colorStyle(lane.color, lane.type)} data-active={selectedLane?.id === lane.id}>
                                <button className="playlist-track-label" type="button" onClick={() => { setLaneId(lane.id); setSelectedId(null); }}>
                                    <span className="playlist-track-index">{String(index + 1).padStart(2, '0')}</span>
                                    <span className="playlist-track-name"><Icon size={14} /><strong className="truncate">{lane.name}</strong></span>
                                </button>
                                <div className="playlist-track-switches">
                                    <button type="button" aria-pressed={lane.muted} aria-label={`Mute ${lane.name}`} onClick={() =>
                                        edit({ type: 'edit_lane', laneId: lane.id, muted: !lane.muted })}>M</button>
                                    <button type="button" aria-pressed={lane.solo} aria-label={`Solo ${lane.name}`} onClick={() =>
                                        edit({ type: 'edit_lane', laneId: lane.id, solo: !lane.solo })}>S</button>
                                </div>
                            </div>
                            <div className="lane-track-area playlist-lane" data-lane-id={lane.id}
                                onPointerDown={e => {
                                    if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('.playlist-clip')) return;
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
                                    setLaneId(lane.id); setSelectedId(null); setCursor(barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars));
                                }} onDoubleClick={e => addClip(lane, barAt(e.clientX, e.currentTarget.getBoundingClientRect().left, barWidth, totalBars))}>
                                {lane.id === selectedLane?.id && !selected && <div className="playlist-edit-cursor" style={{ left: cursor * barWidth, width: barWidth }} />}
                                {lane.clips.map(clip => <ClipBlock key={clip.id} clip={clip} lane={lane} barWidth={barWidth}
                                    selected={selectedId === clip.id} onSelect={() => choose(lane, clip)}
                                    onMenu={(x, y) => setMenu({ clip, x, y })}
                                    onPlacement={g => {
                                        const accepted = g.lengthBars !== clip.lengthBars
                                            ? edit({ type: 'resize_clip', clipId: clip.id, lengthBars: g.lengthBars })
                                            : edit({ type: 'move_clip', clipId: clip.id, startBar: g.startBar, laneId: g.laneId });
                                        if (accepted) { setLaneId(g.laneId); setCursor(g.startBar); }
                                    }} />)}
                            </div>
                        </div>;
                    })}
                    <div className="playlist-tail" aria-hidden="true"><div className="playlist-tail-head" /><div className="playlist-tail-grid" /></div>
                    <div className="playlist-guide-area" aria-hidden="true"><div ref={guide} className="playhead playlist-playhead" style={{ left: 0 }} /></div>
                </div>
            </div>
            {mixerOpen && <ArrangementLaneMixer arrangement={arrangement} onUpdate={onUpdate} />}
            <div className="playlist-status" role="status">
                <span>{feedback || (selected ? `${selected.name} · Bars ${selected.startBar + 1}–${selected.startBar + selected.lengthBars}` :
                    `${lanes.length} tracks · ${totalBars} bars`)}</span>
                <span>{selected ? '← → move · Shift + arrow resize' : 'Double-click a lane to add a clip'}</span>
                {selected && <button className="playlist-touch-actions" type="button" aria-label={`Actions for ${selected.name}`} onClick={e => {
                    const b = e.currentTarget.getBoundingClientRect(); setMenu({ clip: selected, x: b.left, y: b.top });
                }}><MoreHorizontal size={16} />Clip actions</button>}
            </div>
            {menu && <div ref={popup} role="dialog" aria-label={`Actions for ${menu.clip.name}`} className="playlist-clip-menu"
                style={{ left: Math.max(4, Math.min(menu.x, window.innerWidth - 184)),
                    top: Math.max(4, Math.min(menu.y, window.innerHeight - Math.min(window.innerHeight * .8, window.innerWidth <= 650 ? 600 : 370) - 6)) }}>
                <strong>{menu.clip.name}</strong>
                {menuItems.map(([key, name, Icon]) => <button type="button" key={key} disabled={key === 'paste' && !clipboard}
                    onClick={() => action(key, menu.clip)}><Icon size={13} />{name}</button>)}
            </div>}
        </section>
    );
}

export default ArrangementView;

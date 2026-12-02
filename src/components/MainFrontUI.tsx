'use client';

import { useEffect, useRef, useState } from 'react';
import { AudioLines, ChevronDown, ChevronRight, FileMusic, Folder, FolderOpen, ListMusic, MoreHorizontal, Plus, SlidersHorizontal, Waves, X, Mic, Drum, Guitar, Keyboard, Music2, type LucideIcon } from 'lucide-react';
import type { ArrangementState, InstrumentType } from '@/types/sonic';
import type { ProjectBrowserAction, ProjectBrowserExtensionProps } from './studioChromeTypes';
import styles from './MainFrontUI.module.css';
import '@/styles/optical-key.css';

const templates = [
    { name: 'Berlin Industrial Techno', bpm: 136, prompt: 'Dark Berlin techno with a 909 kick, rolling bass and filtered stabs at 136 BPM' },
    { name: 'Midnight Rhodes Chill', bpm: 86, prompt: 'Dusty lo-fi hip hop with warm Rhodes chords, vinyl texture and relaxed drums at 86 BPM' },
    { name: 'Analog Outrun 1984', bpm: 124, prompt: 'Retro outrun synthwave with driving analog bass, gated snare and a bright lead at 124 BPM' },
    { name: 'Deep Space Drone', bpm: 72, prompt: 'Space ambient drone with slowly evolving pads, pitch shimmer and a subtle sub pulse at 72 BPM' },
];

const quickStyles = [
    ['Berlin Techno 909', templates[0].prompt],
    ['Acid House 303', 'Acid house with a resonant 303 bassline and 909 drums'],
    ['Deep Melodic House', 'Deep melodic house with a punchy kick, sub bass and warm chords'],
    ['Lo-Fi Chillhop', templates[1].prompt],
    ['Liquid Drum & Bass', 'Liquid drum and bass with rolling breaks and a deep Reese bass at 174 BPM'],
    ['Ambient Drone', templates[3].prompt],
];

type LibraryAction = (prompt: string) => void;

/**
 * Live per-channel LED strip. The level comes from `readChannelLevel`, which
 * Claude resolves to a post-effects stem tap (or null when the lane has no
 * orbit, e.g. a SONG lane). Null dims the meter and states why in the title —
 * never a faked level.
 */
function ChannelMeter({ laneId, readChannelLevel }: { laneId: string; readChannelLevel: ProjectBrowserExtensionProps['readChannelLevel'] }) {
    const bars = useRef<Array<HTMLSpanElement | null>>([]);
    const meter = useRef<HTMLSpanElement | null>(null);
    useEffect(() => {
        if (!readChannelLevel) return;
        const strip = meter.current;
        const segments = bars.current.slice();
        let frame = 0;
        const tick = () => {
            const level = readChannelLevel(laneId);
            if (strip) {
                strip.dataset.available = level ? 'true' : 'false';
                strip.title = level
                    ? 'Live post-effects level'
                    : 'Level unavailable: this lane has no audio orbit in the current mode';
            }
            const lit = level ? Math.round(Math.min(1, level.rms * 3.4) * segments.length) : 0;
            segments.forEach((bar, index) => {
                if (!bar) return;
                bar.style.opacity = index < lit ? '1' : '0';
            });
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(frame);
            if (strip) {
                delete strip.dataset.available;
                strip.title = 'No active channel level';
            }
            for (const bar of segments) bar?.style.removeProperty('opacity');
        };
    }, [laneId, readChannelLevel]);

    return <span ref={meter} className={styles.meter} aria-hidden="true" title="No active channel level">
        {Array.from({ length: 6 }, (_, index) => <span key={index} className={styles.meterSlot}>
            <i ref={node => { bars.current[index] = node; }} className={styles.meterBar}/>
        </span>)}
    </span>;
}

function ActionMenu({ label, actions, icon: Icon = MoreHorizontal }: {
    label: string;
    actions: ProjectBrowserAction[];
    icon?: LucideIcon;
}) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLSpanElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && ref.current?.contains(document.activeElement)) {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
                trigger.current?.focus();
            }
        };
        const onDown = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener('keydown', onKey);
        document.addEventListener('pointerdown', onDown, true);
        return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown, true); };
    }, [open]);
    return <span ref={ref} className={styles.menuWrap}>
        <button ref={trigger} type="button" className="wb-row-menu optical-key optical-key--square" aria-label={label} aria-expanded={open} aria-haspopup="menu"
            onClick={() => setOpen(current => !current)}>
            <Icon aria-hidden="true"/>
        </button>
        {open && <span className={styles.menu} role="menu">
            {actions.map(action => <button key={action.label} type="button" role="menuitem" disabled={action.disabled} onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                action.onSelect();
            }}>{action.label}</button>)}
        </span>}
    </span>;
}

export function ProjectBrowser({
    arrangement, projectName, onTrack, onChoose, onClose,
    projectActions = [], readChannelLevel, channelActions, addChannelActions = [],
    selectedTrack, tracks, onMuteTrack, onSoloTrack,
}: {
    arrangement: ArrangementState; projectName: string; onTrack: (role: InstrumentType) => void;
    onChoose: LibraryAction; onClose: () => void;
    addChannelActions?: ProjectBrowserAction[];
} & ProjectBrowserExtensionProps) {
    const [openGroups, setOpenGroups] = useState({ tracks: true, templates: true, styles: false });
    const group = (id: keyof typeof openGroups, name: string, count: number, children: React.ReactNode) => {
        const addChannels = id === 'tracks' && addChannelActions.length > 0;
        return <div className="wb-browser-group" data-browser-group={id}>
            <div className={styles.groupHeading}>
                <button type="button" className="wb-folder" aria-expanded={openGroups[id]} onClick={() => setOpenGroups(prev => ({ ...prev, [id]: !prev[id] }))}>
                    <span>{name}</span><small className="sr-only">{count}</small>
                    {!openGroups[id] ? <ChevronRight aria-hidden="true"/> : !addChannels && <ChevronDown aria-hidden="true"/>}
                </button>
                {addChannels && <ActionMenu label="Add channel" icon={Plus} actions={addChannelActions}/>}
            </div>
            {openGroups[id] && <div className="wb-browser-items">{children}</div>}
        </div>;
    };
    const lanes = arrangement.groups.flatMap(group => group.lanes);
    const channelIcons = { drums: Drum, bass: Guitar, voice: Mic, melody: Guitar, fx: AudioLines, audio: Waves, synth: Keyboard };
    const channelMenu = (laneId: string) => channelActions?.(laneId) ?? [];
    const resolveRole = (laneType: string): InstrumentType => (
        laneType === 'drums' || laneType === 'bass' || laneType === 'melody' || laneType === 'voice' || laneType === 'fx'
            ? laneType
            : 'melody'
    );
    return <>
        <div className={`wb-dock-title ${styles.browserTitle}`}>
            <span><ListMusic aria-hidden="true"/>Browser</span>
            <button type="button" className="optical-key optical-key--square" aria-label="Close browser" onClick={onClose}>
                <X aria-hidden="true"/>
            </button>
        </div>
        <div className={`wb-browser-scroll ${styles.browserScroll}`}>
            <h3>Project</h3>
            <div className="wb-project-file">
                <Folder aria-hidden="true"/><strong title={projectName}>{projectName}</strong>
                {projectActions.length > 0 && <ActionMenu label="Project actions" icon={ChevronDown} actions={projectActions}/>}
            </div>
            {group('tracks', 'Channels', lanes.length, lanes.map(lane => {
                const Icon = channelIcons[lane.type] ?? Music2;
                const role = resolveRole(lane.type);
                const isSelected = selectedTrack === lane.type;
                const trackState = tracks?.[role];
                const actions = [...channelMenu(lane.id)];
                if (lane.type === role && onMuteTrack) actions.push({
                    label: `${trackState?.muted ? 'Unmute' : 'Mute'} ${lane.name}`,
                    onSelect: () => onMuteTrack(role),
                });
                if (lane.type === role && onSoloTrack) actions.push({
                    label: `${trackState?.solo ? 'Unsolo' : 'Solo'} ${lane.name}`,
                    onSelect: () => onSoloTrack(role),
                });
                return <div key={lane.id} className={styles.channelRow} data-selected={isSelected ? 'true' : undefined}>
                    <button type="button" className={'wb-channel-open wb-role-' + lane.type} aria-pressed={isSelected || undefined} onClick={() => onTrack(role)}>
                        <Icon aria-hidden="true"/>
                        <span className={styles.channelName} title={lane.name}>{lane.name}</span>
                        <ChannelMeter laneId={lane.id} readChannelLevel={readChannelLevel}/>
                    </button>
                    {actions.length > 0 && <ActionMenu label={`${lane.name} actions`} actions={actions}/>}
                </div>;
            }))}
            {group('templates', 'Library', templates.length, templates.map(row => <button key={row.name} type="button" onClick={() => onChoose(row.prompt)}><Folder aria-hidden="true"/><span>{row.name}</span></button>))}
            {group('styles', 'Quick styles', quickStyles.length, quickStyles.map(([name, prompt]) => <button key={name} type="button" onClick={() => onChoose(prompt)}><AudioLines aria-hidden="true"/><span>{name}</span></button>))}
        </div>
    </>;
}

export function StudioHub({ onChoose, children }: { onChoose: LibraryAction; children: React.ReactNode }) {
    return <section className="wb-hub">
        <h1><FolderOpen/>Project library</h1>
        <section><h2><ListMusic/>Production templates</h2><div className="wb-library-table">
            {templates.map(t => <button key={t.name} onClick={() => onChoose(t.prompt)}><FileMusic/><strong>{t.name}</strong><span>{t.bpm} BPM</span><ChevronRight/></button>)}
        </div></section>
        <section><h2><Waves/>Quick styles</h2><div className="wb-style-list">{quickStyles.map(([name, prompt]) => <button key={name} onClick={() => onChoose(prompt)}>{name}</button>)}</div></section>
        <section><h2><SlidersHorizontal/>Project drafts</h2>{children}</section>
    </section>;
}

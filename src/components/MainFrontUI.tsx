'use client';

import { useState } from 'react';
import { AudioLines, ChevronDown, ChevronRight, FileMusic, Folder, FolderOpen, ListMusic, SlidersHorizontal, Waves, X } from 'lucide-react';
import type { ArrangementState, InstrumentType } from '@/types/sonic';

const templates = [
    { name: 'Berlin Industrial Techno', bpm: 136, prompt: 'Dark Berlin techno with a 909 kick, rolling bass and filtered stabs at 136 BPM' },
    { name: 'Midnight Rhodes Chill', bpm: 86, prompt: 'Dusty lo-fi hip hop with warm Rhodes chords, vinyl texture and relaxed drums at 86 BPM' },
    { name: 'Analog Outrun 1984', bpm: 124, prompt: 'Retro outrun synthwave with driving analog bass, gated snare and a bright lead at 124 BPM' },
    { name: 'Deep Space Drone', bpm: 72, prompt: 'Space ambient drone with slowly evolving pads, pitch shimmer and a subtle sub pulse at 72 BPM' },
];

const styles = [
    ['Berlin Techno 909', templates[0].prompt],
    ['Acid House 303', 'Acid house with a resonant 303 bassline and 909 drums'],
    ['Deep Melodic House', 'Deep melodic house with a punchy kick, sub bass and warm chords'],
    ['Lo-Fi Chillhop', templates[1].prompt],
    ['Liquid Drum & Bass', 'Liquid drum and bass with rolling breaks and a deep Reese bass at 174 BPM'],
    ['Ambient Drone', templates[3].prompt],
];

type LibraryAction = (prompt: string) => void;

export function ProjectBrowser({ arrangement, projectName, onTrack, onChoose, onClose }: {
    arrangement: ArrangementState; projectName: string; onTrack: (role: InstrumentType) => void;
    onChoose: LibraryAction; onClose: () => void;
}) {
    const [openGroups, setOpenGroups] = useState({ tracks: true, templates: true, styles: false });
    const group = (id: keyof typeof openGroups, name: string, count: number, children: React.ReactNode) => <div className="wb-browser-group">
        <button className="wb-folder" aria-expanded={openGroups[id]} onClick={() => setOpenGroups(prev => ({ ...prev, [id]: !prev[id] }))}>
            {openGroups[id] ? <ChevronDown/> : <ChevronRight/>}{openGroups[id] ? <FolderOpen/> : <Folder/>}<span>{name}</span><small>{count}</small>
        </button>
        {openGroups[id] && <div className="wb-browser-items">{children}</div>}
    </div>;
    const lanes = arrangement.groups.flatMap(group => group.lanes);
    return <>
        <div className="wb-dock-title"><span><ListMusic/>Browser</span><button aria-label="Close browser" onClick={onClose}><X/></button></div>
        <div className="wb-browser-scroll">
            <h3>Current project</h3><div className="wb-project-file"><FileMusic/><strong>{projectName}</strong></div>
            {group('tracks', 'Channels', lanes.length, lanes.map(lane => <button key={lane.id} onClick={() => onTrack(lane.type === 'audio' || lane.type === 'synth' ? 'melody' : lane.type)}>
                <i className={'wb-role wb-role-' + lane.type}/><span>{lane.name}</span>
            </button>))}
            <h3>Library</h3>
            {group('templates', 'Templates', templates.length, templates.map(row => <button key={row.name} onClick={() => onChoose(row.prompt)}><FileMusic/><span>{row.name}</span></button>))}
            {group('styles', 'Quick styles', styles.length, styles.map(([name, prompt]) => <button key={name} onClick={() => onChoose(prompt)}><AudioLines/><span>{name}</span></button>))}
        </div>
    </>;
}

export function StudioHub({ onChoose, children }: { onChoose: LibraryAction; children: React.ReactNode }) {
    return <section className="wb-hub">
        <h1><FolderOpen/>Project library</h1>
        <section><h2><ListMusic/>Production templates</h2><div className="wb-library-table">
            {templates.map(t => <button key={t.name} onClick={() => onChoose(t.prompt)}><FileMusic/><strong>{t.name}</strong><span>{t.bpm} BPM</span><ChevronRight/></button>)}
        </div></section>
        <section><h2><Waves/>Quick styles</h2><div className="wb-style-list">{styles.map(([name, prompt]) => <button key={name} onClick={() => onChoose(prompt)}>{name}</button>)}</div></section>
        <section><h2><SlidersHorizontal/>Project drafts</h2>{children}</section>
    </section>;
}

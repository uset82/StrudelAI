'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
    AudioLines, AudioWaveform, Box, ChevronDown, Code, Dna, Drum, Ellipsis, Folder, Guitar, Headphones, House, Info, Layers,
    LayoutGrid, Leaf, MessageSquare, Mic, Music, PanelLeft, Play, Plus, Radio, SendHorizontal, Settings, SlidersHorizontal,
    Sprout, Square, Star, User, Waypoints,
} from 'lucide-react';
import '@/styles/garden3d-tokens.css';
import styles from './GardenLab.module.css';
import { waveformToSvgPath } from '@/lib/synplant/botanical/waveform';
import { GARDEN_NOTE_RING } from '@/store/useGardenStore';
import {
    LAB_CARD_WAVEFORM, LAB_KNOBS, LAB_LIBRARY_ROWS, LAB_PARENT_WAVEFORM, LAB_PLANT_SEED, LAB_RADII, LAB_TRAITS,
} from './labFixtures';

const GardenInstrument3D = dynamic(() => import('../GardenInstrument3D'), { ssr: false });

/** Reference pixels → lab units (1 unit = 1 px of the 1672×941 reference). */
const u = (n: number) => `calc(var(--u) * ${n})`;
const at = (x: number, y: number, w?: number, h?: number): CSSProperties => ({
    left: u(x), top: u(y), ...(w !== undefined ? { width: u(w) } : {}), ...(h !== undefined ? { height: u(h) } : {}),
});

/** Stage box in reference px, and the ring centre inside it. */
const STAGE = { x: 288, y: 175, w: 632, h: 540 };
const RING_CENTRE = { x: 324, y: 290 };
const PX_PER_UNIT = 2.09;
/** Knob axis origins in world units (y up). */
const KNOB_WORLD: Record<string, [number, number]> = {
    tuningCents: [1.4, 113], atonality: [-121.5, 48.4], releaseSeconds: [-124.4, -37.7], effect: [114.8, 50.8], volumeDb: [119.6, -37.7],
};
const KNOB_LABELS: Record<string, { label: [number, number]; value: [number, number]; valueAlign: 'left' | 'center' }> = {
    tuningCents: { label: [295, 2], value: [385, 47], valueAlign: 'left' },
    atonality: { label: [25, 118], value: [71, 229], valueAlign: 'center' },
    releaseSeconds: { label: [24, 300], value: [66, 410], valueAlign: 'center' },
    effect: { label: [530, 118], value: [567, 229], valueAlign: 'center' },
    volumeDb: { label: [543, 300], value: [574, 410], valueAlign: 'center' },
};

function Wave({ data, width, height, tone = 'emerald', muted = false, label }: {
    data: Float32Array | null; width: number; height: number; tone?: 'emerald' | 'amber'; muted?: boolean; label: string;
}) {
    return (
        <svg className={styles.wave} data-tone={tone} data-muted={muted} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}
            style={{ width: u(width), height: u(height) }}>
            {data ? <path d={waveformToSvgPath(data, width, height, 2)} /> : <line x1="2" x2={width - 2} y1={height / 2} y2={height / 2} />}
        </svg>
    );
}

function LedMeter({ lit, total = 6, x, y }: { lit: number; total?: number; x: number; y: number }) {
    return (
        <span className={styles.led} style={at(x, y)} aria-hidden="true">
            {Array.from({ length: total }, (_, i) => <i key={i} data-on={i < lit} data-hot={i >= total - 1 && i < lit} />)}
        </span>
    );
}

function Abs({ x, y, w, h, className, children, style }: { x: number; y: number; w?: number; h?: number; className?: string; children?: ReactNode; style?: CSSProperties }) {
    return <div className={[styles.abs, className].filter(Boolean).join(' ')} style={{ ...at(x, y, w, h), ...style }}>{children}</div>;
}

export default function GardenLab() {
    const stageRef = useRef<HTMLDivElement>(null);
    const [stageWidth, setStageWidth] = useState(0);

    useEffect(() => {
        const node = stageRef.current;
        if (!node) return;
        const observer = new ResizeObserver(entries => setStageWidth(entries[0].contentRect.width));
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const unitPx = stageWidth * (PX_PER_UNIT / STAGE.w);
    const knobs = LAB_KNOBS.map(knob => ({ id: knob.id, x: KNOB_WORLD[knob.id][0], y: KNOB_WORLD[knob.id][1], value01: knob.value01 }));

    return (
        <div className={styles.lab} data-g3d-lab="">
            {/* ── Top bar ── */}
            <header className={styles.topbar} data-g3d-region="topbar">
                <Abs x={26} y={11} w={33} h={33} className={styles.logoMark}><LogoMark /></Abs>
                <Abs x={72} y={13} className={styles.wordmark}>StrudelAI</Abs>
                {[
                    ['Home', House, 236], ['Arrange', Layers, 328], ['Code', Code, 430], ['Garden', Sprout, 510],
                    ['DJ', Headphones, 619], ['SSNN', Waypoints, 688], ['Voice', Mic, 777], ['Hub', LayoutGrid, 862],
                ].map(([label, Icon, x]) => {
                    const IconComponent = Icon as typeof House;
                    const active = label === 'Garden';
                    return (
                        <Abs key={label as string} x={x as number} y={16} className={styles.navItem} style={{ height: u(24) }}>
                            <IconComponent className={styles.navIcon} data-active={active} />
                            <span data-active={active}>{label as string}</span>
                            {active && <i className={styles.navUnderline} />}
                        </Abs>
                    );
                })}
                <Abs x={941} y={8} w={95} h={39} className={styles.patSong}><span>PAT</span><b>SONG</b></Abs>
                <Abs x={1049} y={10} w={36} h={36} className={styles.play}><Play fill="currentColor" /></Abs>
                <Abs x={1090} y={10} w={36} h={36} className={styles.stop}><Square fill="currentColor" /></Abs>
                <Abs x={1134} y={7} w={200} h={41} className={styles.readouts}>
                    <span><small>BAR · BEAT</small><strong>01 : 01</strong></span>
                    <span><small>BPM</small><strong>120</strong></span>
                    <span><small>KEY</small><strong className={styles.keyValue}>C minor</strong></span>
                </Abs>
                <Abs x={1349} y={12} w={92} h={31} className={styles.lr}>
                    <span><small>L</small><Meter lit={9} /></span>
                    <span><small>R</small><Meter lit={8} /></span>
                </Abs>
                <Abs x={1455} y={9} w={89} h={37} className={styles.chromeButton}><PanelLeft /><span>Browser</span></Abs>
                <Abs x={1550} y={9} w={67} h={37} className={styles.chromeButton}><SlidersHorizontal /><span>Mixer</span></Abs>
                <Abs x={1624} y={9} w={37} h={37} className={styles.chromeButton}><Settings /></Abs>
            </header>

            {/* ── Project browser ── */}
            <aside className={styles.panel} style={at(12, 70, 254, 835)} data-g3d-region="browser">
                <Abs x={22} y={14} className={styles.caps}>PROJECT</Abs>
                <Abs x={22} y={38} w={214} h={24} className={styles.projectRow}><Folder /><strong>Studio starter</strong><ChevronDown className={styles.trailing} /></Abs>
                <Abs x={0} y={76} w={254} h={1} className={styles.hairline} />
                <Abs x={22} y={91} className={styles.caps}>CHANNELS</Abs>
                <Abs x={222} y={88} className={styles.iconButton}><Plus /></Abs>
                {[['Vocals', Mic, 5], ['Drums', Drum, 4], ['Bass', Guitar, 3], ['Guitar', Guitar, 4], ['Reverb', AudioLines, 3]].map(([name, Icon, lit], i) => {
                    const IconComponent = Icon as typeof Mic;
                    return (
                        <Abs key={name as string} x={22} y={122 + i * 36.5} w={222} h={28} className={styles.channelRow}>
                            <IconComponent /><span>{name as string}</span>
                            <LedMeter x={126} y={9} lit={lit as number} />
                            <Ellipsis className={styles.trailing} />
                        </Abs>
                    );
                })}
                <Abs x={0} y={307} w={254} h={1} className={styles.hairline} />
                <Abs x={22} y={323} className={styles.caps}>LIBRARY</Abs>
                <Abs x={222} y={321} className={styles.iconButton}><ChevronDown /></Abs>
                {['Berlin Industrial Techno', 'Midnight Rhodes Chill', 'Analog Outrun 1984', 'Deep Space Drone'].map((name, i) => (
                    <Abs key={name} x={22} y={354 + i * 32.3} w={222} h={26} className={styles.libraryRow}><Folder /><span>{name}</span></Abs>
                ))}
            </aside>

            {/* ── Instrument card ── */}
            <section className={styles.card} style={at(288, 70, 938, 645)} data-g3d-region="instrument">
                <Abs x={2} y={2} w={54} h={54} className={styles.badge}><Leaf /></Abs>
                <Abs x={72} y={6} className={styles.title}>Synplant Garden</Abs>
                <Abs x={72} y={36} className={styles.subtitle}>BASS · SUBSOIL · GROOVE SQUARE · 988 HZ</Abs>
                <Abs x={781} y={10} w={116} h={30} className={styles.audioPill}><i />Audio ready</Abs>
                <Abs x={13} y={61} w={621} h={39} className={styles.tabs}>
                    {[['Patches', Music, 120], ['Grow', Sprout, 107], ['DNA', Dna, 104], ['Genopatch', Box, 132], ['Perform', Radio, 110]].map(([label, Icon, w]) => {
                        const IconComponent = Icon as typeof Music;
                        return <span key={label as string} data-active={label === 'Grow'} style={{ width: u(w as number) }}><IconComponent />{label as string}</span>;
                    })}
                </Abs>
            </section>

            {/* ── Instrument stage (3D + DOM overlays) ── */}
            <div ref={stageRef} className={styles.stage} style={at(STAGE.x, STAGE.y, STAGE.w, STAGE.h)} data-g3d-stage="">
                {unitPx > 0 && (
                    <GardenInstrument3D
                        className={styles.canvas}
                        mapping={{ centre: { x: RING_CENTRE.x / STAGE.w, y: RING_CENTRE.y / STAGE.h }, unitPx }}
                        seedKey={LAB_PLANT_SEED}
                        radii={LAB_RADII}
                        selectedSector={1}
                        knobs={knobs}
                        traits={LAB_TRAITS}
                    />
                )}
                {GARDEN_NOTE_RING.map((note, i) => {
                    const a = (i * Math.PI) / 6;
                    const r = 82 * PX_PER_UNIT;
                    return (
                        <span key={note} className={styles.noteLabel} data-selected={i === 1}
                            style={{ left: u(RING_CENTRE.x + Math.sin(a) * r), top: u(RING_CENTRE.y - Math.cos(a) * r) }}>{note}</span>
                    );
                })}
                {LAB_KNOBS.map(knob => {
                    const place = KNOB_LABELS[knob.id];
                    return (
                        <div key={knob.id}>
                            <span className={styles.knobLabel} style={at(place.label[0], place.label[1])}>{knob.label.toUpperCase()}<Info /></span>
                            <span className={styles.knobValue} data-align={place.valueAlign} data-accent={knob.id === 'tuningCents'}
                                style={at(place.value[0], place.value[1])}>{knob.value}</span>
                        </div>
                    );
                })}
                <Abs x={107} y={493} w={95} h={40} className={styles.stageButton}><Sprout className={styles.green} />Seed</Abs>
                <Abs x={238} y={503} w={180} className={styles.modLabel}>Mod wheel · Filter +0%</Abs>
                <Abs x={232} y={528} w={190} h={8} className={styles.slider}><i style={{ left: u(10) }} /></Abs>
                <Abs x={452} y={493} w={68} h={40} className={styles.stageButton}>Fine</Abs>
            </div>

            {/* ── Mutation library ── */}
            <aside className={styles.innerCard} style={at(922, 182, 304, 533)} data-g3d-region="library">
                <Abs x={13} y={14} className={styles.smallMuted}>Mutation library</Abs>
                <Abs x={13} y={37} className={styles.cardTitle}>Bass patches</Abs>
                <Abs x={157} y={11} w={136} h={33} className={styles.forestButton}><Sprout />Grow Forest</Abs>
                <Abs x={13} y={75} w={280} h={34} className={styles.segment}>
                    <span>Gentle</span><span>Wild</span><span data-active="true">Chaos</span>
                </Abs>
                <Abs x={13} y={118} w={280} h={22} className={styles.counts}><span>Variants <b>9</b></span><span>Favorites <b>0</b></span></Abs>
                {LAB_LIBRARY_ROWS.map((row, i) => (
                    <Abs key={row.key} x={13} y={155 + i * 57} w={280} h={52} className={styles.patchRow} style={{ ...at(13, 155 + i * 57, 280, 52) }}>
                        <span className={styles.rowPlay} data-selected={row.selected}><Play fill="currentColor" /></span>
                        <span className={styles.rowText}><strong>{row.name}</strong><small>{row.pattern}</small></span>
                        <Wave data={row.waveform} width={64} height={22} label={`Waveform of ${row.name}`} />
                        <Star className={styles.rowStar} />
                        {row.selected && <i className={styles.rowSelected} />}
                    </Abs>
                ))}
            </aside>

            {/* ── Variations tray ── */}
            <section className={styles.card} style={at(288, 728, 938, 172)} data-g3d-region="tray">
                <Abs x={21} y={9} className={styles.cardTitle}>Variations<Info className={styles.titleInfo} /></Abs>
                <Abs x={21} y={33} className={styles.smallMuted}>Ask the paired IDE for three sounds, or play Original as it is.</Abs>
                <Abs x={15} y={55} w={240} h={54} className={styles.slot} style={{}} >
                    <span className={styles.slotPlay}><Play fill="currentColor" /></span>
                    <span className={styles.slotText}><strong>Original</strong><small>Your current sound</small></span>
                    <Wave data={LAB_PARENT_WAVEFORM} width={50} height={22} tone="amber" label="Waveform of the original sound" />
                    <i className={styles.slotSelected} />
                </Abs>
                {(['A', 'B', 'C'] as const).map((slot, i) => (
                    <Abs key={slot} x={[263, 487, 709][i]} y={55} w={[215, 213, 213][i]} h={54} className={styles.slot} style={{}}>
                        <span className={styles.slotText} data-muted="true"><strong>{slot}</strong><small>Not grown yet</small></span>
                        <Wave data={null} width={54} height={22} muted label={`Slot ${slot} has no sound yet`} />
                    </Abs>
                ))}
                <Abs x={383} y={121} w={104} h={35} className={styles.trayButton}><Play fill="currentColor" />Audition</Abs>
                <Abs x={503} y={121} w={119} h={35} className={styles.trayButton}><Sprout className={styles.green} />Plant seed</Abs>
                <Abs x={633} y={121} w={150} h={35} className={styles.trayButton}><AudioWaveform />Capture phrase</Abs>
                <Abs x={794} y={121} w={128} h={35} className={styles.applyButton}>Apply sound</Abs>
            </section>

            {/* ── Strudel chat ── */}
            <aside className={styles.panel} style={at(1238, 70, 422, 835)} data-g3d-region="chat">
                <Abs x={23} y={14} className={styles.chatTitle}><MessageSquare />Strudel chat</Abs>
                <Abs x={384} y={16} className={styles.iconButton}><Ellipsis /></Abs>
                <Abs x={0} y={52} w={422} h={1} className={styles.hairline} />
                <Abs x={19} y={65} w={104} h={30} className={styles.pill}><AudioLines />120 BPM</Abs>
                <Abs x={131} y={65} w={77} h={30} className={styles.pill}>C minor</Abs>
                <Abs x={218} y={65} w={74} h={30} className={styles.pill}><Guitar />Bass</Abs>
                <Abs x={41} y={134} w={30} h={30} className={styles.userAvatar}><User /></Abs>
                <Abs x={87} y={123} w={320} h={62} className={styles.userBubble}>Give this bass more sub punch and make it warmer.</Abs>
                <Abs x={19} y={204} w={36} h={36} className={styles.aiAvatar}><LogoMark /></Abs>
                <Abs x={68} y={209} className={styles.aiName}>StrudelAI</Abs>
                <Abs x={68} y={238} w={332} className={styles.aiText}>
                    I&apos;ve grown three variations with a deeper fundamental, warmer harmonics, and a softer release. Select a branch to explore the sound.
                </Abs>
                <Abs x={24} y={328} w={384} h={140} className={styles.patchCard}>
                    <span className={styles.cardPlay}><Play fill="currentColor" /></span>
                    <strong className={styles.patchName}>Warm Sub Square</strong>
                    <small className={styles.patchMeta}>BASS · C MINOR · 120 BPM</small>
                    <span className={styles.patchWave}><Wave data={LAB_CARD_WAVEFORM} width={110} height={34} label="Waveform of Warm Sub Square" /></span>
                    <span className={styles.cardAudition}><Play fill="currentColor" />Audition</span>
                    <span className={styles.cardApply}><Layers />Apply to Arrange</span>
                </Abs>
                <Abs x={14} y={762} w={394} h={58} className={styles.composer}>
                    <span>Describe how you want this sound to evolve…</span>
                    <Mic className={styles.composerMic} />
                    <b className={styles.send}><SendHorizontal /></b>
                </Abs>
            </aside>
        </div>
    );
}

function Meter({ lit, total = 10 }: { lit: number; total?: number }) {
    return <span className={styles.meter}>{Array.from({ length: total }, (_, i) => <i key={i} data-on={i < lit} data-hot={i >= total - 2} />)}</span>;
}

function LogoMark() {
    return (
        <svg viewBox="0 0 32 32" className={styles.logoSvg} aria-hidden="true">
            <path d="M23.5 6.5c-2-1.6-4.6-2.3-7.4-2-4.3.5-7 3.3-6.4 6.5.6 3.4 4.6 4.3 8.3 5.3 3.8 1 7 2.4 6.7 6-.3 3.8-4.6 6.4-9.6 6-2.8-.2-5.1-1.2-6.8-2.8" />
            <path d="M20 11.2c-1.2-.8-2.8-1.1-4.2-.9-1.9.3-2.9 1.4-2.6 2.5.4 1.3 2.3 1.7 4.4 2.3" opacity="0.75" />
            <path d="M12 20.8c1.3 1 3.1 1.4 4.8 1.1 2-.3 3.1-1.5 2.8-2.7" opacity="0.75" />
        </svg>
    );
}

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Headphones, Play, Square, Trash2, Upload, X } from 'lucide-react';
import { asFoundSound, LOOP_BARS, ownSoundFacts, ownSounds, type OwnSound } from '@/lib/audio/ownSounds';
import { previewSound } from '@/lib/audio/soundPreview';
import { openDjCueOutput, supportsDjCueOutput, type DjCueOutput } from '@/lib/dj/cueOutput';
import { getSampleAudioContext, initAudio } from '@/lib/strudel/engine';
import { findSounds, noteName, SOUND_TYPES, type FoundSound, type SoundType } from '@/lib/studio/soundFinder';
import styles from './SoundFinder.module.css';
import '@/styles/optical-key.css';

interface SoundFinderProps {
    /** The sound under the cursor in the code. Choosing another one replaces it. */
    replaces: string | null;
    musicPlaying: boolean;
    onUse: (sound: FoundSound) => void;
    /** The musician's own recordings, newest first, and what happened to the last file. */
    own: readonly OwnSound[];
    /** Quarter notes in a bar of the code. */
    barQuarters: number;
    ownNote: { text: string; ok: boolean } | null;
    onAddFiles: (files: File[]) => void;
    onUseOwn: (sound: OwnSound) => void;
    onClose: () => void;
}

const isWorkedOut = ({ name, type }: FoundSound) => type === 'synth' && !name.startsWith('gm_') || /^(?:white|pink|brown|crackle|sbd)$/.test(name);
const typeName = (type: SoundType) => type[0].toUpperCase() + type.slice(1);

export default function SoundFinder({ replaces, musicPlaying, onUse, own, barQuarters, ownNote, onAddFiles, onUseOwn, onClose }: SoundFinderProps) {
    const [query, setQuery] = useState('');
    const [type, setType] = useState<SoundType | ''>('');
    const [active, setActive] = useState<{ name: string; playing: boolean } | null>(null);
    const [states, setStates] = useState<Record<string, string>>({});
    const [headphones, setHeadphones] = useState<DjCueOutput | null>(null);
    const [message, setMessage] = useState('');
    const field = useRef<HTMLInputElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const running = useRef<AbortController | null>(null);
    const found = useMemo(() => findSounds(query, { type: type || undefined, limit: 40 }), [query, type]);
    const ownFound = own.filter(({ name }) => query.toLowerCase().split(/\s+/).every(word => name.includes(word)));
    const add = (files: File[]) => { setQuery(''); onAddFiles(files); };
    const blocked = musicPlaying && !headphones?.active;

    useEffect(() => { field.current?.focus(); }, []);
    useEffect(() => () => running.current?.abort(), []);
    useEffect(() => () => headphones?.close(), [headphones]);
    // Music that starts now would play over a preview on the same speakers.
    useEffect(() => { if (blocked) running.current?.abort(); }, [blocked]);

    const preview = async (sound: FoundSound) => {
        running.current?.abort();
        if (active?.name === sound.name) return setActive(null);
        const mine = running.current = new AbortController();
        setMessage('');
        setActive({ name: sound.name, playing: false });
        try {
            const loudness = await previewSound(sound, headphones, mine.signal, () => setActive({ name: sound.name, playing: true }));
            if (loudness !== null) setStates(all => ({ ...all, [sound.name]: `Ready, ${Math.round(loudness)} dB` }));
        } catch (error) {
            setStates(all => ({ ...all, [sound.name]: 'Can’t play' }));
            setMessage(`${sound.name}: ${error instanceof Error ? error.message : 'It could not be played.'}`);
        }
        if (running.current === mine) setActive(null);
    };
    const listenKey = (sound: FoundSound) => {
        const mine = active?.name === sound.name;
        return <button type="button" className={`optical-key ${mine && active.playing ? 'optical-key--alive' : 'optical-key--secondary'}`} disabled={blocked} onClick={() => preview(sound)} aria-label={`${mine ? 'Stop' : 'Preview'} ${sound.name}`}>
            {mine ? <Square size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
        </button>;
    };
    const chooseHeadphones = async () => {
        setMessage('');
        try {
            setHeadphones(await openDjCueOutput(initAudio().then(getSampleAudioContext), undefined, {
                onLost: () => { setHeadphones(null); setMessage('The headphones are gone. Choose them again.'); },
            }));
        } catch (error) { setMessage(error instanceof Error ? error.message : 'The headphones could not be opened.'); }
    };

    return (
        <section className={styles.finder} aria-label="Sound finder" data-sound-finder="true" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
            <header className={styles.header}>
                <h2>Sounds</h2>
                <button type="button" className="optical-key optical-key--secondary" aria-label="Close sounds" onClick={onClose}><X size={14} aria-hidden="true" /></button>
            </header>
            <div className={styles.search}>
                <input ref={field} type="search" value={query} maxLength={80} placeholder="Name, type or mood" aria-label="Search by name, type or mood" onChange={event => setQuery(event.target.value)} />
                <select value={type} aria-label="Type of sound" onChange={event => setType(event.target.value as SoundType | '')}>
                    <option value="">Any type</option>
                    {SOUND_TYPES.map(each => <option key={each} value={each}>{typeName(each)}</option>)}
                </select>
            </div>
            <div className={styles.body}>
                <section className={styles.own} aria-label="Your sounds" data-own-sounds="true"
                    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
                    onDrop={event => { event.preventDefault(); add([...event.dataTransfer.files]); }}>
                    <div className={styles.output}>
                        <span><strong>Your sounds.</strong> Drop a loop, a hit or a vocal here or on the code.</span>
                        <button type="button" className="optical-key optical-key--secondary" onClick={() => picker.current?.click()}><Upload size={14} aria-hidden="true" />Add file</button>
                        <input ref={picker} type="file" accept="audio/*" multiple hidden aria-label="Add sound files" onChange={event => { add([...event.target.files ?? []]); event.target.value = ''; }} />
                    </div>
                    {ownNote && <p className={ownNote.ok ? styles.hint : styles.message} role={ownNote.ok ? 'status' : 'alert'} data-own-note="true">{ownNote.text}</p>}
                    {ownFound.length > 0 && <ul className={styles.ownList}>
                        {ownFound.map(sound => (
                            <li key={sound.name} data-own-sound={sound.name}>
                                {listenKey(asFoundSound(sound))}
                                <span className={styles.about}>
                                    <strong>{sound.name}</strong>
                                    <select value={sound.bars ?? ''} aria-label={`How ${sound.name} plays`} title={ownSoundFacts(sound)} onChange={event => void ownSounds.setBars(sound.name, Number(event.target.value) || null)}>
                                        <option value="">Plays once</option>
                                        {LOOP_BARS.map(bars => <option key={bars} value={bars}>{bars} {bars > 1 ? 'bars' : 'bar'}, {Math.round(60 * barQuarters * bars / sound.seconds)} BPM</option>)}
                                    </select>
                                </span>
                                <button type="button" className="optical-key optical-key--secondary" onClick={() => onUseOwn(sound)} aria-label={replaces ? `Replace ${replaces} with ${sound.name}` : `Copy a line with ${sound.name}`}>{replaces ? 'Use' : 'Copy'}</button>
                                <button type="button" className="optical-key optical-key--secondary" onClick={() => void ownSounds.remove(sound.name)} aria-label={`Remove ${sound.name}`} title="Remove it from this browser"><Trash2 size={13} aria-hidden="true" /></button>
                            </li>
                        ))}
                    </ul>}
                </section>
                <div className={styles.output}>
                    <span>{headphones?.active ? 'Previews play on your headphones.' : musicPlaying ? (supportsDjCueOutput() ? 'Music is playing. Choose headphones to listen first.' : 'Previews wait until the music stops.') : 'Previews play on your speakers.'}</span>
                    {supportsDjCueOutput() && !headphones?.active && <button type="button" className="optical-key optical-key--secondary" onClick={chooseHeadphones}><Headphones size={14} aria-hidden="true" />Headphones</button>}
                </div>
                {message && <p className={styles.message} role="alert">{message}</p>}
                <ul className={styles.results} aria-label={query ? `Sounds for ${query}` : 'Sounds'}>
                    {found.map(sound => {
                        const mine = active?.name === sound.name;
                        return (
                            <li key={sound.name} data-sound={sound.name}>
                                {listenKey(sound)}
                                <span className={styles.about}>
                                    <strong>{sound.name}</strong>
                                    <small>{sound.about}</small>
                                    <small className={styles.facts}>
                                        {sound.range && <span>{sound.range.map(noteName).join(' to ')}</span>}
                                        <span data-sound-state="true">{mine && !active.playing ? 'Loading…' : states[sound.name] ?? (isWorkedOut(sound) ? 'Ready' : 'Loads when used')}</span>
                                    </small>
                                </span>
                                <button type="button" className="optical-key optical-key--secondary" onClick={() => onUse(sound)} aria-label={replaces ? `Replace ${replaces} with ${sound.name}` : `Copy a line with ${sound.name}`}>{replaces ? 'Use' : 'Copy'}</button>
                            </li>
                        );
                    })}
                    {!found.length && <li className={styles.none}>Nothing matches. Try one plain word, such as warm, latin or bass.</li>}
                </ul>
            </div>
            <p className={styles.hint}>{replaces ? <>Use puts the sound in place of <strong>{replaces}</strong>.</> : 'Copy gives you a line to paste. Put the cursor on a sound in the code to replace it.'}</p>
        </section>
    );
}

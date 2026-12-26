import { onTriggerSample, registerSound, soundMap } from 'superdough';
import type { FoundSound } from '../studio/soundFinder';

/** A recording the musician brought along. It stays in this browser. */
export type OwnSound = {
    name: string; seconds: number; addedAt: number;
    /** A loop fills this many bars at any tempo. Null for a hit or a phrase that plays once. */
    bars: number | null;
};
type Stored = OwnSound & { file: Blob };

export const LOOP_BARS = [1, 2, 4, 8, 16] as const;
const LONGEST_SECONDS = 300, LARGEST_FILE = 60_000_000, MOST_SOUNDS = 64;

/** `Vocal Chop (final).wav` becomes `my_vocal_chop_final`. A name that is taken gets a number. */
export function ownSoundName(file: string, taken: (name: string) => boolean): string {
    const plain = file.replace(/\.[a-z0-9]{2,5}$/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^my_/, '').slice(0, 30).replace(/_+$/, '') || 'sound';
    for (let number = 1; ; number++) {
        const name = `my_${plain}${number > 1 ? `_${number}` : ''}`;
        if (!taken(name)) return name;
    }
}

/**
 * The bars a recording fills if it is a loop. Its tempo is in the file's name, or its length is whole bars at a whole number
 * of beats per minute, as music programs export loops. Anything else plays once until the musician says otherwise.
 */
export function loopBars(seconds: number, file = '', barQuarters = 4): number | null {
    const minute = 60 * barQuarters;
    const named = Number(/(\d{2,3}(?:\.\d+)?)[\s_-]*bpm/i.exec(file)?.[1]);
    if (named >= 40 && named <= 240) return LOOP_BARS.find(count => Math.abs(seconds * named / minute / count - 1) < .04) ?? null;
    return LOOP_BARS.find(count => {
        const bpm = minute * count / seconds;
        return bpm >= 70 && bpm < 180 && Math.abs(bpm - Math.round(bpm)) < .03;
    }) ?? null;
}

/** One line of code that plays it. */
export const ownSoundLine = ({ name, bars }: OwnSound) => `s("${name}")${bars ? `.loopAt(${bars})` : ''}`;
export const ownSoundFacts = ({ seconds, bars }: OwnSound) => `${bars ? `Loop of ${bars} ${bars > 1 ? 'bars' : 'bar'}` : 'Plays once'}, ${seconds.toFixed(1)} s`;
/** The same sound as an entry of the sound finder, to listen to it. */
export const asFoundSound = (sound: OwnSound): FoundSound => ({ name: sound.name, type: 'breaks', about: ownSoundFacts(sound) });

function database(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('strudelai-own-sounds', 1);
        request.onupgradeneeded = () => { request.result.createObjectStore('sounds', { keyPath: 'name' }); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(Error('Another tab keeps the sounds locked.'));
    });
}
async function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await database();
    try {
        return await new Promise<T>((resolve, reject) => {
            const transaction = db.transaction('sounds', mode), request = work(transaction.objectStore('sounds'));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = transaction.onabort = () => reject(transaction.error ?? request.error);
        });
    } finally { db.close(); }
}

/** The musician's own sounds: kept in this browser, playable in Code by their names. It opens no audio context for the music. */
export class OwnSounds {
    private items: readonly OwnSound[] = [];
    private files = new Map<string, { file: Blob; url: string }>();
    private listeners = new Set<() => void>();
    private restored: Promise<void> | undefined;

    snapshot = () => this.items;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };
    /** Makes the sounds of earlier visits playable. */
    restore = () => this.restored ??= inStore<Stored[]>('readonly', store => store.getAll()).then(
        stored => { for (const { file, ...sound } of stored) if (!this.files.has(sound.name)) this.register(sound, file); this.changed(); },
        () => { /* This browser keeps nothing. New sounds then last as long as the page. */ },
    );

    /** Adds a file. `kept` is false when the browser can't store it beyond this visit. */
    async add(file: File, barQuarters = 4): Promise<{ sound: OwnSound; kept: boolean }> {
        await this.restore();
        if (file.size > LARGEST_FILE) throw Error(`${file.name} is too large. Files can have up to ${LARGEST_FILE / 1e6} MB.`);
        if (this.items.length >= MOST_SOUNDS) throw Error(`There is room for ${MOST_SOUNDS} sounds. Remove one first.`);
        const { duration } = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(await file.arrayBuffer()).catch(() => { throw Error(`${file.name} is not a sound this browser can read.`); });
        if (duration > LONGEST_SECONDS) throw Error(`${file.name} is longer than ${LONGEST_SECONDS / 60} minutes. Whole tracks belong on the DJ decks.`);
        const sound: OwnSound = { name: ownSoundName(file.name, name => name in soundMap.get()), seconds: duration, bars: loopBars(duration, file.name, barQuarters), addedAt: Date.now() };
        this.register(sound, file);
        this.changed();
        return { sound, kept: await this.keep(sound.name) };
    }
    async setBars(name: string, bars: number | null) {
        this.items = this.items.map(sound => sound.name === name ? { ...sound, bars } : sound);
        this.changed();
        return this.keep(name);
    }
    async remove(name: string) {
        const held = this.files.get(name);
        this.files.delete(name);
        this.items = this.items.filter(sound => sound.name !== name);
        soundMap.setKey(name, undefined);
        if (held) URL.revokeObjectURL(held.url);
        this.changed();
        await inStore('readwrite', store => store.delete(name)).catch(() => {});
    }

    private keep(name: string): Promise<boolean> {
        const sound = this.items.find(item => item.name === name), held = this.files.get(name);
        return sound && held ? inStore('readwrite', store => store.put({ ...sound, file: held.file })).then(() => true, () => false) : Promise.resolve(false);
    }
    private register(sound: OwnSound, file: Blob) {
        const url = URL.createObjectURL(file), bank = [url];
        this.files.set(sound.name, { file, url });
        this.items = [...this.items, sound].sort((a, b) => b.addedAt - a.addedAt);
        registerSound(sound.name,
            (time: number, value: Record<string, unknown>, onended: () => void) => onTriggerSample(time, value, onended, bank, (key: string) => key),
            { type: 'sample', samples: bank, tag: 'Your sounds' });
    }
    private changed() { for (const listener of this.listeners) listener(); }
}
export const ownSounds = new OwnSounds();

import type { CodeMixChannel, CodeMixerStrip } from '../audio/codePlaybackMixer';
import type { InstrumentType } from '@/types/sonic';
import type { LiveTakeSnapshot } from './liveTake';

export type TakeCheckReport = {
    verdict: 'pass' | 'warn' | 'fail';
    cuesApplied: number;
    cuesExpired: number;
    cuesTotal: number;
    maxLateMs: number;
    lateQueriesLastSec: number;
    peakDbfs: number | null;
    clipped: boolean;
    /** Null or missing when the browser could not count them for the whole take. */
    dropouts?: number | null;
    dropoutMs?: number | null;
    drumSampleStatus: 'idle' | 'samples' | 'fallback';
    checkedAt: number;
};

export type TakeStart = {
    takeId: string; source: string; bpm: number; bars: number; tailSeconds: number;
    sections: {bar: number; name: string}[]; mixer: Record<CodeMixChannel, CodeMixerStrip>;
    downbeatOffsetSeconds: number;
    startedAtMs?: number;
    downbeatAtMs?: number;
    endedAtMs?: number;
    finalMix?: Partial<Record<InstrumentType, number>>;
};
export type TakeLog = LiveTakeSnapshot & { version: 1; start?: TakeStart; checkReport?: TakeCheckReport };
export type TakeExtraMedia = {
    audioBytes?: number;
    durationSec?: number;
    wavAudio?: Blob | null;
    wavFilename?: string;
    wavBytes?: number;
    videoBlob?: Blob | null;
    videoFilename?: string;
    videoBytes?: number;
};
export type TakeFiles = { log: TakeLog; audio: Blob | null; filename: string } & TakeExtraMedia;
export type TakeSummary = {
    room: string;
    takeId: string;
    savedAt: number;
    filename: string;
    audioBytes?: number;
    durationSec?: number;
    wavFilename?: string;
    wavBytes?: number;
    videoFilename?: string;
    videoBytes?: number;
};

const directory = 'takes';
const files = 'files';
let connection: Promise<IDBDatabase> | undefined;

function database() {
    if (!connection) {
        connection = new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('strudelai-recorded-takes', 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                db.createObjectStore(directory, {keyPath:['room','takeId']}).createIndex('room','room');
                db.createObjectStore(files);
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => { db.close(); connection = undefined; };
                resolve(db);
            };
        }).catch(error => { connection = undefined; throw error; });
    }
    return connection;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

/** Store the original audio and its final receipt log in one IndexedDB transaction.
 * Only the small directory is read when the panel opens. */
export class TakeArchive {
    private temporary = new Map<string, TakeFiles>();
    private items: TakeSummary[] = [];
    private listeners = new Set<() => void>();
    constructor(private readonly room: string) {}
    snapshot = () => this.items;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };
    isTemporary(id: string) { return this.temporary.has(id); }
    private update(entries: TakeSummary[]) {
        const byId = new Map(this.items.map(item => [item.takeId, item]));
        for (const entry of entries) byId.set(entry.takeId, entry);
        this.items = Array.from(byId.values()).sort((a,b) => b.savedAt-a.savedAt || b.takeId.localeCompare(a.takeId));
        this.listeners.forEach(listener => listener());
    }
    async restore(previous?: TakeLog) {
        try {
            const db = await database();
            const store = db.transaction(directory).objectStore(directory);
            this.update(await result<TakeSummary[]>(store.index('room').getAll(this.room)));
        } catch { /* Completed takes can still be downloaded during this visit. */ }
        if (previous && !this.items.some(item => item.takeId === previous.takeId)) {
            await this.save(previous, null, '');
        }
    }
    async save(log: TakeLog, audio: Blob | null, filename: string, extras: TakeExtraMedia = {}) {
        const id = log.takeId;
        const key = [this.room,id];
        const audioBytes = extras.audioBytes ?? (audio ? audio.size : undefined);
        const wavBytes = extras.wavBytes ?? (extras.wavAudio ? extras.wavAudio.size : undefined);
        const videoBytes = extras.videoBytes ?? (extras.videoBlob ? extras.videoBlob.size : undefined);
        const durationSec = extras.durationSec ?? (log.elapsedSeconds > 0 ? Math.round(log.elapsedSeconds * 10) / 10 : undefined);
        const summary: TakeSummary = {
            room:this.room,
            takeId:id,
            savedAt:Date.now(),
            filename,
            ...(audioBytes !== undefined ? { audioBytes } : {}),
            ...(durationSec !== undefined ? { durationSec } : {}),
            ...(extras.wavFilename ? { wavFilename: extras.wavFilename, ...(wavBytes !== undefined ? { wavBytes } : {}) } : {}),
            ...(extras.videoFilename ? { videoFilename: extras.videoFilename, ...(videoBytes !== undefined ? { videoBytes } : {}) } : {}),
        };
        const data: TakeFiles = {
            log,
            audio,
            filename,
            ...extras,
            ...(audioBytes !== undefined ? { audioBytes } : {}),
            ...(wavBytes !== undefined ? { wavBytes } : {}),
            ...(videoBytes !== undefined ? { videoBytes } : {}),
            ...(durationSec !== undefined ? { durationSec } : {}),
        };
        try {
            const db = await database();
            await new Promise<void>((resolve, reject) => {
                const transaction = db.transaction([directory, files], 'readwrite');
                transaction.oncomplete = () => resolve();
                transaction.onabort = () => reject(transaction.error);
                const index = transaction.objectStore(directory);
                const persist = () => {
                    index.put(summary);
                    transaction.objectStore(files).put(data, key);
                };
                if (audio) persist();
                else {
                    // A legacy log must never overwrite a master another tab has already saved.
                    const request = index.get(key);
                    request.onsuccess = () => {
                        if (request.result) Object.assign(summary, request.result);
                        else persist();
                    };
                }
            });
            this.temporary.delete(id);
        } catch {
            this.temporary.set(id,data);
        }
        this.update([summary]);
    }
    async get(id: string): Promise<TakeFiles> {
        const cached = this.temporary.get(id);
        if (cached) return cached;
        const db = await database();
        const value = await result<TakeFiles | undefined>(db.transaction(files).objectStore(files).get([this.room,id]));
        if (!value) throw Error('This take is no longer in browser storage.');
        return value;
    }
}

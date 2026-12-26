import { z } from 'zod';
import { catalogSchema, emptyCatalog, type VoiceCatalog } from './takeEdits';

export const documentSchema = z.object({
    version: z.literal(1), revision: z.number().int().nonnegative(), catalog: catalogSchema,
    undo: z.array(catalogSchema).max(24), redo: z.array(catalogSchema).max(24),
});
export type VoiceDocument = z.infer<typeof documentSchema>;
export const emptyDocument = (): VoiceDocument => ({ version: 1, revision: 0, catalog: emptyCatalog(), undo: [], redo: [] });
export function commitCatalog(doc: VoiceDocument, catalog: VoiceCatalog): VoiceDocument {
    return { ...doc, revision: doc.revision + 1, catalog, undo: [...doc.undo.slice(-23), doc.catalog], redo: [] };
}
export function stepHistory(doc: VoiceDocument, key: 'undo' | 'redo'): VoiceDocument {
    const stack = doc[key];
    const target = stack.at(-1);
    if (!target) return doc;
    const other = key === 'undo' ? 'redo' : 'undo';
    return { ...doc, revision: doc.revision + 1, catalog: target, [key]: stack.slice(0, -1), [other]: [...doc[other].slice(-23), doc.catalog] };
}

let connection: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
    if (connection) return connection;
    connection = new Promise((resolve, reject) => {
        const request = indexedDB.open('strudel-voice-projects', 1);
        request.onupgradeneeded = () => {
            for (const name of ['projects', 'media', 'drafts']) request.result.createObjectStore(name);
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); connection = undefined; };
            resolve(db);
        };
        request.onerror = () => { connection = undefined; reject(request.error); };
    });
    return connection;
}
function read<T>(request: IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
function finished(tx: IDBTransaction) {
    return new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? Error('The Voice project could not be saved.'));
    });
}
export async function loadVoiceDocument(project: string): Promise<VoiceDocument> {
    const db = await database();
    const raw = await read(db.transaction('projects').objectStore('projects').get(project));
    return raw === undefined ? emptyDocument() : documentSchema.parse(raw);
}
export async function getVoiceMedia(project: string, id: string): Promise<Blob> {
    const db = await database();
    const result = await read(db.transaction('media').objectStore('media').get([project, id]));
    if (!(result instanceof Blob)) throw Error('Audio is missing. Delete this take and record or import it again.');
    return result;
}
/** Save the list of takes and their original audio together, or neither. */
export async function saveVoiceDocument(project: string, previousRevision: number, next: VoiceDocument, media: Map<string, Blob> = new Map()) {
    const db = await database();
    const tx = db.transaction(['projects', 'media'], 'readwrite');
    const completion = finished(tx);
    const store = tx.objectStore('projects');
    const existing = await read(store.get(project)) as VoiceDocument | undefined;
    if ((existing?.revision ?? 0) !== previousRevision) {
        tx.abort(); await completion.catch(() => {});
        throw Error('This project changed in another tab. Reopen it to use the saved revision.');
    }
    store.put(next, project);
    const files = tx.objectStore('media');
    for (const [id, blob] of media) files.put(blob, [project, id]);
    // Drop recordings that no take and no undo or redo step uses any more.
    if (existing) {
        const keep = new Set(originalIds(next));
        for (const old of originalIds(existing)) if (!keep.has(old)) files.delete([project, old]);
    }
    await completion;
}
function originalIds(doc: VoiceDocument) {
    return new Set([doc.catalog, ...doc.undo, ...doc.redo].flatMap(c => c.takes.map(t => t.sourceId)));
}

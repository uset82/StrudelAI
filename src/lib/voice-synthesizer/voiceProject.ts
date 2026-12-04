import { z } from 'zod';
import { catalogSchema, emptyCatalog, type VoiceCatalog } from './takeEdits';
import { exportArrangementProjectJson, parseArrangementProjectJson } from '@/lib/arrangement/arrangementExport';
import type { ArrangementState } from '@/types/sonic';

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
    if (!(result instanceof Blob)) throw Error('Audio is missing. Restore the portable Voice project containing the take.');
    return result;
}
export async function getVoiceDrafts(project: string): Promise<unknown> {
    return read((await database()).transaction('drafts').objectStore('drafts').get(project));
}
export async function putVoiceDrafts(project: string, drafts: unknown) {
    const tx = (await database()).transaction('drafts', 'readwrite');
    tx.objectStore('drafts').put(drafts, project);
    await finished(tx);
}
export async function putVoiceMedia(project: string, id: string, blob: Blob) {
    const tx = (await database()).transaction('media', 'readwrite');
    tx.objectStore('media').put(blob, [project, id]);
    await finished(tx);
}
/** Commit the catalog, original bytes and imported draft settings together or roll everything back. */
export async function saveVoiceDocument(project: string, previousRevision: number, next: VoiceDocument, media: Map<string, Blob> = new Map(), drafts?: unknown) {
    const db = await database();
    const tx = db.transaction(['projects', 'media', 'drafts'], 'readwrite');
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
    if (drafts !== undefined) tx.objectStore('drafts').put(drafts, project);
    // Drop originals no longer reachable through any undo/redo snapshot. Printed Arrange assets are independent.
    if (existing) {
        const keep = new Set(originalIds(next));
        for (const old of originalIds(existing)) if (!keep.has(old)) files.delete([project, old]);
    }
    await completion;
}
function originalIds(doc: VoiceDocument) {
    return new Set([doc.catalog, ...doc.undo, ...doc.redo].flatMap(c => c.takes.map(t => t.sourceId)));
}
const assetIds = (arrangement: ArrangementState) => arrangement.groups.flatMap(group =>
    group.lanes.flatMap(lane => lane.clips.flatMap(clip => clip.audioAssetId ? [clip.audioAssetId] : [])));
const SIGNATURE = 'AETHV001';
const MAX_HEADER = 16 * 1024 * 1024;
const MAX_AUDIO = 512 * 1024 * 1024;
const mediaSchema = z.object({ id: z.string().min(1).max(120), type: z.string().max(96), size: z.number().int().positive().max(MAX_AUDIO), hash: z.string().regex(/^[a-f0-9]{64}$/) });
const bundleSchema = z.object({
    document: documentSchema, arrangement: z.string().max(4_194_304), drafts: z.unknown(), media: z.array(mediaSchema).max(1024),
});
async function digest(blob: Blob) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
}
/** Length-prefixed manifest followed by independent binary blobs. Headers can be checked without reading all media. */
export async function exportVoiceBundle(project: string, doc: VoiceDocument, arrangement: ArrangementState, drafts: unknown) {
    const ids = new Set([...originalIds(doc), ...assetIds(arrangement)]);
    const blobs: Blob[] = [];
    const media: z.infer<typeof mediaSchema>[] = [];
    for (const id of ids) {
        const blob = await getVoiceMedia(project, id);
        if (blob.size > MAX_AUDIO) throw Error('An audio asset exceeds the portable file size limit.');
        media.push({ id, size: blob.size, type: blob.type, hash: await digest(blob) }); blobs.push(blob);
    }
    const manifest = new TextEncoder().encode(JSON.stringify({ document: doc, arrangement: exportArrangementProjectJson(arrangement, project), drafts, media }));
    if (manifest.byteLength > MAX_HEADER) throw Error('The project manifest is too large.');
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, manifest.byteLength, true);
    return new Blob([SIGNATURE, length, manifest, ...blobs], { type: 'application/octet-stream' });
}
export async function parseVoiceBundle(file: Blob) {
    if (file.size < 12 || (await file.slice(0, 8).text()) !== SIGNATURE) throw Error('Choose a portable Voice Lab project.');
    const size = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true);
    if (size < 1 || size > MAX_HEADER || size + 12 > file.size) throw Error('Invalid Voice project header.');
    let offset = 12 + size;
    const manifest = bundleSchema.parse(JSON.parse(await file.slice(12, offset).text()));
    const arrangement = parseArrangementProjectJson(manifest.arrangement);
    if (!arrangement.ok) throw Error(arrangement.error);
    const required = new Set([...originalIds(manifest.document), ...assetIds(arrangement.arrangement)]);
    if (required.size !== manifest.media.length || manifest.media.reduce((n, m) => n + m.size, offset) !== file.size) throw Error('Incomplete Voice project media.');
    const media = new Map<string, Blob>();
    for (const item of manifest.media) {
        if (!required.delete(item.id)) throw Error('Duplicate or unexpected Voice media.');
        const blob = file.slice(offset, offset + item.size, item.type);
        offset += item.size;
        if (await digest(blob) !== item.hash) throw Error('Voice project audio failed its integrity check.');
        media.set(item.id, blob);
    }
    return { document: manifest.document, arrangement: arrangement.arrangement, drafts: manifest.drafts, media };
}

export interface CodeDraft {
    id: string;
    label: string;
    source: string;
    bpm?: number;
    revision?: number;
}

interface RoomDrafts {
    items: CodeDraft[];
    active: string;
}

export function codeDraftRevision(draft?: CodeDraft) {
    const revision = draft?.revision;
    return typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
}

export function readRoomDrafts(prefix: string, read: (key: string) => string | null): RoomDrafts {
    try {
        const data = JSON.parse(read(prefix + 'drafts') || 'null');
        if (Array.isArray(data?.items) && data.items.every((d: CodeDraft | null) =>
            d && typeof d.id === 'string' && typeof d.source === 'string' && typeof d.label === 'string')) {
            return { items: data.items, active: data.items.some((d: CodeDraft) => d.id === data.active) ? data.active : 'workspace' };
        }
    } catch { /* Try drafts saved by the previous studio. */ }
    const items: CodeDraft[] = [];
    for (const [id, label] of [['workspace', 'Workspace draft'], ['demo', 'Demo draft']]) {
        const source = read(prefix + id);
        if (source !== null) items.push({ id, label, source });
    }
    return { items, active: items.some(d => d.id === 'demo') && read(prefix + 'active') === 'demo' ? 'demo' : 'workspace' };
}

export function editRoomDraft(drafts: RoomDrafts, source: string): RoomDrafts {
    const active = drafts.items.some(d => d.id === drafts.active) ? drafts.active : 'workspace';
    const existing = drafts.items.some(d => d.id === active);
    const items = existing ? drafts.items.map(d => d.id === active ? { ...d, source, revision: codeDraftRevision(d) + 1 } : d)
        : [...drafts.items, { id: 'workspace', label: 'Workspace draft', source, revision: 1 }];
    return { items, active };
}

export function openHomeTake(drafts: RoomDrafts, workspaceSource: string, source: string, bpm?: number): RoomDrafts {
    const items = [...drafts.items];
    if (!items.some(d => d.id === 'workspace')) items.unshift({ id: 'workspace', label: 'Workspace draft', source: workspaceSource, revision: 0 });
    const match = items.find(d => d.id !== 'workspace' && d.source === source && d.bpm === bpm);
    if (match) return { items, active: match.id };
    const count = items.filter(d => d.id.startsWith('take-')).length + 1;
    const id = 'take-' + count;
    items.push({ id, label: count === 1 ? 'Incoming draft' : 'Incoming draft ' + count, source, bpm, revision: 0 });
    return { items, active: id };
}

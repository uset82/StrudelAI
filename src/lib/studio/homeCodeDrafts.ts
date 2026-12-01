export interface CodeDraft {
    id: string;
    label: string;
    source: string;
    bpm?: number;
}

interface RoomDrafts {
    items: CodeDraft[];
    active: string;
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
    const existing = drafts.items.some(d => d.id === drafts.active);
    const items = existing ? drafts.items.map(d => d.id === drafts.active ? { ...d, source } : d)
        : [...drafts.items, { id: 'workspace', label: 'Workspace draft', source }];
    return { ...drafts, items };
}

export function openHomeTake(drafts: RoomDrafts, workspaceSource: string, source: string, bpm?: number): RoomDrafts {
    const items = [...drafts.items];
    if (!items.some(d => d.id === 'workspace')) items.unshift({ id: 'workspace', label: 'Workspace draft', source: workspaceSource });
    const match = items.find(d => d.id !== 'workspace' && d.source === source && d.bpm === bpm);
    if (match) return { items, active: match.id };
    const count = items.filter(d => d.id.startsWith('take-')).length + 1;
    const id = 'take-' + count;
    items.push({ id, label: count === 1 ? 'Incoming draft' : 'Incoming draft ' + count, source, bpm });
    return { items, active: id };
}

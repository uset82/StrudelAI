import { randomUUID } from 'node:crypto';
import { open, lstat, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createStudioProject, dispatchStudioCommand, parseStudioProject, STUDIO_TOOLS, type StudioProject } from '../src/lib/studio/commands';

export const MAX_JSON_BYTES = 4 * 1024 * 1024;

export class StudioLocalError extends Error {
    constructor(readonly code: string, message: string, readonly exitCode = 2) {
        super(message);
    }
}

export function decodeJson(text: string, label: string) {
    try {
        return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
    } catch {
        throw new StudioLocalError('invalid_json', `${label} must contain valid JSON.`);
    }
}

export async function readBoundedFile(file: string, label: string) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new StudioLocalError('invalid_file', `${label} must be a regular file.`);
    }
    if (stat.size > MAX_JSON_BYTES) throw new StudioLocalError('file_limit', `${label} exceeds the 4 MiB limit.`);
    const handle = await open(file, 'r');
    try {
        const buffer = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        if (offset > stat.size) throw new StudioLocalError('file_changed', `${label} changed while being read.`);
        return buffer.toString('utf8', 0, offset);
    } finally {
        await handle.close();
    }
}

function hasErrorCode(error: unknown, code: string) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

async function readProject(file?: string) {
    if (!file) return createStudioProject();
    let text: string;
    try {
        text = await readBoundedFile(file, 'Project file');
    } catch (error) {
        if (hasErrorCode(error, 'ENOENT')) return createStudioProject();
        throw error;
    }
    const snapshot = decodeJson(text, 'Project file');
    try {
        return parseStudioProject(snapshot);
    } catch {
        throw new StudioLocalError('invalid_project', 'Project file is not a supported Studio snapshot.');
    }
}

async function writeProject(file: string, project: StudioProject) {
    const text = `${JSON.stringify(project, null, 2)}\n`;
    if (Buffer.byteLength(text) > MAX_JSON_BYTES) {
        throw new StudioLocalError('file_limit', 'Updated project exceeds the 4 MiB limit.');
    }
    const temporary = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', 0o600);
    try {
        try {
            await handle.writeFile(text, 'utf8');
            await handle.sync();
        } finally {
            await handle.close();
        }
        await rename(temporary, file);
    } finally {
        await unlink(temporary).catch((error: unknown) => {
            if (!hasErrorCode(error, 'ENOENT')) throw error;
        });
    }
}

async function withWriterLock<T>(file: string, action: () => Promise<T>): Promise<T> {
    const lockFile = `${file}.lock`;
    let lock: Awaited<ReturnType<typeof open>>;
    try {
        lock = await open(lockFile, 'wx', 0o600);
    } catch (error) {
        if (hasErrorCode(error, 'EEXIST')) {
            throw new StudioLocalError('project_busy', 'Project has an active writer lock. Retry after the other local writer exits.', 1);
        }
        throw error;
    }
    try {
        return await action();
    } finally {
        try {
            await lock.close();
        } finally {
            await unlink(lockFile);
        }
    }
}

export async function runLocalStudioCommand(commandId: string, args: unknown, options: { file?: string; writable: boolean }) {
    const tool = STUDIO_TOOLS.find(({ id }) => id === commandId);
    if (!tool) throw new StudioLocalError('unknown_tool', 'No tool with that ID exists.');
    if (tool.mutates && !options.writable) throw new StudioLocalError('read_only', 'This session does not allow project mutations.', 1);
    if (tool.mutates && !options.file) throw new StudioLocalError('project_required', 'Use --file project.json to persist a project mutation.');
    const isolated = commandId === 'test_list' || commandId === 'test_run' || commandId === 'dj_list_downloads';
    const filePath = !isolated && options.file ? resolve(options.file) : undefined;
    const run = async () => {
        const project = await readProject(filePath);
        const { project: next, ...reply } = dispatchStudioCommand(project, commandId, args);
        if (reply.ok && tool.mutates && filePath && next !== project) await writeProject(filePath, next);
        return reply;
    };
    return tool.mutates && filePath ? withWriterLock(filePath, run) : run();
}

import './studio-stdio';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from '../src/lib/studio/commands';
import { decodeJson, MAX_JSON_BYTES, readBoundedFile, runLocalStudioCommand, StudioLocalError as CliError } from './studio-local-project';
import { createStudioLiveClient } from './studio-live-client';
import { listStudioBrowserScenarios, parseStudioBrowserOrigin, runStudioBrowserScenario } from './studio-browser-scenarios';

const CODE_ACTIONS: Record<string, string> = {
    read: 'code_read',
    check: 'code_check',
    patch: 'code_patch',
    apply: 'code_apply',
    undo: 'code_undo',
    redo: 'code_redo',
    discard: 'code_discard',
};

const help = [
    'studio doctor',
    'studio tools list | tools describe <id>',
    'studio session inspect [--file project.json]',
    'studio code read|check|patch|apply|undo|redo|discard [--file project.json] [--input args.json|-]',
    'studio call <id> [--file project.json] [--input args.json|-]',
    'studio call <id> --live-session <id> [--write] [--input args.json|-] (requires STUDIO_PAIRING_TOKEN)',
    'studio test list | test run <scenario-id>',
    'studio test browser <scenario-id> --url http://127.0.0.1:3000',
];

function parseArgs(argv: string[]) {
    let file: string | undefined;
    let input: string | undefined;
    let session: string | undefined;
    let url: string | undefined;
    let write = false;
    const words: string[] = [];
    for (let i = 0; i < argv.length; i += 1) {
        const word = argv[i];
        if (word === '--write' && !write) {
            write = true;
        } else if (word === '--write') {
            throw new CliError('usage', '--write was supplied more than once.');
        } else if (word === '--file' || word === '--input' || word === '--live-session' || word === '--url') {
            const value = argv[++i];
            if (!value || value.startsWith('--') || (word === '--file' && value === '-')) {
                throw new CliError('usage', `Expected a value after ${word}.`);
            }
            if (word === '--file' && file === undefined) file = value;
            else if (word === '--input' && input === undefined) input = value;
            else if (word === '--live-session' && session === undefined) session = value;
            else if (word === '--url' && url === undefined) url = value;
            else throw new CliError('usage', `${word} was supplied more than once.`);
        } else if (word.startsWith('--') && word !== '--help') {
            throw new CliError('usage', `Unknown option ${word}.`);
        } else {
            words.push(word);
        }
    }
    return { file, input, session, url, write, words };
}

async function readInput(input: string | undefined, readImplicit: boolean) {
    if (input && input !== '-') return decodeJson(await readBoundedFile(input, 'Command input'), 'Command input');
    if (!input && (!readImplicit || process.stdin.isTTY)) return {};
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
        const byteChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += byteChunk.length;
        if (bytes > MAX_JSON_BYTES) throw new CliError('file_limit', 'Command input exceeds the 4 MiB limit.');
        chunks.push(byteChunk);
    }
    if (bytes === 0 && input !== '-') return {};
    return decodeJson(Buffer.concat(chunks).toString('utf8'), 'Command input');
}

async function main(argv: string[]) {
    const { file, input, session, url, write, words } = parseArgs(argv);
    const [group, name, item] = words;
    if (words.length === 0 || group === '--help' || group === 'help') {
        return { ok: true, result: { usage: help } };
    }
    if ((session && file) || (write && !session)) {
        throw new CliError('usage', 'Use --live-session without --file. The --write flag grants proposal requests only in live mode.');
    }
    if (url && !(group === 'test' && name === 'browser')) throw new CliError('usage', '--url is used only for test browser.');
    if (group === 'test' && (file || input || session || write)) {
        throw new CliError('usage', 'Tests use disposable fixtures, not a project file or paired session.');
    }
    const live = session ? createStudioLiveClient(session, process.env.STUDIO_PAIRING_TOKEN, write) : null;
    const tools = live?.tools ?? STUDIO_TOOLS;
    const isReadonlyCommand = group !== 'session' && group !== 'code' && group !== 'call';
    if (isReadonlyCommand && (file || input)) {
        throw new CliError('usage', 'This command does not use --file or --input.');
    }
    if (group === 'doctor' && words.length === 1) {
        return {
            ok: true,
            result: {
                mode: live ? 'paired_loopback' : 'local',
                node: process.version,
                projectVersion: createStudioProject().version,
                tools: tools.length,
                providerRequired: false,
                browserAudio: live ? 'not accessible' : 'not connected',
            },
        };
    }
    if (group === 'tools' && name === 'list' && words.length === 2) {
        return { ok: true, result: { tools } };
    }
    if (group === 'tools' && name === 'describe' && words.length === 3) {
        const tool = tools.find(({ id }) => id === item);
        if (!tool) throw new CliError('unknown_tool', 'No tool with that ID exists.');
        return { ok: true, result: { tool } };
    }
    if (group === 'test' && name === 'list' && words.length === 2) {
        const reply = dispatchStudioCommand(createStudioProject(), 'test_list', {});
        if (!reply.ok) throw new CliError(reply.error.code, reply.error.message, 1);
        return { ok: true, result: { ...reply.result, browserScenarios: listStudioBrowserScenarios() } };
    }
    if (group === 'test' && name === 'run' && item && words.length === 3) {
        const reply = dispatchStudioCommand(createStudioProject(), 'test_run', { scenarioId: item, target: 'isolated' });
        if (!reply.ok) throw new CliError('invalid_input', 'Unknown isolated scenario. Check studio test list.', 2);
        if (reply.result.status === 'failed') process.exitCode = 1;
        return { ok: true, result: reply.result };
    }
    if (group === 'test' && name === 'browser' && item && url && words.length === 3) {
        const list = listStudioBrowserScenarios();
        if (!list.some(({ id }) => id === item)) throw new CliError('invalid_input', 'Unknown browser scenario. Check studio test list.', 2);
        const origin = parseStudioBrowserOrigin(url);
        if (!origin) throw new CliError('invalid_input', 'Use an exact local HTTP origin such as http://127.0.0.1:3000.', 2);
        const result = await runStudioBrowserScenario(item, origin);
        process.exitCode = result.status === 'passed' ? 0 : result.status === 'skipped' ? 3 : 1;
        return { ok: true, result };
    }
    const commandId = group === 'code' && words.length === 2 && Object.hasOwn(CODE_ACTIONS, name)
        ? CODE_ACTIONS[name]
        : group === 'session' && name === 'inspect' && words.length === 2
            ? 'studio_status'
            : group === 'call' && words.length === 2
                ? name
                : null;
    if (!commandId) throw new CliError('usage', 'Invalid command. Use studio --help for examples.');
    const tool = tools.find(({ id }) => id === commandId);
    if (!tool) throw new CliError('unknown_tool', 'No tool with that ID exists.');
    if (!live && tool.mutates && !file) throw new CliError('project_required', 'Use --file project.json to persist a project mutation.');
    const noArgs = ['studio_status', 'test_list', 'mixer_inspect', 'arrange_inspect', 'ssnn_inspect', 'voice_inspect', 'ssnn_list_presets', 'ssnn_list_genes', 'voice_list_presets', 'dj_list_demo_tracks', 'dj_list_downloads'];
    const args = await readInput(input, !noArgs.includes(commandId));
    if (live && (typeof args !== 'object' || args === null || Array.isArray(args))) {
        throw new CliError('invalid_input', 'Live tool arguments must be a JSON object.');
    }
    const reply = live ? await live.run(commandId, args as Record<string, unknown>)
        : await runLocalStudioCommand(commandId, args, { file, writable: true });
    if (!reply.ok) process.exitCode = reply.error.code === 'invalid_input' ? 2 : 1;
    else if (commandId === 'test_run' && reply.result.status === 'failed') process.exitCode = 1;
    return reply;
}

main(process.argv.slice(2)).then((response) => {
    process.stdout.write(`${JSON.stringify(response)}\n`);
}).catch((error: unknown) => {
    const failure = error instanceof CliError
        ? error
        : new CliError('io_error', 'Unable to access the requested project or input. Check that the path is writable and its directory exists.', 1);
    process.stderr.write(`${failure.message}\n`);
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code: failure.code, message: failure.message } })}\n`);
    process.exitCode = failure.exitCode;
});

import { parseArgs } from 'node:util';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { STUDIO_TOOLS } from '../src/lib/studio/commands';
import { MAX_JSON_BYTES, runLocalStudioCommand, StudioLocalError } from './studio-local-project';
import { createStudioLiveClient } from './studio-live-client';

async function main() {
    const { values } = parseArgs({
        options: {
            file: { type: 'string' },
            write: { type: 'boolean', default: false },
            'live-session': { type: 'string' },
        },
    });
    if (values.file === '-' || (values.write && !values.file && !values['live-session']) || (values.file && values['live-session'])) {
        throw new StudioLocalError('project_required', 'Use --write with one explicit --file project.json.');
    }
    const writable = values.write === true;
    const live = values['live-session'] ? createStudioLiveClient(values['live-session'], process.env.STUDIO_PAIRING_TOKEN, writable) : null;
    const localTools = live?.tools ?? STUDIO_TOOLS.filter((tool) => !tool.mutates || writable);
    const server = new Server(
        { name: 'strudel-studio-local', version: '0.1.0' },
        {
            capabilities: { tools: {} },
            instructions: live
                ? 'Read the paired local browser project or propose a draft for review. Cannot apply, play, or control any online session.'
                : 'Works only on a local Studio project snapshot selected in the server launch arguments. This server never operates browser playback or an online studio session.',
        },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: localTools.map(({ id, title, description, inputSchema, mutates }) => ({
            name: id,
            title,
            description,
            inputSchema: { ...inputSchema, type: 'object' as const },
            annotations: { readOnlyHint: !mutates, openWorldHint: false },
        })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        if (!localTools.some(({ id }) => id === params.name)) {
            throw new McpError(ErrorCode.InvalidParams, 'This tool is not available in the local session.');
        }
        const args = params.arguments ?? {};
        if (Buffer.byteLength(JSON.stringify(args)) > MAX_JSON_BYTES) {
            throw new McpError(ErrorCode.InvalidParams, 'Tool input exceeds the 4 MiB limit.');
        }
        try {
            const reply = live
                ? await live.run(params.name, args)
                : await runLocalStudioCommand(params.name, args, { file: values.file, writable });
            return {
                content: [{ type: 'text' as const, text: JSON.stringify(reply) }],
                structuredContent: reply,
                isError: !reply.ok,
            };
        } catch (error) {
            const failure = error instanceof StudioLocalError
                ? { code: error.code, message: error.message }
                : { code: 'io_error', message: 'Unable to access the configured local project.' };
            return {
                content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: failure }) }],
                structuredContent: { ok: false, error: failure },
                isError: true,
            };
        }
    });
    await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof StudioLocalError ? error.message : 'Could not start local Studio MCP. Check --file, --live-session and --write options.'}\n`);
    process.exitCode = 2;
});

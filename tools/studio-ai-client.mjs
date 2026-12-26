// An AI client of the studio's own MCP server, for browser tests. It needs a server with AETHER_HOSTED_PAIRING=1
// (a local dev server). The page belongs to a throwaway room of the test, so the test itself may approve the pairing there.
import assert from 'node:assert/strict';

export const isHosted = async origin => (await (await fetch(origin + '/api/studio/capabilities')).json()).hostedPairing === 'enabled';

/** Pairs with the open Code page and turns Performer mode on. */
export async function pairPerformer(page, origin, name) {
    let session, calls = 0;
    async function rpc(method, params) {
        const reply = await fetch(origin + '/api/studio/v1/mcp', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...session && { 'mcp-session-id': session } },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++calls, method, params }),
        });
        session = reply.headers.get('mcp-session-id') ?? session;
        const text = await reply.text(), { error, result } = JSON.parse(text.split(/\r?\n/).filter(line => line.startsWith('data:')).at(-1)?.slice(5) ?? text);
        if (error) throw Error(`${method}: ${error.message}`);
        return result;
    }
    async function tool(tool, args = {}) {
        const { isError, structuredContent } = await rpc('tools/call', { name: tool, arguments: args });
        assert.ok(!isError, `${tool}: ${JSON.stringify(structuredContent)}`);
        return structuredContent;
    }
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name, version: '1' } });
    const { requestId } = await tool('hosted_pair_request', { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 5, clientLabel: name });
    await page.locator(`[data-ide-pair-performer-toggle="${requestId}"]`).check({ timeout: 20_000 });
    await page.locator(`[data-ide-pair-approve="${requestId}"]`).click();
    assert.equal((await tool('hosted_pair_request', { requestId, waitMs: 8000 })).status, 'approved');
    await page.locator('[data-performer-banner]').waitFor({ timeout: 10_000 });
    return { rpc, tool,
        /** Waits until a command has taken effect, or is refused. */
        async outcome(requestId) {
            for (let i = 0; ; i++) {
                const receipt = await tool('hosted_command_status', { requestId });
                if (['applied', 'completed', 'expired', 'rejected', 'cancelled'].includes(receipt.status) || i > 40) return receipt;
                await page.waitForTimeout(500);
            }
        } };
}

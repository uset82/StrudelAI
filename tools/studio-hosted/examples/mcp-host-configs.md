# Hosted Studio MCP — host configs for each IDE / agent client

Contract `1.4` (32 tools). The stdio bridge (`tools/studio-hosted/mcp-server.mjs`) auto-detects a
real hosted `/api/studio/v1/mcp` endpoint on `initialize` and proxies every JSON-RPC method to it;
the MCP session id stays in the bridge process. Pair at runtime with `hosted_pair_redeem` using the
one-use code shown by the browser studio. No token or pairing code is stored in these examples.

## Status legend

- **verified (transport):** the shared stdio/CLI/HTTP path is exercised by `test_dj4_deepseek_w2.ts`
  and/or `ide-examples.test.mjs` in this checkout.
- **untested (app):** the real IDE application was **not** launched in this pass; the config is a
  copyable starting point, not a claim that the app is supported. Treat untested as unsupported.

| Client | Config file in `examples/` | Discovery (`tools/list` 32) | stdio bridge | CLI bridge | HTTP MCP | v1.4 tools | Real app run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ZCode | this file (generic MCP host) | verified (shared transport) | verified (shared transport) | verified | verified | verified | **untested (app)** |
| WorkBuddy | this file (generic MCP host) | verified (shared transport) | verified (shared transport) | verified | verified | verified | **untested (app)** |
| DeepSeek | this file (generic MCP host) | verified (shared transport) | verified (shared transport) | verified | verified | verified | **untested (app)** |
| Cursor | `cursor-mcp.json` (executed by `ide-examples.test.mjs` against the mock server) | verified (shared transport) | verified | verified | verified | verified | **untested (app)** |
| Claude Code | `claude-code-mcp.json` | verified (shared transport) | verified | verified | verified | verified | **untested (app)** |
| Codex | `codex-mcp.toml` | verified (shared transport) | verified | verified | verified | verified | **untested (app)** |
| VS Code (Copilot MCP) | `vscode-mcp.json` (executed by `ide-examples.test.mjs`) | verified (shared transport) | verified | verified | verified | verified | **untested (app)** |

"Shared transport" means the same `mcp-server.mjs` + hosted `/mcp` code path that the parity test
runs through HTTP MCP, stdio and `live-cli.mjs`. It does not mean that each IDE's own UI, config
parser or model loop was tested here.

## Claude Code — `.mcp.json` (project root)

Copy `claude-code-mcp.json` to `.mcp.json` at the repository root, or merge the entry into an
existing file. `.mcp.json` resolves relative paths from the project root; use an absolute path to
`mcp-server.mjs` if your host starts it elsewhere.

```json
{
  "mcpServers": {
    "strudel-studio-hosted": {
      "type": "stdio",
      "command": "node",
      "args": ["tools/studio-hosted/mcp-server.mjs", "--base-url", "http://127.0.0.1:3172"]
    }
  }
}
```

## Codex — `~/.codex/config.toml`

Append the block from `codex-mcp.toml`. Use the absolute checkout path in `args` if Codex does not
start the bridge from the repository root.

```toml
[mcp_servers.strudel-studio-hosted]
command = "node"
args = ["tools/studio-hosted/mcp-server.mjs", "--base-url", "http://127.0.0.1:3172"]
```

## Cursor — `.cursor/mcp.json`

Use `cursor-mcp.json` as the template (it uses the sample checkout root; edit the path). The test
suite expands only that known sample root, never arbitrary prefixes.

## VS Code — `.vscode/mcp.json`

Use `vscode-mcp.json` as the template (it uses `${workspaceFolder}`).

## ZCode / WorkBuddy / DeepSeek — generic MCP host or CLI bridge

Any MCP host that launches a stdio server can use the same command:

```powershell
node tools/studio-hosted/mcp-server.mjs --base-url http://127.0.0.1:3172
```

If the host cannot run MCP stdio, start the loopback CLI bridge and call it over HTTP:

```powershell
node tools/studio-hosted/live-cli.mjs serve-remote http://127.0.0.1:3172 --port 3859
node tools/studio-hosted/live-cli.mjs --port 3859 call --tool hosted_studio_hud --args "{\"beatPhase\":0.25}"
```

Or use the dedicated CLI aliases (`hud`, `crate`, `preview`, `deck`, `bundle`, `cue-replace`,
`cue-cancel`, `timeline`) — see `v14-cli.md`.

## Copyable v1.4 arguments

- `v14-tool-calls.json` — valid arguments for all seven v1.4 tools (validated against the server
  zod schemas).
- `v14-bundle-args.json` — arguments for `live-cli bundle --args-file`.
- `v14-deck-args.json` — arguments for `hosted_deck_perform` / `live-cli call`.

## What is not claimed

No real ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code or Codex application session was executed
for this matrix. The verified evidence is the shared transport, the config files that the node test
suite parses, and the v1.4 contract examples validated against the server schemas.

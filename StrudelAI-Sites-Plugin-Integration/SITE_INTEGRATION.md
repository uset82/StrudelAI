# Implementation brief for the existing Sites workspace
Act as an MCP and music production engineer. Read the repository AGENTS.md and current taskplan; preserve agent file ownership, existing routes, audio engine, and standalone provider behavior. Use existing Site hosting; do not publish another Site or create a separate plugin. Read the installed Sites MCP guidance in that environment.

## Existing contract (observed in repository, not live)
- Next.js/React/TypeScript; MCP SDK 1.32.2; Zod; Zustand; Strudel, SuperDough and Web Audio; Socket.IO; R3F.
- `tools/studio-mcp.ts` is the local stdio server; remote hosts require the hosted Streamable HTTP implementation in `src/lib/studio/hosted/`.
- `test_studio_hosted_mcp.ts` tests `/api/studio/v1/mcp`, scoped browser pairing, durable sessions and 13 tools. Use `tools/list` for actual schemas; do not infer parameters of uninspected tools.
- Reuse hosted session lifecycle, durable persistence, revision checks, lane-specific schema, permissions, request IDs and browser acknowledgements. Do not expose owner tokens or disable origin checks. If Sites cannot run the existing Next server, adapt the existing handlers through supported Sites server primitives, preserving security and behavior. If this is impossible, report the precise limitation; do not create an unrelated host.
- Native mode: ChatGPT generates track source directly and submits validated proposals, without calling `/api/agent` or another LLM for the same composition. Standalone mode continues working as before. Use repository validators, inspect actual sample catalog, and keep five track keys drums/bass/melody/voice/fx.
- A paired browser remains the real playback runtime. Distinguish queued, staged, applied, scheduled, and failed actions. Audio unlock and browser device permission stay local. No claim that audio was heard without user confirmation.

## Interactive view
Start with a compact MCP Apps-compatible player and code review panel, not an iframe of the whole website. Reuse theme tokens and shared command layer. Include live session status, read-only code, changed-track diff, preview/apply workflow, play/stop (only authorized), and Open Studio link. Use a real MCP resource and documented host bridge; render real telemetry only. Add full-screen Three.js controls only after audio and sandbox compatibility checks. Keep palette #101814 #1d2922 #223029 #e6a652 #7ee058 #f6b765 #eef2eb. No fake meters or buttons.

## Handoff
Attach the included Skills to the canonical Site plugin, after checking component requirements. Do not create a skills-only duplicate. Run `npm run test:studio-hosted-pairing`, `npm run test:studio`, `npm run test:music-quality`, lint and build (respect repo coordination instructions). Then test actual ChatGPT and Codex on a disposable session, including stale revision rejection, no-scope denial, two-user isolation and revocation. Publish through the Site owner's normal flow and verify plugin tools. Mark only proven checkboxes.

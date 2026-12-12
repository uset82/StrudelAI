# StrudelAI plugin for ChatGPT and Codex

Pair a Code workspace for one session, edit its track patterns, and set each track’s gain, mute and solo. Playback happens in the studio. Edits to a running Code loop take effect on the next cycle. When stopped, use **Run mix**.

- [Plugin ZIP](StrudelAI-plugin.zip) and [package source](public-plugin/)
- [Deployment configuration and directory review](PUBLIC_RELEASE.md)
- [Privacy policy and service terms for owner review](PUBLISHER_DRAFT.md)
- [Implementation and verification checklist](taskplan.md)

The package targets the [existing StrudelAI studio](https://strudelai.uset182.chatgpt.site/#studio=code). The public listing still needs a production deployment, publisher information and OpenAI review. The local HTTP and browser tests use temporary studio sessions.

## Earlier Site integration handoff

The original [Site integration notes](SITE_INTEGRATION.md), [legacy studio tool list](expected-tools.json), and [legacy protocol probe](smoke-mcp.mjs) describe the wider hosted IDE integration. The public ZIP exposes the five operations documented in the package skill.

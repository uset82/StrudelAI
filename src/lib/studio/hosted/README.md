# Hosted Studio Pairing & Remote MCP Registration

Connect any IDE directly to a live StrudelAI studio tab over Streamable HTTP MCP with **zero secrets** in configuration files.

## One-Line IDE Registrations (Remote MCP First)

Replace `<site>` with `https://strudelai.uset182.chatgpt.site` (or `http://127.0.0.1:3172` for local v2 testing). Never append a trailing slash or `/api/studio/v1` twice.

### Claude Code

```sh
claude mcp add --transport http strudel-studio https://strudelai.uset182.chatgpt.site/api/studio/v1/mcp
```

Or add to project `.mcp.json` (no tokens or secrets):

```json
{
  "mcpServers": {
    "strudel-studio": {
      "type": "http",
      "url": "https://strudelai.uset182.chatgpt.site/api/studio/v1/mcp"
    }
  }
}
```

### Codex

Use `StrudelAI-Sites-Plugin-Integration/public-plugin/codex/.mcp.json` for the public plugin, or add the hosted studio MCP server directly:

```json
{
  "mcpServers": {
    "strudel-studio": {
      "type": "http",
      "url": "https://strudelai.uset182.chatgpt.site/api/studio/v1/mcp"
    }
  }
}
```

### Antigravity

Add to Antigravity MCP server config (`mcp_config.json`, zero secrets):

```json
{
  "mcpServers": {
    "strudel-studio": {
      "serverUrl": "https://strudelai.uset182.chatgpt.site/api/studio/v1/mcp"
    }
  }
}
```

### ZCode

```json
{
  "mcp": {
    "servers": {
      "strudel-studio": {
        "transport": "http",
        "url": "https://strudelai.uset182.chatgpt.site/api/studio/v1/mcp"
      }
    }
  }
}
```

## Health Check & Supported Live CLI

Check capabilities, MCP handshake (22 tools + `studio://playbook`), and pairing/visibility health in one run:

```sh
npm run studio:hosted-doctor -- https://strudelai.uset182.chatgpt.site
```

Run the in-memory remote MCP bridge and live helpers (`Mcp-Session-Id` stays in memory only):

```sh
npm run studio:live -- serve-remote --base-url https://strudelai.uset182.chatgpt.site
npm run studio:live -- pair-request --label "My IDE" --wait-ms 25000
npm run studio:live -- take-status
npm run studio:live -- wait-bar --bar 33 --timeout-ms 25000
npm run studio:live -- shutdown
```

## Pairing Modes & Guardrails

- **Review-gated (default):** `hosted_pair_request` requests `["read", "draft", "perform"]`. The musician approves once in the root-level approval sheet. Timed cues run only from an approved setlist (`hosted_setlist_propose`), pre-approved co-pilot slots (`hosted_slot_fill`), or a reviewed draft.
- **Opt-in Performer mode:** Include `"control"` in `scopes` and `performerMinutes` (`5–60`). The approval sheet keeps Performer mode **off by default** until the musician explicitly ticks it on. Guardrails enforce a `−1 dBFS` brickwall limiter, Strudel validation, `≤ 1` score edit/bar, `≤ 8` mixer ops/bar, stem gain `≤ 1.0`, tempo changes inside a take only at a planned bar or beat, and instant **Stop AI** / `Esc` revocation without stopping music.
- **Hearing:** `hearing` in `hosted_take_status` describes the last 8 seconds of the real output, before the limiter: loudness (LUFS), peak and the balance of lows, mids and highs for the mix and each stem, the key, dropouts, and `clear`, the percentage of its playing time in which the rest of the mix doesn't cover a stem. Below 25 the `notes` say which stem is hard to hear and what covers it. The studio measures only while a paired client reads the status, sends numbers and never sound, and never uses the microphone.
- **How the limits count:** A move with a bar counts on that bar of the running take. A move without one, and everything between takes, counts for as long as one bar lasts at the current tempo. `rate_cap_exceeded` says in `retryAfterMs` when the next one is possible.
- **Meter:** One cycle is one bar. A score is in 4/4 unless it begins with a line such as `// METER 3/4` (1 to 8 quarter notes per bar; quarter, eighth or sixteenth notes). `meter` in `hosted_take_status` is there when it is not 4/4. BPM, `beat` and `forBeats` count quarter notes in every meter, so the last place in a bar of 7/8 is beat 4.25. A take keeps the meter it started in. A score that brings another tempo or meter outside a take gets it exactly on its bar line.
- **Own sounds:** `ownSounds` in `hosted_take_status` lists the files the musician added to this browser: `name` (always `my_…`), `seconds`, and `bars` when the file is a loop. A score plays them by name; `s("my_loop").loopAt(bars)` fits a loop to the tempo. The files themselves are never sent anywhere. A `my_…` name that does not exist passes the server's check and is held back by the browser's rehearsal.
- **Rehearsal:** The studio plays the first four bars of every armed score into memory before its bar comes. A missing sound, an error or a jump of 6 dB over the loudest part so far ends the command as `expired` with the reason `Held back: …`, and the music goes on as it was. `rehearse: true` only listens: the command ends as `completed` and the report (problems, notes, key, loudness in LUFS, peak and the balance of lows, mids and highs per stem) is in `rehearsals` of `hosted_take_status`. `anyway: true` arms a score all the same. Cues of an approved setlist are not held back. Outside a take a score plays at once after its rehearsal and the command ends as `completed`.
- **Styles & sounds:** Before playing a genre, read `hosted_style_guide` (tempo, rhythm, bass, harmony, sounds, what to avoid and a playable model for each stem). `hosted_sound_search` gives exact sound names. Neither needs pairing.
- **Playbook & timing:** Read MCP resource `studio://playbook` and call `hosted_help`. Arm cues at least **2 phrases (16 bars)** ahead, use `hosted_take_wait` instead of tight polling loops, and keep the studio window visible.

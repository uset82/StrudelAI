# DeepSeek CH2.11 groundwork — client idempotency and retries

**Status:** delivered under **DS-CH2** (Wave-2 bundle CH0.04, CH2.10, CH2.11, CH2.13; delivery msg_1798397935881_142bdbb9 @ `b8fde3a`) and **review accepted** by Antigravity on 2026-12-27 (not integrated yet). Commit `abfeba1`. The idempotent server behaviour was already delivered in DS-W2 (`ee2f609`); this adds an explicit lost-reply / slow-model / interrupted-call test.

## Test added

`test_dj4_deepseek_w2.ts` → “CH2.11 client idempotency and retries: a lost reply, a slow model and an interrupted call never repeat a move” (test 15), against the real hosted route:

1. **Lost reply:** `hosted_bundle_schedule` succeeds server-side (`status: pending`) but the caller discards the reply.
2. **Slow model / slow caller:** the retry arrives 3 s later with the **same** `idempotencyKey` → same `requestId` and same `expiresAt`; the original TTL is not extended or replaced.
3. **No duplicate move:** the owner sync delivers exactly **one** command for that key; a second sync before ack redelivers the same `requestId` (at-least-once) but never creates a second command.
4. **Interrupted call after ack:** browser acks `armed` then `commandUpdate applied actualBar 13`; the retried call returns `status: applied`, `actualBar: 13`, same `requestId`/`expiresAt`; the acked command is not redelivered.
5. **Conflict:** same key + different payload (`targetBar 14`) → `request_conflict`; the existing command stays `applied` at bar 13.
6. **Deck perform:** lost-reply retry after 1.5 s returns the same receipt and one delivered `perform.v14` bundle command.
7. **Cue replace:** replay with the same `idempotencyKey` returns the existing receipt (`replay: true`) and one `perform.v14 cue_control` command.

Combined with the existing W2 cut-off/replay tests (cue cancel replay after the cue leaves `nextCues`; `cue_locked` storing nothing; invalid bundle storing nothing), this covers duplicate submissions, slow responses and interrupted tool calls without a repeated move. In all cases the safe client recipe is: **retry with the same idempotency key**, then read the receipt/current status; never invent a new key for the same move.

## Verification

`npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` → **25/25** at current state (W1 8 + W2 17; 24/24 at DS-CH2 acceptance; 23/23 when this test was added); ESLint clean on the test file.

## Not covered / limits

- No automatic client-side retry loop is added to `mcp-server.mjs` / `live-cli.mjs`: retries are the caller's responsibility using the same idempotency key (documented in `docs/STUDIO_CLIENT_CONTRACT.md` §5.1).
- Real network loss/timeouts were not injected at the TCP/HTTP layer; the lost reply is simulated by discarding the first successful result.
- A command that expires before a retry returns `expired` (same receipt) and is not re-scheduled; the client must submit a new move with a new key and a fresh target bar.

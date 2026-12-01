# Garden gestures across pointers and workspaces

The original local production build at `http://127.0.0.1:3123` reproduced both failures. The same test passed on candidate `6f147a58` at `http://127.0.0.1:3124`. Each case started in a fresh room at `#studio=garden`. Headless Chrome received input from Chromium DevTools Protocol (CDP), with `isTrusted` true on every recorded pointer event. Signal levels are linear RMS measured from the output connected to the browser destination, using the observer in [measure-garden.mjs](measure-garden.mjs).

## 1 · A second pointer can leave the first note sounding

1. At 1440×900, hold the D♯ spoke at growth 0.40 with the primary mouse button. Keep the button down.
2. With touch emulation enabled, tap the inert StrudelAI brand in the header using `Input.dispatchTouchEvent` for `touchStart` and `touchEnd`.
3. Release the mouse at the original coordinate. Wait 500 ms and read the Garden listening flag and the output analyser.

**Observed.** Mouse pointer 1 went down. Touch pointer 2 went down, went up and lost capture. Mouse pointer 1 then went up. RMS was 0.147 during the initial hold, 0.221 after the touch tap and **0.221 after the mouse release**. Garden still reported `listening=true`. The studio transport stayed disarmed. Escape stopped the audition during cleanup.

**Expected.** Only the pointer that started the branch should end its drag. Its release should stop the note. In [GardenRadialControl.tsx](../../../../../src/components/GardenRadialControl.tsx), the `window` terminal handlers remove the active listeners on an ID mismatch. Ignore unrelated pointer IDs and remove listeners when their owner finishes, cancels or unmounts.

## 2 · A cancelled first touch leaves an audio unlock active on Code

1. At 390×844 in a fresh document, check `navigator.userActivation.hasBeenActive === false` and zero audio contexts.
2. Touch the D♯ spoke at growth 0.40, hold for 130 ms, then send `Input.dispatchTouchEvent` with `type: "touchCancel"`. Wait 200 ms.
3. Set the hash to `#studio=code` and wait until the Code tab reports `aria-pressed=true`. Tap the inert StrudelAI brand in the header. Wait 500 ms.

**Observed.** Trusted touch pointer 2 was cancelled. Audio contexts stayed at zero after cancellation and navigation. Unrelated touch pointer 3 went down and up on Code. The context count then rose to **one running context**, with zero output RMS and zero mic requests. The transport stayed disarmed.

**Expected.** Cancelling the original gesture or leaving Garden should cancel its pending unlock. In [SynplantGarden.tsx](../../../../../src/components/SynplantGarden.tsx), cold touch registers one-shot global `pointerup` and `touchend` listeners. Tie the unlock to the originating pointer and dispose the related listeners together on completion, cancellation and workspace exit.

The [mouse recording](garden-held-mouse.wav), [touch recording](garden-held-touch.wav) and [measurement JSON](garden-held.json) cover a successful single pointer. The touch capture includes an initial tap to activate browser audio.

## Release candidate 5fe4748e

Run `node docs/design/studio-ui/verification/home-chat-integration/measure-garden.mjs http://127.0.0.1:3125 --pointer-ownership` from the repository root. The flag runs four isolated cases and prints the measurements without replacing the existing recordings. Both runs used the same [assertions](garden-pointer-regression.mjs). [Per-case measurements and ordered pointer IDs](gesture-regression-results.json)

| Check | Original 3123 | Fixed 3125 |
|---|---|---|
| Release the mouse after a separate touch | Still listening, RMS 0.221 | Held note remained audible through the unrelated tap. Mouse release ended listening, RMS 0. |
| Cancel first touch, enter Code, tap header | One audio context started | Zero contexts, unchanged growth 0.4. |
| Enter Code before releasing first touch, release and tap header | One context started, hidden branch growth reached 1 | Zero contexts, unchanged growth 0.4. |
| Complete the intentional first tap, then hold a branch | Audible, followed by silence | Audible at RMS 0.010, followed by silence. |

All four cases kept the transport disarmed and made zero microphone requests. The fixed run exited 0. The original run exited 1 with failures in the first three cases.

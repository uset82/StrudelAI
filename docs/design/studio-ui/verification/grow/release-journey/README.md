# Public music editing journey

The browser uses a fresh Chromium profile and a unique room. It submits “Make a 120 BPM house pattern with kick, hats and bass.” to the real Home interface, measures audio at an existing output connection, and compares the editor text with the generated source. **Review tracks in rack** stages the Home take. **Apply all tracks** installs it.

The script shortens the first Playlist clip by one bar and sends “Change only the last bass bar.” through Strudel chat. It checks the reviewed draft against an exported rack snapshot before applying it, confirms that only bass changed, and checks that every manual clip survives until the user presses **Sync session to Playlist**.

The original public build at `64f158f` returned a playable pattern with an FX modulation expression that the rack draft parser rejected. [Original error screenshot](64f158f-rack-validation.png) · [Original run details](64f158f-rack-validation.json)

Run with Python Playwright and an installed Google Chrome browser. Each run submits a live music request in its own room.

```sh
python tools/test-studio-release-journey.py --origin https://strudelzeroai.canner.app --evidence docs/design/studio-ui/verification/grow/release-journey
```

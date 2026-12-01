# Garden Grow instrument verification

The mounted Garden was exercised in Chromium on a 1440 × 900 desktop and a 390 × 844 emulated touch viewport. Both used the WebGL renderer. The same bass seed, B variation, and C branch appear in the eight growth-stage screenshots.

## Visual reference

[Three frames from Sonic Charge’s demonstration](synplant-video-reference.jpg) show a young shoot at [1:08](https://www.youtube.com/watch?v=BObkWlOKrH4&t=68s), the mod wheel opening the filter at [1:42](https://www.youtube.com/watch?v=BObkWlOKrH4&t=102s), and an interwoven mature canopy at [2:06](https://www.youtube.com/watch?v=BObkWlOKrH4&t=126s). The strip contains crops of decoded video frames at their original aspect ratio. The [User Guide, page 8](https://cdn.soniccharge.com/public/Synplant%20User%20Guide.pdf#page=8) describes the Filter + target.

- [C branch at 0, 25, 50 and 100 percent](branch-growth-strip.jpg). Only this branch changed. The test compares the other eleven stored lengths at each stage.
- [Mature bass plant detail](mature-canopy-detail.png) and the complete [desktop](mature-canopy-1440.png) and [phone](mature-canopy-390.png) workspaces. This specimen uses the same B variation. All twelve branches were grown separately to lengths between 78 and 100 percent.
- [Desktop at full C-branch growth](grow-1440-100.png) and [phone at full C-branch growth](grow-390-100.png). The recessed instrument, playable pitch ring, wheel, and variation selector remain visible.

## Gestures and audio

- Opening the page, choosing B, and moving the pointer onto a visible branch created zero AudioContexts and made zero microphone requests.
- A trusted mouse drag and an emulated touch drag each extended the same branch from 25 to 100 percent and returned it to 25 percent. Both produced measurable audio during the hold. After release and another hover, measured RMS reached zero.
- On desktop, sweeping Filter + from 0 to 100 percent and back moved the measured low-pass cutoff from approximately 2.6 kHz to 20.7 kHz and back. The three sounding oscillators continued through the sweep. [Audio recording](bass-drag-and-filter.webm)
- All twelve pitch sectors accepted a 44 CSS-pixel diameter disk on both viewports. The test checks actual hit targets around each disk using the browser’s hit testing. Mobile gestures used Chromium touch emulation.

Read the [measured results](instrument-results.json) for the seed, viewport, renderer, touch coordinates, RMS, filter values, and spectral centroid. The probe listens to existing Web Audio destination connections. Run the focused test against a local studio from the repository root:

```sh
node tools/test-studio-grow-instrument-browser.mjs http://127.0.0.1:3163 --save-evidence docs/design/studio-ui/verification/grow/instrument
```

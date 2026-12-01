# Garden Grow instrument verification

The mounted Garden was exercised in Chromium on a 1440 × 900 desktop and a 390 × 844 emulated touch viewport. Both used the WebGL renderer. The same bass seed, B variation, and C branch appear in the eight growth-stage screenshots.

## Visual reference

[Three frames from Sonic Charge’s demonstration](synplant-video-reference.jpg) show a young shoot at [1:08](https://www.youtube.com/watch?v=BObkWlOKrH4&t=68s), the mod wheel opening the filter at [1:42](https://www.youtube.com/watch?v=BObkWlOKrH4&t=102s), and an interwoven mature canopy at [2:06](https://www.youtube.com/watch?v=BObkWlOKrH4&t=126s). The strip contains crops of decoded video frames at their original aspect ratio. The [User Guide, page 8](https://cdn.soniccharge.com/public/Synplant%20User%20Guide.pdf#page=8) describes the Filter + target.

- [C branch at 0, 25, 50 and 100 percent](branch-growth-strip.jpg). Only this branch changed. The test compares the other eleven stored lengths at each stage.
- [Fresh Garden with Original selected](fresh-original-1440.png). This is the first render in a new browser profile on the local production build, before choosing a variation or playing a sound.
- [Mature bass plant detail](mature-canopy-detail.png) and the complete [desktop](mature-canopy-1440.png) and [phone](mature-canopy-390.png) workspaces. This specimen uses the same B variation. All twelve branches were grown separately to lengths between 78 and 100 percent.
- [Desktop at full C-branch growth](grow-1440-100.png) and [phone at full C-branch growth](grow-390-100.png). The recessed instrument, playable pitch ring, wheel, and variation selector remain visible.

## Gestures and audio

- Opening the page, choosing B, and moving the pointer onto a visible branch created zero AudioContexts and made zero microphone requests.
- A trusted mouse drag and an emulated touch drag each extended the same branch from 25 to 100 percent and returned it to 25 percent. Both produced measurable audio during the hold. After release and another hover, measured RMS reached zero.
- On desktop, sweeping Filter + from 0 to 100 percent and back moved the measured low-pass cutoff from approximately 2.6 kHz to 20.7 kHz and back. The three sounding oscillators continued through the sweep. [Performance video with audio](grow-performance.mp4) · [Audio recording](bass-drag-and-filter.webm)
- All twelve pitch sectors accepted a 44 CSS-pixel diameter disk on both viewports. The test checks actual hit targets around each disk using the browser’s hit testing. Mobile gestures used Chromium touch emulation.
- A small movement after pressing a branch kept its stored length. Dragging the filter arc from rest to full on desktop or phone changed only the wheel. Escape ended a held desktop audition.
- The paired IDE requested three variations with “Give this bass more bite.” Returning to B restored its seed and all twelve lengths after visiting A, Original and C. Applying B with Filter + fully open wrote B’s designed cutoff into the bass track. Undo restored the source, and the manually edited Playlist survived both operations. [Paired test](../../../../../../tools/test-studio-grow-paired-browser.mjs)

Read the [measured results](instrument-results.json) for the seed, viewport, renderer, touch coordinates, RMS, filter values, and spectral centroid. The probe listens to existing Web Audio destination connections. To reproduce these captures, start the production build on port 3164, then run both commands from the repository root. The second command uses Python Playwright, local Chrome and Pillow. It applies the twelve recorded lengths clockwise from C and assembles the four-stage strip from the first command’s screenshots.

```sh
node tools/test-studio-grow-instrument-browser.mjs http://127.0.0.1:3164 --save-evidence docs/design/studio-ui/verification/grow/instrument
python docs/design/studio-ui/verification/grow/instrument/capture-specimens.py http://127.0.0.1:3164
```

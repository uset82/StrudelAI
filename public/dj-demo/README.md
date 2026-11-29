# DJ demo recordings

“Extended” and “Drama” are full studio tracks from *Different Reality* by **Tricks & Traps** (`tricksntraps`). The artist lists both originals under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) in the [official release](https://opengameart.org/content/free-rhythm-game-music-pack-2). The source, expected tempo and file fingerprints are pinned in `src/lib/dj/demo-tracks.json`.

The shipped MP3s transcode the artist's WAVs for smaller browser downloads. There are no edits to the arrangement, tempo or dynamics. The master tempo values are artist-supplied metadata; no known downbeat is bundled. These files are fetched from the studio's own origin only when the user selects the demo.

To replace a damaged copy, download the two named original WAVs from the artist's release into a temporary directory. Verify their SHA-256 values against the manifest, then encode without overwriting the tracked files:

```sh
ffmpeg -v error -nostdin -n -i 5_extended.wav -map_metadata -1 -vn -map 0:a:0 -c:a libmp3lame -q:a 2 extended.mp3
ffmpeg -v error -nostdin -n -i 2_drama.wav -map_metadata -1 -vn -map 0:a:0 -c:a libmp3lame -q:a 2 drama.mp3
```

Move only verified results into `public/dj-demo/`. Update the output hashes and byte lengths if the encoder version changes. From the repository root, run `npx tsx test_studio_dj.ts` to verify the committed files and local import boundary.

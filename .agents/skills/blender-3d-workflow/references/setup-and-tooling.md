# Agent quick card: setup, tooling and routing

Companion to `prompts-and-recipes.md` (which holds the copy-paste prompts). This file is the **operational layer**: how to verify the environment, which script to run, and how to route a request. Written for every agent in this repository: Antigravity, Codex, Claude Code, ZCode, DeepSeek.

## 1. Verify the environment before any 3D work (30 seconds)

```powershell
& "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" -b --python tools/blender/blender_doctor.py
```

Reads one JSON line prefixed `BLENDER_DOCTOR`. Confirm, in this order:

| Field | Want | If not |
|---|---|---|
| `route_2_headless` | `ok` | Fix the Blender path; nothing else works without it |
| `engines.eevee_next` | `true` | Required for the preview loop |
| `engines.cycles` | `true` | Needed only for final renders |
| `cycles_gpu` | a device list | `null` means CPU Cycles: still fine, just slower |
| `addons.io_scene_gltf2` | `true` | Required for StrudelAI web export |
| `addons.blender_mcp` | `true` | Optional. `false` means Route 1 (live viewport) is unavailable; use Route 2 |
| `missing_required` | `[]` | Anything else blocks the lane |

Exit code is non-zero when a required capability is missing, so a CI step can call it directly.

## 2. Pick the route

- **Route 1 · Blender MCP (live viewport).** Claude drives the open Blender window and reads viewport screenshots. Best for learning, small fixes, and showing a musician what is happening. **Only one agent may hold the socket.** In a multi-agent run the other agents must use Route 2.
- **Route 2 · Headless `blender -b` (default).** Deterministic scripts under `tools/blender/`, render to PNG, open the PNG. This is the route for automated builds, long renders and every multi-agent task in this repository.

Sanity check for Route 1: ask "List the objects in the open scene." A correct answer names the default cube, camera and light. If two sessions are connected, Connect will silently fail for the second: close one and click **Connect** again in the `N` panel.

## 3. The scripts

| Need | Command | Output |
|---|---|---|
| Environment check | `blender -b --python tools/blender/blender_doctor.py` | JSON capability report |
| Measurable reference views of an existing model | `blender -b --python tools/blender/blender_reference_sheets.py -- <in.glb\|.blend> <out_dir> --name label` | `front/side/top/three_quarter` PNG on white + `views.json` (px per metre, bounds in cm) |
| Inspect an assembly and render 4 views | `blender -b <scene.blend> --python tools/blender/blender_inspect_and_render.py` | Bounds, attachment gaps, triangle counts, renders |
| Product turntable | `blender -b <scene.blend> --python tools/blender/blender_turntable.py -- <out_dir> --frames 240 --fps 30 [--engine final] [--mp4 out.mp4]` | PNG sequence, optional MP4 |
| One interface key, rendered or exported | `blender -b --python tools/blender/build_optical_button.py -- <out_dir> --role neutral\|commit\|alive [--engine final] [--glb out.glb]` | 1024 px product shot on the fixed camera, optional GLB with `ButtonBase` / `ButtonFace` / `ButtonLabel` |
| Build the two shipped assets | `tools/blender/build_strudel_turntable.py`, `tools/blender/build_garden_botanical.py` | `.glb` into `public/models/` |

`blender_reference_sheets.py` renders with the **Standard** view transform on a true white plate. That is deliberate: AgX tone-maps white to about `#c5c5c5`, which makes a sheet unmeasurable and shifts every sampled hex. Measure parts on these sheets, then write `parts.json`.

## 4. Route a request in one read

| The request says… | Workflow | First action |
|---|---|---|
| "model / build / make a [measurable object]" | Hard surface, part by part | Reference sheets → `parts.json` → wait for OK |
| "a street / forest / 10 variants / a family of…" | Procedural generator | Write one parameterized function per variant, deterministic seed |
| "a character / creature / face / animal" | Generator → clean → rig | Turnaround sheet → Tripo/Hunyuan3D → import → stretch test |
| "make it look real / product shot / light it" | Materials + 3-point studio | Procedural PBR first, then lights; one change per round |
| "a button / key / pad / send button / command row", in CSS or as a render | Optical key | `strudel-optical-button`: role, then CSS recipe or `build_optical_button.py` |
| "turntable / spin / exploded view / short film" | Animation | Turntable script, or a shot list that waits for approval |
| "put it on the site / in Unity / print it" | Export matrix | See section 7 of `SKILL.md`; check the target row before modelling |
| "make it look better" with no object named | **Stop and ask.** Art direction is the human's call | Offer 2–3 concrete directions, not a survey |

The one rule behind the table: **ruler → code, sculpt → generator, taste → human.** A character built from primitives looks like a toy robot; a bus fed to an image-to-3D generator comes out square and blurry.

## 5. The loop, as an agent runs it

```text
reference sheets ──▶ parts.json ──▶ (human OK on the numbers)
        ▲                                 │
        │                                 ▼
   fix ≤ 3 rounds ◀── compare ◀── render 768 px ◀── build ONE part
        │
      right ──▶ next part ──▶ assembly check (gaps = 0, by numbers) ──▶ 4 views ──▶ export + re-import check
```

Discipline that keeps this reliable:
- **One part per script, one part per session.** A whole-object prompt re-renders everything on each fix and the screenshots crowd earlier parts out of context.
- **Print the scene at the end of every script**: `[obj.name for obj in bpy.data.objects]` plus bounds. This is the only way to catch "done, but nothing in the scene".
- **Stop after 3 fix rounds per part** and show the human the render and the list of what is wrong.
- **Previews in EEVEE, finals in Cycles.** Never start a Cycles render until the EEVEE preview is approved; a fix after the final means rendering the whole thing again.

## 6. When it breaks

The diagnostic table in `SKILL.md` covers the modelling failures. Operational ones:

| Symptom | Cause and fix |
|---|---|
| `BLENDER_DOCTOR` never prints | Blender path wrong or `blender` not on PATH; the Windows path above is the default install |
| Reference sheet background is grey | The script sets `view_transform = 'Standard'`; if a scene file overrides it back to AgX, re-set it after opening the file |
| Turntable frames look identical | The meshes were parented to the pivot but the scene already had an animation on them; clear existing `animation_data` first |
| MCP `Connect` does nothing | Another session holds the socket. Close it, or switch to Route 2 for this task |
| GLB loads in the app but spawns Workers | Draco/KTX2/Meshopt were enabled on export. StrudelAI ships uncompressed GLB; see section 7 of `SKILL.md` |

"""Recreate the mounted Grow baseline against an isolated build of 1a76510."""
import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import soundfile
from PIL import Image
from playwright.sync_api import sync_playwright


SHA = "1a76510eefff64a90a22c56a78ff2f04bef784f7"
ROOM = "grow-baseline-1a76510"
BASS = 'note("c2 ~ eb2 g1").s("sine").gain(0.47)'
APPLIED_BASS = 'expr:note(m("c2 ~ eb2 g1")).s("sine").gain(0.47)'
RECIPE = {"version": 1, "trackId": "bass", "seed": "baseline-bass", "depth": "wild", "branch": 8}


def button(page, name):
    return page.get_by_role("button", name=name, exact=True).filter(visible=True).first


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def snapshot(page, output):
    button(page, "Code").click()
    if not button(page, "Export snapshot").is_visible():
        button(page, "Channel rack").click()
    with page.expect_download() as download:
        button(page, "Export snapshot").click()
    assert download.value.suggested_filename == "studio-project.json"
    download.value.save_as(output)
    return json.loads(output.read_text(encoding="utf-8"))


def mounted_room(origin, out):
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
        page = ctx.new_page()
        page.set_default_timeout(12000)
        page.goto(f"{origin}/?room={ROOM}#studio=garden", wait_until="domcontentloaded")
        page.locator("#garden-radial-control svg.garden-spokes").wait_for()
        page.evaluate("document.fonts.ready")
        page.screenshot(path=out / "grow-1440x900.png", animations="disabled")
        mobile = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1,
                                     is_mobile=True, has_touch=True)
        phone = mobile.new_page()
        phone.goto(page.url, wait_until="domcontentloaded")
        phone.locator("#garden-radial-control svg.garden-spokes").wait_for()
        phone.evaluate("document.fonts.ready")
        phone.screenshot(path=out / "grow-390x844.png", animations="disabled")
        mobile.close()

        snapshot(page, out / "project-initial.json")
        button(page, "Garden").click()
        button(page, "Patches").click()
        page.get_by_label("Patch track").select_option("bass")
        button(page, "Prepare Garden patch").click()
        draft = page.get_by_label("bass Strudel draft").filter(visible=True).first
        draft.fill(BASS)
        button(page, "Apply draft").click()
        fixture = snapshot(page, out / "project-handwritten.json")
        assert fixture["tracks"]["bass"] == APPLIED_BASS and fixture["draft"] is None

        button(page, "Arrange").click()
        clip = page.locator('[data-clip-id="clip-bass-1"]')
        before = clip.get_attribute("aria-label")
        assert "bars 9" in before, before
        clip.focus()
        clip.press("ArrowLeft")
        clip.press("ArrowLeft")
        after = clip.get_attribute("aria-label")
        assert "bars 7" in after, after
        def timeline():
            return page.locator("[data-clip-id]:visible").evaluate_all(
                "(xs) => xs.map(x => ({id:x.dataset.clipId, lane:x.closest('[data-lane-row]').dataset.laneRow, label:x.ariaLabel}))")
        moved = timeline()
        page.screenshot(path=out / "playlist-manual-move.png", animations="disabled")
        button(page, "Garden").click()
        button(page, "Patches").click()
        variants = page.get_by_label("Patch branch").locator("option").evaluate_all("(xs) => xs.map(x => Number(x.value))")
        assert variants == list(range(9))
        page.get_by_text("Import an IDE Garden plan", exact=True).click()
        page.get_by_label("Garden plan JSON").fill(json.dumps(RECIPE))
        button(page, "Prepare imported patch").click()
        draft.wait_for()
        assert draft.input_value() != BASS
        staged = snapshot(page, out / "project-legacy-staged.json")
        assert staged["revision"] == fixture["revision"] and staged["tracks"] == fixture["tracks"]
        assert staged["draft"]["trackId"] == "bass" and staged["draft"]["source"] != BASS
        button(page, "Arrange").click()
        assert timeline() == moved
        write_json(out / "room-fixture.json", {"sourceCommit": SHA, "room": ROOM, "project": "project-handwritten.json",
            "starter": "Studio starter", "handwrittenBass": BASS, "playlistCommands": [
                {"type": "move_clip", "clipId": "clip-bass-1", "laneId": next(c["lane"] for c in moved if c["id"] == "clip-bass-1"),
                 "startBar": 6}], "clipBefore": before, "clipAfter": after, "clipsAfterManualEdit": moved,
            "legacyRecipe": RECIPE, "legacyVariantIndices": variants,
            "beforeLegacyRevision": fixture["revision"], "afterLegacyRevision": staged["revision"],
            "legacyDraft": "project-legacy-staged.json", "tracksAndTimelineUnchangedByRecipe": True})
        browser.close()


def measure_pointer(origin, source, out):
    # Reuse the baseline's audio tap, pointer coordinates and lifecycle assertions.
    harness = source / "docs/design/studio-ui/verification/home-chat-integration"
    script = (harness / "measure-garden.mjs").read_text(encoding="utf-8")
    def replace_once(old, new):
        nonlocal script
        assert script.count(old) == 1, f"Measurement source differs from the baseline: {old}"
        script = script.replace(old, new)
    replace_once("new URL('/?room=garden-held-'+(caseName ?? device)+'-'+process.pid+'#studio=garden',origin)",
                 f"new URL('/?room={ROOM}#studio=garden',origin)")
    replace_once("await cdp('Page.navigate',{url:url.href});", """await cdp('Page.navigate',{url:'about:blank'});
        await cdp('Page.navigate',{url:url.href});""")
    replace_once("const signal=()=>read(", """
        let frameIndex = 0;
        async function frame() {
            const {data} = await cdp('Page.captureScreenshot',{format:'png'});
            await writeFile(new URL(device+'-'+String(frameIndex++)+'.png',import.meta.url),Buffer.from(data,'base64'));
        }
        const signal=()=>read(""")
    replace_once("if (device === 'touch') {\n            // Mobile browsers", "await frame();\n        if (device === 'touch') {\n            // Mobile browsers")
    replace_once("result.held.push({target:radius,...await signal()});", "result.held.push({target:radius,...await signal()}); await frame();")
    replace_once("result.released=await signal();", "result.released=await signal(); await frame();")
    replace_once("await gesture('start',.4); await delay(300); result.beforeCancel=await signal();", """
        await read('window.qa.chunks.length = 0; true');
        await gesture('start',.4); await delay(300); result.beforeCancel=await signal(); await frame();""")
    replace_once("result.cancelled=await signal();", """result.cancelled=await signal(); await frame();
        const cancelWav = await read('('+extractWav+')()');
        await writeFile(new URL('garden-cancel-'+device+'.wav',import.meta.url),Buffer.from(cancelWav,'base64'));""")
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        test = work / "measure.mjs"
        test.write_text(script, encoding="utf-8")
        shutil.copyfile(harness / "garden-pointer-regression.mjs", work / "garden-pointer-regression.mjs")
        subprocess.run(["node", str(test), origin], check=True)
        shutil.copyfile(work / "garden-held.json", out / "garden-held.json")
        for file in work.glob("*.wav"):
            samples, rate = soundfile.read(file, dtype="int16")
            dest = out / file.with_suffix(".flac").name
            soundfile.write(dest, samples, rate, subtype="PCM_16")
            restored, restored_rate = soundfile.read(dest, dtype="int16")
            assert restored_rate == rate and (restored == samples).all()
        for device in ("mouse", "touch"):
            frames = [Image.open(work / f"{device}-{i}.png").convert("RGB") for i in range(10)]
            frames[0].save(out / f"{device}-gesture.webp", save_all=True, append_images=frames[1:],
                           duration=[600, 500, 500, 500, 500, 500, 500, 650, 650, 900],
                           loop=0, lossless=True, method=4)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--origin", default="http://127.0.0.1:3136")
    args.add_argument("--source", type=Path, required=True, help="Isolated baseline source tree")
    args.add_argument("--out", type=Path, required=True)
    args.add_argument("--only", choices=("room", "audio"))
    options = args.parse_args()
    options.out.mkdir(parents=True, exist_ok=True)
    if options.only != "audio":
        mounted_room(options.origin.rstrip("/"), options.out)
    if options.only != "room":
        measure_pointer(options.origin.rstrip("/"), options.source, options.out)

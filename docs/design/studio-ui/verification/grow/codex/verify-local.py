"""Verify local Grow chat, preview, Apply, Undo and manual Playlist state."""
import argparse
import json
import re
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def main(origin, output):
    output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        page = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        page.set_default_timeout(10000)
        page.add_init_script("""window.guard = {audio:0,mic:0};
        window.AudioContext = new Proxy(window.AudioContext, {construct(target,args){
            window.guard.audio++; return Reflect.construct(target,args);
        }});
        navigator.mediaDevices.getUserMedia = async () => {window.guard.mic++; throw Error('Mic request');};""")
        page.goto(f"{origin}/?room=grow-local-{uuid4().hex}#studio=garden")

        def select(name):
            page.get_by_role("button", name=name, exact=True).filter(visible=True).first.click()

        def source_snapshot(filename):
            select("Code")
            if not page.get_by_role("button", name="Export snapshot", exact=True).is_visible():
                select("Channel rack")
            with page.expect_download() as download:
                select("Export snapshot")
            path = output / filename
            download.value.save_as(path)
            return json.loads(path.read_text(encoding="utf-8"))

        # Deliberately trigger review from an empty live track on first visit.
        select("Garden")
        select("Grow")
        page.locator(".garden-instrument").get_by_role("button", name="Bass", exact=True).click()
        select("Grow 3")
        slot = page.locator('button[data-slot="B"]')
        slot.focus()
        slot.press("Enter")
        apply = page.get_by_role("button", name="Apply this sound to the track")
        apply.focus()
        apply.press("Enter")
        dialog = page.get_by_role("dialog", name="Review Garden sound")
        expect(dialog).to_be_visible()
        current = dialog.get_by_label("Current track source")
        reference = dialog.get_by_label("Reference patch")
        expect(current).to_have_value("")
        page.screenshot(path=output / "sound-review.png")
        reference.fill("note('c2').s('triangle')")
        reference.press("Escape")
        expect(dialog).to_have_count(0)
        assert page.evaluate("window.guard") == {"audio": 0, "mic": 0}

        select("Patches")
        page.get_by_label("Patch track").select_option("bass")
        select("Prepare Garden patch")
        page.get_by_label("bass Strudel draft").filter(visible=True).first.fill(
            "note('c2 ~ eb2 g1').s('sine').gain(0.47)"
        )
        select("Apply draft")
        before = source_snapshot("before.json")
        assert '.s("sine")' in before["tracks"]["bass"] or ".s('sine')" in before["tracks"]["bass"]

        def timeline():
            return page.locator("[data-clip-id]:visible").evaluate_all(
                "(xs) => xs.map(x => [x.dataset.clipId, x.getAttribute('aria-label')])"
            )

        select("Arrange")
        clip = page.locator('[data-clip-id="clip-bass-1"]')
        expect(clip).to_have_attribute("aria-label", re.compile("Bass"))
        original = timeline()
        clip.press("ArrowLeft")
        manual = timeline()
        assert original != manual
        select("Garden")
        select("Grow")
        prompt = page.get_by_role("textbox", name="Chat command input").filter(visible=True).first
        prompt.fill("Give this bass more bite")
        prompt.press("Enter")
        expect(page.get_by_text("Three variations ready.", exact=False).filter(visible=True).last).to_be_visible()
        expect(slot).to_be_enabled()
        slot.focus()
        slot.press("Enter")
        expect(slot).to_have_attribute("aria-pressed", "true")
        assert page.evaluate("window.guard") == {"audio": 0, "mic": 0}
        apply.focus()
        apply.press("Enter")
        after = source_snapshot("after.json")
        assert after["revision"] == before["revision"] + 1
        assert after["tracks"]["bass"].startswith(before["tracks"]["bass"])
        assert after["tracks"]["bass"] != before["tracks"]["bass"]
        assert {**after["tracks"], "bass": before["tracks"]["bass"]} == before["tracks"]
        select("Arrange")
        assert timeline() == manual
        select("Code")
        select("Undo")
        undone = source_snapshot("undone.json")
        assert undone["tracks"] == before["tracks"]
        select("Arrange")
        assert timeline() == manual
        page.locator(".playlist-tools").get_by_role("button", name="Sync session to Playlist").click()
        assert timeline() != manual
        assert page.evaluate("window.guard") == {"audio": 0, "mic": 0}
        print("PASS: empty-track review, local chat, timbre Apply, Undo and explicit Playlist sync.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("origin")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    main(args.origin.rstrip("/"), args.output)

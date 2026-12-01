"""Verify Garden sound controls through the browser on loopback or StrudelAI's public deployment."""

import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import sync_playwright


def run(origin, output):
    room = "/?room=grow-release-" + uuid4().hex
    values = {"tuningCents": 145, "atonality": .32, "effect": .35, "releaseSeconds": .60, "volumeDb": -6}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        context.add_init_script("""(() => {
            window.growSnapshots = [];
            const create = URL.createObjectURL.bind(URL);
            URL.createObjectURL = blob => {
                if (blob.type === 'application/json') blob.text().then(text => {
                    const snapshot = JSON.parse(text);
                    if (snapshot.tracks) window.growSnapshots.push(snapshot);
                });
                return create(blob);
            };
        })()""")
        page = context.new_page()
        page.set_default_timeout(18000)
        navigation = page.get_by_role("navigation", name="Studio workspaces")
        rack = page.get_by_role("region", name="Track drafts in Code")
        bulb = page.locator("#garden-radial-control")
        apply_sound = page.get_by_role("button", name="Apply this sound to the track")

        def navigate(label):
            navigation.get_by_role("button", name=label, exact=True).click()

        def snapshot():
            size = page.evaluate("growSnapshots.length")
            rack.get_by_role("button", name="Export snapshot", exact=True).click()
            page.wait_for_function("size => growSnapshots.length > size", arg=size)
            return page.evaluate("growSnapshots.at(-1)")

        def adjust():
            for key, value in values.items():
                control = page.locator(f'[data-tone-control="{key}"] input')
                control.evaluate("""(input, value) => {
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
                    input.dispatchEvent(new Event('input', {bubbles: true}));
                }""", value)
                assert float(control.input_value()) == value

        page.goto(origin + room + "#studio=code", wait_until="domcontentloaded")
        page.get_by_role("button", name="Channel rack", exact=True).click()
        rack.get_by_role("button", name="Select Bass source", exact=True).click()
        rack.get_by_role("button", name="Edit Bass source", exact=True).click()
        page.locator("#studio-draft-code").fill('note("c2 ~ c2 eb2").s("square").gain(0.25)')
        rack.get_by_role("button", name="Apply draft", exact=True).click()
        original = snapshot()
        navigate("Garden")
        page.get_by_role("button", name="Enable Garden audio", exact=True).click()
        page.get_by_role("button", name="Audio ready", exact=True).wait_for()
        adjust()
        apply_sound.click()
        assert "Applied Original controls" in page.locator(".garden-workflow-row").inner_text()
        navigate("Code")
        page.get_by_role("button", name="Channel rack", exact=True).click()
        edited_original = snapshot()
        assert edited_original["revision"] == original["revision"] + 1
        assert original["tracks"]["bass"] in edited_original["tracks"]["bass"]
        assert "room: 0.35" in edited_original["tracks"]["bass"]
        rack.get_by_role("button", name="Undo", exact=True).click()
        restored = snapshot()
        assert restored["tracks"] == original["tracks"]
        navigate("Garden")
        page.get_by_role("button", name="Grow 3", exact=True).click()
        for slot in ("A", "C", "Original", "B"):
            page.locator(f'button[data-slot="{slot}"]').click()
        adjust()
        assert bulb.get_attribute("data-plant-seed")
        if output:
            output.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=output / "compare-controls.png")
        apply_sound.click()
        navigate("Code")
        page.get_by_role("button", name="Channel rack", exact=True).click()
        edited_variation = snapshot()
        assert edited_variation["revision"] == restored["revision"] + 1
        assert {k for k in restored["tracks"] if restored["tracks"][k] != edited_variation["tracks"][k]} == {"bass"}
        for field in ["freq:", "postgain:", "room: 0.35", "pan:", "release: 0.6"]:
            assert field in edited_variation["tracks"]["bass"], edited_variation["tracks"]["bass"]
        rack.get_by_role("button", name="Undo", exact=True).click()
        assert snapshot()["tracks"] == original["tracks"]
        result = {"origin": origin, "originalControlsApplied": True, "onlyBassChanged": True,
                  "compared": ["A", "C", "Original", "B"], "settings": values, "undoRestoredSource": True}
        if output:
            (output / "apply-results.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(result))
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("--save-evidence", type=Path)
    args = parser.parse_args()
    url = urlsplit(args.origin)
    assert not url.username and not url.password and url.path in ("", "/") and not url.query and not url.fragment
    assert (url.scheme == "http" and url.hostname in ("127.0.0.1", "localhost", "::1")) or \
        args.origin.rstrip("/") == "https://strudelzeroai.canner.app"
    run(args.origin.rstrip("/"), args.save_evidence)

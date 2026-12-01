"""Capture the production Garden specimens and assemble the trusted-drag suite's stage strip."""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright


OUT = Path(__file__).resolve().parent
GROWTH = [1, .93, .80, .97, .78, .88, .99, .87, .96, .79, .90, .84]


def capture(origin):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.goto(origin.rstrip("/") + "/?room=grow-mature-reference#studio=garden", wait_until="domcontentloaded")
        bulb = page.locator("#garden-radial-control")
        bulb.wait_for()
        page.wait_for_function("() => !!document.querySelector('[data-garden-plant-scene]')?.dataset.renderer")
        original = page.locator('[data-slot="Original"]')
        assert original.get_attribute("aria-pressed") == "true"
        assert not bulb.get_attribute("data-listening")
        page.screenshot(path=OUT / "fresh-original-1440.png")
        page.locator(".garden-instrument").get_by_role("button", name="Bass", exact=True).click()
        page.get_by_label("Garden seed name").fill("subsoil")
        page.get_by_role("button", name="Plant seed", exact=True).click()
        page.get_by_label("Grow variation prompt").fill("Give this bass more bite")
        page.get_by_role("button", name="Grow 3", exact=True).click()
        page.locator('[data-slot="B"]').click()
        assert bulb.get_attribute("data-plant-seed") == "cand_bass_subsoil_fa3vpp_B"
        slider = page.get_by_label("Branch growth", exact=True)
        for i, size in enumerate(GROWTH):
            bulb.locator(f'[data-branch="{i}"]').press("Enter")
            slider.fill(str(size))
            assert abs(float(slider.input_value()) - size) < .01
        bulb.locator('[data-branch="0"]').press("Enter")
        page.wait_for_function("() => !document.querySelector('#garden-radial-control').dataset.listening")
        assert json.loads(bulb.get_attribute("data-radii")) == GROWTH
        page.mouse.move(1, 1)
        page.evaluate("() => document.activeElement.blur()")
        for width, height in [(1440, 900), (390, 844)]:
            page.set_viewport_size({"width": width, "height": height})
            bulb.evaluate("el => el.scrollIntoView({block:'center'})")
            page.evaluate("() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)))")
            page.screenshot(path=OUT / f"mature-canopy-{width}.png")
            if width == 1440:
                bulb.screenshot(path=OUT / "mature-canopy-detail.png")
        browser.close()


def stage_strip():
    report = json.loads((OUT / "instrument-results.json").read_text())
    rect = report["1440"]["specimen"]["box"]
    bounds = tuple(round(rect[k]) for k in ("left", "top", "right", "bottom"))
    sheet = Image.new("RGB", (1280, 362), "#1d2527")
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("segoeui.ttf", 19)
    except OSError:
        font = ImageFont.load_default()
    for i, pct in enumerate([0, 25, 50, 100]):
        with Image.open(OUT / f"grow-1440-{pct:03}.png") as capture:
            frame = capture.convert("RGB").crop(bounds).resize((316, 316), Image.Resampling.LANCZOS)
        x = i * 320
        sheet.paste(frame, (x + 2, 2))
        draw.text((x + 12, 326), f"C branch    {pct}%", font=font, fill="#edf0ed")
    sheet.save(OUT / "branch-growth-strip.jpg", quality=94)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", nargs="?", default="http://127.0.0.1:3164")
    parser.add_argument("--strip-only", action="store_true")
    args = parser.parse_args()
    if not args.strip_only:
        capture(args.origin)
    stage_strip()

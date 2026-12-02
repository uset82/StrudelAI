"""Drive a disposable StrudelAI room and its real music endpoint with installed Chrome."""
import argparse
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import sync_playwright


PROMPT = "Make a 120 BPM house pattern with kick, hats and bass."
EDIT = "Change only the last bass bar."
MONITOR = """() => {
  const taps = [], connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(dest, ...args) {
    const result = connect.call(this, dest, ...args);
    if (dest === this.context.destination) {
      const analyser = this.context.createAnalyser(); analyser.fftSize = 2048;
      connect.call(this, analyser); taps.push(analyser);
    }
    return result;
  };
  window.journeyRms = () => taps.reduce((high, analyser) => {
    const wave = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(wave);
    return Math.max(high, Math.sqrt(wave.reduce((p,x)=>p+x*x,0)/wave.length));
  }, 0);
  window.journeySnapshots = [];
  const original = URL.createObjectURL.bind(URL);
  URL.createObjectURL = blob => {
    if (blob.type === 'application/json') blob.text().then(s => {
      const project = JSON.parse(s); if (project.tracks) window.journeySnapshots.push(project);
    });
    return original(blob);
  };
}"""


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def expression_tokens(source):
    """Retain note-string spacing but ignore the rack storage prefix and formatter's indentation."""
    return re.findall(r'"(?:\\.|[^"\\])*"|\S', source.removeprefix("expr:"))


def run(origin, evidence):
    room = "release-check-" + uuid4().hex
    evidence.mkdir(parents=True, exist_ok=True)
    report = {"room": room, "origin": origin, "verifiedAt": datetime.now(timezone.utc).isoformat(),
              "musicRequest": PROMPT, "bassRequest": EDIT, "agentResponses": []}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
        context.add_init_script("(" + MONITOR + ")()")
        page = context.new_page()
        page.set_default_timeout(18000)
        def response(r):
            if r.request.method == "POST" and r.url.split("?")[0].endswith("/api/agent"):
                report["agentResponses"].append(r.status)
        page.on("response", response)
        def shot(name):
            page.screenshot(path=evidence / (name + ".png"))
        def progress(label):
            print(label, flush=True)
            (evidence / "results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        def nav(label):
            page.locator('nav[aria-label="Studio workspaces"]').get_by_role("button", name=label, exact=True).click()
        def clips():
            return page.locator("[data-clip-id]").evaluate_all(
                "els=>els.map(e=>[e.dataset.clipId,e.getAttribute('aria-label'),e.closest('[data-lane-row]')?.dataset.laneRow])")
        def snapshot():
            count = page.evaluate("window.journeySnapshots.length")
            code.get_by_role("button", name="Export snapshot", exact=True).click()
            page.wait_for_function("n=>window.journeySnapshots.length>n", arg=count)
            return page.evaluate("window.journeySnapshots.at(-1)")
        try:
            navigation = page.goto(origin + "/?room=" + room + "#home", wait_until="domcontentloaded")
            assert navigation and navigation.ok
            html = navigation.text()
            build = re.search(r"<!DOCTYPE html><!--([A-Za-z0-9_-]+)-->", html, flags=re.IGNORECASE)
            if build:
                report["nextBuildId"] = build.group(1)
            assets = re.findall(r'<script[^>]+src="([^"]+/_next/static/[^"]+|/_next/static/[^"]+)"', html)
            if assets:
                report["scriptManifestSha256"] = digest("\n".join(assets))
            home = page.get_by_role("region", name="Music requests")
            home.get_by_label("Music request", exact=True).fill(PROMPT)
            home.get_by_role("button", name="Send", exact=True).click()
            result = home.get_by_role("region", name="Music result")
            result.wait_for(timeout=120000)
            assert "120 BPM" in result.inner_text(), result.inner_text()[:160]
            source = result.locator("pre").text_content()
            assert len(source) > 20
            report["sourceLength"] = len(source); report["sourceSha256"] = digest(source)
            report["builtIn"] = "built-in generator" in result.inner_text().lower()
            result.get_by_role("button", name="Play", exact=True).click()
            sample = page.wait_for_function("()=>{const v=window.journeyRms();return v>.001 && v}", timeout=30000).json_value()
            report["playbackRms"] = sample
            shot("home-playing")
            result.get_by_role("button", name="Stop", exact=True).click()
            progress("Home result produced audible output.")
            result.get_by_role("button", name="See code", exact=True).click()
            page.locator('[data-testid="studio-presentation"] .cm-content:visible').first.wait_for()
            result.get_by_role("button", name="Open in Studio", exact=True).click()
            editor = page.get_by_label("Strudel code editor", exact=True)
            editor.wait_for()
            got = editor.input_value()
            assert got.strip() == source.strip(), "Generated Home source did not open in Code"
            shot("home-source-in-code")
            page.get_by_role("button", name="Review tracks in rack", exact=True).click()
            code = page.get_by_role("region", name="Track drafts in Code", exact=True)
            failure = code.get_by_text(re.compile(r"Fix .* before staging the patch\."))
            if failure.count():
                raise AssertionError(failure.inner_text())
            code.get_by_role("button", name="Apply all tracks", exact=True).click()
            baseline = snapshot()
            assert baseline["tracks"]["bass"]
            report["generatedTrackRoles"] = [k for k, v in baseline["tracks"].items() if v and v != "expr:silence"]
            report["baselineRevision"] = baseline["revision"]
            progress("Reviewed Home tracks installed in Channel rack.")
            nav("Arrange")
            page.locator("[data-clip-id]").first.wait_for()
            initial = clips()
            first = page.locator("[data-clip-id]").first
            first.click(button="right")
            page.get_by_role("button", name="Shorten by one bar", exact=True).click()
            manual = clips()
            assert manual != initial, "Manual clip length did not change"
            report["manualClip"] = [initial[0][:2], manual[0][:2]]
            shot("manual-playlist")
            nav("Code")
            page.get_by_role("button", name="Channel rack", exact=True).click()
            prompt = page.get_by_label("Chat command input", exact=True).filter(visible=True).first
            prompt.fill(EDIT)
            prompt.press("Enter")
            draft = code.get_by_label("bass Strudel draft", exact=True)
            draft.wait_for(timeout=45000)
            proposed = draft.input_value()
            pending = snapshot()
            assert pending["tracks"] == baseline["tracks"] and pending["revision"] == baseline["revision"]
            assert expression_tokens(proposed) != expression_tokens(baseline["tracks"]["bass"]), "Chat opened the existing bass unchanged"
            code.get_by_text("Compare with applied track", exact=True).click()
            assert baseline["tracks"]["bass"] in code.locator("details pre").first.inner_text()
            shot("review-bass-edit")
            code.get_by_role("button", name="Apply draft", exact=True).click()
            applied = snapshot()
            assert applied["revision"] > baseline["revision"]
            assert expression_tokens(applied["tracks"]["bass"]) == expression_tokens(proposed), "Saved bass differs from reviewed draft"
            assert {k for k in applied["tracks"] if applied["tracks"][k] != baseline["tracks"][k]} == {"bass"}
            report["appliedRevision"] = applied["revision"]
            report["bassBeforeSha256"] = digest(baseline["tracks"]["bass"])
            report["bassAfterSha256"] = digest(proposed)
            nav("Arrange")
            page.locator("[data-clip-id]").first.wait_for()
            assert clips() == manual, "Applying the draft replaced manual Playlist clips"
            page.locator('button[aria-label="Sync session to Playlist"]').click()
            page.wait_for_function("args=>JSON.stringify([...document.querySelectorAll('[data-clip-id]')].map(e=>e.dataset.clipId))!==JSON.stringify(args)",
                                   arg=[c[0] for c in manual])
            assert clips() != manual
            shot("explicit-sync")
            report["status"] = "passed"
            progress("PASS: bass-only reviewed edit, manual Playlist survived, explicit sync updated clips.")
        except Exception as error:
            report["status"] = "failed"
            report["failure"] = str(error).split("Call log:")[0][:300]
            shot("failure")
            progress("FAIL: " + report["failure"])
            raise
        finally:
            context.close()
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--evidence", required=True, type=Path)
    args = parser.parse_args()
    run(args.origin.rstrip("/"), args.evidence)

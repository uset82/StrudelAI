"""Independent review of the mounted Grow instrument at 100% browser zoom."""
import argparse
import json
from pathlib import Path
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parent
ROOM = "grow-codex-design-review"
RADIAL = "#garden-radial-control"

GEOMETRY = """() => {
    const bulb = document.querySelector('#garden-radial-control');
    const svgs = bulb.querySelectorAll(':scope > svg');
    const [plant, ring] = svgs;
    const box = plant.getBoundingClientRect();
    const selected = plant.querySelector('g[data-selected]');
    const stems = [...selected.querySelectorAll('path[data-depth]')];
    const seed = plant.querySelector('circle[style*="garden-seed"]');
    const sector = [...ring.querySelectorAll('g[data-branch]')].find(el => el.getAttribute('aria-pressed') === 'true');
    const rgba = (el) => getComputedStyle(el).fill;
    const slot = document.querySelector('[data-slot][aria-pressed="true"]');
    return {plant:box.toJSON(),seed:{cx:seed.cx.baseVal.value,cy:seed.cy.baseVal.value,r:seed.r.baseVal.value,
            creases:seed.parentElement.querySelectorAll('path[class*="seedCrease"]').length},
            seedTone: [...plant.querySelectorAll('radialGradient[id*="seed"] stop')].map(s => getComputedStyle(s).stopColor),
            paths: stems.map(s => {const b=s.getBBox();return {depth:s.dataset.depth,box:{x:b.x,y:b.y,width:b.width,height:b.height},d:s.getAttribute('d'),color:rgba(s)};}),
            seedName:document.querySelector('.garden-seed header')?.innerText,
            pitches: [...ring.querySelectorAll('g[data-branch]')].map(s=>s.ariaLabel),
            pitch:sector?.ariaLabel,sectorFace:rgba(sector.querySelector('path')),
            selected:slot?.dataset.slot, slotText:slot?.textContent, slotBackground:getComputedStyle(slot).backgroundColor,
            slotInset:getComputedStyle(slot).boxShadow, slotBorder:getComputedStyle(slot).borderBottomColor,
            audibleListening:bulb.hasAttribute('data-listening'), radius:bulb.dataset.growth,
            signal:window.inspectSignal(), viewport:[innerWidth,innerHeight],
            reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
            width:document.documentElement.scrollWidth};
}"""

HITS = """() => {
    const bulb = document.querySelector('#garden-radial-control');
    const ring = bulb.querySelectorAll(':scope > svg')[1];
    const box=ring.getBoundingClientRect(), left=Math.ceil(box.left), top=Math.ceil(box.top);
    const width=Math.floor(box.right)-left, height=Math.floor(box.bottom)-top;
    const sectorIndex=(x,y)=>Number(document.elementFromPoint(x,y)?.closest('[data-branch]')?.dataset.branch ?? -1);
    const best=Array.from({length:12},()=>({side:0})), classic=[];
    let prevN=new Int8Array(width).fill(-1),prevS=new Int16Array(width);
    for(let j=0;j<height;j++) {
        const ns=new Int8Array(width).fill(-1), sizes=new Int16Array(width);
        for(let i=0;i<width;i++) {
            const n=sectorIndex(left+i+.5,top+j+.5);
            ns[i]=n;
            if(n===-1) continue;
            sizes[i]=i && j && ns[i-1]===n && prevN[i]===n && prevN[i-1]===n
                ? 1+Math.min(sizes[i-1],prevS[i],prevS[i-1]) : 1;
            if(sizes[i]>best[n].side) best[n]={side:sizes[i],x:left+i-sizes[i]+1,y:top+j-sizes[i]+1};
        }
        prevN=ns; prevS=sizes;
    }
    const cx=box.x+box.width/2,cy=box.y+box.height/2;
    for(let n=0;n<12;n++) {
        const a=(n*30-90)*Math.PI/180;
        const at=r=>({x:cx+Math.cos(a)*box.width*r,y:cy+Math.sin(a)*box.width*r});
        const m=at(.41),inner=at(.31);
        classic.push({index:n,x:m.x,y:m.y,label:ring.querySelector('[data-branch="'+n+'"]').ariaLabel,
            centerHit:sectorIndex(m.x,m.y),innerHit:sectorIndex(inner.x,inner.y),
            innerSurface:document.elementFromPoint(inner.x,inner.y)?.getAttribute('class')});
    }
    return {box:box.toJSON(),pixelCenters:best, probes:classic,
        slots:[...document.querySelectorAll('[data-slot]')].map(el=>({slot:el.dataset.slot,box:el.getBoundingClientRect().toJSON()}))};
}"""


def capture(origin, out):
    out.mkdir(parents=True,exist_ok=True)
    harness = (ROOT.parents[2] / "home-chat-integration/measure-garden.mjs").read_text(encoding="utf8")
    monitor = harness[harness.index("function installCapture()"):harness.index("function extractWav()")]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        ctx = browser.new_context(viewport={"width":1440,"height":900}, device_scale_factor=1,
                                  has_touch=True, reduced_motion="reduce")
        ctx.add_init_script(script="(()=>{"+monitor+";installCapture();window.inspectSignal=inspectSignal;})()")
        page = ctx.new_page()
        page.set_default_timeout(12000)
        page.goto(f"{origin}/?room={ROOM}#studio=garden",wait_until="domcontentloaded")
        page.locator(RADIAL+" [data-branch='3']").wait_for()
        page.locator(".garden-instrument").get_by_role("button",name="Bass",exact=True).click()
        page.get_by_label("Garden seed name").fill("subsoil")
        page.get_by_role("button",name="Plant seed",exact=True).click()
        page.get_by_label("Grow variation prompt").fill("Give this bass more bite")
        page.get_by_role("button",name="Grow 3",exact=True).click()
        slot=page.locator('[data-slot="B"]')
        slot.scroll_into_view_if_needed()
        slot_hit=slot.evaluate("""el=>{const b=el.getBoundingClientRect();const at=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
            return {box:b.toJSON(), hit:at?.getAttribute('class'), same:el.contains(at)};}""")
        page.screenshot(path=out/"desktop-slot-hit.png",animations="disabled")
        original=page.locator('[data-slot="Original"]')
        original.focus()
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        def focus_state():
            return page.evaluate("""() => {const current=document.activeElement;const style=getComputedStyle(current);return {
                pressed:document.querySelector('[data-slot][aria-pressed="true"]')?.dataset.slot,
                focused:current.dataset.slot,outline:style.outline,offset:style.outlineOffset};}""")
        arrow_state=focus_state()
        page.screenshot(path=out/"keyboard-navigation.png",animations="disabled")
        if arrow_state["pressed"]!="Original":
            original.press("Enter")
        slot.focus()
        focus=focus_state()
        page.screenshot(path=out/"original-selected-focus-b.png",animations="disabled")
        if slot_hit["same"]:
            slot.click()
        else:
            slot.focus()
            slot.press("Enter")
        page.wait_for_function("()=>document.querySelector('[data-slot=\"B\"]').ariaPressed==='true'")
        cold=page.evaluate("window.inspectSignal()")
        pitch=page.locator(RADIAL+' [data-branch="3"]')
        pitch.focus()
        pitch.press("Enter")
        growth=page.get_by_label("Branch growth",exact=True)
        def set_growth(pct):
            growth.fill(format(pct/100, "g"))
            page.wait_for_function("v => Number(document.querySelector('[aria-label=\"Branch growth\"]').value) === v",arg=pct/100)
        def center():
            page.locator(RADIAL).evaluate("(el) => el.scrollIntoView({block:'center',inline:'center',behavior:'instant'})")
        def screenshot(name):
            page.screenshot(path=out/name,animations="disabled")
        def wait_silent():
            page.wait_for_function("() => !window.inspectSignal().listening && window.inspectSignal().rms < .0001")
        wait_silent()
        records={}
        for width,height in [(1440,900),(1280,720),(390,844)]:
            page.set_viewport_size({"width":width,"height":height})
            for pct in (0,50,100):
                set_growth(pct)
                wait_silent()
                center()
                page.evaluate("document.fonts.ready")
                rec=page.evaluate(GEOMETRY)
                assert rec["reducedMotion"] and rec["selected"]=="B" and rec["pitch"].startswith("D#"), (rec["reducedMotion"],rec["selected"],rec["pitch"])
                assert rec["signal"]["rms"]<.0001 and not rec["audibleListening"]
                records[f"{width}-{pct}"]=rec
                screenshot(f"b-dsharp-{width}-{pct}.png")
        center()
        hit_results=page.evaluate(HITS)
        touch=ctx.new_cdp_session(page)
        touch.send("Emulation.setTouchEmulationEnabled",{"enabled":True})
        set_growth(50)
        center()
        pitch=hit_results["probes"][3]
        for n in [2,3,4,3]:
            pt=hit_results["probes"][n]
            touch.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[{"x":pt["x"],"y":pt["y"]}]})
            touch.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
            page.wait_for_function("n=>document.querySelector('#garden-radial-control [data-branch=\"'+n+'\"]').getAttribute('aria-pressed')==='true'",arg=n)
        unchanged=growth.input_value()
        assert float(unchanged)==.5
        wait_silent()
        screenshot("phone-pitch-tap.png")
        page.set_viewport_size({"width":1440,"height":900})
        center()
        box=page.locator(RADIAL+" > svg").first.bounding_box()
        x=box["x"]+box["width"]*(.5+.135+.5*.2)
        y=box["y"]+box["height"]*.5
        page.mouse.move(x,y)
        page.mouse.down()
        page.wait_for_function("()=>window.inspectSignal().listening && window.inspectSignal().rms>.002")
        sounded=page.evaluate(GEOMETRY)
        screenshot("b-audible-1440.png")
        page.mouse.up()
        wait_silent()
        stopped=page.evaluate(GEOMETRY)
        screenshot("b-released-1440.png")
        evidence={"room":ROOM,"desktopSlotCenter":slot_hit,"afterTwoRightArrows":arrow_state,"focusBOnly":focus,
                  "coldSelection":cold,"growth":records,"phoneHitTest":hit_results,
                  "touchNeighborOrder":[2,3,4,3],"DsharpGrowthAfterSectorTaps":unchanged,
                  "sounded":sounded,"released":stopped}
        (out/"geometry-and-signal.json").write_text(json.dumps(evidence,indent=2,ensure_ascii=False)+"\n",encoding="utf8")
        browser.close()
    sheet=Image.new("RGB",(3*440,472),"#263138")
    draw=ImageDraw.Draw(sheet)
    for i,growth_value in enumerate([0,50,100]):
        frame = Image.open(out/f"b-dsharp-1440-{growth_value}.png").convert("RGB")
        box=records[f"1440-{growth_value}"]["plant"]
        crop=frame.crop((round(box["left"]),round(box["top"]),round(box["right"]),round(box["bottom"])))
        crop.thumbnail((440,440))
        sheet.paste(crop,(i*440+(440-crop.width)//2,0))
        draw.text((i*440+12,449),f"Slot B   |   D#   |   {growth_value}% growth",fill="#EDF0ED")
    sheet.save(out/"b-growth-comparison.png")


if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--origin",default="http://127.0.0.1:3137")
    p.add_argument("--out",type=Path,default=ROOT)
    args=p.parse_args()
    capture(args.origin.rstrip("/"),args.out)

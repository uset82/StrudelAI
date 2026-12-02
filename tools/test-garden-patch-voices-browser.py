"""Measure Garden's actual native synth and sampled phrase paths in Chromium.

Run from the repository root: python tools/test-garden-patch-voices-browser.py
Uses the same Python Playwright/Chromium installation as the first-touch suite.
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright


RENDER = """async ({controls={}, captured={}, source='sine', eventSound, target='sd', wheelValue, liveChange=false}) => {
    const sr=48000, ctx=new OfflineAudioContext(2,sr, sr);
    const bus=new garden.GardenPatchBus(ctx,ctx.destination);
    const wheel=new garden.GardenFilterWheel();
    if (wheelValue !== undefined) wheel.set(wheelValue);
    const resolve=c=>garden.resolveGardenPatchControls(c,'subsoil',3,.65);
    bus.set(resolve(liveChange ? {} : controls),true);
    const sample=ctx.createBuffer(1,sr,sr), pcm=sample.getChannelData(0);
    for(let i=0;i<pcm.length;i++) pcm[i]=.28*Math.sin(2*Math.PI*220*i/sr)+.16*Math.sin(2*Math.PI*5500*i/sr);
    const drum=source==='sample', token=eventSound ?? (drum ? 'sd' : source);
    const event={onsetBeats:0, durationBeats:1, note:'A3',sampleToken:token,gain:.75,velocity:.8,controls:captured};
    const phrase={id:'probe',trackId:drum?'drums':'bass',targetSampleToken:drum?target:undefined,events:[event]};
    garden.scheduleGardenPhraseVoice(ctx,ctx.destination,.01,.30,event,phrase,undefined,
        drum ? {buffer:sample,playbackRate:1} : undefined,220,sample,()=>{},wheel,bus,resolve(controls).release);
    if(liveChange) {
        ctx.suspend(.12).then(()=>{bus.set(resolve(controls)); return ctx.resume()});
    }
    const rendered=await ctx.startRendering();
    const l=rendered.getChannelData(0),r=rendered.getChannelData(1);
    const rms=(v,a,b)=>{let s=0; for(let i=a;i<b;i++)s+=v[i]*v[i]; return Math.sqrt(s/(b-a))};
    const band=(hz,a,b)=>{let x=0,y=0;for(let i=a;i<b;i++){const t=2*Math.PI*hz*i/sr,w=.5-.5*Math.cos(2*Math.PI*(i-a)/(b-a));x+=l[i]*w*Math.cos(t);y+=l[i]*w*Math.sin(t);}return Math.hypot(x,y)/(b-a)};
    let crossings=0;for(let i=9610;i<13930;i++)if(l[i]<0&&l[i+1]>=0)crossings++;
    let hash=2166136261;
    for (const channel of [l,r]) {
        for (const byte of new Uint8Array(channel.buffer)) hash=Math.imul(hash ^ byte,16777619) >>> 0;
    }
    return {body:rms(l,9600,13920),right:rms(r,9600,13920),early:rms(l,2400,4800),tail:rms(l,16800,19200),hash,
        high:band(5500,9600,13920),low:band(220,9600,13920),hz:crossings/.09, cents:resolve(controls).pitchCents};
}"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--save-evidence', type=Path, metavar='FILE')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    build = """require('esbuild').buildSync({
        stdin: {contents: "export * from './src/lib/synplant/gardenPreviewVoice';export * from './src/lib/synplant/gardenFilterWheel';export * from './src/lib/synplant/gardenPatchControls'",resolveDir:process.cwd()},
        bundle:true,globalName:'garden',outfile:process.argv[1],logLevel:'silent'
    })"""
    chrome = (os.environ.get('AETHER_QA_BROWSER') or shutil.which('msedge') or shutil.which('chromium')
              or shutil.which('google-chrome'))
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as browsers:
        bundle = Path(directory, 'voices.js')
        subprocess.run(['node', '-e', build, str(bundle)], cwd=root, check=True)
        browser = browsers.chromium.launch(executable_path=chrome, headless=True)
        page = browser.new_page()
        page.add_script_tag(path=str(bundle))
        def render(**settings):
            return page.evaluate(RENDER, settings)

        dry = render()
        tuned = render(controls={'tuningCents': 600}, liveChange=True)
        quiet = render(controls={'volumeDb': -12})
        muted = render(controls={'volumeDb': -60})
        wet = render(controls={'effect': 1})
        long_release = render(controls={'releaseSeconds': .6})
        atonal = render(controls={'atonality': 1})
        captured_pitch = render(captured={'freq': 330})
        captured_room = render(captured={'room': 1, 'pan': .2})
        opened = render(source='sample', wheelValue=1)
        closed = render(source='sample', wheelValue=0)
        other = render(source='sample', eventSound='hh', captured={'room': .6, 'pan': .25})
        other_under_edit = render(source='sample', eventSound='hh', wheelValue=0,
                                  captured={'room': .6, 'pan': .25},
                                  controls={'tuningCents': 600, 'volumeDb': -60, 'effect': 1, 'releaseSeconds': 1})
        assert 300 <= tuned['hz'] <= 323 and abs(dry['early'] - tuned['early']) < 1e-6
        assert abs(quiet['body'] / dry['body'] - 10 ** (-12 / 20)) < .005 and muted['body'] == 0
        assert wet['tail'] > .001 and abs(wet['body'] - wet['right']) > .01
        assert long_release['tail'] > .01 and dry['tail'] < 1e-6
        assert 320 < captured_pitch['hz'] < 340 and captured_room['tail'] > .001
        assert abs(atonal['hz'] - 220 * 2 ** (atonal['cents'] / 1200)) < 12 and atonal == render(controls={'atonality': 1})
        assert opened['high'] / closed['high'] > 8 and .8 < opened['low'] / closed['low'] < 1.1
        assert other['hash'] == other_under_edit['hash'], 'neighbor changed during an isolated snare edit'
        assert opened['hash'] == render(source='sample', eventSound='hh')['hash'], 'open filter changed dry sample'
        result = {
            'browser': browser.version,
            'sample_rate_hz': 48000,
            'dry_pitch_hz': dry['hz'],
            'held_pitch_after_600_cents_hz': tuned['hz'],
            'relative_gain_at_minus_12_db': quiet['body'] / dry['body'],
            'muted_rms': muted['body'],
            'effect_left_rms': wet['body'], 'effect_right_rms': wet['right'], 'room_tail_rms': wet['tail'],
            'release_tail_at_600_ms_rms': long_release['tail'],
            'atonality_resolved_cents': atonal['cents'], 'atonality_measured_hz': atonal['hz'],
            'dry_sample_wheel_high_band_change_db': 20 * math.log10(opened['high'] / closed['high']),
            'replayed_source_frequency_hz': captured_pitch['hz'],
            'replayed_source_room_tail_rms': captured_room['tail'],
            'unselected_drum_pcm_hash_before_and_after': [other['hash'], other_under_edit['hash']],
        }
        evidence = json.dumps(result, indent=2)
        if args.save_evidence:
            args.save_evidence.write_text(evidence + '\n', encoding='utf8')
        print(evidence)
        browser.close()


if __name__ == '__main__':
    main()

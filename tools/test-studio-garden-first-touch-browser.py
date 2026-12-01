"""Exercise a real first touch without granting Chromium synthetic user activation.

python tools/test-studio-garden-first-touch-browser.py http://127.0.0.1:3163 --label local
Add --baseline for the pre-fix build and --save-evidence DIR for JSON/Opus.
Requires Python Playwright and installed Chromium (or AETHER_QA_BROWSER).
"""
import argparse
import base64
import json
import os
import shutil
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


PROBE = """(() => {
  const qa = window.firstTouchQA = { contexts: [], attempts: 0, mic: 0, workers: 0,
    oscillatorStarts: 0, levels: [], meters: [], failNext: false, recorder: null };
  window.AudioContext = new Proxy(window.AudioContext, {construct(Ctor, args) {
    qa.attempts++;
    if (qa.failNext) { qa.failNext = false; throw Error('Simulated unavailable audio output'); }
    const context = Reflect.construct(Ctor, args);
    qa.contexts.push(context);
    if (qa.delayNextResume) {
      qa.delayNextResume = false;
      const resume = context.resume.bind(context);
      // Keep a real audio context suspended like a device waiting for user activation.
      // Releasing the gate after touchend must never start the abandoned hold.
      const suspended = context.suspend();
      const gate = new Promise(resolve => { qa.releaseResume = resolve; });
      qa.resumeCalls = 0; qa.resumeSettled = 0;
      context.resume = async () => {
        qa.resumeCalls++;
        await suspended;
        await gate;
        try { return await resume(); }
        finally { qa.resumeSettled++; }
      };
    }
    return context;
  }});
  window.Worker = new Proxy(window.Worker, {construct(Ctor, args) {
    if (/ssnn|neuron|neural/i.test(String(args[0]))) qa.workers++;
    return Reflect.construct(Ctor, args);
  }});
  if (navigator.mediaDevices?.getUserMedia) navigator.mediaDevices.getUserMedia = () => {
    qa.mic++;
    return Promise.reject(new Error('Microphone access is outside this test'));
  };
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function(...args) {
    qa.oscillatorStarts++; return start.apply(this, args);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(dest, ...args) {
    const result = connect.call(this, dest, ...args);
    if (dest === this.context.destination) {
      const meter = this.context.createAnalyser(); meter.fftSize = 2048;
      connect.call(this, meter); qa.meters.push(meter);
    }
    return result;
  };
  setInterval(() => {
    let rms = 0;
    for (const meter of qa.meters) {
      const samples = new Float32Array(meter.fftSize); meter.getFloatTimeDomainData(samples);
      rms = Math.max(rms, Math.sqrt(samples.reduce((sum, v) => sum + v*v, 0)/samples.length));
    }
    qa.levels.push(rms);
  }, 35);
  qa.read = () => {
    const root = document.querySelector('#garden-radial-control');
    const enable = Array.from(document.querySelectorAll('button')).find(b =>
      (b.getAttribute('aria-label') || b.innerText).trim() === 'Enable Garden audio');
    const rect = enable?.getBoundingClientRect();
    return { rms: Math.max(0, ...qa.levels.splice(0)), contexts: qa.contexts.length,
      mic: qa.mic, neuralWorkers: qa.workers, attempts: qa.attempts, states: qa.contexts.map(c=>c.state),
      starts: qa.oscillatorStarts, activated: navigator.userActivation.hasBeenActive,
      listening: document.querySelector('.garden-instrument')?.dataset.gardenListening === 'true',
      enableVisible: !!rect && rect.width>=44 && rect.height>=44 && rect.left>=0 && rect.right<=innerWidth &&
        rect.top>=0 && rect.bottom<=innerHeight, growth: parseInt(root?.dataset.growth || '0', 10) };
  };
  qa.record = () => {
    const meter = qa.meters.at(-1);
    const dest = meter.context.createMediaStreamDestination();
    connect.call(meter, dest);
    const recorder = new MediaRecorder(dest.stream, {mimeType: 'audio/webm;codecs=opus'});
    const frames = [];
    recorder.ondataavailable = e => frames.push(e.data);
    qa.finish = () => new Promise(resolve => {
      recorder.onstop = async () => {
        meter.disconnect(dest); dest.stream.getTracks().forEach(t=>t.stop());
        const bytes = new Uint8Array(await new Blob(frames).arrayBuffer());
        let binary = '';
        for (let i=0; i<bytes.length; i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
        resolve(btoa(binary));
      };
      recorder.stop();
    });
    recorder.start();
  };
})();"""


class Phone:
    def __init__(self, playwright, executable, policy, base):
        options = {'headless': True, 'args': ['--autoplay-policy=' + policy]}
        if executable:
            options['executable_path'] = executable
        # Separate Chromium processes give every scenario a truly clean profile.
        self.browser = playwright.chromium.launch(**options)
        ctx = self.browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1,
                                       is_mobile=True, has_touch=True)
        ctx.add_init_script(PROBE)
        page = ctx.new_page()
        self.cdp = ctx.new_cdp_session(page)
        self.cdp.send('Page.navigate', {'url': base + '/?room=first-touch-' + uuid.uuid4().hex[:12] + '#studio=garden'})
        self.wait("document.querySelector('#garden-radial-control')?.dataset.plantSeed === 'bass:subsoil'")

    def read(self, expr):
        # Playwright page.evaluate and locator helpers can set hasBeenActive.
        # Only trusted Input.dispatchTouchEvent should ever grant activation.
        response = self.cdp.send('Runtime.evaluate', {'expression': expr, 'userGesture': False,
                                                      'returnByValue': True, 'awaitPromise': True})
        if 'exceptionDetails' in response:
            raise RuntimeError(response['result'].get('description', str(response['exceptionDetails'])))
        return response['result'].get('value')

    def wait(self, expr, seconds=35):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            result = self.read(expr)
            if result:
                return result
            time.sleep(.07)
        raise AssertionError('Timed out waiting for ' + expr)

    def state(self):
        state = self.read('firstTouchQA.read()')
        assert state['mic'] == state['neuralWorkers'] == 0, state
        return state

    def window(self, seconds):
        self.state()
        time.sleep(seconds)
        return self.state()

    def touch(self, kind, point=None):
        pts = [dict(point, id=7, radiusX=3, radiusY=3, force=.5)] if point else []
        self.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': pts})

    def branch(self):
        rect = self.read("""(()=>{const e=document.querySelector('#garden-radial-control');
          e.scrollIntoView({block:'center'});return e.getBoundingClientRect().toJSON()})()""")
        unit = rect['width']/200
        # On the default bass seed these coordinates are on the actual D# stem.
        return {'x': rect['x'] + 116.42*unit, 'y': rect['y'] + 92.45*unit}

    def button(self, label):
        return "Array.from(document.querySelectorAll('button')).find(b=>b.getClientRects().length && " + \
            "(b.getAttribute('aria-label')||b.innerText).trim()===" + json.dumps(label) + ")"

    def tap(self, label):
        selector = self.button(label)
        self.wait('Boolean(' + selector + ')', 8)
        point = self.read("""(e=>{e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();
          return {x:r.x+r.width/2,y:r.y+r.height/2}})(""" + selector + ')')
        self.touch('touchStart', point)
        self.touch('touchEnd')

    def drag(self, prefix, report, held=1.15):
        p = self.branch()
        self.touch('touchStart', p)
        report[prefix + 'Hold'] = self.window(held)
        self.touch('touchMove', dict(p, x=p['x']+18))
        report[prefix + 'Drag'] = self.window(.55)
        # Return to the original 25%, including when the test is pointed at Canner.
        self.touch('touchMove', p)
        self.touch('touchEnd')
        time.sleep(.45)
        report[prefix + 'Release'] = self.window(.20)
        release = report[prefix + 'Release']
        assert not release['listening'] and release['rms'] < .001 and release['growth'] == 25, release

    def cold(self):
        cold = self.window(.2)
        assert not cold['activated'] and not cold['listening'], cold
        assert cold['attempts'] == cold['contexts'] == cold['starts'] == cold['rms'] == 0, cold
        return cold


def audible(report, prefix):
    for phase in ('Hold', 'Drag'):
        state = report[prefix + phase]
        assert state['listening'] and state['rms'] > .012, (phase, state)
    assert report[prefix + 'Hold']['growth'] == 25 and report[prefix + 'Drag']['growth'] > 25, report
    starts = report[prefix + 'Hold']['starts']
    assert starts > 0 and starts == report[prefix + 'Drag']['starts'], 'Dragging must sustain one graph without retriggering it'


def save_recording(phone, directory, label, name):
    if not directory:
        return
    data = base64.b64decode(phone.read('firstTouchQA.finish()'))
    assert len(data) > 1500, 'Expected a native destination recording'
    path = directory / (label + '-' + name + '.webm')
    path.write_bytes(data)


def scenario(pw, binary, origin, opts, policy, which):
    phone = Phone(pw, binary, policy, origin)
    try:
        result = {'cold': phone.cold()}
        if not opts.baseline:
            assert result['cold']['enableVisible'], 'Cold phone viewport must expose Enable Garden audio'
        if which == 'late':
            phone.read('firstTouchQA.delayNextResume=true')
            phone.touch('touchStart', phone.branch())
            phone.wait("firstTouchQA.resumeCalls>=1", 3)
            result['pendingHold'] = phone.window(.10)
            assert result['pendingHold']['states'] == ['suspended'] and result['pendingHold']['starts'] == 0
            phone.touch('touchEnd')
            phone.read('firstTouchQA.releaseResume()')
            phone.wait("firstTouchQA.contexts[0].state==='running' && firstTouchQA.resumeCalls===firstTouchQA.resumeSettled")
            result['afterLateResume'] = phone.window(.55)
            after = result['afterLateResume']
            after['resumesSettled'] = phone.read('firstTouchQA.resumeSettled')
            assert after['starts'] == after['rms'] == 0 and not after['listening'], after
        elif which == 'direct':
            phone.drag('first', result, held=2.05)
            if opts.baseline:
                assert result['firstHold']['rms'] == result['firstDrag']['rms'] == 0
                assert result['firstHold']['attempts'] == result['firstDrag']['attempts'] == 0
                phone.drag('repeat', result)
                audible(result, 'repeat')
            elif policy == 'no-user-gesture-required':
                audible(result, 'first')
            else:
                first = result['firstHold']
                assert first['attempts'] >= 1, 'First touch must attempt browser unlock'
                # Some devices accept the first down. Chromium's strict policy
                # usually rejects it, in which case late release must stay silent.
                if first['rms'] > .012:
                    audible(result, 'first')
                else:
                    assert first['starts'] == 0 and not first['listening'], first
                    assert result['firstRelease']['starts'] == 0, result['firstRelease']
                    assert phone.read('Boolean(' + phone.button('Retry audio') + ')'), 'Expected unlock recovery'
                    phone.tap('Retry audio')
                    phone.wait("firstTouchQA.contexts.some(c=>c.state==='running')")
                    assert phone.window(.2)['rms'] < .001
                    phone.drag('retry', result)
                    audible(result, 'retry')
        else:
            if which == 'error':
                phone.read('firstTouchQA.failNext=true')
            phone.tap('Enable Garden audio')
            if which == 'error':
                phone.wait('Boolean(' + phone.button('Retry audio') + ')')
                result['error'] = phone.window(.18)
                assert result['error']['attempts'] == 1 and result['error']['rms'] == 0, result
                phone.tap('Retry audio')
            phone.wait("firstTouchQA.contexts.some(c=>c.state==='running')")
            result['enabled'] = phone.window(.30)
            assert result['enabled']['rms'] == result['enabled']['starts'] == 0, result
            if opts.save_evidence and which == 'enable':
                phone.read('firstTouchQA.record()')
            phone.drag('enabled', result)
            audible(result, 'enabled')
            if which == 'enable':
                save_recording(phone, opts.save_evidence, opts.label, 'enabled-touch')
        return result
    finally:
        phone.browser.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('origin')
    ap.add_argument('--baseline', action='store_true')
    ap.add_argument('--save-evidence', type=Path)
    ap.add_argument('--label', choices=['baseline', 'local', 'live'], default='local')
    opts = ap.parse_args()
    url = urlsplit(opts.origin)
    host = url.hostname
    assert (host in ('localhost', '127.0.0.1', '::1') and url.scheme == 'http') or \
        opts.origin.rstrip('/') == 'https://strudelzeroai.canner.app', 'Unknown studio target'
    assert not url.username and not url.password and url.path in ('', '/') and not url.query and not url.fragment
    if opts.save_evidence:
        opts.save_evidence.mkdir(parents=True, exist_ok=True)
    binary = os.environ.get('AETHER_QA_BROWSER') or next((str(path) for path in [
        Path('C:/Program Files/Google/Chrome/Application/chrome.exe'),
        Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'),
    ] if path.is_file()), None) or shutil.which('chromium')
    report = {'origin': opts.origin, 'baseline': opts.baseline, 'device': 'Chromium emulated touch 390x844',
              'evidence': 'Native output analyser; strict autoplay uses fresh profile and passive CDP queries.', 'scenarios': {}}
    with sync_playwright() as pw:
        for name, policy, kind in [
            ('strictFirst', 'user-gesture-required', 'direct'),
            ('permissiveFirst', 'no-user-gesture-required', 'direct'),
            ('enableFirst', 'user-gesture-required', 'enable'),
            ('blockedThenRetry', 'user-gesture-required', 'error'),
            ('releaseBeforeResume', 'user-gesture-required', 'late'),
        ]:
            if opts.baseline and kind != 'direct':
                continue
            report['scenarios'][name] = scenario(pw, binary, opts.origin.rstrip('/'), opts, policy, kind)
            print(name + ' passed', flush=True)
    if opts.save_evidence:
        (opts.save_evidence / (opts.label + '.json')).write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    else:
        print(json.dumps(report))


if __name__ == '__main__':
    main()

# Quota recovery on Home

The normal Home request returned a five-track musical response after one simulated provider 429. The fixture below called the real `POST` handler and counted the actual provider fetches and built-in pipeline invocations. The provider transport was mocked. Run from the repository root in PowerShell.

| Check | Observed |
|---|---|
| External provider calls for one normal Home request | 1, the initial 429. No subsequent calls. |
| Built-in pipeline invocations | 1. It received the same prompt, source and 96 BPM session context. |
| Response | HTTP 200, `update_tracks`, drums/bass/melody/voice/fx, built-in generator notice and no variation flag. |
| Client dispatch, source inspection | One Home POST site. No variation scheduling, automatic evaluation, audio unlock or socket emit in the Home request handler. |
| Variation request retried after provider quota | The existing suite counted one provider call and one built-in variation across both attempts. The second response matched the first. |
| Timeout during variation | The mock provider received an abort. The response returned built-in tracks with the notice within the suite’s 5-second limit. |

## Normal Home POST

The shell filters output to the fixture’s result. The in-memory fixture intercepts every provider call before the route is imported and sets a synthetic credential for that process.

```powershell
@'
const assert = require('node:assert/strict');
process.env.OPENROUTER_API_KEY = 'fixture';
process.env.MUSIC_AGENT_PIPELINE = 'default';
process.env.OPENROUTER_MODEL = 'fixture-model';
process.env.OPENROUTER_FALLBACK_MODELS = 'fixture-fallback';
let external = 0;
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  assert.equal(new URL(request.url).hostname, 'openrouter.ai');
  external++;
  return Response.json({error:{message:'Rate limit exceeded',code:429}},{status:429});
};
const {POST} = require('./src/app/api/agent/route.ts');
const {buildLocalMusicAgentPipeline,setLocalPipelineOverride} = require('./src/lib/music-agent/pipeline.ts');
const {resetProviderQuotaCooldown} = require('./src/lib/music-agent/providerFallback.ts');
const thoughtNotice = 'Made with the built-in generator.';
const hook = require('node:fs').readFileSync('src/hooks/useSonicSocket.ts', 'utf8');
const src = hook.split('const sendHomeRequest =')[1].split('const sendCommand =')[0];
assert.equal(src.split('await postMusicRequest(').length - 1, 1);
assert.doesNotMatch(src, /requestVariation\(|evalStrudelCode\(|ensureAudioReady\(|\.emit\(/);
const source='note("g2")\n// exact input context';
const prompt='Make a 96 BPM boom bap beat with dusty drums and bass';
let builds=0;
setLocalPipelineOverride(input => {
  builds++;
  assert.equal(input.prompt, prompt);
  assert.equal(input.currentCode,source);
  assert.equal(input.currentState.bpm,96);
  return buildLocalMusicAgentPipeline(input);
});
(async () => {
 const response=await POST(new Request('http://localhost/api/agent',{method:'POST',body:JSON.stringify({prompt,currentCode:source,currentState:{bpm:96},frequencyData:null})}));
 const data = await response.json();
 assert.equal(response.status,200);
 assert.equal(data.type,'update_tracks');
 assert.deepEqual(Object.keys(data.tracks).sort(),['bass','drums','fx','melody','voice']);
 assert.ok(data.thought.includes(thoughtNotice));
 assert.equal(data.variationAvailable,undefined);
 assert.equal(builds,1);
 assert.equal(external,1);
 console.log('HOME_QUOTA_OK: ordinary Home POST, one external call returned 429, zero further provider calls, one built-in generation, exact prompt/context, five tracks, fallback notice. Home dispatch inspected: one API call; zero variation/auto-eval/audio-unlock/room emits.');
})().catch(err=>{ console.error('HOME_QUOTA_FAILED:',err.message); process.exitCode=1; }).finally(()=>{setLocalPipelineOverride(null);resetProviderQuotaCooldown();});
'@ | node --import tsx --input-type=commonjs 2>&1 | Select-String 'HOME_QUOTA_'
if ($LASTEXITCODE -ne 0) { throw 'The Home quota fixture failed.' }
```

## Retry and timeout

```powershell
npx tsx test_agent_variation.ts
```

The result was `Agent variation regressions passed.` The assertions are in [test_agent_variation.ts](../../../../../test_agent_variation.ts). These are local mocked-provider checks. Browser playback, visible notices and deployed provider availability require their respective integration checks.

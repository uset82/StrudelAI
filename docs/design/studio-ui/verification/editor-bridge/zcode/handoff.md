# Local editor bridge handoff

## T0 workspace and reproduction

- The worktree was created at `D:/Proyectos/StrudelAI-main/StrudelAI-editor-bridge` from `f4363c7` on `codex/zcode-editor-bridge`. `npm ci` installed 853 packages. The local app responded on port 3171 and the broker bound to port 43761.
- The project MCP registration launched snapshot mode. The SDK client returned revision 0 and listed no editor apply tool. The desktop configuration had no `strudel-studio` entry.
- The broker required a separate process with an explicit origin for port 3171. Its existing live CLI required a session ID and token at launch. The isolated app reported hosted pairing disabled.
- Local browser consent offered read and track draft scopes. The MCP exposed track staging, while editor apply and playback were absent.
- The pairing snapshot read the five-track project. The visible Code editor resolved its own room draft and ran the separate `code-editor` audio layer.

The built-in browser control check and same-chat approvals require the user's Claude session. The automated baseline used the MCP SDK and the local application.

- T1. Core diff, approval binding, hash parity, validation, and undo checks passed (7 tests).
- T2. Older drafts, first Workspace writes, and independent take revisions passed (9 core tests total).
- T3. Loopback protocol, editor queue, owner receipts, scope enforcement, origin set and credential-checked tombstones implemented. The 23 existing pairing checks passed.
- T4. Runtime MCP pairing passed an SDK smoke test against the real broker. The 25 CLI tests passed after isolating a pre-existing Strudel startup notice from the JSON protocol streams.
- T5. Browser execution and consent are wired to the Code workspace, with its normal write, Run mix, Stop and meter paths. All nine editor browser checks passed.
- T6. Local v1.3 editor capabilities and the setup guide are published. The Studio suite passed with the updated inventory and discovery assertions.
- T7. Chromium applied the starter's one-line bass edit from `.lpf(520)` to `.lpf(620)`, kept a newer typed edit intact, rejected invalid code, required a local audio unlock, ran the approved revision, stopped and undid it, and verified explicit revoke and closed-tab lease expiry.
- T8. Claude Code's local configuration connects the original Code project to this worktree. Claude Desktop now has the absolute stdio entry for device-local Cowork. The original chat detected the config change, and its built-in browser is open to the local Code editor with the pairing controls visible. The original chat completed the same-chat acceptance documented below after the connector finished loading.

- T9. This handoff records the isolated branch, setup, regression checks, screenshots and remaining Claude acceptance.

## Connect, authorize and revoke

1. From this worktree, run `$env:PORT = '3171'` and `npm run dev` in PowerShell. In a second terminal, run `node --import tsx tools/studio-pairing.ts --origin=http://127.0.0.1:3171`.
2. Open [local Code](http://127.0.0.1:3171/#studio=code). In the original Claude Code chat, finish its pending prompt, then reload or reconnect `strudel-studio`. The project-local override points to this worktree and is stored in Claude's local config. For a fresh Code chat in this worktree, approve its project MCP entry. For device-local Cowork, reload Claude Desktop's local MCP config when the active chat has finished.
3. In Code, open the wrench, select **Connect an IDE locally**, and opt in to sharing the Code editor. Enable **Allow edits I approve in chat (Undo available)** and **Allow Run/Stop in this tab** as needed. Create a pairing code and use `studio_pair` in your own Claude chat. An SDK launch from Claude's config directory listed 38 tools, including all nine editor tools.
4. Read the editor and preview a single-line change. Approve the exact diff to apply it, then separately approve the revision to run it. If the audio engine is locked, click **Run mix** once. Stop and undo from Claude or use **Undo** beside the latest apply in the pairing panel.
5. Use **Disconnect IDE** or `studio_disconnect` to revoke the pairing. Closing the tab expires the browser lease within 30 seconds of its last heartbeat. The broker discards its sessions when stopped.

See the [Studio IDE guide](../../../../../STUDIO_IDE_GUIDE.md) for setup details and error recovery. The project-only override can be removed with `claude mcp remove --scope local strudel-studio` from the original project. The Cowork entry is separate in Claude Desktop's local config.

## Verification

| Check | Result |
| --- | --- |
| `npm run test:studio` | 155 passed, 1 optional deployment check skipped |
| `npm run test:studio-cli` | 25 passed |
| `npm run test:studio-joined` | 42 passed |
| `npm run test:studio-hosted-pairing` | 66 passed, 1 PGlite two-process check skipped, with the test-only preload below |
| `node --import tsx --test test_studio_editor_bridge.ts test_studio_editor_mcp.ts` | 14 passed |
| `node --import tsx --test test_studio_pairing.ts test_studio_browser_pairing_relay.ts` | 35 passed |
| `npx tsc --noEmit --incremental false` | Passed |
| `npm run lint` | Passed, with two pre-existing unused-variable warnings |
| `npm run build` | Passed with the existing GLB assets excluded from Tailwind scanning |
| `npm run test:music-quality` | Passed |
| `node tools/test-studio-editor-bridge-browser.mjs http://127.0.0.1:3171` | 9 passed in Chrome |

The hosted CLI and test worker inherit an existing Strudel startup notice on stdout that interferes with reading their first JSON frame. The passing hosted run preloaded the stdio guard only in those two existing child entry points. It used the unmodified hosted implementations and test cases.

~~~powershell
$guard = [Uri]::new((Join-Path (Get-Location).Path 'tools/studio-stdio.ts')).AbsoluteUri
$bootstrap = "if (process.argv[1]?.replaceAll(String.fromCharCode(92), '/').endsWith('/src/lib/studio/hosted/server.ts') || (process.env.CONFORMANCE_START_AT_MS && process.argv[1]?.endsWith('redeem-worker.ts'))) await import('$guard')"
$previous = $env:NODE_OPTIONS
try {
    $env:NODE_OPTIONS = '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import=data:text/javascript,' + [Uri]::EscapeDataString($bootstrap)
    npm run test:studio-hosted-pairing
} finally {
    $env:NODE_OPTIONS = $previous
}
~~~

The existing view-browser harness timed out on CDP `Page.navigate` in both Edge and Chrome. The independent Playwright cold-navigation check reused its `observeViewActivity` instrumentation. Hub, Code, Arrange, Garden, DJ, SSNN and Voice all reported zero AudioContexts, Workers and microphone requests before a user gesture.

## Acceptance evidence

- The browser applied the approved source as a new Workspace revision while playback stayed idle. [Applied editor screenshot](editor-bridge-applied.png)
- Remote Run after the local gesture measured −6.5 dBFS peak and −15.7 dBFS RMS, with `heard: "unknown"`. [Running editor screenshot](editor-bridge-running.png)
- Claude completed the T0 browser-control check in the original Desktop chat. It reported changing the bass cutoff, running and stopping playback, and restoring the original source. Tool visibility in Cowork and speaker or headphone audibility remain unverified.

## Claude Desktop retest

After the MCP tools finished loading in the original Claude Desktop Code chat, a fresh fixture pairing code was issued and sent in the same step. The isolated browser showed `IDE paired` within seven seconds.

| Same-chat check | Observed result |
| --- | --- |
| Pair, state, preview and apply | Claude read the isolated room and previewed only bass `.lpf(520)` → `.lpf(620)`. The preview left the source unchanged. After the exact diff was approved, the visible editor showed the new value at Workspace revision 1. |
| Cold Run | `user_action_required`. The editor and playback remained idle. |
| Run after a local gesture | Run mix unlocked the isolated browser. After local Stop returned it to idle, Claude ran revision 1 remotely. The browser reported −6.9 dBFS peak and −18.2 dBFS RMS, with `heard: "unknown"`. |
| Stop and Undo | Playback returned to idle. Undo restored the exact original source as revision 2. |
| Invalid source | `validate_code` returned `invalid_code` for the unfinished `s(` expression. |
| Stale preview | After the browser's manual edit to `.lpf(530)`, the approved old preview for `.lpf(630)` returned `revision_conflict`. The browser retained the manual text and idle playback. |
| Browser disconnect | After restoring the fixture and selecting Disconnect IDE, Claude's next `get_project_state` returned `pairing_revoked`. |

The fixture ended with the original text, idle playback, and no pairing. Cowork visibility and physical speaker or headphone audibility remain unverified. The prior Chromium suite separately verified closed-tab lease expiry. The native CLI's earlier model-authentication error did not recur in the signed-in Desktop chat.



## Files changed

- Core and transport. `editorBridge.ts`, `codeSandbox.ts`, `homeCodeDrafts.ts`, the local pairing broker, HTTP route and launcher.
- Host. `.mcp.json`, the stdio server, live client and editor tool handler. `studio-cli.ts` and the shared stdio guard keep dependency notices out of machine-readable streams.
- Browser. `useCodeEditorBridge.ts`, `StudioPairingPanel.tsx`, the browser pairing types, relay, lane projection and the integration in `SonicInterface.tsx`.
- Documentation and checks. Capabilities, discovery schema, IDE guide, regression tests, Chromium acceptance harness and these verification artifacts.
- Build. Tailwind's source scanner treated bytes in the tracked `ARNONEURO.glb` mesh as an invalid utility. `src/app/globals.css` excludes GLB binaries from source scanning.

## Limited integration edits

~~~diff

diff --git a/src/agents/StrudelCodeAudioValidationAgent/skills/validateMusicalSyntax.ts b/src/agents/StrudelCodeAudioValidationAgent/skills/validateMusicalSyntax.ts
index 0d5c932..318059d 100644
--- a/src/agents/StrudelCodeAudioValidationAgent/skills/validateMusicalSyntax.ts
+++ b/src/agents/StrudelCodeAudioValidationAgent/skills/validateMusicalSyntax.ts
@@ -16,8 +16,6 @@ const SUPPORTED_TOP_LEVEL = new Set([
   'note', 's', 'sound', 'sample', 'stack', 'seq', 'cat', 'silence', 'm',
 ]);

-// These are defined for future use in auto-completion and deep validation
-// eslint-disable-next-line @typescript-eslint/no-unused-vars
 const SUPPORTED_CHAINABLE = new Set([
   // Sample / note control
   'n', 'bank', 'speed', 'begin', 'end', 'unit',
@@ -243,3 +241,5 @@ export function validateMusicalSyntax(code: string): SyntaxValidationResult {
     warnings,
   };
 }
+
+export { SUPPORTED_TOP_LEVEL, SUPPORTED_CHAINABLE };
diff --git a/src/components/SonicInterface.tsx b/src/components/SonicInterface.tsx
index 4844fa9..871d0ed 100644
--- a/src/components/SonicInterface.tsx
+++ b/src/components/SonicInterface.tsx
@@ -14,8 +14,9 @@ const WorkstationCanvas3D = dynamic(
     () => import('./turntable3d/WorkstationCanvas3D').then(mod => mod.WorkstationCanvas3D),
     { ssr: false },
 );
-import { editRoomDraft, openHomeTake, readRoomDrafts } from '@/lib/studio/homeCodeDrafts';
+import { codeDraftRevision, editRoomDraft, openHomeTake, readRoomDrafts } from '@/lib/studio/homeCodeDrafts';
 import { useArrangementDraft } from '@/hooks/useArrangementDraft';
+import { useCodeEditorBridge } from '@/hooks/useCodeEditorBridge';
 import { useSsnnPresetDraft } from '@/hooks/useSsnnPresetDraft';
 import { useSsnnLabFiles } from '@/hooks/useSsnnLabFiles';
 import { useVoicePresetDraft } from '@/hooks/useVoicePresetDraft';
@@ -293,7 +294,7 @@ function DraftCodeView(props: React.ComponentProps<typeof StrudelCodeView> & { s
     if (!literal) return <StrudelCodeView {...props}/>;
     return <div className="wb-literal-source">
         <div><strong>Full mix</strong><label><input type="checkbox" checked={live} onChange={e => { cancelRun(); setLive(e.target.checked); }}/> Live typing</label>
-            <button type="button" onClick={() => void run()}>Run mix</button>
+            <button type="button" title="Run mix (Ctrl+Enter or ⌘+Enter)" onClick={() => void run()}>Run mix</button>
             <button type="button" onClick={() => { cancelRun(); onCodeChange?.(formatStrudelDisplayCode(code)); setLiteral(false); }}>Format source</button>
             <button type="button" onClick={async () => {
                 try { change(await navigator.clipboard.readText()); } catch { setError('Use Paste inside the editor.'); }
@@ -331,11 +332,11 @@ function stereoMeterChannels(analyser: AnalyserNode): readonly [AnalyserNode, An
 export default function SonicInterface() {
     const [presentation, setPresentation] = useState(() => isStudioHome(new URL(location.href)));
     const stopOnHome = useRef<() => void>(() => {});
-    const [draftKey] = useState(() => {
+    const [draftRoom] = useState(() => {
         const params = new URLSearchParams(location.search);
-        const room = (params.get('room') || params.get('roomId') || readLocal('sonic_room') || 'default').trim();
-        return 'strudelai:source:v1:' + encodeURIComponent(room || 'default') + ':';
+        return (params.get('room') || params.get('roomId') || readLocal('sonic_room') || 'default').trim() || 'default';
     });
+    const draftKey = 'strudelai:source:v1:' + encodeURIComponent(draftRoom) + ':';
     const [drafts, setDrafts] = useState(() => readRoomDrafts(draftKey, readLocal));
     const selectedDraft = drafts.items.find(d => d.id === drafts.active);
     const editorDraft = selectedDraft?.source ?? null;
@@ -344,7 +345,11 @@ export default function SonicInterface() {
         setDrafts(next);
         writeLocal(draftKey + 'drafts', JSON.stringify(next));
     };
-    const setEditorDraft = (source: string) => saveDrafts(editRoomDraft(drafts, source));
+    const setEditorDraft = (source: string) => {
+        const next = editRoomDraft(drafts, source);
+        saveDrafts(next);
+        return { room: draftRoom, documentId: next.active, revision: codeDraftRevision(next.items.find(draft => draft.id === next.active)) };
+    };
     const [homeTakes, setHomeTakes] = useState<HomeTake[]>([]);
     const [selectedTake, setSelectedTake] = useState(0);
     const [homeError, setHomeError] = useState('');
@@ -863,7 +868,8 @@ export default function SonicInterface() {
     useEffect(() => {
         if (state?.isPlaying || arrangement.isPlaying) stopEditor();
     }, [state?.isPlaying, arrangement.isPlaying, stopEditor]);
-    const handleRunCode = useCallback(async (source: string) => {
+    const handleRunCode = useCallback(async (source: string, authorized?: () => boolean): Promise<'playing' | 'idle' | 'superseded'> => {
+        if (authorized && !authorized()) return 'superseded';
         const ticket = ++editorRequest.current;
         const previousLayer = editorLayer.current;
         discardVariation();
@@ -874,18 +880,28 @@ export default function SonicInterface() {
         if (playlist.isPlaying) updatePlaylist({ ...playlist, isPlaying: false });
         setLocalTransport('stop');
         setTransportMode('PAT');
-        if (!source.trim() || source.trim() === 'silence') { stopEditor(); return; }
+        if (!source.trim() || source.trim() === 'silence') { stopEditor(); return 'idle'; }
         setEditorPlayback('starting');
         try {
-            const unlocked = isTransportAudioUnlocked() || await startSession();
-            if (ticket !== editorRequest.current) return;
+            const unlocked = isTransportAudioUnlocked() || (!authorized && await startSession());
+            if (ticket !== editorRequest.current) return 'superseded';
             if (!unlocked) throw new Error('Audio could not start. Check your output device and run the code again.');
             if (typeof draftTempo === 'number' && draftTempo >= 40 && draftTempo <= 240) setTempoBpm(draftTempo);
             editorLayer.current = true;
-            await updateAudioLayer('code-editor', source);
-            if (ticket === editorRequest.current) setEditorPlayback('playing');
+            let committed = false;
+            await updateAudioLayer('code-editor', source, authorized ? {
+                transportStart: { canStart: () => authorized() && ticket === editorRequest.current, committed: () => { committed = true; } },
+            } : undefined);
+            if (ticket !== editorRequest.current) return 'superseded';
+            if (authorized && !committed) {
+                editorLayer.current = previousLayer;
+                setEditorPlayback(previousLayer ? 'playing' : 'idle');
+                return 'superseded';
+            }
+            setEditorPlayback('playing');
+            return 'playing';
         } catch (error) {
-            if (ticket !== editorRequest.current) return;
+            if (ticket !== editorRequest.current) return 'superseded';
             editorLayer.current = previousLayer;
             setEditorPlayback(previousLayer ? 'playing' : 'idle');
             throw error;
@@ -1367,6 +1383,21 @@ export default function SonicInterface() {
         </details>
     </>;
     const activeMusicalKey = gardenView?.musicalKey ?? (songMode ? arrangement.scale : state?.scale) ?? 'C minor';
+    const writeEditorSource = (source: string) => {
+        const written = setEditorDraft(source);
+        setCurrentCode(source);
+        setSourceRevision(value => value + 1);
+        return written;
+    };
+    const editorBridge = useCodeEditorBridge({
+        room: draftRoom, documentId: selectedDraft?.id ?? 'live', label: selectedDraft?.label ?? 'Live editor',
+        revision: codeDraftRevision(selectedDraft), source: editorDraft ?? formatStrudelDisplayCode(editorSource),
+        view: presentation ? 'home' : viewForMode(viewMode),
+        visible: !presentation && viewMode === 'simple' && (codeTab === 'living' || codeTab === 'source'),
+        bpm: draftTempo ?? tempo, key: activeMusicalKey, editorPlayback, transport: playbackStatus,
+        audioUnlocked: isTransportAudioUnlocked, write: writeEditorSource, run: handleRunCode, stop,
+        meter: () => readStudioMixerLevels(getStudioMasterAnalyser())?.master,
+    });
     const activeCodeDraft = studioProject.draft;
     const codeRefinementCard = viewMode === 'simple' && (activeCodeDraft || variation === 'ready' || variation === 'auditioning') ? (
         <CodeRefinementCard
@@ -1566,7 +1597,8 @@ export default function SonicInterface() {
                             onRequestPlay={() => void beginPlay()} onPositionChange={setBeatPosition} onSessionSync={() => setProjectName('Session arrangement')}/>
                         <details className="wb-tools" open={playlistDraftTools || Boolean(arrangementDraftControls.draft)} onToggle={e => setPlaylistDraftTools(e.currentTarget.open)}><summary>Arrangement drafts</summary><ArrangementDraftPanel {...arrangementDraftControls}/></details>
                     </div>
-                    <div hidden={viewMode !== 'simple'} className="wb-pane wb-code">
+                    <div hidden={viewMode !== 'simple'} className="wb-pane wb-code" data-editor-audio-prompt={editorBridge.needsAudio || undefined}>
+                        {editorBridge.needsAudio && <style>{`[data-editor-audio-prompt] button[title^="Run mix"] { outline: 2px solid var(--g3d-brass); outline-offset: 2px; }`}</style>}
                         {(() => {
                             const codeDraftTabs: CodeDraftTab[] = drafts.items.length > 0
                                 ? drafts.items.map(d => ({ id: d.id, label: d.label, active: drafts.active === d.id }))
@@ -1584,7 +1616,7 @@ export default function SonicInterface() {
                                 draftTabs={codeDraftTabs}
                                 onSelectDraftTab={id => { if (drafts.active !== id) switchDraft(id); }}
                                 onCodeChange={text => { setEditorDraft(text); setCurrentCode(text); }}
-                                onRun={handleRunCode}/>;
+                                onRun={editorBridge.runFromEditor}/>;
                             return <div className={vibeStyles.shell} data-vibecoder-workspace="true">
                                 <header className={vibeStyles.header}>
                                     <div className={vibeStyles.brandGroup}>
@@ -1626,13 +1658,13 @@ export default function SonicInterface() {
                                                     setCodeTab('rack');
                                                 }}>Review tracks in rack</button>}
                                                 {editorDraft !== null && sessionSource && sessionSource !== editorDraft && <button type="button" className="optical-key optical-key--secondary" onClick={() => {
-                                                    setEditorDraft(sessionSource); setCurrentCode(sessionSource); setSourceRevision(value => value + 1);
+                                                    writeEditorSource(sessionSource);
                                                 }}>Load session code</button>}
                                                 <MixerDraftPanel {...mixer.controls}/>
                                                 <StudioPairingPanel project={studioProject} onGardenExchange={logLocalExchange} arrangement={arrangementSnapshot} ssnn={ssnn.snapshot} voice={voice.snapshot} mixer={mixer.snapshot}
                                                     stageDraft={stagePairedDraft} djPort={djActions} djEvents={djEvents} reviewDj={reviewDj} meter={() => readStudioMixerLevels(analyser)}
                                                     stagePairedArrangement={stagePairedArrangement} stagePairedSsnn={ssnn.stagePaired} stagePairedVoice={voice.stagePaired} stagePairedMixer={mixer.stagePaired}
-                                                    isTransportAudioUnlocked={isTransportAudioUnlocked} performPairedTransport={performPairedTransport}/>
+                                                    isTransportAudioUnlocked={isTransportAudioUnlocked} performPairedTransport={performPairedTransport} editorBridge={editorBridge}/>
                                             </div>
                                         </details>
                                     </div>
diff --git a/src/lib/audio/workstationMasterBus.ts b/src/lib/audio/workstationMasterBus.ts
index 558379f..444a7b6 100644
--- a/src/lib/audio/workstationMasterBus.ts
+++ b/src/lib/audio/workstationMasterBus.ts
@@ -15,6 +15,9 @@ import {
     type WorkstationStemPatterns,
 } from '@/store/useWorkstationStore';
 import type { InstrumentType } from '@/types/sonic';
+import { checkWorkstationCodeSandbox } from '@/lib/studio/codeSandbox';
+
+export { checkWorkstationCodeSandbox, UNSAFE_CODE_PATTERN } from '@/lib/studio/codeSandbox';

 export interface WorkstationMasterBusNodes {
     context: AudioContext;
@@ -30,9 +33,6 @@ export interface WorkstationMasterBusNodes {

 const attachedBuses = new WeakMap<GainNode, WorkstationMasterBusNodes>();

-const UNSAFE_CODE_PATTERN =
-    /\b(?:window|document|globalThis|fetch|XMLHttpRequest|WebSocket|eval|Function|process|require|import|localStorage|sessionStorage|indexedDB|cookie|constructor|__proto__|prototype)\b/;
-
 export const SPECTRUM_16_BANDS_HZ = [
     32, 45, 63, 90, 125, 180, 250, 355, 500, 710, 1000, 1400, 2000, 4000, 8000, 16000,
 ] as const;
@@ -207,22 +207,6 @@ export function readWorkstation16BandSpectrum(out?: Float32Array): Float32Array
     return target;
 }

-/** Validate that user/AI Strudel code does not contain unsafe browser/Node JS escapes. */
-export function checkWorkstationCodeSandbox(source: string): { ok: true } | { ok: false; error: string } {
-    const trimmed = source.trim();
-    if (!trimmed) {
-        return { ok: false, error: 'Strudel pattern is empty.' };
-    }
-    const match = trimmed.match(UNSAFE_CODE_PATTERN);
-    if (match) {
-        return {
-            ok: false,
-            error: `Blocked non-musical identifier "${match[0]}" in sandboxed Strudel editor.`,
-        };
-    }
-    return { ok: true };
-}
-
 function isSilentStem(code: string | undefined): boolean {
     if (!code) return true;
     const trimmed = code.trim();
~~~

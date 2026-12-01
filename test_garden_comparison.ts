import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import type { GardenCandidates, GardenPhrase, GardenPlantSnapshot, GardenVariationRequest } from './src/lib/studio/gardenComparison';
import { createGardenComparisonPort } from './src/lib/studio/gardenComparisonPort';
import { applyGardenCandidate } from './src/lib/studio/gardenApply';

const roomId = 'grow-baseline-1a76510';
const target = {trackId:'bass'} as const;
const source = "expr:note('c2 ~ eb2 g2').s('triangle').gain(0.6)";
const timbre = {synth:'square', cutoffHz:1200, resonance:1.2, attack:0.02, decay:0.2};
const family: GardenCandidates = {
    A:{id:'a', timbre}, B:{id:'b', timbre:{...timbre,cutoffHz:1800}}, C:{id:'c',timbre:{...timbre,cutoffHz:2400}},
};
const phrase: GardenPhrase = {source:'track', trackId:'bass', bpm:120, cycles:2,
    events:[{onset:0.5, duration:0.25, note:36, gain:0.6, velocity:0.75}]};
const request: GardenVariationRequest = {version:1, roomId, projectRevision:12, plantRevision:7,
    requestId:'r1', intent:'Give this bass more bite', target};

function mount(options: {source?:string; read?:()=>GardenPhrase|null; record?:()=>Promise<GardenPhrase|null>} = {}) {
    let project = {...createStudioProject({bass:options.source ?? source}),revision:12};
    let grows = 0;
    let reads = 0;
    const plant: GardenPlantSnapshot = {seed:'subsoil', depth:'wild', sounding:false, plantRevision:7, target,
        selectedBranch:3, growth:Array(12).fill(0.5), selectedSlot:'Original',candidates:null};
    const port = createGardenComparisonPort({
        room:()=>roomId, project:()=>project, tempo:()=>120,
        read(){reads++; return options.read ? options.read() : phrase;},
        record:options.record ?? (async()=>null),
        write(t,c){const edited=applyGardenCandidate(project,t,c); project=edited.project; return edited.result;},
    });
    const unmount = port.registerInstrument({inspect:()=>plant, grow(){grows++; plant.candidates=family; return family;}});
    return {port,plant,unmount, stats:()=>({reads,grows}), getProject:()=>project, changeProject:()=>{project={...project,revision:project.revision+1};}};
}

test('only the live room, target and revision can grow a family, and retries acknowledge it once', () => {
    const {port,stats,plant,changeProject} = mount();
    const reason = (raw:unknown) => {const r=port.requestVariations(raw);return r.status === 'rejected' && r.reason;};
    assert.equal(reason({...request, roomId:'other'}),'wrong_room');
    assert.equal(reason({...request, target:{trackId:'fx'}}),'wrong_target');
    assert.equal(reason({...request, intent:' '}),'invalid_request');
    const receipt = port.requestVariations(request);
    assert.deepEqual(receipt,{status:'ready', roomId, requestId:'r1', projectRevision:12, plantRevision:7,candidateIds:{A:'a',B:'b',C:'c'}});
    assert.deepEqual(port.requestVariations(request),receipt);
    assert.equal(reason({...request,intent:'warmer'}),'id_conflict');
    assert.equal(port.inspect()?.sounding,false);
    const original = port.auditionSource(target);
    plant.selectedSlot='B';
    assert.deepEqual(port.auditionSource(target),original);
    assert.deepEqual(stats(),{reads:1,grows:1});
    changeProject();
    assert.equal(reason(request),'stale');
    assert.equal(port.apply({...request,projectRevision:13,slot:'B',candidateId:'b'}).status,'stale');
});

test('Apply creates one existing Studio Undo entry; an unsafe program offers a separate editable reference', () => {
    const {port,getProject}=mount();
    port.requestVariations(request);
    assert.equal(port.apply({...request,slot:'B',candidateId:'a'}).status,'stale');
    assert.deepEqual(port.apply({...request,slot:'B',candidateId:'b'}),{status:'applied',projectRevision:13});
    const applied=getProject();
    assert.equal(applied.undo.length,1);
    assert.ok(applied.tracks.bass.includes("note('c2 ~ eb2 g2')"));
    assert.ok(applied.tracks.bass.includes('.gain(0.6)'));
    assert.equal(dispatchStudioCommand(applied,'code_undo',{baseRevision:13}).project.tracks.bass,source);
    const handWritten='myInstrument(inputFromMyController)';
    const custom=mount({source:handWritten});
    custom.port.requestVariations(request);
    const review=custom.port.apply({...request,slot:'B',candidateId:'b'});
    assert.equal(review.status,'review');
    assert.equal(review.draft?.originalSource,handWritten);
    assert.ok(review.draft?.referenceSource.includes('1800'));
    assert.equal(custom.getProject().revision,12);
});

test('a missing track has a reference; only a completed, attributable capture replaces it', async () => {
    let finish!: (p:GardenPhrase|null)=>void;
    const {port,unmount}=mount({read:()=>null,record:()=>new Promise(resolve=>{finish=resolve;})});
    assert.deepEqual(port.auditionSource(target),{kind:'reference',note:'c2'});
    assert.deepEqual(port.auditionSource({trackId:'drums',drumVoice:'sd'}),{kind:'reference',hit:'sd'});
    const signal=new AbortController().signal;
    const empty=port.capture(target,signal);finish(null);
    assert.equal(await empty,null);
    const recording=port.capture(target,signal);
    const take: GardenPhrase = {...phrase,source:'capture'};
    finish(take);
    assert.equal(await recording,take);
    assert.deepEqual(port.auditionSource(target),{kind:'phrase',phrase:take});
    const late=port.capture(target,signal);
    unmount();
    finish(take);
    assert.equal(await late,null);
    assert.equal(port.inspect(),null);
});

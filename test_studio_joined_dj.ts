import assert from 'node:assert/strict';
import test from 'node:test';
import { runJoinedDjScenario } from './tools/studio-joined-dj';

test('saved DJ scenario requires local approval and observes one server-confirmed complete fade', async () => {
    let approved = false, prepared = false, fades = 0, planId = '', fadeId = '', polls = 0;
    const blank = () => ({ assetId: null as string | null, playing: false });
    const p = { revision: 7, tracks: { bass: 's("bd")' }, dj: { decks: { A: blank(), B: blank() }, crossfader: 0 } };
    const report = await runJoinedDjScenario({
        project: async () => structuredClone(p),
        post: async (lane, body) => {
            if ('plan' in body) { assert.equal(lane, 'dj-drafts'); planId = body.requestId; }
            else {
                assert.equal(lane, 'commands'); assert.ok(approved && prepared);
                const cmd = body.command;
                if (cmd.action === 'play') p.dj.decks[cmd.deck].playing = true;
                if (cmd.action === 'perform_transition') {
                    assert.equal(cmd.planRequestId, planId); assert.equal(p.dj.decks.A.playing, true);
                    fades++; fadeId = body.requestId;
                }
                if (cmd.action === 'stop') p.dj.decks.A.playing = p.dj.decks.B.playing = false;
            }
            return 'pending';
        },
        status: async (lane, id) => {
            if (lane === 'requests') return approved ? 'staged' : 'pending';
            if (id === fadeId && polls++ > 0) { p.dj.crossfader = 1; return 'completed'; }
            return 'scheduled';
        },
    }, {
        approve: async () => { assert.ok(planId); approved = true; p.dj.decks.A.assetId = 'dj-demo-extended'; p.dj.decks.B.assetId = 'dj-demo-drama'; },
        prepare: async () => { assert.ok(approved); prepared = true; },
    }, async () => {});
    assert.equal(fades, 1); assert.ok(report.ok); assert.equal(report.scenario, 'dj.hosted.demo-phrase');
});

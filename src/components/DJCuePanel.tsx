'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { openDjCueOutput, supportsDjCueOutput, type DjCueOutput } from '@/lib/dj/cueOutput';

type Deck = 'A' | 'B';
type CueGraph = { context: AudioContext; sourceA: AudioNode; sourceB: AudioNode };
const button = 'rounded border border-white/15 px-2.5 py-1 text-xs text-slate-100 hover:border-cyan-300/60 disabled:opacity-40';

export function DJCuePanel({ active, canCueA, canCueB, getGraph }: {
    active: boolean;
    canCueA: boolean;
    canCueB: boolean;
    getGraph: () => Promise<CueGraph>;
}) {
    const [supported, setSupported] = useState<boolean | null>(null);
    const [connected, setConnected] = useState(false);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [deck, setDeck] = useState<Deck | null>(null);
    const [notice, setNotice] = useState('');
    const current = useRef<{ graph: CueGraph; output: DjCueOutput; source?: AudioNode } | null>(null);
    const request = useRef<AbortController | null>(null);

    const release = useCallback(() => {
        request.current?.abort();
        request.current = null;
        const old = current.current;
        current.current = null;
        if (old?.source) {
            try { old.source.disconnect(old.output.input); } catch { /* already disconnected */ }
        }
        old?.output.close();
    }, []);

    useEffect(() => { setSupported(supportsDjCueOutput()); return release; }, [release]);
    useEffect(() => {
        if (active) return;
        release();
        setDeck(null);
        setConnected(false);
        setConfirmed(false);
        setBusy(false);
        setNotice('');
    }, [active, release]);

    useEffect(() => {
        const outlet = current.current;
        if (!outlet || !connected) return;
        if (outlet.source) {
            try { outlet.source.disconnect(outlet.output.input); } catch { /* already disconnected */ }
            outlet.source = undefined;
        }
        const source = confirmed && deck === 'A' && canCueA ? outlet.graph.sourceA : confirmed && deck === 'B' && canCueB ? outlet.graph.sourceB : undefined;
        if (source) {
            source.connect(outlet.output.input);
            outlet.source = source;
        }
        return () => {
            if (!source || outlet.source !== source) return;
            try { source.disconnect(outlet.output.input); } catch { /* already disconnected */ }
            outlet.source = undefined;
        };
    }, [deck, connected, confirmed, canCueA, canCueB]);

    async function chooseOutput() {
        if (!active || !supported || request.current || current.current) return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice('');
        const graph = getGraph();
        try {
            const output = await openDjCueOutput(graph.then(({ context }) => context), undefined, {
                signal: controller.signal,
                onLost: () => {
                    release();
                    setDeck(null);
                    setConnected(false);
                    setConfirmed(false);
                    setBusy(false);
                    setNotice('The device changed. Cue audio is off; choose an output again.');
                },
            });
            if (controller.signal.aborted) { output.close(); return; }
            current.current = { output, graph: await graph };
            setConnected(true);
            setNotice('Confirm that Test cue sounds only in your headphones, then select a deck.');
        } catch (error) {
            void graph.catch(() => {});
            if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : 'The separate cue output could not be opened.');
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    function stopCue() {
        release();
        setDeck(null);
        setConnected(false);
        setConfirmed(false);
        setBusy(false);
        setNotice('Headphone cue is off.');
    }

    function testCue() {
        try {
            current.current?.output.testTone();
        } catch {
            setNotice('The test tone could not play. Disconnect and select your output again.');
        }
    }

    return (
        <section aria-label="DJ headphone cue" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-white/10 bg-[#10161d] p-3">
            <div className="min-w-[210px] flex-1 space-y-1 text-xs text-slate-400">
                <h3 className="font-semibold text-slate-100">Headphone cue</h3>
                <p>Listen to a playing file deck before its fader and crossfader, without sending cue audio to the master or recorder.</p>
                {supported === false && <p role="status">A separate output cannot be selected in this browser. Cue stays off.</p>}
                {notice && <p role="status" className="text-slate-200">{notice}</p>}
                {connected && <label className="flex items-center gap-2 text-slate-200">
                    <input type="checkbox" checked={confirmed} onChange={event => {
                        setConfirmed(event.currentTarget.checked);
                        if (!event.currentTarget.checked) setDeck(null);
                    }} /> I hear the test only in my headphones.
                </label>}
            </div>
            <div className="flex flex-wrap gap-2">
                {!connected && <button type="button" className={button} onClick={() => void chooseOutput()} disabled={!supported || busy}>Choose headphones</button>}
                {busy && <button type="button" className={button} onClick={stopCue}>Cancel cue setup</button>}
                {connected && (
                    <>
                        <button type="button" className={button} onClick={testCue}>Test cue</button>
                        <button type="button" className={button} disabled={!confirmed || !canCueA} aria-pressed={deck === 'A' && canCueA} onClick={() => setDeck(deck === 'A' ? null : 'A')}>Cue A</button>
                        <button type="button" className={button} disabled={!confirmed || !canCueB} aria-pressed={deck === 'B' && canCueB} onClick={() => setDeck(deck === 'B' ? null : 'B')}>Cue B</button>
                        <button type="button" className={button} onClick={stopCue}>Turn cue off</button>
                    </>
                )}
            </div>
        </section>
    );
}

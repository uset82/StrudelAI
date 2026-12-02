import { z } from 'zod';
import {
    gardenOriginalControlsSchema, gardenTimbreSchema, gardenVariationRequestSchema, type GardenOriginalControlsRequest,
    type GardenApplyResult, type GardenAuditionSource, type GardenCandidate, type GardenComparisonPort,
    type GardenInstrumentPort, type GardenPhrase, type GardenTarget, type GardenVariationReceipt,
} from './gardenComparison';
import type { StudioProject } from './commands';

const candidate = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), timbre: gardenTimbreSchema });
const family = z.strictObject({ A: candidate, B: candidate, C: candidate });
const sameTarget = (a: GardenTarget, b: GardenTarget) => a.trackId === b.trackId && a.drumVoice === b.drumVoice;

interface Services {
    room(): string;
    project(): StudioProject;
    tempo(): number;
    read(track: GardenTarget['trackId'], source: string, bpm: number): GardenPhrase | null;
    record(track: GardenTarget['trackId'], bpm: number, signal: AbortSignal): Promise<GardenPhrase | null>;
    write(target: GardenTarget, candidate: GardenCandidate): GardenApplyResult;
    writeOriginal?(request: GardenOriginalControlsRequest): GardenApplyResult;
}

export function createGardenComparisonPort(services: Services): GardenComparisonPort {
    let instrument: GardenInstrumentPort | null = null;
    let frozen: { key: string; phrase: GardenPhrase | null } | null = null;
    let activeTake: AbortController | null = null;
    let base: { room: string; project: number; plant: number; ids: string[] } | null = null;
    const receipts = new Map<string, { fingerprint: string; receipt: GardenVariationReceipt }>();
    const phraseKey = (target: GardenTarget) => JSON.stringify([services.room(), target.trackId,
        services.project().tracks[target.trackId], services.tempo()]);

    function reset() {
        activeTake?.abort();
        activeTake = null;
        frozen = null;
        base = null;
        receipts.clear();
    }
    function inspect() {
        if (!instrument) return null;
        return { ...instrument.inspect(), version: 1 as const, roomId: services.room(), projectRevision: services.project().revision };
    }
    function auditionSource(target: GardenTarget): GardenAuditionSource {
        const key = phraseKey(target);
        if (frozen?.key !== key) {
            frozen = {key, phrase: services.read(target.trackId, services.project().tracks[target.trackId], services.tempo())};
        }
        if (frozen.phrase) return {kind: 'phrase', phrase: frozen.phrase};
        return target.trackId === 'drums' ? {kind: 'reference', hit: target.drumVoice || 'bd'}
            : {kind: 'reference', note: target.trackId === 'bass' ? 'c2' : 'c4'};
    }
    return {
        registerInstrument(next) {
            reset();
            instrument = next;
            return () => { if (instrument === next) { instrument = null; reset(); } };
        },
        inspect,
        requestVariations(raw) {
            const parsed = gardenVariationRequestSchema.safeParse(raw);
            if (!parsed.success) return {status: 'rejected', requestId: '', reason: 'invalid_request'};
            const request = parsed.data;
            const { requestId } = request;
            function reject(reason: Extract<GardenVariationReceipt, {status:'rejected'}>['reason']): GardenVariationReceipt {
                return {status:'rejected', requestId, reason};
            }
            if (request.roomId !== services.room()) return reject('wrong_room');
            const current = inspect();
            if (!current || !instrument) return reject('unavailable');
            if (request.projectRevision !== current.projectRevision || request.plantRevision !== current.plantRevision) return reject('stale');
            if (!sameTarget(request.target, current.target)) return reject('wrong_target');
            const fingerprint = JSON.stringify(request);
            const cached = receipts.get(requestId);
            if (cached) return cached.fingerprint === fingerprint ? cached.receipt : reject('id_conflict');
            const grown = family.safeParse(instrument.grow(request));
            if (!grown.success) return reject('unavailable');
            const { A, B, C } = grown.data;
            const ids = [A.id, B.id, C.id];
            const shown = instrument.inspect().candidates;
            if (new Set(ids).size !== 3 || !shown || shown.A.id !== A.id || shown.B.id !== B.id || shown.C.id !== C.id) return reject('unavailable');
            base = {room: current.roomId, project: current.projectRevision, plant: current.plantRevision, ids};
            auditionSource(request.target);
            const receipt = {status: 'ready' as const, requestId, roomId: current.roomId, projectRevision: current.projectRevision,
                plantRevision: current.plantRevision, candidateIds: {A: A.id, B: B.id, C: C.id}};
            if (receipts.size >= 128) receipts.delete(receipts.keys().next().value!);
            receipts.set(requestId, {fingerprint, receipt});
            return receipt;
        },
        auditionSource,
        async capture(target, signal) {
            const initial = inspect();
            if (signal.aborted || !initial || !sameTarget(initial.target, target)) return null;
            activeTake?.abort();
            const take = new AbortController();
            activeTake = take;
            const key = phraseKey(target);
            const stop = () => take.abort();
            signal.addEventListener('abort', stop, {once:true});
            try {
                const phrase = await services.record(target.trackId, services.tempo(), take.signal);
                const current = inspect();
                if (take.signal.aborted || !current || !sameTarget(target, current.target) || current.projectRevision !== initial.projectRevision
                    || key !== phraseKey(target) || !phrase?.events.length || phrase.trackId !== target.trackId) return null;
                frozen = {key, phrase};
                return phrase;
            } finally {
                signal.removeEventListener('abort', stop);
                if (activeTake === take) activeTake = null;
            }
        },
        applyOriginalControls(raw) {
            const current = inspect();
            if (!current || !services.writeOriginal) return {status:'unavailable', reason:'Open Grow to apply the Original controls.'};
            const parsed = gardenOriginalControlsSchema.safeParse(raw);
            if (!parsed.success) return {status:'review', reason:'Choose valid patch controls.'};
            const request = parsed.data;
            if (current.selectedSlot !== 'Original' || !sameTarget(request.target, current.target) || current.roomId !== request.roomId
                || current.projectRevision !== request.projectRevision || current.plantRevision !== request.plantRevision
                || current.selectedBranch !== request.controlPoint.branch || current.growth[current.selectedBranch] !== request.controlPoint.growth) {
                return {status:'stale', reason:'Track or plant changed. Review the Original controls again.'};
            }
            return services.writeOriginal(request);
        },
        apply(request) {
            const current = inspect();
            if (!current) return {status:'unavailable', reason:'Open Grow to review the sound.'};
            const chosen = current.candidates?.[request.slot];
            if (!base || !chosen || chosen.id !== request.candidateId || !base.ids.includes(chosen.id)
                || !sameTarget(request.target, current.target) || base.room !== current.roomId || current.roomId !== request.roomId
                || base.project !== current.projectRevision || request.projectRevision !== current.projectRevision
                || base.plant !== current.plantRevision || request.plantRevision !== current.plantRevision) {
                return {status:'stale', reason:'Track or plant changed. Grow again.'};
            }
            return services.write(request.target, chosen);
        },
    };
}

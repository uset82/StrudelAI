/** Cycle numbers use Strudel's clock. Bar 1 starts at `origin` in that clock. */
export type LiveClock = {
    cycle: number;
    scheduledThrough: number;
    audioTime: number;
    secondsPerBar: number;
    alarm?: (audioTime: number, callback: () => void) => () => void;
};
export type LiveTiming = { takeId: string; afterBar: number; quantize: 'next_bar' | 'next_phrase' };
export type LiveChange = { track: string; kind: string; value: string | number | boolean };
export type LiveBoundary = { bar: number; cycle: number; audioTime: number; secondsPerBar: number };
export type LiveReceipt = { requestId: string; status: 'armed' | 'applied' | 'expired'; targetBar: number; actualBar?: number; reason?: string };
export type LiveEntry = { requestId: string; label: string; bar: number; seconds: number; changes: LiveChange[] };
export type LiveTakeSnapshot = {
    takeId: string; bar: number; section: string; recording: boolean; state: 'idle' | 'running' | 'tail' | 'ended';
    endBar: number; elapsedSeconds: number; next: { requestId: string; label: string; targetBar: number } | null; ledger: LiveEntry[];
};
export type LiveTakeCommand = {
    requestId: string; timing: LiveTiming; label: string; changes: LiveChange[];
    prepare: (at: LiveBoundary, current: () => boolean) => void | Promise<void>;
    applied?: () => boolean;
    cancel?: () => void;
};
type Armed = { command: LiveTakeCommand; boundary: LiveBoundary; ready: boolean };
type TakeConfig = {
    bars: number; bpm: number; sections: { bar: number; name: string }[]; tailSeconds: number; onTail?: () => void; onEnd?: () => void;
};
type Options = { clock: () => LiveClock | null; persist?: (snap: LiveTakeSnapshot) => void; previous?: LiveTakeSnapshot };
const empty: LiveTakeSnapshot = {takeId:'', bar:0, section:'', recording:false, state:'idle', endBar:0, elapsedSeconds:0, next:null, ledger:[]};

export class LiveTake {
    private view: LiveTakeSnapshot;
    private listeners = new Set<() => void>();
    private receipts = new Map<string, LiveReceipt>();
    private pending = new Map<string, Armed>();
    private timer?: ReturnType<typeof setInterval>;
    private cancelEnd?: () => void;
    private cancelTail?: () => void;
    private tailStarted = false;
    private config?: TakeConfig;
    private origin = 0;
    private downbeat = 0;
    private end = 0;
    constructor(private options: Options) {
        const last = options.previous;
        this.view = last?.takeId ? { ...last, recording:false, next:null, state:'ended' } : { ...empty };
        for (const entry of this.view.ledger) this.receipts.set(entry.requestId, {
            requestId:entry.requestId, status:'applied', targetBar:entry.bar, actualBar:entry.bar,
        });
    }
    snapshot = () => this.view;
    originCycle = () => this.origin;
    subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
    receipt = (id: string) => this.receipts.get(id);
    /** Log a manual studio action only after its audio change was accepted. */
    confirmNow(label: string, changes: LiveChange[]) {
        if (!this.config || this.tailStarted || !changes.length) return;
        const clock = this.options.clock();
        if (!clock) return;
        const seconds = Math.max(0, clock.audioTime - this.downbeat);
        const bar = Math.max(1, Math.min(this.config.bars, Math.floor(clock.cycle - this.origin) + 1));
        const requestId = globalThis.crypto.randomUUID();
        this.receipts.set(requestId,{requestId,status:'applied',targetBar:bar,actualBar:bar});
        this.publish({ledger:[...this.view.ledger,{requestId,label,changes,bar,seconds}]}, true);
    }
    cancel(requestId: string, reason: string) {
        // An audio gate may already have sounded while its JS receipt observer was asleep.
        if (this.pending.has(requestId)) this.reconcileNow();
        return this.pending.has(requestId) ? this.expire(requestId,reason) : this.receipt(requestId);
    }
    private publish(patch: Partial<LiveTakeSnapshot>, save = false) {
        this.view = { ...this.view, ...patch };
        this.listeners.forEach(fn => fn());
        if (save) this.options.persist?.(this.view);
    }
    private publishNext() {
        const first = Array.from(this.pending.values()).sort((a,b) => a.boundary.bar - b.boundary.bar)[0];
        this.publish({ next:first ? {requestId:first.command.requestId, label:first.command.label, targetBar:first.boundary.bar} : null }, true);
    }
    begin(config: TakeConfig) {
        if (this.config) throw Error('A take is already running.');
        const clock = this.options.clock();
        if (!clock || !(clock.secondsPerBar > 0)) throw Error('Run the Code mix before starting a take.');
        if (!Number.isInteger(config.bars) || config.bars < 1 || config.bars > 4096 ||
            !Number.isFinite(config.tailSeconds) || config.tailSeconds < 0 || config.tailSeconds > 60)
            throw Error('Choose 1-4096 bars and a tail of 0-60 seconds.');
        // Capture the actual transport rate. All audio ramps and the take end share this mapping.
        if (!Number.isFinite(config.bpm) || Math.abs(240 / clock.secondsPerBar - config.bpm) > .1)
            throw Error('The take tempo must match the playing Code transport.');
        this.origin = Math.ceil(Math.max(clock.cycle,clock.scheduledThrough));
        this.tailStarted = false;
        this.downbeat = clock.audioTime + (this.origin - clock.cycle) * clock.secondsPerBar;
        this.end = this.downbeat + config.bars * clock.secondsPerBar + config.tailSeconds;
        this.config = { ...config, sections:config.sections.slice().sort((a,b) => a.bar-b.bar) };
        this.receipts.clear();
        this.publish({ ...empty, takeId:globalThis.crypto.randomUUID(), state:'running', endBar:config.bars,
            bar:0, section:this.config.sections[0]?.name ?? '', ledger:[] }, true);
        this.timer = setInterval(this.tick, 80);
        this.cancelTail = clock.alarm?.(this.end-config.tailSeconds, this.startTail);
        this.cancelEnd = clock.alarm?.(this.end, () => {
            this.startTail();
            this.tick();
            if (!this.config) return;
            this.publish({elapsedSeconds:this.end-this.downbeat});
            this.stop();
        });
        return this.view;
    }
    setRecording(recording: boolean) { if (recording !== this.view.recording) this.publish({recording},true); }
    private startTail = () => {
        if (!this.config || this.tailStarted) return;
        this.tailStarted = true;
        this.publish({state:'tail',bar:this.config.bars});
        this.config.onTail?.();
    };
    private expire(id: string, reason: string, actualBar?: number) {
        const receipt = this.receipts.get(id)!;
        if (receipt.status !== 'armed') return receipt;
        const item = this.pending.get(id);
        this.pending.delete(id);
        if (actualBar === undefined) {
            const clock = this.options.clock();
            actualBar = clock && this.config ? Math.max(0, Math.min(this.config.bars, Math.floor(clock.cycle-this.origin)+1)) : this.view.bar;
        }
        const result: LiveReceipt = { ...receipt, status:'expired', actualBar, reason };
        this.receipts.set(id,result);
        try { item?.command.cancel?.(); } finally { this.publishNext(); }
        return result;
    }
    arm(command: LiveTakeCommand): LiveReceipt {
        return this.reserve(command, false);
    }

    /** Local controls mean the next playable boundary. Dated controller commands retain their deadline. */
    armNextAvailable(command: LiveTakeCommand): LiveReceipt {
        return this.reserve(command, true);
    }

    private reserve(command: LiveTakeCommand, allowFollowingBoundary: boolean): LiveReceipt {
        const { requestId, timing } = command;
        const old = this.receipts.get(requestId);
        if (old) return old;
        const clock = this.options.clock();
        const afterBar = allowFollowingBoundary && clock
            ? Math.max(timing.afterBar, Math.floor(Math.max(clock.cycle, clock.scheduledThrough) - this.origin) + 1)
            : timing.afterBar;
        const targetBar = timing.quantize === 'next_bar' ? afterBar + 1 : Math.ceil(afterBar / 8) * 8 + 1;
        this.receipts.set(requestId, {requestId,status:'armed',targetBar});
        const cycle = this.origin + targetBar - 1;
        if (!this.config || !clock || timing.takeId !== this.view.takeId || !Number.isInteger(timing.afterBar) ||
            timing.afterBar < 0 || timing.afterBar > Math.max(0,Math.floor(clock.cycle-this.origin)+1) ||
            targetBar > this.view.endBar || cycle <= Math.max(clock.cycle,clock.scheduledThrough)) {
            return this.expire(requestId,'The requested musical boundary has passed or is outside this take.');
        }
        const boundary = {bar:targetBar, cycle, audioTime:clock.audioTime+(cycle-clock.cycle)*clock.secondsPerBar, secondsPerBar:clock.secondsPerBar};
        const item = { command, boundary, ready:false };
        this.pending.set(requestId,item);
        this.publishNext();
        const current = () => this.pending.get(requestId) === item;
        try {
            const prepare = command.prepare(boundary,current);
            if (prepare) void prepare.then(() => {item.ready = true;}, error => {
                if (current()) this.expire(requestId,String(error).slice(0,120));
            });
            else item.ready = true;
        } catch (error) { return this.expire(requestId,String(error).slice(0,120)); }
        return this.receipts.get(requestId)!;
    }
    private reconcileNow() {
        const clock = this.options.clock();
        if (!clock || !this.config || !this.pending.size) return;
        const bar = Math.max(0, Math.min(this.config.bars, Math.floor(clock.cycle - this.origin) + 1));
        this.reconcile(clock, bar);
    }

    private reconcile(clock: LiveClock, bar: number) {
        let ledger = this.view.ledger;
        for (const [id,item] of [...this.pending].sort((a,b) => a[1].boundary.audioTime-b[1].boundary.audioTime)) {
            if (clock.audioTime < item.boundary.audioTime) continue;
            let confirmed: boolean;
            try { confirmed = item.ready && (item.command.applied?.() ?? true); }
            catch (error) { this.expire(id,String(error).slice(0,120),bar); continue; }
            if (!confirmed) {
                if (clock.audioTime >= item.boundary.audioTime + clock.secondsPerBar) this.expire(id,'The engine did not confirm the change at its boundary.',bar);
                continue;
            }
            this.pending.delete(id);
            this.receipts.set(id,{requestId:id,status:'applied',targetBar:item.boundary.bar,actualBar:item.boundary.bar});
            ledger = [...ledger,{requestId:id,label:item.command.label,bar:item.boundary.bar,seconds:item.boundary.audioTime-this.downbeat,changes:item.command.changes}];
        }
        if (ledger !== this.view.ledger) {
            this.publish({ledger});
            this.publishNext();
        }
    }

    /** Public so tests can drive the same observer with a deterministic audio clock. */
    tick = () => {
        const session = this.config;
        if (!session) return;
        const clock = this.options.clock();
        if (!clock || Math.abs(240 / clock.secondsPerBar - session.bpm) > .1) {
            if (!this.tailStarted || !this.cancelEnd) this.stop();
            return;
        }
        const elapsed = Math.max(0,clock.audioTime-this.downbeat);
        const bar = Math.max(0,Math.min(session.bars,Math.floor(clock.cycle-this.origin)+1));
        this.reconcile(clock, bar);
        const section = session.sections.filter(item => item.bar <= Math.max(1,bar)).at(-1)?.name ?? '';
        this.publish({bar,section,elapsedSeconds:elapsed,state:clock.cycle >= this.origin + session.bars ? 'tail':'running'});
        if (clock.audioTime >= this.end-session.tailSeconds) this.startTail();
        if (clock.audioTime >= this.end) this.stop();
    };
    stop() {
        if (!this.config) return;
        const { onEnd } = this.config;
        this.reconcileNow();
        this.config = undefined;
        clearInterval(this.timer);
        this.cancelTail?.();
        this.cancelTail = undefined;
        this.cancelEnd?.();
        this.cancelEnd = undefined;
        for (const id of this.pending.keys()) this.expire(id,'The take has ended.');
        this.publish({state:'ended',recording:false,next:null}, true);
        onEnd?.();
    }
    dispose() { this.stop(); this.listeners.clear(); }
}

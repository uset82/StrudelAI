import { createDjCueTestTone, type DjCueOutput } from './cueOutput';

type DjSplitCueOutput = DjCueOutput & { setConfirmed: (confirmed: boolean) => void };

/** One physical stereo output, with the public master on L and private cue on R. */
export function createDjSplitCueRouter(context: AudioContext, master: AudioNode) {
    const stereo = context.createGain();
    const left = context.createGain();
    const right = context.createGain();
    const merger = context.createChannelMerger(2);
    const cue = context.createGain();
    const tone = createDjCueTestTone(context, right);

    for (const channel of [left, right]) {
        channel.channelCount = 1;
        channel.channelCountMode = 'explicit';
        channel.channelInterpretation = 'speakers';
        channel.gain.value = 0;
    }
    cue.gain.value = 0;
    master.connect(stereo).connect(context.destination);
    master.connect(left).connect(merger, 0, 0);
    cue.connect(right).connect(merger, 0, 1);
    merger.connect(context.destination);

    let session: DjSplitCueOutput | null = null;
    let disposed = false;
    const muteCue = () => {
        cue.gain.setValueAtTime(0, context.currentTime);
        tone.stop();
    };

    return {
        open(onLost: () => void): DjSplitCueOutput {
            if (disposed || context.state !== 'running') throw new Error('Start DJ audio to set up split cue.');
            if (context.destination.maxChannelCount === 1) throw new Error('A stereo output is required for split cue.');
            session?.close();
            const devices = navigator.mediaDevices;
            const now = context.currentTime;
            muteCue();
            stereo.gain.setValueAtTime(0, now);
            left.gain.setValueAtTime(1, now);
            right.gain.setValueAtTime(1, now);
            let active = true;

            const close = () => {
                if (!active) return;
                active = false;
                muteCue();
                const time = context.currentTime;
                right.gain.setValueAtTime(0, time);
                left.gain.setValueAtTime(0, time);
                stereo.gain.setValueAtTime(1, time);
                devices?.removeEventListener('devicechange', lost);
                context.removeEventListener('sinkchange', lost);
                context.removeEventListener('statechange', stateChanged);
                document.removeEventListener('visibilitychange', visibilityChanged);
                window.removeEventListener('pagehide', lost);
                session = null;
            };
            function lost() {
                if (!active) return;
                close();
                onLost();
            }
            function stateChanged() {
                if (context.state !== 'running') lost();
            }
            function visibilityChanged() {
                if (document.hidden) lost();
            }
            devices?.addEventListener('devicechange', lost);
            context.addEventListener('sinkchange', lost);
            context.addEventListener('statechange', stateChanged);
            document.addEventListener('visibilitychange', visibilityChanged);
            window.addEventListener('pagehide', lost);

            session = {
                input: cue,
                get active() { return active; },
                close,
                setConfirmed(confirmed) {
                    if (!active) return;
                    muteCue();
                    if (confirmed) cue.gain.setValueAtTime(0.65, context.currentTime);
                },
                testTone() {
                    if (active && context.state === 'running') tone.play();
                },
            };
            return session;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            session?.close();
            master.disconnect(stereo);
            master.disconnect(left);
            stereo.disconnect();
            left.disconnect();
            cue.disconnect();
            right.disconnect();
            merger.disconnect();
        },
    };
}

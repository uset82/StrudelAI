type MediaDevicesWithPicker = MediaDevices & {
    selectAudioOutput?: () => Promise<MediaDeviceInfo>;
};
type SinkAudioElement = HTMLAudioElement & {
    readonly sinkId?: string;
    setSinkId?: (id: string) => Promise<void>;
};
type OutputInfo = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'groupId'>;

export type DjCueOutput = {
    readonly input: GainNode;
    readonly active: boolean;
    close: () => void;
    testTone: () => void;
};

export function createDjCueTestTone(context: AudioContext, destination: AudioNode) {
    let oscillator: OscillatorNode | undefined;
    let envelope: GainNode | undefined;
    function stop() {
        if (oscillator) {
            oscillator.onended = null;
            try { oscillator.stop(); } catch { /* Already stopped. */ }
            oscillator.disconnect();
        }
        envelope?.disconnect();
        oscillator = undefined;
        envelope = undefined;
    }
    return {
        stop,
        play() {
            stop();
            oscillator = context.createOscillator();
            envelope = context.createGain();
            const time = context.currentTime;
            oscillator.frequency.value = 660;
            envelope.gain.setValueAtTime(0, time);
            envelope.gain.linearRampToValueAtTime(0.045, time + 0.012);
            envelope.gain.linearRampToValueAtTime(0, time + 0.2);
            oscillator.connect(envelope).connect(destination);
            oscillator.onended = stop;
            oscillator.start(time);
            oscillator.stop(time + 0.21);
        },
    };
}

export function supportsDjCueOutput() {
    return typeof document !== 'undefined' && globalThis.isSecureContext === true &&
        typeof (globalThis.navigator?.mediaDevices as MediaDevicesWithPicker | undefined)?.selectAudioOutput === 'function' &&
        typeof (globalThis.HTMLMediaElement?.prototype as SinkAudioElement | undefined)?.setSinkId === 'function' &&
        typeof globalThis.AudioContext?.prototype.createMediaStreamDestination === 'function';
}

function isSystemAlias(id: string) {
    return id === '' || id === 'default' || id === 'communications';
}

/** Never assume a different device identifier is necessarily different hardware. */
export function getDjCueOutputBlocker(selected: OutputInfo, devices: readonly OutputInfo[], masterSinkId = '') {
    const outputs = devices.filter(({ kind }) => kind === 'audiooutput');
    if (selected.kind !== 'audiooutput' || isSystemAlias(selected.deviceId) || selected.deviceId === masterSinkId) {
        return 'Choose a separate, non-default audio output for cue.';
    }
    const currentCue = outputs.find(({ deviceId }) => deviceId === selected.deviceId);
    const defaultOutput = outputs.find(({ deviceId }) => deviceId === 'default');
    const masterOutput = isSystemAlias(masterSinkId)
        ? outputs.find(({ deviceId }) => deviceId === (masterSinkId || 'default'))
        : outputs.find(({ deviceId }) => deviceId === masterSinkId);
    if (!currentCue?.groupId || !defaultOutput?.groupId || !masterOutput?.groupId) {
        return 'This browser could not verify that the cue output is separate from the speakers.';
    }
    if (currentCue.groupId === defaultOutput.groupId || currentCue.groupId === masterOutput.groupId) {
        return 'The selected output shares hardware with the master or default speakers.';
    }
    return null;
}

function aborted() { return new DOMException('Audio output selection was cancelled.', 'AbortError'); }

async function untilAbort<T>(promise: Promise<T>, signal?: AbortSignal) {
    if (!signal) return promise;
    if (signal.aborted) {
        void promise.catch(() => {});
        throw aborted();
    }
    let onAbort: (() => void) | undefined;
    const abort = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(aborted());
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([promise, abort]);
    } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
    }
}

function audioErrorMessage(error: unknown) {
    if (error instanceof DOMException) {
        switch (error.name) {
            case 'NotAllowedError': return 'The browser did not grant access to a separate cue output.';
            case 'NotFoundError': return 'The selected cue output is no longer available.';
            case 'InvalidStateError': return 'Select the cue output again directly from a button click.';
        }
    }
    return 'The browser could not start the selected cue output.';
}

/**
 * The picker must start within the caller's explicit click, before waiting for
 * audio graph initialization. The selected device is never persisted or logged.
 */
export async function openDjCueOutput(
    contextOrPromise: AudioContext | Promise<AudioContext>,
    masterSinkId?: string,
    { signal, onLost }: { signal?: AbortSignal; onLost?: () => void } = {},
): Promise<DjCueOutput> {
    const contextReady = Promise.resolve(contextOrPromise);
    // Listen immediately if initialization is already under way while a chooser is open.
    void contextReady.catch(() => {});
    if (signal?.aborted) throw aborted();
    if (!supportsDjCueOutput()) throw new Error('This browser cannot select an isolated cue output.');
    if (navigator.userActivation?.isActive === false) throw new Error('Select the cue output directly from a button click.');
    const mediaDevices = navigator.mediaDevices as MediaDevicesWithPicker & Required<Pick<MediaDevicesWithPicker, 'selectAudioOutput'>>;
    const element = document.createElement('audio') as SinkAudioElement & Required<Pick<SinkAudioElement, 'setSinkId'>>;
    let selected: MediaDeviceInfo;
    let devices: MediaDeviceInfo[];
    let context: AudioContext;
    try {
        const choose = mediaDevices.selectAudioOutput();
        selected = await untilAbort(choose, signal);
        [context, devices] = await untilAbort(Promise.all([contextReady, mediaDevices.enumerateDevices()]), signal);
    } catch (error) {
        if (signal?.aborted) throw aborted();
        throw new Error(audioErrorMessage(error));
    }
    if (context.state !== 'running') throw new Error('Unlock DJ audio before choosing a cue output.');
    const getMasterSinkId = () => {
        const runtimeId = (context as AudioContext & { sinkId?: string }).sinkId;
        return typeof runtimeId === 'string' ? runtimeId : masterSinkId ?? '';
    };
    const blocker = getDjCueOutputBlocker(selected, devices, getMasterSinkId());
    if (blocker) throw new Error(blocker);
    if (signal?.aborted) throw aborted();

    // Set the device while this detached element has no audio source.
    // Never assign srcObject or call play() if the sink assignment fails.
    try {
        await untilAbort(element.setSinkId(selected.deviceId), signal);
    } catch (error) {
        if (signal?.aborted) throw aborted();
        throw new Error(audioErrorMessage(error));
    }
    if (element.sinkId !== selected.deviceId) throw new Error('The browser did not keep the selected cue output.');
    const confirmedDevices = await untilAbort(mediaDevices.enumerateDevices(), signal);
    const changed = getDjCueOutputBlocker(selected, confirmedDevices, getMasterSinkId());
    if (changed) throw new Error(changed);
    if (signal?.aborted) throw aborted();

    const input = context.createGain();
    input.gain.value = 0.45;
    const streamOutput = context.createMediaStreamDestination();
    const tracks = streamOutput.stream.getTracks();
    const tone = createDjCueTestTone(context, streamOutput);
    let active = true;
    const close = () => {
        if (!active) return;
        active = false;
        input.gain.value = 0;
        tone.stop();
        element.removeEventListener('error', lost);
        element.removeEventListener('ended', lost);
        mediaDevices.removeEventListener('devicechange', lost);
        context.removeEventListener('sinkchange', lost);
        context.removeEventListener('statechange', onState);
        signal?.removeEventListener('abort', close);
        element.pause();
        element.srcObject = null;
        input.disconnect();
        for (const track of tracks) {
            track.removeEventListener('ended', lost);
            track.stop();
        }
    };
    function lost() {
        if (!active) return;
        close();
        onLost?.();
    }
    function onState() {
        if (context.state !== 'running') lost();
    }
    element.addEventListener('error', lost);
    element.addEventListener('ended', lost);
    // Fail closed at once on device changes, including a switch of default
    // output. The musician can choose a device again; do not auto-reroute.
    mediaDevices.addEventListener('devicechange', lost);
    context.addEventListener('sinkchange', lost);
    context.addEventListener('statechange', onState);
    signal?.addEventListener('abort', close, { once: true });
    for (const track of tracks) track.addEventListener('ended', lost);
    try {
        input.connect(streamOutput);
        element.srcObject = streamOutput.stream;
        await untilAbort(element.play(), signal);
        if (!active || element.sinkId !== selected.deviceId || context.state !== 'running') {
            throw new Error('The cue device changed before playback was ready.');
        }
    } catch (error) {
        close();
        if (signal?.aborted) throw aborted();
        throw new Error(audioErrorMessage(error));
    }

    return {
        input,
        get active() { return active; },
        close,
        testTone() {
            if (!active || context.state !== 'running' || element.sinkId !== selected.deviceId) return;
            tone.play();
        },
    };
}

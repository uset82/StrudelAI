/**
 * Live Browser Tab Audio Capture for DJ Deck A / Deck B.
 *
 * Routes audio from any shared browser tab (YouTube, SoundCloud, Bandcamp,
 * Spotify Web, or a second Strudel session) directly into a deck's WebAudio
 * input node -> 3-band Isolator EQ -> Resonant Filter -> FX -> Crossfader.
 *
 * Security & Privacy Guardrails:
 * - Strictly requires an explicit user gesture (button click).
 * - Immediately stops and discards any video MediaStreamTrack so zero screen
 *   pixels are retained or rendered.
 * - Releases cleanly when switching deck source or leaving the DJ workspace.
 */

export interface DjTabAudioSession {
  readonly label: string;
  readonly active: boolean;
  stop: () => void;
}

export function supportsDjTabAudioCapture(): boolean {
  return (
    typeof window !== 'undefined' &&
    globalThis.isSecureContext === true &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  );
}

export async function openDjTabAudioStream(
  ctx: AudioContext,
  destination: AudioNode,
  { onEnded }: { onEnded?: () => void } = {},
): Promise<DjTabAudioSession> {
  if (!supportsDjTabAudioCapture()) {
    throw new Error('Live tab audio capture is not supported in this browser (use desktop Chrome/Edge or load a local audio file).');
  }
  if (navigator.userActivation?.isActive === false) {
    throw new Error('Click "Capture Tab" directly to share browser tab audio.');
  }

  let rawStream: MediaStream;
  try {
    rawStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      } as MediaTrackConstraints,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error('Tab audio share cancelled.');
    }
    throw new Error('Could not capture browser tab audio.');
  }

  // Immediately stop video tracks — we only mix audio, never screen video.
  for (const videoTrack of rawStream.getVideoTracks()) {
    try {
      videoTrack.stop();
    } catch {}
  }

  const audioTracks = rawStream.getAudioTracks();
  if (audioTracks.length === 0) {
    for (const track of rawStream.getTracks()) {
      try {
        track.stop();
      } catch {}
    }
    throw new Error('No tab audio track shared. Enable "Share tab audio" in the picker and try again.');
  }

  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const primaryTrack = audioTracks[0];
  const label = primaryTrack.label?.trim()
    ? `Tab: ${primaryTrack.label.trim().slice(0, 42)}`
    : 'Live Browser Tab';

  const audioOnlyStream = new MediaStream(audioTracks);
  const sourceNode = ctx.createMediaStreamSource(audioOnlyStream);
  const trimNode = ctx.createGain();
  trimNode.gain.value = 0.92;

  sourceNode.connect(trimNode);
  trimNode.connect(destination);

  let active = true;

  const stop = () => {
    if (!active) return;
    active = false;
    primaryTrack.removeEventListener('ended', handleEnded);
    try {
      sourceNode.disconnect();
    } catch {}
    try {
      trimNode.disconnect();
    } catch {}
    for (const track of audioTracks) {
      try {
        track.stop();
      } catch {}
    }
  };

  function handleEnded() {
    if (!active) return;
    stop();
    onEnded?.();
  }

  primaryTrack.addEventListener('ended', handleEnded, { once: true });

  return {
    label,
    get active() {
      return active;
    },
    stop,
  };
}

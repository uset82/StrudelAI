import { isPureChatGreeting } from '../music/musicIntent';

export const TRACK_IDS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;

export const STUDIO_MEDIA_IMPORT_GUIDANCE = 'Streaming links cannot load a DJ deck. Open DJ and import a cleared WAV or MP3 file, or try the included demo tracks.';
const isMediaLink = (prompt: string) =>
    /\b(?:youtube\.com|youtu\.be|spotify\.com|soundcloud\.com|mixcloud\.com|vimeo\.com|bandcamp\.com)\//i.test(prompt)
    || /^https?:\/\/\S+$/i.test(prompt.trim());

export function getMusicGenStem(prompt: string): (typeof TRACK_IDS)[number] {
    if (/bass/i.test(prompt)) return 'bass';
    if (/melody|lead|synth|piano|guitar/i.test(prompt)) return 'melody';
    if (/voice|vocal|choir|angel|orchestra|strings/i.test(prompt)) return 'voice';
    if (/pad|ambient|fx|atmosphere/i.test(prompt)) return 'fx';
    return 'drums';
}

export const isDirectTrackRequest = (prompt: string) =>
    /^(?:drums|bass|melody|voice|fx)\s*:\s*\S/i.test(prompt.trim());

export function chatTransport(prompt: string): 'start' | 'stop' | undefined {
    const verb = /^(?:please\s+)?(play|start|resume|stop|pause)(?:\s+(?:the\s+)?(?:playback|music|track|transport))?[.!?]?$/i.exec(prompt.trim())?.[1];
    if (!verb) return undefined;
    return /^(?:stop|pause)$/i.test(verb) ? 'stop' : 'start';
}

export const isRawStrudelRequest = (prompt: string) =>
    /^(?:\$:\s*|(?:s|sound|sample|note|stack|n|m|setcpm|setcps)\s*\(|silence$|\(\s*\(\s*\)\s*=>)/i.test(prompt.trim());

const isMusicGenRequest = (prompt: string) =>
    /\b(?:musicgen|neural\s+audio|ai\s+(?:music|audio|drums?|bass|melody|synth|beat|vocals?)|generate\s+(?:an?\s+)?(?:audio\s+)?sample)\b/i.test(prompt)
    || /\b(?:generate|make|create)\s+(?:real|actual)\s+audio\b/i.test(prompt);

const isVoiceRequest = (prompt: string) =>
    /^voice[.!?]?$/i.test(prompt.trim())
    || /\b(?:voice\s+lab|tts|speech\s+synthesis|vocalize|impersonate|clone|pronounce|(?:say|speak)\s+.+)\b/i.test(prompt)
    || /\b(?:robot(?:ic)?|deep|alien|monster|lion|radio|telephone|glitch(?:y)?|whisper|thunder|demon|cartoon|emergency|announcer|broadcast)\s+voice\b/i.test(prompt);

export function classifyAgentRequest(prompt: string) {
    if (isMediaLink(prompt)) return 'media_link';
    if (isDirectTrackRequest(prompt)) return 'direct_track';
    if (isRawStrudelRequest(prompt)) return 'direct_code';
    if (isMusicGenRequest(prompt)) return 'musicgen';
    if (isVoiceRequest(prompt)) return 'voice';
    if (isPureChatGreeting(prompt) && !/^(?:play|start|stop|resume|pause|faster|slower)[.!?]?$/i.test(prompt.trim())) return 'chat';
    return 'session';
}

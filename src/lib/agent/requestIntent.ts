import { isPureChatGreeting } from '../music/musicIntent';

export const TRACK_IDS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;

export function detectYouTubeURL(prompt: string): string | null {
    const match = prompt.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
    return match ? `https://www.youtube.com/watch?v=${match[1]}` : null;
}

export function getMusicGenStem(prompt: string): (typeof TRACK_IDS)[number] {
    if (/bass/i.test(prompt)) return 'bass';
    if (/melody|lead|synth|piano|guitar/i.test(prompt)) return 'melody';
    if (/voice|vocal|choir|angel|orchestra|strings/i.test(prompt)) return 'voice';
    if (/pad|ambient|fx|atmosphere/i.test(prompt)) return 'fx';
    return 'drums';
}

export const isDirectTrackRequest = (prompt: string) =>
    /^(?:drums|bass|melody|voice|fx)\s*:\s*\S/i.test(prompt.trim());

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
    if (isDirectTrackRequest(prompt)) return 'direct_track';
    if (isRawStrudelRequest(prompt)) return 'direct_code';
    if (detectYouTubeURL(prompt)) return 'youtube';
    if (isMusicGenRequest(prompt)) return 'musicgen';
    if (isVoiceRequest(prompt)) return 'voice';
    if (isPureChatGreeting(prompt) && !/^(?:play|start|stop|resume|pause|faster|slower)[.!?]?$/i.test(prompt.trim())) return 'chat';
    return 'session';
}

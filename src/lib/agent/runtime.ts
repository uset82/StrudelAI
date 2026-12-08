import { getOpenAIClient } from '../ai/client';
import { assertCloudflareFreeModel, getOpenRouterModelCandidates } from '../ai/openrouter-config';
import { AGENT_TOOLS, executeTool } from './tool-bridge';
import { ContextManager } from './context-manager';
import { SonicSessionState, ChatMessage } from '../../types/sonic';
import { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { applyTrackMapToState, runMusicAgentPipeline } from '../music-agent';
import { getMultilingualChatReply } from '../music/musicIntent';
import { createDefaultSSNNState } from '../ssnn/engine';
import { classifyAgentRequest, STUDIO_MEDIA_IMPORT_GUIDANCE, TRACK_IDS } from './requestIntent';

const ACTION_KEYWORDS = [
    'play', 'stop', 'start', 'pause', 'faster', 'slower', 'tempo', 'bpm', 'speed',
    'fast', 'temp', // misspells/shortcuts for tempo
    'drum', 'bass', 'melody', 'lead', 'fx', 'synth', 'pattern', 'code', 'write',
    'clear', 'delete',
    'mute', 'unmute', 'louder', 'quieter', 'volume', 'scale', 'chord', 'riff', 'groove',
    'kick', 'snare', 'hat', 'hi-hat', 'arpeggio', 'arp', 'bassline', 'melodyline',
    'ssnn', 'spiking', 'temporal identity', 'comb filter', 'neural column', 'arpeggiator',
    'comb', 'filter', 'resynthesiz', 'integrate-and-fire', 'lif', 'neural network', 'neural',
    'dsp chain'
];

function requiresToolCall(text: string) {
    const normalized = text.toLowerCase();
    return ACTION_KEYWORDS.some((keyword) => normalized.includes(keyword));
}

function cloneState(state: SonicSessionState): SonicSessionState {
    return JSON.parse(JSON.stringify(state));
}

/**
 * Normalize a pattern.
 * If it looks like Strudel code (starts with s(, note(, stack(, etc.), use it as is (prefixed with expr:).
 * Otherwise, treat it as mini-notation and wrap with note(m("...")).s("synth").
 */
function normalizePattern(trackId: keyof SonicSessionState['tracks'], pattern: string): string {
    const p = pattern.trim();
    if (p.toLowerCase().startsWith('expr:')) return p;

    // Check for common Strudel functions to detect raw code
    // e.g. s("bd"), note("c3"), stack(...), silence, etc.
    if (/^(s\(|note\(|stack\(|silence|sound\(|sample\()/.test(p)) {
        return `expr:${p}`;
    }

    const escaped = p.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    if (trackId === 'drums') {
        const looksLikePitchNotes = /\b[a-g](?:#|b)?\d\b/i.test(p);
        if (!looksLikePitchNotes) {
            return `expr:s("${escaped}")`;
        }
    }

    const synth: Record<keyof SonicSessionState['tracks'], string> = {
        drums: 'square',
        bass: 'triangle',
        melody: 'sawtooth',
        voice: 'sine',
        fx: 'sine',
    };

    return `expr:note(m("${escaped}")).s("${synth[trackId]}")`;
}

export function tryRuleBasedUpdate(text: string, state: SonicSessionState): { changed: boolean; newState: SonicSessionState; response: string; messageOnly?: boolean } {
    const lowered = text.trim().toLowerCase();
    const newState = cloneState(state);
    let changed = false;

    const includesAll = (words: string[]) => words.every((w) => lowered.includes(w));
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    const ensureSsnn = () => {
        if (!newState.ssnn) newState.ssnn = createDefaultSSNNState();
        return newState.ssnn;
    };

    const directCodeMatch = text.trim().match(/^(?:set\s+(?:the\s+)?)?(drums|bass|melody|voice|fx)\s*(?::\s*|\s+to\s+)([\s\S]+)$/i);
    if (directCodeMatch) {
        const trackId = directCodeMatch[1].toLowerCase() as keyof SonicSessionState['tracks'];
        const pattern = directCodeMatch[2].trim();
        if (pattern && newState.tracks[trackId]) {
            newState.tracks[trackId].pattern = normalizePattern(trackId, pattern);
            newState.tracks[trackId].muted = false;
            newState.isPlaying = true;
            return { changed: true, newState, response: `Updated the ${trackId} pattern.` };
        }
    }

    // Mixer/control commands must run before prompt-to-music generation. These
    // mutations are returned to the client as a state patch by /api/agent.
    const mixerTrackAliases: Array<{ pattern: RegExp; id: keyof SonicSessionState['tracks'] }> = [
        { pattern: /\bdrums?\b|\bpercussion\b/, id: 'drums' },
        { pattern: /\bbass(?:line)?\b|\bsub\b/, id: 'bass' },
        { pattern: /\b(?:melody|lead|guitar|guitarra)\b/, id: 'melody' },
        { pattern: /\bvoice\b|\bvocal(?:s)?\b/, id: 'voice' },
        { pattern: /\b(?:fx|effects?\s+track)\b/, id: 'fx' },
    ];
    const mentionedTracks = mixerTrackAliases.filter(({ pattern }) => pattern.test(lowered)).map(({ id }) => id);
    const targetTracks = mentionedTracks.length > 0
        ? mentionedTracks
        : (lowered.includes('all tracks') || lowered.includes('master') ? Object.keys(newState.tracks) as Array<keyof SonicSessionState['tracks']> : []);
    const explicitLevel = lowered.match(/(?:volume|level|gain)?\s*(?:to|at|=)\s*(\d+(?:\.\d+)?)\s*(%|percent)?/);
    const normalizedLevel = explicitLevel
        ? clamp(parseFloat(explicitLevel[1]) / (explicitLevel[2] ? 100 : (parseFloat(explicitLevel[1]) > 1.5 ? 100 : 1)), 0, 1.5)
        : null;

    if (/\bbalance(?:\s+the)?\s+(?:sound|mix|audio|tracks?)\b|\bmix\s+balance\b/.test(lowered)) {
        const balancedLevels: Record<keyof SonicSessionState['tracks'], number> = {
            drums: 0.82,
            bass: 0.72,
            melody: 0.58,
            voice: 0.55,
            fx: 0.35,
        };
        (Object.keys(balancedLevels) as Array<keyof SonicSessionState['tracks']>).forEach((id) => {
            newState.tracks[id].volume = balancedLevels[id];
            newState.tracks[id].solo = false;
        });
        changed = true;
        return { changed, newState, response: 'Balanced the mixer with headroom for drums and bass and lower supporting melody, voice, and FX levels.' };
    }

    if (targetTracks.length > 0 && (/\b(volume|level|gain|louder|quieter|turn\s+up|turn\s+down)\b/.test(lowered))
        && !/\b(distortion|distort|drive|reverb|delay|filter|low[ -]?pass|lpf)\b/.test(lowered)) {
        targetTracks.forEach((id) => {
            const current = Number.isFinite(newState.tracks[id].volume) ? newState.tracks[id].volume : 1;
            newState.tracks[id].volume = normalizedLevel ?? clamp(current + (/\b(quieter|lower|turn\s+down|reduce)\b/.test(lowered) ? -0.15 : 0.15), 0, 1.5);
        });
        changed = true;
        return { changed, newState, response: `Updated ${targetTracks.join(', ')} volume.` };
    }

    if (targetTracks.length > 0 && /\bsolo\b/.test(lowered)) {
        const disableSolo = /\b(?:unsolo|un-solo|disable|off|remove)\b/.test(lowered);
        (Object.keys(newState.tracks) as Array<keyof SonicSessionState['tracks']>).forEach((id) => {
            newState.tracks[id].solo = disableSolo ? false : targetTracks.includes(id);
            newState.tracks[id].muted = disableSolo ? false : !targetTracks.includes(id);
        });
        changed = true;
        return { changed, newState, response: disableSolo ? 'Cleared track soloing.' : `Soloed ${targetTracks.join(', ')}.` };
    }

    const mute = lowered.match(/^(?:please\s+)?(unmute|mute|silence)\b/);
    if (mute && targetTracks.length > 0) {
        targetTracks.forEach(id => { newState.tracks[id].muted = mute[1] !== 'unmute'; });
        return { changed: true, newState, response: `${mute[1] === 'unmute' ? 'Unmuted' : 'Muted'} ${targetTracks.join(', ')}.` };
    }

    const fxMatch = lowered.match(/\b(reverb|delay|filter|low[ -]?pass|lpf|speed|pitch|distortion|distort(?:ed)?|overdrive|drive)\b/);
    const editingFx = /\b(?:add|set|more|less|lower|raise|increase|decrease|remove|disable|enable|off|bypass|turn)\b/.test(lowered)
        || /^\s*(?:reverb|delay|distortion|overdrive|filter)\s+(?:on|for)\b/.test(lowered);
    if (targetTracks.length > 0 && fxMatch && editingFx) {
        const fxKey = /^(?:low|lpf|filter)/.test(fxMatch[1]) ? 'lpf'
            : /^(?:distort|drive|overdrive)/.test(fxMatch[1]) ? 'distortion'
            : fxMatch[1] as 'reverb' | 'delay' | 'speed' | 'pitch';
        const addressedGuitar = /\b(?:guitar|guitarra)\b/.test(lowered);
        if (addressedGuitar && (
            !newState.tracks.melody.pattern
            || !/guitar|rock|punk|metal/i.test(`${newState.tracks.melody.pattern} ${newState.trackDescription || ''}`)
        )) {
            return {
                changed: true, newState, messageOnly: true,
                response: 'There is no guitar part in this session. Create a rock track or select a different track to edit.',
            };
        }
        const disable = /\b(?:off|remove|disable|bypass|no|dry)\b/.test(lowered);
        const direction = /\b(?:less|lower|decrease|down)\b/.test(lowered) ? -1
            : /\b(?:more|raise|increase|up)\b/.test(lowered) ? 1 : 0;
        const smallAmount = /\b(?:little|subtle|slight(?:ly)?)\b/.test(lowered);
        const effectTracks = addressedGuitar ? ['melody'] as const : targetTracks;
        effectTracks.forEach((id) => {
            const previous = newState.tracks[id].fx?.[fxKey] ?? 0;
            const step = smallAmount || fxKey === 'distortion' ? 0.1 : 0.2;
            const value = disable ? 0 : normalizedLevel ?? (direction ? previous + direction * step : smallAmount || fxKey === 'distortion' ? 0.15 : 0.5);
            newState.tracks[id].fx = { ...newState.tracks[id].fx, [fxKey]: clamp(value, 0, 1) };
        });
        changed = true;
        return { changed, newState, response: `Updated ${fxKey} on ${addressedGuitar ? 'the guitar' : targetTracks.join(', ')}.` };
    }

    // General SSNN controls. This deterministic parser makes the web chat path
    // useful even when the provider is unavailable and mirrors update_ssnn.
    const ssnnContext = /\b(ssnn|spiking|neural|neuron|bernoulli|sweight|morph|tau|wcoef|input\s+gain|spec\s*listen|spike\s*q|wet\s*dry)\b/.test(lowered);
    if (ssnnContext) {
        const ssnn = ensureSsnn();
        const updates: string[] = [];
        const ssnnName = '(?:ssnn|spiking(?:\\s+and\\s+sounding)?\\s+neural(?:\\s+network)?|neural\\s+network)';
        const startsSsnn = new RegExp(`\\b(?:start|run|enable|activate|turn\\s+on)\\s+(?:the\\s+)?${ssnnName}\\b`).test(lowered);
        const stopsSsnn = new RegExp(`\\b(?:stop|disable|deactivate|turn\\s+off)\\s+(?:the\\s+)?${ssnnName}\\b`).test(lowered);
        if (startsSsnn || stopsSsnn) {
            ssnn.isEnabled = startsSsnn && !stopsSsnn;
            updates.push(`SSNN=${ssnn.isEnabled ? 'running' : 'stopped'}`);
        }

        const parameterSpecs: Array<{ key: keyof typeof ssnn; aliases: string; min: number; max: number }> = [
            { key: 'morph', aliases: 'morph', min: 0, max: 1 },
            { key: 'sweight', aliases: 'sweight|connection weight', min: -1, max: 1 },
            { key: 'inputGain', aliases: 'input gain', min: 0, max: 20 },
            { key: 'bernoulli', aliases: 'bernoulli', min: 0, max: 1 },
            { key: 'tau', aliases: 'tau', min: 0.1, max: 10 },
            { key: 'spikeDec', aliases: 'spike decay', min: 0, max: 1 },
            { key: 'wCoef', aliases: 'wcoef|weight coefficient', min: 0, max: 10 },
            { key: 'g4', aliases: 'g4', min: 0, max: 5 },
            { key: 'updateRate', aliases: 'update rate', min: 0.1, max: 50 },
            { key: 'balanceTh', aliases: 'balance threshold|firing threshold', min: 0.1, max: 1 },
            { key: 'mgain', aliases: 'master gain|mgain', min: 0, max: 1.5 },
            { key: 'decay', aliases: 'voice decay|decay', min: 0, max: 1 },
            { key: 'wetDry', aliases: 'wet dry|wet\/dry', min: 0, max: 1 },
        ];
        for (const spec of parameterSpecs) {
            const match = lowered.match(new RegExp(`(?:${spec.aliases})\\s*(?:to|at|=|is)?\\s*(-?\\d+(?:\\.\\d+)?)`));
            if (!match) continue;
            const value = clamp(parseFloat(match[1]), spec.min, spec.max);
            (ssnn as unknown as Record<string, unknown>)[spec.key] = value;
            updates.push(`${String(spec.key)}=${value}`);
        }

        const booleanSpecs: Array<{ key: 'specListen' | 'spikeQ' | 'tune'; aliases: RegExp }> = [
            { key: 'specListen', aliases: /spec\s*listen|spectral\s+listen/ },
            { key: 'spikeQ', aliases: /spike\s*q|spike\s+quantiz/ },
            { key: 'tune', aliases: /\btun(?:e|ing)\b/ },
        ];
        booleanSpecs.forEach(({ key, aliases }) => {
            if (!aliases.test(lowered)) return;
            const off = /\b(?:off|disable|disabled|stop|remove)\b/.test(lowered);
            const on = /\b(?:on|enable|enabled|start|activate)\b/.test(lowered);
            if (!off && !on) return;
            ssnn[key] = !off;
            updates.push(`${key}=${!off}`);
        });

        const engines = ['pulse', 'modal', 'synaptic', 'granular', 'fm', 'comb', 'tape', 'arpeg'] as const;
        engines.forEach((engine) => {
            if (!new RegExp(`\\b${engine}(?:giator)?\\b`).test(lowered)) return;
            const disable = new RegExp(`(?:disable|remove|turn|switch)\\s+(?:the\\s+)?${engine}(?:giator)?\\s+off|${engine}(?:giator)?\\s+(?:off|disabled)`).test(lowered);
            if (disable) {
                ssnn.activeEngines = ssnn.activeEngines.filter((item) => item !== engine);
                ssnn.columns.forEach((column) => {
                    if (column.activeEngine === engine) column.activeEngine = 'pulse';
                });
                updates.push(`${engine}=off`);
            } else if (/\b(?:enable|add|activate|on|use)\b/.test(lowered) && !ssnn.activeEngines.includes(engine)) {
                ssnn.activeEngines.push(engine);
                updates.push(`${engine}=on`);
            }
        });

        const columnMatch = lowered.match(/(?:column|col)\s*(?:number\s*)?(\d)/);
        const requestedEngine = engines.find((engine) => new RegExp(`\\b${engine}(?:giator)?\\b`).test(lowered));
        if (columnMatch && requestedEngine) {
            const columnIndex = clamp(parseInt(columnMatch[1], 10) - 1, 0, 3);
            ssnn.columns[columnIndex].activeEngine = requestedEngine;
            if (!ssnn.activeEngines.includes(requestedEngine)) ssnn.activeEngines.push(requestedEngine);
            updates.push(`column${columnIndex + 1}=${requestedEngine}`);
        }

        if (/\b(?:balance|smooth|stable|less\s+jitter|stop\s+vibrat)\b/.test(lowered)) {
            ssnn.updateRate = 2;
            ssnn.bernoulli = 0.22;
            ssnn.balanceTh = 0.72;
            ssnn.decay = 0.75;
            ssnn.qntRnd = 0;
            ssnn.mgain = Math.min(ssnn.mgain, 0.65);
            updates.push('stable balance preset');
        }

        if (/\b(?:harder|louder|closer|forward|up\s+front|more\s+present|punchier)\b/.test(lowered)) {
            ssnn.mgain = Math.max(ssnn.mgain, 1.0);
            ssnn.wetDry = Math.min(ssnn.wetDry, 0.22);
            ssnn.decay = Math.min(ssnn.decay, 0.48);
            ssnn.columns.forEach((column) => {
                if (column.gain > 0.001) column.gain = Math.max(column.gain, 0.9);
                column.pan *= 0.45;
            });
            if (!ssnn.activeEngines.includes('pulse')) ssnn.activeEngines.unshift('pulse');
            updates.push('forward punch preset');
        }

        if (/\b(?:softer|quieter|farther|further\s+back|less\s+present)\b/.test(lowered)) {
            ssnn.mgain = Math.max(0, ssnn.mgain - 0.18);
            ssnn.wetDry = Math.max(ssnn.wetDry, 0.68);
            ssnn.decay = Math.max(ssnn.decay, 0.65);
            updates.push('receded soft preset');
        }

        if (updates.length > 0) {
            changed = true;
            return { changed, newState, response: `Updated SSNN: ${updates.join(', ')}.` };
        }
    }

    // SSNN specific rule-based commands:
    if (lowered.includes('temporal identity') || (lowered.includes('neuron activation') && lowered.includes('spectral distribution'))) {
        if (!newState.ssnn) {
            newState.ssnn = createDefaultSSNNState();
        }
        newState.ssnn.specListen = true;
        newState.ssnn.morph = 0.8;
        newState.ssnn.sweight = 0.5;
        changed = true;
        return {
            changed,
            newState,
            response: "Creating a temporal identity between the neuron activation and the spectral distribution. Enabling continuous FFT spectral listening, morphing weights to 0.8, and setting connection weight contrast scaling to 0.5."
        };
    }

    if (lowered.includes('comb filter') || lowered.includes('second nn column') || (lowered.includes('second column') && lowered.includes('comb'))) {
        if (!newState.ssnn) {
            newState.ssnn = createDefaultSSNNState();
        }
        // "add a comb filter to the dsp chain , charging the second NN column and its DSP with comb filter as well."
        if (!newState.ssnn.activeEngines.includes('comb')) {
            newState.ssnn.activeEngines.push('comb');
        }
        if (newState.ssnn.columns[1]) {
            newState.ssnn.columns[1].activeEngine = 'comb';
            newState.ssnn.columns[1].gain = Math.max(newState.ssnn.columns[1].gain, 0.7);
        }
        changed = true;
        return {
            changed,
            newState,
            response: "Added a comb filter to the DSP chain and configured the second neural column to trigger the comb engine."
        };
    }

    if (lowered.includes('arpeggiator') || lowered.includes('arpeggiator active') || lowered.includes('arpeggiator is active')) {
        if (!newState.ssnn) {
            newState.ssnn = createDefaultSSNNState();
        }
        // "now the arpeggiator is active and adding some resonant filters to the DSP chain."
        if (!newState.ssnn.activeEngines.includes('arpeg')) {
            newState.ssnn.activeEngines.push('arpeg');
        }
        if (!newState.ssnn.activeEngines.includes('comb')) {
            newState.ssnn.activeEngines.push('comb'); // resonant comb filter
        }
        newState.ssnn.reson = 0.85; // high resonance filter
        newState.ssnn.cfGain = 0.8;
        changed = true;
        return {
            changed,
            newState,
            response: "Activated the arpeggiator and added resonant comb filters to the DSP chain with resonance set to 0.85."
        };
    }

    // Clear/delete commands wipe patterns and stop
    if ((/\b(delete|clear)\b/.test(lowered) && /\b(code|song|everything|all)\b/.test(lowered)) || includesAll(['delete', 'code'])) {
        Object.values(newState.tracks).forEach((t) => {
            t.pattern = '';
            t.muted = false;
        });
        newState.isPlaying = false;
        changed = true;
        return {
            changed,
            newState,
            response: 'Cleared all tracks and stopped playback.'
        };
    }

    const tempo = lowered.match(/^(?:(?:set|change|adjust)\s+(?:the\s+)?)?(?:(?:tempo|bpm)\s*(?:to|=|:)?\s*)?(\d{2,3})(?:\s*bpm)?[.!]?$/);
    const tempoChange = lowered.match(/^(?:make\s+it\s+)?(faster|slower|speed\s+up|slow\s+down)[.!?]?$/);
    const relativeTempo = lowered.match(/^(increase|decrease|raise|lower)\s+(?:the\s+)?(?:tempo|bpm)[.!?]?$/);
    if ((tempo && /\b(?:bpm|tempo)\b/.test(lowered)) || tempoChange || relativeTempo) {
        const step = /slow|decrease|lower/.test(tempoChange?.[1] ?? relativeTempo?.[1] ?? '') ? -10 : 10;
        newState.bpm = clamp(tempo ? Number(tempo[1]) : newState.bpm + step, 40, 240);
        return { changed: true, newState, response: `Tempo set to ${newState.bpm} BPM.` };
    }

    const playback = lowered.match(/^(?:please\s+)?(play|start|resume|pause|stop)(?:\s+(?:the\s+)?(?:playback|music|track|transport))?[.!?]?$/);
    if (playback) {
        newState.isPlaying = !/^(stop|pause)$/.test(playback[1]);
        return { changed: true, newState, response: newState.isPlaying ? 'Playback started.' : 'Playback stopped.' };
    }

    return { changed: false, newState: state, response: '' };
}

export class AgentRuntime {
    private contextManager: ContextManager;
    private history: ChatMessage[] = [];

    constructor() {
        this.contextManager = new ContextManager();
        this.history = this.contextManager.getInitialContext();
    }

    public async processMessage(
        userMessage: string,
        currentState: SonicSessionState
    ): Promise<{ response: string; newState: SonicSessionState }> {
        this.history.push({ role: 'user', content: userMessage });
        const needsAction = requiresToolCall(userMessage);

        console.log(`[Agent] Thinking... Message: "${userMessage}" (needsAction=${needsAction})`);
        console.log(`[Agent] Current state:`, JSON.stringify(currentState, null, 2));

        let finalState = currentState;

        const request = classifyAgentRequest(userMessage);
        if (request === 'chat') {
            return {
                response: getMultilingualChatReply(userMessage),
                newState: finalState,
            };
        }
        if (request === 'media_link') return { response: STUDIO_MEDIA_IMPORT_GUIDANCE, newState: finalState };
        if (request === 'musicgen' || request === 'voice' || request === 'direct_code') {
            return {
                response: 'Open the studio chat or code editor to run this request.',
                newState: finalState,
            };
        }

        // Fast rule-based path: apply deterministic updates before touching the LLM/tooling.
        const quick = tryRuleBasedUpdate(userMessage, finalState);
        if (quick.changed) {
            return {
                response: quick.response,
                newState: quick.newState,
            };
        }

        if (!/\b(?:ssnn|spiking|neural|scale)\b/i.test(userMessage)) {
            const currentCode = TRACK_IDS.map(id => finalState.tracks[id].pattern).filter(Boolean).join('\n');
            const response = await runMusicAgentPipeline({ prompt: userMessage, currentCode, currentState: finalState });
            return response.type === 'chat'
                ? { response: response.message, newState: finalState }
                : { response: response.thought, newState: applyTrackMapToState(response, finalState) };
        }

        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                const stateMessage = { role: 'system', content: `Current Session State: ${JSON.stringify(finalState)}` };
                const actionInstruction = {
                    role: 'system',
                    content: 'Use the provided tools (update_track, set_tempo, set_scale, control_playback, update_ssnn). Do not reply without calling tools when a musical change is requested.',
                };
                const messagesToSend = [...this.history, stateMessage, actionInstruction] as ChatCompletionMessageParam[];

                const completion = await getOpenAIClient().chat.completions.create({
                    model: assertCloudflareFreeModel(getOpenRouterModelCandidates()[0]),
                    messages: messagesToSend,
                    tools: AGENT_TOOLS,
                    tool_choice: needsAction ? 'required' : 'auto',
                    // @ts-expect-error - reasoning is a custom property
                    extra_body: {
                        reasoning: {
                            enabled: true
                        }
                    }
                });

                const message = completion.choices[0].message;
                const hasToolCalls = Boolean(message.tool_calls && message.tool_calls.length > 0);

                if (!hasToolCalls && needsAction && attempt === 0) {
                    console.warn('[Agent] No tool call detected; reinforcing requirement.');
                    this.history.push({
                        role: 'system',
                        content: 'Reminder: execute the requested musical change by calling one of the provided tools (update_track, set_tempo, set_scale, control_playback) before responding.'
                    });
                    continue;
                }

                this.history.push(message as unknown as ChatMessage);

                if (hasToolCalls && message.tool_calls) {
                    console.log(`[Agent] Tool calls detected:`, message.tool_calls);

                    for (const toolCall of message.tool_calls) {
                        if (toolCall.type === 'function') {
                            const functionName = toolCall.function.name;
                            const args = JSON.parse(toolCall.function.arguments);
                            console.log(`[Agent] Executing tool: ${functionName}`, args);

                            // Execute the tool
                            const result = await executeTool(functionName, args, finalState);
                            console.log(`[Agent] Tool result:`, result);

                            if (result.newState) {
                                finalState = result.newState;
                            }

                            // Add tool result to history
                            this.history.push({
                                role: 'tool',
                                tool_call_id: toolCall.id,
                                content: JSON.stringify({ status: result.success ? "success" : "error", message: result.message }),
                            });
                        }
                    }

                    // Second call to LLM to summarize/confirm actions
                    const secondCompletion = await getOpenAIClient().chat.completions.create({
                        model: assertCloudflareFreeModel(getOpenRouterModelCandidates()[0]),
                        messages: this.history as ChatCompletionMessageParam[],
                        // @ts-expect-error - reasoning is a custom property
                        extra_body: {
                            reasoning: {
                                enabled: true
                            }
                        }
                    });

                    const finalMessage = secondCompletion.choices[0].message;
                    this.history.push(finalMessage as unknown as ChatMessage);
                    return { response: finalMessage.content || "Action completed.", newState: finalState };
                }
            }

            return {
                response: needsAction
                    ? 'Unable to modify the music because no executable action was produced. Try phrasing like "set tempo to 140 bpm" or "mute drums".'
                    : 'Standing by. No musical changes executed.',
                newState: finalState,
            };
        } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            console.error("[Agent] Error processing message:", error);
            return {
                response: `I hit an error talking to the model: ${errMsg}`,
                newState: finalState
            };
        }
    }

    public getHistory() {
        return this.history;
    }
}

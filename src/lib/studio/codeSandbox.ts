export const UNSAFE_CODE_PATTERN =
    /\b(?:window|document|globalThis|fetch|XMLHttpRequest|WebSocket|eval|Function|process|require|import|localStorage|sessionStorage|indexedDB|cookie|constructor|__proto__|prototype)\b/;

/** Validate that user/AI Strudel code does not contain unsafe browser/Node JS escapes. */
export function checkWorkstationCodeSandbox(source: string): { ok: true } | { ok: false; error: string } {
    const trimmed = source.trim();
    if (!trimmed) {
        return { ok: false, error: 'Strudel pattern is empty.' };
    }
    const match = trimmed.match(UNSAFE_CODE_PATTERN);
    if (match) {
        return {
            ok: false,
            error: `Blocked non-musical identifier "${match[0]}" in sandboxed Strudel editor.`,
        };
    }
    return { ok: true };
}

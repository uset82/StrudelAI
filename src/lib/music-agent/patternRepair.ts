import { cleanStrudelCode, sanitizeGeneratedCode } from '@/lib/music/codeExtractor';

/**
 * Repair a single broken Strudel chain. The deterministic sanitizer can balance
 * delimiters, but a missing close paren such as `note("c4" .s("sine")` becomes
 * `note("c4".s("sine"))`, where `.s` is applied to the string instead of the
 * pattern. Move method chains outside the source function.
 */
export function repairPatternSource(source: string): string {
    const sanitized = cleanStrudelCode(sanitizeGeneratedCode(source)).replace(/\s+\./g, '.');
    return sanitized.replace(
        /^(note|s|sound|sample)\s*\(\s*(['"])([\s\S]*?)\2\s*((?:\.[\w$]+\([^)]*\)\s*)+)\)\s*$/i,
        (_match, fn: string, quote: string, body: string, chain: string) => `${fn}(${quote}${body}${quote})${chain}`,
    );
}

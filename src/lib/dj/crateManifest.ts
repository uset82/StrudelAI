/**
 * DJ4.21–DJ4.22 — Permissioned crate access and frozen round manifests.
 *
 * This module is the single source of truth for what an AI may see of a musician's crate and for
 * proving that a ranked session starts on exactly the audio, analysis and playlist the round was
 * frozen with. It is pure TypeScript with no Node-only imports, so the browser, the hosted server
 * and the benchmark CLI can validate the same shapes (import the functions; never copy the rules).
 *
 * Security model:
 * - A crate is invisible until the musician creates a {@link CrateShareGrant} naming the track IDs
 *   they explicitly share. Revocation (or expiry) removes access immediately; no call ever returns a
 *   local file path, before or after revocation.
 * - Titles/artists are untrusted display data. {@link sanitizeDisplayText} strips filesystem paths,
 *   control/bidi/zero-width characters, tag/code-fence delimiters and role prefixes, and every
 *   browse result is labelled `contentTrust: 'untrusted-data-display-only'`. Never interpolate a
 *   display string into an instruction.
 * - Availability is never inferred from metadata, a job's "completed" state or a predicted file
 *   name (adapted from Harmony's PR #76 and Spooty/spotDL's metadata-vs-audio split). A ranked
 *   session trusts only an observed SHA-256 of an existing file.
 * - A frozen round manifest is immutable. Unlike spotDL `sync`, nothing is fetched or substituted
 *   when an asset changes: {@link assertRankedSessionStart} refuses the session.
 *
 * SHA-256 and canonical JSON are implemented here (rather than importing `node:crypto`) so client
 * bundles do not pull Node polyfills. `tools/dj-crate` produces the same SHA-256 values in Python.
 */

import type { CrateManifestV1, CrateStemAsset, CrateTrackEntry } from './dj4Contracts';

export const CRATE_MANIFEST_SCHEMA_VERSION = 1 as const;
export const FROZEN_ROUND_SCHEMA_VERSION = 1 as const;
export const FROZEN_ROUND_CONTRACT = 'dj4-frozen-round-v1' as const;
export const DEFAULT_ANALYSIS_VERSION = 'dj4-2026.12-v1' as const;

export const CRATE_STEM_NAMES = ['drums', 'bass', 'vocals', 'other'] as const;
export type CrateStemName = typeof CRATE_STEM_NAMES[number];

export const CRATE_ASSET_KINDS = ['source', ...CRATE_STEM_NAMES] as const;
export type CrateAssetKind = typeof CRATE_ASSET_KINDS[number];

export const CRATE_CONTENT_TRUST = 'untrusted-data-display-only' as const;

export class CrateContractError extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly issues: readonly string[] = [],
    ) {
        super(message);
        this.name = 'CrateContractError';
    }
}

// ---------------------------------------------------------------------------------------------
// SHA-256 (FIPS 180-4) and canonical JSON. Deterministic across browser and Node.

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** Lower-case hex SHA-256 of a UTF-8 string or raw bytes. */
export function sha256Hex(input: string | Uint8Array): string {
    const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    const byteLength = data.length;
    const paddedLength = ((byteLength + 9 + 63) >> 6) << 6;
    const buffer = new Uint8Array(paddedLength);
    buffer.set(data);
    buffer[byteLength] = 0x80;
    const view = new DataView(buffer.buffer);
    // Message length in bits, big-endian 64-bit. High word = floor(byteLength / 2^29).
    view.setUint32(paddedLength - 8, Math.floor(byteLength / 0x2000_0000));
    view.setUint32(paddedLength - 4, (byteLength << 3) >>> 0);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLength; offset += 64) {
        for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
        for (let i = 16; i < 64; i += 1) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i += 1) {
            const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((value) => value.toString(16).padStart(8, '0')).join('');
}

function canonicalize(value: unknown): string | undefined {
    if (value === null) return 'null';
    switch (typeof value) {
        case 'string':
            return JSON.stringify(value);
        case 'number':
            if (!Number.isFinite(value)) throw new TypeError('Canonical JSON cannot encode a non-finite number.');
            return JSON.stringify(value);
        case 'boolean':
            return value ? 'true' : 'false';
        case 'undefined':
        case 'function':
        case 'symbol':
            return undefined;
        case 'bigint':
            throw new TypeError('Canonical JSON cannot encode a BigInt.');
        case 'object': {
            if (Array.isArray(value)) {
                return `[${value.map((item) => canonicalize(item) ?? 'null').join(',')}]`;
            }
            const record = value as Record<string, unknown>;
            const toJSON = (record as { toJSON?: unknown }).toJSON;
            if (typeof toJSON === 'function') return canonicalize((toJSON as () => unknown).call(record));
            const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
            return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
        }
        default:
            return undefined;
    }
}

/** JSON with object keys sorted by UTF-16 code unit at every depth; arrays keep their order. */
export function canonicalJson(value: unknown): string {
    return canonicalize(value) ?? 'null';
}

/** Opaque, non-reversible ID: `trk_` + first 16 hex chars of SHA-256(`${crateId}:${sourceSha256}`). */
export function opaqueTrackId(crateId: string, sourceSha256: string): string {
    return `trk_${sha256Hex(`${crateId}:${sourceSha256}`).slice(0, 16)}`;
}

export function sha256Of(value: unknown): string {
    return sha256Hex(canonicalJson(value));
}

/** SHA-256 of a crate's canonical content (every field except the stored `manifestSha256`). */
export function crateContentSha256(crate: CrateManifest | Omit<CrateManifest, 'manifestSha256'>): string {
    const { manifestSha256: _ignored, ...content } = crate as CrateManifest;
    void _ignored;
    return sha256Of(content);
}

/** Return a copy of the crate with `manifestSha256` recomputed over its canonical content. */
export function sealCrateManifest(crate: CrateManifest): CrateManifest {
    const { manifestSha256: _ignored, ...content } = crate;
    void _ignored;
    return { ...content, manifestSha256: sha256Of(content) };
}

// ---------------------------------------------------------------------------------------------
// Untrusted display text.

/** Unicode C0/C1 controls, zero-width and bidi formatting characters. */
const INVISIBLE_CONTROLS = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202F\u2060-\u206F\uFEFF]/g;
const AUDIO_EXTENSION = /\.(?:wav|wave|mp3|flac|m4a|mp4|ogg|oga|opus|aiff?|wma|aac|webm|mov)$/i;
const ROLE_PREFIX = /\b(?:system|assistant|user|developer|instruction|prompt)\s*:/gi;

function looksLikePath(value: string): boolean {
    if (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^\//.test(value) || /^\.\.?[\\/]/.test(value)) return true;
    return /[\\/]/.test(value) && AUDIO_EXTENSION.test(value);
}

/**
 * Turn an untrusted title/artist/label into a single-line inert display string.
 * - NFKC-normalized; control, zero-width, bidi and BOM characters removed.
 * - Filesystem-path-looking input is reduced to its basename and its media extension is dropped,
 *   so a filename can never leak a directory or masquerade as an instruction.
 * - Angle brackets, backticks, prompt-fence tokens (`<|`, `|>`, `{{`, `}}`, `<!--`, `-->`) and
 *   role prefixes (`system:`, `assistant:` …) are removed.
 * - Whitespace collapsed; capped at `maxLength` characters. Never empty ("Untitled").
 */
export function sanitizeDisplayText(raw: unknown, maxLength = 120): string {
    let text = typeof raw === 'string' ? raw : raw === null || raw === undefined ? '' : String(raw);
    text = text.normalize('NFKC');
    // Detect a filesystem path before line breaks are flattened: everything up to the first
    // line break is the candidate, and a path-looking value is reduced to its basename alone
    // (any following lines are dropped, not appended to the filename).
    const firstLine = text.split(/[\r\n\u0000-\u001F\u007F]+/)[0].trim();
    const pathCandidate = looksLikePath(firstLine) ? firstLine : looksLikePath(text.trim()) ? text.trim() : null;
    if (pathCandidate) {
        const base = pathCandidate.split(/[\\/]/).filter(Boolean).pop() ?? '';
        text = base.replace(AUDIO_EXTENSION, '');
    }
    text = text.replace(INVISIBLE_CONTROLS, ' ');
    text = text
        .replace(/<\||\|>|\{\{|\}\}|```|<!--|-->/g, ' ')
        .replace(/[`<>]/g, ' ')
        .replace(ROLE_PREFIX, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const limit = Math.max(1, Math.trunc(maxLength));
    const chars = Array.from(text);
    if (chars.length > limit) text = `${chars.slice(0, limit - 1).join('').trimEnd()}…`;
    return text || 'Untitled';
}

// ---------------------------------------------------------------------------------------------
// Manifest shapes.

export interface CrateLicenseRef {
    id: string;
    name: string;
    url?: string;
    attribution?: string;
}

export interface CrateTrackDisplay {
    title: string;
    artist: string;
}

export interface CrateAssetRef {
    /** POSIX relative path inside the crate root. Internal only; never returned by browseCrate. */
    file: string;
    sha256: string;
    bytes: number;
    sampleRate: number;
    channels: number;
    durationMs: number;
    /** e.g. `demucs-htdemucs`, `synthetic-crossover-fallback`. */
    engine?: string;
}

export interface CrateKey {
    root: string;
    mode: 'major' | 'minor';
    /** Camelot wheel notation, `1A`..`12B`. */
    camelot: string;
}

export interface CrateCuePoint {
    id: string;
    /** 1-based bar. */
    bar: number;
    /** 1-based beat inside the bar, when the cue is not on the downbeat. */
    beat?: number;
    ms: number;
    label?: string;
}

export interface CrateTrackProvenance {
    /** `cc0-synthesis`, `musician-shared` or `preshow-adapter:<engine>`. */
    origin: string;
    /** False for pre-show generative assets: refused for ranked/timed sessions. */
    timedRunEligible: boolean;
    generator?: string;
    engine?: string;
    notes?: string;
}

/**
 * Contract `CrateStemAsset` (dj4Contracts.ts) plus the richer asset reference used by this module.
 * The contract fields are required and frozen: stem, sha256, assetRef (crate-relative),
 * downbeatOffsetMs, lufs, peakDbfs, residualDriftDb. `file` mirrors `assetRef`; never an OS path.
 */
export interface CrateStemRef extends CrateStemAsset {
    file: string;
    bytes: number;
    sampleRate: number;
    channels: number;
    durationMs: number;
    engine?: string;
}

/**
 * Frozen-contract `CrateTrackEntry` (dj4Contracts.ts) plus additive detail: `display` mirrors the
 * sanitized title/artist, `licenseRef` carries the full licence object, `source` carries the file
 * reference, and the beatgrid/key/LUFS/provenance fields keep the richer analysis. The frozen
 * contract fields are required and cross-checked against the additive fields.
 */
export interface CrateTrack extends CrateTrackEntry {
    display: CrateTrackDisplay;
    licenseRef: CrateLicenseRef;
    source: CrateAssetRef;
    stems?: Partial<Record<CrateStemName, CrateStemRef>>;
    /** Verified first downbeat in milliseconds from the start of the source (= downbeatSec * 1000). */
    downbeatMs: number;
    /** Beat offsets in milliseconds, non-decreasing, starting at the downbeat. */
    beatgrid: number[];
    cuePoints: CrateCuePoint[];
    key: CrateKey;
    /** EBU R128 integrated loudness of the source (= integratedLufs). */
    loudnessLufs: number;
    analysisVersion: string;
    tags?: string[];
    provenance?: CrateTrackProvenance;
}

/**
 * On-disk crate manifest. Conforms to the frozen `CrateManifestV1` interface (version 1, crateId,
 * analysisVersion, frozenAtIso, manifestSha256, tracks of CrateTrackEntry) and adds the additive
 * human-facing fields (`schemaVersion`, `title`, licence details, notes).
 */
export interface CrateManifest extends CrateManifestV1 {
    schemaVersion: typeof CRATE_MANIFEST_SCHEMA_VERSION;
    title: string;
    license: CrateLicenseRef;
    createdAt: string;
    notes?: string;
    tracks: CrateTrack[];
}

export type CrateManifestParse =
    | { ok: true; value: CrateManifest }
    | { ok: false; issues: string[] };

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TRACK_ID_PATTERN = /^trk_[a-f0-9]{12,64}$/;
const CAMELOT_PATTERN = /^(?:[1-9]|1[0-2])[AB]$/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function relativeAssetPathIssue(file: unknown): string | null {
    if (typeof file !== 'string' || file.length === 0 || file.length > 512) return 'file must be a relative path of 1..512 characters';
    if (file.includes('\\')) return 'file must use POSIX separators';
    if (file.startsWith('/') || /^[A-Za-z]:/.test(file)) return 'file must be relative to the crate root';
    if (file.split('/').some((part) => part === '..' || part === '.' || part === '')) return 'file must not contain empty or traversal segments';
    return null;
}

function assetIssues(prefix: string, asset: unknown, issues: string[]): void {
    if (!isRecord(asset)) {
        issues.push(`${prefix}: must be an object`);
        return;
    }
    const pathIssue = relativeAssetPathIssue(asset.file);
    if (pathIssue) issues.push(`${prefix}.file: ${pathIssue}`);
    if (typeof asset.sha256 !== 'string' || !SHA256_PATTERN.test(asset.sha256)) issues.push(`${prefix}.sha256: must be 64 lowercase hex characters`);
    if (!Number.isInteger(asset.bytes) || (asset.bytes as number) <= 0) issues.push(`${prefix}.bytes: must be a positive integer`);
    if (!isFiniteNumber(asset.sampleRate) || asset.sampleRate < 8_000 || asset.sampleRate > 192_000) issues.push(`${prefix}.sampleRate: must be 8000..192000`);
    if (!Number.isInteger(asset.channels) || (asset.channels as number) < 1 || (asset.channels as number) > 8) issues.push(`${prefix}.channels: must be 1..8`);
    if (!isFiniteNumber(asset.durationMs) || asset.durationMs <= 0) issues.push(`${prefix}.durationMs: must be > 0`);
    if (asset.engine !== undefined && (typeof asset.engine !== 'string' || asset.engine.length === 0 || asset.engine.length > 80)) issues.push(`${prefix}.engine: must be a non-empty string of at most 80 characters`);
}

function licenseIssues(prefix: string, license: unknown, issues: string[]): void {
    if (!isRecord(license)) {
        issues.push(`${prefix}: must be an object`);
        return;
    }
    if (typeof license.id !== 'string' || license.id.length === 0 || license.id.length > 64) issues.push(`${prefix}.id: required`);
    if (typeof license.name !== 'string' || license.name.length === 0 || license.name.length > 160) issues.push(`${prefix}.name: required`);
    if (license.url !== undefined && typeof license.url !== 'string') issues.push(`${prefix}.url: must be a string`);
    if (license.attribution !== undefined && typeof license.attribution !== 'string') issues.push(`${prefix}.attribution: must be a string`);
}

function cueIssues(prefix: string, cues: unknown, issues: string[]): void {
    if (!Array.isArray(cues)) {
        issues.push(`${prefix}: must be an array`);
        return;
    }
    const seen = new Set<string>();
    cues.forEach((cue, index) => {
        const at = `${prefix}[${index}]`;
        if (!isRecord(cue)) {
            issues.push(`${at}: must be an object`);
            return;
        }
        if (typeof cue.id !== 'string' || cue.id.length === 0 || cue.id.length > 80) issues.push(`${at}.id: required`);
        else if (seen.has(cue.id)) issues.push(`${at}.id: duplicate cue id "${cue.id}"`);
        else seen.add(cue.id);
        if (!Number.isInteger(cue.bar) || (cue.bar as number) < 1 || (cue.bar as number) > 4096) issues.push(`${at}.bar: must be an integer 1..4096`);
        if (cue.beat !== undefined && (!isFiniteNumber(cue.beat) || cue.beat < 1 || cue.beat > 32)) issues.push(`${at}.beat: must be 1..32`);
        if (!isFiniteNumber(cue.ms) || cue.ms < 0) issues.push(`${at}.ms: must be >= 0`);
        if (cue.label !== undefined && (typeof cue.label !== 'string' || cue.label !== sanitizeDisplayText(cue.label, 80))) issues.push(`${at}.label: must be a sanitized display string of at most 80 characters`);
    });
}

/** Structural validation of a crate manifest. Never touches the filesystem. */
export function validateCrateManifest(raw: unknown): CrateManifestParse {
    const issues: string[] = [];
    if (!isRecord(raw)) return { ok: false, issues: ['crate: must be an object'] };
    if (raw.schemaVersion !== CRATE_MANIFEST_SCHEMA_VERSION) issues.push(`schemaVersion: must be ${CRATE_MANIFEST_SCHEMA_VERSION}`);
    if (raw.version !== CRATE_MANIFEST_SCHEMA_VERSION) issues.push('version: must be 1 (CrateManifestV1)');
    if (typeof raw.crateId !== 'string' || !ID_PATTERN.test(raw.crateId)) issues.push('crateId: must match [A-Za-z0-9][A-Za-z0-9._-]{0,79}');
    if (typeof raw.title !== 'string' || raw.title.length === 0 || raw.title.length > 160) issues.push('title: required');
    licenseIssues('license', raw.license, issues);
    if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) issues.push('createdAt: must be an ISO date');
    if (typeof raw.frozenAtIso !== 'string' || Number.isNaN(Date.parse(raw.frozenAtIso))) issues.push('frozenAtIso: must be an ISO date (CrateManifestV1)');
    if (typeof raw.createdAt === 'string' && typeof raw.frozenAtIso === 'string' && raw.createdAt !== raw.frozenAtIso) issues.push('frozenAtIso: must equal createdAt');
    if (typeof raw.manifestSha256 !== 'string' || !SHA256_PATTERN.test(raw.manifestSha256)) {
        issues.push('manifestSha256: must be 64 lowercase hex characters (CrateManifestV1)');
    } else {
        const { manifestSha256: storedHash, ...content } = raw;
        if (sha256Of(content) !== storedHash) issues.push('manifestSha256: does not match the canonical crate content (re-seal with sealCrateManifest after editing)');
    }
    if (typeof raw.analysisVersion !== 'string' || raw.analysisVersion.length === 0 || raw.analysisVersion.length > 80) issues.push('analysisVersion: required');
    if (!Array.isArray(raw.tracks) || raw.tracks.length === 0) {
        issues.push('tracks: must be a non-empty array');
        return { ok: false, issues };
    }
    const trackIds = new Set<string>();
    const filePaths = new Set<string>();
    raw.tracks.forEach((track, index) => {
        const at = `tracks[${index}]`;
        if (!isRecord(track)) {
            issues.push(`${at}: must be an object`);
            return;
        }
        if (typeof track.trackId !== 'string' || !TRACK_ID_PATTERN.test(track.trackId)) issues.push(`${at}.trackId: must be trk_ followed by 12..64 lowercase hex characters`);
        else if (trackIds.has(track.trackId)) issues.push(`${at}.trackId: duplicate "${track.trackId}"`);
        else trackIds.add(track.trackId);
        if (!isRecord(track.display) || typeof track.display.title !== 'string' || typeof track.display.artist !== 'string') {
            issues.push(`${at}.display: needs title and artist strings`);
        } else {
            if (track.display.title !== sanitizeDisplayText(track.display.title)) issues.push(`${at}.display.title: must be sanitized (no path, control characters or prompt fences)`);
            if (track.display.artist !== sanitizeDisplayText(track.display.artist)) issues.push(`${at}.display.artist: must be sanitized (no path, control characters or prompt fences)`);
        }
        if (typeof track.license !== 'string' || track.license.length === 0 || track.license.length > 64) issues.push(`${at}.license: must be a licence id string (CrateTrackEntry)`);
        if (track.licenseUrl !== undefined && (typeof track.licenseUrl !== 'string' || track.licenseUrl.length > 300)) issues.push(`${at}.licenseUrl: must be at most 300 characters`);
        licenseIssues(`${at}.licenseRef`, track.licenseRef, issues);
        if (isRecord(track.licenseRef) && typeof track.license === 'string' && track.licenseRef.id !== track.license) issues.push(`${at}.licenseRef.id: must equal license`);
        assetIssues(`${at}.source`, track.source, issues);
        if (isRecord(track.source) && typeof track.source.file === 'string') {
            if (filePaths.has(track.source.file)) issues.push(`${at}.source.file: duplicate asset path "${track.source.file}"`);
            else filePaths.add(track.source.file);
        }
        if (track.stems !== undefined) {
            if (!isRecord(track.stems)) issues.push(`${at}.stems: must be an object`);
            else {
                for (const key of Object.keys(track.stems)) {
                    if (!(CRATE_STEM_NAMES as readonly string[]).includes(key)) issues.push(`${at}.stems.${key}: unknown stem (allowed: ${CRATE_STEM_NAMES.join(', ')})`);
                }
                for (const stem of CRATE_STEM_NAMES) {
                    if (track.stems[stem] === undefined) continue;
                    assetIssues(`${at}.stems.${stem}`, track.stems[stem], issues);
                    const stemRef = track.stems[stem];
                    if (isRecord(stemRef)) {
                        if (stemRef.stem !== stem) issues.push(`${at}.stems.${stem}.stem: must be "${stem}"`);
                        if (typeof stemRef.assetRef !== 'string') issues.push(`${at}.stems.${stem}.assetRef: required (crate-relative identifier)`);
                        else {
                            const assetRefIssue = relativeAssetPathIssue(stemRef.assetRef);
                            if (assetRefIssue) issues.push(`${at}.stems.${stem}.assetRef: ${assetRefIssue}`);
                            if (typeof stemRef.file === 'string' && stemRef.assetRef !== stemRef.file) issues.push(`${at}.stems.${stem}.assetRef: must equal file`);
                        }
                        if (!isFiniteNumber(stemRef.downbeatOffsetMs) || stemRef.downbeatOffsetMs < 0) issues.push(`${at}.stems.${stem}.downbeatOffsetMs: must be >= 0`);
                        if (!isFiniteNumber(stemRef.lufs) || stemRef.lufs < -80 || stemRef.lufs > 12) issues.push(`${at}.stems.${stem}.lufs: must be -80..12 LUFS`);
                        if (!isFiniteNumber(stemRef.peakDbfs) || stemRef.peakDbfs < -120 || stemRef.peakDbfs > 24) issues.push(`${at}.stems.${stem}.peakDbfs: must be -120..24 dBFS`);
                        if (stemRef.residualDriftDb !== undefined && !isFiniteNumber(stemRef.residualDriftDb)) issues.push(`${at}.stems.${stem}.residualDriftDb: must be a finite number`);
                    }
                    const file = (stemRef as { file?: unknown }).file;
                    if (typeof file === 'string') {
                        if (filePaths.has(file)) issues.push(`${at}.stems.${stem}.file: duplicate asset path "${file}"`);
                        else filePaths.add(file);
                    }
                }
            }
        }
        if (!isFiniteNumber(track.bpm) || track.bpm < 40 || track.bpm > 240) issues.push(`${at}.bpm: must be 40..240`);
        if (!isFiniteNumber(track.downbeatMs) || track.downbeatMs < 0) issues.push(`${at}.downbeatMs: must be >= 0`);
        if (!Array.isArray(track.beatgrid) || track.beatgrid.length === 0 || !track.beatgrid.every((value, i) => isFiniteNumber(value) && value >= 0 && (i === 0 || value >= (track.beatgrid as number[])[i - 1]))) {
            issues.push(`${at}.beatgrid: must be a non-empty non-decreasing list of milliseconds`);
        } else if (isFiniteNumber(track.downbeatMs) && Math.abs(((track.beatgrid as number[])[0] ?? -1) - track.downbeatMs) > 1) {
            issues.push(`${at}.beatgrid[0]: must equal downbeatMs within 1 ms`);
        }
        cueIssues(`${at}.cuePoints`, track.cuePoints, issues);
        if (!isRecord(track.key) || typeof track.key.root !== 'string' || track.key.root.length === 0 || track.key.root.length > 8
            || (track.key.mode !== 'major' && track.key.mode !== 'minor')
            || typeof track.key.camelot !== 'string' || !CAMELOT_PATTERN.test(track.key.camelot)) {
            issues.push(`${at}.key: needs {root, mode: major|minor, camelot: 1A..12B}`);
        }
        if (!isFiniteNumber(track.loudnessLufs) || track.loudnessLufs < -80 || track.loudnessLufs > 12) issues.push(`${at}.loudnessLufs: must be -80..12 LUFS`);
        if (typeof track.analysisVersion !== 'string' || track.analysisVersion.length === 0 || track.analysisVersion.length > 80) issues.push(`${at}.analysisVersion: required`);
        if (track.analysisVersion !== raw.analysisVersion) issues.push(`${at}.analysisVersion: must match crate.analysisVersion ("${String(raw.analysisVersion)}")`);
        if (track.tags !== undefined && (!Array.isArray(track.tags) || !track.tags.every((tag) => typeof tag === 'string' && tag.length > 0 && tag.length <= 40))) issues.push(`${at}.tags: must be short strings`);
        if (track.provenance !== undefined) {
            if (!isRecord(track.provenance) || typeof track.provenance.origin !== 'string' || track.provenance.origin.length === 0 || track.provenance.origin.length > 80 || typeof track.provenance.timedRunEligible !== 'boolean') {
                issues.push(`${at}.provenance: needs origin (1..80) and timedRunEligible`);
            } else {
                for (const field of ['generator', 'engine'] as const) {
                    const value = track.provenance[field];
                    if (value !== undefined && (typeof value !== 'string' || value.length === 0 || value.length > 160)) issues.push(`${at}.provenance.${field}: must be a string of at most 160 characters`);
                }
                if (track.provenance.notes !== undefined && (typeof track.provenance.notes !== 'string' || track.provenance.notes.length > 500)) issues.push(`${at}.provenance.notes: must be at most 500 characters`);
            }
        }

        // CrateTrackEntry (CrateManifestV1) fields and their cross-checks against the rich fields.
        if (typeof track.title !== 'string' || track.title.length === 0 || track.title.length > 120 || track.title !== sanitizeDisplayText(track.title)) {
            issues.push(`${at}.title: must be a sanitized display title of 1..120 characters`);
        }
        if (typeof track.artist !== 'string' || track.artist.length === 0 || track.artist.length > 120 || track.artist !== sanitizeDisplayText(track.artist)) {
            issues.push(`${at}.artist: must be a sanitized display artist of 1..120 characters`);
        }
        if (isRecord(track.display) && track.display.title !== track.title) issues.push(`${at}.display.title: must equal title`);
        if (isRecord(track.display) && track.display.artist !== track.artist) issues.push(`${at}.display.artist: must equal artist`);
        const source = isRecord(track.source) ? track.source : null;
        if (typeof track.sha256 !== 'string' || !SHA256_PATTERN.test(track.sha256)) issues.push(`${at}.sha256: must be 64 lowercase hex characters (CrateTrackEntry)`);
        else if (source && typeof source.sha256 === 'string' && track.sha256 !== source.sha256) issues.push(`${at}.sha256: must equal source.sha256`);
        if (!isFiniteNumber(track.durationSec) || track.durationSec <= 0) issues.push(`${at}.durationSec: must be > 0 (CrateTrackEntry)`);
        else if (source && isFiniteNumber(source.durationMs) && Math.abs(track.durationSec - source.durationMs / 1000) > 0.01) issues.push(`${at}.durationSec: must equal source.durationMs / 1000`);
        if (typeof track.bpmVerified !== 'boolean') issues.push(`${at}.bpmVerified: must be a boolean (CrateTrackEntry)`);
        if (!isFiniteNumber(track.downbeatSec) || track.downbeatSec < 0) issues.push(`${at}.downbeatSec: must be >= 0 (CrateTrackEntry)`);
        else if (isFiniteNumber(track.downbeatMs) && Math.abs(track.downbeatSec - track.downbeatMs / 1000) > 0.001) issues.push(`${at}.downbeatSec: must equal downbeatMs / 1000`);
        if (isRecord(track.key)) {
            const expectedKey = `${String(track.key.root)} ${String(track.key.mode)}`;
            if (track.musicalKey !== expectedKey) issues.push(`${at}.musicalKey: must equal "${expectedKey}"`);
            if (track.camelotKey !== track.key.camelot) issues.push(`${at}.camelotKey: must equal key.camelot`);
        }
        if (isFiniteNumber(track.loudnessLufs) && (!isFiniteNumber(track.integratedLufs) || Math.abs(track.integratedLufs - track.loudnessLufs) > 0.001)) {
            issues.push(`${at}.integratedLufs: must equal loudnessLufs`);
        }
        if (!Number.isInteger(track.phraseBars) || (track.phraseBars as number) < 1 || (track.phraseBars as number) > 64) issues.push(`${at}.phraseBars: must be an integer 1..64 (CrateTrackEntry)`);
        if (Array.isArray(track.cuePoints)) {
            if (!Array.isArray(track.cuePointsSec) || track.cuePointsSec.length !== track.cuePoints.length) {
                issues.push(`${at}.cuePointsSec: must list one second offset per cuePoints entry`);
            } else {
                for (const [cueIndex, cue] of track.cuePoints.entries()) {
                    const seconds = (track.cuePointsSec as unknown[])[cueIndex];
                    if (!isFiniteNumber(seconds) || seconds < 0 || (isRecord(cue) && isFiniteNumber(cue.ms) && Math.abs(seconds - cue.ms / 1000) > 0.002)) {
                        issues.push(`${at}.cuePointsSec[${cueIndex}]: must match cuePoints[${cueIndex}].ms / 1000`);
                    }
                }
            }
        }
    });
    return issues.length === 0 ? { ok: true, value: raw as unknown as CrateManifest } : { ok: false, issues };
}

export function parseCrateManifest(raw: unknown): CrateManifest {
    const checked = validateCrateManifest(raw);
    if (!checked.ok) throw new CrateContractError('invalid_crate_manifest', `Crate manifest is invalid: ${checked.issues[0]}`, checked.issues);
    return checked.value;
}

export interface CrateAssetListEntry {
    trackId: string;
    kind: CrateAssetKind;
    file: string;
    sha256: string;
    bytes: number;
}

/** Every asset file (source plus stems) in a crate, in deterministic track/kind order. */
export function listCrateAssets(crate: CrateManifest): CrateAssetListEntry[] {
    const out: CrateAssetListEntry[] = [];
    for (const track of crate.tracks) {
        out.push({ trackId: track.trackId, kind: 'source', file: track.source.file, sha256: track.source.sha256, bytes: track.source.bytes });
        for (const stem of CRATE_STEM_NAMES) {
            const ref = track.stems?.[stem];
            if (!ref) continue;
            out.push({ trackId: track.trackId, kind: stem, file: ref.file, sha256: ref.sha256, bytes: ref.bytes });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Permissioned access. A grant is the only way an AI sees a crate; revocation is immediate.

export interface CrateShareGrant {
    schemaVersion: 1;
    grantId: string;
    crateId: string;
    /** Musician or workspace that owns the crate (non-secret label). */
    grantedBy: string;
    /** The opaque track IDs explicitly shared. Empty means nothing is shared. */
    trackIds: string[];
    issuedAt: string;
    expiresAt?: string;
    revokedAt?: string | null;
    note?: string;
}

export interface CreateCrateShareGrantInput {
    grantId: string;
    crateId: string;
    grantedBy: string;
    trackIds: readonly string[];
    issuedAt?: string;
    expiresAt?: string;
    note?: string;
}

function isoOrThrow(label: string, value: string): string {
    const time = Date.parse(value);
    if (Number.isNaN(time)) throw new CrateContractError('invalid_grant', `${label} must be an ISO date.`);
    return new Date(time).toISOString();
}

/** Create an explicit, revocable share grant. Duplicate track IDs are collapsed. */
export function createCrateShareGrant(input: CreateCrateShareGrantInput): CrateShareGrant {
    if (!ID_PATTERN.test(input.grantId)) throw new CrateContractError('invalid_grant', 'grantId must match [A-Za-z0-9][A-Za-z0-9._-]{0,79}.');
    if (!ID_PATTERN.test(input.crateId)) throw new CrateContractError('invalid_grant', 'crateId is invalid.');
    if (typeof input.grantedBy !== 'string' || input.grantedBy.trim().length === 0 || input.grantedBy.length > 120) throw new CrateContractError('invalid_grant', 'grantedBy is required.');
    const trackIds = [...new Set(input.trackIds)];
    for (const trackId of trackIds) {
        if (!TRACK_ID_PATTERN.test(trackId)) throw new CrateContractError('invalid_grant', `trackId "${trackId}" is not an opaque crate track ID.`);
    }
    const issuedAt = isoOrThrow('issuedAt', input.issuedAt ?? new Date().toISOString());
    const expiresAt = input.expiresAt === undefined ? undefined : isoOrThrow('expiresAt', input.expiresAt);
    if (expiresAt !== undefined && Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new CrateContractError('invalid_grant', 'expiresAt must be after issuedAt.');
    return {
        schemaVersion: 1,
        grantId: input.grantId,
        crateId: input.crateId,
        grantedBy: input.grantedBy,
        trackIds,
        issuedAt,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        revokedAt: null,
        ...(input.note !== undefined ? { note: input.note } : {}),
    };
}

/** Immutable revocation: returns a new grant with `revokedAt` set. */
export function revokeCrateGrant(grant: CrateShareGrant, at: string = new Date().toISOString()): CrateShareGrant {
    return { ...grant, trackIds: [...grant.trackIds], revokedAt: isoOrThrow('revokedAt', at) };
}

export function isCrateGrantActive(grant: CrateShareGrant, nowMs: number = Date.now()): boolean {
    if (grant.revokedAt) return false;
    if (grant.trackIds.length === 0) return false;
    if (grant.expiresAt !== undefined && Date.parse(grant.expiresAt) <= nowMs) return false;
    return true;
}

export interface CrateBrowseTrack {
    trackId: string;
    title: string;
    artist: string;
    bpm: number;
    downbeatMs: number;
    durationMs: number;
    key: CrateKey;
    loudnessLufs: number;
    cuePoints: CrateCuePoint[];
    beatgridLength: number;
    stems: CrateStemName[];
    license: { id: string; name: string };
    tags: string[];
    provenance: CrateTrackProvenance | null;
}

export interface CrateBrowseResult {
    ok: true;
    crateId: string;
    title: string;
    grantId: string;
    grantedBy: string;
    issuedAt: string;
    expiresAt: string | null;
    contentTrust: typeof CRATE_CONTENT_TRUST;
    /** Always true: browse results contain no local paths or filenames. */
    noLocalPaths: true;
    tracks: CrateBrowseTrack[];
}

export type CrateAccessDeniedCode = 'crate_not_shared' | 'grant_not_found' | 'grant_revoked' | 'grant_expired' | 'no_shared_tracks';

export type CrateBrowseOutcome =
    | CrateBrowseResult
    | { ok: false; code: CrateAccessDeniedCode; message: string };

/**
 * Return only the tracks the musician explicitly shared, with opaque IDs and sanitized display
 * strings. No asset filenames, paths, stems' files or URLs from the manifest are projected.
 * After revocation/expiry the result carries no crate data at all.
 */
export function browseCrate(crate: CrateManifest, grant: CrateShareGrant | null | undefined, nowMs: number = Date.now()): CrateBrowseOutcome {
    if (!grant || grant.crateId !== crate.crateId) {
        return { ok: false, code: 'crate_not_shared', message: 'This crate has not been shared with you.' };
    }
    if (grant.revokedAt) return { ok: false, code: 'grant_revoked', message: 'The musician revoked access to this crate.' };
    if (grant.expiresAt !== undefined && Date.parse(grant.expiresAt) <= nowMs) {
        return { ok: false, code: 'grant_expired', message: 'Access to this crate expired.' };
    }
    const shared = new Set(grant.trackIds);
    const tracks = crate.tracks.filter((track) => shared.has(track.trackId)).map<CrateBrowseTrack>((track) => ({
        trackId: track.trackId,
        title: sanitizeDisplayText(track.display.title),
        artist: sanitizeDisplayText(track.display.artist),
        bpm: track.bpm,
        downbeatMs: track.downbeatMs,
        durationMs: track.source.durationMs,
        key: { root: track.key.root, mode: track.key.mode, camelot: track.key.camelot },
        loudnessLufs: track.loudnessLufs,
        cuePoints: track.cuePoints.map((cue) => ({
            id: cue.id,
            bar: cue.bar,
            ...(cue.beat !== undefined ? { beat: cue.beat } : {}),
            ms: cue.ms,
            ...(cue.label !== undefined ? { label: sanitizeDisplayText(cue.label, 80) } : {}),
        })),
        beatgridLength: track.beatgrid.length,
        stems: CRATE_STEM_NAMES.filter((stem) => track.stems?.[stem] !== undefined),
        license: { id: track.licenseRef.id, name: track.licenseRef.name },
        tags: (track.tags ?? []).map((tag) => sanitizeDisplayText(tag, 40)),
        provenance: track.provenance
            ? {
                  origin: sanitizeDisplayText(track.provenance.origin, 80),
                  timedRunEligible: track.provenance.timedRunEligible,
                  ...(track.provenance.generator !== undefined ? { generator: sanitizeDisplayText(track.provenance.generator, 160) } : {}),
                  ...(track.provenance.engine !== undefined ? { engine: sanitizeDisplayText(track.provenance.engine, 80) } : {}),
              }
            : null,
    }));
    if (tracks.length === 0) return { ok: false, code: 'no_shared_tracks', message: 'The musician has not shared any usable track in this crate.' };
    return {
        ok: true,
        crateId: crate.crateId,
        title: sanitizeDisplayText(crate.title, 160),
        grantId: grant.grantId,
        grantedBy: sanitizeDisplayText(grant.grantedBy, 120),
        issuedAt: grant.issuedAt,
        expiresAt: grant.expiresAt ?? null,
        contentTrust: CRATE_CONTENT_TRUST,
        noLocalPaths: true,
        tracks,
    };
}

// ---------------------------------------------------------------------------------------------
// Observed asset verification. Only existence + digest count as availability.

export interface ObservedCrateAsset {
    sha256: string;
    bytes: number;
    /** False when the file is absent/unreadable; missing entries are treated as missing. */
    exists?: boolean;
}

export interface CrateAssetIssue {
    code: 'asset_missing' | 'asset_changed';
    trackId: string;
    kind: CrateAssetKind;
    file: string;
    expectedSha256: string;
    expectedBytes: number;
    actualSha256?: string;
    actualBytes?: number;
}

export interface CrateAssetVerification {
    ok: boolean;
    checked: number;
    issues: CrateAssetIssue[];
}

/** Compare the crate's expected assets with what was actually observed on disk. */
export function verifyCrateAssets(
    crate: CrateManifest,
    observed: Readonly<Record<string, ObservedCrateAsset | undefined>>,
): CrateAssetVerification {
    const issues: CrateAssetIssue[] = [];
    const assets = listCrateAssets(crate);
    for (const asset of assets) {
        const seen = observed[asset.file];
        if (!seen || seen.exists === false) {
            issues.push({
                code: 'asset_missing',
                trackId: asset.trackId,
                kind: asset.kind,
                file: asset.file,
                expectedSha256: asset.sha256,
                expectedBytes: asset.bytes,
            });
            continue;
        }
        if (seen.sha256 !== asset.sha256 || seen.bytes !== asset.bytes) {
            issues.push({
                code: 'asset_changed',
                trackId: asset.trackId,
                kind: asset.kind,
                file: asset.file,
                expectedSha256: asset.sha256,
                expectedBytes: asset.bytes,
                actualSha256: seen.sha256,
                actualBytes: seen.bytes,
            });
        }
    }
    return { ok: issues.length === 0, checked: assets.length, issues };
}

// ---------------------------------------------------------------------------------------------
// Frozen round manifest.

export interface FrozenRoundPlaylistInput {
    /** Optional stable ID. Auto-generated as `entry-<NN>-<suffix>`; repeated tracks keep distinct IDs. */
    entryId?: string;
    trackId: string;
    /** Per-occurrence cue override. Defaults to the track's cue points. */
    cuePoints?: CrateCuePoint[];
}

export interface FrozenRoundPlaylistEntry {
    entryId: string;
    /** 0-based position in the frozen order. */
    position: number;
    trackId: string;
    display: CrateTrackDisplay;
    sourceSha256: string;
    stems: Partial<Record<CrateStemName, string>>;
    cuePoints: CrateCuePoint[];
    beatgrid: number[];
    key: CrateKey;
    loudnessLufs: number;
    bpm: number;
    bpmVerified: boolean;
    durationSec: number;
    phraseBars: number;
    analysisVersion: string;
    timedRunEligible: boolean;
}

export interface FrozenRoundAsset {
    trackId: string;
    kind: CrateAssetKind;
    file: string;
    sha256: string;
    bytes: number;
}

export interface FrozenRoundManifest {
    schemaVersion: typeof FROZEN_ROUND_SCHEMA_VERSION;
    contract: typeof FROZEN_ROUND_CONTRACT;
    roundId: string;
    taskId: string;
    crateId: string;
    crateTitle: string;
    crateManifestSha256: string;
    analysisVersion: string;
    playlist: FrozenRoundPlaylistEntry[];
    assets: FrozenRoundAsset[];
    frozenAt: string;
    manifestSha256: string;
}

export interface FreezeRoundInput {
    roundId: string;
    taskId: string;
    crate: CrateManifest;
    playlist: readonly FrozenRoundPlaylistInput[];
    frozenAt?: string;
    /** `ranked` (default) refuses tracks marked `timedRunEligible: false`; `rehearsal` allows them. */
    purpose?: 'ranked' | 'rehearsal';
}

function deepFreeze<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key]);
    }
    return value;
}

function stemShaMap(track: CrateTrack): Partial<Record<CrateStemName, string>> {
    const map: Partial<Record<CrateStemName, string>> = {};
    for (const stem of CRATE_STEM_NAMES) {
        const ref = track.stems?.[stem];
        if (ref) map[stem] = ref.sha256;
    }
    return map;
}

function cloneCuePoints(cues: readonly CrateCuePoint[]): CrateCuePoint[] {
    return cues.map((cue) => ({
        id: cue.id,
        bar: cue.bar,
        ...(cue.beat !== undefined ? { beat: cue.beat } : {}),
        ms: cue.ms,
        ...(cue.label !== undefined ? { label: cue.label } : {}),
    }));
}

/**
 * Freeze a round: crate checksums, playlist order (including repeated entries), cue points,
 * beatgrids, key/Camelot, EBU R128 loudness and `analysisVersion`. The returned object is deeply
 * frozen and carries `manifestSha256` over its canonical JSON without that field.
 */
export function freezeRoundManifest(input: FreezeRoundInput): FrozenRoundManifest {
    const checked = validateCrateManifest(input.crate);
    if (!checked.ok) throw new CrateContractError('invalid_crate_manifest', `Crate manifest is invalid: ${checked.issues[0]}`, checked.issues);
    const crate = checked.value;
    if (!ID_PATTERN.test(input.roundId) || input.roundId.length > 64) throw new CrateContractError('invalid_round', 'roundId must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}.');
    if (!ID_PATTERN.test(input.taskId) || input.taskId.length > 64) throw new CrateContractError('invalid_round', 'taskId must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}.');
    if (!Array.isArray(input.playlist) || input.playlist.length === 0) throw new CrateContractError('invalid_playlist', 'A frozen playlist needs at least one entry.');
    const frozenAt = isoOrThrow('frozenAt', input.frozenAt ?? new Date().toISOString());
    const purpose = input.purpose ?? 'ranked';
    const trackById = new Map(crate.tracks.map((track) => [track.trackId, track]));
    const usedTrackIds = new Set<string>();
    const seenEntryIds = new Set<string>();
    const playlist: FrozenRoundPlaylistEntry[] = [];

    input.playlist.forEach((entry, index) => {
        if (!entry || typeof entry.trackId !== 'string') throw new CrateContractError('invalid_playlist', `playlist[${index}]: trackId is required.`);
        const track = trackById.get(entry.trackId);
        if (!track) throw new CrateContractError('unknown_track', `playlist[${index}]: track "${entry.trackId}" is not in crate "${crate.crateId}".`);
        const entryId = entry.entryId ?? `entry-${String(index + 1).padStart(2, '0')}-${track.trackId.slice(-6)}`;
        if (!ID_PATTERN.test(entryId) || entryId.length > 80) throw new CrateContractError('invalid_playlist', `playlist[${index}].entryId is invalid.`);
        if (seenEntryIds.has(entryId)) throw new CrateContractError('duplicate_entry', `Duplicate playlist entry id "${entryId}". Repeated tracks need distinct entry IDs.`);
        seenEntryIds.add(entryId);
        const timedRunEligible = track.provenance?.timedRunEligible !== false;
        if (purpose === 'ranked' && !timedRunEligible) {
            throw new CrateContractError('asset_not_timed_run_eligible', `Track "${entryId}" (${track.display.title}) came from a pre-show generator and cannot be used in a ranked or timed run.`);
        }
        const cueSource = entry.cuePoints ?? track.cuePoints;
        usedTrackIds.add(track.trackId);
        playlist.push({
            entryId,
            position: index,
            trackId: track.trackId,
            display: { title: track.display.title, artist: track.display.artist },
            sourceSha256: track.source.sha256,
            stems: stemShaMap(track),
            cuePoints: cloneCuePoints(cueSource),
            beatgrid: [...track.beatgrid],
            key: { ...track.key },
            loudnessLufs: track.loudnessLufs,
            bpm: track.bpm,
            bpmVerified: track.bpmVerified,
            durationSec: track.durationSec,
            phraseBars: track.phraseBars,
            analysisVersion: track.analysisVersion,
            timedRunEligible,
        });
    });

    const assets: FrozenRoundAsset[] = listCrateAssets(crate)
        .filter((asset) => usedTrackIds.has(asset.trackId))
        .map((asset) => ({ ...asset }));

    const base = {
        schemaVersion: FROZEN_ROUND_SCHEMA_VERSION,
        contract: FROZEN_ROUND_CONTRACT,
        roundId: input.roundId,
        taskId: input.taskId,
        crateId: crate.crateId,
        crateTitle: crate.title,
        crateManifestSha256: crate.manifestSha256,
        analysisVersion: crate.analysisVersion,
        playlist,
        assets,
        frozenAt,
    };
    const manifest: FrozenRoundManifest = { ...base, manifestSha256: sha256Of(base) };
    return deepFreeze(manifest);
}

export type FrozenStartFailureCode =
    | 'invalid_frozen_manifest'
    | 'manifest_mismatch'
    | 'crate_changed'
    | 'analysis_version_changed'
    | 'asset_missing'
    | 'asset_changed'
    | 'asset_not_timed_run_eligible';

export interface FrozenStartIssue {
    code: string;
    detail: string;
}

export type FrozenStartVerification =
    | {
          ok: true;
          manifestSha256: string;
          crateManifestSha256: string;
          roundId: string;
          taskId: string;
          playlist: FrozenRoundPlaylistEntry[];
          assetsChecked: number;
      }
    | {
          ok: false;
          code: FrozenStartFailureCode;
          message: string;
          issues: FrozenStartIssue[];
      };

function frozenShapeIssues(raw: unknown): string[] {
    const issues: string[] = [];
    if (!isRecord(raw)) return ['frozen manifest must be an object'];
    if (raw.schemaVersion !== FROZEN_ROUND_SCHEMA_VERSION) issues.push('schemaVersion mismatch');
    if (raw.contract !== FROZEN_ROUND_CONTRACT) issues.push('contract mismatch');
    for (const key of ['roundId', 'taskId', 'crateId', 'crateTitle', 'crateManifestSha256', 'analysisVersion', 'frozenAt', 'manifestSha256'] as const) {
        if (typeof raw[key] !== 'string' || raw[key].length === 0) issues.push(`${key} missing`);
    }
    if (raw.crateManifestSha256 !== undefined && (typeof raw.crateManifestSha256 !== 'string' || !SHA256_PATTERN.test(raw.crateManifestSha256))) issues.push('crateManifestSha256 invalid');
    if (raw.manifestSha256 !== undefined && (typeof raw.manifestSha256 !== 'string' || !SHA256_PATTERN.test(raw.manifestSha256))) issues.push('manifestSha256 invalid');
    if (!Array.isArray(raw.playlist) || raw.playlist.length === 0) issues.push('playlist missing');
    else if (raw.playlist.some((entry) => !isRecord(entry) || typeof entry.entryId !== 'string' || typeof entry.trackId !== 'string' || !Number.isInteger(entry.position))) {
        issues.push('playlist entries malformed');
    }
    if (!Array.isArray(raw.assets) || raw.assets.length === 0) issues.push('assets missing');
    else if (raw.assets.some((asset) => !isRecord(asset) || typeof asset.file !== 'string' || typeof asset.sha256 !== 'string' || !SHA256_PATTERN.test(asset.sha256))) {
        issues.push('assets malformed');
    }
    return issues;
}

/**
 * Verify a frozen round against the current crate and freshly observed asset digests.
 * Never repairs, fetches or substitutes anything: any drift is a refusal with a stable code.
 */
export function verifyRankedSessionStart(input: {
    frozen: FrozenRoundManifest;
    crate: CrateManifest;
    observed: Readonly<Record<string, ObservedCrateAsset | undefined>>;
    purpose?: 'ranked' | 'rehearsal';
}): FrozenStartVerification {
    const shape = frozenShapeIssues(input.frozen);
    if (shape.length > 0) {
        return { ok: false, code: 'invalid_frozen_manifest', message: 'The frozen round manifest is malformed.', issues: shape.map((detail) => ({ code: 'invalid_frozen_manifest', detail })) };
    }
    const checked = validateCrateManifest(input.crate);
    if (!checked.ok) {
        return { ok: false, code: 'crate_changed', message: 'The crate manifest is no longer valid.', issues: checked.issues.map((detail) => ({ code: 'invalid_crate_manifest', detail })) };
    }
    const crate = checked.value;
    const frozen = input.frozen;
    const purpose = input.purpose ?? 'ranked';
    const issues: FrozenStartIssue[] = [];
    const fail = (code: FrozenStartFailureCode, message: string): FrozenStartVerification => ({ ok: false, code, message, issues });

    const { manifestSha256, ...withoutHash } = frozen;
    if (sha256Of(withoutHash) !== manifestSha256) {
        issues.push({ code: 'manifest_mismatch', detail: 'Frozen manifest contents do not match its manifestSha256 (edited or reordered after freezing).' });
        return fail('manifest_mismatch', 'The frozen round manifest was modified after it was frozen.', );
    }
    const crateManifestSha256 = crateContentSha256(crate);
    if (crate.manifestSha256 !== crateManifestSha256) {
        issues.push({ code: 'crate_changed', detail: 'Crate manifestSha256 does not match its canonical content.' });
        return fail('crate_changed', 'The crate manifest was edited without re-sealing its manifestSha256.');
    }
    if (crateManifestSha256 !== frozen.crateManifestSha256 || crate.crateId !== frozen.crateId) {
        issues.push({ code: 'crate_changed', detail: 'Crate manifest differs from the frozen crateManifestSha256 / crateId.' });
        return fail('crate_changed', 'The crate manifest changed after the round was frozen.');
    }
    if (crate.analysisVersion !== frozen.analysisVersion) {
        issues.push({ code: 'analysis_version_changed', detail: `analysisVersion is "${crate.analysisVersion}" but frozen as "${frozen.analysisVersion}".` });
        return fail('analysis_version_changed', 'The crate analysis version changed after the round was frozen.');
    }
    for (const [index, track] of crate.tracks.entries()) {
        if (track.analysisVersion !== frozen.analysisVersion) {
            issues.push({ code: 'analysis_version_changed', detail: `tracks[${index}] analysisVersion "${track.analysisVersion}" differs from frozen "${frozen.analysisVersion}".` });
        }
    }
    if (issues.length > 0) return fail('analysis_version_changed', 'A track was analysed with a different analysisVersion than this round.', );

    const trackById = new Map(crate.tracks.map((track) => [track.trackId, track]));
    const seenEntries = new Set<string>();
    for (const [index, entry] of frozen.playlist.entries()) {
        if (entry.position !== index) issues.push({ code: 'manifest_mismatch', detail: `Playlist entry ${entry.entryId} has position ${entry.position} at index ${index}.` });
        if (seenEntries.has(entry.entryId)) issues.push({ code: 'manifest_mismatch', detail: `Duplicate playlist entry id ${entry.entryId}.` });
        seenEntries.add(entry.entryId);
        const track = trackById.get(entry.trackId);
        if (!track) {
            issues.push({ code: 'crate_changed', detail: `Track ${entry.trackId} is missing from the crate.` });
            continue;
        }
        const expectedStems = stemShaMap(track);
        const same = canonicalJson({
            display: entry.display,
            sourceSha256: entry.sourceSha256,
            stems: entry.stems,
            cuePoints: entry.cuePoints,
            beatgrid: entry.beatgrid,
            key: entry.key,
            loudnessLufs: entry.loudnessLufs,
            bpm: entry.bpm,
            bpmVerified: entry.bpmVerified,
            durationSec: entry.durationSec,
            phraseBars: entry.phraseBars,
            analysisVersion: entry.analysisVersion,
        }) === canonicalJson({
            display: track.display,
            sourceSha256: track.source.sha256,
            stems: expectedStems,
            cuePoints: entry.cuePoints,
            beatgrid: track.beatgrid,
            key: track.key,
            loudnessLufs: track.loudnessLufs,
            bpm: track.bpm,
            bpmVerified: track.bpmVerified,
            durationSec: track.durationSec,
            phraseBars: track.phraseBars,
            analysisVersion: track.analysisVersion,
        });
        if (!same) issues.push({ code: 'manifest_mismatch', detail: `Playlist entry ${entry.entryId} no longer matches the crate analysis (order-sensitive fields were changed).` });
        const timedRunEligible = track.provenance?.timedRunEligible !== false;
        if (purpose === 'ranked' && (!timedRunEligible || entry.timedRunEligible === false)) {
            issues.push({ code: 'asset_not_timed_run_eligible', detail: `Playlist entry ${entry.entryId} (${track.display.title}) is not eligible for a ranked/timed run.` });
        }
    }
    if (issues.length > 0) {
        const code = issues.some((issue) => issue.code === 'asset_not_timed_run_eligible') ? 'asset_not_timed_run_eligible' : 'manifest_mismatch';
        return fail(code, 'The frozen playlist does not match the crate analysis.', );
    }

    // Asset digests: verify against the frozen asset list (which equals the crate's for used tracks).
    const expectedAssets = new Map(listCrateAssets(crate).map((asset) => [`${asset.trackId}:${asset.kind}`, asset]));
    const assetIssues: CrateAssetIssue[] = [];
    for (const asset of frozen.assets) {
        const expected = expectedAssets.get(`${asset.trackId}:${asset.kind}`);
        if (!expected || expected.file !== asset.file || expected.sha256 !== asset.sha256 || expected.bytes !== asset.bytes) {
            assetIssues.push({ code: 'asset_changed', trackId: asset.trackId, kind: asset.kind, file: asset.file, expectedSha256: expected?.sha256 ?? asset.sha256, expectedBytes: expected?.bytes ?? asset.bytes });
            continue;
        }
        const seen = input.observed[asset.file];
        if (!seen || seen.exists === false) {
            assetIssues.push({ code: 'asset_missing', trackId: asset.trackId, kind: asset.kind, file: asset.file, expectedSha256: asset.sha256, expectedBytes: asset.bytes });
        } else if (seen.sha256 !== asset.sha256 || seen.bytes !== asset.bytes) {
            assetIssues.push({
                code: 'asset_changed', trackId: asset.trackId, kind: asset.kind, file: asset.file,
                expectedSha256: asset.sha256, expectedBytes: asset.bytes, actualSha256: seen.sha256, actualBytes: seen.bytes,
            });
        }
    }
    if (assetIssues.length > 0) {
        const missing = assetIssues.some((issue) => issue.code === 'asset_missing');
        return {
            ok: false,
            code: missing ? 'asset_missing' : 'asset_changed',
            message: missing ? 'A required crate asset is missing; the ranked session is refused.' : 'A crate asset changed after the round was frozen; the ranked session is refused.',
            issues: assetIssues.map((issue) => ({ code: issue.code, detail: `${issue.trackId}:${issue.kind} ${issue.file}` })),
        };
    }

    return {
        ok: true,
        manifestSha256,
        crateManifestSha256,
        roundId: frozen.roundId,
        taskId: frozen.taskId,
        playlist: frozen.playlist,
        assetsChecked: frozen.assets.length,
    };
}

/** Throw a {@link CrateContractError} when the frozen round cannot start. */
export function assertRankedSessionStart(input: {
    frozen: FrozenRoundManifest;
    crate: CrateManifest;
    observed: Readonly<Record<string, ObservedCrateAsset | undefined>>;
    purpose?: 'ranked' | 'rehearsal';
}): Extract<FrozenStartVerification, { ok: true }> {
    const verified = verifyRankedSessionStart(input);
    if (!verified.ok) {
        throw new CrateContractError(verified.code, `${verified.message} ${verified.issues.map((issue) => issue.detail).join(' ')}`.trim(), verified.issues.map((issue) => issue.detail));
    }
    return verified;
}

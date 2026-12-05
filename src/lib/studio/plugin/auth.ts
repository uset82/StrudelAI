import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const CONTROL_SCOPE = 'studio:control';
const defaultOrigin = 'https://strudelai.uset182.chatgpt.site';
export const MCP_PATH = '/api/strudel-plugin/mcp';
export const METADATA_PATH = '/.well-known/oauth-protected-resource' + MCP_PATH;

export function pluginOrigin(env: NodeJS.ProcessEnv): string {
    const url = new URL(env.STRUDEL_PLUGIN_ORIGIN || defaultOrigin);
    if (url.protocol !== 'https:' || url.href !== url.origin + '/') throw new Error('Invalid plugin origin.');
    return url.origin;
}

function httpsConfig(raw: string | undefined): string {
    if (!raw) throw new Error('Missing OAuth configuration.');
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw new Error('Invalid OAuth URL.');
    }
    return raw;
}

export function resourceMetadata(env: NodeJS.ProcessEnv) {
    return {
        resource: pluginOrigin(env) + MCP_PATH,
        authorization_servers: [httpsConfig(env.STRUDEL_PLUGIN_OAUTH_ISSUER)],
        scopes_supported: [CONTROL_SCOPE],
        bearer_methods_supported: ['header'],
        resource_name: 'StrudelAI studio',
    };
}

export class PluginAccessError extends Error {
    constructor(readonly status: 401 | 403 | 503, message: string) { super(message); }
}

let remote: { url: string; key: JWTVerifyGetKey } | undefined;

export async function authenticatePlugin(request: Request, env: NodeJS.ProcessEnv, testKey?: JWTVerifyGetKey) {
    const metadata = resourceMetadata(env);
    const match = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') || '');
    if (!match || match[1].length > 16384) throw new PluginAccessError(401, 'Connect your account to use this studio.');
    let key = testKey;
    if (!key) {
        const url = httpsConfig(env.STRUDEL_PLUGIN_OAUTH_JWKS_URL);
        if (!remote || remote.url !== url) remote = { url, key: createRemoteJWKSet(new URL(url)) };
        key = remote.key;
    }
    let claims;
    try {
        const result = await jwtVerify(match[1], key, {
            issuer: metadata.authorization_servers[0], audience: metadata.resource,
            algorithms: ['RS256', 'PS256', 'ES256', 'EdDSA'], requiredClaims: ['sub', 'exp'],
        });
        claims = result.payload;
    } catch {
        throw new PluginAccessError(401, 'Reconnect your account to use this studio.');
    }
    if (typeof claims.sub !== 'string' || !claims.sub.trim()) throw new PluginAccessError(401, 'User identity is missing.');
    if (typeof claims.scope !== 'string' || !claims.scope.split(' ').includes(CONTROL_SCOPE)) {
        throw new PluginAccessError(403, 'Grant studio control when connecting your account.');
    }
    return principalKey(metadata.authorization_servers[0], claims.sub);
}

/** Keep the identity out of tool responses, storage keys and audit records. */
export function principalKey(authority: string, subject: string): string {
    return createHash('sha256').update(JSON.stringify([authority, subject])).digest('base64url');
}

export function sitePrincipal(request: Request, env: NodeJS.ProcessEnv): string {
    // Enable only behind Sites dispatch, which strips client-supplied identity headers.
    if (env.STRUDEL_PLUGIN_SITES_GATEWAY !== '1' || new URL(request.url).origin !== pluginOrigin(env)) {
        throw new PluginAccessError(503, 'The Site plugin gateway is not configured.');
    }
    const subject = request.headers.get('oai-authenticated-user-id');
    if (!subject) throw new PluginAccessError(401, 'Sign in to the Site to control a studio.');
    return principalKey('sites:' + pluginOrigin(env), subject);
}

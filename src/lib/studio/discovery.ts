import { STUDIO_CAPABILITIES, STUDIO_TOOLS } from './commands';
import { STUDIO_HOSTED_CONTRACT, STUDIO_HOSTED_PATHS, STUDIO_HOSTED_SCHEMAS, STUDIO_HOSTED_SECURITY } from './hosted-openapi';

export const STUDIO_CAPABILITIES_PATH = '/api/studio/capabilities';
export const STUDIO_OPENAPI_PATH = '/api/studio/openapi';
const discoveryVersion = '1.0.0';

const description = 'Public, read-only Studio discovery. The tool catalog describes the local CLI and stdio MCP tools; it does not execute hosted tool calls. The separate hosted pairing API requires an explicitly paired session.';
const access = {
    http: 'discovery_only',
    local: ['cli', 'mcp_stdio'],
    hostedToolCalls: false,
} as const;

export type HostedPairingStatus = 'enabled' | 'disabled';

export function getStudioDiscovery(hostedPairing: HostedPairingStatus = 'disabled') {
    return {
        version: discoveryVersion,
        description,
        access,
        hostedPairing,
        hostedPairingContract: STUDIO_HOSTED_CONTRACT,
        links: { self: STUDIO_CAPABILITIES_PATH, openapi: STUDIO_OPENAPI_PATH },
        capabilities: STUDIO_CAPABILITIES,
        tools: STUDIO_TOOLS,
    };
}

const stringList = { type: 'array', items: { type: 'string' } } as const;
const toolIds = { type: 'string', enum: STUDIO_TOOLS.map(({ id }) => id) } as const;
const surfaces = { type: 'string', enum: STUDIO_CAPABILITIES.map(({ surface }) => surface) } as const;
const coverageCommon = { id: { type: 'string' }, label: { type: 'string' } } as const;

export function getStudioOpenApi() {
    return {
        openapi: '3.1.0',
        info: {
            title: 'Strudel Studio Discovery and Hosted Pairing',
            version: '1.1.0',
            description: `${description} The v1.1 perform extension is additive on the same /api/studio/v1 paths; documentation does not guarantee that a deployment enables pairing or supports perform.`,
        },
        'x-studio-hosted-contract': STUDIO_HOSTED_CONTRACT,
        servers: [{ url: '/' }],
        paths: {
            [STUDIO_CAPABILITIES_PATH]: {
                get: {
                    operationId: 'getStudioCapabilities',
                    summary: 'List studio surfaces and local tool input schemas',
                    responses: {
                        '200': {
                            description: 'Studio discovery catalog. No private session is read.',
                            content: { 'application/json': { schema: { $ref: '#/components/schemas/StudioDiscovery' } } },
                        },
                    },
                },
            },
            [STUDIO_OPENAPI_PATH]: {
                get: {
                    operationId: 'getStudioOpenApi',
                    summary: 'Get this OpenAPI discovery document',
                    responses: {
                        '200': {
                            description: 'OpenAPI document for public discovery and the separate, gated hosted pairing routes.',
                            content: { 'application/json': { schema: { type: 'object' } } },
                        },
                    },
                },
            },
            ...STUDIO_HOSTED_PATHS,
        },
        components: {
            securitySchemes: STUDIO_HOSTED_SECURITY,
            schemas: {
                ...STUDIO_HOSTED_SCHEMAS,
                StudioDiscovery: {
                    type: 'object',
                    required: ['version', 'description', 'access', 'hostedPairing', 'hostedPairingContract', 'links', 'capabilities', 'tools'],
                    properties: {
                        version: { type: 'string', example: discoveryVersion },
                        description: { type: 'string' },
                        access: {
                            type: 'object',
                            required: ['http', 'local', 'hostedToolCalls'],
                            properties: {
                                http: { const: access.http },
                                local: { ...stringList, items: { type: 'string', enum: access.local } },
                                hostedToolCalls: { const: false },
                            },
                        },
                        hostedPairing: {
                            type: 'string', enum: ['enabled', 'disabled'],
                            description: 'Runtime feature flag for the same-origin Studio pairing service. This flag does not enable hosted tool calls on the discovery routes.',
                        },
                        hostedPairingContract: {
                            const: STUDIO_HOSTED_CONTRACT,
                            description: 'Documented contract, independent of the runtime flag, store readiness, negotiated support and session permissions.',
                        },
                        links: {
                            type: 'object',
                            required: ['self', 'openapi'],
                            properties: {
                                self: { type: 'string', format: 'uri-reference', example: STUDIO_CAPABILITIES_PATH },
                                openapi: { type: 'string', format: 'uri-reference', example: STUDIO_OPENAPI_PATH },
                            },
                        },
                        capabilities: { type: 'array', items: { $ref: '#/components/schemas/StudioCapability' } },
                        tools: { type: 'array', items: { $ref: '#/components/schemas/LocalToolDescriptor' } },
                    },
                },
                StudioCapability: {
                    type: 'object',
                    required: ['surface', 'entry', 'tools', 'pending', 'controls'],
                    properties: {
                        surface: surfaces,
                        entry: { type: 'string' },
                        tools: { type: 'array', items: toolIds },
                        pending: stringList,
                        userGesture: stringList,
                        controls: { type: 'array', items: { $ref: '#/components/schemas/StudioControlCoverage' } },
                    },
                },
                StudioControlCoverage: {
                    oneOf: [
                        {
                            type: 'object',
                            required: ['id', 'label', 'status', 'channels'],
                            properties: {
                                ...coverageCommon,
                                status: { const: 'covered' },
                                channels: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['portable_tool', 'local_pairing', 'hosted_pairing'] } },
                                requiredScope: { type: 'string', enum: ['read', 'draft', 'edit', 'perform'] },
                                audioUnlocked: { type: 'boolean' },
                                protocolVersion: { type: 'string', enum: ['1', '1.1', '1.2', '1.3'] },
                            },
                        },
                        {
                            type: 'object',
                            required: ['id', 'label', 'status', 'requirement', 'reason'],
                            properties: {
                                ...coverageCommon,
                                status: { const: 'documented_exception' },
                                requirement: { type: 'string', enum: ['user_gesture', 'microphone', 'provider', 'export'] },
                                reason: { type: 'string', minLength: 1 },
                            },
                        },
                        {
                            type: 'object',
                            required: ['id', 'label', 'status', 'reason'],
                            properties: {
                                ...coverageCommon,
                                status: { const: 'pending' },
                                reason: { type: 'string', minLength: 1 },
                            },
                        },
                    ],
                },
                LocalToolDescriptor: {
                    type: 'object',
                    required: ['id', 'title', 'description', 'surface', 'mutates', 'inputSchema'],
                    properties: {
                        id: toolIds,
                        title: { type: 'string' },
                        description: { type: 'string' },
                        surface: surfaces,
                        mutates: { type: 'boolean', description: 'Whether this local tool can edit a configured local snapshot.' },
                        inputSchema: { type: 'object', description: 'Tool argument schema from the shared registry.' },
                    },
                },
            },
        },
    };
}

export function studioDiscoveryJson(payload: ReturnType<typeof getStudioDiscovery> | ReturnType<typeof getStudioOpenApi>) {
    return Response.json(payload, {
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'hostedPairing' in payload ? 'no-store' : 'public, max-age=300',
            'X-Content-Type-Options': 'nosniff',
        },
    });
}

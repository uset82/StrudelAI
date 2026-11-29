import { STUDIO_CAPABILITIES, STUDIO_TOOLS } from './commands';

export const STUDIO_CAPABILITIES_PATH = '/api/studio/capabilities';
export const STUDIO_OPENAPI_PATH = '/api/studio/openapi';
const discoveryVersion = '1.0.0';

const description = 'Public, read-only Studio discovery. The tool catalog describes the local CLI and stdio MCP tools; it is not a hosted tool or browser control endpoint.';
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
        links: { self: STUDIO_CAPABILITIES_PATH, openapi: STUDIO_OPENAPI_PATH },
        capabilities: STUDIO_CAPABILITIES,
        tools: STUDIO_TOOLS,
    };
}

const stringList = { type: 'array', items: { type: 'string' } } as const;
const toolIds = { type: 'string', enum: STUDIO_TOOLS.map(({ id }) => id) } as const;
const surfaces = { type: 'string', enum: STUDIO_CAPABILITIES.map(({ surface }) => surface) } as const;

export function getStudioOpenApi() {
    return {
        openapi: '3.1.0',
        info: {
            title: 'Strudel Studio Discovery',
            version: discoveryVersion,
            description,
        },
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
                            description: 'OpenAPI document for the public Studio discovery routes.',
                            content: { 'application/json': { schema: { type: 'object' } } },
                        },
                    },
                },
            },
        },
        components: {
            schemas: {
                StudioDiscovery: {
                    type: 'object',
                    required: ['version', 'description', 'access', 'hostedPairing', 'links', 'capabilities', 'tools'],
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
                    required: ['surface', 'entry', 'tools', 'pending'],
                    properties: {
                        surface: surfaces,
                        entry: { type: 'string' },
                        tools: { type: 'array', items: toolIds },
                        pending: stringList,
                        userGesture: stringList,
                    },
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

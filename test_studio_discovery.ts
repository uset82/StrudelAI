import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as capabilityRoute from './src/app/api/studio/capabilities/route';
import * as openApiRoute from './src/app/api/studio/openapi/route';
import { STUDIO_CAPABILITIES, STUDIO_TOOLS } from './src/lib/studio/commands';
import { getStudioDiscovery, getStudioOpenApi, STUDIO_CAPABILITIES_PATH, STUDIO_OPENAPI_PATH } from './src/lib/studio/discovery';

test('capabilities expose the shared tool metadata, not credentials or session data', async () => {
    const response = capabilityRoute.GET();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.has('access-control-allow-credentials'), false);
    assert.equal(response.headers.has('set-cookie'), false);

    const discovery: ReturnType<typeof getStudioDiscovery> = await response.json();
    assert.deepEqual(discovery.tools, STUDIO_TOOLS);
    assert.deepEqual(discovery.capabilities, STUDIO_CAPABILITIES);
    assert.deepEqual(discovery.access, { http: 'discovery_only', local: ['cli', 'mcp_stdio'], hostedToolCalls: false });
    assert.deepEqual(Object.keys(discovery).sort(), ['access', 'capabilities', 'description', 'links', 'tools', 'version']);
    assert.deepEqual(discovery.links, { self: STUDIO_CAPABILITIES_PATH, openapi: STUDIO_OPENAPI_PATH });
    assert.ok(discovery.tools.some(({ id, mutates }) => id === 'code_apply' && mutates), 'The catalog documents local edits without exposing a hosted equivalent.');
    assert.ok(discovery.capabilities.every(({ tools }) => tools.every((id) => discovery.tools.some((tool) => tool.id === id))));
});

test('OpenAPI describes precisely the two discovery GET operations and current tool IDs', async () => {
    const response = openApiRoute.GET();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);

    const spec: ReturnType<typeof getStudioOpenApi> = await response.json();
    assert.equal(spec.openapi, '3.1.0');
    assert.deepEqual(spec.servers, [{ url: '/' }], 'No host is inferred from an incoming header.');
    assert.deepEqual(Object.keys(spec.paths).sort(), [STUDIO_CAPABILITIES_PATH, STUDIO_OPENAPI_PATH]);
    for (const path of Object.values(spec.paths)) assert.deepEqual(Object.keys(path), ['get']);
    assert.deepEqual(spec.components.schemas.LocalToolDescriptor.properties.id.enum, STUDIO_TOOLS.map(({ id }) => id));
    assert.deepEqual(Object.keys(capabilityRoute).sort(), ['GET', 'dynamic']);
    assert.deepEqual(Object.keys(openApiRoute).sort(), ['GET', 'dynamic']);
});

const localPreview = process.env.AETHER_DISCOVERY_TEST_URL;
test('optional local HTTP deployment serves discovery and refuses mutation', { skip: !localPreview }, async () => {
    const base = new URL(localPreview ?? '');
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Run mutation refusal tests on loopback only.');
    for (const path of [STUDIO_CAPABILITIES_PATH, STUDIO_OPENAPI_PATH]) {
        const url = new URL(path, base);
        const get = await fetch(url, { redirect: 'error' });
        assert.equal(get.status, 200);
        assert.deepEqual(await get.json(), path === STUDIO_CAPABILITIES_PATH ? getStudioDiscovery() : getStudioOpenApi());
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            const refused = await fetch(url, { method, redirect: 'error' });
            assert.equal(refused.status, 405);
        }
    }
});

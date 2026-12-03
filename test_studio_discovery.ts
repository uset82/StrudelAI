import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as capabilityRoute from './src/app/api/studio/capabilities/route';
import * as openApiRoute from './src/app/api/studio/openapi/route';
import { STUDIO_CAPABILITIES, STUDIO_TOOLS } from './src/lib/studio/commands';
import type { StudioControlCoverage } from './src/lib/studio/capabilities';
import { getStudioDiscovery, getStudioOpenApi, STUDIO_CAPABILITIES_PATH, STUDIO_OPENAPI_PATH } from './src/lib/studio/discovery';

test('capabilities expose the shared tool metadata, not credentials or session data', async () => {
    const response = capabilityRoute.GET();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.has('access-control-allow-credentials'), false);
    assert.equal(response.headers.has('set-cookie'), false);

    const discovery: ReturnType<typeof getStudioDiscovery> = await response.json();
    assert.deepEqual(discovery.tools, STUDIO_TOOLS);
    assert.deepEqual(discovery.capabilities, STUDIO_CAPABILITIES);
    assert.deepEqual(discovery.access, { http: 'discovery_only', local: ['cli', 'mcp_stdio'], hostedToolCalls: false });
    assert.deepEqual(Object.keys(discovery).sort(), ['access', 'capabilities', 'description', 'hostedPairing', 'hostedPairingContract', 'links', 'tools', 'version']);
    assert.deepEqual(discovery.links, { self: STUDIO_CAPABILITIES_PATH, openapi: STUDIO_OPENAPI_PATH });
    assert.deepEqual(discovery.hostedPairingContract, {
        basePath: '/api/studio/v1',
        versions: ['1', '1.1'],
        extensions: { perform: { since: '1.1', requiredScope: 'perform' } },
    });
    assert.ok(discovery.tools.some(({ id, mutates }) => id === 'code_apply' && mutates), 'The catalog documents local edits without exposing a hosted equivalent.');
    assert.ok(discovery.capabilities.every(({ tools }) => tools.every((id) => discovery.tools.some((tool) => tool.id === id))));
});

test('editor bridge capabilities declare local scopes and the browser audio gesture', () => {
    const controls: readonly StudioControlCoverage[] | undefined = getStudioDiscovery('enabled').capabilities
        .find(({ surface }) => surface === 'code')?.controls;
    assert.ok(controls);
    for (const [id, scope, audioUnlocked] of [
        ['code.editor_state', 'read', undefined],
        ['code.editor_apply', 'edit', undefined],
        ['code.editor_run', 'perform', true],
        ['code.editor_stop', 'perform', undefined],
    ] as const) {
        const control: StudioControlCoverage | undefined = controls.find((entry: StudioControlCoverage) => entry.id === id);
        assert.ok(control?.status === 'covered');
        assert.deepEqual(control.channels, ['local_pairing']);
        assert.equal(control.requiredScope, scope);
        assert.equal(control.audioUnlocked, audioUnlocked);
        assert.equal(control.protocolVersion, '1.3');
    }

    const unlock = controls.find(({ id }) => id === 'code.editor_audio_unlock');
    assert.ok(unlock?.status === 'documented_exception');
    assert.equal(unlock.requirement, 'user_gesture');
    assert.ok(controls.some(({ id, status }) => id === 'code.browser_review' && status === 'documented_exception'));
});

test('hosted pairing is off by default and reports the exact current server flag without changing tool access', async () => {
    const previous = process.env.AETHER_HOSTED_PAIRING;
    try {
        for (const [value, expected] of [[undefined, 'disabled'], ['true', 'disabled'], ['1', 'enabled'], ['0', 'disabled']] as const) {
            if (value === undefined) delete process.env.AETHER_HOSTED_PAIRING;
            else process.env.AETHER_HOSTED_PAIRING = value;
            const response = capabilityRoute.GET();
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.deepEqual(await response.json(), getStudioDiscovery(expected));
        }
        assert.equal(capabilityRoute.dynamic, 'force-dynamic');
    } finally {
        if (previous === undefined) delete process.env.AETHER_HOSTED_PAIRING;
        else process.env.AETHER_HOSTED_PAIRING = previous;
    }
});

test('OpenAPI publishes the discovery GETs and the v1/v1.1 hosted pairing methods only', async () => {
    const response = openApiRoute.GET();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);

    const spec: ReturnType<typeof getStudioOpenApi> = await response.json();
    assert.equal(spec.openapi, '3.1.0');
    assert.deepEqual(spec.servers, [{ url: '/' }], 'No host is inferred from an incoming header.');
    assert.deepEqual(Object.fromEntries(Object.entries(spec.paths).map(([path, item]) => [
        path, Object.keys(item).filter((key) => key !== 'parameters').sort(),
    ])), {
        [STUDIO_CAPABILITIES_PATH]: ['get'],
        [STUDIO_OPENAPI_PATH]: ['get'],
        '/api/studio/v1/pair/start': ['options', 'post'],
        '/api/studio/v1/pair/redeem': ['post'],
        '/api/studio/v1/owner/{id}/sync': ['options', 'post'],
        '/api/studio/v1/owner/{id}/revoke': ['options', 'post'],
        '/api/studio/v1/sessions/{id}/project': ['get'],
        '/api/studio/v1/sessions/{id}/drafts': ['post'],
        '/api/studio/v1/sessions/{id}/requests/{requestId}': ['get'],
        '/api/studio/v1/sessions/{id}/commands': ['post'],
        '/api/studio/v1/sessions/{id}/commands/{requestId}': ['get'],
    });
    assert.deepEqual(spec.components.schemas.LocalToolDescriptor.properties.id.enum, STUDIO_TOOLS.map(({ id }) => id));
    assert.ok(spec.components.schemas.StudioDiscovery.required.includes('hostedPairing'));
    assert.ok(spec.components.schemas.StudioDiscovery.required.includes('hostedPairingContract'));
    assert.deepEqual(spec.components.schemas.StudioDiscovery.properties.hostedPairing.enum, ['enabled', 'disabled']);
    assert.deepEqual(spec['x-studio-hosted-contract'], getStudioDiscovery('disabled').hostedPairingContract);
    assert.deepEqual(Object.keys(capabilityRoute).sort(), ['GET', 'dynamic']);
    assert.deepEqual(Object.keys(openApiRoute).sort(), ['GET', 'dynamic']);
});

test('hosted v1 preserves scopes, roles and draft receipts outside the additive perform extension', () => {
    const { paths, components: { securitySchemes, schemas } } = getStudioOpenApi();
    const start = paths['/api/studio/v1/pair/start'].post;
    const sync = paths['/api/studio/v1/owner/{id}/sync'].post;
    const redeem = paths['/api/studio/v1/pair/redeem'].post;
    assert.deepEqual(start.security, []);
    assert.deepEqual(redeem.security, []);
    assert.deepEqual(sync.security, [{ HostedOwnerBearer: [] }]);
    assert.deepEqual(paths['/api/studio/v1/owner/{id}/revoke'].post.security, [{ HostedOwnerBearer: [] }]);
    assert.deepEqual(paths['/api/studio/v1/sessions/{id}/project'].get.security, [{ HostedClientBearer: [] }]);
    assert.equal(securitySchemes.HostedOwnerBearer.scheme, 'bearer');
    assert.equal(securitySchemes.HostedClientBearer.scheme, 'bearer');
    assert.equal(start.parameters[0].name, 'Origin');
    assert.equal(sync.parameters[0].required, true);
    assert.equal(paths['/api/studio/v1/sessions/{id}/project'].get['x-studio-required-scope'], 'read');
    assert.equal(paths['/api/studio/v1/sessions/{id}/drafts'].post['x-studio-required-scope'], 'draft');
    assert.equal(paths['/api/studio/v1/sessions/{id}/requests/{requestId}'].get['x-studio-required-scope'], 'draft');
    assert.deepEqual(schemas.HostedPairStart.properties.scopes.items.enum, ['read', 'draft']);
    assert.deepEqual(schemas.HostedSnapshot.properties.tracks.required, ['drums', 'bass', 'melody', 'voice', 'fx']);
    assert.deepEqual(Object.keys(schemas.HostedSync.properties), ['snapshot', 'ack']);
    assert.deepEqual(Object.keys(schemas.HostedSynced.properties), ['paired', 'pending']);
    assert.deepEqual(Object.keys(schemas.HostedDraftReceipt.properties), ['requestId', 'status', 'expiresAt', 'reason']);
    assert.deepEqual(schemas.HostedDraftReceipt.properties.status.enum, ['pending', 'staged', 'rejected', 'expired']);
});

test('hosted v1.1 documents exact transport wire shapes and a separate perform scope', () => {
    const { paths, components: { schemas } } = getStudioOpenApi();
    const submit = paths['/api/studio/v1/sessions/{id}/commands'].post;
    const status = paths['/api/studio/v1/sessions/{id}/commands/{requestId}'].get;
    for (const operation of [submit, status]) {
        assert.equal(operation['x-studio-contract-version'], '1.1');
        assert.equal(operation['x-studio-required-scope'], 'perform');
        assert.deepEqual(operation.security, [{ HostedClientBearer: [] }]);
        assert.ok(Object.hasOwn(operation.responses, '403'), 'Missing permission is documented as 403.');
    }
    assert.ok(Object.hasOwn(submit.responses, '409'), 'Conflicting reuse of a request ID returns 409.');
    assert.deepEqual(schemas.HostedPairStartWithPerform.properties.scopes.contains, { const: 'perform' });
    assert.deepEqual(schemas.HostedTransportCommand.properties.type, { const: 'transport' });
    assert.deepEqual(schemas.HostedTransportCommand.properties.action.enum, ['start', 'stop']);
    assert.deepEqual(schemas.HostedCommand.required, ['requestId', 'command']);
    assert.deepEqual(submit.responses['200'].content['application/json'].schema.properties.result,
        { $ref: '#/components/schemas/HostedCommandReceipt' }, 'An identical retry can return a terminal receipt.');
    assert.match(submit.description, /new command returns pending/i);
    assert.equal(schemas.HostedCommandReceipt.properties.reason.maxLength, 120);
    assert.deepEqual(schemas.HostedCommandReceipt.properties.status.enum, ['pending', 'scheduled', 'rejected', 'expired']);
    assert.deepEqual(schemas.HostedCommandDelivery.required, ['requestId', 'command', 'ttlMs']);
    assert.deepEqual(schemas.HostedSyncWithCommandAck.required, ['snapshot', 'commandAck']);
    assert.deepEqual(schemas.HostedSyncedWithPerform.required, ['paired', 'pending', 'command']);
    assert.deepEqual(schemas.HostedCommandAck.properties.status.enum, ['scheduled', 'rejected']);
    assert.deepEqual(schemas.HostedCommandAckResult.properties.accepted, { type: 'boolean' });
});

test('published OpenAPI schema references resolve', () => {
    const spec = getStudioOpenApi();
    function checkReferences(node: unknown) {
        if (typeof node !== 'object' || node === null) return;
        if ('$ref' in node && typeof node.$ref === 'string' && node.$ref.startsWith('#/components/schemas/')) {
            assert.ok(Object.hasOwn(spec.components.schemas, node.$ref.slice('#/components/schemas/'.length)), node.$ref);
        }
        for (const child of Object.values(node)) checkReferences(child);
    }
    checkReferences(spec);
});

const localPreview = process.env.AETHER_DISCOVERY_TEST_URL;
test('optional local HTTP deployment serves discovery and refuses mutation', { skip: !localPreview }, async () => {
    const base = new URL(localPreview ?? '');
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Run mutation refusal tests on loopback only.');
    for (const path of [STUDIO_CAPABILITIES_PATH, STUDIO_OPENAPI_PATH]) {
        const url = new URL(path, base);
        const get = await fetch(url, { redirect: 'error' });
        assert.equal(get.status, 200);
        const body = await get.json();
        if (path === STUDIO_CAPABILITIES_PATH) {
            assert.ok(body.hostedPairing === 'disabled' || body.hostedPairing === 'enabled');
            assert.deepEqual(body, getStudioDiscovery(body.hostedPairing));
            assert.match(get.headers.get('cache-control') ?? '', /\bno-store\b/);
        } else assert.deepEqual(body, getStudioOpenApi());
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            const refused = await fetch(url, { method, redirect: 'error' });
            assert.equal(refused.status, 405);
        }
    }
});

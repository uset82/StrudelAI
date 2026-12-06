import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    evaluateHostedPairingPreflight,
    formatHostedPreflightTable,
    type HostedPreflightCheck,
    type RunHostedPreflightOptions,
} from '../src/lib/studio/hosted/preflight';
import { HOSTED_PAIRING_RATE_KEY_SECRET_ENV, MIN_HOSTED_RATE_KEY_SECRET_LENGTH } from '../src/lib/studio/hosted/nextRoute';
import { HOSTED_PAIRING_DATABASE_URL_ENV, NETLIFY_DATABASE_URL_ENV } from '../src/lib/studio/hosted/postgresMigrate';
import settings from './production-pairing.settings.json';

const sessionKeyName = 'STRUDEL_PLUGIN_SESSION_KEY';

export async function runProductionPairingPreflight(options: RunHostedPreflightOptions = {}): Promise<number> {
    const env = options.env ?? process.env;
    const checks: HostedPreflightCheck[] = [];
    function check(name: string, valid: boolean, success: string, failure: string) {
        checks.push({ name, status: valid ? 'ok' : 'falta', detail: valid ? success : failure });
    }

    for (const { key, value } of settings.set_values) {
        check(key, env[key] === value, 'matches Site settings', 'missing or different from Site settings');
    }

    const databaseUrl = env[HOSTED_PAIRING_DATABASE_URL_ENV]?.trim();
    const sessionKey = env[sessionKeyName]?.trim() ?? '';
    const rateKey = env[HOSTED_PAIRING_RATE_KEY_SECRET_ENV]?.trim() ?? '';
    check(HOSTED_PAIRING_DATABASE_URL_ENV, Boolean(databaseUrl), 'primary binding present', 'missing primary binding');
    check(sessionKeyName, Buffer.byteLength(sessionKey) >= 32, 'minimum length met', 'missing or shorter than 32 bytes');
    check(HOSTED_PAIRING_RATE_KEY_SECRET_ENV, rateKey.length >= MIN_HOSTED_RATE_KEY_SECRET_LENGTH,
        'minimum length met', 'missing or too short for production pairing');
    check('independent_pairing_keys', Boolean(sessionKey && rateKey && sessionKey !== rateKey),
        'keys are distinct', 'configure two independent server secrets');

    const privateNames = [sessionKeyName, HOSTED_PAIRING_RATE_KEY_SECRET_ENV, HOSTED_PAIRING_DATABASE_URL_ENV, NETLIFY_DATABASE_URL_ENV];
    const privateValues = [sessionKey, rateKey, databaseUrl, env[NETLIFY_DATABASE_URL_ENV]?.trim()];
    const publicAlias = Object.entries(env).some(([name, raw]) =>
        name.startsWith('NEXT_PUBLIC_') && Boolean(raw?.trim()) &&
        (privateNames.includes(name.slice('NEXT_PUBLIC_'.length)) || privateValues.includes(raw?.trim())),
    );
    check('client_visible_pairing_secrets', !publicAlias, 'no public alias found', 'remove client-visible secret aliases');

    // Never query a preview database when the production binding is missing.
    const hosted = await evaluateHostedPairingPreflight({
        env: { ...env, [NETLIFY_DATABASE_URL_ENV]: undefined },
        createSql: options.createSql,
    });
    // The shared checks query the schema and validate proxy configuration.
    for (const result of hosted.checks) {
        if (result.name === 'postgres_connection' || result.name === 'postgres_schema_tables') checks.push(result);
        if (result.name === 'proxy_and_env_isolation') {
            check(result.name, result.status === 'ok', 'server settings accepted', 'check proxy and client-visible settings');
        }
    }
    const ok = checks.every(row => row.status === 'ok');
    const output = formatHostedPreflightTable({ ok, checks }, ok ? 'Production pairing preflight passed.' : 'Production pairing preflight failed.');
    (options.writeStdout ?? ((line: string) => process.stdout.write(line)))(output);
    return ok ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    void runProductionPairingPreflight().then(code => { process.exitCode = code; });
}

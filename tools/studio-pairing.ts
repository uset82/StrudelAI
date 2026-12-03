import { parseArgs } from 'node:util';
import { createStudioPairingHttpServer } from '../src/lib/studio/pairing-http';

try {
    const { values } = parseArgs({
        options: {
            port: { type: 'string', default: '43761' },
            origin: { type: 'string', multiple: true },
        },
    });
    const port = Number(values.port);
    if (!/^\d{1,5}$/.test(values.port) || !Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new Error('Use a valid port number.');
    }
    const origins = values.origin ?? ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3163', 'http://127.0.0.1:3163'];
    const server = createStudioPairingHttpServer(origins);
    server.once('error', () => {
        process.stderr.write('Could not bind the Studio pairing broker. Check that the loopback port is free.\n');
        process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
        process.stderr.write(`Local Studio pairing broker: http://127.0.0.1:${port}; browser origins: ${origins.join(', ')}.\n`);
    });
} catch {
    process.stderr.write('Usage: node --import tsx tools/studio-pairing.ts [--port 43761] [--origin http://localhost:3000] [--origin http://127.0.0.1:3163]\n');
    process.exitCode = 2;
}

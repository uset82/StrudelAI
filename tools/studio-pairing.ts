import { parseArgs } from 'node:util';
import { createStudioPairingHttpServer } from '../src/lib/studio/pairing-http';

try {
    const { values } = parseArgs({
        options: {
            port: { type: 'string', default: '43761' },
            origin: { type: 'string', default: 'http://localhost:3000' },
        },
    });
    const port = Number(values.port);
    if (!/^\d{1,5}$/.test(values.port) || !Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new Error('Use a valid port number.');
    }
    const server = createStudioPairingHttpServer(values.origin);
    server.once('error', () => {
        process.stderr.write('Could not bind the Studio pairing broker. Check that the loopback port is free.\n');
        process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
        process.stderr.write(`Local Studio pairing broker: http://127.0.0.1:${port}; browser origin: ${values.origin}.\n`);
    });
} catch {
    process.stderr.write('Usage: node --import tsx tools/studio-pairing.ts [--port 43761] [--origin http://localhost:3000]\n');
    process.exitCode = 2;
}

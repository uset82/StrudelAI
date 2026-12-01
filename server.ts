import { config } from 'dotenv';
config({ path: '.env.local' });
config({ path: '.env' }); // fallback
import { createServer } from 'http';
import { parse } from 'url';
import next from 'next';
import { Server } from 'socket.io';
import { setupSocket } from './src/server/socket';

const dev = process.env.NODE_ENV !== 'production';
const hostname = 'localhost';
// Keep Next.js, socket.io, and the client on the same port to avoid mismatched origins
const port = parseInt(process.env.PORT || '3000', 10);
// Development listens on loopback only, so a dev Studio is never reachable from the network.
// Set AETHER_BIND_HOST (for example 0.0.0.0) to open it on purpose. Production keeps listening
// on every interface unless AETHER_BIND_HOST narrows it.
const bindHost = process.env.AETHER_BIND_HOST?.trim() || (dev ? '127.0.0.1' : undefined);

// Initialize Next.js
const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app.prepare().then(() => {
    const server = createServer(async (req, res) => {
        try {
            const parsedUrl = parse(req.url!, true);
            await handle(req, res, parsedUrl);
        } catch (err) {
            console.error('Error occurred handling', req.url, err);
            res.statusCode = 500;
            res.end('internal server error');
        }
    });

    // Initialize Socket.io with permissive CORS so file:// or iframe hosts can connect
    const io = new Server(server, {
        cors: {
            origin: '*',
        },
    });

    // Setup Socket Logic
    setupSocket(io);

    server.listen({ port, host: bindHost }, () => {
        console.log(`> Ready on http://${bindHost ?? hostname}:${port}${bindHost ? '' : ' (all interfaces)'}`);
    });
});

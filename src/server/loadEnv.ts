// Loads .env files as the very first module of the custom server.
//
// ESM hoists every `import` above ordinary statements, so calling dotenv
// `config()` at the top of server.ts still ran *after* every imported module
// had been evaluated. Modules that read `process.env` at module scope
// (e.g. src/lib/ai/openrouter-config.ts) captured empty values and the API
// silently fell back to local generation. Importing this side-effect module
// first guarantees the environment exists before any other module is loaded.
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve against the repository root instead of the process cwd, so the server
// behaves the same whether it is started from the project root or elsewhere.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

config({ path: resolve(root, '.env.local') });
config({ path: resolve(root, '.env') });

import { createStore } from './store.js';
import { createApp } from './app.js';
import { createRuntime } from './runtime.js';
import { isAbsolute, join } from 'node:path';
function configurationError(code) { const error = new Error(code); error.code = code; throw error; }
const env = process.env;
const runtime = createRuntime(async () => {
 // Report only variable names/codes, never values or connection strings.
 try { if (!env.APP_URL || new URL(env.APP_URL).origin !== env.APP_URL || (env.NODE_ENV === 'production' && !env.APP_URL.startsWith('https://'))) configurationError('CONFIG_APP_URL'); }
 catch { configurationError('CONFIG_APP_URL'); }
 if (!/^[^:]+:[a-f0-9]{128}$/.test(env.PASSWORD_HASH || '')) configurationError('CONFIG_PASSWORD_HASH');
 if (Buffer.from(env.TOKEN_KEY || '', 'base64').length !== 32) configurationError('CONFIG_TOKEN_KEY');
 if (env.NODE_ENV === 'production' && !env.DATABASE_URL && !isAbsolute(env.DATA_DIR || '')) configurationError('CONFIG_STORAGE');
 const store = await createStore({ databaseUrl: env.DATABASE_URL, filename: join(env.DATA_DIR || 'data', 'suga.sqlite') });
 try { return { ...createApp(env, store), close: () => store.close() }; }
 catch (error) { await store.close(); throw error; }
});
const port = Number(env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
const server = runtime.app.listen(port, '0.0.0.0', () => {
 console.log(`HTTP listening on 0.0.0.0:${port}; health=/healthz readiness=/readyz`);
 void runtime.initialize();
});
let busy = false;
const seconds = Math.max(30, Number(env.WORKER_INTERVAL_SECONDS) || 60);
const timer = setInterval(async () => {
 if (busy || env.WORKER_ENABLED === 'false') return;
 busy = true;
 try { await runtime.tick(); } catch { console.error('Queue sweep failed; pending jobs retained.'); } finally { busy = false; }
}, seconds * 1000);
async function shutdown() {
 clearInterval(timer);
 server.close(async () => { await runtime.close(); process.exit(0); });
 setTimeout(() => process.exit(0), 15000).unref();
}
process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);

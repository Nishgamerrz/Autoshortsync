import { createStore } from './store.js';
import { createApp } from './app.js';
import { isAbsolute, join } from 'node:path';
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL && !isAbsolute(process.env.DATA_DIR || '')) throw new Error('Production requires DATA_DIR pointing to a mounted persistent volume, or DATABASE_URL');
const store = await createStore({ databaseUrl: process.env.DATABASE_URL, filename: join(process.env.DATA_DIR || 'data', 'suga.sqlite') });
const { app, tick } = createApp(process.env, store);
const server = app.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('Suga dashboard listening'));
let busy = false;
const timer = setInterval(async () => {
 if (busy) return; busy = true;
 try { await tick(); } catch { console.error('Queue sweep failed; pending jobs are retained.'); } finally { busy = false; }
}, 30000);
process.on('SIGTERM', () => { clearInterval(timer); server.close(async () => { await store.close(); process.exit(0); }); });

import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import express from 'express';
import { createRuntime, safeCode } from '../src/runtime.js';
test('failed initialization stays alive, fails closed, and never leaks secrets', async t => {
 const logs = [];
 const runtime = createRuntime(async () => { throw Object.assign(new Error('postgres://user:secret@private-host/db'), { code: 'EACCES' }); }, { logger: { log() {}, error: m => logs.push(m) } });
 t.after(() => runtime.close());
 await runtime.initialize();
 assert.equal((await request(runtime.app).get('/healthz')).status, 200);
 assert.equal((await request(runtime.app).get('/readyz')).status, 503);
 const root = await request(runtime.app).get('/'); assert.equal(root.status, 503);
 assert.ok(!root.text.includes('secret')); assert.ok(!logs.join().includes('private-host')); assert.match(logs[0], /EACCES/);
 assert.equal((await request(runtime.app).post('/api/login').send({ password: 'anything' })).status, 503);
});
test('runtime can recover without restarting and forwards the ready application', async t => {
 let attempts = 0, ticks = 0, closes = 0;
 const app = express(); app.get('/', (req, res) => res.send('ready workspace'));
 const runtime = createRuntime(async () => {
   if (!attempts++) throw new Error('not ready yet');
   return { app, tick: async () => { ticks++; }, close: async () => { closes++; } };
 }, { logger: { log() {}, error() {} } });
 t.after(() => runtime.close());
 await runtime.initialize(); await runtime.tick(); assert.equal(ticks, 0);
 await runtime.initialize();
 assert.equal((await request(runtime.app).get('/readyz')).status, 200);
 assert.equal((await request(runtime.app).get('/')).text, 'ready workspace');
 await runtime.tick(); assert.equal(ticks, 1);
 assert.equal(safeCode({ code: 'PASSWORD_WITH_A_SECRET' }), 'SETUP_OR_STORAGE');
});

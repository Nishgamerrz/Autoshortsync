import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { hashPassword, vault, validMedia, digest } from '../src/security.js';
import { authUrl, exchange } from '../src/providers.js';
const password = 'test-password-not-real';
const base = { APP_URL: 'http://localhost:3000', TOKEN_KEY: randomBytes(32).toString('base64'), MEDIA_HOSTS: 'media.example.com' };
async function fixture(t, extra = {}) {
 const store = await createStore({ filename: ':memory:' }); t.after(() => store.close());
 const dir = await mkdtemp(join(tmpdir(), 'suga-test-')); t.after(() => rm(dir, { recursive: true, force: true }));
 const env = { ...base, DATA_DIR: dir, PASSWORD_HASH: await hashPassword(password), ...extra };
 let clock = 1000000;
 const app = createApp(env, store, { now: () => clock, send: async () => ({ status: 'done', remoteId: 'test-remote' }) }).app;
 const agent = request.agent(app);
 const post = path => agent.post(path).set('Origin', base.APP_URL);
 const login = () => post('/api/login').send({ password });
 return { app, store, env, agent, post, login, advance: ms => clock += ms };
}
test('private endpoints require a session and writes enforce exact Origin', async t => {
 const { agent, post } = await fixture(t);
 assert.equal((await agent.get('/api/dashboard')).status, 401);
 assert.equal((await agent.post('/api/login').send({ password })).status, 403);
 assert.equal((await agent.post('/api/login').set('Origin', 'https://evil.example').send({ password })).status, 403);
 assert.equal((await post('/api/login').send({ password: 2 })).status, 400);
});
test('five wrong attempts lock correct and incorrect passwords for five minutes', async t => {
 const { post, login, advance } = await fixture(t);
 for (let i = 0; i < 4; i++) assert.equal((await post('/api/login').send({ password: 'bad' })).status, 401);
 const fifth = await post('/api/login').send({ password: 'bad' });
 assert.equal(fifth.status, 429); assert.equal(fifth.headers['retry-after'], '300');
 assert.equal((await login()).status, 429);
 advance(299999); assert.equal((await login()).status, 429);
 advance(1); assert.equal((await login()).status, 200);
});
test('parallel attempts cannot bypass the global lock with fake IP headers', async t => {
 const { app, login } = await fixture(t);
 const responses = await Promise.all(Array.from({ length: 7 }, (_, i) => request(app).post('/api/login').set('Origin', base.APP_URL).set('X-Forwarded-For', `1.2.3.${i}`).send({ password: 'wrong' })));
 assert.equal(responses.filter(r => r.status === 401).length, 4);
 assert.equal(responses.filter(r => r.status === 429).length, 3);
 assert.equal((await login()).status, 429);
});
test('sessions expire, logout invalidates server session, cookie is HttpOnly', async t => {
 const { login, agent, post, advance, app } = await fixture(t);
 const response = await login(), cookie = response.headers['set-cookie'][0].split(';')[0];
 assert.match(response.headers['set-cookie'][0], /HttpOnly/); assert.match(response.headers['set-cookie'][0], /SameSite=Lax/);
 assert.equal((await agent.get('/api/dashboard')).status, 200);
 await post('/api/logout');
 assert.equal((await request(app).get('/api/dashboard').set('Cookie', cookie)).status, 401);
 await login(); advance(8 * 3600000 + 1);
 assert.equal((await agent.get('/api/dashboard')).status, 401);
});
test('OAuth state is bound to session and bad callbacks do not overwrite accounts', async t => {
 const { login, post, agent, store } = await fixture(t, { YOUTUBE_CLIENT_ID: 'test-client', YOUTUBE_CLIENT_SECRET: 'test-secret' });
 await login();
 const response = await post('/api/accounts/youtube/connect');
 const url = new URL(response.body.url);
 assert.equal(url.hostname, 'accounts.google.com'); assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
 assert.equal((await agent.get('/oauth/youtube/callback?state=wrong&code=bad')).status, 400);
 assert.deepEqual(await store.mutate(s => s.accounts), {});
 assert.equal((await post('/api/accounts/instagram/connect')).status, 409);
});
test('queue preserves exact captions, validates media and requires consent', async t => {
 const { login, post, agent, store, env } = await fixture(t);
 await login();
 await store.mutate(s => { s.accounts.youtube = { token: vault(env.TOKEN_KEY).encrypt({ access_token: 'secret-token', expires_at: Date.now() + 1000000 }) }; });
 const payload = { title: 'My short', description: 'Same story', hashtags: '#shorts #hello', videoUrl: 'https://media.example.com/video.mp4', platforms: ['youtube'], consent: true };
 assert.equal((await post('/api/jobs').send({ ...payload, consent: false })).status, 400);
 assert.equal((await post('/api/jobs').send({ ...payload, videoUrl: 'http://127.0.0.1/private' })).status, 400);
 assert.equal((await post('/api/jobs').send({ ...payload, description: 'a'.repeat(501) })).status, 400);
 const job = await post('/api/jobs').send(payload);
 assert.equal(job.status, 201); assert.equal(job.body.caption, 'My short\n\nSame story\n\n#shorts #hello');
 const dashboard = await agent.get('/api/dashboard'); assert.ok(!JSON.stringify(dashboard.body).includes('secret-token'));
 const run = await post(`/api/jobs/${job.body.id}/run`); assert.equal(run.status, 200);
 assert.equal((await agent.get('/api/dashboard')).body.jobs[0].destinations.youtube.status, 'done');
 assert.equal((await agent.delete(`/api/jobs/${job.body.id}`).set('Origin', base.APP_URL)).status, 200);
});
test('AES-GCM rejects tampering and media rejects lookalike origins', () => {
 const v = vault(base.TOKEN_KEY), encrypted = v.encrypt({ secret: 'private' });
 assert.deepEqual(v.decrypt(encrypted), { secret: 'private' });
 const bytes = Buffer.from(encrypted, 'base64'); bytes[30] ^= 1;
 assert.throws(() => v.decrypt(bytes.toString('base64')));
 for (const u of ['https://media.example.com.evil.test/a', 'https://media.example.com@evil.test/a', 'http://media.example.com/a', 'https://media.example.com:444/a']) assert.equal(validMedia(u, ['media.example.com']), false);
 assert.equal(validMedia('https://media.example.com/a', ['media.example.com']), true);
});
test('secure production cookies and configuration fail closed', async t => {
 const { store, env } = await fixture(t);
 assert.throws(() => createApp({ ...env, NODE_ENV: 'production' }, store));
 assert.throws(() => createApp({ ...env, TOKEN_KEY: '' }, store));
 const { app } = createApp({ ...env, APP_URL: 'https://suga.example', NODE_ENV: 'production' }, store);
 const response = await request(app).post('/api/login').set('Origin', 'https://suga.example').send({ password });
 assert.match(response.headers['set-cookie'][0], /__Host-suga=/); assert.match(response.headers['set-cookie'][0], /; Secure/);
});

test('local uploads need login, reject non-MP4 content, expire, and feed the queue', async t => {
 const { agent, post, login, app, store, env, advance } = await fixture(t);
 const mp4 = Buffer.concat([Buffer.from([0,0,0,24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);
 assert.equal((await post('/api/media').attach('video', mp4, { filename: 'short.mp4', contentType: 'video/mp4' })).status, 401);
 await login();
 assert.equal((await post('/api/media').attach('video', Buffer.from('<script>bad</script>'), { filename: 'bad.mp4', contentType: 'video/mp4' })).status, 400);
 const uploaded = await post('/api/media').attach('video', mp4, { filename: 'short.mp4', contentType: 'video/mp4' });
 assert.equal(uploaded.status, 201);
 const path = new URL(uploaded.body.url).pathname;
 const fetched = await request(app).get(path); assert.equal(fetched.status, 200); assert.match(fetched.headers['content-type'], /video\/mp4/);
 assert.match(fetched.headers['content-disposition'], /attachment/);
 await store.mutate(s => { s.accounts.youtube = { token: vault(env.TOKEN_KEY).encrypt({ access_token: 'secret', expires_at: Date.now() + 1000000 }) }; });
 const job = await post('/api/jobs').send({ title: 'Upload', description: '', hashtags: '', platforms: ['youtube'], consent: true, videoUrl: uploaded.body.url });
 assert.equal(job.status, 201);
 assert.equal((await agent.delete(path.replace('/media/', '/api/media/')).set('Origin', base.APP_URL)).status, 409);
 advance(7 * 86400000 + 1); assert.equal((await request(app).get(path)).status, 404);
});

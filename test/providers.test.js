import test from 'node:test';
import assert from 'node:assert/strict';
import { publish } from '../src/publish.js';
import { request, authUrl } from '../src/providers.js';
const token = { access_token: 'fake-token', account_id: '123' };
const job = { videoUrl: 'https://media.example.com/short.mp4', title: 'A story', caption: 'A story\n\n#shorts' };
const response = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
test('TikTok accepts its success envelope and requests private-only publishing', async t => {
 const calls = [];
 t.mock.method(globalThis, 'fetch', async (url, options) => {
   calls.push({ url, body: JSON.parse(options.body) });
   if (url.includes('creator_info')) return response({ data: { privacy_level_options: ['SELF_ONLY'] }, error: { code: 'ok' } });
   if (url.includes('/init/')) return response({ data: { publish_id: 'tt-1' }, error: { code: 'ok' } });
   return response({ data: { status: 'PUBLISH_COMPLETE' }, error: { code: 'ok' } });
 });
 const first = await publish('tiktok', token, job, { status: 'queued' });
 assert.equal(first.status, 'processing');
 assert.equal(calls[1].body.post_info.privacy_level, 'SELF_ONLY');
 assert.equal(calls[1].body.post_info.title, job.caption);
 assert.equal((await publish('tiktok', token, job, first)).status, 'done');
});
test('Instagram and Threads wait for containers then publish the same caption', async t => {
 for (const id of ['instagram', 'threads']) {
   let ready = false; const calls = [];
   const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
     calls.push({ url, options });
     if (options.method === 'POST') return response({ id: url.includes('_publish') ? 'published' : 'container' });
     return response({ [id === 'instagram' ? 'status_code' : 'status']: ready ? 'FINISHED' : 'IN_PROGRESS' });
   });
   const first = await publish(id, token, job, { status: 'queued' });
   assert.equal(new URLSearchParams(calls[0].options.body).get(id === 'instagram' ? 'caption' : 'text'), job.caption);
   assert.equal((await publish(id, token, job, first)).status, 'processing');
   ready = true; const result = await publish(id, token, job, first);
   assert.equal(result.status, 'done'); assert.equal(result.remoteId, 'published');
   mock.mock.restore();
 }
});
test('YouTube streams private uploads and refuses redirects', async t => {
 const video = Buffer.from('fake-video'); let phase = 0;
 t.mock.method(globalThis, 'fetch', async (url, options) => {
   phase++;
   if (phase === 1) { assert.equal(options.redirect, 'error'); return new Response(video, { headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(video.length) } }); }
   if (phase === 2) { assert.equal(JSON.parse(options.body).status.privacyStatus, 'private'); return new Response('', { headers: { location: 'https://www.googleapis.com/upload/result' } }); }
   assert.equal(options.duplex, 'half'); let received = Buffer.alloc(0);
   for await (const chunk of options.body) received = Buffer.concat([received, chunk]);
   assert.deepEqual(received, video); return response({ id: 'yt-1' });
 });
 assert.deepEqual(await publish('youtube', token, job, {}), { status: 'done', remoteId: 'yt-1' });
});
test('API errors are sanitized; OAuth URLs use official endpoints and configured redirect', async t => {
 t.mock.method(globalThis, 'fetch', async () => response({ error: { code: 'access_denied', message: 'sensitive-details' } }));
 await assert.rejects(() => request('https://example.com'), e => !e.message.includes('sensitive-details'));
 const url = new URL(authUrl({ APP_URL: 'https://example.suga.run', TIKTOK_CLIENT_ID: 'key' }, 'tiktok', 'state', 'verifier'));
 assert.equal(url.hostname, 'www.tiktok.com'); assert.equal(url.searchParams.get('client_key'), 'key');
 assert.equal(url.searchParams.get('redirect_uri'), 'https://example.suga.run/oauth/tiktok/callback');
});

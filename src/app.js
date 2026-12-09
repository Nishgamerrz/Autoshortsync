import express from 'express';
import helmet from 'helmet';
import { random, digest, verifyPassword, vault, validMedia } from './security.js';
import { providers, credentials, authUrl, exchange, accessToken } from './providers.js';
import { publish } from './publish.js';
import { mediaRoutes } from './media.js';
export function createApp(env, store, { now = Date.now, send = publish } = {}) {
 if (!env.APP_URL || (env.NODE_ENV === 'production' && !env.APP_URL.startsWith('https://'))) throw new Error('Set APP_URL (HTTPS in production)');
 if (!env.PASSWORD_HASH || !/^[^:]+:[a-f0-9]{128}$/.test(env.PASSWORD_HASH)) throw new Error('Set a valid PASSWORD_HASH');
 const encryption = vault(env.TOKEN_KEY), app = express();
 const origin = new URL(env.APP_URL).origin, secure = origin.startsWith('https:');
 const cookieName = secure ? '__Host-suga' : 'suga';
 const hosts = (env.MEDIA_HOSTS || '').split(',').map(x => x.trim()).filter(Boolean);
 if (env.APP_URL !== origin) throw new Error('APP_URL must be an exact origin without a trailing slash');
 app.disable('x-powered-by');
 app.use(helmet({
   frameguard: env.PREVIEW_EMBED === 'true' ? false : { action: 'deny' },
   contentSecurityPolicy: { directives: {
     styleSrc: ["'self'"], fontSrc: ["'self'"], connectSrc: ["'self'"],
     frameAncestors: env.PREVIEW_EMBED === 'true' ? ["'self'", 'https://arena.ai', 'https://*.arena.ai', 'https://*.e2b.app'] : ["'none'"],
     ...(!secure ? { upgradeInsecureRequests: null } : {})
   } }
 }));
 app.use(express.json({ limit: '16kb' }));
 app.use((req, res, next) => {
   res.set('Cache-Control', 'no-store');
   if (['POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method) && req.get('origin') !== origin) return res.status(403).json({ error: 'Invalid request origin' });
   next();
 });
 const setCookie = (res, value, age) => res.cookie(cookieName, value, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: age });
 app.use(async (req, res, next) => {
   const raw = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
   if (raw && raw.length < 200) {
     req.sessionKey = digest(raw);
     req.session = await store.mutate(s => {
       for (const [key, session] of Object.entries(s.sessions)) if (session.expires < now()) delete s.sessions[key];
       return s.sessions[req.sessionKey];
     });
   }
   next();
 });
 const auth = (req, res, next) => req.session ? next() : res.status(401).json({ error: 'Please sign in' });
 const media = mediaRoutes(app, auth, env, store, now);
 app.get('/healthz', (req, res) => res.json({ ok: true }));
 app.get('/api/session', (req, res) => res.json({ authenticated: !!req.session }));
 let loginRequests = 0;
 app.post('/api/login', (req, res, next) => {
   if (loginRequests >= 8) return res.set('Retry-After', '5').status(429).json({ error: 'Login is busy. Try again shortly.', retryAfter: 5 });
   loginRequests++;
   res.once('finish', () => { loginRequests--; });
   next();
 }, async (req, res) => {
   const password = req.body?.password;
   if (typeof password !== 'string' || password.length > 256) return res.status(400).json({ error: 'Invalid password' });
   const result = await store.mutate(async s => {
     if (s.lockedUntil > now()) return { wait: Math.ceil((s.lockedUntil - now()) / 1000) };
     if (s.lockedUntil) { s.lockedUntil = 0; s.failures = 0; }
     if (!await verifyPassword(password, env.PASSWORD_HASH)) {
       s.failures++;
       if (s.failures >= 5) { s.lockedUntil = now() + 300000; return { wait: 300 }; }
       return { error: 'Incorrect password' };
     }
     s.failures = 0;
     const raw = random();
     s.sessions[digest(raw)] = { expires: now() + 8 * 3600000 };
     // Bound state growth. Signing in never extends an existing session.
     const keys = Object.keys(s.sessions); for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete s.sessions[k];
     return { raw };
   });
   if (result.wait) return res.set('Retry-After', String(result.wait)).status(429).json({ error: 'Too many attempts. Please wait.', retryAfter: result.wait });
   if (result.error) return res.status(401).json(result);
   setCookie(res, result.raw, 8 * 3600000); res.json({ ok: true });
 });
 app.post('/api/logout', auth, async (req, res) => { await store.mutate(s => { delete s.sessions[req.sessionKey]; }); setCookie(res, '', 0); res.json({ ok: true }); });
 app.get('/api/dashboard', auth, async (req, res) => res.json(await store.mutate(s => ({
   accounts: Object.entries(providers).map(([id, p]) => ({ id, name: p.name, configured: !!(credentials(env, id).clientId && credentials(env, id).clientSecret), connected: !!s.accounts[id], connectedAt: s.accounts[id]?.connectedAt })),
   jobs: s.jobs, mediaHosts: hosts
 }))));
 app.post('/api/accounts/:id/connect', auth, async (req, res) => {
   const id = req.params.id;
   if (!Object.hasOwn(providers, id)) return res.sendStatus(404);
   const c = credentials(env, id);
   if (!c.clientId || !c.clientSecret) return res.status(409).json({ error: 'Platform app credentials must be configured by the site owner first.' });
   const state = random(), verifier = random();
   await store.mutate(s => { s.sessions[req.sessionKey].oauth = { id, state, verifier, expires: now() + 600000 }; });
   res.json({ url: authUrl(env, id, state, verifier) });
 });
 app.get('/oauth/:id/callback', auth, async (req, res) => {
   const flow = await store.mutate(s => {
     const session = s.sessions[req.sessionKey], flow = session?.oauth;
     if (!flow || flow.id !== req.params.id || typeof req.query.state !== 'string' || flow.state !== req.query.state || flow.expires < now()) return null;
     delete session.oauth; return flow;
   });
   if (!flow || typeof req.query.code !== 'string' || req.query.code.length > 4096) return res.status(400).send('Authorization denied, expired, or invalid. Return to the dashboard and reconnect.');
   try {
     const token = await exchange(env, flow.id, req.query.code, flow.verifier);
     await store.mutate(s => { s.accounts[flow.id] = { token: encryption.encrypt(token), connectedAt: now() }; });
     res.redirect('/?connected=1');
   } catch { res.redirect('/?connection=failed'); }
 });
 app.delete('/api/accounts/:id', auth, async (req, res) => {
   await store.mutate(s => { delete s.accounts[req.params.id]; }); res.json({ ok: true });
 });
 app.post('/api/jobs', auth, async (req, res) => {
   const { title, description, hashtags, videoUrl, platforms, consent } = req.body || {};
   if (![title, description, hashtags, videoUrl].every(x => typeof x === 'string') || !title.trim() || title.length > 100 || !Array.isArray(platforms) || !platforms.length || platforms.some(id => typeof id !== 'string' || !Object.hasOwn(providers, id)) || new Set(platforms).size !== platforms.length || consent !== true) return res.status(400).json({ error: 'Complete the fields, choose destinations, and confirm permission to publish.' });
   const caption = [title.trim(), description.trim(), hashtags.trim()].filter(Boolean).join('\n\n');
   const ownMediaId = videoUrl.startsWith(`${origin}/media/`) ? videoUrl.slice(`${origin}/media/`.length) : null;
   const ownMedia = ownMediaId && /^[A-Za-z0-9_-]{43}$/.test(ownMediaId) && await store.mutate(s => s.media?.[ownMediaId]?.expires > now());
   if (caption.length > 500 || (!ownMedia && !validMedia(videoUrl, hosts))) return res.status(400).json({ error: 'Use an allowlisted HTTPS video URL and a combined caption of at most 500 characters.' });
   const result = await store.mutate(s => {
     if (platforms.some(id => !s.accounts[id])) return { error: 'Connect every selected account first' };
     if (s.jobs.length >= 100) return { error: 'Queue limit reached (100). Remove completed jobs first.' };
     const job = { id: random(), title: title.trim(), caption, videoUrl, createdAt: now(), destinations: Object.fromEntries(platforms.map(id => [id, { status: 'queued' }])) };
     s.jobs.unshift(job); return job;
   });
   res.status(result.error ? 409 : 201).json(result);
 });
 // Claim before external I/O; do not automatically retry an ambiguous external side effect.
 let deliveryBusy = false;
 async function runJob(id) {
   if (deliveryBusy) return false;
   deliveryBusy = true;
   try { await deliverJob(id); return true; } finally { deliveryBusy = false; }
 }
 async function deliverJob(id) {
   for (const platform of Object.keys(providers)) {
     const claim = await store.mutate(s => {
       const job = s.jobs.find(j => j.id === id), progress = job?.destinations[platform];
       if (!progress || !['queued', 'processing'].includes(progress.status)) return null;
       const account = s.accounts[platform];
       if (!account) { progress.status = 'error'; progress.error = 'Account disconnected'; return null; }
       const previous = { ...progress }; progress.status = 'sending'; progress.startedAt = now();
       return { job: structuredClone(job), progress: previous, token: account.token };
     });
     if (!claim) continue;
     let result;
     try {
       const token = await accessToken(env, platform, encryption.decrypt(claim.token));
       await store.mutate(s => { if (s.accounts[platform]?.token === claim.token) s.accounts[platform].token = encryption.encrypt(token); });
       result = await send(platform, token, claim.job, claim.progress);
     } catch (e) { result = { ...claim.progress, status: 'error', error: e.message.startsWith('Authorization expired') ? e.message : 'Delivery uncertain or rejected. Check the platform before creating another job to avoid duplicates.' }; }
     await store.mutate(s => { const job = s.jobs.find(j => j.id === id); if (job) job.destinations[platform] = result; });
   }
 }
 app.post('/api/jobs/:id/run', auth, async (req, res) => { const ran = await runJob(req.params.id); res.status(ran ? 200 : 409).json(ran ? { ok: true } : { error: 'Another delivery is running. Please wait.' }); });
 app.delete('/api/jobs/:id', auth, async (req, res) => {
   const removed = await store.mutate(s => {
     const job = s.jobs.find(j => j.id === req.params.id);
     if (job && Object.values(job.destinations).some(p => ['sending', 'processing', 'queued'].includes(p.status))) return false;
     s.jobs = s.jobs.filter(j => j.id !== req.params.id); return true;
   });
   res.status(removed ? 200 : 409).json(removed ? { ok: true } : { error: 'Only finished or failed jobs can be removed.' });
 });
 app.use(express.static('public', { etag: false }));
 app.use((err, req, res, next) => { res.status([400, 413].includes(err.status) ? err.status : 500).json({ error: 'Request failed. Please try again.' }); });
 return { app, async tick() {
   await media.cleanup();
   const ids = await store.mutate(s => s.jobs.filter(j => Object.values(j.destinations).some(p => ['queued', 'processing'].includes(p.status))).map(j => j.id));
   for (const id of ids) await runJob(id);
 } };
}

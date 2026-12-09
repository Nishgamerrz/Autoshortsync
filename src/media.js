import multer from 'multer';
import { mkdir, readdir, stat, open, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { random } from './security.js';
const week = 7 * 86400000, maxFile = 100 * 1024 * 1024;
export function mediaRoutes(app, auth, env, store, now) {
 const directory = resolve(env.DATA_DIR || 'data', 'media');
 let uploading = false;
 const upload = multer({
   storage: multer.diskStorage({ destination: directory, filename: (req, file, done) => done(null, `${random()}.mp4`) }),
   limits: { fileSize: maxFile, files: 1, fields: 0, parts: 1 },
   fileFilter: (req, file, done) => done(null, file.mimetype === 'video/mp4')
 }).single('video');
 async function cleanup() {
   await mkdir(directory, { recursive: true, mode: 0o700 });
   // Delete expired/orphaned files as well as stale metadata; never store original filenames.
   for (const name of await readdir(directory)) {
     if (!/^[A-Za-z0-9_-]{43}\.mp4$/.test(name)) continue;
     const path = join(directory, name), info = await stat(path);
     if (info.mtimeMs < now() - week) {
       await unlink(path);
       await store.mutate(s => { if (s.media) delete s.media[name.slice(0, -4)]; });
     }
   }
 }
 app.post('/api/media', auth, async (req, res, next) => {
   if (uploading) return res.status(429).json({ error: 'Another upload is active. Please wait.' });
   uploading = true;
   try {
     await cleanup();
     const files = await readdir(directory);
     let used = 0; for (const name of files) used += (await stat(join(directory, name))).size;
     if (used + maxFile > 500 * 1024 * 1024) { uploading = false; return res.status(409).json({ error: 'Media storage is full. Remove old uploads or wait for seven-day cleanup.' }); }
     upload(req, res, async err => {
       try {
         if (err) { if (req.file) await unlink(req.file.path).catch(() => {}); return res.status(400).json({ error: 'Upload rejected. Use a single MP4 video, at most 100 MB.' }); }
         if (!req.file) return res.status(400).json({ error: 'Select an MP4 video' });
         const handle = await open(req.file.path, 'r');
         const header = Buffer.alloc(12); try { await handle.read(header, 0, 12, 0); } finally { await handle.close(); }
         if (header.subarray(4, 8).toString() !== 'ftyp') { await unlink(req.file.path); return res.status(400).json({ error: 'File is not an MP4 container' }); }
         const id = req.file.filename.slice(0, -4), expires = now() + week;
         await store.mutate(s => { s.media ||= {}; s.media[id] = { expires, size: req.file.size }; });
         res.status(201).json({ url: `${env.APP_URL}/media/${id}`, expires });
       } catch (e) { if (req.file) await unlink(req.file.path).catch(() => {}); next(e); } finally { uploading = false; }
     });
   } catch (e) { uploading = false; next(e); }
 });
 app.get('/media/:id', async (req, res) => {
   const id = req.params.id;
   if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return res.sendStatus(404);
   const media = await store.mutate(s => s.media?.[id]);
   if (!media || media.expires <= now()) return res.sendStatus(404);
   // Unlisted, random bearer URL for platform fetches; never cache beyond the expiry.
   res.set({ 'Content-Type': 'video/mp4', 'Content-Disposition': 'attachment; filename="short.mp4"', 'Referrer-Policy': 'no-referrer' });
   res.sendFile(join(directory, `${id}.mp4`), err => { if (err && !res.headersSent) res.sendStatus(404); });
 });
 app.delete('/api/media/:id', auth, async (req, res) => {
   const id = req.params.id;
   if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return res.sendStatus(404);
   const allowed = await store.mutate(s => {
     if (s.jobs.some(j => j.videoUrl === `${env.APP_URL}/media/${id}` && Object.values(j.destinations).some(p => ['queued', 'sending', 'processing'].includes(p.status)))) return false;
     if (s.media) delete s.media[id]; return true;
   });
   if (!allowed) return res.status(409).json({ error: 'This upload is still needed by a pending job' });
   await unlink(join(directory, `${id}.mp4`)).catch(() => {}); res.json({ ok: true });
 });
 return { cleanup };
}

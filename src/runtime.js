import express from 'express';
// Bind before opening storage: a failed configuration must never be a connection-refused crash loop.
export function createRuntime(load, { retryMs = 30000, logger = console } = {}) {
 const app = express();
 let service, stopped = false, timer, initializing = false;
 app.disable('x-powered-by');
 app.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); next(); });
 app.get('/healthz', (req, res) => res.json({ alive: true }));
 app.get('/readyz', (req, res) => res.status(service ? 200 : 503).json({ ready: !!service }));
 app.use((req, res, next) => {
   if (service) return service.app(req, res, next);
   res.set('Retry-After', '30').status(503).type('text/plain').send('AutoShortSync is starting or needs configuration. The process is running, but the private workspace is not ready. Check Suga runtime logs and README troubleshooting. No accounts or passwords are accessible.');
 });
 async function initialize() {
   if (initializing || stopped || service) return;
   initializing = true;
   try {
     const result = await load();
     if (stopped) await result.close();
     else { service = result; logger.log('Workspace ready.'); }
   } catch (error) {
     // Never log arbitrary exception messages: database URLs/provider errors can contain secrets.
     logger.error(`Workspace initialization failed (${safeCode(error)}). Check required environment variables and volume permissions. Retrying in ${retryMs / 1000}s.`);
     if (!stopped) { timer = setTimeout(initialize, retryMs); timer.unref(); }
   } finally { initializing = false; }
 }
 return { app, initialize, async tick() { if (service && !stopped) await service.tick(); }, async close() { stopped = true; clearTimeout(timer); if (service) await service.close(); } };
}
export function safeCode(error) {
 return ['EACCES', 'EPERM', 'ENOENT', 'ENOSPC', 'ECONNREFUSED', 'ETIMEDOUT', 'CONFIG_APP_URL', 'CONFIG_PASSWORD_HASH', 'CONFIG_TOKEN_KEY', 'CONFIG_STORAGE'].includes(error.code) ? error.code : 'SETUP_OR_STORAGE';
}

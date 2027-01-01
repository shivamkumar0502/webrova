import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceRouter } from '../workspace/routes.js';
import { connectStore } from '../workspace/store.js';
import { generateProject } from './generation.js';
import { parseFrontendUrls, isAllowedOrigin, proxiedClientIp } from '../frontend.js';
import { normalizeApiKey, hasApiKeyFormat } from '../../shared/apiKey.js';

export function createFreeApp({ generate = generateProject, store = null, ownerKey = process.env.GEMINI_API_KEY || '', secure = process.env.NODE_ENV === 'production', limits = {}, frontendUrl = process.env.FRONTEND_URL || '', proxySecret = process.env.PROXY_SECRET || '' } = {}) {
  const origins = parseFrontendUrls(frontendUrl);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(proxiedClientIp(proxySecret));
  app.use(express.json({ limit: '400kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/workspace', workspaceRouter({ store, ownerKey, generate, secure, limits, origins, model: process.env.GEMINI_MODEL || 'gemini-2.5-flash' }));
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', mode: 'free-cloud', ai: store && ownerKey ? 'server-managed-gemini' : 'bring-your-own-gemini-key', execution: 'frontend-preview-only', storage: store ? 'mongodb-workspace' : 'browser-export', version: '4.1.0', workspace: !!store }));
  let active = 0;
  const lastRequest = new Map();
  const sweeper = setInterval(() => { for (const [key, at] of lastRequest) if (Date.now() - at > 60000) lastRequest.delete(key); }, 60000);
  sweeper.unref();
  app.post('/api/generate', async (req, res) => {
    if (!isAllowedOrigin(req, origins)) return res.status(403).json({ error: 'Use this app from its own website.' });
    const requirement = req.body?.requirement;
    if (typeof requirement !== 'string' || requirement.trim().length < 10 || requirement.length > 6000) return res.status(400).json({ error: 'Describe your app in 10–6000 characters.' });
    // BYOK only: no public endpoint can consume the owner's shared paid credentials.
    const apiKey = normalizeApiKey(req.get('x-gemini-key'));
    if (!apiKey) return res.status(401).json({ code: 'KEY_MISSING', error: 'Add your Gemini API key in Settings, then click Build my idea again.' });
    if (!hasApiKeyFormat(apiKey)) return res.status(400).json({ code: 'KEY_FORMAT', error: 'The pasted key contains spaces, line breaks, or an unexpected length. Paste only the API key from Google AI Studio.' });
    const now = Date.now(), address = req.ip;
    if (active >= 2 || now - (lastRequest.get(address) || 0) < 15000) {
      res.setHeader('Retry-After', '15'); return res.status(429).json({ error: 'Please wait 15 seconds before another build.' });
    }
    if (lastRequest.size >= 2000 && !lastRequest.has(address)) return res.status(503).json({ error: 'Demo is busy. Please retry later.' });
    lastRequest.set(address, now); active++;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 100000);
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    res.on('close', onClose);
    try {
      const project = await generate({ requirement: requirement.trim(), apiKey, signal: abort.signal, model: process.env.GEMINI_MODEL || 'gemini-2.5-flash' });
      if (!res.destroyed) res.json(project);
    } catch (error) {
      const status = Number(error.status || error.code);
      const quota = status === 429 || /RESOURCE_EXHAUSTED/.test(error.message || '');
      const auth = [400, 401, 403].includes(status);
      if (!res.destroyed) res.status(quota ? 429 : auth ? 401 : abort.signal.aborted ? 504 : error.status === 422 ? 422 : 502).json({ error: quota ? 'Gemini quota reached. Check your AI Studio limits and retry after reset. No paid fallback was used.' : auth ? 'Google rejected the key or model access. Check the API key in AI Studio.' : abort.signal.aborted ? 'Build timed out. Try a smaller app.' : error.status === 422 ? error.message : 'Generation failed. Check your key, quota and model availability; then retry.' });
    } finally {
      clearTimeout(timer); res.off('close', onClose); active--;
      // Neither prompts, generated projects nor keys are retained on the server.
    }
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found' }));
  // With a separate frontend this service is API-only; old page and share links are forwarded.
  if (origins.length) app.get('*', (req, res) => res.redirect(302, origins[0] + req.originalUrl));
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dashboard/dist');
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  app.use((error, _req, res, _next) => res.status(error.status === 413 ? 413 : 400).json({ error: 'Invalid request body' }));
  return app;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let store = null;
  if (process.env.MONGODB_URI) {
    try { store = await connectStore(process.env.MONGODB_URI); }
    catch { console.error('Workspace database unavailable; refusing to start with temporary account storage.'); process.exit(1); }
  }
  const server = createFreeApp({ store, secure: process.env.NODE_ENV === 'production' || !!process.env.RENDER, limits: { user: process.env.DAILY_USER_BUILDS, global: process.env.DAILY_GLOBAL_BUILDS, ip: process.env.DAILY_IP_BUILDS } }).listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('Webrova free cloud ready'));
  process.on('SIGTERM', () => { server.close(() => { store?.close().catch(() => {}); }); setTimeout(() => process.exit(0), 10000).unref(); });
}

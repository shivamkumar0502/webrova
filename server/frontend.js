/** Split hosting: the frontend runs on Vercel and proxies /api to this service. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/** FRONTEND_URL is a comma-separated list; the first entry is the main site. */
export function parseFrontendUrls(value = '') {
  return String(value).split(',').map(s => s.trim()).filter(Boolean).map(entry => {
    let url;
    try { url = new URL(entry); } catch { /* reported below */ }
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('FRONTEND_URL must contain full URLs such as https://webrova.vercel.app');
    return url.origin;
  });
}

/** Accept this server's own host, or an explicitly configured frontend. */
export function isAllowedOrigin(req, origins) {
  const origin = req.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === req.get('host') || origins.includes(new URL(origin).origin); }
  catch { return false; }
}

const sha = value => createHash('sha256').update(String(value)).digest();

/**
 * Behind Vercel every visitor would otherwise share one proxy address and so one
 * per-IP limit. X-Forwarded-For can be forged on direct requests to Render, so its
 * first entry is used only when the request carries the secret that Vercel adds.
 */
export function proxiedClientIp(secret) {
  return (req, _res, next) => {
    const given = req.get('x-webrova-proxy-secret');
    if (secret && given && timingSafeEqual(sha(given), sha(secret))) {
      const client = (req.get('x-forwarded-for') || '').split(',')[0].trim();
      if (isIP(client)) Object.defineProperty(req, 'ip', { value: client, configurable: true });
    }
    next();
  };
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFreeApp } from '../server/free/index.js';
import { parseFrontendUrls } from '../server/frontend.js';
import { demoProject } from '../dashboard/src/free/demoProject.js';
const site = 'https://webrova.example', secret = 'proxy-secret-for-tests', key = 'AIza' + 'x'.repeat(35);
async function serve(options, run) {
  const server = createFreeApp({ generate: async () => demoProject, frontendUrl: site, proxySecret: secret, ...options }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
const build = (base, headers) => fetch(base + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Gemini-Key': key, ...headers }, body: JSON.stringify({ requirement: 'Build a task app' }) });

test('configured frontend is accepted and other origins are rejected', () => serve({}, async base => {
  assert.equal((await build(base, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await build(base, { Origin: 'https://webrova.example.evil.test' })).status, 403);
  assert.equal((await build(base, { Origin: 'http://webrova.example' })).status, 403, 'scheme must match');
  assert.equal((await build(base, { Origin: 'null' })).status, 403);
  assert.equal((await build(base, { Origin: site })).status, 200);
}));
test('workspace sign-in sets a strict cookie for the frontend origin only', async () => {
  const store = { authAttempt: async () => {}, createUser: async () => ({ id: 'u', email: 'a@example.test' }), session: async () => 't'.repeat(43), credits: async () => ({}) };
  await serve({ store, secure: true }, async base => {
    const register = Origin => fetch(base + '/api/workspace/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin }, body: JSON.stringify({ email: 'a@example.test', password: 'Unique-password-123' }) });
    assert.equal((await register('https://evil.example')).status, 403);
    const ok = await register(site);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Strict/);
    assert.doesNotMatch(ok.headers.get('set-cookie'), /Domain=/);
  });
});
test('visitors behind the proxy get separate limits; forged addresses do not', () => serve({}, async base => {
  const via = (ip, s = secret) => build(base, { 'X-Forwarded-For': `${ip}, 10.0.0.1`, 'X-Webrova-Proxy-Secret': s });
  assert.equal((await via('192.0.2.1')).status, 200);
  assert.equal((await via('192.0.2.2')).status, 200);
  assert.equal((await via('192.0.2.1')).status, 429);
  assert.equal((await via('192.0.2.3', 'wrong')).status, 200);
  assert.equal((await via('192.0.2.4', 'wrong')).status, 429, 'wrong secret falls back to the connecting proxy address');
}));
test('pages forward to the frontend while the API stays here', () => serve({}, async base => {
  const page = await fetch(base + '/?share=abc', { redirect: 'manual' });
  assert.equal(page.status, 302); assert.equal(page.headers.get('location'), site + '/?share=abc');
  const tricky = await fetch(base + '//evil.example', { redirect: 'manual' });
  assert.equal(new URL(tricky.headers.get('location')).origin, site);
  assert.equal((await fetch(base + '/api/health')).status, 200);
  assert.equal((await fetch(base + '/api/unknown')).status, 404);
}));
test('FRONTEND_URL is normalised and validated', () => {
  assert.deepEqual(parseFrontendUrls(' https://a.example/ , https://b.example'), ['https://a.example', 'https://b.example']);
  assert.deepEqual(parseFrontendUrls(''), []);
  assert.throws(() => parseFrontendUrls('a.example'), /full URLs/);
});

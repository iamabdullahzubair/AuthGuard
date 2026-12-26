import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import next from 'next';

const settings = {
  name: 'Fixture Workspace',
  branding: {},
  authenticationPolicy: { allowExternalAuthenticator: true, allowAuthGuardMobile: true, allowPushLogin: true },
  verificationMode: 'number_entry',
  allowPushModeDowngrade: true,
  pushPolicyVersion: 3,
};
const fixture = {
  '/api/v2/tenant/settings': { tenant: settings },
  '/api/v2/auth/me': {
    member: { id: 'member', email: 'fixture@example.invalid', role: 'owner', isSuperAdmin: false },
    tenant: { id: 'test', name: 'Fixture Workspace', slug: 'test' },
    session: { id: 'fixture' },
  },
  '/api/v2/auth/sessions': { sessions: [{ id: 'fixture', current: true }] },
  '/api/v2/tenant-members': { members: [{ id: 'member' }] },
  '/api/v2/tenant/stats': {
    users: { total: 3, active: 2, disabled: 1, protected: 1 },
    activeDevices: 1,
    activeApiKeys: 2,
    activeWebhooks: 0,
    pushLogin: { approvalRate: null, last30Days: 0 },
  },
};
let failure;
const api = http.createServer((req, res) => {
  const status = failure?.path === req.url ? failure.status : 200;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ success: status === 200, data: fixture[req.url] }));
});
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
process.env.V2_API_BASE_URL = await listen(api);
const app = next({ dev: false });
let portal;
try {
  await app.prepare();
  portal = http.createServer(app.getRequestHandler());
  const base = await listen(portal);
  const request = () =>
    fetch(base + '/dashboard', {
      headers: { cookie: 'authguard_session=fixture' },
      redirect: 'manual',
    });
  for (const path of ['/api/v2/tenant/stats', '/api/v2/tenant-members', '/api/v2/auth/sessions']) {
    failure = { path, status: 503 };
    const response = await request();
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Fixture Workspace/);
    assert.match(html, /unavailable/i);
    assert.match(html, /Retry/);
    if (!path.endsWith('/stats')) assert.match(html, /Tenant activity and usage/);
  }
  failure = undefined;
  const branding = async () => {
    const response = await fetch(base + '/dashboard/branding', {
      headers: { cookie: 'authguard_session=fixture' },
    });
    assert.equal(response.status, 200);
    return response.text();
  };
  const typed = await branding();
  assert.match(typed, /Save verification/);
  assert.match(typed, /Save branding/);
  assert.match(typed, /less restrictive approval/);
  settings.verificationMode = 'number_choice';
  assert.doesNotMatch(await branding(), /less restrictive approval/);
  settings.authenticationPolicy.allowPushLogin = false;
  assert.match(await branding(), /Enable push login and save/);
  for (const [status, target] of [
    [401, '/login'],
    [403, '/access-denied'],
  ]) {
    failure = { path: '/api/v2/auth/me', status };
    const response = await request();
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('location'), target);
    await response.text();
  }
  console.log('Dashboard partial failures and session redirects passed');
} finally {
  portal?.close();
  api.close();
  await app.close();
}

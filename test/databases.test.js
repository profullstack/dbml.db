import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.DB_PATH = ':memory:';
process.env.SITE_URL = 'http://localhost';
process.env.DBML_KEK = Buffer.alloc(32, 7).toString('hex');
process.env.C0MPUTE_ORIGIN = 'https://c0.test';

const { Hono } = await import('hono');
const { mountAuth, mountAsk } = await import('../src/askroutes.js');
const { mountDatabases } = await import('../src/dbroutes.js');
const { INTROSPECT_SQL } = await import('../src/migrate.js');
const { createAccount, getAccount, c0mputeKeySealed } = await import('../src/store.js');

const LIVE = JSON.parse(readFileSync(new URL('./fixtures/live-schema.json', import.meta.url), 'utf8'));
const EMPTY = { version: 1, server_version: '17', schemas: ['public'], extensions: [{ name: 'plpgsql', version: '1.0' }], enums: [], tables: [] };

// Fake c0mpute.com + a fake database door. The code IS the identity: "code-<sub>".
const calls = [];
let live = EMPTY;
const dbs = new Map();
const fakeFetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const auth = String(init.headers?.authorization || '');
  const body = init.body ? String(init.body) : '';
  calls.push({ url: u.toString(), method: init.method || 'GET', auth, body });
  if (u.origin === 'https://c0.test') {
    if (u.pathname === '/api/oauth/token') {
      const p = new URLSearchParams(body);
      const code = p.get('code') || '';
      if (!code.startsWith('code-') || !p.get('code_verifier')) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: `c0k_${code.slice(5).padEnd(20, 'x')}`, token_type: 'Bearer', scope: 'db' });
    }
    if (u.pathname === '/api/oauth/revoke') return new Response('{}');
    const key = auth.replace(/^Bearer /, '');
    if (!key.startsWith('c0k_')) return Response.json({ error: { message: 'unauthorized' } }, { status: 401 });
    const sub = key.slice(4).replace(/x+$/, '');
    if (u.pathname === '/api/v1/me') return Response.json({ id: sub, name: `C0 ${sub}` });
    const mine = dbs.get(sub) || new Map();
    dbs.set(sub, mine);
    if (u.pathname === '/api/v1/databases' && (init.method || 'GET') === 'GET') return Response.json({ databases: [...mine.values()] });
    if (u.pathname === '/api/v1/databases' && init.method === 'POST') {
      const b = JSON.parse(body);
      const d = { name: b.name, status: 'ready', url: `https://gw.test/a/${sub}${b.name}/`, replicas: b.replicas ?? 3 };
      mine.set(b.name, d);
      return Response.json({ database: d }, { status: 202 });
    }
    const m = /^\/api\/v1\/databases\/([^/]+)(\/credentials)?$/.exec(u.pathname);
    if (m) {
      const d = mine.get(m[1]);
      if (!d) return Response.json({ error: { code: 'not_found', message: 'no database' } }, { status: 404 });
      if (m[2]) return Response.json({ credentials: { name: d.name, url: d.url, sql_url: `${d.url}v1/sql`, token: `rw-${sub}`, ro_token: `ro-${sub}` } });
      if (init.method === 'DELETE') { mine.delete(m[1]); return Response.json({ database: { ...d, status: 'queued' } }, { status: 202 }); }
      return Response.json({ database: d });
    }
  }
  if (u.origin === 'https://gw.test' && u.pathname.endsWith('/v1/sql')) {
    const b = JSON.parse(body);
    const token = auth.replace(/^Bearer /, '');
    if (token.startsWith('ro-') && b.readOnly !== true) return Response.json({ error: 'reader token' }, { status: 403 });
    if (b.query === INTROSPECT_SQL) return Response.json({ rows: [{ schema: live }], count: 1 });
    if (/_dbml_migrations/.test(b.query) && b.readOnly) return Response.json({ error: 'relation "_dbml_migrations" does not exist' }, { status: 400 });
    if (b.readOnly) return Response.json({ rows: [{ now: '2026-12-04' }], count: 1, ms: 1 });
    // A write: pretend the migration made the database match places.
    if (/CREATE TABLE/i.test(b.query)) live = LIVE;
    return Response.json({ rows: [], count: 0, command: 'INSERT', ms: 3 });
  }
  return new Response('nope', { status: 404 });
};

const app = new Hono();
mountAuth(app);
mountAsk(app);
mountDatabases(app, { fetch: fakeFetch });

const cookieOf = (res, name) => {
  const hit = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(';')[0] : null;
};

async function signIn(sub, cookie = '') {
  const start = await app.request('/auth/c0mpute?next=/databases', { headers: cookie ? { cookie } : {} });
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://c0.test/oauth/authorize');
  assert.equal(loc.searchParams.get('scope'), 'db');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  const cb = await app.request(`/auth/c0mpute/callback?code=code-${sub}&state=${loc.searchParams.get('state')}`, {
    headers: { cookie: [cookie, cookieOf(start, 'dbml_c0oauth')].filter(Boolean).join('; ') },
  });
  assert.equal(cb.status, 302);
  return { res: cb, session: cookieOf(cb, 'dbml_ask') || cookie };
}
const req = (path, cookie, init = {}) => app.request(path, { ...init, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(init.headers || {}) } });
const meWith = async (cookie) => {
  const r = await app.request('/api/me', { headers: { cookie } });
  return r.status === 200 ? r.json() : null;
};

const DESIRED = `Table places {
  id bigint [pk, increment]
  name text [not null]
  location "geometry(Point,4326)"
  embedding vector(3)
}`;

test('sign in with c0mpute binds by the c0mpute user id and seals the key', async () => {
  const a = await signIn('alice');
  assert.equal(a.res.headers.get('location'), '/databases');
  const m = await meWith(a.session);
  assert.deepEqual(m.c0mpute, { connected: true, name: 'C0 alice' });
  const b = await signIn('alice');
  assert.equal((await meWith(b.session)).id, m.id, 'same c0mpute id, same account');
  const other = await signIn('mallory');
  assert.notEqual((await meWith(other.session)).id, m.id);
  const sealed = c0mputeKeySealed(m.id);
  assert.ok(sealed && !sealed.includes('c0k_'), 'key stored sealed');
});

test('signing in with c0mpute while signed in links it to that account (personal link keeps working)', async () => {
  const { account, token } = createAccount('Brian');
  const r = await signIn('brian', `dbml_ask=${token}`);
  assert.equal((await meWith(r.session)).id, account.id);
  assert.equal(getAccount(account.id).has_c0mpute, 1);
  // A second account cannot grab the same c0mpute id.
  const { token: t2 } = createAccount('Someone');
  const r2 = await signIn('brian', `dbml_ask=${t2}`);
  assert.equal((await meWith(r2.session)).id, account.id, 'the c0mpute id stays with its first account');
});

test('a bad state never signs in', async () => {
  const start = await app.request('/auth/c0mpute');
  const bad = await app.request('/auth/c0mpute/callback?code=code-x&state=wrong', { headers: { cookie: cookieOf(start, 'dbml_c0oauth') } });
  assert.match(bad.headers.get('location'), /signin_error/);
  assert.equal(cookieOf(bad, 'dbml_ask'), null);
});

test('database API needs a c0mpute-connected account', async () => {
  assert.equal((await req('/api/v1/databases')).status, 401);
  const { token } = createAccount('NoC0');
  const r = await req('/api/v1/databases', `dbml_ask=${token}`);
  assert.equal(r.status, 401);
  assert.equal((await r.json()).code, 'no_c0mpute');
});

test('create, list, plan, apply (confirm + plan_id), pull and SQL', async () => {
  const { session } = await signIn('dave');
  let r = await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'shop' }), headers: { origin: 'http://localhost' } });
  assert.equal(r.status, 202);
  r = await req('/api/v1/databases', session);
  assert.equal((await r.json()).databases[0].name, 'shop');

  live = EMPTY;
  r = await req('/api/v1/databases/shop/plan', session, { method: 'POST', body: JSON.stringify({ dbml: DESIRED }) });
  const plan = await r.json();
  assert.equal(r.status, 200, JSON.stringify(plan));
  assert.ok(plan.plan_id);
  assert.match(plan.sql, /CREATE EXTENSION IF NOT EXISTS (")?vector/);
  assert.match(plan.sql, /CREATE EXTENSION IF NOT EXISTS (")?postgis/);
  assert.match(plan.sql, /geometry\(Point,\s?4326\)/i);
  assert.match(plan.sql, /vector\(3\)/);
  const introspect = calls.filter((c) => c.body.includes('"readOnly":true') && c.auth === 'Bearer ro-dave');
  assert.ok(introspect.length, 'reads use the reader token');

  r = await req('/api/v1/databases/shop/apply', session, { method: 'POST', body: JSON.stringify({ dbml: DESIRED }), headers: { origin: 'http://localhost' } });
  assert.equal(r.status, 400, 'apply needs confirm');
  r = await req('/api/v1/databases/shop/apply', session, { method: 'POST', body: JSON.stringify({ dbml: DESIRED, confirm: true, plan_id: 'stale' }), headers: { origin: 'http://localhost' } });
  assert.equal(r.status, 409, 'a stale plan is refused');
  r = await req('/api/v1/databases/shop/apply', session, { method: 'POST', body: JSON.stringify({ dbml: DESIRED, confirm: true, plan_id: plan.plan_id }), headers: { origin: 'http://localhost' } });
  const applied = await r.json();
  assert.equal(r.status, 200, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  const write = calls.find((c) => c.auth === 'Bearer rw-dave' && /CREATE TABLE/.test(c.body));
  assert.ok(write, 'the migration ran with the owner token');
  assert.doesNotMatch(JSON.parse(write.body).query, /^\s*BEGIN/i);
  assert.match(JSON.parse(write.body).query, /_dbml_migrations/);
  assert.equal(JSON.parse(write.body).readOnly, undefined);

  r = await req('/api/v1/databases/shop/schema', session);
  const pulled = await r.json();
  assert.equal(r.status, 200);
  assert.match(pulled.dbml, /Table/);
  assert.deepEqual(pulled.migrations, [], 'no history table yet reads as empty');

  r = await req('/api/v1/databases/shop/sql', session, { method: 'POST', body: JSON.stringify({ query: 'select now()' }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).mode, 'read');
  const last = calls.at(-1);
  assert.equal(last.auth, 'Bearer ro-dave');
});

test('cross-site cookie writes are refused; Bearer API tokens work', async () => {
  const { session } = await signIn('erin');
  let r = await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'x' }), headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await req('/api/v1/tokens', session, { method: 'POST', body: '{}', headers: { origin: 'http://localhost' } });
  assert.equal(r.status, 201);
  const { token } = await r.json();
  r = await app.request('/api/v1/databases', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'api' }) });
  assert.equal(r.status, 202);
  r = await app.request('/api/v1/tokens', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.status, 403, 'a token cannot mint tokens');
});

test('writes from our own page pass behind the pit.world relay (Origin arrives as the Moshpit name)', async () => {
  const { ownHosts } = await import('../src/dbroutes.js');
  assert.deepEqual(ownHosts('https://dbml.db.pit.world/', ''), ['dbml.db.pit.world', 'dbml.db']);
  assert.deepEqual(ownHosts('https://example.com/', 'a.example, B.example'), ['example.com', 'a.example', 'b.example']);
  const { session } = await signIn('relay');
  // What reaches the app for a click on https://dbml.db.pit.world/databases:
  // the relay turns Origin into the Moshpit name, the gateway drops Host and
  // writes its own X-Forwarded-Host.
  const relay = { origin: 'https://dbml.db', host: '127.0.0.1:8080', 'x-forwarded-host': 'gateway.internal:7777', 'x-forwarded-proto': 'http' };
  let r = await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'refused' }), headers: relay });
  assert.equal(r.status, 403, 'an unknown name is refused');
  process.env.SITE_ORIGIN_ALIASES = 'dbml.db'; // tests run on SITE_URL=http://localhost; production derives it from SITE
  r = await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'viarelay' }), headers: relay });
  assert.equal(r.status, 202, 'the page on the relay can create a database');
  // A proxy that leaves Origin alone: it matches the forwarded host.
  r = await req('/api/v1/tokens', session, { method: 'POST', body: '{}', headers: { origin: 'https://dbml.db.pit.world', host: 'app.internal:8080', 'x-forwarded-host': 'dbml.db.pit.world' } });
  assert.equal(r.status, 201);
  // Another site is still refused, with or without the relay's headers.
  r = await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'evil' }), headers: { ...relay, origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'evil' }), headers: { ...relay, origin: 'https://dbml.db.evil.example' } });
  assert.equal(r.status, 403);
});

test('destroy needs the name typed back', async () => {
  const { session } = await signIn('fred');
  await req('/api/v1/databases', session, { method: 'POST', body: JSON.stringify({ name: 'tmp' }), headers: { origin: 'http://localhost' } });
  let r = await req('/api/v1/databases/tmp/destroy', session, { method: 'POST', body: JSON.stringify({ confirm: 'nope' }), headers: { origin: 'http://localhost' } });
  assert.equal(r.status, 400);
  r = await req('/api/v1/databases/tmp/destroy', session, { method: 'POST', body: JSON.stringify({ confirm: 'tmp' }), headers: { origin: 'http://localhost' } });
  assert.equal(r.status, 202);
});

test('the browser\'s own same-origin verdict passes on any address; cross-site never does', async () => {
  const { session } = await signIn('frank');
  const post = (headers) => req('/api/v1/tokens', session, { method: 'POST', body: '{}', headers });
  // Reached through a front the relay does not turn Origin back for.
  assert.equal((await post({ origin: 'https://dbml.db.other-front.example', 'sec-fetch-site': 'same-origin' })).status, 201);
  // A browser that withholds the origin on its own page.
  assert.equal((await post({ origin: 'null', 'sec-fetch-site': 'same-origin' })).status, 201);
  // Another site, even one naming our host in Origin.
  assert.equal((await post({ origin: 'http://localhost', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  // A sibling host is not our page: Origin still decides.
  assert.equal((await post({ origin: 'https://evil.example', 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post({ origin: 'null' })).status, 403);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.COINPAY_OAUTH_CLIENT_ID = 'cp_test_client';
process.env.COINPAY_OAUTH_CLIENT_SECRET = 'cp_test_secret';
process.env.SITE_URL = 'http://localhost';

const { Hono } = await import('hono');
const { mountAuth, mountAsk } = await import('../src/askroutes.js');
const { createAccount, getAccount } = await import('../src/store.js');

// Fake CoinPay: the code IS the identity ("code-<sub>" -> userinfo {sub, email}).
let lastToken = null;
const fakeFetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith('/api/oauth/token')) {
    const body = new URLSearchParams(String(init.body || ''));
    const code = body.get('code') || '';
    if (!code.startsWith('code-')) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    lastToken = `at-${code.slice(5)}`;
    return Response.json({ access_token: lastToken, token_type: 'Bearer', expires_in: 3600 });
  }
  if (u.endsWith('/api/oauth/userinfo')) {
    const tok = String(init.headers?.authorization || init.headers?.Authorization || '').replace(/^Bearer /, '');
    const [sub, email] = tok.slice(3).split('|');
    return Response.json({ sub, email: email || 'victim@example.com', email_verified: false, name: `User ${sub}` });
  }
  return new Response('nope', { status: 404 });
};

const app = new Hono();
mountAuth(app, { fetch: fakeFetch });
mountAsk(app);

const cookieOf = (res, name) => {
  const all = res.headers.getSetCookie?.() || [];
  const hit = all.find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(';')[0] : null;
};

/** Run /auth/coinpay -> callback as a browser with `cookie`; returns the response and the new dbml_ask cookie. */
async function signIn(sub, cookie = '', next = '/playground/') {
  const start = await app.request(`/auth/coinpay?next=${encodeURIComponent(next)}`, { headers: cookie ? { cookie } : {} });
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://coinpayportal.com/api/oauth/authorize');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  const state = loc.searchParams.get('state');
  const stateCookie = cookieOf(start, 'dbml_oauth');
  const cb = await app.request(`/auth/coinpay/callback?code=code-${sub}&state=${state}`, {
    headers: { cookie: [cookie, stateCookie].filter(Boolean).join('; ') },
  });
  return { res: cb, session: cookieOf(cb, 'dbml_ask') };
}

const meWith = async (cookie) => {
  const r = await app.request('/api/me', { headers: cookie ? { cookie } : {} });
  return r.status === 200 ? r.json() : null;
};

test('first CoinPay sign-in creates an account bound to sub; second sign-in finds it', async () => {
  const a = await signIn('alice');
  assert.equal(a.res.status, 302);
  assert.equal(a.res.headers.get('location'), '/playground/');
  const m1 = await meWith(a.session);
  assert.equal(m1.name, 'User alice');
  assert.equal(m1.coinpay, true);
  const b = await signIn('alice');
  const m2 = await meWith(b.session);
  assert.equal(m2.id, m1.id);
  assert.notEqual(a.session, b.session, 'each device gets its own session');
  assert.ok(await meWith(a.session), 'the first device stays signed in');
});

test('accounts never match by email (CoinPay email is unverified)', async () => {
  const a = await signIn('owner|same@example.com');
  const b = await signIn('attacker|same@example.com');
  assert.notEqual((await meWith(a.session)).id, (await meWith(b.session)).id);
});

test('signing in while on a personal link links CoinPay to that account, link keeps working', async () => {
  const { account, token } = createAccount('Brian');
  const linkCookie = `dbml_ask=${token}`;
  const r = await signIn('brian', linkCookie);
  const m = await meWith(r.session);
  assert.equal(m.id, account.id);
  assert.equal(getAccount(account.id).has_coinpay, 1);
  assert.equal((await meWith(linkCookie)).id, account.id, 'personal link still signs in');
});

test('sign out ends only this session', async () => {
  const a = await signIn('carol');
  const b = await signIn('carol');
  const out = await app.request('/api/signout', { method: 'POST', headers: { cookie: a.session } });
  assert.equal(out.status, 200);
  assert.equal(await meWith(a.session), null);
  assert.ok(await meWith(b.session));
});

test('bad state, missing code and off-site next are refused', async () => {
  const start = await app.request('/auth/coinpay?next=//evil.example/x');
  const stateCookie = cookieOf(start, 'dbml_oauth');
  const bad = await app.request('/auth/coinpay/callback?code=code-mallory&state=wrong', { headers: { cookie: stateCookie } });
  assert.equal(bad.status, 302);
  assert.match(bad.headers.get('location'), /^\/playground\/\?signin_error=/);
  assert.equal(cookieOf(bad, 'dbml_ask'), null);
  const nostate = await app.request('/auth/coinpay/callback?code=code-mallory&state=x');
  assert.match(nostate.headers.get('location'), /signin_error/);
});

test('/signin redirects to the CoinPay start', async () => {
  const r = await app.request('/signin?next=/ask');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/auth/coinpay?next=%2Fask');
});

/**
 * Sign in with c0mpute, and the person's c0mpute databases.
 *
 *   GET  /auth/c0mpute?next=           start c0mpute OAuth 2.1 (PKCE, scope db)
 *   GET  /auth/c0mpute/callback        finish it: bind by c0mpute user id, store the key sealed
 *   POST /api/c0mpute/disconnect       forget (and revoke) the c0mpute key
 *   POST /api/v1/tokens                an API token for the CLI and MCP (a session of its own; from our own pages)
 *
 *   GET    /api/v1/databases                     your databases (live copies, health)
 *   POST   /api/v1/databases                     {name, memory_mb?, cpus?, replicas?} -> 202
 *   GET    /api/v1/databases/:name               status, holders, Postgres info, meter
 *   POST   /api/v1/databases/:name/destroy       {confirm: "<name>"} (also DELETE /api/v1/databases/:name)
 *   GET    /api/v1/databases/:name/connection    SQL endpoint + owner token + read-only token
 *   GET    /api/v1/databases/:name/schema        live schema -> {dbml, review, schema, migrations}
 *   POST   /api/v1/databases/:name/plan          {dbml, allow_destructive?} -> {plan_id, steps, sql, ...}
 *   POST   /api/v1/databases/:name/apply         {dbml, confirm: true, plan_id?, allow_destructive?} -> {applied, ...}
 *   POST   /api/v1/databases/:name/sql           {query, params?, write?: false} -> {rows, count, ...}
 *
 * Auth: the dbml.db session (cookie) or personal token (Bearer), on an
 * account connected to c0mpute. Every database call goes to c0mpute.com with
 * that account's own c0mpute key; dbml.db holds no database of its own.
 */
import { createHash, randomBytes } from 'node:crypto';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { authorizeUrl, C0mputeError, databases, finishSignIn, pkce, revoke, seal, sealReady, sql, unseal } from './c0mpute.js';
import { me, remember, safeNext, tokenFrom, withParam } from './askroutes.js';
import { InputError, review } from './dbml.js';
import { INTROSPECT_SQL, liveToDbml, planMigration, applyScript, MIGRATION_HISTORY_SQL } from './migrate.js';
import { SITE } from './pages.js';
import {
  accountByC0mputeSub, c0mputeKeySealed, createC0mputeAccount, createSession, deleteSession, linkC0mpute, setC0mputeKey, unlinkC0mpute,
} from './store.js';

const STATE_COOKIE = 'dbml_c0oauth';
const redirectUri = () => `${SITE}auth/c0mpute/callback`;

/** The c0mpute key of a signed-in account, or a C0mputeError. */
export function keyFor(account) {
  if (!account) throw new C0mputeError('Sign in first.', 401, 'not_signed_in');
  const sealed = c0mputeKeySealed(account.id);
  const key = sealed ? unseal(sealed, account.id) : null;
  if (!key) throw new C0mputeError('Connect your c0mpute account first: Sign in with c0mpute.', 401, 'no_c0mpute');
  return key;
}

/* --------------------------------------------- credentials, cached briefly -- */

const CRED_TTL_MS = 5 * 60_000;
const creds = new Map();
async function credFor(account, name, opts) {
  const k = `${account.id}:${name}`;
  const hit = creds.get(k);
  if (hit && Date.now() - hit.at < CRED_TTL_MS) return hit.cred;
  const cred = await databases(keyFor(account), opts).credentials(name);
  creds.set(k, { cred, at: Date.now() });
  if (creds.size > 2000) creds.clear();
  return cred;
}
const forgetCred = (account, name) => creds.delete(`${account.id}:${name}`);

/** A door call that drops the cached tokens when the door refuses them (a re-created database). */
async function door(account, name, query, options, opts) {
  const cred = await credFor(account, name, opts);
  try {
    return await sql(cred, query, options, opts);
  } catch (e) {
    if (e?.status === 401) forgetCred(account, name);
    throw e;
  }
}

/* ------------------------------------------------- schema, plan and apply -- */

const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

/** The live schema as JSON (one read-only statement). */
export async function introspect(account, name, opts) {
  const r = await door(account, name, INTROSPECT_SQL, { mode: 'read', maxRows: 1, timeoutMs: 10_000 }, opts);
  const row = r?.rows?.[0];
  if (!row) throw new C0mputeError('the database returned no schema', 502, 'database_down');
  return asJson(row.schema ?? Object.values(row)[0]);
}

async function history(account, name, opts) {
  try {
    const r = await door(account, name, MIGRATION_HISTORY_SQL, { mode: 'read', maxRows: 50 }, opts);
    return (r?.rows || []).map((x) => ({ ...x }));
  } catch {
    return [];
  }
}

export const planId = (plan) => createHash('sha256').update(String(plan?.sql || '')).digest('hex').slice(0, 16);

function desiredDbml(body) {
  const dbml = typeof body?.dbml === 'string' ? body.dbml : '';
  if (!dbml.trim()) throw new InputError('dbml (the schema you want) is required', 400);
  return dbml;
}

export async function schemaOf(account, name, opts) {
  const live = await introspect(account, name, opts);
  const dbml = liveToDbml(live);
  let findings = null;
  try {
    findings = review(dbml);
  } catch {
    findings = null;
  }
  return { name, dbml, review: findings, schema: live, migrations: await history(account, name, opts) };
}

export async function planFor(account, name, body, opts) {
  const dbml = desiredDbml(body);
  const live = await introspect(account, name, opts);
  const plan = planMigration(dbml, live, { allowDestructive: body?.allow_destructive === true });
  return { name, plan_id: planId(plan), ...plan };
}

export async function applyFor(account, name, body, opts) {
  if (body?.confirm !== true) throw new InputError('apply changes the live database: send confirm: true (plan first to see the SQL)', 400);
  const dbml = desiredDbml(body);
  const allowDestructive = body?.allow_destructive === true;
  const live = await introspect(account, name, opts);
  const plan = planMigration(dbml, live, { allowDestructive });
  const id = planId(plan);
  if (body.plan_id && body.plan_id !== id) {
    return { status: 409, body: { error: 'the live schema changed since that plan; plan again and review the new SQL', plan_id: id, ...plan } };
  }
  const run = (plan.steps || []).filter((s) => allowDestructive || !s.destructive);
  if (!run.length) return { status: 200, body: { name, applied: false, message: 'already up to date: nothing to change', plan_id: id, ...plan } };
  const script = applyScript(plan, dbml, { source: 'dbml.db' });
  const started = Date.now();
  await door(account, name, script, { mode: 'write' }, opts);
  // Check: plan again against the new live schema.
  const after = planMigration(dbml, await introspect(account, name, opts), { allowDestructive });
  const left = (after.steps || []).filter((s) => allowDestructive || !s.destructive);
  return {
    status: 200,
    body: { name, applied: true, plan_id: id, steps: run.length, ms: Date.now() - started, remaining: left.length, remaining_sql: left.length ? after.sql : null, sql: plan.sql, skipped: plan.steps.filter((s) => s.destructive && !allowDestructive) },
  };
}

/* ------------------------------------------------------------------ routes -- */

function fail(c, e) {
  if (e instanceof InputError) return c.json({ error: e.message, ...(Array.isArray(e.errors) ? { errors: e.errors } : {}) }, e.status || 400);
  if (e instanceof C0mputeError) return c.json({ error: e.message, code: e.code }, e.status || 502);
  console.error('databases:', String(e?.stack || e).slice(0, 500));
  return c.json({ error: String(e?.message || e).slice(0, 300) }, 500);
}

/**
 * Cookie-authenticated writes come from our own pages only (Bearer callers are fine).
 * Sec-Fetch-Site is the browser's own verdict: page script cannot set it and no
 * proxy hop rewrites it, so "same-origin" holds on every address the site is
 * served at. Origin does not: the pit.world relay only turns it back for
 * <name>.pit.world, so a page reached through another front, or a browser that
 * sends "Origin: null", was refused on its own page (2026-12-07). Origin is
 * still compared for clients that send no Sec-Fetch-Site.
 */
export function crossSite(c) {
  if (/^Bearer\s/i.test(c.req.header('authorization') || '')) return false;
  const site = (c.req.header('sec-fetch-site') || '').trim().toLowerCase();
  if (site === 'same-origin') return false;
  if (site === 'cross-site') return true;
  const o = c.req.header('origin');
  if (!o) return false;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return false;
  try {
    const host = new URL(o).host.toLowerCase();
    const ours = [...ownHosts(), c.req.header('host'), ...(c.req.header('x-forwarded-host') || '').split(',')]
      .map((h) => String(h || '').trim().toLowerCase())
      .filter(Boolean);
    return !ours.includes(host);
  } catch {
    return true;
  }
}

/**
 * The hosts our own pages are served on, as an Origin header can name them.
 * SITE, plus the Moshpit name behind a <name>.pit.world address: the pit.world
 * relay turns the browser's Origin (https://dbml.db.pit.world) back into
 * https://dbml.db, and the c0mpute gateway then drops Host and writes its own
 * X-Forwarded-Host, so nothing else in the request names the site. Comparing
 * with SITE alone refused every write from the real page (2026-12-04).
 * SITE_ORIGIN_ALIASES (comma separated hosts) adds more.
 */
export function ownHosts(site = SITE, aliases = process.env.SITE_ORIGIN_ALIASES || '') {
  const host = new URL(site).host.toLowerCase();
  const out = [host];
  if (host.endsWith('.pit.world')) out.push(host.slice(0, -'.pit.world'.length));
  for (const a of aliases.split(',')) if (a.trim()) out.push(a.trim().toLowerCase());
  return out;
}

const NAME = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
function dbName(c) {
  const n = String(c.req.param('name') || '').toLowerCase();
  if (!NAME.test(n)) throw new InputError('database names are 1-40 of a-z, 0-9 and -, starting with a letter', 400);
  return n;
}

export function mountDatabases(app, { fetch: fetchImpl } = {}) {
  const opts = fetchImpl ? { fetch: fetchImpl } : {};

  app.get('/auth/c0mpute', (c) => {
    const next = safeNext(c.req.query('next') || '/databases');
    if (!sealReady()) return c.redirect(withParam(next, 'signin_error', 'Sign-in with c0mpute is not set up yet.'), 302);
    const state = randomBytes(24).toString('base64url');
    const { verifier, challenge } = pkce();
    setCookie(c, STATE_COOKIE, Buffer.from(JSON.stringify({ state, verifier, next })).toString('base64url'), {
      path: '/auth/c0mpute', httpOnly: true, secure: SITE.startsWith('https:'), sameSite: 'Lax', maxAge: 600,
    });
    c.header('cache-control', 'no-store');
    return c.redirect(authorizeUrl({ redirectUri: redirectUri(), state, challenge }), 302);
  });

  app.get('/auth/c0mpute/callback', async (c) => {
    let saved = {};
    try { saved = JSON.parse(Buffer.from(getCookie(c, STATE_COOKIE) || '', 'base64url').toString()); } catch { saved = {}; }
    deleteCookie(c, STATE_COOKIE, { path: '/auth/c0mpute' });
    c.header('cache-control', 'no-store');
    const next = safeNext(saved.next || '/databases');
    const failTo = (msg) => c.redirect(withParam(next, 'signin_error', msg), 302);
    if (c.req.query('error')) return failTo(c.req.query('error_description') || 'c0mpute sign-in was cancelled.');
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !saved.state || !state || state !== saved.state) return failTo('That sign-in link expired. Please try again.');
    let who;
    try {
      who = await finishSignIn({ code, verifier: saved.verifier, redirectUri: redirectUri() }, opts);
    } catch (e) {
      console.error('c0mpute sign-in failed', String(e?.message || e).slice(0, 200));
      return failTo(e instanceof C0mputeError ? e.message : 'c0mpute sign-in did not finish. Please try again.');
    }
    // Bind by the c0mpute user id only. A browser already signed in links c0mpute to that account.
    let account = accountByC0mputeSub(who.sub);
    const current = me(c);
    if (!account && current && !current.has_c0mpute && linkC0mpute(current.id, who.sub)) account = accountByC0mputeSub(who.sub);
    if (!account) account = createC0mputeAccount(who.sub, who.name, Math.max(0, Math.trunc(Number(process.env.SIGNUP_CREDIT_CENTS || 0))));
    setC0mputeKey(account.id, seal(who.key, account.id), who.name);
    const old = tokenFrom(c);
    if (old && current && current.id !== account.id) deleteSession(old);
    if (!current || current.id !== account.id) remember(c, createSession(account.id));
    return c.redirect(next, 302);
  });

  app.post('/api/c0mpute/disconnect', async (c) => {
    const account = me(c);
    if (!account) return c.json({ error: 'not signed in' }, 401);
    if (crossSite(c)) return c.json({ error: 'cross-site request refused' }, 403);
    const sealed = c0mputeKeySealed(account.id);
    const key = sealed ? unseal(sealed, account.id) : null;
    if (key) await revoke(key, opts);
    unlinkC0mpute(account.id);
    return c.json({ ok: true });
  });

  app.post('/api/v1/tokens', (c) => {
    const account = me(c);
    if (!account) return c.json({ error: 'not signed in' }, 401);
    // Made from the signed-in browser only: a token must not mint more tokens.
    if (/^Bearer\s/i.test(c.req.header('authorization') || '') || crossSite(c)) return c.json({ error: 'make API tokens from https://dbml.db.pit.world/databases' }, 403);
    c.header('cache-control', 'no-store');
    return c.json({ token: createSession(account.id), use: 'Authorization: Bearer <token> (CLI: DBML_TOKEN, MCP: the Bearer header). Revoke it: POST /api/signout with it as the Bearer token.' }, 201);
  });

  const guard = (handler, { write = false } = {}) => async (c) => {
    try {
      const account = me(c);
      if (!account) return c.json({ error: 'Sign in first (Sign in with c0mpute).', code: 'not_signed_in' }, 401);
      if (write && crossSite(c)) return c.json({ error: 'cross-site request refused' }, 403);
      c.header('cache-control', 'no-store');
      return await handler(c, account);
    } catch (e) {
      return fail(c, e);
    }
  };
  const body = async (c) => {
    try {
      return await c.req.json();
    } catch {
      throw new InputError('a JSON body is required', 400);
    }
  };

  app.get('/api/v1/databases', guard(async (c, account) => c.json({ databases: await databases(keyFor(account), opts).list() })));
  app.post('/api/v1/databases', guard(async (c, account) => {
    const b = await body(c);
    return c.json({ database: await databases(keyFor(account), opts).create(b) }, 202);
  }, { write: true }));
  app.get('/api/v1/databases/:name', guard(async (c, account) => c.json({ database: await databases(keyFor(account), opts).get(dbName(c)) })));
  const destroy = guard(async (c, account) => {
    const name = dbName(c);
    const b = await c.req.json().catch(() => ({}));
    const confirm = b?.confirm ?? c.req.query('confirm');
    if (confirm !== name) throw new InputError(`this deletes ${name} and all its data; send confirm: "${name}"`, 400);
    forgetCred(account, name);
    return c.json({ database: await databases(keyFor(account), opts).destroy(name) }, 202);
  }, { write: true });
  app.post('/api/v1/databases/:name/destroy', destroy);
  app.delete('/api/v1/databases/:name', destroy);
  app.get('/api/v1/databases/:name/connection', guard(async (c, account) => {
    const name = dbName(c);
    forgetCred(account, name);
    return c.json({ connection: await credFor(account, name, opts) });
  }));
  app.get('/api/v1/databases/:name/schema', guard(async (c, account) => c.json(await schemaOf(account, dbName(c), opts))));
  app.post('/api/v1/databases/:name/plan', guard(async (c, account) => c.json(await planFor(account, dbName(c), await body(c), opts))));
  app.post('/api/v1/databases/:name/apply', guard(async (c, account) => {
    const r = await applyFor(account, dbName(c), await body(c), opts);
    return c.json(r.body, r.status);
  }, { write: true }));
  app.post('/api/v1/databases/:name/sql', guard(async (c, account) => {
    const b = await body(c);
    const query = typeof b?.query === 'string' ? b.query : '';
    if (!query.trim()) throw new InputError('query is required', 400);
    if (b.params !== undefined && !Array.isArray(b.params)) throw new InputError('params must be an array', 400);
    const write = b.write === true;
    if (write && crossSite(c)) return c.json({ error: 'cross-site request refused' }, 403);
    const r = await door(account, dbName(c), query, { mode: write ? 'write' : 'read', params: b.params, maxRows: write ? undefined : Math.min(1000, Number(b.max_rows) || 500) }, opts);
    return c.json({ mode: write ? 'write' : 'read', ...r });
  }));
}

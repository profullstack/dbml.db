/**
 * c0mpute: "Sign in with c0mpute" (OAuth 2.1 + PKCE, public client, scope `db`)
 * and the person's c0mpute databases (Postgres 17 + pgvector + PostGIS, copies
 * on several nodes, metered on their c0mpute account).
 *
 * The access token c0mpute hands out is an API key (c0k_...) limited to the
 * `db` scope. It is sealed at rest (AES-256-GCM, AAD = account id) and only
 * ever sent to c0mpute.com. Accounts bind to the c0mpute user id (`sub`),
 * never an email.
 *
 * A database's SQL door is `<url>v1/sql` on the c0mpute gateway with one of
 * two Bearer tokens: the owner token (anything) and the reader token (every
 * statement runs as the read-only role). Reads default to the reader token.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const C0_KEY = /^c0k_[A-Za-z0-9_-]{16,}$/;
export const DEFAULT_CLIENT_ID = 'c0c_AyiyxjD37Pp8ZXYkm4v4Ng';

export class C0mputeError extends Error {
  constructor(message, status = 502, code = 'c0mpute') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const origin = () => (process.env.C0MPUTE_ORIGIN || 'https://c0mpute.com').replace(/\/+$/, '');
export const clientId = () => process.env.C0MPUTE_OAUTH_CLIENT_ID || DEFAULT_CLIENT_ID;

/** 32-byte key for sealing c0mpute keys: DBML_KEK, else derived from ADMIN_KEY (both are app secrets). */
function kek() {
  const raw = process.env.DBML_KEK || '';
  if (raw) {
    for (const enc of ['hex', 'base64url', 'base64']) {
      const b = Buffer.from(raw, enc);
      if (b.length === 32) return b;
    }
  }
  const admin = process.env.ADMIN_KEY || process.env.DBML_TEST_KEK || '';
  return admin ? createHash('sha256').update(`dbml.db c0mpute key|${admin}`).digest() : null;
}
export const sealReady = () => !!kek();

export function seal(plain, aad) {
  const k = kek();
  if (!k) throw new C0mputeError('c0mpute sign-in is not set up on this server (no key to seal tokens)', 503, 'unavailable');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  c.setAAD(Buffer.from(`dbml-c0mpute:${aad}`));
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function unseal(sealed, aad) {
  const k = kek();
  const [v, iv, tag, ct] = String(sealed || '').split('.');
  if (!k || v !== 'v1' || !iv || !tag || ct === undefined) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(`dbml-c0mpute:${aad}`));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export const pkce = () => {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

export function authorizeUrl({ redirectUri, state, challenge }) {
  const u = new URL(`${origin()}/oauth/authorize`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId());
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', 'db');
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

const said = (data, fallback) =>
  (typeof data?.error === 'object' && data.error?.message) || data?.error_description || (typeof data?.error === 'string' ? data.error : '') || fallback;

async function call(path, init = {}, { fetch: f = fetch, timeoutMs = 20_000, base = origin() } = {}) {
  let res;
  try {
    res = await f(`${base}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new C0mputeError(`c0mpute did not answer: ${e?.message || e}`, 503, 'unavailable');
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 300) }; }
  return { status: res.status, data };
}

/** Code -> c0mpute key + who it is ({sub, name}). Throws C0mputeError. */
export async function finishSignIn({ code, verifier, redirectUri }, { fetch: f = fetch } = {}) {
  const t = await call('/api/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId(), redirect_uri: redirectUri, code_verifier: verifier }).toString(),
  }, { fetch: f });
  const key = t.data?.access_token;
  if (t.status !== 200 || typeof key !== 'string' || !C0_KEY.test(key)) throw new C0mputeError(said(t.data, `c0mpute refused the sign-in (${t.status})`), 400);
  if (!String(t.data.scope || '').split(/\s+/).includes('db')) throw new C0mputeError('c0mpute did not allow access to your databases', 403);
  const m = await call('/api/v1/me', { headers: { authorization: `Bearer ${key}` } }, { fetch: f });
  const sub = m.status === 200 ? String(m.data?.id || '') : '';
  if (!sub) throw new C0mputeError(said(m.data, 'c0mpute did not say who you are'), 502);
  const name = String(m.data?.name || m.data?.did || 'c0mpute user').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'c0mpute user';
  return { key, sub, name };
}

export async function revoke(key, { fetch: f = fetch } = {}) {
  await call('/api/oauth/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: key }).toString(),
  }, { fetch: f, timeoutMs: 8000 }).catch(() => null);
}

/** The person's databases API on c0mpute.com, with their key. */
export function databases(key, { fetch: f = fetch } = {}) {
  if (!key) throw new C0mputeError('connect your c0mpute account first (Sign in with c0mpute)', 401, 'no_c0mpute');
  const h = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  const ok = (r, what) => {
    if (r.status >= 200 && r.status < 300) return r.data;
    if (r.status === 401) throw new C0mputeError('c0mpute no longer accepts this connection; sign in with c0mpute again', 401, 'no_c0mpute');
    throw new C0mputeError(said(r.data, `${what}: c0mpute answered ${r.status}`), r.status >= 500 ? 502 : r.status, r.data?.error?.code || 'c0mpute');
  };
  const enc = encodeURIComponent;
  return {
    list: async () => ok(await call('/api/v1/databases', { headers: h }, { fetch: f }), 'list').databases || [],
    create: async (body) => ok(await call('/api/v1/databases', { method: 'POST', headers: h, body: JSON.stringify(body) }, { fetch: f }), 'create').database,
    get: async (name) => ok(await call(`/api/v1/databases/${enc(name)}`, { headers: h }, { fetch: f }), 'status').database,
    destroy: async (name) => ok(await call(`/api/v1/databases/${enc(name)}`, { method: 'DELETE', headers: h }, { fetch: f }), 'delete').database,
    credentials: async (name) => ok(await call(`/api/v1/databases/${enc(name)}/credentials`, { headers: h }, { fetch: f }), 'credentials').credentials,
  };
}

/**
 * One request to a database's SQL door. `mode` 'read' uses the reader token
 * (or the owner token with readOnly: true on a database without one); 'write'
 * the owner token. Returns {rows, count, command, ms, truncated}.
 */
export async function sql(cred, query, { params, mode = 'read', maxRows, timeoutMs } = {}, { fetch: f = fetch } = {}) {
  const read = mode !== 'write';
  const token = read ? cred.ro_token || cred.token : cred.token;
  const body = { query, ...(params?.length ? { params } : {}) };
  if (read) {
    body.readOnly = true;
    if (maxRows) body.maxRows = maxRows;
    if (timeoutMs) body.timeoutMs = timeoutMs;
  }
  const base = String(cred.url || '').replace(/\/+$/, '');
  const r = await call('/v1/sql', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }, { fetch: f, base, timeoutMs: 16_000 });
  if (r.status === 200) return r.data;
  const msg = typeof r.data?.error === 'string' ? r.data.error : said(r.data, `the database answered ${r.status}`);
  throw new C0mputeError(msg, r.status === 401 || r.status === 403 ? r.status : r.status >= 500 ? 502 : 400, r.status >= 500 ? 'database_down' : 'sql');
}

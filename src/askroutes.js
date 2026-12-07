/**
 * Routes for Ask (pay as you go AI answers), top-ups and the operator API.
 *
 *   GET  /ask/<token>        personal link: signs in (cookie) and shows the page
 *   GET  /ask                the page for a signed-in browser
 *   POST /api/signup         {name?} -> {link}: a new account and personal link (self-serve)
 *   GET  /api/me             name, balance, price, history, last schema
 *   POST /api/ask            {question, schema} -> {id}; answered in the background
 *   GET  /api/ask/<id>       {status, answer, error, change, elapsed_ms}; change = the checked schema after a change request
 *   POST /api/topup          {amount: 5|10|20} -> {url} CoinPay hosted checkout
 *   GET  /topup/return       CoinPay sends the buyer back here
 *   POST /hooks/coinpay      CoinPay webhook (signed): credits paid top-ups
 *   /admin/api/*             operator API, Authorization: Bearer $ADMIN_KEY
 *
 *   GET  /signin             -> Sign in with CoinPay (also signup: first sign-in makes the account)
 *   GET  /auth/coinpay       start CoinPay OAuth 2.1 (PKCE); /auth/coinpay/callback finishes it
 *   GET|POST /signout        drop this browser's session
 *
 * CoinPay accounts bind by `sub` only, never by email (CoinPay never verifies it).
 * Passwords and password resets live at CoinPay; dbml.db stores none.
 *
 * Auth for a person is the personal token: in the link, a cookie, or a Bearer
 * header. Only its SHA-256 is stored.
 */
import { timingSafeEqual, createHash } from 'node:crypto';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  exchangeCoinPayCode, fetchCoinPayUserinfo, generateCoinPayPkcePair, generateCoinPayState, getCoinPayAuthorizeUrl, validateCoinPayState,
} from '@profullstack/stack/coinpay';
import { CoinPay, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard';
import { FREE_PER_DAY, PRICE_CENTS, changeOf, freeLeft, startAsk } from './ask.js';
import { askPage, askSignedOut } from './askpage.js';
import { SITE } from './pages.js';
import {
  accountBySub, accountByToken, costReport, createAccount, createCoinpayAccount, createSession, deleteSession, linkSub, createTopup, creditTopup, getAccount, getQuestion, grantCredit,
  backupBytes, history, listAccounts, pendingTopups, reissueToken, revokeToken, startQuestion, topupBySession, workingQuestion,
} from './store.js';

const COOKIE = 'dbml_ask';
const TOPUP_AMOUNTS = [5, 10, 20];

export function tokenFrom(c) {
  const auth = c.req.header('authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  return m ? m[1] : getCookie(c, COOKIE) || null;
}
export const me = (c) => accountByToken(tokenFrom(c));

export function remember(c, token) {
  setCookie(c, COOKIE, token, { path: '/', httpOnly: true, secure: SITE.startsWith('https:'), sameSite: 'Lax', maxAge: 400 * 86400 });
}

/* ---------------------------------------------------- sign in with CoinPay -- */

const STATE_COOKIE = 'dbml_oauth';
const oauthReady = () => !!(process.env.COINPAY_OAUTH_CLIENT_ID && process.env.COINPAY_OAUTH_CLIENT_SECRET);
const oauthIssuer = () => (process.env.COINPAY_OAUTH_ISSUER || 'https://coinpayportal.com').replace(/\/$/, '');
const redirectUri = () => `${SITE}auth/coinpay/callback`;
/** Only same-site paths, so `next` can never send someone off-site. */
export const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s\\]*$/.test(n) ? n : '/playground/');
export const withParam = (path, k, v) => `${path}${path.includes('?') ? '&' : '?'}${k}=${encodeURIComponent(v)}`;

const coinpayReady = () => !!(process.env.COINPAY_API_KEY && process.env.COINPAY_WEBHOOK_SECRET);
const coinpay = () => new CoinPay({
  token: process.env.COINPAY_API_KEY,
  base: (process.env.COINPAY_API_URL || 'https://coinpayportal.com').replace(/\/api\/?$/, '').replace(/\/$/, ''),
});

const sessionPaid = (s) => !!s && (!!s.paidAt || /^(paid|complete|completed|succeeded|confirmed)$/i.test(String(s.status || '')));

/** Look at a pending top-up's session and credit it if it is paid (webhook backup). */
async function settleIfPaid(sessionId) {
  try {
    const s = await coinpay().checkoutSession(sessionId);
    if (sessionPaid(s)) return creditTopup(sessionId);
  } catch (e) {
    console.error('checkout session check failed', sessionId, String(e?.message || e).slice(0, 200));
  }
  return false;
}

/** The caller's IP: the first X-Forwarded-For hop (pit.world relay + c0mpute gateway). */
const ipOf = (c) => (c.req.header('x-forwarded-for') || '').split(',')[0].trim() || null;

function renderFor(c, account, notice = '') {
  return c.html(askPage({
    account, questions: history(account.id), priceCents: PRICE_CENTS(), notice, topups: coinpayReady(),
    freeLeft: freeLeft(account, ipOf(c)), freePerDay: FREE_PER_DAY(),
  }));
}

function adminOk(c) {
  const key = process.env.ADMIN_KEY;
  const m = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') || '');
  if (!key || !m) return false;
  const a = createHash('sha256').update(m[1]).digest();
  const b = createHash('sha256').update(key).digest();
  return timingSafeEqual(a, b);
}

const link = (token) => `${SITE}ask/${token}`;

/** New accounts per caller IP (first X-Forwarded-For hop) per hour. */
const signups = new Map();
function signupAllowed(c) {
  const ip = (c.req.header('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  const now = Date.now();
  const hits = (signups.get(ip) || []).filter((t) => now - t < 3600_000);
  if (hits.length >= Number(process.env.SIGNUPS_PER_HOUR || 5)) return false;
  hits.push(now);
  signups.set(ip, hits);
  if (signups.size > 10000) signups.clear();
  return true;
}

export function mountAuth(app, { fetch: fetchImpl } = {}) {
  app.get('/signin', (c) => c.redirect(`/auth/coinpay?next=${encodeURIComponent(safeNext(c.req.query('next')))}`, 302));

  app.get('/auth/coinpay', (c) => {
    const next = safeNext(c.req.query('next'));
    if (!oauthReady()) return c.redirect(withParam(next, 'signin_error', 'Sign-in with CoinPay is not set up yet.'), 302);
    const state = generateCoinPayState();
    const { codeVerifier, codeChallenge } = generateCoinPayPkcePair();
    setCookie(c, STATE_COOKIE, Buffer.from(JSON.stringify({ state, codeVerifier, next })).toString('base64url'), {
      path: '/auth/coinpay', httpOnly: true, secure: SITE.startsWith('https:'), sameSite: 'Lax', maxAge: 600,
    });
    c.header('cache-control', 'no-store');
    return c.redirect(getCoinPayAuthorizeUrl({
      clientId: process.env.COINPAY_OAUTH_CLIENT_ID, redirectUri: redirectUri(), state, codeChallenge,
      issuer: oauthIssuer(), scopes: ['openid', 'profile'],
    }), 302);
  });

  app.get('/auth/coinpay/callback', async (c) => {
    let saved = {};
    try { saved = JSON.parse(Buffer.from(getCookie(c, STATE_COOKIE) || '', 'base64url').toString()); } catch { saved = {}; }
    deleteCookie(c, STATE_COOKIE, { path: '/auth/coinpay' });
    c.header('cache-control', 'no-store');
    const next = safeNext(saved.next);
    const fail = (msg) => c.redirect(withParam(next, 'signin_error', msg), 302);
    if (!oauthReady()) return fail('Sign-in with CoinPay is not set up yet.');
    if (c.req.query('error')) return fail('CoinPay sign-in was cancelled.');
    const code = c.req.query('code');
    if (!code || !validateCoinPayState(c.req.query('state'), saved.state)) return fail('That sign-in link expired. Please try again.');
    let claims;
    try {
      const tokens = await exchangeCoinPayCode({
        code, redirectUri: redirectUri(), clientId: process.env.COINPAY_OAUTH_CLIENT_ID, clientSecret: process.env.COINPAY_OAUTH_CLIENT_SECRET,
        codeVerifier: saved.codeVerifier, issuer: oauthIssuer(), ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      claims = await fetchCoinPayUserinfo({ accessToken: tokens.access_token, issuer: oauthIssuer(), ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    } catch (e) {
      console.error('coinpay sign-in failed', String(e?.message || e).slice(0, 200));
      return fail('CoinPay sign-in did not finish. Please try again.');
    }
    const sub = String(claims?.sub || '');
    if (!sub) return fail('CoinPay did not say who you are. Please try again.');
    // Bind by sub only. A browser already signed in (personal link) links CoinPay to that account.
    let account = accountBySub(sub);
    const current = me(c);
    if (!account && current && !current.has_coinpay && linkSub(current.id, sub)) account = accountBySub(sub);
    if (!account) {
      const name = String(claims.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'CoinPay user';
      account = createCoinpayAccount(sub, name, Math.max(0, Math.trunc(Number(process.env.SIGNUP_CREDIT_CENTS || 0))));
    }
    const old = tokenFrom(c);
    if (old && current && current.id !== account.id) deleteSession(old);
    remember(c, createSession(account.id));
    return c.redirect(next, 302);
  });

  const signout = (c) => {
    deleteSession(tokenFrom(c));
    deleteCookie(c, COOKIE, { path: '/' });
    c.header('cache-control', 'no-store');
    return c.req.method === 'GET' ? c.redirect(safeNext(c.req.query('next')), 302) : c.json({ ok: true });
  };
  app.get('/signout', signout);
  app.post('/signout', signout);
  app.post('/api/signout', signout);
}

export function mountAsk(app) {
  app.get('/ask', (c) => {
    const account = me(c);
    return account ? renderFor(c, account) : c.html(askSignedOut());
  });

  app.get('/ask/:token', (c) => {
    const token = c.req.param('token');
    const account = accountByToken(token);
    if (!account) return c.html(askSignedOut(), 404);
    remember(c, token);
    c.header('cache-control', 'no-store');
    return renderFor(c, account);
  });

  app.post('/api/signup', async (c) => {
    if (me(c)) return c.json({ error: 'You already have an account in this browser.', signed_in: true }, 409);
    if (!signupAllowed(c)) return c.json({ error: 'Too many new accounts from here. Please try again in an hour.' }, 429);
    const b = await c.req.json().catch(() => ({}));
    const name = String(b?.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'dbml.db user';
    const { account, token } = createAccount(name, Math.max(0, Math.trunc(Number(process.env.SIGNUP_CREDIT_CENTS || 0))));
    remember(c, token);
    return c.json({ link: link(token), name: account.name, balance_cents: account.balance_cents, price_cents: PRICE_CENTS() }, 201);
  });

  app.get('/api/me', (c) => {
    const account = me(c);
    if (!account) return c.json({ error: 'not signed in' }, 401);
    return c.json({
      id: account.id,
      name: account.name,
      coinpay: !!account.has_coinpay,
      c0mpute: account.has_c0mpute ? { connected: true, name: account.c0mpute_name || null } : null,
      balance_cents: account.balance_cents,
      price_cents: PRICE_CENTS(),
      last_schema: account.last_schema,
      history: history(account.id),
    });
  });

  app.post('/api/ask', async (c) => {
    const account = me(c);
    if (!account) return c.json({ error: 'Your sign-in link did not work. Please open your personal link again.' }, 401);
    let body;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Something went wrong sending the question. Please try again.' }, 400);
    }
    const r = startAsk(account, body?.question, body?.schema, { ip: ipOf(c) });
    if (r.error) return c.json({ error: r.error }, r.status);
    const { id } = r;
    return c.json({ id, status: 'working' }, 202);
  });

  app.get('/api/ask/:id', (c) => {
    const account = me(c);
    if (!account) return c.json({ error: 'not signed in' }, 401);
    const q = getQuestion(c.req.param('id'));
    if (!q || q.account_id !== account.id) return c.json({ error: 'not found' }, 404);
    return c.json({
      id: q.id,
      status: q.status,
      answer: q.answer,
      error: q.error,
      // A schema change the dbadmin made: {dbml (checked valid), lines (what changed), mode, suggested?}.
      change: changeOf(q),
      charged_cents: q.charged_cents,
      elapsed_ms: (q.finished_at || Date.now()) - q.created_at,
      balance_cents: getAccount(account.id).balance_cents,
    });
  });

  app.post('/api/topup', async (c) => {
    const account = me(c);
    if (!account) return c.json({ error: 'Your sign-in link did not work. Please open your personal link again.' }, 401);
    if (!coinpayReady()) return c.json({ error: 'Adding money is not switched on yet. Please ask Anthony.' }, 503);
    let amount;
    try {
      amount = Number((await c.req.json())?.amount);
    } catch {
      amount = NaN;
    }
    if (!TOPUP_AMOUNTS.includes(amount)) return c.json({ error: `Pick one of: ${TOPUP_AMOUNTS.map((a) => '$' + a).join(', ')}` }, 400);
    try {
      const session = await coinpay().createCheckoutSession({
        amount,
        description: `dbml.db Ask balance: add $${amount}`,
        customerEmail: `account-${account.id.slice(0, 8)}@users.dbml.db.pit.world`,
        accountId: account.id,
        property: new URL(SITE).host,
        metadata: { account_id: account.id, kind: 'ask-topup', cents: amount * 100 },
        successUrl: `${SITE}topup/return?session={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${SITE}ask`,
      });
      createTopup(account.id, amount * 100, session.id);
      return c.json({ url: session.url, checkout_session_id: session.id });
    } catch (e) {
      console.error('checkout session failed', String(e?.message || e).slice(0, 300));
      return c.json({ error: 'The payment page did not open. Please try again in a minute.' }, 502);
    }
  });

  app.get('/topup/return', async (c) => {
    const sessionId = c.req.query('session') || '';
    const t = sessionId ? topupBySession(sessionId) : null;
    let notice = '';
    if (t) {
      if (t.status !== 'paid') await settleIfPaid(sessionId);
      const now = topupBySession(sessionId);
      notice = now.status === 'paid'
        ? `Thank you. ${'$' + (now.amount_cents / 100).toFixed(2)} was added to your balance.`
        : 'Thank you. Your payment is on its way. Your balance goes up as soon as it arrives; reload this page in a few minutes.';
    }
    const account = me(c) || (t ? getAccount(t.account_id) : null);
    if (!account || (me(c) && t && me(c).id !== t.account_id)) return c.redirect('/ask');
    if (!me(c)) return c.redirect('/ask');
    return renderFor(c, account, notice);
  });

  app.post('/hooks/coinpay', async (c) => {
    const raw = await c.req.text();
    const secret = process.env.COINPAY_WEBHOOK_SECRET;
    if (!secret || !verifyWebhook(raw, c.req.header('x-coinpay-signature'), secret)) return c.json({ error: 'bad signature' }, 401);
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: 'bad json' }, 400);
    }
    const ev = readWebhook(payload);
    if (ev.paid && ev.checkoutSessionId && topupBySession(ev.checkoutSessionId)) {
      const credited = creditTopup(ev.checkoutSessionId);
      console.log('coinpay webhook', ev.type, ev.checkoutSessionId, credited ? 'credited' : 'already credited');
    }
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------- operator --
  app.use('/admin/api/*', async (c, next) => {
    if (!adminOk(c)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });
  app.get('/admin/api/accounts', (c) => c.json(listAccounts()));
  app.post('/admin/api/accounts', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const name = String(b.name || '').trim();
    if (!name) return c.json({ error: 'name is required' }, 400);
    const { account, token } = createAccount(name, Math.max(0, Math.trunc(Number(b.credit_cents || 0))));
    return c.json({ account, link: link(token) }, 201);
  });
  app.post('/admin/api/accounts/:id/credit', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const cents = Math.trunc(Number(b.cents));
    if (!Number.isFinite(cents) || cents === 0) return c.json({ error: 'cents is required (negative to take back)' }, 400);
    if (!getAccount(c.req.param('id'))) return c.json({ error: 'not found' }, 404);
    grantCredit(c.req.param('id'), cents, b.ref ? String(b.ref) : undefined);
    return c.json({ account: getAccount(c.req.param('id')) });
  });
  app.post('/admin/api/accounts/:id/link', (c) => {
    const token = reissueToken(c.req.param('id'));
    return token ? c.json({ link: link(token), note: 'the old link no longer works' }) : c.json({ error: 'not found' }, 404);
  });
  // An extra sign-in for an account (a session of its own): its personal link and other sessions keep working.
  // For operator checks on a real account; end it with POST /api/signout, Bearer that token.
  app.post('/admin/api/accounts/:id/session', (c) => {
    if (!getAccount(c.req.param('id'))) return c.json({ error: 'not found' }, 404);
    return c.json({ token: createSession(c.req.param('id')), note: 'an extra session; POST /api/signout with it as the Bearer token ends it' }, 201);
  });
  app.post('/admin/api/accounts/:id/revoke', (c) => (revokeToken(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)));
  app.post('/admin/api/topups/:session/settle', async (c) => c.json({ credited: await settleIfPaid(c.req.param('session')) }));
  app.get('/admin/api/costs', (c) => c.json(costReport()));
  app.get('/admin/api/backup', (c) => {
    const bytes = backupBytes();
    if (!bytes) return c.json({ error: 'no database file' }, 404);
    return c.body(bytes, 200, { 'content-type': 'application/vnd.sqlite3', 'content-disposition': 'attachment; filename="dbml-db.sqlite"' });
  });
  app.get('/admin/api/accounts/:id/pending-topups', (c) => c.json(pendingTopups(c.req.param('id'))));
}

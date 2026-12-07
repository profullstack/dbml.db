/**
 * Accounts, prepaid balances, questions and top-ups, in one SQLite file
 * (node:sqlite). On c0mpute Apps the file lives in /data, the app's state
 * directory, which the network snapshots and restores across redeploys.
 *
 * Money is integer US cents. Every balance change goes through the ledger
 * with a unique (reason, ref), so a webhook delivered twice credits once.
 */
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

let db = null;

export function openStore(path = process.env.DB_PATH || './data/dbml.db') {
  if (db) return db;
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT UNIQUE,
      balance_cents INTEGER NOT NULL DEFAULT 0,
      last_schema TEXT,
      created_at INTEGER NOT NULL,
      token_issued_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      question TEXT NOT NULL,
      schema_text TEXT,
      status TEXT NOT NULL,
      answer TEXT,
      error TEXT,
      charged_cents INTEGER NOT NULL DEFAULT 0,
      provider TEXT,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cost_microusd INTEGER,
      ms INTEGER,
      created_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS questions_account ON questions(account_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS topups (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      amount_cents INTEGER NOT NULL,
      checkout_session_id TEXT UNIQUE,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      credited_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      delta_cents INTEGER NOT NULL,
      reason TEXT NOT NULL,
      ref TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (reason, ref)
    );
  `);
  // Free daily questions (ASK_FREE_PER_DAY): which questions were free, and from what IP.
  for (const col of ['free INTEGER NOT NULL DEFAULT 0', 'ip TEXT']) {
    try {
      db.exec(`ALTER TABLE questions ADD COLUMN ${col}`);
    } catch (e) {
      if (!/duplicate column/i.test(String(e?.message))) throw e;
    }
  }
  // A schema change the dbadmin made (checked DBML + what changed), as JSON.
  try {
    db.exec(`ALTER TABLE questions ADD COLUMN change_json TEXT`);
  } catch (e) {
    if (!/duplicate column/i.test(String(e?.message))) throw e;
  }
  // Sign in with CoinPay: accounts bind to the CoinPay `sub` only, never the email (CoinPay never verifies it).
  try {
    db.exec(`ALTER TABLE accounts ADD COLUMN coinpay_sub TEXT`);
  } catch (e) {
    if (!/duplicate column/i.test(String(e?.message))) throw e;
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS accounts_coinpay_sub ON accounts(coinpay_sub) WHERE coinpay_sub IS NOT NULL;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id);
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS questions_free_ip ON questions(ip, created_at) WHERE free = 1`);
  // Sign in with c0mpute: bind to the c0mpute user id (sub); the db-scoped key is sealed (src/c0mpute.js).
  for (const col of ['c0mpute_sub TEXT', 'c0mpute_key TEXT', 'c0mpute_name TEXT']) {
    try {
      db.exec(`ALTER TABLE accounts ADD COLUMN ${col}`);
    } catch (e) {
      if (!/duplicate column/i.test(String(e?.message))) throw e;
    }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS accounts_c0mpute_sub ON accounts(c0mpute_sub) WHERE c0mpute_sub IS NOT NULL`);
  // A question still "working" when the process starts died with the last
  // process. It was never charged; say so plainly.
  db.prepare(`UPDATE questions SET status = 'failed', error = ?, finished_at = ? WHERE status = 'working'`)
    .run('The service restarted while working on this question. You were not charged. Please ask again.', Date.now());
  return db;
}

export function closeStore() {
  db?.close();
  db = null;
}

const store = () => db || openStore();
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

function tx(fn) {
  const d = store();
  d.exec('BEGIN IMMEDIATE');
  try {
    const out = fn(d);
    d.exec('COMMIT');
    return out;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}

/** Apply a balance change once per (reason, ref). Returns true when it applied. */
function applyLedger(d, accountId, delta, reason, ref) {
  const r = d.prepare(`INSERT OR IGNORE INTO ledger (account_id, delta_cents, reason, ref, created_at) VALUES (?,?,?,?,?)`)
    .run(accountId, delta, reason, ref, Date.now());
  if (!r.changes) return false;
  d.prepare(`UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?`).run(delta, accountId);
  return true;
}

export function createAccount(name, creditCents = 0) {
  const token = newToken();
  const id = randomUUID();
  tx((d) => {
    d.prepare(`INSERT INTO accounts (id, name, token_hash, balance_cents, created_at, token_issued_at) VALUES (?,?,?,0,?,?)`)
      .run(id, String(name).slice(0, 80), hashToken(token), Date.now(), Date.now());
    if (creditCents > 0) applyLedger(d, id, creditCents, 'grant', `create:${id}`);
  });
  return { account: getAccount(id), token };
}

/** New personal link; the old one stops working at once. */
export function reissueToken(id) {
  const token = newToken();
  const r = store().prepare(`UPDATE accounts SET token_hash = ?, token_issued_at = ? WHERE id = ?`).run(hashToken(token), Date.now(), id);
  return r.changes ? token : null;
}

/** Turn the personal link off without issuing a new one. */
export function revokeToken(id) {
  return store().prepare(`UPDATE accounts SET token_hash = NULL WHERE id = ?`).run(id).changes > 0;
}

export function grantCredit(id, cents, ref = randomUUID()) {
  return tx((d) => applyLedger(d, id, Math.trunc(cents), 'grant', ref));
}

export function getAccount(id) {
  return store().prepare(`SELECT id, name, balance_cents, last_schema, created_at, token_issued_at, token_hash IS NOT NULL AS has_link, coinpay_sub IS NOT NULL AS has_coinpay,
    c0mpute_sub IS NOT NULL AS has_c0mpute, c0mpute_name FROM accounts WHERE id = ?`).get(id) || null;
}

export function accountByToken(token) {
  if (!token || typeof token !== 'string' || token.length < 20) return null;
  const h = hashToken(token);
  const row = store().prepare(`SELECT id FROM accounts WHERE token_hash = ?`).get(h)
    || store().prepare(`SELECT account_id AS id FROM sessions WHERE token_hash = ?`).get(h);
  return row ? getAccount(row.id) : null;
}

/** A browser session (separate from the personal link, so signing in elsewhere never rotates the link). */
export function createSession(accountId) {
  const token = newToken();
  store().prepare(`INSERT INTO sessions (token_hash, account_id, created_at) VALUES (?,?,?)`).run(hashToken(token), accountId, Date.now());
  return token;
}

/** Sign out: drops a session token. A personal-link token is left alone (only the cookie goes). */
export function deleteSession(token) {
  if (!token) return false;
  return store().prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token)).changes > 0;
}

export function accountBySub(sub) {
  if (!sub) return null;
  const row = store().prepare(`SELECT id FROM accounts WHERE coinpay_sub = ?`).get(String(sub));
  return row ? getAccount(row.id) : null;
}

/** First CoinPay sign-in: a new account bound to the sub, no personal link. */
export function createCoinpayAccount(sub, name, creditCents = 0) {
  const id = randomUUID();
  tx((d) => {
    d.prepare(`INSERT INTO accounts (id, name, token_hash, balance_cents, created_at, coinpay_sub) VALUES (?,?,NULL,0,?,?)`)
      .run(id, String(name || 'dbml.db user').slice(0, 80), Date.now(), String(sub));
    if (creditCents > 0) applyLedger(d, id, creditCents, 'grant', `create:${id}`);
  });
  return getAccount(id);
}

/** Link CoinPay to the account the browser is already signed in to. False if either side is taken. */
export function linkSub(accountId, sub) {
  try {
    return store().prepare(`UPDATE accounts SET coinpay_sub = ? WHERE id = ? AND coinpay_sub IS NULL`).run(String(sub), accountId).changes > 0;
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) return false;
    throw e;
  }
}

export function accountByC0mputeSub(sub) {
  if (!sub) return null;
  const row = store().prepare(`SELECT id FROM accounts WHERE c0mpute_sub = ?`).get(String(sub));
  return row ? getAccount(row.id) : null;
}

/** First c0mpute sign-in: a new account bound to the c0mpute user id, no personal link. */
export function createC0mputeAccount(sub, name, creditCents = 0) {
  const id = randomUUID();
  tx((d) => {
    d.prepare(`INSERT INTO accounts (id, name, token_hash, balance_cents, created_at, c0mpute_sub, c0mpute_name) VALUES (?,?,NULL,0,?,?,?)`)
      .run(id, String(name || 'dbml.db user').slice(0, 80), Date.now(), String(sub), String(name || '').slice(0, 80));
    if (creditCents > 0) applyLedger(d, id, creditCents, 'grant', `create:${id}`);
  });
  return getAccount(id);
}

/** Link c0mpute to the account the browser is signed in to. False if either side is taken. */
export function linkC0mpute(accountId, sub) {
  try {
    return store().prepare(`UPDATE accounts SET c0mpute_sub = ? WHERE id = ? AND c0mpute_sub IS NULL`).run(String(sub), accountId).changes > 0;
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) return false;
    throw e;
  }
}

/** The sealed c0mpute key and its display name (set on every sign-in, so a re-sign-in heals a revoked key). */
export function setC0mputeKey(accountId, sealedKey, name) {
  store().prepare(`UPDATE accounts SET c0mpute_key = ?, c0mpute_name = ? WHERE id = ?`).run(sealedKey, String(name || '').slice(0, 80), accountId);
}

export function c0mputeKeySealed(accountId) {
  return store().prepare(`SELECT c0mpute_key FROM accounts WHERE id = ?`).get(accountId)?.c0mpute_key || null;
}

/** Disconnect: forget the key and the binding. */
export function unlinkC0mpute(accountId) {
  store().prepare(`UPDATE accounts SET c0mpute_key = NULL, c0mpute_sub = NULL, c0mpute_name = NULL WHERE id = ?`).run(accountId);
}

export function listAccounts() {
  return store().prepare(`SELECT id, name, balance_cents, created_at, token_hash IS NOT NULL AS has_link,
    (SELECT COUNT(*) FROM questions q WHERE q.account_id = a.id) AS questions FROM accounts a ORDER BY created_at`).all();
}

export function history(accountId, limit = 200) {
  return store().prepare(`SELECT id, question, schema_text, status, answer, error, charged_cents, created_at, finished_at, change_json IS NOT NULL AS changed
    FROM questions WHERE account_id = ? ORDER BY created_at DESC LIMIT ?`).all(accountId, limit);
}

export function workingQuestion(accountId) {
  return store().prepare(`SELECT id FROM questions WHERE account_id = ? AND status = 'working'`).get(accountId) || null;
}

/** Start of the current UTC day, in ms: free questions reset at midnight UTC. */
export const utcDayStart = (now = Date.now()) => now - (now % 86_400_000);

/** Free questions used today (failed ones give the question back), by account and by IP. */
export function freeUsedToday(accountId, ip, now = Date.now()) {
  const since = utcDayStart(now);
  const d = store();
  const byAccount = d.prepare(`SELECT COUNT(*) AS n FROM questions WHERE account_id = ? AND free = 1 AND status != 'failed' AND created_at >= ?`)
    .get(accountId, since).n;
  const byIp = ip
    ? d.prepare(`SELECT COUNT(*) AS n FROM questions WHERE ip = ? AND free = 1 AND status != 'failed' AND created_at >= ?`).get(ip, since).n
    : 0;
  return { byAccount, byIp };
}

export function startQuestion(accountId, question, schemaText, { free = false, ip = null } = {}) {
  const id = randomUUID();
  tx((d) => {
    d.prepare(`INSERT INTO questions (id, account_id, question, schema_text, status, created_at, free, ip) VALUES (?,?,?,?, 'working', ?, ?, ?)`)
      .run(id, accountId, question, schemaText || null, Date.now(), free ? 1 : 0, ip || null);
    if (schemaText && schemaText.trim()) d.prepare(`UPDATE accounts SET last_schema = ? WHERE id = ?`).run(schemaText, accountId);
  });
  return id;
}

export function getQuestion(id) {
  return store().prepare(`SELECT * FROM questions WHERE id = ?`).get(id) || null;
}

/** A good answer: store it and charge once. */
export function finishQuestion(id, { answer, provider, model, inputTokens, outputTokens, costMicroUsd, ms, priceCents, change = null }) {
  return tx((d) => {
    const q = d.prepare(`SELECT account_id, status FROM questions WHERE id = ?`).get(id);
    if (!q || q.status !== 'working') return false;
    const charged = applyLedger(d, q.account_id, -priceCents, 'answer', id) ? priceCents : 0;
    d.prepare(`UPDATE questions SET status = 'answered', answer = ?, provider = ?, model = ?, input_tokens = ?, output_tokens = ?,
      cost_microusd = ?, ms = ?, charged_cents = ?, finished_at = ?, change_json = ? WHERE id = ?`)
      .run(answer, provider, model, inputTokens ?? null, outputTokens ?? null, costMicroUsd ?? null, ms, charged, Date.now(), change ? JSON.stringify(change) : null, id);
    // A change that was made (not merely suggested) is the person's schema now: the Ask page prefills it.
    if (change?.dbml && !change.suggested) d.prepare(`UPDATE accounts SET last_schema = ? WHERE id = ?`).run(change.dbml, q.account_id);
    return true;
  });
}

/** A failed answer: never charged. `answer` may carry the checker's exact output. */
export function failQuestion(id, { error, answer = null, ms }) {
  store().prepare(`UPDATE questions SET status = 'failed', error = ?, answer = ?, ms = ?, finished_at = ? WHERE id = ? AND status = 'working'`)
    .run(error, answer, ms ?? null, Date.now(), id);
}

export function createTopup(accountId, amountCents, checkoutSessionId) {
  const id = randomUUID();
  store().prepare(`INSERT INTO topups (id, account_id, amount_cents, checkout_session_id, status, created_at) VALUES (?,?,?,?, 'pending', ?)`)
    .run(id, accountId, amountCents, checkoutSessionId, Date.now());
  return id;
}

export function topupBySession(sessionId) {
  return store().prepare(`SELECT * FROM topups WHERE checkout_session_id = ?`).get(sessionId) || null;
}

/** Credit a paid top-up exactly once. Returns true when this call credited it. */
export function creditTopup(sessionId) {
  return tx((d) => {
    const t = d.prepare(`SELECT * FROM topups WHERE checkout_session_id = ?`).get(sessionId);
    if (!t) return false;
    const applied = applyLedger(d, t.account_id, t.amount_cents, 'topup', sessionId);
    d.prepare(`UPDATE topups SET status = 'paid', credited_at = COALESCE(credited_at, ?) WHERE id = ?`).run(Date.now(), t.id);
    return applied;
  });
}

export function pendingTopups(accountId) {
  return store().prepare(`SELECT checkout_session_id, amount_cents, created_at FROM topups WHERE account_id = ? AND status = 'pending' AND created_at > ?`)
    .all(accountId, Date.now() - 2 * 86400_000);
}

export function costReport() {
  return store().prepare(`SELECT provider, model, COUNT(*) AS answers, SUM(charged_cents) AS charged_cents,
    SUM(cost_microusd) AS cost_microusd, AVG(ms) AS avg_ms, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
    FROM questions WHERE status = 'answered' GROUP BY provider, model`).all();
}

/** A consistent copy of the whole database, for an off-node backup. */
export function backupBytes() {
  const path = process.env.DB_PATH || './data/dbml.db';
  if (path === ':memory:') return null;
  // The OS temp dir, not /data: on some holders /data is not writable by the app user for new files
  // (2026-12-03: every backup failed with "unable to open database").
  const tmp = join(tmpdir(), `dbml-backup-${process.pid}-${Date.now()}.sqlite`);
  rmSync(tmp, { force: true });
  store().exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  try {
    return readFileSync(tmp);
  } finally {
    rmSync(tmp, { force: true });
  }
}

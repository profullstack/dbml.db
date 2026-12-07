#!/usr/bin/env node
/**
 * Operator CLI for dbml.db Ask accounts. Talks to the live admin API.
 *
 *   DBML_ADMIN_KEY=... node bin/admin.js create "Brian" --credit 1000   # cents; prints the personal link
 *   node bin/admin.js list
 *   node bin/admin.js credit <account-id> 500                           # cents (negative takes back)
 *   node bin/admin.js link <account-id>                                 # new link, old one stops working
 *   node bin/admin.js revoke <account-id>                               # link off, no new one
 *   node bin/admin.js session <account-id>                              # an extra sign-in token; the link keeps working
 *   node bin/admin.js costs                                             # answers and real cost by provider
 *   node bin/admin.js backup <file>                                     # download the whole SQLite database
 *
 * DBML_ADMIN_KEY is ADMIN_KEY from the vault profullstack/dbml-db--prod.
 * DBML_API defaults to https://dbml.db.pit.world.
 */
const API = (process.env.DBML_API || 'https://dbml.db.pit.world').replace(/\/$/, '');
const KEY = process.env.DBML_ADMIN_KEY;

async function call(method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const [cmd, a, b, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const all = [a, b, ...rest];
  const i = all.indexOf(`--${name}`);
  return i >= 0 ? all[i + 1] : undefined;
};

try {
  if (!KEY) throw new Error('set DBML_ADMIN_KEY (ADMIN_KEY in vault profullstack/dbml-db--prod)');
  let out;
  if (cmd === 'create') out = await call('POST', '/admin/api/accounts', { name: a, credit_cents: Number(flag('credit') || 0) });
  else if (cmd === 'list') out = await call('GET', '/admin/api/accounts');
  else if (cmd === 'credit') out = await call('POST', `/admin/api/accounts/${a}/credit`, { cents: Number(b) });
  else if (cmd === 'link') out = await call('POST', `/admin/api/accounts/${a}/link`);
  else if (cmd === 'revoke') out = await call('POST', `/admin/api/accounts/${a}/revoke`);
  else if (cmd === 'session') out = await call('POST', `/admin/api/accounts/${a}/session`);
  else if (cmd === 'costs') out = await call('GET', '/admin/api/costs');
  else if (cmd === 'backup') {
    const r = await fetch(`${API}/admin/api/backup`, { headers: { authorization: `Bearer ${KEY}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { writeFileSync } = await import('node:fs');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.subarray(0, 15).toString() !== 'SQLite format 3') throw new Error('not a SQLite file');
    writeFileSync(a || 'dbml-db.sqlite', buf, { mode: 0o600 });
    out = { saved: a || 'dbml-db.sqlite', bytes: buf.length };
  }
  else {
    console.log('usage: admin.js create <name> [--credit cents] | list | credit <id> <cents> | link <id> | revoke <id> | session <id> | costs | backup <file>');
    process.exit(2);
  }
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error(`admin: ${e.message}`);
  process.exit(1);
}

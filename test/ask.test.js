import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.DB_PATH = ':memory:';
process.env.ASK_RETRY_DELAY_MS = '0';
process.env.ADMIN_KEY = 'test-admin-key-123456';
process.env.COINPAY_WEBHOOK_SECRET = 'whsec_test';
process.env.COINPAY_API_KEY = 'cp_test';
// These tests cover the paid path; the free daily allowance is in free.test.js.
process.env.ASK_FREE_PER_DAY = '0';

const { app } = await import('../src/app.js');
const { setAi, ground, readSchema, buildPrompt, dialectIn } = await import('../src/ask.js');
const { createTopup, getAccount } = await import('../src/store.js');
const { fromSql, looksLikeDbml } = await import('../src/dbml.js');
const { LOOKS_LIKE_DBML_JS, SAMPLE, SQL_SAMPLE } = await import('../src/pages.js');

const SCHEMA = `Table users {
  id int [pk]
  email varchar
}
Table orders {
  id int [pk]
  user_id int [ref: > users.id]
}`;

let calls = 0;
let mode = 'ok';
let lastReq = null;
setAi({
  async streamText(req) {
    calls++;
    lastReq = req;
    if (mode === 'fail') throw new Error('no node');
    return { text: `<think>hmm</think>The orders.user_id column needs an index. (${req.user.includes('[unindexed_foreign_key]') ? 'grounded' : 'not grounded'})`, provider: 'c0mpute', model: 'qwen3:4b', usage: { inputTokens: 100, outputTokens: 20, estimated: true } };
  },
});

const admin = (path, body, method = 'POST') => app.request(path, {
  method,
  headers: { authorization: 'Bearer test-admin-key-123456', 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});

let token;
let accountId;
before(async () => {
  const r = await admin('/admin/api/accounts', { name: 'Brian', credit_cents: 10 });
  assert.equal(r.status, 201);
  const j = await r.json();
  token = j.link.split('/ask/')[1];
  accountId = j.account.id;
  assert.ok(token.length >= 40);
});

const auth = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
async function askAndWait(question, schema) {
  const r = await app.request('/api/ask', { method: 'POST', headers: auth(), body: JSON.stringify({ question, schema }) });
  const j = await r.json();
  if (r.status !== 202) return { status: r.status, ...j };
  for (let i = 0; i < 50; i++) {
    const s = await (await app.request(`/api/ask/${j.id}`, { headers: auth() })).json();
    if (s.status !== 'working') return s;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('never finished');
}

test('admin API needs the key', async () => {
  const r = await app.request('/admin/api/accounts', { headers: { authorization: 'Bearer nope' } });
  assert.equal(r.status, 401);
});

test('personal link shows the page with name, balance and price', async () => {
  const r = await app.request(`/ask/${token}`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /You are signed in as <strong>Brian<\/strong>\. Balance: <strong>\$0\.10<\/strong>\. Each question costs 5 cents\./);
  assert.match(r.headers.get('set-cookie') || '', /dbml_ask=/);
  assert.equal((await app.request('/ask/not-a-real-token-but-long-enough')).status, 404);
});

test('a good answer is grounded, stored and charged 5 cents', async () => {
  const out = await askAndWait('What is wrong with my schema?', SCHEMA);
  assert.equal(out.status, 'answered');
  assert.match(out.answer, /grounded/);
  assert.doesNotMatch(out.answer, /<think>/);
  assert.match(out.answer, /What the schema checker found/);
  assert.equal(out.charged_cents, 5);
  assert.equal(getAccount(accountId).balance_cents, 5);
  const me = await (await app.request('/api/me', { headers: auth() })).json();
  assert.equal(me.history[0].question, 'What is wrong with my schema?');
  assert.equal(me.last_schema, SCHEMA);
});

test('a failed answer is not charged and says so', async () => {
  mode = 'fail';
  const out = await askAndWait('Convert this to MySQL', SCHEMA);
  mode = 'ok';
  assert.equal(out.status, 'failed');
  assert.match(out.error, /not charged/);
  assert.match(out.answer, /Exact MySQL SQL/);
  assert.equal(getAccount(accountId).balance_cents, 5);
});

test('too low a balance is refused before asking', async () => {
  await askAndWait('Is my schema ok?', SCHEMA); // 5 -> 0
  assert.equal(getAccount(accountId).balance_cents, 0);
  const before = calls;
  const r = await app.request('/api/ask', { method: 'POST', headers: auth(), body: JSON.stringify({ question: 'again?' }) });
  assert.equal(r.status, 402);
  assert.equal(calls, before);
});

test('webhook: bad signature refused, paid top-up credited once', async () => {
  createTopup(accountId, 500, 'cs_test_1');
  const body = JSON.stringify({ id: 'evt_1', type: 'payment.confirmed', data: { status: 'confirmed', checkout_session_id: 'cs_test_1', payment_id: 'p1' } });
  const sign = (b) => {
    const t = Math.floor(Date.now() / 1000);
    return `t=${t},v1=${createHmac('sha256', 'whsec_test').update(`${t}.${b}`).digest('hex')}`;
  };
  assert.equal((await app.request('/hooks/coinpay', { method: 'POST', body, headers: { 'x-coinpay-signature': 't=1,v1=00' } })).status, 401);
  for (let i = 0; i < 2; i++) {
    const r = await app.request('/hooks/coinpay', { method: 'POST', body, headers: { 'x-coinpay-signature': sign(body) } });
    assert.equal(r.status, 200);
  }
  assert.equal(getAccount(accountId).balance_cents, 500);
});

test('re-issued link replaces the old one', async () => {
  const r = await (await admin(`/admin/api/accounts/${accountId}/link`)).json();
  const fresh = r.link.split('/ask/')[1];
  assert.equal((await app.request(`/ask/${token}`)).status, 404);
  assert.equal((await app.request(`/ask/${fresh}`)).status, 200);
  token = fresh;
});

test('grounding: SQL schemas are converted, dialects detected, findings in the prompt', () => {
  const sql = 'CREATE TABLE a (id int primary key, b_id int);\nCREATE TABLE b (id int primary key);';
  const s = readSchema(sql);
  assert.equal(s.kind, 'sql');
  assert.equal(dialectIn('can you convert this to MySQL please'), 'mysql');
  assert.equal(dialectIn('for SQL Server'), 'mssql');
  const facts = ground('convert to postgres', SCHEMA);
  assert.match(facts.sql, /CREATE TABLE "users"/);
  const prompt = buildPrompt('what is wrong', ground('what is wrong', SCHEMA));
  assert.match(prompt, /\[nullable_foreign_key\]/);
  assert.equal(readSchema('Table x {').kind, 'invalid');
});

test('sql-to-dbml on DBML input gives a hint (API, MCP)', async () => {
  assert.equal(fromSql(SAMPLE, 'postgres').hint, 'input looks like DBML, not SQL; use /api/v1/dbml-to-sql');
  assert.equal(fromSql(SQL_SAMPLE, 'postgres').ok, true);
  const r = await app.request('/api/v1/sql-to-dbml', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: SAMPLE }) });
  assert.equal(r.status, 422);
  assert.match((await r.json()).hint, /looks like DBML/);
  const c = await app.request('/api/v1/convert', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 'postgres', to: 'dbml', input: SAMPLE }) });
  assert.match((await c.json()).hint, /looks like DBML/);
  const m = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sql_to_dbml', arguments: { sql: SAMPLE } } }),
  });
  assert.match((await m.json()).result.content[0].text, /looks like DBML/);
});

test('page detection matches the server rule', () => {
  const browser = new Function('t', `return ${LOOKS_LIKE_DBML_JS}`);
  for (const t of [SAMPLE, '// my schema\nTable a { id int }', 'Enum e { a }', 'project x {}']) {
    assert.equal(browser(t), true, t);
    assert.equal(looksLikeDbml(t), true, t);
  }
  for (const t of [SQL_SAMPLE, '// note\nCREATE TABLE a (id int);', 'create table x (id int)']) {
    assert.equal(browser(t), false, t);
    assert.equal(looksLikeDbml(t), false, t);
  }
});

test('home page has the Ask button and the from-sql guard', async () => {
  const html = await (await app.request('/')).text();
  assert.match(html, /href="\/ask"/);
  assert.match(html, /id="dba"/);
  assert.match(html, /id="todba"/);
  assert.match(html, /That's DBML\. Paste SQL/);
  assert.match(html, /Load an SQL example/);
});

test('optional refs from SQL import (<?) keep the foreign key on the right side', async () => {
  const { review: rv } = await import('../src/dbml.js');
  const r = rv('Table c { id int [pk] }\nTable o { id int [pk]\n c_id int [not null]\n Indexes { c_id } }\nRef: c.id <? o.c_id');
  assert.deepEqual(r.findings.filter((f) => f.rule === 'ref_target_not_unique' || f.rule === 'unindexed_foreign_key'), []);
  const sql = fromSql('CREATE TABLE c (id int primary key); CREATE TABLE o (id int primary key, c_id int not null references c(id));', 'postgres');
  assert.ok(!rv(sql.dbml).findings.some((f) => f.rule === 'ref_target_not_unique'));
});

test('model reasoning is stripped; reasoning-only text is not an answer', async () => {
  const { stripThink } = await import('../src/ask.js');
  assert.equal(stripThink('Okay, let me think.\nStuff.</think>\n\nAdd an index on orders(customer_id).'), 'Add an index on orders(customer_id).');
  assert.equal(stripThink('<think>x</think>Answer.'), 'Answer.');
  assert.equal(stripThink("Okay, let's tackle this question. The user wants"), '');
  assert.equal(stripThink('Your schema is missing a primary key.'), 'Your schema is missing a primary key.');
});

test('paid fallback only when the price covers 2x its worst-case cost', async () => {
  const { paidAllowed, worstCaseMicroUsd } = await import('../src/ask.js');
  // 5 cents = 50,000 micro-USD. gpt-5-mini worst case on a 9k-char prompt ~ 5.75k.
  assert.deepEqual(paidAllowed({ priceCents: 5, promptChars: 9000 }), ['openai', 'anthropic']);
  // 1 cent = 10,000: OpenAI (2 x ~5.75k) no longer fits, Haiku 5.5 (2 x ~1.55k) does.
  assert.deepEqual(paidAllowed({ priceCents: 1, promptChars: 9000 }), ['anthropic']);
  assert.deepEqual(paidAllowed({ priceCents: 0, promptChars: 9000 }), []);
  // Paid spend already burned on this question counts against the margin.
  const w = worstCaseMicroUsd('openai', 9000);
  assert.equal(paidAllowed({ priceCents: 5, promptChars: 9000, spentMicroUsd: 25000 - w + 1 }).includes('openai'), false);
  // A pricier model configured by env is guarded too.
  process.env.AI_COST_ANTHROPIC_IN = '4';
  process.env.AI_COST_ANTHROPIC_OUT = '20';
  assert.deepEqual(paidAllowed({ priceCents: 5, promptChars: 9000 }), ['openai']);
  delete process.env.AI_COST_ANTHROPIC_IN;
  delete process.env.AI_COST_ANTHROPIC_OUT;
});

test('each model call carries the allowed provider list, c0mpute first', async () => {
  await admin(`/admin/api/accounts/${accountId}/credit`, { cents: 10 });
  const r = await askAndWait('What is wrong?', SCHEMA);
  assert.equal(r.status, 'answered');
  assert.deepEqual(lastReq.only, ['c0mpute', 'openai', 'anthropic']);
});

test('self-serve signup: a personal link, cookie, no free credit by default, rate limited', async () => {
  const r = await app.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: '{"name":"Dana"}' });
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.match(j.link, /\/ask\/[A-Za-z0-9_-]{40,}$/);
  assert.equal(j.balance_cents, 0);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const me = await (await app.request('/api/me', { headers: { cookie } })).json();
  assert.equal(me.name, 'Dana');
  const ask = await app.request('/api/ask', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"question":"hi"}' });
  assert.equal(ask.status, 402);
  for (let i = 0; i < 4; i++) await app.request('/api/signup', { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' }, body: '{}' });
  const limited = await app.request('/api/signup', { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' }, body: '{}' });
  assert.equal(limited.status, 429);
});

test('MCP ask_dba: needs a token, answers and charges with one', async () => {
  const call = (args, auth) => app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_dba', arguments: args } }),
  }).then((r) => r.json());
  const anon = await call({ question: 'hi' });
  assert.equal(anon.result.isError, true);
  assert.match(anon.result.content[0].text, /Bearer/);
  await admin(`/admin/api/accounts/${accountId}/credit`, { cents: 10 });
  const before = getAccount(accountId).balance_cents;
  const ok = await call({ question: 'What is wrong?', schema: SCHEMA, wait_seconds: 10 }, token);
  const out = JSON.parse(ok.result.content[0].text);
  assert.equal(out.status, 'answered');
  assert.match(out.answer, /orders\.user_id/);
  assert.equal(getAccount(accountId).balance_cents, before - 5);
});

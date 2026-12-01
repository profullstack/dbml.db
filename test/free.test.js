import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.ASK_RETRY_DELAY_MS = '0';
process.env.ADMIN_KEY = 'test-admin-key-123456';
process.env.ASK_FREE_PER_DAY = '3';

const { app } = await import('../src/app.js');
const { setAi } = await import('../src/ask.js');
const { getAccount } = await import('../src/store.js');

let mode = 'ok';
let lastOnly = null;
setAi({
  async streamText(req) {
    lastOnly = req.only;
    if (mode === 'fail') throw new Error('no node');
    return { text: 'Add an index on orders.user_id.', provider: 'c0mpute', model: 'qwen3:4b', usage: { inputTokens: 10, outputTokens: 5 } };
  },
});

const admin = (path, body) => app.request(path, {
  method: 'POST',
  headers: { authorization: 'Bearer test-admin-key-123456', 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function account(name, credit = 0) {
  const j = await (await admin('/admin/api/accounts', { name, credit_cents: credit })).json();
  return { token: j.link.split('/ask/')[1], id: j.account.id };
}

async function ask(token, ip, question = 'What is wrong?') {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': ip };
  const r = await app.request('/api/ask', { method: 'POST', headers, body: JSON.stringify({ question, schema: 'Table t { id int [pk] }' }) });
  const j = await r.json();
  if (r.status !== 202) return { status: r.status, ...j };
  for (let i = 0; i < 50; i++) {
    const s = await (await app.request(`/api/ask/${j.id}`, { headers })).json();
    if (s.status !== 'working') return s;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('never finished');
}

test('a $0 account gets its free questions each day, c0mpute only, then is asked to pay', async () => {
  const a = await account('Free user');
  for (let i = 0; i < 3; i++) {
    const r = await ask(a.token, '198.51.100.1');
    assert.equal(r.status, 'answered');
    assert.deepEqual(lastOnly, ['c0mpute']);
  }
  assert.equal(getAccount(a.id).balance_cents, 0);
  const page = await (await app.request('/ask', { headers: { cookie: `dbml_ask=${a.token}`, 'x-forwarded-for': '198.51.100.1' } })).text();
  assert.match(page, /used your 3 free questions for today/);
  const fourth = await ask(a.token, '198.51.100.1');
  assert.equal(fourth.status, 402);
  assert.match(fourth.error, /used your 3 free questions/);
});

test('after the free ones, a paying account is charged the usual price', async () => {
  const a = await account('Paying user', 100);
  for (let i = 0; i < 3; i++) await ask(a.token, '198.51.100.2');
  assert.equal(getAccount(a.id).balance_cents, 100);
  const r = await ask(a.token, '198.51.100.2');
  assert.equal(r.status, 'answered');
  assert.equal(getAccount(a.id).balance_cents, 95);
});

test('a failed answer gives the free question back', async () => {
  const a = await account('Unlucky');
  mode = 'fail';
  process.env.ASK_MAX_ATTEMPTS = '1';
  const r = await ask(a.token, '198.51.100.3');
  assert.equal(r.status, 'failed');
  mode = 'ok';
  delete process.env.ASK_MAX_ATTEMPTS;
  const page = await (await app.request('/ask', { headers: { cookie: `dbml_ask=${a.token}`, 'x-forwarded-for': '198.51.100.3' } })).text();
  assert.match(page, /Free questions left today: 3 of 3/);
});

test('new signups from the same IP do not get a fresh daily allowance', async () => {
  const a = await account('First');
  for (let i = 0; i < 3; i++) await ask(a.token, '198.51.100.4');
  const b = await account('Second');
  const r = await ask(b.token, '198.51.100.4');
  assert.equal(r.status, 402);
});

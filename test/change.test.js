// The dbadmin must APPLY a schema change, not talk about it: a change request
// ends in a checked schema (change.dbml) or fails plainly, and nothing that
// does not parse is ever handed back as the document.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.ASK_RETRY_DELAY_MS = '0';
process.env.ADMIN_KEY = 'test-admin-key-123456';
process.env.ASK_FREE_PER_DAY = '0';
process.env.ASK_MAX_ATTEMPTS = '4';

const { app } = await import('../src/app.js');
const { setAi, wantsChange, CHANGE_SYSTEM } = await import('../src/ask.js');
const { getAccount } = await import('../src/store.js');
const { validate, parse } = await import('../src/dbml.js');
const { applyReply, extractPatch, mergePatch, repairDbml, splitTop, diffSchemas } = await import('../src/patch.js');

const SCHEMA = `// shop schema
Table customers {
  id int [pk, increment]
  name varchar [not null] // display name
}

Table orders {
  id int [pk, increment]
  customer_id int [ref: > customers.id]
  total decimal
}
`;

const GOOD = `\`\`\`dbml
Table users {
  id int [pk, increment]
  email varchar [not null, unique]
  created_at timestamp [default: \`now()\`]
}
\`\`\`
REMOVE: none
SUMMARY: Added a users table with email and created_at.`;

const PROSE = 'Sure! To add a users table you would create a table called users with an email column and a created_at column. Let me know if you want indexes too.';

// What the live 4B model really sent on 2026-12-07: SQL habits inside a ```dbml block.
const SLOPPY = `Sure thing!
\`\`\`dbml
Table users {
  id serial [pk, increment]
  email varchar(255) [not null]
  created_at timestamp with time zone [default: now()]
}

Index idx_orders_customer_id {
  customer_id
}
\`\`\``;

const BROKEN_REPLY = `\`\`\`dbml
Table users {
  id int [pk
  email varchar [[not null
\`\`\`
REMOVE: none
SUMMARY: Added users.`;

let replies = [];
let calls = [];
let provider = 'c0mpute';
setAi({
  async streamText(req) {
    calls.push(req);
    const text = replies.length > 1 ? replies.shift() : replies[0];
    if (text instanceof Error) throw text;
    return { text, provider, model: provider === 'c0mpute' ? 'qwen3:4b' : 'claude-haiku-5-5', usage: { inputTokens: 100, outputTokens: 50 } };
  },
});
const script = (...r) => { replies = r; calls = []; };

const admin = (path, body) => app.request(path, {
  method: 'POST',
  headers: { authorization: 'Bearer test-admin-key-123456', 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

let token;
let accountId;
before(async () => {
  const j = await (await admin('/admin/api/accounts', { name: 'Brian', credit_cents: 100 })).json();
  token = j.link.split('/ask/')[1];
  accountId = j.account.id;
});
const auth = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
async function askAndWait(question, schema) {
  const r = await app.request('/api/ask', { method: 'POST', headers: auth(), body: JSON.stringify({ question, schema }) });
  const j = await r.json();
  assert.equal(r.status, 202, JSON.stringify(j));
  for (let i = 0; i < 400; i++) {
    const s = await (await app.request(`/api/ask/${j.id}`, { headers: auth() })).json();
    if (s.status !== 'working') return s;
    await new Promise((res) => setTimeout(res, 5));
  }
  throw new Error('still working');
}
const tableNames = (dbml) => parse(dbml).model.tables.map((t) => t.name);

test('a valid patch changes the document: new table added, the rest untouched', async () => {
  script(GOOD);
  const before = getAccount(accountId).balance_cents;
  const s = await askAndWait('add a users table with email and created_at', SCHEMA);
  assert.equal(s.status, 'answered');
  assert.ok(s.change, 'the answer carries the change');
  assert.equal(validate(s.change.dbml).valid, true);
  assert.deepEqual(tableNames(s.change.dbml), ['customers', 'orders', 'users']);
  // The person's own text survives, comments included.
  assert.ok(s.change.dbml.startsWith(SCHEMA.trimEnd()), 'existing text is kept byte for byte');
  assert.ok(s.change.dbml.includes('// display name'));
  assert.equal(s.change.suggested, undefined);
  assert.deepEqual(s.change.lines, ['Added table users (id int, email varchar, created_at timestamp).']);
  assert.match(s.answer, /What changed/);
  assert.match(s.answer, /```dbml\n[\s\S]*Table users/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].system, CHANGE_SYSTEM);
  assert.ok(calls[0].user.includes('Table orders {'), 'the model sees the current schema');
  assert.equal(getAccount(accountId).balance_cents, before - 5);
  // The Ask page prefills the schema as it is now.
  const me = await (await app.request('/api/me', { headers: auth() })).json();
  assert.equal(me.last_schema, s.change.dbml);
});

test('a patch that changes an existing table replaces that table only, and a new Ref is added', async () => {
  script(`\`\`\`dbml
Table Orders {
  id int [pk, increment]
  customer_id int [ref: > customers.id]
  total decimal
  status varchar [not null, default: 'new']
}

Table posts {
  id int [pk]
  customer_id int
}
Ref: posts.customer_id > customers.id
\`\`\`
REMOVE: none
SUMMARY: Added status to orders and a posts table.`);
  const s = await askAndWait('add a status column to orders, and a posts table that references customers', SCHEMA);
  assert.equal(s.status, 'answered');
  assert.equal(validate(s.change.dbml).valid, true);
  assert.deepEqual(tableNames(s.change.dbml), ['customers', 'orders', 'posts']);
  assert.ok(!/Table Orders/.test(s.change.dbml), 'keeps the document spelling of the table name');
  assert.ok(s.change.lines.some((l) => /Changed table orders: added status varchar/.test(l)), s.change.lines.join('|'));
  assert.ok(s.change.lines.some((l) => /Added reference posts\.customer_id -> customers\.id/.test(l)));
  assert.equal(parse(s.change.dbml).model.refs.length, 2);
});

test('prose instead of a patch: retried with feedback, and the retry is applied', async () => {
  script(PROSE, GOOD);
  const s = await askAndWait('add a users table with email and created_at', SCHEMA);
  assert.equal(s.status, 'answered');
  assert.equal(calls.length, 2);
  assert.match(calls[1].user, /Your last reply could not be used/);
  assert.match(calls[1].user, /no ```dbml block/);
  assert.deepEqual(tableNames(s.change.dbml), ['customers', 'orders', 'users']);
});

test('prose every time: a visible error, nothing changed, nothing charged', async () => {
  script(PROSE);
  const before = getAccount(accountId).balance_cents;
  const schemaBefore = getAccount(accountId).last_schema;
  const s = await askAndWait('add a users table with email and created_at', SCHEMA);
  assert.equal(s.status, 'failed');
  assert.equal(calls.length, 4, 'retried up to the limit');
  assert.equal(s.change, null);
  assert.match(s.error, /could not make that change/);
  assert.match(s.error, /Nothing was changed and you were not charged/);
  assert.match(s.answer, /answered in words/);
  assert.equal(s.charged_cents, 0);
  assert.equal(getAccount(accountId).balance_cents, before);
  // The schema sent with the question is remembered; no half-applied text replaces it.
  assert.equal(getAccount(accountId).last_schema, SCHEMA);
  assert.notEqual(schemaBefore, null);
});

test('invalid DBML is rejected: retried with the checker errors, then failed without touching the document', async () => {
  script(BROKEN_REPLY);
  const s = await askAndWait('add a users table with email', SCHEMA);
  assert.equal(s.status, 'failed');
  assert.equal(s.change, null);
  assert.match(calls[1].user, /did not pass the checker/);
  assert.match(calls[1].user, /line \d+/);
  assert.match(s.answer, /not valid DBML/);
  assert.equal(getAccount(accountId).last_schema, SCHEMA);
  // And directly: the engine never returns a document the parser refuses.
  const r = applyReply(SCHEMA, BROKEN_REPLY);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid');
  assert.equal(r.dbml, undefined);
});

test('the slips small models make are repaired, and the result still has to pass the checker', async () => {
  script(SLOPPY);
  const s = await askAndWait('add a users table with email and created_at', SCHEMA);
  assert.equal(s.status, 'answered');
  assert.equal(calls.length, 1);
  assert.equal(s.change.repaired, true);
  assert.equal(validate(s.change.dbml).valid, true);
  assert.match(s.change.dbml, /created_at timestamptz \[default: `now\(\)`\]/);
  assert.ok(!/Index idx_/.test(s.change.dbml));
});

test('the fallback model goes through the same checks as the c0mpute model', async () => {
  provider = 'anthropic';
  try {
    script(PROSE, GOOD);
    const s = await askAndWait('add a users table with email and created_at', SCHEMA);
    assert.equal(s.status, 'answered');
    assert.equal(calls.length, 2);
    assert.deepEqual(tableNames(s.change.dbml), ['customers', 'orders', 'users']);
    script(BROKEN_REPLY);
    const f = await askAndWait('add a users table with email', SCHEMA);
    assert.equal(f.status, 'failed');
    assert.equal(f.change, null);
  } finally {
    provider = 'c0mpute';
  }
});

test('removing a table takes the references to it along', async () => {
  script('```dbml\n```\nREMOVE: customers\nSUMMARY: Removed customers.');
  const s = await askAndWait('remove the customers table', SCHEMA);
  assert.equal(s.status, 'answered', JSON.stringify(s));
  assert.deepEqual(tableNames(s.change.dbml), ['orders']);
  assert.equal(parse(s.change.dbml).model.refs.length, 0);
  assert.ok(s.change.lines.includes('Removed table customers.'));
});

test('a broken file and "fix it": repaired by the checker, no model call', async () => {
  // The file Anthony had on 2026-12-04 after applying an unchecked answer.
  const broken = `Table Users (
  id          int      [pk],
  name        varchar,
  created_at  timestamp [default: now()],
)

Table Orders (
  id          int      [pk],
  user_id     int      [ref: Users.id],
  total       decimal,
)
`;
  script(PROSE);
  const s = await askAndWait('please fix /imported.dbml so its valid dbml', broken);
  assert.equal(s.status, 'answered');
  assert.equal(calls.length, 0);
  assert.equal(validate(s.change.dbml).valid, true);
  assert.equal(s.change.mode, 'replace');
  assert.deepEqual(tableNames(s.change.dbml), ['Users', 'Orders']);
  assert.match(s.change.lines[0], /valid DBML now: 2 tables/);
});

test('a broken file the repair cannot fix: the model must send the whole schema, checked', async () => {
  const broken = 'Table a {\n  id int [pk\n  b_id int [ref: > b.id]\n}\nTable b { id int [pk] ';
  script('```dbml\nTable a {\n  id int [pk]\n  b_id int [ref: > b.id]\n}\n\nTable b {\n  id int [pk]\n}\n```\nREMOVE: none\nSUMMARY: Closed the brackets.');
  const s = await askAndWait('fix this', broken);
  assert.equal(s.status, 'answered');
  assert.equal(calls.length, 1);
  assert.match(calls[0].user, /NOT valid DBML/);
  assert.match(calls[0].user, /WHOLE schema/);
  assert.deepEqual(tableNames(s.change.dbml), ['a', 'b']);
});

test('a question is still a question; a schema it offers is only a checked suggestion', async () => {
  script('The orders table has no index on customer_id.');
  const q = await askAndWait('What is wrong with my schema?', SCHEMA);
  assert.equal(q.status, 'answered');
  assert.equal(q.change, null);
  assert.notEqual(calls[0].system, CHANGE_SYSTEM);

  script(`You could add one:\n${GOOD}`);
  const sug = await askAndWait('What would you change here?', SCHEMA);
  assert.equal(sug.change.suggested, true);
  assert.equal(validate(sug.change.dbml).valid, true);
  assert.equal(getAccount(accountId).last_schema, SCHEMA, 'a suggestion does not become the schema');

  script(`Try this:\n${BROKEN_REPLY}`);
  const bad = await askAndWait('What would you change here?', SCHEMA);
  assert.equal(bad.status, 'answered');
  assert.equal(bad.change, null);
  assert.match(bad.answer, /did not pass the checker/);
});

test('wantsChange: requests to change the schema, not questions about it', () => {
  for (const q of ['add a users table with email and created_at', 'Add a posts table that references users', 'how can extend this schema witha s hopping cart flow?',
    'please fix imported.dbml', 'can you generate a simple social media app', 'rename orders.total to amount', 'could you add soft deletes to orders?']) {
    assert.equal(wantsChange(q), true, q);
  }
  for (const q of ['What is wrong with my schema?', 'Convert this to MySQL', 'What would you index first on PostgreSQL?', 'Which tables have no primary key?',
    'how do I add an index in postgres?', 'What would you change before this goes to production?', 'Is this schema fine?']) {
    assert.equal(wantsChange(q), false, q);
  }
  assert.equal(wantsChange('Could not draw: Line 3:15: Expect a comma', 'invalid'), true);
  assert.equal(wantsChange('What is wrong with my schema?', 'invalid'), false);
});

test('mergePatch and friends', () => {
  const els = splitTop(`${SCHEMA}\nRef: orders.id > customers.id // {\nEnum s {\n  a\n  b\n}\n`);
  assert.deepEqual(els.map((e) => `${e.kind}:${e.name}`), ['table:customers', 'table:orders', 'ref:customers.id|orders.id', 'enum:s']);
  // A Ref the column already declares inline is not added twice.
  const m = mergePatch(SCHEMA, 'Ref: orders.customer_id > customers.id\nTable t {\n  id int\n}');
  assert.equal(validate(m).valid, true);
  assert.equal(parse(m).model.refs.length, 1);
  // Braces inside strings and notes do not end a block early.
  const noted = "Table a {\n  id int [note: 'has } brace']\n  Note: '''\n  multi } line\n  '''\n}\nTable b {\n  id int\n}\n";
  assert.deepEqual(splitTop(noted).map((e) => e.name), ['a', 'b']);
  const m2 = mergePatch(noted, 'Table b {\n  id int [pk]\n  x text\n}');
  assert.equal(validate(m2).valid, true);
  assert.ok(m2.includes("multi } line"));
  assert.deepEqual(diffSchemas(noted, m2).lines, ['Changed table b: added x text; changed id int.']);
  // No fences at all, SQL-style columns.
  const p = extractPatch('Table users (\n  id INT PRIMARY KEY,\n  org_id INT NOT NULL REFERENCES customers(id),\n  created_at TIMESTAMP DEFAULT NOW()\n)\nSUMMARY: users');
  assert.equal(p.summary, 'users');
  const fixed = repairDbml(p.dbml);
  assert.match(fixed, /org_id INT \[not null, ref: > customers\.id\]/);
  assert.equal(applyReply(SCHEMA, 'Table users (\n  id INT PRIMARY KEY,\n  org_id INT NOT NULL REFERENCES customers(id)\n)').ok, true);
  // SQL in a ```sql block is converted by the engine.
  const viaSql = applyReply(SCHEMA, '```sql\nCREATE TABLE tags (id int primary key, label varchar(40) not null);\n```');
  assert.equal(viaSql.ok, true);
  assert.ok(parse(viaSql.dbml).model.tables.some((t) => t.name === 'tags'));
  // A reply that changes nothing is not a change.
  assert.equal(applyReply(SCHEMA, '```dbml\nTable customers {\n  id int [pk, increment]\n  name varchar [not null]\n}\n```').reason, 'no_change');
});

test('operator: an extra session signs in without touching the personal link', async () => {
  const r = await admin(`/admin/api/accounts/${accountId}/session`, {});
  assert.equal(r.status, 201);
  const extra = (await r.json()).token;
  const me1 = await (await app.request('/api/me', { headers: { authorization: `Bearer ${extra}` } })).json();
  assert.equal(me1.id, accountId);
  assert.equal((await app.request('/api/me', { headers: auth() })).status, 200, 'the personal link still works');
  await app.request('/api/signout', { method: 'POST', headers: { authorization: `Bearer ${extra}` } });
  assert.equal((await app.request('/api/me', { headers: { authorization: `Bearer ${extra}` } })).status, 401);
  assert.equal((await app.request('/api/me', { headers: auth() })).status, 200);
  assert.equal((await admin('/admin/api/accounts/nope/session', {})).status, 404);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromSql, format, parse, review, summarize, toSql, validate, InputError } from '../src/dbml.js';
import { SYNTAX } from '../src/syntax.js';
import { SAMPLE } from '../src/pages.js';
import { app, llmsTxt } from '../src/app.js';
import { TOOL_NAMES } from '../src/mcp.js';

const GOOD = `Table users {
  id int [pk]
  email varchar [unique, not null]
  created_at timestamp
}
Table posts {
  id int [pk]
  user_id int [not null, ref: > users.id]
  created_at timestamp
  Indexes { user_id }
}`;

test('validate reports errors with line and column', () => {
  const r = validate('Table users {\n  id int [pk\n}');
  assert.equal(r.valid, false);
  assert.ok(r.errors[0].line >= 2);
  assert.equal(typeof r.errors[0].column, 'number');
  assert.equal(validate(GOOD).valid, true);
});

test('validate rejects empty input', () => {
  assert.throws(() => validate(''), InputError);
});

test('parse builds a model', () => {
  const { model } = parse(GOOD);
  assert.deepEqual(model.tables.map((t) => t.name), ['users', 'posts']);
  assert.equal(model.refs.length, 1);
  assert.equal(model.tables[1].columns[1].not_null, true);
});

test('summary counts', () => {
  const s = summarize(GOOD).summary;
  assert.equal(s.counts.tables, 2);
  assert.equal(s.counts.refs, 1);
  assert.equal(s.tables.find((t) => t.name === 'posts').refs_out, 1);
  assert.equal(s.tables.find((t) => t.name === 'users').refs_in, 1);
});

test('a clean schema reviews clean', () => {
  const r = review(GOOD);
  assert.deepEqual(r.findings.filter((f) => f.severity !== 'info'), []);
  assert.ok(r.score >= 90, `score ${r.score}`);
});

test('review finds the usual problems', () => {
  const r = review(SAMPLE);
  const rules = new Set(r.findings.map((f) => f.rule));
  for (const rule of ['missing_primary_key', 'unindexed_foreign_key', 'nullable_foreign_key', 'float_for_money']) {
    assert.ok(rules.has(rule), `expected ${rule}`);
  }
  assert.ok(r.findings.every((f) => f.severity));
});

test('review: ref to a non-unique column, type mismatch, naming', () => {
  const r = review(`Table a { id int [pk]
 code varchar }
Table b { id int [pk]
 a_code int [not null, ref: > a.code]
 Indexes { a_code } }
Table CamelThing { id int [pk] }`);
  const rules = r.findings.map((f) => f.rule);
  assert.ok(rules.includes('ref_target_not_unique'));
  assert.ok(rules.includes('fk_type_mismatch'));
  assert.ok(rules.includes('table_naming_inconsistent'));
});

test('review: duplicate and redundant indexes', () => {
  const r = review(`Table t { id int [pk]
 a int
 b int
 Indexes { a
 (a, b)
 (a, b) } }`);
  const rules = r.findings.map((f) => f.rule);
  assert.ok(rules.includes('duplicate_index'));
  assert.ok(rules.includes('redundant_index'));
});

test('review rules filter', () => {
  const r = review(SAMPLE, { rules: ['missing_primary_key'] });
  assert.ok(r.findings.length > 0);
  assert.ok(r.findings.every((f) => f.rule === 'missing_primary_key'));
});

test('convert DBML to every SQL dialect and back', () => {
  for (const d of ['postgres', 'mysql', 'mssql', 'oracle']) {
    const r = toSql(GOOD, d);
    assert.equal(r.ok, true, d);
    assert.match(r.sql, /CREATE TABLE/i);
  }
  const back = fromSql(toSql(GOOD, 'postgres').sql, 'postgres');
  assert.equal(back.ok, true);
  assert.match(back.dbml, /Table "posts"/);
  assert.equal(validate(back.dbml).valid, true);
});

test('bad SQL reports a position', () => {
  const r = fromSql('CREATE TABLE a (id serial primary', 'postgres');
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].line, 1);
});

test('SQL import stubs tables it references but never creates (Supabase auth.users)', () => {
  const sql = `create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  team_id bigint references teams(id),
  username text unique not null
);`;
  const r = fromSql(sql, 'postgres');
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.stub_tables, ['auth.users', 'teams']);
  assert.match(r.dbml, /Table "auth"\."users" \{\s+"id" uuid \[pk\]/);
  assert.match(r.dbml, /Table "teams" \{\s+"id" bigint \[pk\]/);
  assert.equal(validate(r.dbml).valid, true);
  assert.match(r.warnings.join(' '), /stub tables for auth\.users, teams/);
});

test('unknown dialect is a 400-class error', () => {
  assert.throws(() => toSql(GOOD, 'sqlite'), InputError);
  assert.equal(toSql(GOOD, 'PostgreSQL').dialect, 'postgres');
});

test('format round-trips', () => {
  const f = format(GOOD);
  assert.equal(f.ok, true);
  assert.equal(validate(f.dbml).valid, true);
});

test('the cheat sheet DBML is valid', () => {
  const block = SYNTAX.slice(SYNTAX.indexOf('Project'), SYNTAX.indexOf('Schemas:'));
  const r = validate(block);
  assert.deepEqual(r.errors, []);
});

test('HTTP: validate, convert, 422, 400', async () => {
  let r = await app.request('/api/v1/validate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dbml: 'Table x {' }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).valid, false);
  r = await app.request('/api/v1/parse', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dbml: 'Table x {' }) });
  assert.equal(r.status, 422);
  r = await app.request('/api/v1/dbml-to-sql?dialect=mysql', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: GOOD });
  assert.equal(r.status, 200);
  assert.match((await r.json()).sql, /`users`/);
  r = await app.request('/api/v1/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 400);
});

test('schema library finds specialized templates and pages through public schemas', async () => {
  const list = async (query) => (await app.request(`/api/v1/schema-library?${query}`)).json();
  const first = await list('topic=Wikidata');
  const second = await list('topic=Wikidata&page=2');
  assert.equal(first.total, 10_000);
  assert.equal(first.schemas.length, first.pageSize);
  assert.equal(second.page, 2);
  assert.ok(second.schemas.every(({ id }) => !first.schemas.some((schema) => schema.id === id)));

  const source = second.schemas[0];
  const preview = await (await app.request(`/api/v1/schema-library/${source.id}`)).json();
  assert.match(preview.svg, /^<svg /);
  assert.equal(preview.source.license, 'CC BY 4.0');
  assert.equal(parse(preview.dbml).model.tables.length, source.tableCount);

  const documents = await list('q=mongodb');
  assert.ok(documents.schemas.some(({ id }) => id === 'document-publishing'));
  const vectors = await list('q=embeddings&engine=Qdrant');
  assert.deepEqual(vectors.schemas.map(({ id }) => id), ['product-vectors']);
  const gis = await list('q=postgis&topic=Geospatial');
  assert.deepEqual(gis.schemas.map(({ id }) => id), ['transit-gis', 'delivery-gis']);
});

test('MCP: tools/list and tools/call', async () => {
  const post = (body) => app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  let r = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = (await r.json()).result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, [...TOOL_NAMES].sort());
  r = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dbml_to_sql', arguments: { dbml: GOOD, dialect: 'postgres' } } });
  const out = JSON.parse((await r.json()).result.content[0].text);
  assert.equal(out.ok, true);
});

test('llms.txt lists every tool', () => {
  const t = llmsTxt();
  for (const n of TOOL_NAMES) assert.ok(t.includes(n));
});

test('diagram draws tables and refs as SVG', async () => {
  const { diagram } = await import('../src/diagram.js');
  const r = diagram(GOOD);
  assert.equal(r.valid, true);
  assert.ok(r.tables >= 1);
  assert.match(r.svg, /^<svg [^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.equal(diagram('Table x {').valid, false);
  const esc = diagram('Table "a<b" { id int [pk] }\nTable c { a_id int [ref: > "a<b".id] }');
  assert.equal(esc.valid, true);
  assert.ok(!esc.svg.includes('a<b'), 'names are escaped');
  assert.equal(esc.refs, 1);
  const cyc = diagram('Table a { id int [pk]\n b_id int [ref: > b.id] }\nTable b { id int [pk]\n a_id int [ref: > a.id] }');
  assert.equal(cyc.valid, true);
});

test('diagram is on the API and MCP', async () => {
  const { app } = await import('../src/app.js');
  const r = await app.request('/api/v1/diagram', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dbml: GOOD }) });
  assert.equal(r.status, 200);
  assert.match((await r.json()).svg, /<svg/);
  const { TOOL_NAMES } = await import('../src/mcp.js');
  assert.ok(TOOL_NAMES.includes('diagram_dbml'));
});

test('editor assets are never rate limited', async () => {
  // The editor loads ~30 files; a non-prefix rule once metered them and 402d the second load.
  const limit = Number(process.env.RATE_LIMIT_PER_MIN || 60);
  for (let i = 0; i < limit + 10; i++) {
    const r = await app.request('/playground/assets/x.js', { headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.ok(![402, 429].includes(r.status), `request ${i} was throttled (${r.status})`);
  }
});

test('/playground redirects to the editor', async () => {
  const r = await app.request('/playground');
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), '/playground/');
});

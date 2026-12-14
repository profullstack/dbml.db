import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exportSchema, fromSql, parse, review, EXPORT_TARGET_NAMES, SQL_IMPORT_DIALECTS } from '../src/dbml.js';
import { diagram } from '../src/diagram.js';
import { WORKS_WITH } from '../src/ecosystem.js';
import { app, llmsTxt } from '../src/app.js';

const SHOP = `Project shop { database_type: 'PostgreSQL'
  Note: 'A small shop'
}
Table users [headercolor: #3498DB, note: 'people'] {
  id int [pk]
  email varchar [unique, not null]
  status status [default: 'active', note: 'account state']
  a int
  b int
  c int
  d int
  e int
  f int
  g int
  h int
  i int
  j int
}
Table orders {
  id int [pk, increment]
  user_id int [ref: > users.id, not null]
  total decimal(10,2)
  indexes { user_id }
}
Table audit { id int [pk] }
Enum status { active
  banned }
TableGroup core [color: #e0457b, note: 'the core'] { users
  orders }
Note todo { 'add refunds before launch' }`;

test('model carries group color and note, header color and sticky notes', () => {
  const m = parse(SHOP).model;
  assert.deepEqual(m.table_groups[0], { name: 'core', tables: ['users', 'orders'], color: '#e0457b', note: 'the core' });
  assert.equal(m.tables.find((t) => t.name === 'users').header_color, '#3498DB');
  assert.deepEqual(m.notes, [{ name: 'todo', content: 'add refunds before launch', color: null }]);
});

test('diagram frames TableGroups, draws sticky notes and honors header colors', () => {
  const r = diagram(SHOP);
  assert.equal(r.valid, true);
  assert.equal(r.groups, 1);
  assert.equal(r.notes, 1);
  assert.match(r.svg, /<g class="group"><title>core\nthe core<\/title>/);
  assert.match(r.svg, /stroke="#e0457b"/);
  assert.match(r.svg, /<g class="note"><title>todo<\/title>/);
  assert.match(r.svg, /add refunds before launch/);
  assert.match(r.svg, /fill="#3498DB"/);
  // Hover titles carry the note, default and enum values.
  assert.match(r.svg, /<title>status status\nenum: active \| banned\ndefault: active\naccount state<\/title>/);
});

test('diagram column views: keys hides plain columns, auto only for wide tables', () => {
  const all = diagram(SHOP, { columns: 'all' }).svg;
  const keys = diagram(SHOP, { columns: 'keys' }).svg;
  const auto = diagram(SHOP, { columns: 'auto' }).svg;
  assert.match(all, />j<\/text>/);
  assert.doesNotMatch(keys, />j<\/text>/);
  assert.match(keys, /\+ 11 more columns/);
  assert.match(keys, /\+ 1 more column</); // orders.total
  assert.match(auto, /\+ 11 more columns/); // users has 13 columns
  assert.match(auto, />total<\/text>/); // orders is narrow: all shown
  assert.equal(diagram(SHOP, { columns: 'nonsense' }).columns, 'all');
});

test('diagram without groups or notes keeps the plain layout', () => {
  const r = diagram('Table a { id int [pk] }\nTable b { a_id int [ref: > a.id] }');
  assert.equal(r.valid, true);
  assert.doesNotMatch(r.svg, /class="group"|class="note"/);
});

test('export markdown: overview, mermaid graph, joins from the FK side, per-table detail', () => {
  const r = exportSchema(SHOP, 'markdown');
  assert.equal(r.ok, true);
  assert.equal(r.filename, 'schema.md');
  assert.equal(r.kind, 'docs');
  const md = r.content;
  assert.match(md, /^# shop\n/);
  assert.match(md, /> 3 tables, 1 relationship, 1 enum, 1 group\. Database: PostgreSQL/);
  assert.match(md, /\| \[users\]\(#users\) \| core \| 13 \| id \|  \| orders \| people \|/);
  assert.match(md, /```mermaid\nerDiagram\n/);
  assert.match(md, / {2}users \|\|--o\{ orders : "user_id"/);
  assert.match(md, /- `orders\.user_id = users\.id` \(many-to-one\)/);
  assert.match(md, /\| user_id \| `int` \| FK → users\.id \| no \|/);
  assert.match(md, /\| status \| `status` \|  \| yes \| `active` \| account state\. One of: active, banned \|/);
  assert.match(md, /Referenced by:\n\n- `orders\.user_id = users\.id`/);
  assert.match(md, /## Notes\n\n### todo\n\nadd refunds before launch/);
  // Deterministic.
  assert.equal(exportSchema(SHOP, 'md').content, md);
});

test('export mermaid and graph targets', () => {
  assert.ok(EXPORT_TARGET_NAMES.includes('markdown') && EXPORT_TARGET_NAMES.includes('mermaid') && EXPORT_TARGET_NAMES.includes('graph'));
  const mm = exportSchema(SHOP, 'mermaid');
  assert.equal(mm.filename, 'schema.mmd');
  assert.match(mm.content, /^erDiagram\n/);
  assert.match(mm.content, /decimal_10_2 total/);
  const g = JSON.parse(exportSchema(SHOP, 'graph').content);
  assert.deepEqual(g.edges, [{ from: 'orders', to: 'users', columns: ['user_id'], references: ['id'], kind: 'many-to-one', join: 'orders.user_id = users.id' }]);
  assert.equal(g.nodes.length, 3);
});

test('prisma import: maps, native types, relations, m2m, composite keys, enums, docs', () => {
  assert.ok(SQL_IMPORT_DIALECTS.includes('prisma'));
  const r = fromSql(readFileSync(new URL('./fixtures/blog.prisma', import.meta.url), 'utf8'), 'prisma');
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const d = r.dbml;
  assert.match(d, /database_type: 'PostgreSQL'/);
  assert.match(d, /Table users \{/);
  assert.match(d, /email varchar\(255\) \[unique, not null\]/);
  assert.match(d, /created_at timestamptz\(6\) \[not null, default: `now\(\)`, note: 'Prisma field: createdAt'\]/);
  assert.match(d, /role Role \[not null, default: 'USER'\]/);
  assert.match(d, /id uuid \[pk, default: `gen_random_uuid\(\)`\]/);
  assert.match(d, /tags "varchar\[\]"/);
  assert.match(d, /\(author_id, slug\) \[unique\]/);
  assert.match(d, /\(published, author_id\) \[name: 'posts_published_idx'\]/);
  assert.match(d, /\(postId, seq\) \[pk\]/);
  assert.match(d, /Ref: users\.invited_by_id > users\.id/);
  assert.match(d, /Ref: profiles\.user_id - users\.id \[delete: cascade\]/);
  assert.match(d, /Ref: Comment\.postId > posts\.id \[delete: set null\]/);
  assert.match(d, /Ref: posts\.id <> Label\.id/);
  assert.doesNotMatch(d, /users\.id <> users\.id/); // self-relation back field is not many-to-many
  assert.match(d, /title varchar \[not null, note: 'Shown in lists\.'\]/);
  assert.match(d, /Note: 'Someone who can sign in\. Prisma model: User'/);
  assert.match(d, /admin \[note: 'Prisma value: ADMIN'\]/);
  assert.equal(parse(d).valid, true);
  assert.ok(review(d).score > 0);
});

test('prisma import reports bad input with a line', () => {
  const r = fromSql('model A {\n  id Int @id\n', 'prisma');
  assert.equal(r.ok, false);
  assert.match(r.errors[0].message, /never closed/);
  assert.equal(r.errors[0].line, 1);
  const s = fromSql('CREATE TABLE x (id int);', 'prisma');
  assert.equal(s.ok, false);
  assert.equal(s.errors[0].line, 1);
  assert.equal(fromSql('model A { id Int @id }', 'schema.prisma').ok, false); // one-line block is not Prisma syntax
});

test('API: diagram takes columns, sql-to-dbml takes prisma', async () => {
  const d = await app.request('/api/v1/diagram', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dbml: SHOP, columns: 'keys' }) });
  assert.equal(d.status, 200);
  assert.match((await d.json()).svg, /more columns/);
  const p = await app.request('/api/v1/sql-to-dbml', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: 'model A {\n  id Int @id\n}\n', dialect: 'prisma' }) });
  assert.equal(p.status, 200);
  assert.match((await p.json()).dbml, /Table A \{\n {2}id integer \[pk\]/);
});

test('docs and llms.txt link the Works with list', async () => {
  const html = await (await app.request('/docs')).text();
  for (const g of WORKS_WITH) for (const i of g.items) assert.ok(html.includes(i.url.replace(/&/g, '&amp;')), i.url);
  assert.match(html, /id="works-with"/);
  assert.match(html, /dbmlgraph/);
  assert.doesNotMatch(html, /macdbmlviewer/i);
  const txt = llmsTxt();
  assert.match(txt, /## Works with/);
  assert.match(txt, /dbmlgraph: https:\/\/github\.com\/verryp\/dbmlgraph/);
  assert.match(txt, /target: 'markdown'/);
});

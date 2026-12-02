import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromSql } from '../src/dbml.js';

test('fromSql forgives DBML settings, inline INDEX and ADD COLUMN in PostgreSQL', () => {
  const sql = `CREATE TABLE "users" ("id" int PRIMARY KEY, "email" varchar UNIQUE NOT NULL);
ALTER TABLE users ADD COLUMN cart_id int [pk];
CREATE TABLE cart_items (
  id int [pk],
  user_id int [not null],
  created_at timestamp [default: now()],
  CONSTRAINT fk_cart_users FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX idx_cart_user_created (user_id, created_at)
);`;
  const r = fromSql(sql, 'postgres');
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.match(r.dbml, /"cart_id" int\n/);
  assert.match(r.dbml, /"id" int \[pk\]/);
  assert.match(r.dbml, /"user_id" int \[not null\]/);
  assert.match(r.dbml, /\(user_id, created_at\) \[name: "idx_cart_user_created"\]/);
  assert.ok(r.warnings.some((w) => /already has a primary key/.test(w.message)));
});

test('fromSql leaves valid SQL alone (no warnings) and still fails on garbage with a line', () => {
  const ok = fromSql('CREATE TABLE t (id int PRIMARY KEY);', 'postgres');
  assert.equal(ok.ok, true);
  assert.equal(ok.warnings, undefined);
  const bad = fromSql('CREATE TABLE t (id int [banana]);', 'postgres');
  assert.equal(bad.ok, false);
  assert.ok(bad.errors[0].line);
});

test('fromSql keeps SQL Server [bracket] identifiers', () => {
  const r = fromSql('CREATE TABLE [dbo].[users] ([id] int PRIMARY KEY, [name] nvarchar(50) NOT NULL);', 'mssql');
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

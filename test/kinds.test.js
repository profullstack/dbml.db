import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportSchema, parse, review, summarize } from '../src/dbml.js';
import { diagram } from '../src/diagram.js';
import { DOCUMENT_EXAMPLE, VECTOR_EXAMPLE, EXAMPLES } from '../src/examples.js';
import { app } from '../src/app.js';
import { TOOL_NAMES } from '../src/mcp.js';

const rules = (src) => review(src).findings.map((f) => f.rule);

test('kinds come from Metadata, then the Project database_type', () => {
  const doc = parse(DOCUMENT_EXAMPLE).model;
  assert.deepEqual(doc.tables.map((t) => t.kind), ['collection', 'collection']);
  const vec = parse(VECTOR_EXAMPLE).model;
  assert.deepEqual(vec.tables.map((t) => [t.name, t.kind]), [['documents', 'table'], ['chunks', 'vector']]);
  assert.deepEqual(vec.tables[1].vector, { field: 'embedding', dimensions: 1536, metric: 'cosine', index: 'hnsw' });
  const byProject = parse("Project p { database_type: 'Qdrant' }\nTable v { id int [pk]\n e vector(3) }").model;
  assert.equal(byProject.tables[0].kind, 'vector');
});

test('the examples review clean, and SQL-only rules skip collections', () => {
  assert.equal(review(DOCUMENT_EXAMPLE).score, 100);
  assert.equal(review(VECTOR_EXAMPLE).score, 100);
  // A collection without [pk] gets the collection rule, not missing_primary_key.
  const r = rules("Table c { name string }\nMetadata Table c { kind: 'collection' }");
  assert.ok(r.includes('collection_missing_id'));
  assert.ok(!r.includes('missing_primary_key'));
});

test('vector and document rules catch real mistakes', () => {
  const v = rules("Table v { id int [pk]\n emb vector(3) }\nMetadata Table v { kind: 'vector'\n dimensions: 4\n metric: 'manhattan' }");
  assert.ok(v.includes('vector_dimensions_mismatch'));
  assert.ok(v.includes('vector_metric_unknown'));
  assert.ok(rules("Table v { id int [pk] }\nMetadata Table v { kind: 'vector' }").includes('vector_field_missing'));
  assert.ok(rules("Table c { _id objectId [pk]\n \"addr.city\" string }\nMetadata Table c { kind: 'collection' }").includes('collection_orphan_path'));
});

test('exports: mongodb nests paths, pgvector indexes, qdrant and pinecone configs', () => {
  const m = exportSchema(DOCUMENT_EXAMPLE, 'mongodb');
  assert.equal(m.ok, true);
  assert.match(m.content, /db\.createCollection\("orders"/);
  assert.match(m.content, /"items": \{\s+"bsonType": "array"/);
  assert.match(m.content, /createIndex\(\{ "email": 1 \}, \{ unique: true \}\)/);
  const pg = exportSchema(VECTOR_EXAMPLE, 'pgvector');
  assert.match(pg.content, /CREATE EXTENSION IF NOT EXISTS vector;/);
  assert.match(pg.content, /USING hnsw \("embedding" vector_cosine_ops\)/);
  const q = JSON.parse(exportSchema(VECTOR_EXAMPLE, 'qdrant').content);
  assert.deepEqual(q.collections[0].body.vectors, { size: 1536, distance: 'Cosine' });
  const pc = JSON.parse(exportSchema(VECTOR_EXAMPLE, 'pinecone').content);
  assert.equal(pc.indexes[0].dimension, 1536);
  assert.equal(exportSchema(VECTOR_EXAMPLE, 'mysql').filename, 'schema.mysql.sql');
});

test('summary and diagram show kinds', () => {
  const s = summarize(VECTOR_EXAMPLE).summary;
  assert.equal(s.counts.vector_indexes, 1);
  assert.match(s.text, /\[vector 1536d cosine\] chunks/);
  const d = diagram(DOCUMENT_EXAMPLE);
  assert.match(d.svg, />collection</);
  assert.match(d.svg, /└ city/);
});

test('export, examples and the MCP tool are wired', async () => {
  const r = await app.request('/api/v1/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dbml: VECTOR_EXAMPLE, target: 'qdrant' }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).target, 'qdrant');
  const e = await (await app.request('/api/v1/examples')).json();
  assert.deepEqual(Object.keys(e), Object.keys(EXAMPLES));
  assert.ok(TOOL_NAMES.includes('export_schema'));
});

/**
 * DBML-X: SQL tables, document collections and vector indexes in plain DBML.
 *
 * Nothing here extends the DBML grammar, so every DBML-X file is valid DBML
 * that dbdiagram.io, @dbml/core and the editor already accept. A table's kind
 * comes from its Metadata block, or from the Project's database_type:
 *
 *   Table orders {
 *     _id objectId [pk]
 *     "shipping.city" string        // nested field: a dotted, quoted name
 *     tags "string[]"               // array: T[]
 *   }
 *   Metadata Table orders { kind: 'collection' }
 *
 *   Table chunks {
 *     id uuid [pk]
 *     embedding vector(1536) [not null]
 *     source string                 // payload / metadata field
 *   }
 *   Metadata Table chunks { kind: 'vector', metric: 'cosine', index: 'hnsw' }
 */

export const KINDS = ['table', 'collection', 'vector'];

const KIND_ALIASES = {
  table: 'table', sql: 'table', relational: 'table',
  collection: 'collection', document: 'collection', doc: 'collection', documents: 'collection',
  vector: 'vector', vectors: 'vector', vector_index: 'vector', embedding: 'vector', embeddings: 'vector', index: 'vector',
};
const DOCUMENT_DBS = /mongo|couch|firestore|dynamo|documentdb|cosmos|ravendb|arangodb/i;
const VECTOR_DBS = /qdrant|pinecone|weaviate|milvus|chroma|vespa|lancedb|turbopuffer/i;
export const METRICS = ['cosine', 'dot', 'euclidean'];
export const VECTOR_INDEXES = ['hnsw', 'ivfflat', 'flat', 'diskann'];

/** The family a Project's database_type belongs to: table, collection or vector. */
export function projectKind(project) {
  const t = String(project?.database_type || '');
  if (DOCUMENT_DBS.test(t)) return 'collection';
  if (VECTOR_DBS.test(t)) return 'vector';
  return 'table';
}

/** A table's kind: Metadata `kind`, else the Project default, else table. */
export function tableKind(t, project) {
  const k = KIND_ALIASES[String(t.metadata?.kind || '').toLowerCase().trim()];
  return k || projectKind(project);
}

const VECTOR_TYPE = /^(?:vector|halfvec|embedding)\s*\(\s*(\d+)\s*\)$/i;

/** The vector column, dimensions, metric and index of a vector table (or a table with a vector column). */
export function vectorInfo(t) {
  const meta = t.metadata || {};
  const named = meta.vector_field ? t.columns.find((c) => c.name === meta.vector_field) : null;
  const col = named || t.columns.find((c) => VECTOR_TYPE.test(c.type) || /^vector$/i.test(c.type));
  if (!col) return null;
  const fromType = Number(VECTOR_TYPE.exec(col.type)?.[1]) || null;
  const fromMeta = meta.dimensions != null ? Number(meta.dimensions) : null;
  return {
    field: col.name,
    column: col,
    dimensions: fromType ?? fromMeta,
    type_dimensions: fromType,
    meta_dimensions: fromMeta,
    metric: String(meta.metric || 'cosine').toLowerCase(),
    index: String(meta.index || 'hnsw').toLowerCase(),
  };
}

/** Each table with its kind and, for vectors, its vector settings. */
export function classify(model) {
  return model.tables.map((t) => {
    const kind = tableKind(t, model.project);
    const v = vectorInfo(t);
    return { name: t.name, kind, vector: v ? { field: v.field, dimensions: v.dimensions, metric: v.metric, index: v.index } : null };
  });
}

export const KIND_RULES = [
  { id: 'vector_field_missing', severity: 'error', description: 'A vector table has no vector column (type vector(n), or name one with vector_field).' },
  { id: 'vector_dimensions_missing', severity: 'error', description: 'A vector column has no dimensions: write vector(1536) or set dimensions in its Metadata.' },
  { id: 'vector_dimensions_mismatch', severity: 'error', description: 'The vector(n) type and the Metadata dimensions disagree.' },
  { id: 'vector_metric_unknown', severity: 'error', description: `The vector metric is not one of ${METRICS.join(', ')}.` },
  { id: 'vector_index_unknown', severity: 'warning', description: `The vector index is not one of ${VECTOR_INDEXES.join(', ')}.` },
  { id: 'vector_payload_unindexed', severity: 'info', description: 'A vector table has payload fields but no index on any of them, so filtered searches scan every match.' },
  { id: 'collection_missing_id', severity: 'warning', description: 'A collection does not declare _id (or another [pk] field); the database will add one you cannot reference.' },
  { id: 'collection_orphan_path', severity: 'warning', description: 'A nested field "a.b" has no parent field "a" declared as object (or object[]).' },
  { id: 'collection_array_ref', severity: 'info', description: 'A ref from an array field (T[]) is a one-to-many embedded reference; index it for $lookup.' },
];

/** Rules that make sense only for SQL tables; skipped for collections and vector indexes. */
export const SQL_ONLY_RULES = new Set(['missing_primary_key', 'reserved_word', 'varchar_without_length', 'many_to_many_ref']);

/** Kind-specific findings. `add(rule, message, at)` is review()'s collector. */
export function kindFindings(model, add) {
  for (const t of model.tables) {
    const kind = tableKind(t, model.project);
    const at = { table: t.name, line: t.line, col: t.column };
    if (kind === 'vector') {
      const v = vectorInfo(t);
      if (!v) { add('vector_field_missing', `Vector table ${t.name} has no vector column; add e.g. embedding vector(1536).`, at); continue; }
      const cat = { table: t.name, column: v.field, line: v.column.line, col: v.column.column };
      if (!v.dimensions) add('vector_dimensions_missing', `${t.name}.${v.field} has no dimensions; write vector(1536) or set dimensions.`, cat);
      if (v.type_dimensions && v.meta_dimensions && v.type_dimensions !== v.meta_dimensions) {
        add('vector_dimensions_mismatch', `${t.name}.${v.field} is vector(${v.type_dimensions}) but its Metadata says dimensions: ${v.meta_dimensions}.`, cat);
      }
      if (!METRICS.includes(v.metric)) add('vector_metric_unknown', `${t.name} uses metric "${v.metric}"; use ${METRICS.join(', ')}.`, at);
      if (!VECTOR_INDEXES.includes(v.index)) add('vector_index_unknown', `${t.name} uses index "${v.index}"; use ${VECTOR_INDEXES.join(', ')}.`, at);
      const payload = t.columns.filter((c) => c !== v.column && !c.pk);
      const indexed = new Set(t.indexes.flatMap((ix) => ix.columns));
      if (payload.length && !payload.some((c) => indexed.has(c.name))) {
        add('vector_payload_unindexed', `${t.name} has payload fields (${payload.slice(0, 3).map((c) => c.name).join(', ')}) but none is indexed for filtering.`, at);
      }
    }
    if (kind === 'collection') {
      if (!t.columns.some((c) => c.pk || c.name === '_id')) add('collection_missing_id', `Collection ${t.name} does not declare _id.`, at);
      const names = new Map(t.columns.map((c) => [c.name, c]));
      for (const c of t.columns) {
        if (!c.name.includes('.')) continue;
        const parent = c.name.slice(0, c.name.lastIndexOf('.')).replace(/\[\]$/, '');
        const p = names.get(parent) || names.get(parent + '[]');
        if (!p) add('collection_orphan_path', `${t.name}."${c.name}" has no parent field "${parent}" declared (as object or object[]).`, { table: t.name, column: c.name, line: c.line, col: c.column });
      }
    }
  }
  for (const r of model.refs) {
    for (const end of [r.from, r.to]) {
      const t = model.tables.find((x) => x.name === end.table);
      if (!t || tableKind(t, model.project) !== 'collection') continue;
      const c = t.columns.find((x) => x.name === end.columns[0]);
      if (c && /\[\]$/.test(c.type)) add('collection_array_ref', `${t.name}.${c.name} (${c.type}) refs ${r.from.table === t.name ? r.to.table : r.from.table}: index it for $lookup.`, { table: t.name, column: c.name, line: c.line, col: c.column });
    }
  }
}

// ------------------------------------------------------------ exporters --

const BSON = {
  objectid: 'objectId', oid: 'objectId', string: 'string', text: 'string', varchar: 'string', char: 'string', uuid: 'string',
  int: 'int', integer: 'int', smallint: 'int', int32: 'int', bigint: 'long', long: 'long', int64: 'long',
  double: 'double', float: 'double', real: 'double', number: 'double', decimal: 'decimal', numeric: 'decimal', decimal128: 'decimal',
  bool: 'bool', boolean: 'bool', date: 'date', datetime: 'date', timestamp: 'date', timestamptz: 'date',
  object: 'object', json: 'object', jsonb: 'object', array: 'array', binary: 'binData', bytes: 'binData',
};
const bsonType = (type) => {
  const base = String(type).toLowerCase().replace(/\(.*\)$/, '').replace(/\[\]$/, '');
  if (VECTOR_TYPE.test(type)) return 'array';
  return BSON[base] || 'string';
};

/** One collection's $jsonSchema, with dotted paths folded into nested objects. */
function jsonSchema(t) {
  const root = { bsonType: 'object', required: [], properties: {} };
  const ensure = (path) => {
    let node = root;
    for (const part of path) {
      const isArr = part.endsWith('[]');
      const key = part.replace(/\[\]$/, '');
      node.properties ||= {};
      let child = node.properties[key];
      if (!child) child = node.properties[key] = isArr ? { bsonType: 'array', items: { bsonType: 'object', properties: {} } } : { bsonType: 'object', properties: {} };
      node = child.bsonType === 'array' ? (child.items ||= { bsonType: 'object', properties: {} }) : child;
    }
    node.properties ||= {};
    return node;
  };
  for (const c of t.columns) {
    const parts = c.name.split('.');
    const leaf = parts.pop();
    const parent = ensure(parts);
    const isArr = /\[\]$/.test(c.type) || leaf.endsWith('[]');
    const key = leaf.replace(/\[\]$/, '');
    const existing = parent.properties[key];
    const own = isArr ? { bsonType: 'array', items: { bsonType: bsonType(c.type) } } : { bsonType: bsonType(c.type) };
    if (VECTOR_TYPE.test(c.type)) own.items = { bsonType: 'double' };
    if (c.note) own.description = c.note;
    // A field declared as object/object[] may already hold nested properties.
    parent.properties[key] = existing ? { ...own, ...existing, bsonType: own.bsonType } : own;
    if (c.not_null || c.pk) (parent.required ||= []).push(key);
  }
  const tidy = (n) => {
    if (n.required && !n.required.length) delete n.required;
    if (n.properties && !Object.keys(n.properties).length) delete n.properties;
    for (const v of Object.values(n.properties || {})) tidy(v);
    if (n.items) tidy(n.items);
    return n;
  };
  return tidy(root);
}

function mongodb(model) {
  const out = ['// MongoDB (mongosh): collections with $jsonSchema validators and indexes.', '// Generated by dbml.db from DBML-X.', ''];
  for (const t of model.tables) {
    if (tableKind(t, model.project) === 'vector') continue;
    const name = t.name.split('.').pop();
    const validationLevel = String(t.metadata?.validation || 'moderate');
    out.push(`db.createCollection(${JSON.stringify(name)}, {`);
    out.push(`  validator: { $jsonSchema: ${JSON.stringify(jsonSchema(t), null, 2).replace(/\n/g, '\n  ')} },`);
    out.push(`  validationLevel: ${JSON.stringify(validationLevel)},`);
    out.push('});');
    for (const c of t.columns) if (c.unique && !c.pk && c.name !== '_id') out.push(`db.${name}.createIndex({ ${JSON.stringify(c.name)}: 1 }, { unique: true });`);
    for (const ix of t.indexes) {
      if (ix.pk) continue;
      const keys = ix.columns.map((k) => `${JSON.stringify(k)}: 1`).join(', ');
      out.push(`db.${name}.createIndex({ ${keys} }${ix.unique || ix.name ? `, { ${[ix.unique ? 'unique: true' : '', ix.name ? `name: ${JSON.stringify(ix.name)}` : ''].filter(Boolean).join(', ')} }` : ''});`);
    }
    out.push('');
  }
  const vectors = model.tables.filter((t) => tableKind(t, model.project) === 'vector');
  for (const t of vectors) {
    const v = vectorInfo(t);
    if (!v?.dimensions) continue;
    const name = t.name.split('.').pop();
    const sim = { cosine: 'cosine', dot: 'dotProduct', euclidean: 'euclidean' }[v.metric] || 'cosine';
    const filters = t.columns.filter((c) => c !== v.column && !c.pk).map((c) => ({ type: 'filter', path: c.name }));
    out.push(`// Atlas Vector Search index for ${name}`);
    out.push(`db.createCollection(${JSON.stringify(name)});`);
    out.push(`db.${name}.createSearchIndex(${JSON.stringify(`${name}_${v.field}_vector`)}, "vectorSearch", ${JSON.stringify({ fields: [{ type: 'vector', path: v.field, numDimensions: v.dimensions, similarity: sim }, ...filters] }, null, 2)});`);
    out.push('');
  }
  return out.join('\n');
}

function pgvector(model, toSql) {
  const opclass = { cosine: 'vector_cosine_ops', dot: 'vector_ip_ops', euclidean: 'vector_l2_ops' };
  const ddl = toSql();
  const out = ['-- PostgreSQL + pgvector. Generated by dbml.db from DBML-X.', 'CREATE EXTENSION IF NOT EXISTS vector;', '', ddl.trim(), ''];
  for (const t of model.tables) {
    const v = vectorInfo(t);
    if (!v) continue;
    const table = t.name.split('.').map((p) => `"${p}"`).join('.');
    const index = VECTOR_INDEXES.includes(v.index) && v.index !== 'flat' && v.index !== 'diskann' ? v.index : 'hnsw';
    const ops = opclass[v.metric] || 'vector_cosine_ops';
    const name = `${t.name.split('.').pop()}_${v.field}_${index}_idx`;
    const withs = index === 'ivfflat' ? ' WITH (lists = 100)' : ' WITH (m = 16, ef_construction = 64)';
    out.push(`CREATE INDEX "${name}" ON ${table} USING ${index} ("${v.field}" ${ops})${withs};`);
  }
  return out.join('\n') + '\n';
}

const QDRANT_DISTANCE = { cosine: 'Cosine', dot: 'Dot', euclidean: 'Euclid' };
const payloadType = (type) => {
  const b = bsonType(type);
  if (b === 'int' || b === 'long') return 'integer';
  if (b === 'double' || b === 'decimal') return 'float';
  if (b === 'bool') return 'bool';
  if (b === 'date') return 'datetime';
  if (/^uuid$/i.test(type)) return 'uuid';
  if (/^text$/i.test(type)) return 'text';
  return 'keyword';
};

function qdrant(model) {
  const collections = [];
  for (const t of model.tables) {
    const v = vectorInfo(t);
    if (!v || tableKind(t, model.project) !== 'vector') continue;
    const indexed = new Set(t.indexes.flatMap((ix) => ix.columns));
    const payload = t.columns.filter((c) => c !== v.column && !c.pk && indexed.has(c.name));
    collections.push({
      name: t.name.split('.').pop(),
      request: `PUT /collections/${t.name.split('.').pop()}`,
      body: { vectors: { size: v.dimensions, distance: QDRANT_DISTANCE[v.metric] || 'Cosine' }, ...(v.index === 'hnsw' ? { hnsw_config: { m: 16, ef_construct: 100 } } : {}) },
      payload_indexes: payload.map((c) => ({ request: `PUT /collections/${t.name.split('.').pop()}/index`, body: { field_name: c.name, field_schema: payloadType(c.type) } })),
    });
  }
  return JSON.stringify({ generated_by: 'dbml.db from DBML-X', target: 'qdrant', collections }, null, 2) + '\n';
}

function pinecone(model) {
  const indexes = [];
  for (const t of model.tables) {
    const v = vectorInfo(t);
    if (!v || tableKind(t, model.project) !== 'vector') continue;
    indexes.push({
      name: t.name.split('.').pop().replace(/_/g, '-').toLowerCase(),
      dimension: v.dimensions,
      metric: v.metric === 'dot' ? 'dotproduct' : v.metric,
      spec: { serverless: { cloud: String(t.metadata?.cloud || 'aws'), region: String(t.metadata?.region || 'us-east-1') } },
      metadata_fields: t.columns.filter((c) => c !== v.column && !c.pk).map((c) => c.name),
    });
  }
  return JSON.stringify({ generated_by: 'dbml.db from DBML-X', target: 'pinecone', indexes }, null, 2) + '\n';
}

/** Non-SQL export targets: name -> {kind, extension, run(model, toSql)}. */
export const EXPORT_TARGETS = {
  mongodb: { kind: 'collection', extension: 'mongodb.js', run: (m) => mongodb(m) },
  pgvector: { kind: 'vector', extension: 'pgvector.sql', run: (m, toSql) => pgvector(m, toSql) },
  qdrant: { kind: 'vector', extension: 'qdrant.json', run: (m) => qdrant(m) },
  pinecone: { kind: 'vector', extension: 'pinecone.json', run: (m) => pinecone(m) },
};

// Deploy DBML to a live Postgres (a c0mpute db, or any Postgres 12+).
//
//   INTROSPECT_SQL                 one read-only statement: the live schema as JSON (row.schema)
//   liveToDbml(schema)             that JSON as DBML the editor opens (Pull live -> DBML)
//   planMigration(dbml, schema)    desired DBML vs live -> ordered SQL steps, destructive ones flagged
//   applyScript(plan, dbml)        the steps + a _dbml_migrations row, as one atomic script
//   MIGRATION_HISTORY_SQL          the last 50 migrations (callers treat "does not exist" as none)
//
// Identifiers in generated SQL are always double quoted and always schema qualified.
// The c0mpute db door (POST /v1/sql) runs a multi-statement string through Bun's
// unsafe() as ONE simple-protocol Query, which Postgres runs as a single implicit
// transaction: any failing statement rolls every statement back. The script has no
// explicit BEGIN/COMMIT on purpose: an explicit block that fails half way leaves the
// door's pooled connection in an aborted transaction for the next request.

import { createHash, randomBytes } from 'node:crypto';
import { Parser } from '@dbml/core';
import { diagnostics, InputError, MAX_INPUT_BYTES } from './dbml.js';

export const MIGRATIONS_TABLE = '_dbml_migrations';

// ---------------------------------------------------------------- introspection

const EXT_OWNED = (classid, objid) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${classid}'::regclass AND d.objid = ${objid} AND d.deptype = 'e')`;

const KEYS = (arr, rel) =>
  `(SELECT json_agg(a.attname ORDER BY k.ord) FROM unnest(${arr}) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = ${rel} AND a.attnum = k.attnum)`;

/**
 * One statement, no semicolons, no transaction control: it passes the door's
 * readOnly check. Answers one row with one json column `schema`.
 */
export const INTROSPECT_SQL = `WITH ns AS (
  SELECT n.oid, n.nspname FROM pg_namespace n
  WHERE n.nspname NOT IN ('information_schema', 'topology', 'tiger', 'tiger_data')
    AND n.nspname !~ '^pg_'
    AND ${EXT_OWNED('pg_namespace', 'n.oid')}
), tbl AS (
  SELECT c.oid, ns.nspname AS schema, c.relname AS name, obj_description(c.oid, 'pg_class') AS comment
  FROM pg_class c JOIN ns ON ns.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
    AND ${EXT_OWNED('pg_class', 'c.oid')}
    AND NOT (ns.nspname = 'public' AND c.relname IN ('${MIGRATIONS_TABLE}', 'c0mpute_collections', 'spatial_ref_sys'))
    AND NOT (ns.nspname = 'public' AND c.relname LIKE 'vec\\_%' AND to_regclass('public.c0mpute_collections') IS NOT NULL)
)
SELECT json_build_object(
  'version', 1,
  'server_version', current_setting('server_version'),
  'schemas', COALESCE((SELECT json_agg(ns.nspname ORDER BY ns.nspname) FROM ns), '[]'::json),
  'extensions', COALESCE((SELECT json_agg(json_build_object('name', e.extname, 'version', e.extversion) ORDER BY e.extname) FROM pg_extension e), '[]'::json),
  'enums', COALESCE((
    SELECT json_agg(json_build_object(
      'schema', ns.nspname, 'name', t.typname,
      'values', (SELECT json_agg(v.enumlabel ORDER BY v.enumsortorder) FROM pg_enum v WHERE v.enumtypid = t.oid)
    ) ORDER BY ns.nspname, t.typname)
    FROM pg_type t JOIN ns ON ns.oid = t.typnamespace
    WHERE t.typtype = 'e' AND ${EXT_OWNED('pg_type', 't.oid')}
  ), '[]'::json),
  'tables', COALESCE((
    SELECT json_agg(json_build_object(
      'schema', tbl.schema, 'name', tbl.name, 'comment', tbl.comment,
      'columns', (
        SELECT COALESCE(json_agg(json_build_object(
          'name', a.attname,
          'type', format_type(a.atttypid, a.atttypmod),
          'not_null', a.attnotnull,
          'default', pg_get_expr(ad.adbin, ad.adrelid),
          'identity', NULLIF(a.attidentity::text, ''),
          'generated', NULLIF(a.attgenerated::text, ''),
          'enum', CASE WHEN ty.typtype = 'e' THEN json_build_object('schema', tn.nspname, 'name', ty.typname) END,
          'comment', col_description(tbl.oid, a.attnum)
        ) ORDER BY a.attnum), '[]'::json)
        FROM pg_attribute a
        JOIN pg_type ty ON ty.oid = a.atttypid
        JOIN pg_namespace tn ON tn.oid = ty.typnamespace
        LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
        WHERE a.attrelid = tbl.oid AND a.attnum > 0 AND NOT a.attisdropped
      ),
      'primary_key', (
        SELECT json_build_object('name', co.conname, 'columns', ${KEYS('co.conkey', 'co.conrelid')})
        FROM pg_constraint co WHERE co.conrelid = tbl.oid AND co.contype = 'p'
      ),
      'uniques', (
        SELECT COALESCE(json_agg(json_build_object('name', co.conname, 'columns', ${KEYS('co.conkey', 'co.conrelid')}) ORDER BY co.conname), '[]'::json)
        FROM pg_constraint co WHERE co.conrelid = tbl.oid AND co.contype = 'u'
      ),
      'indexes', (
        SELECT COALESCE(json_agg(json_build_object(
          'name', ic.relname,
          'unique', i.indisunique,
          'method', am.amname,
          'where', pg_get_expr(i.indpred, i.indrelid),
          'definition', pg_get_indexdef(i.indexrelid),
          'keys', (
            SELECT json_agg(json_build_object(
              'column', CASE WHEN k.attnum > 0 THEN (SELECT x.attname FROM pg_attribute x WHERE x.attrelid = i.indrelid AND x.attnum = k.attnum) END,
              'expr', pg_get_indexdef(i.indexrelid, k.ord::int, true),
              'opclass', oc.opcname,
              'opclass_default', oc.opcdefault
            ) ORDER BY k.ord)
            FROM unnest(i.indkey::int2[], i.indclass::oid[]) WITH ORDINALITY k(attnum, opc, ord)
            LEFT JOIN pg_opclass oc ON oc.oid = k.opc
            WHERE k.ord <= i.indnkeyatts
          )
        ) ORDER BY ic.relname), '[]'::json)
        FROM pg_index i
        JOIN pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_am am ON am.oid = ic.relam
        WHERE i.indrelid = tbl.oid
          AND NOT EXISTS (SELECT 1 FROM pg_constraint co WHERE co.conindid = i.indexrelid AND co.contype IN ('p', 'u', 'x'))
      ),
      'foreign_keys', (
        SELECT COALESCE(json_agg(json_build_object(
          'name', co.conname,
          'columns', ${KEYS('co.conkey', 'co.conrelid')},
          'ref_schema', rn.nspname, 'ref_table', rc.relname,
          'ref_columns', ${KEYS('co.confkey', 'co.confrelid')},
          'on_delete', co.confdeltype::text, 'on_update', co.confupdtype::text
        ) ORDER BY co.conname), '[]'::json)
        FROM pg_constraint co
        JOIN pg_class rc ON rc.oid = co.confrelid
        JOIN pg_namespace rn ON rn.oid = rc.relnamespace
        WHERE co.conrelid = tbl.oid AND co.contype = 'f'
      ),
      'checks', (
        SELECT COALESCE(json_agg(json_build_object('name', co.conname, 'definition', pg_get_constraintdef(co.oid)) ORDER BY co.conname), '[]'::json)
        FROM pg_constraint co WHERE co.conrelid = tbl.oid AND co.contype = 'c'
      )
    ) ORDER BY tbl.schema, tbl.name)
    FROM tbl
  ), '[]'::json)
) AS schema`;

/** Create the history table (idempotent). */
export const MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS public."${MIGRATIONS_TABLE}" (
  id bigserial PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now(),
  checksum text,
  dbml text,
  sql text,
  steps int,
  source text
)`;

/**
 * The last 50 migrations, newest first, without the big dbml/sql columns. On a
 * database that never had a migration this fails with SQLSTATE 42P01
 * ("relation ... does not exist"): treat that as an empty history
 * (isMissingTable(err)). One statement, so it runs through the readOnly door.
 */
export const MIGRATION_HISTORY_SQL = `SELECT id, applied_at, checksum, steps, source, length(sql) AS sql_bytes FROM public."${MIGRATIONS_TABLE}" ORDER BY id DESC LIMIT 50`;

/** True for "the history table does not exist yet" errors (an empty history). */
export const isMissingTable = (err) => /42P01|does not exist/i.test(String(err?.code || '') + ' ' + String(err?.message || err || ''));

// ---------------------------------------------------------------- helpers

const SIMPLE = /^[a-z_][a-z0-9_]*$/;
const DBML_SIMPLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** SQL identifier, always double quoted. */
export const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;
const qt = (schema, name) => `${qi(schema || 'public')}.${qi(name)}`;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const key = (schema, name) => `${schema || 'public'}.${name}`;
const display = (schema, name) => (schema && schema !== 'public' ? `${schema}.${name}` : name);
const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const INT_RANK = { smallint: 1, integer: 2, bigint: 3, numeric: 4 };

/** Canonical lower-case Postgres spelling of a type, for comparison. */
export function canonType(raw) {
  let s = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').replace(/"/g, '');
  let arr = '';
  const m = /((?:\[\d*\])+)$/.exec(s);
  if (m) {
    arr = m[1].replace(/\d+/g, '');
    s = s.slice(0, -m[1].length).trim();
  }
  if (s.endsWith(' array')) { arr += '[]'; s = s.slice(0, -6); }
  const p = /^([a-z0-9_ .]+?)(\([^)]*\))?( with(?:out)? time zone)?$/.exec(s);
  if (p) {
    let [, base, args = '', tz = ''] = p;
    const alias = {
      int: 'integer', int4: 'integer', integer: 'integer', serial: 'integer', serial4: 'integer',
      int8: 'bigint', bigint: 'bigint', bigserial: 'bigint', serial8: 'bigint',
      int2: 'smallint', smallint: 'smallint', smallserial: 'smallint', serial2: 'smallint',
      bool: 'boolean', boolean: 'boolean',
      float8: 'double precision', float: 'double precision', double: 'double precision', 'double precision': 'double precision',
      float4: 'real', real: 'real',
      decimal: 'numeric', numeric: 'numeric',
      varchar: 'character varying', 'character varying': 'character varying',
      char: 'character', character: 'character', bpchar: 'character',
      varbit: 'bit varying',
    };
    if (base === 'timestamptz') { base = 'timestamp'; tz = ' with time zone'; }
    else if (base === 'timetz') { base = 'time'; tz = ' with time zone'; }
    if ((base === 'timestamp' || base === 'time') && !tz) tz = ' without time zone';
    if (base === 'character' && !args) args = '(1)';
    base = alias[base] || base;
    s = `${base}${args}${tz}`;
  }
  return s + arr;
}

const isSerial = (t) => /^(small|big)?serial[248]?$/i.test(String(t).trim());

/** Changing `from` to `to` keeps every value (a cast that cannot fail or truncate). */
export function isWidening(from, to) {
  const a = canonType(from);
  const b = canonType(to);
  if (a === b) return true;
  if (b === 'text' || b === 'character varying') return !a.endsWith('[]') || b === 'text';
  const base = (t) => t.replace(/\(.*$/, '');
  if (INT_RANK[base(a)] && INT_RANK[base(b)] && base(a) !== 'numeric') {
    if (b === 'numeric') return true;
    if (base(b) === 'numeric') {
      const [p, s] = (b.match(/\((\d+)(?:,(\d+))?\)/) || []).slice(1).map(Number);
      const digits = { smallint: 5, integer: 10, bigint: 19 }[a];
      return p - (s || 0) >= digits;
    }
    return INT_RANK[a] <= INT_RANK[b];
  }
  if (a === 'real' && b === 'double precision') return true;
  const len = (t) => Number((t.match(/\((\d+)\)$/) || [])[1]);
  if (/^character( varying)?\(\d+\)$/.test(a) && /^character varying\(\d+\)$/.test(b)) return len(b) >= len(a);
  if (/^numeric\(\d+(,\d+)?\)$/.test(a) && /^numeric\(\d+(,\d+)?\)$/.test(b)) {
    const [p1, s1 = 0] = a.match(/\d+/g).map(Number);
    const [p2, s2 = 0] = b.match(/\d+/g).map(Number);
    return p2 - s2 >= p1 - s1 && s2 >= s1;
  }
  if (/^numeric\(/.test(a) && b === 'numeric') return true;
  if (/^timestamp(\(\d\))? without time zone$/.test(a) && /^timestamp(\(\d\))? with time zone$/.test(b)) return true;
  return false;
}

/** A default expression in a comparable form. */
export function normDefault(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  for (;;) {
    const m = /^\((.*)\)$/s.exec(s);
    if (m && balanced(m[1])) s = m[1].trim();
    else break;
  }
  const lit1 = /^'((?:[^']|'')*)'(?:::[a-z_][\w .]*(?:\([\d, ]*\))?(?:\[\])*|::"[^"]+"(?:\."[^"]+")?)*$/is.exec(s);
  if (lit1) {
    if (/^-?\d+(\.\d+)?$/.test(lit1[1])) return String(Number(lit1[1])) === lit1[1] ? lit1[1] : lit1[1];
    return `'${lit1[1]}'`;
  }
  const num = /^(-?\d+(?:\.\d+)?)(?:::[a-z ]+(?:\([\d, ]*\))?)?$/i.exec(s);
  if (num) return num[1];
  return s.replace(/\s+/g, ' ').toLowerCase();
}

function balanced(s) {
  let depth = 0;
  let q = false;
  for (const c of s) {
    if (c === "'") q = !q;
    if (q) continue;
    if (c === '(') depth++;
    if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

const normExpr = (e) => String(e).toLowerCase().replace(/::[a-z_ ]+(\(\d+(,\d+)?\))?(\[\])?/g, '').replace(/["()\s]/g, '');

const FK_ACTION = { a: null, r: 'restrict', c: 'cascade', n: 'set null', d: 'set default' };
const normAction = (a) => {
  const s = String(a || '').toLowerCase().trim();
  return !s || s === 'no action' ? null : s;
};

const VECTOR_METHODS = new Set(['hnsw', 'ivfflat']);
const METRIC_OPS = { cosine: 'vector_cosine_ops', dot: 'vector_ip_ops', ip: 'vector_ip_ops', euclidean: 'vector_l2_ops', l2: 'vector_l2_ops' };

// ---------------------------------------------------------------- the live side

function asSchema(schemaJson) {
  let s = schemaJson;
  if (typeof s === 'string') s = JSON.parse(s);
  if (s && typeof s === 'object' && 'schema' in s && !('tables' in s)) s = typeof s.schema === 'string' ? JSON.parse(s.schema) : s.schema;
  if (!s || typeof s !== 'object') throw new InputError('live schema: expected the JSON INTROSPECT_SQL returns');
  return { schemas: s.schemas || null, extensions: s.extensions || [], enums: s.enums || [], tables: s.tables || [] };
}

/** The live schema in the same shape as the desired one. */
function liveModel(schemaJson) {
  const s = asSchema(schemaJson);
  const enums = new Map();
  for (const e of s.enums) enums.set(key(e.schema, e.name), { schema: e.schema, name: e.name, values: e.values || [] });
  const tables = new Map();
  const fks = [];
  for (const t of s.tables) {
    const k = key(t.schema, t.name);
    const columns = new Map();
    for (const c of t.columns || []) {
      const serialDefault = /^nextval\(/i.test(String(c.default || ''));
      columns.set(c.name, {
        name: c.name,
        type: c.type,
        canon: c.enum ? `enum:${key(c.enum.schema, c.enum.name)}` : canonType(c.type),
        enum: c.enum || null,
        notNull: !!c.not_null,
        increment: !!c.identity || serialDefault,
        identity: c.identity || null,
        serial: serialDefault,
        generated: c.generated || null,
        default: c.identity || serialDefault ? null : c.default ?? null,
        note: c.comment ?? null,
      });
    }
    const uniques = (t.uniques || []).map((u) => ({ name: u.name, columns: u.columns, constraint: true }));
    const indexes = [];
    const skipped = [];
    for (const ix of t.indexes || []) {
      if (ix.where) { skipped.push(ix); continue; }
      const keys = (ix.keys || []).map((kk) => ({
        column: kk.column || null,
        expr: kk.column ? null : kk.expr,
        opclass: VECTOR_METHODS.has(ix.method) || kk.opclass_default === false ? kk.opclass : null,
      }));
      if (ix.unique && (ix.method === 'btree') && keys.every((kk) => kk.column && !kk.opclass)) {
        uniques.push({ name: ix.name, columns: keys.map((kk) => kk.column), constraint: false });
      } else {
        indexes.push({ name: ix.name, unique: !!ix.unique, method: ix.method, keys });
      }
    }
    tables.set(k, {
      schema: t.schema,
      name: t.name,
      note: t.comment ?? null,
      columns,
      pk: t.primary_key ? { name: t.primary_key.name, columns: t.primary_key.columns } : null,
      uniques,
      indexes,
      skippedIndexes: skipped,
      checks: t.checks || [],
    });
    for (const f of t.foreign_keys || []) {
      fks.push({
        name: f.name,
        from: k,
        fromSchema: t.schema,
        fromTable: t.name,
        columns: f.columns,
        to: key(f.ref_schema, f.ref_table),
        toSchema: f.ref_schema,
        toTable: f.ref_table,
        refColumns: f.ref_columns,
        onDelete: FK_ACTION[f.on_delete] ?? null,
        onUpdate: FK_ACTION[f.on_update] ?? null,
      });
    }
  }
  const schemas = new Set(s.schemas || ['public']);
  for (const t of s.tables) schemas.add(t.schema);
  for (const e of s.enums) schemas.add(e.schema);
  return { schemas, extensions: new Set(s.extensions.map((e) => e.name)), enums, tables, fks };
}

// ---------------------------------------------------------------- the desired side

function parseDesired(dbml) {
  if (typeof dbml !== 'string' || !dbml.trim()) throw new InputError('dbml is required');
  if (Buffer.byteLength(dbml) > MAX_INPUT_BYTES) throw new InputError(`dbml is over ${MAX_INPUT_BYTES} bytes`, 413);
  let db;
  try {
    db = new Parser().parse(dbml, 'dbmlv2');
  } catch (err) {
    const e = new InputError('the DBML does not parse', 422);
    e.errors = diagnostics(err);
    throw e;
  }
  const enums = new Map();
  for (const s of db.schemas) for (const e of s.enums) enums.set(key(s.name, e.name), { schema: s.name, name: e.name, values: e.values.map((v) => v.name) });

  const tables = new Map();
  const fks = [];
  const seenFk = new Set();
  for (const s of db.schemas) {
    for (const t of s.tables) {
      const k = key(s.name, t.name);
      const meta = {};
      for (const [mk, mv] of Object.entries(t.metadata || {})) meta[mk] = mv && typeof mv === 'object' && 'value' in mv ? mv.value : mv;
      const columns = new Map();
      const pkCols = [];
      const uniques = [];
      for (const f of t.fields) {
        const ty = f.type || {};
        const enumKey = key(ty.schemaName || 'public', ty.type_name);
        const isEnum = enums.has(enumKey);
        const serial = !isEnum && isSerial(ty.type_name);
        const sqlType = isEnum ? qt(ty.schemaName || 'public', ty.type_name) : serial ? canonType(ty.type_name) : String(ty.type_name);
        if (f.pk) pkCols.push(f.name);
        if (f.unique && !f.pk) uniques.push({ name: null, columns: [f.name], origin: 'column' });
        columns.set(f.name, {
          name: f.name,
          type: isEnum ? enumKey : String(ty.type_name),
          sqlType,
          canon: isEnum ? `enum:${enumKey}` : canonType(ty.type_name),
          enumKey: isEnum ? enumKey : null,
          notNull: !!f.not_null || !!f.pk,
          increment: !!f.increment || serial,
          default: defaultSql(f.dbdefault),
          note: f.note || null,
        });
      }
      const indexes = [];
      for (const ix of t.indexes) {
        const cols = ix.columns.map((c) => (c.type === 'column' ? { column: c.value, expr: null } : { column: null, expr: c.value }));
        if (ix.pk) {
          for (const c of cols) if (c.column && !pkCols.includes(c.column)) pkCols.push(c.column);
          continue;
        }
        const method = ix.type ? String(ix.type).toLowerCase() : 'btree';
        const ops = opclassesFromNote(ix.note);
        const keys = cols.map((c, i) => {
          let opclass = ops[i] || null;
          if (!opclass && VECTOR_METHODS.has(method) && c.column && /^vector\(/.test(columns.get(c.column)?.canon || '')) {
            opclass = METRIC_OPS[String(meta.metric || 'cosine').toLowerCase()] || 'vector_cosine_ops';
          }
          return { ...c, opclass };
        });
        if (ix.unique && method === 'btree' && keys.every((kk) => kk.column && !kk.opclass)) {
          uniques.push({ name: ix.name || null, columns: keys.map((kk) => kk.column), origin: 'index' });
        } else {
          indexes.push({ name: ix.name || null, unique: !!ix.unique, method, keys });
        }
      }
      tables.set(k, {
        schema: s.name,
        name: t.name,
        note: t.note || null,
        columns,
        pk: pkCols.length ? { name: null, columns: pkCols } : null,
        uniques,
        indexes,
      });
    }
    for (const r of s.refs) {
      const [a, b] = r.endpoints;
      const many = (e) => String(e.relation || '').includes('*');
      let from = a;
      let to = b;
      if (many(a) && many(b)) continue; // many-to-many: no FK, warned below
      if (many(b) && !many(a)) { from = b; to = a; }
      const fk = {
        name: r.name || null,
        from: key(from.schemaName || 'public', from.tableName),
        fromSchema: from.schemaName || 'public',
        fromTable: from.tableName,
        columns: [...from.fieldNames],
        to: key(to.schemaName || 'public', to.tableName),
        toSchema: to.schemaName || 'public',
        toTable: to.tableName,
        refColumns: [...to.fieldNames],
        onDelete: normAction(r.onDelete),
        onUpdate: normAction(r.onUpdate),
      };
      const sig = fkSig(fk);
      if (seenFk.has(sig)) continue;
      seenFk.add(sig);
      fks.push(fk);
    }
  }
  return { enums, tables, fks, manyToMany: db.schemas.flatMap((s) => s.refs).filter((r) => r.endpoints.every((e) => String(e.relation).includes('*'))) };
}

function opclassesFromNote(note) {
  const m = /opclass\s*:\s*([^\n;]+)/i.exec(String(note || ''));
  return m ? m[1].split(',').map((x) => x.trim()).map((x) => (x === '-' || !x ? null : x)) : [];
}

function defaultSql(d) {
  if (!d) return null;
  if (d.type === 'number') return String(d.value);
  if (d.type === 'boolean') return String(d.value).toLowerCase();
  if (d.type === 'string') return lit(d.value);
  return String(d.value);
}

const fkSig = (f) => `${f.from}(${f.columns.join(',')})>${f.to}(${f.refColumns.join(',')})`;
const uniqSig = (u) => u.columns.join(',');
const ixSig = (ix) => `${ix.unique ? 'u' : ''}|${ix.method || 'btree'}|${ix.keys.map((k) => `${k.column ? normExpr(k.column) : normExpr(k.expr)}:${k.opclass || ''}`).join(',')}`;

// ---------------------------------------------------------------- planning

const PHASES = ['schema', 'extension', 'enum', 'create_table', 'add_column', 'alter_column', 'primary_key', 'comment', 'unique', 'index', 'foreign_key', 'drop_foreign_key', 'drop_index', 'drop_column', 'drop_table', 'drop_enum'];

function ident63(s) {
  return s.length <= 63 ? s : `${s.slice(0, 54)}_${createHash('sha1').update(s).digest('hex').slice(0, 8)}`;
}

function colDef(c) {
  let s = `${qi(c.name)} ${c.sqlType}`;
  if (c.increment && /^(integer|bigint|smallint)$/.test(canonType(c.sqlType))) s += ' GENERATED BY DEFAULT AS IDENTITY';
  else if (c.default !== null) s += ` DEFAULT ${c.default}`;
  if (c.notNull) s += ' NOT NULL';
  return s;
}

function ixKeySql(k) {
  const base = k.column ? qi(k.column) : `(${k.expr})`;
  return k.opclass ? `${base} ${k.opclass}` : base;
}

function ixName(t, ix) {
  if (ix.name) return ix.name;
  const parts = ix.keys.map((k) => (k.column ? k.column : 'expr'));
  return ident63(`${t.name}_${parts.join('_')}_${ix.unique ? 'key' : 'idx'}`);
}

function createIndexSql(t, ix) {
  const using = ix.method && ix.method !== 'btree' ? ` USING ${ix.method}` : '';
  return `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${qi(ixName(t, ix))} ON ${qt(t.schema, t.name)}${using} (${ix.keys.map(ixKeySql).join(', ')});`;
}

function fkSql(f) {
  const name = f.name || ident63(`${f.fromTable}_${f.columns.join('_')}_fkey`);
  let s = `ALTER TABLE ${qt(f.fromSchema, f.fromTable)} ADD CONSTRAINT ${qi(name)} FOREIGN KEY (${f.columns.map(qi).join(', ')}) REFERENCES ${qt(f.toSchema, f.toTable)} (${f.refColumns.map(qi).join(', ')})`;
  if (f.onDelete) s += ` ON DELETE ${f.onDelete.toUpperCase()}`;
  if (f.onUpdate) s += ` ON UPDATE ${f.onUpdate.toUpperCase()}`;
  return `${s};`;
}

function neededExtensions(desired) {
  const need = new Set();
  for (const t of desired.tables.values()) {
    for (const c of t.columns.values()) {
      if (/^(vector|halfvec|sparsevec)\(/.test(c.canon)) need.add('vector');
      if (/^(geometry|geography|box2d|box3d)\b/.test(c.canon)) need.add('postgis');
    }
    for (const ix of t.indexes) if (VECTOR_METHODS.has(ix.method)) need.add('vector');
  }
  return [...need].sort(byKey);
}

/**
 * Desired DBML vs the live schema (INTROSPECT_SQL's JSON): the steps that make
 * the database match the DBML. Destructive steps (drops, narrowing type
 * changes) are always listed; they are in `sql` only with allowDestructive.
 */
export function planMigration(desiredDbml, schemaJson, { allowDestructive = false } = {}) {
  const desired = parseDesired(desiredDbml);
  const live = liveModel(schemaJson);
  const steps = [];
  const warnings = [];
  const add = (kind, sql, reason, destructive = false) => steps.push({ kind, sql, reason, destructive });

  // Schemas.
  const wantSchemas = new Set([...desired.tables.values(), ...desired.enums.values()].map((x) => x.schema));
  for (const sc of [...wantSchemas].sort(byKey)) if (!live.schemas.has(sc)) add('schema', `CREATE SCHEMA IF NOT EXISTS ${qi(sc)};`, `new schema ${sc}`);

  // Extensions.
  const extensions = neededExtensions(desired);
  for (const e of extensions) if (!live.extensions.has(e)) add('extension', `CREATE EXTENSION IF NOT EXISTS ${qi(e)};`, `${e} is needed by the schema`);

  // Enums.
  for (const [k, e] of [...desired.enums].sort(([a], [b]) => byKey(a, b))) {
    const have = live.enums.get(k);
    if (!have) {
      add('enum', `CREATE TYPE ${qt(e.schema, e.name)} AS ENUM (${e.values.map(lit).join(', ')});`, `new enum ${display(e.schema, e.name)}`);
      continue;
    }
    const known = new Set(have.values);
    e.values.forEach((v, i) => {
      if (known.has(v)) return;
      const after = e.values.slice(0, i).reverse().find((x) => known.has(x));
      const before = e.values.slice(i + 1).find((x) => known.has(x));
      const pos = after !== undefined ? ` AFTER ${lit(after)}` : before !== undefined ? ` BEFORE ${lit(before)}` : '';
      add('enum', `ALTER TYPE ${qt(e.schema, e.name)} ADD VALUE IF NOT EXISTS ${lit(v)}${pos};`, `new value ${v} in ${display(e.schema, e.name)}`);
      known.add(v);
      for (const t of desired.tables.values()) for (const c of t.columns.values()) {
        if (c.enumKey === k && c.default === lit(v)) warnings.push(`${display(t.schema, t.name)}.${c.name} defaults to the new enum value ${v}: Postgres cannot use a value added in the same transaction; apply the enum change first, then the default.`);
      }
    });
    const dropped = have.values.filter((v) => !e.values.includes(v));
    if (dropped.length) warnings.push(`enum ${display(e.schema, e.name)}: Postgres cannot drop enum values (${dropped.join(', ')}); they stay.`);
    const order = have.values.filter((v) => e.values.includes(v));
    const want = e.values.filter((v) => have.values.includes(v));
    if (order.join('\u0000') !== want.join('\u0000')) warnings.push(`enum ${display(e.schema, e.name)}: the live value order differs and cannot be changed in place.`);
  }

  // Tables.
  const desiredKeys = [...desired.tables.keys()].sort(byKey);
  for (const k of desiredKeys) {
    const t = desired.tables.get(k);
    const lt = live.tables.get(k);
    if (!lt) {
      const lines = [...t.columns.values()].map((c) => `  ${colDef(c)}`);
      if (t.pk) lines.push(`  PRIMARY KEY (${t.pk.columns.map(qi).join(', ')})`);
      for (const u of t.uniques) {
        if (u.origin === 'column') lines.push(`  UNIQUE (${u.columns.map(qi).join(', ')})`);
      }
      add('create_table', `CREATE TABLE ${qt(t.schema, t.name)} (\n${lines.join(',\n')}\n);`, `new table ${display(t.schema, t.name)}`);
      if (t.note) add('comment', `COMMENT ON TABLE ${qt(t.schema, t.name)} IS ${lit(t.note)};`, `note on ${display(t.schema, t.name)}`);
      for (const c of t.columns.values()) if (c.note) add('comment', `COMMENT ON COLUMN ${qt(t.schema, t.name)}.${qi(c.name)} IS ${lit(c.note)};`, `note on ${display(t.schema, t.name)}.${c.name}`);
      for (const u of t.uniques) if (u.origin === 'index') add('unique', createIndexSql(t, { name: u.name, unique: true, method: 'btree', keys: u.columns.map((c) => ({ column: c })) }), `unique (${u.columns.join(', ')}) on ${display(t.schema, t.name)}`);
      for (const ix of t.indexes) add('index', createIndexSql(t, ix), `index on ${display(t.schema, t.name)}`);
      continue;
    }
    const tn = display(t.schema, t.name);
    const table = qt(t.schema, t.name);
    for (const c of t.columns.values()) {
      const lc = lt.columns.get(c.name);
      if (!lc) {
        if (c.notNull && c.default === null && !c.increment) warnings.push(`${tn}.${c.name} is NOT NULL with no default: adding it fails if ${tn} has rows.`);
        add('add_column', `ALTER TABLE ${table} ADD COLUMN ${colDef(c)};`, `new column ${tn}.${c.name}`);
        if (c.note) add('comment', `COMMENT ON COLUMN ${table}.${qi(c.name)} IS ${lit(c.note)};`, `note on ${tn}.${c.name}`);
        continue;
      }
      const col = qi(c.name);
      if (lc.generated) {
        if (lc.canon !== c.canon) warnings.push(`${tn}.${c.name} is a generated column; its type is not changed here.`);
        continue;
      }
      if (lc.canon !== c.canon) {
        const widening = !c.enumKey && !lc.enum && isWidening(lc.type, c.sqlType);
        add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} TYPE ${c.sqlType} USING ${col}::${c.sqlType};`,
          `${tn}.${c.name}: ${lc.type} -> ${c.type}${widening ? '' : ' (may fail or lose data)'}`, !widening);
      }
      if (c.increment && !lc.increment) {
        if (lc.default === null && /^(integer|bigint|smallint)$/.test(c.canon)) add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} ADD GENERATED BY DEFAULT AS IDENTITY;`, `${tn}.${c.name} becomes an identity column`);
        else warnings.push(`${tn}.${c.name}: increment is not applied (the column has a default or is not an integer).`);
      } else if (!c.increment && lc.identity) {
        add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} DROP IDENTITY IF EXISTS;`, `${tn}.${c.name} is no longer an identity column`);
      } else if (!c.increment && lc.serial) {
        warnings.push(`${tn}.${c.name} is a serial column live; its sequence default is kept.`);
      }
      if (!c.increment) {
        const want = normDefault(c.default);
        const have = normDefault(lc.default);
        if (want !== have) {
          if (c.default === null) add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} DROP DEFAULT;`, `${tn}.${c.name}: drop default ${lc.default}`);
          else add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} SET DEFAULT ${c.default};`, `${tn}.${c.name}: default ${c.default}`);
        }
      }
      const livePk = lt.pk?.columns || [];
      if (c.notNull && !lc.notNull) {
        warnings.push(`${tn}.${c.name} becomes NOT NULL: this fails if any row has NULL there.`);
        add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} SET NOT NULL;`, `${tn}.${c.name}: not null`);
      } else if (!c.notNull && lc.notNull && !livePk.includes(c.name) && !(t.pk?.columns || []).includes(c.name)) {
        add('alter_column', `ALTER TABLE ${table} ALTER COLUMN ${col} DROP NOT NULL;`, `${tn}.${c.name}: allow null`);
      }
      if ((c.note || null) !== (lc.note || null)) add('comment', `COMMENT ON COLUMN ${table}.${col} IS ${c.note ? lit(c.note) : 'NULL'};`, `note on ${tn}.${c.name}`);
    }
    for (const [name] of [...lt.columns].filter(([n]) => !t.columns.has(n))) {
      add('drop_column', `ALTER TABLE ${table} DROP COLUMN ${qi(name)};`, `${tn}.${name} is not in the DBML (its data is deleted; a rename shows up as drop + add)`, true);
    }
    if ((t.note || null) !== (lt.note || null)) add('comment', `COMMENT ON TABLE ${table} IS ${t.note ? lit(t.note) : 'NULL'};`, `note on ${tn}`);

    // Primary key.
    const wantPk = (t.pk?.columns || []).join(',');
    const havePk = (lt.pk?.columns || []).join(',');
    if (wantPk !== havePk) {
      if (lt.pk) add('primary_key', `ALTER TABLE ${table} DROP CONSTRAINT ${qi(lt.pk.name)};`, `${tn}: primary key (${havePk}) replaced`, true);
      if (t.pk) add('primary_key', `ALTER TABLE ${table} ADD PRIMARY KEY (${t.pk.columns.map(qi).join(', ')});`, `${tn}: primary key (${wantPk})`, !!lt.pk);
    }

    // Unique sets.
    const liveU = new Map(lt.uniques.map((u) => [uniqSig(u), u]));
    const wantU = new Set();
    for (const u of t.uniques) {
      const sig = uniqSig(u);
      wantU.add(sig);
      if (liveU.has(sig)) continue;
      if (u.origin === 'column') add('unique', `ALTER TABLE ${table} ADD CONSTRAINT ${qi(ident63(`${t.name}_${u.columns.join('_')}_key`))} UNIQUE (${u.columns.map(qi).join(', ')});`, `${tn}: unique (${u.columns.join(', ')})`);
      else add('unique', createIndexSql(t, { name: u.name, unique: true, method: 'btree', keys: u.columns.map((c) => ({ column: c })) }), `${tn}: unique (${u.columns.join(', ')})`);
    }
    for (const [sig, u] of [...liveU].sort(([a], [b]) => byKey(a, b))) {
      if (wantU.has(sig)) continue;
      const sql = u.constraint ? `ALTER TABLE ${table} DROP CONSTRAINT ${qi(u.name)};` : `DROP INDEX ${qt(t.schema, u.name)};`;
      add('drop_index', sql, `${tn}: unique (${u.columns.join(', ')}) is not in the DBML`, true);
    }

    // Plain indexes.
    const liveIx = new Map(lt.indexes.map((ix) => [ixSig(ix), ix]));
    const wantIx = new Set();
    for (const ix of t.indexes) {
      const sig = ixSig(ix);
      wantIx.add(sig);
      if (!liveIx.has(sig)) add('index', createIndexSql(t, ix), `index on ${tn} (${ix.keys.map((x) => x.column || x.expr).join(', ')})`);
    }
    for (const [sig, ix] of [...liveIx].sort(([a], [b]) => byKey(a, b))) {
      if (!wantIx.has(sig)) add('drop_index', `DROP INDEX ${qt(t.schema, ix.name)};`, `index ${ix.name} on ${tn} is not in the DBML`, true);
    }
    for (const ix of lt.skippedIndexes) warnings.push(`partial index ${ix.name} on ${tn} is not managed (DBML has no WHERE); it is left alone.`);
  }

  // Foreign keys.
  const liveFk = new Map(live.fks.map((f) => [fkSig(f), f]));
  const wantFk = new Map(desired.fks.map((f) => [fkSig(f), f]));
  for (const [sig, f] of [...wantFk].sort(([a], [b]) => byKey(a, b))) {
    const have = liveFk.get(sig);
    if (have && have.onDelete === f.onDelete && have.onUpdate === f.onUpdate) continue;
    if (have) add('foreign_key', `ALTER TABLE ${qt(have.fromSchema, have.fromTable)} DROP CONSTRAINT ${qi(have.name)};`, `${have.name}: on delete/update changes`);
    add('foreign_key', fkSql(have ? { ...f, name: f.name || have.name } : f), `reference ${display(f.fromSchema, f.fromTable)}(${f.columns.join(', ')}) -> ${display(f.toSchema, f.toTable)}(${f.refColumns.join(', ')})`);
  }
  for (const [sig, f] of [...liveFk].sort(([a], [b]) => byKey(a, b))) {
    if (!wantFk.has(sig)) add('drop_foreign_key', `ALTER TABLE ${qt(f.fromSchema, f.fromTable)} DROP CONSTRAINT ${qi(f.name)};`, `reference ${f.name} is not in the DBML`, true);
  }
  for (const r of desired.manyToMany) warnings.push(`many-to-many reference ${r.endpoints.map((e) => `${e.tableName}(${e.fieldNames.join(', ')})`).join(' <> ')}: no foreign key; model it with a join table.`);

  // Dropped tables and enums.
  for (const k of [...live.tables.keys()].sort(byKey)) {
    if (desired.tables.has(k)) continue;
    const lt = live.tables.get(k);
    add('drop_table', `DROP TABLE ${qt(lt.schema, lt.name)};`, `table ${display(lt.schema, lt.name)} is not in the DBML (all its rows are deleted)`, true);
  }
  for (const k of [...live.enums.keys()].sort(byKey)) {
    if (desired.enums.has(k)) continue;
    const e = live.enums.get(k);
    add('drop_enum', `DROP TYPE ${qt(e.schema, e.name)};`, `enum ${display(e.schema, e.name)} is not in the DBML`, true);
  }

  // Stable order: by phase, then the order the diff produced them.
  const ordered = steps.map((s, i) => ({ s, i })).sort((a, b) => PHASES.indexOf(a.s.kind) - PHASES.indexOf(b.s.kind) || a.i - b.i).map(({ s }) => s);
  for (const s of ordered) s.skipped = s.destructive && !allowDestructive;
  const skipped = ordered.filter((s) => s.skipped);
  if (skipped.length) warnings.push(`${skipped.length} destructive step${skipped.length === 1 ? '' : 's'} left out (confirm with allowDestructive to include ${skipped.length === 1 ? 'it' : 'them'}).`);
  const run = ordered.filter((s) => !s.skipped);
  return {
    steps: ordered,
    destructive: ordered.some((s) => s.destructive),
    extensions,
    warnings,
    sql: run.map((s) => s.sql).join('\n'),
    count: run.length,
  };
}

/** sha256 hex of the DBML a migration came from. */
export const checksum = (dbml) => createHash('sha256').update(String(dbml)).digest('hex');

function dollar(text) {
  let tag;
  do tag = `$dbml_${randomBytes(6).toString('hex')}$`;
  while (String(text).includes(tag));
  return `${tag}${text}${tag}`;
}

/**
 * The plan's included steps plus its history row, as one string for the door's
 * POST /v1/sql (non-readOnly). Atomic: Postgres runs a multi-statement simple
 * query as one implicit transaction (see the top of this file).
 */
export function applyScript(plan, desiredDbml, { source = 'dbml.db' } = {}) {
  const sql = plan.steps.filter((s) => !s.skipped).map((s) => s.sql).join('\n');
  return [
    `${MIGRATIONS_TABLE_SQL};`,
    sql,
    `INSERT INTO public."${MIGRATIONS_TABLE}" (checksum, dbml, sql, steps, source) VALUES (${lit(checksum(desiredDbml))}, ${dollar(desiredDbml)}, ${dollar(sql)}, ${plan.steps.filter((s) => !s.skipped).length}, ${lit(source)});`,
  ].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------- live -> DBML

const dname = (n) => (DBML_SIMPLE.test(n) ? n : `"${String(n).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
const dtable = (schema, name) => (schema && schema !== 'public' ? `${dname(schema)}.${dname(name)}` : dname(name));
const dstr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

const SHORT = [
  [/^timestamp( with time zone)$/, 'timestamptz'], [/^timestamp\((\d)\) with time zone$/, 'timestamptz($1)'],
  [/^timestamp without time zone$/, 'timestamp'], [/^timestamp\((\d)\) without time zone$/, 'timestamp($1)'],
  [/^time with time zone$/, 'timetz'], [/^time without time zone$/, 'time'],
  [/^character varying\((\d+)\)$/, 'varchar($1)'], [/^character varying$/, 'varchar'],
  [/^character\((\d+)\)$/, 'char($1)'], [/^double precision$/, 'float8'],
];

function dtype(c) {
  if (c.enum) return dtable(c.enum.schema, c.enum.name);
  let t = String(c.type);
  const arr = (/(\[\])+$/.exec(t) || [''])[0];
  const base = arr ? t.slice(0, -arr.length) : t;
  for (const [re, short] of SHORT) if (re.test(base)) { t = base.replace(re, short) + arr; break; }
  if (/^[A-Za-z_][A-Za-z0-9_]*(\(\d+(,\d+)?\))?(\[\])*$/.test(t)) return t;
  if (/^(vector|halfvec|sparsevec)\(\d+\)$/.test(t)) return t;
  return `"${t.replace(/"/g, '\\"')}"`;
}

function ddefault(raw) {
  const n = normDefault(raw);
  if (n === null) return null;
  if (/^-?\d+(\.\d+)?$/.test(n)) return n;
  if (n === 'true' || n === 'false') return n;
  const s = /^'((?:[^']|'')*)'$/s.exec(n);
  if (s && !/['\\\n]/.test(s[1].replace(/''/g, "'")) ) return dstr(s[1]);
  return `\`${String(raw).trim().replace(/`/g, '\\`')}\``;
}

/** The live schema (INTROSPECT_SQL's JSON) as DBML. */
export function liveToDbml(schemaJson, { name = 'live' } = {}) {
  const s = asSchema(schemaJson);
  const live = liveModel(s);
  const out = [];
  const notes = [];
  out.push(`Project ${dname(name)} {\n  database_type: 'PostgreSQL'\n}`);
  for (const e of [...live.enums.values()].sort((a, b) => byKey(key(a.schema, a.name), key(b.schema, b.name)))) {
    out.push(`Enum ${dtable(e.schema, e.name)} {\n${e.values.map((v) => `  ${DBML_SIMPLE.test(v) ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`}`).join('\n')}\n}`);
  }
  for (const t of [...live.tables.values()].sort((a, b) => byKey(key(a.schema, a.name), key(b.schema, b.name)))) {
    const lines = [];
    const pk = t.pk?.columns || [];
    const singleUnique = new Set(t.uniques.filter((u) => u.columns.length === 1).map((u) => u.columns[0]));
    for (const c of t.columns.values()) {
      const set = [];
      if (pk.length === 1 && pk[0] === c.name) set.push('pk');
      if (c.increment) set.push('increment');
      if (c.notNull && !(pk.length === 1 && pk[0] === c.name)) set.push('not null');
      if (singleUnique.has(c.name)) set.push('unique');
      const d = c.generated ? null : ddefault(c.default);
      if (d !== null) set.push(`default: ${d}`);
      if (c.note) set.push(`note: ${dstr(c.note)}`);
      if (c.generated) notes.push(`${display(t.schema, t.name)}.${c.name} is a generated column (${c.default}); DBML shows it as a plain column.`);
      lines.push(`  ${dname(c.name)} ${dtype(c)}${set.length ? ` [${set.join(', ')}]` : ''}`);
    }
    const ix = [];
    if (pk.length > 1) ix.push(`    (${pk.map(dname).join(', ')}) [pk]`);
    for (const u of t.uniques) {
      if (u.columns.length === 1) continue;
      ix.push(`    (${u.columns.map(dname).join(', ')}) [unique${u.constraint ? '' : `, name: ${dstr(u.name)}`}]`);
    }
    for (const i of t.indexes) {
      const keys = i.keys.map((k) => (k.column ? dname(k.column) : `\`${k.expr.replace(/`/g, '\\`')}\``));
      const set = [];
      if (i.unique) set.push('unique');
      if (i.method && i.method !== 'btree') set.push(`type: ${i.method}`);
      set.push(`name: ${dstr(i.name)}`);
      if (i.keys.some((k) => k.opclass)) set.push(`note: ${dstr(`opclass: ${i.keys.map((k) => k.opclass || '-').join(', ')}`)}`);
      ix.push(`    ${keys.length === 1 && !keys[0].startsWith('`') ? keys[0] : `(${keys.join(', ')})`} [${set.join(', ')}]`);
    }
    for (const i of t.skippedIndexes) notes.push(`partial index ${i.name} on ${display(t.schema, t.name)} is left out: ${i.definition}`);
    for (const ck of t.checks) notes.push(`check ${ck.name} on ${display(t.schema, t.name)}: ${ck.definition}`);
    if (ix.length) lines.push(`\n  indexes {\n${ix.join('\n')}\n  }`);
    if (t.note) lines.push(`\n  Note: ${dstr(t.note)}`);
    out.push(`Table ${dtable(t.schema, t.name)} {\n${lines.join('\n')}\n}`);
  }
  for (const f of [...live.fks].sort((a, b) => byKey(a.name, b.name))) {
    const side = (schema, table, cols) => `${dtable(schema, table)}.${cols.length === 1 ? dname(cols[0]) : `(${cols.map(dname).join(', ')})`}`;
    const set = [];
    if (f.onDelete) set.push(`delete: ${f.onDelete}`);
    if (f.onUpdate) set.push(`update: ${f.onUpdate}`);
    out.push(`Ref ${dname(f.name)}: ${side(f.fromSchema, f.fromTable, f.columns)} > ${side(f.toSchema, f.toTable, f.refColumns)}${set.length ? ` [${set.join(', ')}]` : ''}`);
  }
  const head = notes.length ? `${notes.map((n) => `// ${n.replace(/\n/g, ' ')}`).join('\n')}\n` : '';
  return `${head}${out.join('\n\n')}\n`;
}

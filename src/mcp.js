import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import {
  fromSql, format, InputError, parse, review, RULES, SQL_EXPORT_DIALECTS, SQL_IMPORT_DIALECTS, summarize, toSql, validate,
} from './dbml.js';
import { diagram } from './diagram.js';
import { exportSchema, EXPORT_TARGET_NAMES } from './dbml.js';
import { FREE_PER_DAY, PRICE_CENTS, changeOf, startAsk } from './ask.js';
import { accountByToken, getAccount, getQuestion } from './store.js';
import { SYNTAX } from './syntax.js';
import { databases, sql as dbSql, C0mputeError } from './c0mpute.js';
import { applyFor, keyFor, planFor, schemaOf } from './dbroutes.js';
import { VERSION } from './version.js';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

/** Run a tool body; schema errors come back as data, bad input as an MCP error. */
const run = (fn) => async (args) => {
  try {
    return text(fn(args));
  } catch (e) {
    return fail(e instanceof InputError ? e.message : 'Something went wrong');
  }
};

export const TOOL_NAMES = [
  'validate_dbml', 'parse_dbml', 'summarize_dbml', 'diagram_dbml', 'review_dbml', 'format_dbml',
  'dbml_to_sql', 'export_schema', 'sql_to_dbml', 'list_review_rules', 'dbml_syntax',
  'ask_dba', 'ask_dba_result',
  'list_databases', 'create_database', 'database_status', 'introspect_database', 'plan_migration', 'apply_migration', 'run_sql', 'destroy_database',
];

const NO_DB_TOKEN = 'Database tools act on your c0mpute databases. Sign in at https://dbml.db.pit.world/databases (Sign in with c0mpute), press "Make an API token", and send it as "Authorization: Bearer <token>" on the MCP connection.';

const NO_TOKEN = 'ask_dba is paid (pay as you go from a prepaid balance). Send your dbml.db personal token as "Authorization: Bearer <token>" on the MCP connection. Get one at https://dbml.db.pit.world/ask (the part of the link after /ask/).';

function questionView(q, accountId) {
  return {
    id: q.id,
    status: q.status,
    answer: q.answer,
    error: q.error,
    change: changeOf(q),
    charged_cents: q.charged_cents,
    balance_cents: getAccount(accountId)?.balance_cents ?? null,
  };
}

const dbmlArg = z.string().describe('The schema in DBML (https://dbml.dbdiagram.io/docs)');

export function buildMcpServer({ token = null } = {}) {
  const server = new McpServer(
    { name: 'dbml.db', version: VERSION },
    {
      instructions:
        'dbml.db builds, validates, converts and reviews database schemas written in DBML. ' +
        'Typical loop: write DBML (dbml_syntax has the cheat sheet), validate_dbml until valid (errors carry line/column), ' +
        'review_dbml and fix the findings (SQL tables, document collections and vector indexes: DBML-X, see dbml_syntax), export_schema for MongoDB/pgvector/Qdrant/Pinecone, diagram_dbml to show the user an ER diagram (SVG), then dbml_to_sql for the target database. sql_to_dbml imports existing DDL. ' +
        'Those tools are deterministic and free; no AI model is called. ' +
        'ask_dba is the paid DBA agent: a plain-words answer to a database question, grounded in the same engine (needs a Bearer token and a balance). ' +
        'With a Bearer token from an account connected to c0mpute, the database tools manage real Postgres databases (pgvector + PostGIS) on the c0mpute network: ' +
        'list_databases / create_database / database_status, introspect_database (live -> DBML), plan_migration then apply_migration (show the SQL and get an OK first), run_sql (read-only by default), destroy_database.',
    },
  );

  server.registerTool('validate_dbml', {
    description: 'Check DBML for syntax and semantic errors. Returns {valid, errors:[{message,line,column,end_line,end_column,code}]}.',
    inputSchema: { dbml: dbmlArg },
  }, run(({ dbml }) => validate(dbml)));

  server.registerTool('parse_dbml', {
    description: 'Parse DBML into a JSON model: project, tables (columns, types, pk/unique/not_null, indexes), refs, enums, table groups, each with its source line.',
    inputSchema: { dbml: dbmlArg },
  }, run(({ dbml }) => parse(dbml)));

  server.registerTool('diagram_dbml', {
    description: 'Draw the schema as an ER diagram. Returns {valid, errors, tables, refs, groups, notes, svg}: a self-contained SVG (tables with columns, types, PK/UQ/NN flags, ref lines labelled with cardinality, TableGroups as colored frames, sticky notes, header colors; each column has a hover title with its note, default and enum values). Save it as .svg or show it to the user.',
    inputSchema: {
      dbml: dbmlArg,
      columns: z.enum(['all', 'keys', 'auto']).default('all').describe('all columns, keys only (PK, FK, unique), or auto (keys for tables wider than 12 columns)'),
    },
  }, run(({ dbml, columns }) => diagram(dbml, { columns })));

  server.registerTool('summarize_dbml', {
    description: 'Counts (tables, columns, refs, indexes, enums), a per-table outline (primary key, refs in/out) and a short text overview.',
    inputSchema: { dbml: dbmlArg },
  }, run(({ dbml }) => summarize(dbml)));

  server.registerTool('review_dbml', {
    description: 'Deterministic schema review: missing primary keys, unindexed or nullable foreign keys, refs to non-unique columns, type mismatches, duplicate/redundant indexes, naming inconsistency, reserved words, float money columns and more. Returns a 0-100 score and findings with rule, severity, message, table, column and line.',
    inputSchema: {
      dbml: dbmlArg,
      rules: z.array(z.string()).optional().describe('Only run these rule ids (see list_review_rules)'),
    },
  }, run(({ dbml, rules }) => review(dbml, { rules: rules?.length ? rules : null })));

  server.registerTool('format_dbml', {
    description: 'Re-print DBML in canonical form (quoted names, one setting style).',
    inputSchema: { dbml: dbmlArg },
  }, run(({ dbml }) => format(dbml)));

  server.registerTool('dbml_to_sql', {
    description: `Convert DBML to SQL DDL for ${SQL_EXPORT_DIALECTS.join(', ')}.`,
    inputSchema: { dbml: dbmlArg, dialect: z.enum(SQL_EXPORT_DIALECTS).default('postgres') },
  }, run(({ dbml, dialect }) => toSql(dbml, dialect)));

  server.registerTool('export_schema', {
    description: 'Export a schema to any target: SQL DDL (postgres, mysql, mssql, oracle), a document database (mongodb: collections with $jsonSchema validators, indexes and Atlas Vector Search), or a vector database (pgvector DDL + HNSW index, qdrant collection + payload indexes, pinecone index config). Collections and vector indexes are DBML-X: plain DBML with Metadata Table t { kind: \'collection\' | \'vector\' } (see dbml_syntax). Docs targets: markdown (one LLM-ready document: overview, Mermaid ER graph, every join as SQL, per-table columns, indexes, enums and notes), mermaid (erDiagram source), graph (nodes + edges with join conditions as JSON). Returns {ok, target, kind, filename, content}.',
    inputSchema: { dbml: dbmlArg, target: z.enum(EXPORT_TARGET_NAMES).default('postgres') },
  }, run(({ dbml, target }) => exportSchema(dbml, target)));

  server.registerTool('sql_to_dbml', {
    description: `Convert SQL DDL (CREATE TABLE ...) to DBML. Dialects: ${SQL_IMPORT_DIALECTS.join(', ')} (schemarb = Rails schema.rb, prisma = a schema.prisma file: models, relations, enums, @@map/@map, native types).`,
    inputSchema: { sql: z.string().describe('SQL DDL'), dialect: z.enum(SQL_IMPORT_DIALECTS).default('postgres') },
  }, run(({ sql, dialect }) => fromSql(sql, dialect)));

  server.registerTool('list_review_rules', {
    description: 'Every review rule with its id, severity and meaning.',
    inputSchema: {},
  }, run(() => RULES));

  server.registerTool('dbml_syntax', {
    description: 'A compact DBML syntax cheat sheet (tables, columns, settings, indexes, refs, enums, notes, table groups) to write valid DBML.',
    inputSchema: {},
  }, run(() => SYNTAX));

  server.registerTool('ask_dba', {
    description: `Ask the DBA agent a database question about a schema (DBML or SQL DDL): what is wrong, how to index, how to migrate, SQL for a dialect; or ask it to change the schema (add a table, fix the file) and the result carries change.dbml, the whole schema after the change, checked valid, with change.lines saying what changed (a change that cannot be made valid fails and is not charged). The answer is written by an AI model given the review engine's exact findings and SQL, with that exact output appended. The first ${FREE_PER_DAY()} answers each UTC day are free; after that ${PRICE_CENTS()} cents per answer from the token's prepaid balance; failures are free. An answer usually takes 30-90 s: this returns within wait_seconds (max 12, the gateway closes longer requests) with status "working" and an id; call ask_dba_result with that id every 5-10 s until status is "answered" or "failed".`,
    inputSchema: {
      question: z.string().describe('The question, in plain words'),
      schema: z.string().optional().describe('DBML or SQL CREATE TABLE statements'),
      wait_seconds: z.number().int().min(0).max(12).default(10).describe('How long to wait before returning (max 12)'),
    },
  }, async ({ question, schema, wait_seconds: wait }) => {
    const account = accountByToken(token);
    if (!account) return fail(NO_TOKEN);
    const r = startAsk(account, question, schema);
    if (r.error) return fail(r.error);
    await Promise.race([r.done, new Promise((res) => setTimeout(res, wait * 1000).unref?.())]);
    return text(questionView(getQuestion(r.id), account.id));
  });

  server.registerTool('ask_dba_result', {
    description: 'The status and answer of an ask_dba question by id.',
    inputSchema: { id: z.string() },
  }, async ({ id }) => {
    const account = accountByToken(token);
    if (!account) return fail(NO_TOKEN);
    const q = getQuestion(id);
    if (!q || q.account_id !== account.id) return fail('not found');
    return text(questionView(q, account.id));
  });

  /* ---------------- c0mpute databases (Postgres 17 + pgvector + PostGIS) ---------------- */
  const dbTool = (fn) => async (args) => {
    const account = accountByToken(token);
    if (!account) return fail(NO_DB_TOKEN);
    try {
      return text(await fn(account, args));
    } catch (e) {
      if (e instanceof InputError || e instanceof C0mputeError) return fail(e.message);
      return fail(String(e?.message || 'Something went wrong').slice(0, 300));
    }
  };
  const nameArg = z.string().regex(/^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/).describe('Database name');

  server.registerTool('list_databases', {
    description: 'Your c0mpute databases (Postgres 17 + pgvector + PostGIS on the c0mpute network): name, status (queued|creating|ready|failed|destroying), copies, health, SQL endpoint, resources and the usage meter.',
    inputSchema: {},
  }, dbTool(async (account) => databases(keyFor(account)).list()));

  server.registerTool('create_database', {
    description: 'Create a database on the c0mpute network: Postgres 17 with pgvector and PostGIS, 2-3 copies on different nodes. Takes a few minutes: poll database_status until status is "ready" and live.healthy is true. Metered on your c0mpute account (CPU, memory, disk, egress); no flat fee.',
    inputSchema: {
      name: nameArg,
      memory_mb: z.number().int().min(256).max(2048).default(512),
      cpus: z.number().min(0.25).max(2).default(0.5),
      replicas: z.number().int().min(2).max(3).default(3),
    },
  }, dbTool(async (account, a) => databases(keyFor(account)).create(a)));

  server.registerTool('database_status', {
    description: 'One database: status, progress, copies and their health/region, Postgres version, size, extensions, SQL endpoint.',
    inputSchema: { name: nameArg },
  }, dbTool(async (account, { name }) => databases(keyFor(account)).get(name)));

  server.registerTool('introspect_database', {
    description: 'Read the live schema of a database and return it as DBML (plus the review score/findings, the raw introspection and the migration history). Use it before plan_migration, or to show the user what is live.',
    inputSchema: { name: nameArg },
  }, dbTool(async (account, { name }) => schemaOf(account, name)));

  server.registerTool('plan_migration', {
    description: 'Diff the DBML you want against the live database and return the SQL plan: steps (each with sql, kind, destructive), extensions it needs (vector, postgis), warnings, the full script and a plan_id. Changes nothing. Steps that delete data are left out unless allow_destructive is true.',
    inputSchema: { name: nameArg, dbml: dbmlArg, allow_destructive: z.boolean().default(false) },
  }, dbTool(async (account, { name, dbml, allow_destructive }) => planFor(account, name, { dbml, allow_destructive })));

  server.registerTool('apply_migration', {
    description: 'Apply the plan for this DBML to the live database in ONE transaction and record it in _dbml_migrations. Show the user the plan_migration SQL and get their OK first. Pass the plan_id you showed them: if the live schema changed since, nothing is applied and you get the new plan. allow_destructive: true also runs steps that delete data (only with the user\'s explicit OK).',
    inputSchema: { name: nameArg, dbml: dbmlArg, plan_id: z.string().optional(), allow_destructive: z.boolean().default(false), confirm: z.literal(true).describe('Must be true: the user approved the plan') },
  }, dbTool(async (account, a) => (await applyFor(account, a.name, a)).body));

  server.registerTool('run_sql', {
    description: 'Run one SQL statement on a database. Read-only by default (the read-only role, at most max_rows rows). write: true uses the owner token and can change data: only with the user\'s OK.',
    inputSchema: { name: nameArg, query: z.string(), params: z.array(z.any()).optional(), write: z.boolean().default(false), max_rows: z.number().int().min(1).max(1000).default(200) },
  }, dbTool(async (account, { name, query, params, write, max_rows }) => {
    const cred = await databases(keyFor(account)).credentials(name);
    return dbSql(cred, query, { params, mode: write ? 'write' : 'read', maxRows: write ? undefined : max_rows });
  }));

  server.registerTool('destroy_database', {
    description: 'Delete a database and ALL its data on every copy. Irreversible: only when the user asked for it by name. confirm must equal the database name.',
    inputSchema: { name: nameArg, confirm: z.string().describe('The database name again') },
  }, dbTool(async (account, { name, confirm }) => {
    if (confirm !== name) throw new InputError(`confirm must be "${name}"`);
    return databases(keyFor(account)).destroy(name);
  }));

  return server;
}

/** MCP over streamable HTTP, stateless, JSON responses. */
export async function handleMcp(request) {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
  const server = buildMcpServer({ token: m ? m[1] : null });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    void server.close();
  }
}

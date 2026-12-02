import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import {
  fromSql, format, InputError, parse, review, RULES, SQL_EXPORT_DIALECTS, SQL_IMPORT_DIALECTS, summarize, toSql, validate,
} from './dbml.js';
import { diagram } from './diagram.js';
import { exportSchema, EXPORT_TARGET_NAMES } from './dbml.js';
import { FREE_PER_DAY, PRICE_CENTS, startAsk } from './ask.js';
import { accountByToken, getAccount, getQuestion } from './store.js';
import { SYNTAX } from './syntax.js';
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
];

const NO_TOKEN = 'ask_dba is paid (pay as you go from a prepaid balance). Send your dbml.db personal token as "Authorization: Bearer <token>" on the MCP connection. Get one at https://dbml.db.pit.world/ask (the part of the link after /ask/).';

function questionView(q, accountId) {
  return {
    id: q.id,
    status: q.status,
    answer: q.answer,
    error: q.error,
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
        'ask_dba is the paid DBA agent: a plain-words answer to a database question, grounded in the same engine (needs a Bearer token and a balance).',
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
    description: 'Draw the schema as an ER diagram. Returns {valid, errors, tables, refs, svg}: a self-contained SVG (tables with columns, types, PK/UQ/NN flags, ref lines labelled with cardinality). Save it as .svg or show it to the user.',
    inputSchema: { dbml: dbmlArg },
  }, run(({ dbml }) => diagram(dbml)));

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
    description: 'Export a schema to any target: SQL DDL (postgres, mysql, mssql, oracle), a document database (mongodb: collections with $jsonSchema validators, indexes and Atlas Vector Search), or a vector database (pgvector DDL + HNSW index, qdrant collection + payload indexes, pinecone index config). Collections and vector indexes are DBML-X: plain DBML with Metadata Table t { kind: \'collection\' | \'vector\' } (see dbml_syntax). Returns {ok, target, kind, filename, content}.',
    inputSchema: { dbml: dbmlArg, target: z.enum(EXPORT_TARGET_NAMES).default('postgres') },
  }, run(({ dbml, target }) => exportSchema(dbml, target)));

  server.registerTool('sql_to_dbml', {
    description: `Convert SQL DDL (CREATE TABLE ...) to DBML. Dialects: ${SQL_IMPORT_DIALECTS.join(', ')} (schemarb = Rails schema.rb).`,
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
    description: `Ask the DBA agent a database question about a schema (DBML or SQL DDL): what is wrong, how to index, how to migrate, SQL for a dialect. The answer is written by an AI model given the review engine's exact findings and SQL, with that exact output appended. The first ${FREE_PER_DAY()} answers each UTC day are free; after that ${PRICE_CENTS()} cents per answer from the token's prepaid balance; failures are free. An answer usually takes 30-90 s: this returns within wait_seconds (max 12, the gateway closes longer requests) with status "working" and an id; call ask_dba_result with that id every 5-10 s until status is "answered" or "failed".`,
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

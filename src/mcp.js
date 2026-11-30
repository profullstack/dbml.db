import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import {
  fromSql, format, InputError, parse, review, RULES, SQL_EXPORT_DIALECTS, SQL_IMPORT_DIALECTS, summarize, toSql, validate,
} from './dbml.js';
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
  'validate_dbml', 'parse_dbml', 'summarize_dbml', 'review_dbml', 'format_dbml',
  'dbml_to_sql', 'sql_to_dbml', 'list_review_rules', 'dbml_syntax',
];

const dbmlArg = z.string().describe('The schema in DBML (https://dbml.dbdiagram.io/docs)');

export function buildMcpServer() {
  const server = new McpServer(
    { name: 'dbml.db', version: VERSION },
    {
      instructions:
        'dbml.db builds, validates, converts and reviews database schemas written in DBML. ' +
        'Typical loop: write DBML (dbml_syntax has the cheat sheet), validate_dbml until valid (errors carry line/column), ' +
        'review_dbml and fix the findings, then dbml_to_sql for the target database. sql_to_dbml imports existing DDL. ' +
        'All tools are deterministic and free; no AI model is called.',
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

  return server;
}

/** MCP over streamable HTTP, stateless, JSON responses. */
export async function handleMcp(request) {
  const server = buildMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    void server.close();
  }
}

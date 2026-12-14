import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { descriptor } from '@profullstack/footer';
import { throttle } from '@profullstack/throttle/hono';
import {
  exportSchema, EXPORT_TARGET_NAMES, fromSql, format, InputError, MAX_INPUT_BYTES, normalizeDialect, parse, review, RULES,
  SQL_EXPORT_DIALECTS, SQL_IMPORT_DIALECTS, summarize, toSql, validate,
} from './dbml.js';
import { handleMcp, TOOL_NAMES } from './mcp.js';
import { diagram } from './diagram.js';
import { worksWithText } from './ecosystem.js';
import { EXAMPLES } from './examples.js';
import { librarySchema, listLibrarySchemas } from './schema-library.js';
import { SYNTAX } from './syntax.js';
import { docsPage, homePage, SITE } from './pages.js';
import { VERSION } from './version.js';
import { createPaywall } from './pay.js';
import { mountAsk, mountAuth } from './askroutes.js';
import { openStore } from './store.js';
import { mountDatabases } from './dbroutes.js';
import { databasesPage } from './dbpage.js';

export const app = new Hono();

/**
 * Who a caller is for the rate limit. Behind the pit.world relay and the
 * c0mpute gateway the visitor is the first X-Forwarded-For hop (same as my.ip).
 */
function identify(request) {
  const xff = request.headers.get('x-forwarded-for');
  const first = xff?.split(',')[0]?.trim();
  return first || request.headers.get('x-real-ip') || null;
}

const gateway = createPaywall();
app.use(
  '*',
  throttle({
    gateway: gateway || undefined,
    limit: Number(process.env.RATE_LIMIT_PER_MIN || 60),
    headroom: 1,
    identify,
    rules: [
      { path: '/health', open: true },
      { path: '/robots.txt', open: true },
      { path: '/llms.txt', open: true },
      { path: '/hooks/', open: true },
      // Trailing slash = prefix match (exact match without it): the editor loads ~30 assets.
      { path: '/playground', open: true },
      { path: '/playground/', open: true },
      // The editor redraws the diagram on every pause in typing.
      { path: '/api/v1/diagram', limit: 300 },
    ],
  }),
);

app.use('*', async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
  if (c.req.path.startsWith('/api/') || c.req.path === '/mcp') {
    c.header('access-control-allow-origin', '*');
    c.header('access-control-allow-headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version');
    c.header('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
    c.header('access-control-expose-headers', 'mcp-session-id');
  }
});
app.options('/api/*', (c) => c.body(null, 204));
app.options('/mcp', (c) => c.body(null, 204));

// Ask (pay as you go answers), top-ups, operator API. Before the /api/* 404.
openStore();
mountAuth(app);
mountAsk(app);
// Sign in with c0mpute + the person's c0mpute databases (Postgres + pgvector + PostGIS).
mountDatabases(app);
app.get('/databases', async (c) => {
  c.header('cache-control', 'no-store');
  return c.html(await databasesPage());
});

/** Read the input from JSON ({dbml}/{sql}/{input}) or a raw text body. */
async function readInput(c, field) {
  const type = c.req.header('content-type') || '';
  const len = Number(c.req.header('content-length') || 0);
  if (len > MAX_INPUT_BYTES * 2) throw new InputError(`body is larger than ${MAX_INPUT_BYTES / 1024} KiB`, 413);
  if (type.includes('application/json')) {
    let body;
    try {
      body = await c.req.json();
    } catch {
      throw new InputError('body is not valid JSON');
    }
    if (!body || typeof body !== 'object') throw new InputError('body must be a JSON object');
    return { text: body[field] ?? body.input, body };
  }
  return { text: await c.req.text(), body: Object.fromEntries(new URL(c.req.url).searchParams) };
}

function api(field, fn) {
  return async (c) => {
    try {
      const { text, body } = await readInput(c, field);
      const out = fn(text, body);
      const failed = out.valid === false || out.ok === false;
      return c.json(out, failed && !fn.always200 ? 422 : 200);
    } catch (e) {
      if (e instanceof InputError) return c.json({ error: e.message }, e.status);
      console.error(e);
      return c.json({ error: 'internal error' }, 500);
    }
  };
}

const validateFn = (t) => validate(t);
validateFn.always200 = true;

app.post('/api/v1/validate', api('dbml', validateFn));
app.post('/api/v1/parse', api('dbml', (t) => parse(t)));
app.post('/api/v1/diagram', api('dbml', (t, b) => diagram(t, { columns: b.columns })));
app.post('/api/v1/export', api('dbml', (t, b) => exportSchema(t, b.target || b.to || 'postgres')));
app.get('/api/v1/examples', (c) => c.json(EXAMPLES));
app.get('/api/v1/schema-library', (c) => c.json(listLibrarySchemas(c.req.query())));
app.get('/api/v1/schema-library/:id', (c) => {
  const schema = librarySchema(c.req.param('id'));
  return schema ? c.json(schema) : c.json({ error: 'Schema not found' }, 404);
});
app.post('/api/v1/summary', api('dbml', (t) => summarize(t)));
app.post('/api/v1/review', api('dbml', (t, b) => review(t, { rules: Array.isArray(b.rules) ? b.rules : b.rules ? String(b.rules).split(',') : null })));
app.post('/api/v1/format', api('dbml', (t) => format(t)));
app.post('/api/v1/dbml-to-sql', api('dbml', (t, b) => toSql(t, b.dialect || 'postgres')));
app.post('/api/v1/sql-to-dbml', api('sql', (t, b) => fromSql(t, b.dialect || 'postgres')));
/** One convert endpoint: {from, to, input}; one side must be dbml. */
app.post('/api/v1/convert', api('input', (t, b) => {
  const from = String(b.from || 'dbml').toLowerCase();
  const to = String(b.to || 'postgres').toLowerCase();
  if (from === 'dbml' && to === 'dbml') return format(t);
  if (from === 'dbml') return toSql(t, normalizeDialect(to, SQL_EXPORT_DIALECTS));
  if (to === 'dbml') return fromSql(t, normalizeDialect(from, SQL_IMPORT_DIALECTS));
  throw new InputError('one of "from" or "to" must be "dbml"');
}));
app.get('/api/v1/rules', (c) => c.json(RULES));
app.get('/api/v1/syntax', (c) => c.text(SYNTAX));
app.get('/api/v1', (c) => c.json({
  name: 'dbml.db',
  version: VERSION,
  docs: `${SITE}docs`,
  mcp: `${SITE}mcp`,
  endpoints: {
    'POST /api/v1/validate': '{dbml} -> {valid, errors[]}',
    'POST /api/v1/parse': '{dbml} -> {valid, errors[], model}',
    'POST /api/v1/export': `{dbml, target: ${EXPORT_TARGET_NAMES.join('|')}} -> {ok, target, kind, filename, content} (SQL, MongoDB, pgvector, Qdrant, Pinecone)`,
    'GET /api/v1/examples': '{sql, document, vector, gis} starter schemas',
    'GET /api/v1/schema-library': 'Searchable catalog of public and starter schemas (q, topic, engine, page)',
    'GET /api/v1/schema-library/:id': 'DBML, table structure and ER diagram for a catalog schema',
    'POST /api/v1/diagram': '{dbml, columns?: all|keys|auto} -> {valid, errors[], svg} (ER diagram as SVG: TableGroups framed, sticky notes, hover notes)',
    'POST /api/v1/summary': '{dbml} -> {valid, summary}',
    'POST /api/v1/review': '{dbml, rules?} -> {valid, score, counts, findings[]}',
    'POST /api/v1/format': '{dbml} -> {ok, dbml}',
    'POST /api/v1/dbml-to-sql': `{dbml, dialect: ${SQL_EXPORT_DIALECTS.join('|')}} -> {ok, sql}`,
    'POST /api/v1/sql-to-dbml': `{sql, dialect: ${SQL_IMPORT_DIALECTS.join('|')}} -> {ok, dbml}`,
    'POST /api/v1/convert': '{from, to, input} -> {ok, sql|dbml}',
    'GET /api/v1/rules': 'review rules',
    'GET /api/v1/syntax': 'DBML cheat sheet (text)',
  },
  mcp_tools: TOOL_NAMES,
}));
app.all('/api/*', (c) => c.json({ error: 'not found', see: `${SITE}api/v1` }, 404));

app.all('/mcp', async (c) => {
  if (c.req.method === 'GET') {
    // Streamable HTTP without sessions has no server->client stream to open.
    if ((c.req.header('accept') || '').includes('text/event-stream')) return c.body(null, 405, { allow: 'POST' });
    return c.json({ name: 'dbml.db', transport: 'streamable-http', endpoint: `${SITE}mcp`, tools: TOOL_NAMES });
  }
  return handleMcp(c.req.raw);
});

// The day-pass sales page and x402 settle endpoint (only with the paid tier on).
app.all('/crawl', async (c) => (gateway && (await gateway.handle(c.req.raw))) || c.text('not found', 404));


const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0b0d0a"/><path d="M14 18h36v8H14zm0 14h16v14H14zm20 0h16v14H34z" fill="#a6ff1a"/></svg>`;
app.get('/favicon.svg', (c) => c.body(FAVICON, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }));
app.get('/favicon.ico', (c) => c.body(FAVICON, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }));
app.get('/health', (c) => c.json({
  ok: true,
  version: VERSION,
  revision: process.env.DBML_RELEASE_SHA || undefined,
}));
app.get('/', async (c) => c.html(await homePage(), 200, { 'cache-control': 'no-cache' }));

// The full editor: a fork of Holistics' DBML Playground (Apache-2.0) with Diagram,
// Ask AI and MCP tabs, built into playground/dist by the Dockerfile.
const PLAYGROUND_DIST = fileURLToPath(new URL('../playground/dist/', import.meta.url));
app.get('/playground', (c) => c.redirect('/playground/', 301));
app.use('/playground/*', async (c, next) => {
  await next();
  const immutable = c.req.path.startsWith('/playground/assets/') && (c.res.ok || c.res.status === 304);
  c.header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
});
app.use('/playground/*', serveStatic({
  root: PLAYGROUND_DIST,
  // .br/.gz written by playground/scripts/compress.mjs: the gateway refuses bodies over 5 MiB.
  precompressed: true,
  rewriteRequestPath: (p) => p.replace(/^\/playground/, ''),
}));
app.get('/playground/*', (c) => (existsSync(PLAYGROUND_DIST + 'index.html')
  ? c.body(null, 302, { location: '/playground/' })
  : c.text('The playground is not built here. Run: cd playground && npm ci && npx vite build', 404)));
app.get('/docs', async (c) => c.html(await docsPage()));
app.get('/llms.txt', (c) => c.text(llmsTxt(), 200, { 'content-type': 'text/plain; charset=utf-8' }));
app.get('/robots.txt', (c) => c.text(`User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${SITE}sitemap.xml\n`));
app.get('/sitemap.xml', (c) => c.body(
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE}</loc></url><url><loc>${SITE}docs</loc></url><url><loc>${SITE}databases</loc></url><url><loc>${SITE}llms.txt</loc></url></urlset>\n`,
  200, { 'content-type': 'application/xml' },
));
app.get('/.well-known/openwebring.json', (c) => c.json(descriptor({ site: SITE, name: 'dbml.db', madeBy: 'both' })));
app.get('/install.sh', (c) => c.body(
  `#!/bin/sh\n# dbml.db CLI: https://dbml.db.pit.world/docs\nset -e\nnpm install -g @profullstack/dbml\necho "installed: dbml --help"\n`,
  200, { 'content-type': 'text/x-shellscript; charset=utf-8' },
));
app.notFound((c) => c.text('not found', 404));

export function llmsTxt() {
  return `# dbml.db

> DBML as a service for AI agents: validate, parse, summarize, review and convert database schemas written in DBML (https://dbml.dbdiagram.io/docs). HTTP API, MCP server and CLI. Free, rate limited, no account.

- Site: ${SITE}
- Docs: ${SITE}docs
- MCP (streamable HTTP): ${SITE}mcp  tools: ${TOOL_NAMES.join(', ')}
- API index: ${SITE}api/v1
- CLI: npm i -g @profullstack/dbml  (dbml validate|parse|summary|diagram|docs|review|format|to-sql|from-sql|export|rules|syntax|mcp)

## API (POST JSON, or a raw text body with ?dialect=)
- /api/v1/validate {dbml} -> {valid, errors:[{message,line,column,end_line,end_column,code}]}
- /api/v1/parse {dbml} -> {valid, errors, model:{project,tables,refs,enums,table_groups}}
- /api/v1/export {dbml, target} -> {ok, target, kind, filename, content}; targets: ${EXPORT_TARGET_NAMES.join(', ')}
- /api/v1/examples -> starter schemas for SQL, document and vector databases
- DBML-X: document collections and vector indexes in plain DBML (Metadata Table t { kind: 'collection' | 'vector' }); cheat sheet at /api/v1/syntax
- /api/v1/diagram {dbml, columns?: all|keys|auto} -> {valid, errors, svg}  (ER diagram: tables, columns, refs with cardinality, TableGroups as colored frames, sticky notes, header colors; hover a column for its note, default and enum values)
- Schema docs for LLMs: /api/v1/export {dbml, target: 'markdown'} -> one Markdown doc (overview, Mermaid ER graph, every join as SQL, each table's columns, indexes, enums, notes); target 'mermaid' = erDiagram source; target 'graph' = {nodes, edges[{from,to,join}]} JSON
- /api/v1/summary {dbml} -> {valid, summary:{counts,tables,refs,enums,text}}
- /api/v1/review {dbml, rules?} -> {valid, score, counts, findings:[{rule,severity,message,table,column,line}]}
- /api/v1/format {dbml} -> {ok, dbml}
- /api/v1/dbml-to-sql {dbml, dialect: ${SQL_EXPORT_DIALECTS.join('|')}} -> {ok, sql}
- /api/v1/sql-to-dbml {sql, dialect: ${SQL_IMPORT_DIALECTS.join('|')}} -> {ok, dbml}  (prisma = a schema.prisma file; schemarb = Rails schema.rb)
- /api/v1/convert {from, to, input}
- GET /api/v1/rules, GET /api/v1/syntax

Invalid DBML answers 422 with errors carrying line and column (validate answers 200 with valid:false).
Inputs up to ${MAX_INPUT_BYTES / 1024} KiB. ${process.env.RATE_LIMIT_PER_MIN || 60} requests/minute per caller.

## DBA agent (paid, pay as you go)
A plain-words answer to a database question, grounded in the engine's exact findings and SQL. ${process.env.ASK_PRICE_CENTS || 5} cents per answer from a prepaid balance; failures are free.
Token: get a personal link at ${SITE}ask (token = the part after /ask/), top up there. Send "Authorization: Bearer <token>".
- POST /api/ask {question, schema?} -> 202 {id}; GET /api/ask/<id> -> {status: working|answered|failed, answer, error}
- MCP: ask_dba {question, schema?, wait_seconds? (max 12)} -> {id, status}; poll ask_dba_result {id} every 5-10 s (answers take 30-90 s). Same Bearer header on /mcp.

## Databases on c0mpute (Postgres 17 + pgvector + PostGIS)
Sign in with c0mpute at ${SITE}databases; "Make an API token" there gives the Bearer token for the API, MCP and CLI (DBML_TOKEN). Metered on the person's c0mpute account; no dbml.db fee.
- GET/POST /api/v1/databases {name, memory_mb?, cpus?, replicas?}; GET /api/v1/databases/<name>; POST /api/v1/databases/<name>/destroy {confirm: name}
- GET /api/v1/databases/<name>/connection -> {sql_url, token, ro_token}; GET .../schema -> {dbml, review, schema, migrations}
- POST .../plan {dbml, allow_destructive?} -> {plan_id, steps, sql, warnings}; POST .../apply {dbml, confirm: true, plan_id} -> {applied, steps, remaining}
- POST .../sql {query, params?, write?} (read-only unless write: true)
- MCP: list_databases, create_database, database_status, introspect_database, plan_migration, apply_migration (show the plan and get the user's OK first), run_sql, destroy_database
- CLI: dbml db ls|create|status|connect|pull|plan|apply|sql|rm

## Review rules
${RULES.map((r) => `- ${r.id} (${r.severity}): ${r.description}`).join('\n')}

## Works with
${worksWithText()}

## Credits
Parsing and SQL conversion: @dbml/core by Holistics (Apache-2.0), https://github.com/holistics/dbml
`;
}

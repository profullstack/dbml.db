#!/usr/bin/env node
/**
 * dbml: the dbml.db CLI. Validate, review and convert DBML schemas from the
 * terminal, or bridge the dbml.db MCP server to stdio for desktop assistants.
 * Talks to https://dbml.db.pit.world (or $DBML_API). No dependencies.
 */
import { readFileSync, watchFile } from 'node:fs';
import { createInterface } from 'node:readline';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const API = (process.env.DBML_API || 'https://dbml.db.pit.world').replace(/\/$/, '');
const UA = `dbml-cli/${VERSION}`;

const HELP = `dbml ${VERSION}: DBML schemas for people and agents (${API})

usage:
  dbml validate <file|->                 syntax + semantic errors with line:column
  dbml parse <file|->                    JSON model (tables, columns, refs, enums)
  dbml summary <file|->                  counts and a per-table outline
  dbml diagram <file|-> > schema.svg     ER diagram as SVG
  dbml export <file|-> --to <target>     postgres|mysql|mssql|oracle|mongodb|pgvector|qdrant|pinecone
  dbml review <file|-> [--rules a,b]     deterministic schema review, score 0-100
  dbml format <file|->                   canonical DBML
  dbml to-sql <file|-> [--dialect postgres|mysql|mssql|oracle]
  dbml from-sql <file|-> [--dialect postgres|mysql|mssql|oracle|snowflake|schemarb|json]
  dbml watch <file>                      re-review on every save (terminal view)
  dbml rules                             list the review rules
  dbml syntax                            DBML cheat sheet
  dbml mcp                               MCP over stdio (proxies ${API}/mcp)

flags:
  --json        print the raw JSON answer
  --dialect     SQL dialect (default postgres)

env:
  DBML_API      server (default https://dbml.db.pit.world)

exit codes: 0 ok, 1 invalid schema or review errors, 2 usage or network error`;

function args(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-') out._.push(a);
    else if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out.flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && !['json', 'help', 'version'].includes(k)) out.flags[k] = argv[++i];
      else out.flags[k] = true;
    } else out._.push(a);
  }
  return out;
}

async function readSource(file) {
  if (!file) throw usage('missing <file> (use - for stdin)');
  if (file === '-') {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8');
  }
  return readFileSync(file, 'utf8');
}

function usage(msg) {
  const e = new Error(msg);
  e.exit = 2;
  return e;
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { 'content-type': 'application/json', 'user-agent': UA, accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw usage(`could not reach ${API}: ${e.message}`);
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (res.status === 429 || res.status === 402) throw usage(`rate limited (${res.status}); try again in a minute`);
  if (res.status >= 400 && res.status !== 422) throw usage(data?.error || `HTTP ${res.status}`);
  return data;
}

const loc = (e, file) => `${file && file !== '-' ? file : 'stdin'}:${e.line ?? '?'}:${e.column ?? '?'}`;
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const SEV = { error: (s) => paint('31', s), warning: (s) => paint('33', s), info: (s) => paint('36', s) };

function printErrors(errors, file) {
  for (const e of errors) console.error(`${loc(e, file)} ${SEV.error('error')} ${e.message}`);
}

function printReview(r, file) {
  if (!r.valid) {
    printErrors(r.errors, file);
    return 1;
  }
  for (const f of r.findings) {
    const where = f.line ? `${file && file !== '-' ? file : 'stdin'}:${f.line}:${f.column_number ?? 1}` : '(schema)';
    console.log(`${where} ${SEV[f.severity](f.severity.padEnd(7))} ${f.message} ${paint('2', `[${f.rule}]`)}`);
  }
  console.log(`\nscore ${r.score}/100: ${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.info} info`);
  return r.counts.error ? 1 : 0;
}

async function mcpBridge() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    try {
      const res = await fetch(`${API}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
        body: JSON.stringify(msg),
      });
      if (res.status === 202 || res.status === 204) continue;
      const text = await res.text();
      if (text.trim()) process.stdout.write(text.trim().replace(/\n/g, ' ') + '\n');
    } catch (e) {
      if (msg.id !== undefined) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `dbml.db unreachable: ${e.message}` } }) + '\n');
      }
    }
  }
}

async function main() {
  const { _, flags } = args(process.argv.slice(2));
  const [cmd, file] = _;
  if (flags.version) return console.log(VERSION), 0;
  if (!cmd || flags.help || cmd === 'help') return console.log(HELP), 0;
  const json = flags.json === true;
  const dialect = typeof flags.dialect === 'string' ? flags.dialect : 'postgres';

  switch (cmd) {
    case 'validate': {
      const r = await call('POST', '/api/v1/validate', { dbml: await readSource(file) });
      if (json) console.log(JSON.stringify(r, null, 2));
      else if (r.valid) console.log('valid');
      else printErrors(r.errors, file);
      return r.valid ? 0 : 1;
    }
    case 'parse':
    case 'summary': {
      const r = await call('POST', `/api/v1/${cmd}`, { dbml: await readSource(file) });
      if (!r.valid) return printErrors(r.errors, file), 1;
      if (cmd === 'summary' && !json) console.log(r.summary.text);
      else console.log(JSON.stringify(cmd === 'parse' && !json ? r.model : r, null, 2));
      return 0;
    }
    case 'diagram': {
      const r = await call('POST', '/api/v1/diagram', { dbml: await readSource(file) });
      if (!r.valid) return printErrors(r.errors, file), 1;
      if (json) console.log(JSON.stringify(r, null, 2));
      else process.stdout.write(r.svg + '\n');
      return 0;
    }
    case 'review': {
      const rules = typeof flags.rules === 'string' ? flags.rules.split(',') : undefined;
      const r = await call('POST', '/api/v1/review', { dbml: await readSource(file), rules });
      if (json) return console.log(JSON.stringify(r, null, 2)), r.valid && !r.counts?.error ? 0 : 1;
      return printReview(r, file);
    }
    case 'watch': {
      if (!file || file === '-') throw usage('watch needs a file');
      const once = async () => {
        let r;
        try {
          r = await call('POST', '/api/v1/review', { dbml: readFileSync(file, 'utf8') });
        } catch (e) {
          console.error(e.message);
          return;
        }
        if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
        console.log(paint('1', `dbml review ${file}`) + paint('2', `  ${new Date().toLocaleTimeString()}  (ctrl-c to quit)\n`));
        printReview(r, file);
      };
      await once();
      watchFile(file, { interval: 500 }, once);
      return new Promise(() => {});
    }
    case 'format': {
      const r = await call('POST', '/api/v1/format', { dbml: await readSource(file) });
      if (!r.ok) return printErrors(r.errors, file), 1;
      process.stdout.write(json ? JSON.stringify(r, null, 2) + '\n' : r.dbml);
      return 0;
    }
    case 'to-sql': {
      const r = await call('POST', '/api/v1/dbml-to-sql', { dbml: await readSource(file), dialect });
      if (!r.ok) return printErrors(r.errors, file), 1;
      process.stdout.write(json ? JSON.stringify(r, null, 2) + '\n' : r.sql);
      return 0;
    }
    case 'export': {
      const to = typeof flags.to === 'string' ? flags.to : dialect;
      const r = await call('POST', '/api/v1/export', { dbml: await readSource(file), target: to });
      if (!r.ok) return printErrors(r.errors, file), 1;
      process.stdout.write(json ? JSON.stringify(r, null, 2) + '\n' : r.content);
      return 0;
    }
    case 'from-sql': {
      const r = await call('POST', '/api/v1/sql-to-dbml', { sql: await readSource(file), dialect });
      if (!r.ok) {
        printErrors(r.errors, file);
        if (r.hint) console.error(`hint: that file looks like DBML, not SQL. Use: dbml to-sql ${file || '-'}`);
        return 1;
      }
      process.stdout.write(json ? JSON.stringify(r, null, 2) + '\n' : r.dbml);
      return 0;
    }
    case 'rules': {
      const r = await call('GET', '/api/v1/rules');
      if (json) console.log(JSON.stringify(r, null, 2));
      else for (const x of r) console.log(`${x.id.padEnd(28)} ${SEV[x.severity](x.severity.padEnd(7))} ${x.description}`);
      return 0;
    }
    case 'syntax': {
      process.stdout.write(await call('GET', '/api/v1/syntax'));
      return 0;
    }
    case 'mcp':
      await mcpBridge();
      return 0;
    default:
      throw usage(`unknown command "${cmd}". Run dbml --help`);
  }
}

main().then(
  (code) => process.exit(code ?? 0),
  (e) => {
    console.error(`dbml: ${e.message}`);
    process.exit(e.exit ?? 2);
  },
);

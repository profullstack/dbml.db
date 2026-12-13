// Refresh checked-in DBML from the pinned public sources. SQL is parsed, never executed.
import { writeFile } from 'node:fs/promises';
import { fromSql, parse } from '../src/dbml.js';
import sources from '../src/schema-library/sources.json' with { type: 'json' };

async function download(source, path) {
  const url = `https://raw.githubusercontent.com/${source.repo}/${source.revision}/${path}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
  return (await response.text()).replace(/\r\n/g, '\n');
}

function section(sql, start, end) {
  const first = start ? sql.indexOf(start) : 0;
  const last = sql.indexOf(end, first);
  if (first < 0 || last < 0) throw new Error('An upstream SQL section marker has changed.');
  return sql.slice(first, last);
}

function schemaOnly(id, sql) {
  switch (id) {
    case 'ecommerce':
      // Include indexes from below the triggers and partition declarations.
      return section(sql, '', '-- FUNCTIONS --') + section(sql, '-- INDEXES --', '-- Permissions');
    case 'chinook':
      return section(sql, '', 'INSERT INTO genre').replace(/^\\.*$/gm, '');
    case 'northwind':
      return sql.replace(/^INSERT INTO .*;\n/gm, '');
    default:
      return sql;
  }
}

const snapshots = await Promise.all(sources.map(async (source) => {
  const [sql, license] = await Promise.all([download(source, source.file), download(source, source.licenseFile)]);
  const result = fromSql(schemaOnly(source.id, sql), source.dialect);
  if (!result.ok || result.stub_tables.length) {
    throw new Error(`${source.id}: ${JSON.stringify(result.errors)}${result.stub_tables?.length ? ' (missing referenced tables)' : ''}`);
  }
  const url = `https://github.com/${source.repo}/blob/${source.revision}/${source.file}`;
  const notice = [
    `Adapted to DBML from ${url}`,
    `Source license: ${source.license}`,
    '',
    ...license.trim().split('\n'),
  ].map((line) => `// ${line}`.trimEnd()).join('\n');
  const dbml = `${notice}\n\n${result.dbml.trim()}\n`;
  const parsed = parse(dbml);
  if (!parsed.valid || !parsed.model.tables.length || /^Records\b/im.test(dbml)) {
    throw new Error(`${source.id}: expected valid table definitions without records.`);
  }
  return { id: source.id, dbml, tables: parsed.model.tables.length, refs: parsed.model.refs.length };
}));

for (const snapshot of snapshots) {
  await writeFile(new URL(`../src/schema-library/${snapshot.id}.dbml`, import.meta.url), snapshot.dbml);
  console.log(`${snapshot.id}: ${snapshot.tables} tables, ${snapshot.refs} relationships`);
}

/**
 * Schema changes from a model's reply, applied only when they check out.
 *
 * A model asked to change a schema answers in a strict form: one ```dbml block
 * holding the complete Table / Enum blocks it adds or changes (and Ref lines),
 * then `REMOVE:` and `SUMMARY:` lines. This module turns that reply into the
 * new document:
 *
 *   extractPatch(reply)        the block, the names to remove, the summary
 *   mergePatch(base, patch)    blocks replace the same-named block, new ones are appended
 *   repairDbml(text)           fixes the slips small models make (SQL-style columns, ( ) for { })
 *   applyReply(base, reply)    all of the above, and the result must pass the real parser
 *   diffSchemas(before, after) what changed, in plain words
 *
 * Nothing here returns a document the DBML parser rejects, so a bad reply can
 * never corrupt the file it was meant to change.
 */
import { fromSql, parse, validate } from './dbml.js';

const KEYWORDS = ['TablePartial', 'TableGroup', 'Table', 'Enum', 'Ref', 'Project', 'Metadata', 'Records', 'Note', 'Index', 'Indexes'];
const START = new RegExp(`^[ \\t]*(${KEYWORDS.join('|')})\\b`, 'i');
const KEYED = new Set(['table', 'enum', 'tablegroup', 'tablepartial', 'project', 'metadata']);

/** A name as it is compared: quotes and a leading `public.` dropped, lower case. */
export const norm = (name) => String(name || '').replace(/["`']/g, '').replace(/^public\./i, '').trim().toLowerCase();

/** Index just past the string, comment or bracket-free run starting at i; null when i starts none. */
function skipQuoted(text, i) {
  const ch = text[i];
  if (ch === '/' && text[i + 1] === '/') {
    const nl = text.indexOf('\n', i);
    return nl < 0 ? text.length : nl;
  }
  if (ch === '/' && text[i + 1] === '*') {
    const end = text.indexOf('*/', i + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (text.startsWith("'''", i)) {
    const end = text.indexOf("'''", i + 3);
    return end < 0 ? text.length : end + 3;
  }
  if (ch === "'" || ch === '"' || ch === '`') {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '\\' && ch !== '`') j++;
      else if (text[j] === ch) return j + 1;
      else if (text[j] === '\n' && ch !== '`') return j;
    }
    return text.length;
  }
  return null;
}

/**
 * The top-level elements of a DBML text, by position: {kind, name, start, end, text}.
 * A scanner, not the parser: a patch names tables it does not contain, which
 * the parser refuses, and a broken file still has blocks worth finding.
 */
export function splitTop(text) {
  const src = String(text || '');
  const out = [];
  let i = 0;
  let lineStart = true;
  while (i < src.length) {
    const skipped = skipQuoted(src, i);
    if (skipped != null) {
      i = skipped;
      lineStart = false;
      continue;
    }
    if (src[i] === '\n') {
      lineStart = true;
      i++;
      continue;
    }
    if (lineStart) {
      const m = START.exec(src.slice(i, i + 80));
      if (m) {
        const start = i + m[0].length - m[1].length;
        const end = elementEnd(src, start);
        const body = src.slice(start, end);
        const kind = m[1].toLowerCase();
        out.push({ kind, name: elementName(kind, body), start, end, text: body });
        i = end;
        lineStart = false;
        continue;
      }
    }
    if (!/\s/.test(src[i])) lineStart = false;
    i++;
  }
  return out;
}

/** Where the element starting at `start` ends: its matching brace, else the end of its line. */
function elementEnd(src, start) {
  let depth = 0;
  let square = 0;
  let opened = false;
  for (let i = start; i < src.length; i++) {
    const skipped = skipQuoted(src, i);
    if (skipped != null) {
      i = skipped - 1;
      continue;
    }
    const ch = src[i];
    if (ch === '[') square++;
    else if (ch === ']') square = Math.max(0, square - 1);
    else if (ch === '{') {
      depth++;
      opened = true;
    } else if (ch === '}') {
      depth--;
      if (opened && depth <= 0) return i + 1;
    } else if (ch === '\n' && !opened && !square) {
      // A header may put its brace on the next line.
      const rest = /^\s*\{/.exec(src.slice(i));
      if (!rest) return i;
    }
  }
  return src.length;
}

const NAME = '(?:"[^"\\n]+"|[A-Za-z_][\\w$]*)';
const QNAME = `${NAME}(?:\\s*\\.\\s*${NAME})*`;

function elementName(kind, body) {
  if (kind === 'ref') return refKey(body);
  if (kind === 'project') return 'project';
  const after = kind === 'metadata' ? /^metadata\s+\w+\s+/i : /^\w+\s+/;
  const m = new RegExp(`^(${QNAME})`).exec(body.replace(after, ''));
  return m ? norm(m[1].replace(/\s+/g, '')) : '';
}

const ENDPOINT = `${QNAME}(?:\\s*\\.\\s*\\([^)]*\\))?`;
const REL = new RegExp(`(${ENDPOINT})\\s*(<>|<|>|-)\\s*(${ENDPOINT})`);

/** A reference as an order-free key of its two ends, e.g. "orders.user_id|users.id". */
export function refKey(text) {
  const body = String(text).replace(/^\s*ref\b[^:{]*[:{]/i, '');
  const m = REL.exec(body);
  if (!m) return '';
  return [norm(m[1].replace(/\s+/g, '')), norm(m[3].replace(/\s+/g, ''))].sort().join('|');
}

/** Every `[ref: > t.c]` written inside a table block, as refKey strings. */
function inlineRefKeys(block, tableName) {
  const keys = [];
  const inner = block.slice(block.indexOf('{') + 1);
  for (const line of inner.split('\n')) {
    const col = new RegExp(`^\\s*(${NAME})\\s+[^\\[\\n]*\\[([^\\]]*)\\]`).exec(line);
    if (!col) continue;
    for (const m of col[2].matchAll(new RegExp(`ref\\s*:\\s*(?:<>|<|>|-)\\s*(${ENDPOINT})`, 'gi'))) {
      keys.push([norm(`${tableName}.${col[1]}`), norm(m[1].replace(/\s+/g, ''))].sort().join('|'));
    }
  }
  return keys;
}

/* ------------------------------------------------------------------ repair -- */

const MULTIWORD = [
  [/\btimestamp\s+with\s+time\s+zone\b/gi, 'timestamptz'],
  [/\btimestamp\s+without\s+time\s+zone\b/gi, 'timestamp'],
  [/\btime\s+with\s+time\s+zone\b/gi, 'timetz'],
  [/\btime\s+without\s+time\s+zone\b/gi, 'time'],
  [/\bcharacter\s+varying\b/gi, 'varchar'],
  [/\bdouble\s+precision\b/gi, 'float8'],
];

/** One SQL-style column line (`id INT PRIMARY KEY`, `x INT REFERENCES t(id)`) as a DBML column. */
function sqlColumn(line) {
  const m = /^(\s*)("[^"]+"|[A-Za-z_]\w*)\s+([A-Za-z_]\w*(?:\s*\([^)]*\))?(?:\[\])?)\s+(.*\S)\s*$/.exec(line);
  if (!m) return line;
  let rest = m[4];
  if (rest.startsWith('[') || !/\b(primary\s+key|not\s+null|unique|references|default|auto_?increment|generated)\b/i.test(rest)) return line;
  const settings = [];
  const take = (re, fn) => {
    rest = rest.replace(re, (...a) => {
      const s = fn(...a);
      if (s) settings.push(s);
      return ' ';
    });
  };
  take(/\bprimary\s+key\b/i, () => 'pk');
  take(/\b(auto_?increment|generated\s+(always|by\s+default)\s+as\s+identity)\b/i, () => 'increment');
  take(/\bnot\s+null\b/i, () => 'not null');
  take(/\bunique\b/i, () => 'unique');
  take(/\breferences\s+("[^"]+"|[\w.]+)\s*\(\s*("[^"]+"|\w+)\s*\)(\s+on\s+(delete|update)\s+(cascade|restrict|set\s+null|set\s+default|no\s+action))*/i, (_a, t, c) => `ref: > ${t}.${c}`);
  take(/\bdefault\s+('[^']*'|-?\d+(?:\.\d+)?|true|false|null|[A-Za-z_][\w.]*\s*\([^)]*\)|[A-Za-z_]\w*)/i, (_a, v) => {
    if (/^('|-?\d|true$|false$|null$)/i.test(v)) return `default: ${v}`;
    return `default: \`${/\(/.test(v) ? v : `${v}()`}\``;
  });
  if (rest.replace(/[\s,]/g, '')) return line;
  return `${m[1]}${m[2]} ${m[3]}${settings.length ? ` [${settings.join(', ')}]` : ''}`;
}

function repairSettings(inner) {
  return inner
    // default: now() -> default: `now()`
    .replace(/(default\s*:\s*)([A-Za-z_][\w.]*\s*\([^)\]`]*\))/gi, '$1`$2`')
    // ref: users.id -> ref: > users.id
    .replace(new RegExp(`(\\bref\\s*:\\s*)(?=${NAME})`, 'gi'), '$1> ')
    .replace(/\bprimary\s+key\b/gi, 'pk')
    .replace(/\bauto_?increment\b/gi, 'increment');
}

function repairTable(block) {
  const open = block.indexOf('{');
  const close = block.lastIndexOf('}');
  if (open < 0 || close < open) return block;
  let nested = 0;
  const lines = block.slice(open + 1, close).split('\n').map((raw) => {
    const wasNested = nested > 0;
    nested += (raw.match(/\{/g) || []).length - (raw.match(/\}/g) || []).length;
    // Leave nested blocks (indexes, Note) as they are.
    if (wasNested || nested > 0 || /^\s*(indexes|note|records)\b/i.test(raw) || /^\s*(\/\/|$)/.test(raw)) return raw;
    let line = raw.replace(/[,;]\s*(\/\/.*)?$/, (_m, c) => (c ? ` ${c}` : ''));
    for (const [re, to] of MULTIWORD) line = line.replace(re, to);
    line = sqlColumn(line);
    return line.replace(/\[([^\]]*)\]/g, (_m, inner) => `[${repairSettings(inner)}]`);
  });
  return `${block.slice(0, open + 1)}${lines.join('\n')}${block.slice(close)}`;
}

/**
 * Fix what small models get wrong when they write DBML: `Table x ( ... )`,
 * commas after columns, SQL-style constraints, unquoted `now()`, multi-word
 * types, `ref: t.c` with no direction, stray top-level `Index` blocks.
 * The result still has to pass the parser; this only gets it closer.
 */
export function repairDbml(text) {
  let src = String(text || '').replace(/\r\n?/g, '\n');
  // Table x ( ... )  ->  Table x { ... }
  src = src.replace(/^([ \t]*(?:Table|Enum|TableGroup)\b[^\n({]*?)\([ \t]*$/gim, '$1{').replace(/^[ \t]*\)[ \t]*;?[ \t]*$/gm, '}');
  const parts = [];
  let at = 0;
  for (const el of splitTop(src)) {
    parts.push(src.slice(at, el.start));
    at = el.end;
    if (el.kind === 'index' || el.kind === 'indexes') continue;
    if (el.kind === 'table' || el.kind === 'tablepartial') parts.push(repairTable(el.text));
    else if (el.kind === 'ref') parts.push(el.text.replace(/;\s*$/, ''));
    else parts.push(el.text);
  }
  parts.push(src.slice(at));
  return parts.join('').replace(/\n{3,}/g, '\n\n');
}

/* ----------------------------------------------------------------- extract -- */

const NOTHING = /^(none|nothing|n\/?a|no|-+|null|\(none\))\.?$/i;
const looksDbml = (t) => /^\s*(Table|Enum|Ref|TableGroup|TablePartial|Project)\b/im.test(t) && !/^\s*create\s+(table|type)\b/im.test(t);
const looksSql = (t) => /^\s*create\s+(table|type)\b/im.test(t);

/**
 * The patch in a model's reply: {dbml, remove[], summary, source} or null.
 * The ```dbml block when there is one; else any block (or bare text) that
 * reads as DBML; else SQL CREATE TABLE, converted by the engine.
 */
export function extractPatch(reply) {
  const text = String(reply || '').replace(/\r\n?/g, '\n');
  const blocks = [...text.matchAll(/```([A-Za-z-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g)].map((m) => ({ lang: m[1].toLowerCase(), body: m[2] }));
  const outside = text.replace(/```[\s\S]*?(?:```|$)/g, '\n');
  const remove = [];
  for (const m of outside.matchAll(/^\s*(?:\*\*)?(?:REMOVE|DROP|DELETE)(?:\*\*)?\s*:\s*(.*)$/gim)) {
    for (const raw of m[1].split(/[,;]/)) {
      const n = raw.replace(/[`*"']/g, '').replace(/^\s*(tables?|enum)\s+/i, '').trim().replace(/\.$/, '');
      if (n && !NOTHING.test(n) && /^[\w.$]+$/.test(n)) remove.push(n);
    }
  }
  const sum = /^\s*(?:\*\*)?SUMMARY(?:\*\*)?\s*:\s*(.+)$/im.exec(outside);
  const summary = sum ? sum[1].replace(/\*\*/g, '').trim().slice(0, 400) : '';

  let dbml = null;
  let source = null;
  const tagged = blocks.filter((b) => b.lang === 'dbml' && b.body.trim());
  const untagged = blocks.filter((b) => b.lang !== 'dbml' && b.lang !== 'sql' && looksDbml(b.body));
  if (tagged.length) {
    dbml = tagged.map((b) => b.body.trim()).join('\n\n');
    source = 'dbml';
  } else if (untagged.length) {
    dbml = untagged.map((b) => b.body.trim()).join('\n\n');
    source = 'dbml';
  } else if (!blocks.length && looksDbml(text)) {
    // No fences at all: from the first element on, minus the trailer lines.
    const from = text.search(new RegExp(START.source, 'im'));
    dbml = text.slice(from).replace(/^\s*(?:\*\*)?(?:REMOVE|DROP|DELETE|SUMMARY)(?:\*\*)?\s*:.*$/gim, '').trim();
    source = 'dbml';
  }
  if (dbml == null) {
    const sql = blocks.filter((b) => looksSql(b.body)).map((b) => b.body).join('\n');
    if (sql) {
      for (const d of ['postgres', 'mysql', 'mssql']) {
        let r;
        try {
          r = fromSql(sql, d);
        } catch {
          r = null;
        }
        if (r?.ok && r.dbml) {
          dbml = r.dbml.trim();
          source = 'sql';
          break;
        }
      }
    }
  }
  if (dbml == null && !remove.length) return null;
  return { dbml: dbml || '', remove, summary, source };
}

/* ------------------------------------------------------------------- merge -- */

/** Drop `ref: > gone.col` settings from a table block (the table they point at was removed). */
function stripRefsTo(block, gone) {
  return block.replace(/\[([^\]]*)\]/g, (whole, inner) => {
    const kept = inner.split(',').filter((s) => {
      const m = new RegExp(`^\\s*ref\\s*:\\s*(?:<>|<|>|-)\\s*(${QNAME})`, 'i').exec(s);
      if (!m) return true;
      const table = norm(m[1].replace(/\s+/g, '').split('.').slice(0, -1).join('.'));
      return !gone.has(table);
    });
    if (kept.length === inner.split(',').length) return whole;
    return kept.length ? `[${kept.join(',').trim()}]` : '';
  });
}

const refTables = (key) => key.split('|').map((end) => end.replace(/\.\([^)]*\)$/, '').split('.').slice(0, -1).join('.'));

/**
 * `base` with the patch applied: each Table/Enum/... block in the patch
 * replaces the block of the same name, or is appended; Ref lines are added
 * unless the same two ends are already linked; `remove` deletes tables or
 * enums by name, with the references that pointed at them.
 * Text only: the caller validates the result.
 */
export function mergePatch(base, patch, { remove = [] } = {}) {
  const src = String(base || '').replace(/\r\n?/g, '\n');
  const baseEls = splitTop(src);
  const patchEls = splitTop(patch).filter((e) => e.kind !== 'index' && e.kind !== 'indexes');
  const gone = new Set(remove.map(norm));
  const edits = []; // {start, end, text}
  const appended = [];
  const find = (kind, name) => baseEls.find((b) => b.kind === kind && b.name === name);
  const replaced = new Set();

  for (const el of patchEls) {
    if (KEYED.has(el.kind)) {
      if (!el.name || gone.has(el.name)) continue;
      const hit = find(el.kind, el.name);
      if (!hit) {
        appended.push(el.text.trim());
        continue;
      }
      if (replaced.has(hit)) continue;
      replaced.add(hit);
      // Keep the document's spelling of the name (a model may change its case).
      const header = new RegExp(`^(\\w+\\s+(?:\\w+\\s+)?)(${QNAME})`);
      const theirs = header.exec(hit.text);
      const mine = header.exec(el.text);
      const text = theirs && mine && el.kind !== 'metadata' && el.kind !== 'project' && norm(mine[2]) === norm(theirs[2])
        ? el.text.replace(header, (_m, k) => `${k}${theirs[2]}`)
        : el.text;
      edits.push({ start: hit.start, end: hit.end, text: text.trim() });
    } else if (el.kind === 'ref') {
      if (!el.name || refTables(el.name).some((t) => gone.has(t))) continue;
      const hit = find('ref', el.name);
      if (hit && !replaced.has(hit)) {
        replaced.add(hit);
        edits.push({ start: hit.start, end: hit.end, text: el.text.trim() });
      } else if (!hit) appended.push({ ref: el.name, text: el.text.trim() });
    }
  }

  for (const b of baseEls) {
    if (replaced.has(b)) continue;
    const dead = (KEYED.has(b.kind) && b.kind !== 'project' && gone.has(b.name))
      || (b.kind === 'ref' && refTables(b.name).some((t) => gone.has(t)));
    if (dead) {
      // Take the blank line after the block with it.
      const tail = /^[ \t]*\n(?:[ \t]*\n)?/.exec(src.slice(b.end));
      edits.push({ start: b.start, end: b.end + (tail ? tail[0].length : 0), text: '' });
    } else if (gone.size && b.kind === 'table') {
      const stripped = stripRefsTo(b.text, gone);
      if (stripped !== b.text) edits.push({ start: b.start, end: b.end, text: stripped });
    } else if (gone.size && b.kind === 'tablegroup') {
      const kept = b.text.split('\n').filter((l) => !gone.has(norm(l.trim())));
      if (kept.length !== b.text.split('\n').length) edits.push({ start: b.start, end: b.end, text: kept.join('\n') });
    }
  }

  let out = src;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);

  // A new Ref line whose two ends a column already links inline would be a duplicate.
  const inline = new Set();
  for (const t of splitTop(out)) if (t.kind === 'table') for (const k of inlineRefKeys(t.text, t.name)) inline.add(k);
  for (const a of appended) if (typeof a === 'string' && /^table\b/i.test(a)) for (const k of inlineRefKeys(a, elementName('table', a))) inline.add(k);
  const tail = [];
  const seen = new Set();
  for (const a of appended) {
    if (typeof a === 'string') tail.push(a);
    else if (!inline.has(a.ref) && !seen.has(a.ref)) {
      seen.add(a.ref);
      tail.push(a.text);
    }
  }
  out = out.replace(/\s+$/, '');
  if (tail.length) out = `${out}${out ? '\n\n' : ''}${tail.join('\n\n')}`;
  return `${out}\n`;
}

/* -------------------------------------------------------------------- diff -- */

const colText = (c) => `${c.name} ${c.type}`;
const colSig = (c) => JSON.stringify([c.type, c.pk, c.unique, c.not_null, c.increment, c.default]);
/** "posts.user_id -> users.id": the many side (the foreign key column) first. */
const refText = (r) => {
  const [a, b] = String(r.to.relation).includes('*') && !String(r.from.relation).includes('*') ? [r.to, r.from] : [r.from, r.to];
  return `${a.table}.${a.columns.join(',')} -> ${b.table}.${b.columns.join(',')}`;
};
const refSig = (r) => [`${norm(r.from.table)}.${r.from.columns.map(norm).join(',')}`, `${norm(r.to.table)}.${r.to.columns.map(norm).join(',')}`].sort().join('|');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What changed between two valid DBML texts: structured, and as plain lines. */
export function diffSchemas(before, after) {
  const a = before && before.trim() ? parse(before) : { valid: false };
  const b = parse(after);
  if (!b.valid) throw new Error('diffSchemas: the new schema is not valid');
  const B = b.model;
  const out = { tables_added: [], tables_removed: [], tables_changed: [], refs_added: [], refs_removed: [], enums_added: [], enums_removed: [], replaced: false, lines: [] };
  if (!a.valid) {
    out.replaced = true;
    out.tables_added = B.tables.map((t) => ({ name: t.name, columns: t.columns.map(colText) }));
    out.refs_added = B.refs.map(refText);
    out.enums_added = B.enums.map((e) => e.name);
    out.lines.push(`The file is valid DBML now: ${plural(B.tables.length, 'table')}${B.tables.length ? ` (${B.tables.map((t) => t.name).join(', ')})` : ''}, ${plural(B.refs.length, 'reference')}.`);
    return out;
  }
  const A = a.model;
  const at = new Map(A.tables.map((t) => [norm(t.name), t]));
  const bt = new Map(B.tables.map((t) => [norm(t.name), t]));
  for (const [k, t] of bt) {
    const old = at.get(k);
    if (!old) {
      out.tables_added.push({ name: t.name, columns: t.columns.map(colText) });
      out.lines.push(`Added table ${t.name} (${t.columns.map(colText).join(', ')}).`);
      continue;
    }
    const oc = new Map(old.columns.map((c) => [norm(c.name), c]));
    const nc = new Map(t.columns.map((c) => [norm(c.name), c]));
    const ch = { name: t.name, added: [], removed: [], changed: [], indexes_changed: false };
    for (const [n, c] of nc) {
      if (!oc.has(n)) ch.added.push(colText(c));
      else if (colSig(oc.get(n)) !== colSig(c)) ch.changed.push(colText(c));
    }
    for (const [n, c] of oc) if (!nc.has(n)) ch.removed.push(c.name);
    ch.indexes_changed = JSON.stringify(old.indexes.map((i) => [i.columns, i.unique, i.pk, i.type])) !== JSON.stringify(t.indexes.map((i) => [i.columns, i.unique, i.pk, i.type]));
    if (ch.added.length || ch.removed.length || ch.changed.length || ch.indexes_changed) {
      out.tables_changed.push(ch);
      const bits = [];
      if (ch.added.length) bits.push(`added ${ch.added.join(', ')}`);
      if (ch.changed.length) bits.push(`changed ${ch.changed.join(', ')}`);
      if (ch.removed.length) bits.push(`removed ${ch.removed.join(', ')}`);
      if (ch.indexes_changed) bits.push('changed its indexes');
      out.lines.push(`Changed table ${t.name}: ${bits.join('; ')}.`);
    }
  }
  for (const [k, t] of at) {
    if (!bt.has(k)) {
      out.tables_removed.push(t.name);
      out.lines.push(`Removed table ${t.name}.`);
    }
  }
  const ar = new Map(A.refs.map((r) => [refSig(r), r]));
  const br = new Map(B.refs.map((r) => [refSig(r), r]));
  for (const [k, r] of br) {
    if (!ar.has(k)) {
      out.refs_added.push(refText(r));
      out.lines.push(`Added reference ${refText(r)}.`);
    }
  }
  for (const [k, r] of ar) {
    if (!br.has(k)) {
      out.refs_removed.push(refText(r));
      out.lines.push(`Removed reference ${refText(r)}.`);
    }
  }
  const ae = new Map(A.enums.map((e) => [norm(e.name), e]));
  const be = new Map(B.enums.map((e) => [norm(e.name), e]));
  for (const [k, e] of be) {
    if (!ae.has(k)) {
      out.enums_added.push(e.name);
      out.lines.push(`Added enum ${e.name} (${e.values.join(', ')}).`);
    } else if (ae.get(k).values.join('|') !== e.values.join('|')) out.lines.push(`Changed enum ${e.name} (${e.values.join(', ')}).`);
  }
  for (const [k, e] of ae) {
    if (!be.has(k)) {
      out.enums_removed.push(e.name);
      out.lines.push(`Removed enum ${e.name}.`);
    }
  }
  return out;
}

/* ------------------------------------------------------------------- apply -- */

const errLines = (errors, text) => {
  const lines = String(text).split('\n');
  return errors.slice(0, 6).map((e) => `- line ${e.line ?? '?'}: ${e.message}${e.line && lines[e.line - 1] ? ` (the line is: ${lines[e.line - 1].trim().slice(0, 120)})` : ''}`).join('\n');
};

/**
 * Apply a model's reply to `base`. Returns
 *   {ok: true, dbml, diff, summary, repaired, mode}   the new document, checked valid
 *   {ok: false, reason, feedback}                     why not, and what to tell the model
 * `base` invalid or empty means the reply must carry the whole schema.
 */
export function applyReply(base, reply) {
  const baseText = String(base || '');
  const baseValid = !!baseText.trim() && validate(baseText).valid;
  const patch = extractPatch(reply);
  if (!patch || (!patch.dbml.trim() && !patch.remove.length)) {
    return { ok: false, reason: 'no_patch', feedback: 'Your reply had no ```dbml block. Reply again in exactly the form asked for: the ```dbml block first.' };
  }
  let lastErrors = [];
  let lastText = '';
  // Second try: the repaired text, keeping only its blocks (drops stray prose between them).
  const blocksOnly = (t) => splitTop(t).filter((e) => e.kind !== 'index' && e.kind !== 'indexes').map((e) => e.text).join('\n\n');
  const tries = patch.dbml.trim() ? [[patch.dbml, false], [blocksOnly(repairDbml(patch.dbml)), true]] : [['', false]];
  for (const [candidate, repaired] of tries) {
    if (repaired && candidate === patch.dbml) continue;
    let merged;
    try {
      merged = baseValid ? mergePatch(baseText, candidate, { remove: patch.remove }) : `${candidate.trim()}\n`;
    } catch (e) {
      lastErrors = [{ message: String(e?.message || e), line: null }];
      continue;
    }
    if (!merged.trim()) continue;
    const v = validate(merged);
    if (!v.valid) {
      lastErrors = v.errors;
      lastText = merged;
      continue;
    }
    const diff = diffSchemas(baseValid ? baseText : '', merged);
    if (baseValid && !diff.lines.length) {
      return { ok: false, reason: 'no_change', feedback: 'Your reply did not change the schema. Make the change that was asked for and reply again in the same form.' };
    }
    if (!parse(merged).model.tables.length) {
      return { ok: false, reason: 'empty', feedback: 'Your reply left the schema with no tables. Reply again in the same form.' };
    }
    return { ok: true, dbml: merged, diff, summary: patch.summary, repaired, mode: baseValid ? 'patch' : 'replace' };
  }
  return {
    ok: false,
    reason: 'invalid',
    errors: lastErrors,
    feedback: `The DBML in your reply did not pass the checker:\n${errLines(lastErrors, lastText)}\nFix exactly these and reply again in the same form. DBML only, no SQL.`,
  };
}

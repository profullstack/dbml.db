// Forgiving SQL import: people paste DDL that mixes in DBML column settings
// (`id int [pk]`, `[not null]`, `[default: now()]`) or MySQL's inline
// `INDEX name (cols)` inside a PostgreSQL CREATE TABLE. The strict parsers
// reject both. normalizeSql rewrites them into real SQL first and reports
// every rewrite so the caller can show what changed.

/** Split on commas that are not inside (), [], or quotes. */
function splitTop(s) {
  const out = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

/** One DBML column setting -> SQL, or null when it is not a DBML setting. */
function settingToSql(raw) {
  const p = raw.trim();
  const low = p.toLowerCase().replace(/\s+/g, ' ');
  if (low === 'pk' || low === 'primary key') return 'PRIMARY KEY';
  if (low === 'not null') return 'NOT NULL';
  if (low === 'null') return 'NULL';
  if (low === 'unique') return 'UNIQUE';
  if (low === 'increment') return '';
  const def = p.match(/^default\s*:\s*([\s\S]+)$/i);
  if (def) return `DEFAULT ${def[1].trim().replace(/^`([\s\S]*)`$/, '$1')}`;
  if (/^note\s*:/i.test(p)) return '';
  const ref = p.match(/^ref\s*:\s*[<>-]\s*([\w"]+)\.([\w"]+)$/i);
  if (ref) return `REFERENCES ${ref[1]} (${ref[2]})`;
  return null;
}

/** `[pk, not null]` -> `PRIMARY KEY NOT NULL`, only when every part is a DBML setting. */
function rewriteBrackets(sql, notes) {
  return sql.replace(/\[([^\[\]\n]*)\]/g, (whole, inner, offset) => {
    if (!inner.trim()) return whole;
    const parts = splitTop(inner).map(settingToSql);
    if (parts.some((x) => x === null)) return whole;
    const line = sql.slice(0, offset).split('\n').length;
    notes.push({ line, message: `DBML setting ${whole} rewritten as SQL: ${parts.filter(Boolean).join(' ') || '(dropped)'}` });
    return parts.filter(Boolean).join(' ');
  });
}

/** Move inline `INDEX name (cols)` / `KEY name (cols)` out of CREATE TABLE into CREATE INDEX. */
function hoistInlineIndexes(sql, notes) {
  const re = /create\s+(?:temporary\s+|temp\s+)?table\s+(?:if\s+not\s+exists\s+)?((?:[\w$]+|"[^"]+"|`[^`]+`)(?:\.(?:[\w$]+|"[^"]+"|`[^`]+`))?)\s*\(/gi;
  let out = '', last = 0, m;
  while ((m = re.exec(sql))) {
    const open = m.index + m[0].length - 1;
    let depth = 0, quote = null, close = -1;
    for (let i = open; i < sql.length; i++) {
      const ch = sql[i];
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) break;
    const items = splitTop(sql.slice(open + 1, close));
    const keep = [], extra = [];
    for (const it of items) {
      const ix = it.match(/^\s*(unique\s+)?(?:index|key)\s+(?:([\w$]+|"[^"]+"|`[^`]+`)\s*)?\(([^()]*)\)\s*$/i);
      if (ix) {
        const name = ix[2] ? `${ix[2]} ` : '';
        extra.push(`CREATE ${ix[1] ? 'UNIQUE ' : ''}INDEX ${name}ON ${m[1]} (${ix[3].trim()});`);
        notes.push({ line: sql.slice(0, m.index).split('\n').length, message: `inline ${it.trim()} in ${m[1]} moved to a separate CREATE INDEX` });
      } else keep.push(it);
    }
    if (!extra.length) continue;
    let end = close + 1;
    const semi = sql.slice(end).match(/^[^;]*;/);
    if (semi) end += semi[0].length;
    out += sql.slice(last, open + 1) + keep.join(',').replace(/\s*$/, '\n') + sql.slice(close, end) + '\n' + extra.join('\n');
    last = end;
    re.lastIndex = end;
  }
  return out + sql.slice(last);
}

const unq = (n) => n.replace(/^["`]|["`]$/g, '').toLowerCase();

/** Fold `ALTER TABLE t ADD [COLUMN] c type ...;` into t's CREATE TABLE (the importer ignores ADD COLUMN). */
function foldAddColumn(sql, notes) {
  const add = /alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?((?:[\w$]+|"[^"]+"|`[^`]+`)(?:\.(?:[\w$]+|"[^"]+"|`[^`]+`))?)\s+add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?(?!constraint\b|primary\b|foreign\b|unique\b|index\b|key\b|check\b)([^;]+);/gi;
  let s = sql, m;
  const moves = [];
  while ((m = add.exec(sql))) moves.push({ whole: m[0], table: m[1], col: m[2].trim(), line: sql.slice(0, m.index).split('\n').length });
  for (const mv of moves) {
    const tre = new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:[\\w$"\`]+\\.)?["\`]?${unq(mv.table).split('.').pop().replace(/[$]/g, '\\$')}["\`]?\\s*\\(`, 'i');
    const t = tre.exec(s);
    if (!t) continue;
    const open = t.index + t[0].length - 1;
    let depth = 0, quote = null, close = -1;
    for (let i = open; i < s.length; i++) {
      const ch = s[i];
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) continue;
    let col = mv.col;
    const body = s.slice(open + 1, close);
    if (/primary\s+key/i.test(col) && /primary\s+key/i.test(body)) {
      col = col.replace(/\s*primary\s+key/i, '');
      notes.push({ line: mv.line, message: `${unq(mv.table)} already has a primary key; PRIMARY KEY dropped from added column ${col.split(/\s+/)[0]}` });
    }
    s = s.slice(0, close).replace(/\s*$/, '') + `,\n  ${col}\n` + s.slice(close);
    s = s.replace(mv.whole, '');
    notes.push({ line: mv.line, message: `ALTER TABLE ${unq(mv.table)} ADD COLUMN ${col.split(/\s+/)[0]} folded into CREATE TABLE ${unq(mv.table)}` });
  }
  return s;
}

/** Returns {sql, notes}; notes is empty when nothing needed fixing. */
export function normalizeSql(sql, dialect) {
  const notes = [];
  let s = String(sql);
  if (dialect !== 'mssql') s = rewriteBrackets(s, notes);
  if (dialect !== 'mysql') s = hoistInlineIndexes(s, notes);
  s = foldAddColumn(s, notes);
  return { sql: s, notes };
}

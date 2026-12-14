/**
 * Prisma schema (schema.prisma) -> DBML.
 *
 * Models become tables named as they are in the database (@@map, @map),
 * scalar fields become columns (native @db.* types win over Prisma's
 * defaults), relation fields with @relation(fields, references) become refs,
 * implicit many-to-many relations become `<>` refs, and @@id / @@unique /
 * @@index become indexes. `///` doc comments become notes. Composite types
 * (MongoDB `type` blocks) are reported as warnings, not converted.
 */

const SCALARS = {
  String: 'varchar', Int: 'integer', BigInt: 'bigint', Float: 'double', Decimal: 'decimal',
  Boolean: 'boolean', DateTime: 'timestamp', Json: 'json', Bytes: 'bytes',
};

const PROVIDERS = { postgresql: 'PostgreSQL', postgres: 'PostgreSQL', mysql: 'MySQL', sqlserver: 'SQL Server', sqlite: 'SQLite', mongodb: 'MongoDB', cockroachdb: 'CockroachDB' };

export class PrismaError extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
  }
}

const q = (s) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `"${String(s).replace(/"/g, '\\"')}"`);
/** Join note parts with ". " without doubling a period the part already ends with. */
const sentences = (parts) => {
  const ps = parts.filter(Boolean).map((p) => String(p).trim());
  return ps.map((p, i) => (i < ps.length - 1 ? p.replace(/[.]+$/, '') : p)).join('. ');
};
const str = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Split on a separator at bracket depth 0, outside strings. */
function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0, inStr = false, cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\') cur += s[++i] ?? '';
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    if (ch === sep && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Attributes on a field or block line: [{name, args}] where args is the raw text inside (). */
function attributes(text) {
  const out = [];
  const re = /@{1,2}([A-Za-z_][\w.]*)/g;
  let m;
  while ((m = re.exec(text))) {
    let args = null;
    let i = re.lastIndex;
    if (text[i] === '(') {
      let depth = 0, inStr = false, j = i;
      for (; j < text.length; j++) {
        const ch = text[j];
        if (inStr) { if (ch === '\\') j++; else if (ch === '"') inStr = false; continue; }
        if (ch === '"') inStr = true;
        else if (ch === '(') depth++;
        else if (ch === ')' && --depth === 0) break;
      }
      args = text.slice(i + 1, j);
      re.lastIndex = j + 1;
    }
    out.push({ name: m[1], args });
  }
  return out;
}

/** Named and positional arguments: "[a, b], name: \"x\"" -> {_: ['[a, b]'], name: '"x"'}. */
function args(raw) {
  const out = { _: [] };
  for (const part of splitTop(raw || '')) {
    const m = /^([A-Za-z_]\w*)\s*:\s*([\s\S]*)$/.exec(part);
    if (m) out[m[1]] = m[2].trim();
    else out._.push(part);
  }
  return out;
}
const list = (raw) => (raw ? splitTop(raw.trim().replace(/^\[|\]$/g, '')).map((f) => f.replace(/\(.*\)$/, '').trim()) : []);
const unquote = (s) => (s && /^".*"$/s.test(s.trim()) ? JSON.parse(s.trim()) : s?.trim());

/** Parse schema.prisma into blocks. */
function blocks(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let cur = null;
  let doc = [];
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.trim();
    if (trimmed.startsWith('///')) { doc.push(trimmed.slice(3).trim()); return; }
    const text = trimmed.replace(/\s\/\/.*$/, '').replace(/^\/\/.*$/, '').trim();
    if (!text) { if (!trimmed) doc = []; return; }
    if (!cur) {
      const m = /^(model|enum|view|type|datasource|generator)\s+([A-Za-z_]\w*)\s*\{\s*$/.exec(text);
      if (!m) throw new PrismaError(`expected a model, enum, view, type, datasource or generator block, got "${text.slice(0, 60)}"`, line);
      cur = { kind: m[1], name: m[2], line, doc: doc.join('\n'), body: [] };
      doc = [];
      return;
    }
    if (text === '}') { out.push(cur); cur = null; doc = []; return; }
    cur.body.push({ text, line, doc: doc.join('\n') });
    doc = [];
  });
  if (cur) throw new PrismaError(`block ${cur.name} is never closed with }`, cur.line);
  return out;
}

function defaultOf(raw, enumNames, type) {
  const v = raw.trim();
  if (/^autoincrement\(\)$/.test(v)) return { increment: true };
  const db = /^dbgenerated\(\s*("(?:[^"\\]|\\.)*")?\s*\)$/.exec(v);
  if (db) return db[1] ? { expr: JSON.parse(db[1]) } : {};
  if (/^now\(\)$/.test(v)) return { expr: 'now()' };
  const app = /^(uuid|cuid|nanoid|ulid)\(.*\)$/.exec(v);
  if (app) return type === 'uuid' && app[1] === 'uuid' ? { expr: 'gen_random_uuid()' } : { note: `default ${v} (set by Prisma, not the database)` };
  if (/^".*"$/s.test(v)) return { value: str(JSON.parse(v)) };
  if (/^(true|false|-?\d+(\.\d+)?)$/.test(v)) return { value: v };
  if (enumNames.has(type) && /^[A-Za-z_]\w*$/.test(v)) return { value: str(v) };
  if (/^\[.*\]$/s.test(v)) return { note: `default ${v}` };
  return { expr: v };
}

/** schema.prisma text -> {dbml, warnings}. Throws PrismaError with a line on bad input. */
export function prismaToDbml(src) {
  const bs = blocks(src);
  if (!bs.some((b) => b.kind === 'model' || b.kind === 'view' || b.kind === 'enum')) {
    throw new PrismaError('no model or enum blocks found: is this a Prisma schema?', 1);
  }
  const warnings = [];
  const enums = bs.filter((b) => b.kind === 'enum');
  const enumNames = new Set(enums.map((e) => e.name));
  const enumValueMap = new Map();
  for (const e of enums) for (const l of e.body) {
    const mapped = unquote(args(attributes(l.text).find((a) => a.name === 'map')?.args)._[0]);
    if (mapped) enumValueMap.set(`${e.name}.${l.text.split(/\s+/)[0]}`, mapped);
  }
  const models = bs.filter((b) => b.kind === 'model' || b.kind === 'view');
  const modelNames = new Set(models.map((m) => m.name));
  const ds = bs.find((b) => b.kind === 'datasource');
  const provider = ds && unquote(ds.body.map((l) => /^provider\s*=\s*(.+)$/.exec(l.text)?.[1]).find(Boolean) || '');
  for (const t of bs.filter((b) => b.kind === 'type')) warnings.push({ line: t.line, message: `composite type ${t.name} skipped: DBML has no embedded types (model it as a DBML-X collection by hand)` });

  // Pass 1: per model, the database names and each field.
  const info = new Map();
  for (const m of models) {
    const tableAttr = m.body.flatMap((l) => (l.text.startsWith('@@') ? attributes(l.text) : []));
    const mapped = tableAttr.find((a) => a.name === 'map');
    const schema = tableAttr.find((a) => a.name === 'schema');
    const table = unquote(args(mapped?.args)._[0]) || m.name;
    const fields = [];
    for (const l of m.body) {
      if (l.text.startsWith('@@')) continue;
      const fm = /^([A-Za-z_]\w*)\s+([A-Za-z_][\w.]*(?:\([^)]*\))?)(\[\])?(\?)?(.*)$/.exec(l.text);
      if (!fm) { warnings.push({ line: l.line, message: `could not read field "${l.text.slice(0, 60)}" in ${m.name}` }); continue; }
      const [, name, type, isList, isOpt, rest] = fm;
      const attrs = attributes(rest);
      const col = unquote(args(attrs.find((a) => a.name === 'map')?.args)._[0]) || name;
      fields.push({ name, col, type, list: !!isList, optional: !!isOpt, attrs, line: l.line, doc: l.doc });
    }
    info.set(m.name, { block: m, table: schema ? `${unquote(args(schema.args)._[0])}.${table}` : table, fields, tableAttr });
  }
  const colOf = (model, field) => info.get(model)?.fields.find((f) => f.name === field)?.col ?? field;

  const out = [];
  if (provider || ds) out.push(`Project ${q(ds?.name || 'prisma')} {`, `  database_type: ${str(PROVIDERS[provider] || provider || 'unknown')}`, `  Note: 'Imported from schema.prisma by dbml.db'`, '}', '');
  const refs = [];
  const m2m = new Map();

  for (const [modelName, { block, table, fields, tableAttr }] of info) {
    out.push(`Table ${table.split('.').map(q).join('.')} {`);
    const relFieldsUsed = new Set();
    for (const f of fields) {
      if (modelNames.has(f.type)) {
        const rel = f.attrs.find((a) => a.name === 'relation');
        const ra = args(rel?.args);
        if (ra.fields && ra.references) {
          const from = list(ra.fields);
          const to = list(ra.references);
          from.forEach((x) => relFieldsUsed.add(x));
          const actions = [ra.onDelete ? `delete: ${ra.onDelete.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}` : '', ra.onUpdate ? `update: ${ra.onUpdate.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}` : ''].filter(Boolean);
          const unique = fields.some((g) => from.length === 1 && g.name === from[0] && g.attrs.some((a) => a.name === 'unique' || a.name === 'id'));
          const tableRef = (n) => info.get(n).table.split('.').map(q).join('.');
          const cols = (n, cs) => (cs.length === 1 ? `.${q(colOf(n, cs[0]))}` : `.(${cs.map((c) => q(colOf(n, c))).join(', ')})`);
          refs.push(`Ref: ${tableRef(modelName)}${cols(modelName, from)} ${unique ? '-' : '>'} ${tableRef(f.type)}${cols(f.type, to)}${actions.length ? ` [${actions.join(', ')}]` : ''}`);
        } else if (f.list) {
          const rname = unquote(ra._[0]) || unquote(ra.name) || '';
          const back = info.get(f.type).fields.find((g) => g !== f && g.type === modelName && g.list && (unquote(args(g.attrs.find((a) => a.name === 'relation')?.args)._[0]) || '') === rname);
          if (back) {
            const key = [modelName, f.type].sort().join('|') + `|${rname}`;
            if (!m2m.has(key)) m2m.set(key, [modelName, f.type]);
          }
        }
        continue;
      }
      let type;
      const native = f.attrs.find((a) => a.name.startsWith('db.'));
      if (native) type = native.name.slice(3).toLowerCase() + (native.args ? `(${native.args})` : '');
      else if (enumNames.has(f.type)) type = f.type;
      else if (SCALARS[f.type]) type = SCALARS[f.type];
      else {
        const un = /^Unsupported\("(.+)"\)$/.exec(f.type);
        type = un ? un[1] : f.type;
        if (!un) warnings.push({ line: f.line, message: `unknown type ${f.type} on ${modelName}.${f.name}, kept as is` });
      }
      if (f.list) type += '[]';
      const settings = [];
      const notes = [];
      if (f.attrs.some((a) => a.name === 'id')) settings.push('pk');
      if (f.attrs.some((a) => a.name === 'unique')) settings.push('unique');
      if (!f.optional && !f.list && !f.attrs.some((a) => a.name === 'id')) settings.push('not null');
      const d = f.attrs.find((a) => a.name === 'default');
      if (d) {
        const dv = defaultOf(args(d.args)._[0] || '', enumNames, type);
        if (dv.increment) settings.push('increment');
        if (dv.expr) settings.push(`default: \`${dv.expr}\``);
        if (dv.value) {
          const m = enumNames.has(f.type) && enumValueMap.get(`${f.type}.${dv.value.slice(1, -1)}`);
          settings.push(`default: ${m ? str(m) : dv.value}`);
        }
        if (dv.note) notes.push(dv.note);
      }
      if (f.attrs.some((a) => a.name === 'updatedAt')) notes.push('set by Prisma on every update (@updatedAt)');
      if (f.col !== f.name) notes.push(`Prisma field: ${f.name}`);
      if (f.doc) notes.unshift(f.doc);
      if (notes.length) settings.push(`note: ${str(sentences(notes))}`);
      out.push(`  ${q(f.col)} ${/^[\w]+(\(.*\))?$/.test(type) ? type : `"${type}"`}${settings.length ? ` [${settings.join(', ')}]` : ''}`);
    }
    const idx = [];
    for (const a of tableAttr) {
      if (!['id', 'unique', 'index'].includes(a.name)) continue;
      const aa = args(a.args);
      const cols = list(aa._[0] || aa.fields).map((c) => q(colOf(modelName, c)));
      if (!cols.length) continue;
      const s = [a.name === 'id' ? 'pk' : a.name === 'unique' ? 'unique' : ''];
      const nm = unquote(aa.map || aa.name);
      if (nm) s.push(`name: ${str(nm)}`);
      if (aa.type) s.push(`type: ${aa.type.toLowerCase()}`);
      const st = s.filter(Boolean);
      idx.push(`    ${cols.length === 1 ? cols[0] : `(${cols.join(', ')})`}${st.length ? ` [${st.join(', ')}]` : ''}`);
    }
    if (idx.length) out.push('', '  indexes {', ...idx, '  }');
    const notes = [block.doc, block.kind === 'view' ? 'Prisma view' : '', table !== modelName ? `Prisma model: ${modelName}` : ''].filter(Boolean);
    if (notes.length) out.push('', `  Note: ${str(sentences(notes))}`);
    out.push('}', '');
  }

  const pkOf = (n) => {
    const { fields, tableAttr } = info.get(n);
    const id = fields.find((f) => f.attrs.some((a) => a.name === 'id'));
    if (id) return id.col;
    const cid = tableAttr.find((a) => a.name === 'id');
    return cid ? colOf(n, list(args(cid.args)._[0])[0]) : null;
  };
  for (const [a, b] of m2m.values()) {
    const pa = pkOf(a), pb = pkOf(b);
    if (!pa || !pb) { warnings.push({ line: info.get(a).block.line, message: `many-to-many ${a} <> ${b} skipped: no single primary key to join on` }); continue; }
    refs.push(`Ref: ${info.get(a).table.split('.').map(q).join('.')}.${q(pa)} <> ${info.get(b).table.split('.').map(q).join('.')}.${q(pb)} // implicit many-to-many (Prisma join table)`);
  }
  if (refs.length) out.push(...refs, '');

  for (const e of enums) {
    const values = e.body.filter((l) => !l.text.startsWith('@@')).map((l) => {
      const name = l.text.split(/\s+/)[0];
      const mapped = unquote(args(attributes(l.text).find((a) => a.name === 'map')?.args)._[0]);
      return `  ${q(mapped || name)}${l.doc || mapped ? ` [note: ${str(sentences([l.doc, mapped ? `Prisma value: ${name}` : '']))}]` : ''}`;
    });
    out.push(`Enum ${q(e.name)} {`, ...values, '}', '');
  }
  return { dbml: out.join('\n').trimEnd() + '\n', warnings };
}

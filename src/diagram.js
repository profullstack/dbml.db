/**
 * ER diagram: DBML in, a self-contained SVG out.
 *
 * TableGroups draw as framed blocks in their color, sticky notes (Note x {...})
 * as note cards, header colors are honored, and every column carries a hover
 * title with its note, default and enum values. Column views: all | keys | auto.
 *
 * Deterministic and dependency-free. Tables are laid out in columns by
 * reference depth: a table that others point at (the "1" side) sits left of
 * the tables that point at it. Each ref is drawn from the referencing column
 * to the referenced column, labelled with its cardinality.
 */
import { parse } from './dbml.js';

const FONT = 13;
const CHAR = 7.9; // monospace advance at 13px, generous so text never clips
const HEAD = 30;
const ROW = 22;
const PAD_X = 12;
const GAP_X = 90;
const GAP_Y = 30;
const MARGIN = 24;
const MAX_PER_COLUMN = 6;

/** Header color per DBML-X kind; pages can override each with a CSS variable. */
const HEAD_FILL = {
  table: 'var(--dg-head,#a6ff1a)',
  collection: 'var(--dg-head-collection,#f0a54a)',
  vector: 'var(--dg-head-vector,#b48cff)',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Depth of each table: parents (referenced tables) get smaller numbers. */
function depths(tables, refs) {
  const parents = new Map(tables.map((t) => [t.name, new Set()]));
  for (const r of refs) {
    // The "*" (or second "1" in 1-1) side holds the foreign key; the other side is the parent.
    const [child, parent] = r.from.relation === '*' || (r.from.relation === '1' && r.to.relation === '1')
      ? [r.from.table, r.to.table]
      : [r.to.table, r.from.table];
    if (child !== parent && parents.has(child) && parents.has(parent)) parents.get(child).add(parent);
  }
  const depth = new Map();
  const visiting = new Set();
  const walk = (name) => {
    if (depth.has(name)) return depth.get(name);
    if (visiting.has(name)) return 0; // cycle: break it here
    visiting.add(name);
    let d = 0;
    for (const p of parents.get(name)) d = Math.max(d, walk(p) + 1);
    visiting.delete(name);
    depth.set(name, d);
    return d;
  };
  for (const t of tables) walk(t.name);
  return depth;
}

/** Which columns a box shows: 'all', 'keys' (PK, FK, unique) or 'auto' (all up to AUTO_MAX, else keys). */
export const COLUMN_VIEWS = ['all', 'keys', 'auto'];
const AUTO_MAX = 12;

function keyColumns(model) {
  const keys = new Map();
  const add = (table, col) => {
    if (!keys.has(table)) keys.set(table, new Set());
    keys.get(table).add(col);
  };
  for (const r of model.refs) {
    for (const c of r.from.columns) add(r.from.table, c);
    for (const c of r.to.columns) add(r.to.table, c);
  }
  return keys;
}

function visibleColumns(t, view, keys) {
  if (view === 'all' || (view === 'auto' && t.columns.length <= AUTO_MAX)) return t.columns;
  const k = keys.get(t.name) || new Set();
  const shown = t.columns.filter((c) => c.pk || c.unique || k.has(c.name));
  return shown.length ? shown : t.columns.slice(0, 1);
}

function columnTitle(c, enums) {
  const lines = [`${c.name} ${c.type}`];
  const e = enums.get(c.type) || enums.get(String(c.type).split('.').pop());
  if (e) lines.push(`enum: ${e.values.join(' | ')}`);
  if (c.default !== null && c.default !== undefined) lines.push(`default: ${c.default}`);
  if (c.note) lines.push(c.note);
  return lines.join('\n');
}

function boxFor(t, view, keys, enums) {
  const cols = visibleColumns(t, view, keys);
  const rows = cols.map((c) => {
    const flags = [c.pk ? 'PK' : '', c.unique && !c.pk ? 'UQ' : '', c.not_null && !c.pk ? 'NN' : ''].filter(Boolean).join(' ');
    // Document paths ("address.city", "items[].sku") draw indented under their parent.
    const parts = c.name.split('.');
    const label = parts.length > 1 ? `${'  '.repeat(parts.length - 2)}└ ${parts[parts.length - 1]}` : c.name;
    return { name: c.name, label, type: c.type, flags, pk: c.pk, title: columnTitle(c, enums), noted: !!c.note || enums.has(c.type) };
  });
  const hidden = t.columns.length - cols.length;
  if (hidden > 0) rows.push({ name: null, label: `+ ${hidden} more column${hidden === 1 ? '' : 's'}`, type: '', flags: '', more: true, title: t.columns.filter((c) => !cols.includes(c)).map((c) => `${c.name} ${c.type}`).join('\n') });
  const kind = t.kind || 'table';
  const badge = kind === 'collection' ? 'collection'
    : kind === 'vector' ? `vector${t.vector?.dimensions ? ` ${t.vector.dimensions}d` : ''}${t.vector?.metric ? ` ${t.vector.metric}` : ''}`
      : '';
  const nameW = Math.max(...rows.map((r) => (r.more ? 0 : r.label.length + (r.noted ? 2 : 0))), 4);
  const typeW = Math.max(...rows.map((r) => r.type.length), 0);
  const flagW = Math.max(...rows.map((r) => r.flags.length), 0);
  const moreW = Math.max(...rows.map((r) => (r.more ? r.label.length : 0)), 0);
  const width = Math.max(
    t.name.length * (CHAR + 0.6) + PAD_X * 2 + (badge ? badge.length * 6.6 + 16 : 0),
    (nameW + typeW + flagW) * CHAR + PAD_X * 2 + 24 + (flagW ? 12 : 0),
    moreW * CHAR + PAD_X * 2,
    150,
  );
  return {
    name: t.name, kind, badge, rows, nameW, typeW, note: t.note || null, color: t.header_color || null,
    width: Math.ceil(width), height: HEAD + Math.max(rows.length, 1) * ROW + 6,
  };
}

/** Lay out one set of boxes in columns by reference depth, from (0, 0). */
function layoutBlock(boxes, refs) {
  const names = new Set(boxes.map((b) => b.name));
  const depth = depths(boxes, refs.filter((r) => names.has(r.from.table) && names.has(r.to.table)));
  const byDepth = new Map();
  for (const b of boxes) {
    const d = depth.get(b.name) || 0;
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(b);
  }
  // Split very tall columns so a flat schema (no refs) still reads as a grid.
  const columns = [];
  for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
    const list = byDepth.get(d);
    for (let i = 0; i < list.length; i += MAX_PER_COLUMN) columns.push(list.slice(i, i + MAX_PER_COLUMN));
  }
  let x = 0;
  let height = 0;
  for (const col of columns) {
    const w = Math.max(...col.map((b) => b.width));
    let y = 0;
    for (const b of col) {
      b.x = x;
      b.y = y;
      y += b.height + GAP_Y;
    }
    height = Math.max(height, y - GAP_Y);
    x += w + GAP_X;
  }
  return { width: Math.max(x - GAP_X, 0), height };
}

const FRAME_PAD = 18;
const FRAME_HEAD = 28;
const NOTE_W = 240;
const NOTE_CHARS = 30;
const WRAP_AT = 1800;

function wrap(text, n) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (line && (line + ' ' + word).length > n) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
    }
    out.push(line);
  }
  return out;
}

/**
 * Lay the model out: each TableGroup is its own block inside a frame, the
 * ungrouped tables are one more block, sticky notes come last. Blocks flow
 * left to right and wrap. Returns boxes, frames, notes and the overall size.
 */
export function layout(model, { columns: view = 'all' } = {}) {
  const v = COLUMN_VIEWS.includes(view) ? view : 'all';
  const keys = keyColumns(model);
  const enums = new Map(model.enums.map((e) => [e.name, e]));
  const boxes = model.tables.map((t) => boxFor(t, v, keys, enums));
  const byName = new Map(boxes.map((b) => [b.name, b]));
  const placed = new Set();
  const blocks = [];
  for (const g of model.table_groups || []) {
    const members = g.tables.map((n) => byName.get(n)).filter((b) => b && !placed.has(b.name));
    if (!members.length) continue;
    members.forEach((b) => placed.add(b.name));
    const size = layoutBlock(members, model.refs);
    blocks.push({ group: g, boxes: members, width: size.width + FRAME_PAD * 2, height: size.height + FRAME_PAD + FRAME_HEAD, inset: [FRAME_PAD, FRAME_HEAD] });
  }
  const rest = boxes.filter((b) => !placed.has(b.name));
  if (rest.length) {
    const size = layoutBlock(rest, model.refs);
    blocks.push({ group: null, boxes: rest, width: size.width, height: size.height, inset: [0, 0] });
  }
  const notes = (model.notes || []).map((n) => {
    const lines = wrap(n.content, NOTE_CHARS);
    return { name: n.name, color: n.color, lines, width: NOTE_W, height: 30 + lines.length * 18 + 10 };
  });
  for (const n of notes) blocks.push({ note: n, width: n.width, height: n.height, inset: [0, 0] });

  const limit = Math.max(WRAP_AT, ...blocks.map((b) => b.width));
  let x = MARGIN;
  let y = MARGIN;
  let rowH = 0;
  let width = 0;
  const frames = [];
  for (const b of blocks) {
    if (x > MARGIN && x + b.width > limit) { x = MARGIN; y += rowH + GAP_X / 2; rowH = 0; }
    if (b.note) { b.note.x = x; b.note.y = y; }
    for (const box of b.boxes || []) { box.x += x + b.inset[0]; box.y += y + b.inset[1]; }
    if (b.group) frames.push({ name: b.group.name, color: b.group.color, note: b.group.note, x, y, width: b.width, height: b.height });
    x += b.width + GAP_X;
    rowH = Math.max(rowH, b.height);
    width = Math.max(width, x - GAP_X + MARGIN);
  }
  return { boxes, frames, notes, width: Math.max(width, 200), height: Math.max(y + rowH + MARGIN, 100) };
}

function anchor(box, column) {
  const i = box.rows.findIndex((r) => r.name === column);
  if (i < 0) return box.y + HEAD / 2; // column hidden by the view: attach to the header
  return box.y + HEAD + i * ROW + ROW / 2 + 3;
}

/** Dark or light text for a header fill given as #rgb / #rrggbb. */
function textOn(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#0b0d0a' : '#ffffff';
}
const safeColor = (c) => (textOn(c) ? (c.startsWith('#') ? c : `#${c}`) : null);

/** Render the parsed model as SVG markup. */
export function renderSvg(model, opts = {}) {
  const { boxes, frames, notes, width, height } = layout(model, opts);
  const byName = new Map(boxes.map((b) => [b.name, b]));
  const edges = [];
  for (const r of model.refs) {
    const a = byName.get(r.from.table);
    const b = byName.get(r.to.table);
    if (!a || !b) continue;
    const ya = anchor(a, r.from.columns[0]);
    const yb = anchor(b, r.to.columns[0]);
    let d, la, lb;
    if (a === b) {
      const x = a.x + a.width;
      d = `M${x} ${ya} C${x + 50} ${ya} ${x + 50} ${yb} ${x} ${yb}`;
      la = [x + 6, ya - 4, 'start'];
      lb = [x + 6, yb - 4, 'start'];
    } else if (Math.abs(a.x - b.x) < 1) {
      // Same column: loop out on the right.
      const x = a.x + Math.max(a.width, b.width);
      const ax = a.x + a.width, bx = b.x + b.width;
      d = `M${ax} ${ya} C${x + 60} ${ya} ${x + 60} ${yb} ${bx} ${yb}`;
      la = [ax + 6, ya - 4, 'start'];
      lb = [bx + 6, yb - 4, 'start'];
    } else {
      const left = a.x < b.x;
      const ax = left ? a.x + a.width : a.x;
      const bx = left ? b.x : b.x + b.width;
      const bend = Math.max(40, Math.abs(bx - ax) / 2);
      d = `M${ax} ${ya} C${ax + (left ? bend : -bend)} ${ya} ${bx + (left ? -bend : bend)} ${yb} ${bx} ${yb}`;
      la = [ax + (left ? 6 : -6), ya - 4, left ? 'start' : 'end'];
      lb = [bx + (left ? -6 : 6), yb - 4, left ? 'end' : 'start'];
    }
    const title = esc(`${r.from.table}.${r.from.columns.join(',')} ${r.from.relation}-${r.to.relation} ${r.to.table}.${r.to.columns.join(',')}`);
    edges.push(
      `<g class="ref"><title>${title}</title><path d="${d}" fill="none" stroke="var(--dg-line,#7cc4ff)" stroke-width="1.6"/>` +
      `<circle cx="${d.split(' ')[0].slice(1)}" cy="${ya}" r="3" fill="var(--dg-line,#7cc4ff)"/>` +
      `<text x="${la[0]}" y="${la[1]}" text-anchor="${la[2]}" class="card">${esc(r.from.relation)}</text>` +
      `<text x="${lb[0]}" y="${lb[1]}" text-anchor="${lb[2]}" class="card">${esc(r.to.relation)}</text></g>`,
    );
  }
  const tables = boxes.map((b) => {
    const typeX = b.x + PAD_X + (b.nameW + 2) * CHAR;
    const rows = b.rows.map((r, i) => {
      const y = b.y + HEAD + i * ROW + ROW / 2 + 7;
      const zebra = i % 2 ? `<rect x="${b.x + 1}" y="${b.y + HEAD + i * ROW}" width="${b.width - 2}" height="${ROW}" fill="var(--dg-zebra,#ffffff08)"/>` : '';
      if (r.more) {
        return `<g class="more"><title>${esc(r.title)}</title>${zebra}<text x="${b.x + PAD_X}" y="${y}" class="more">${esc(r.label)}</text></g>`;
      }
      return (
        `<g class="row"><title>${esc(r.title)}</title>${zebra}` +
        `<text x="${b.x + PAD_X}" y="${y}" class="${r.pk ? 'pk' : 'col'}">${esc(r.label)}${r.noted ? '<tspan class="dot"> •</tspan>' : ''}</text>` +
        `<text x="${typeX}" y="${y}" class="type">${esc(r.type)}</text>` +
        (r.flags ? `<text x="${b.x + b.width - PAD_X}" y="${y}" text-anchor="end" class="flag">${esc(r.flags)}</text>` : '') +
        '</g>'
      );
    }).join('');
    const fill = safeColor(b.color) || HEAD_FILL[b.kind] || HEAD_FILL.table;
    const fg = safeColor(b.color) ? ` style="fill:${textOn(b.color)}"` : '';
    return (
      `<g class="table"><title>${esc(b.note ? `${b.name}\n${b.note}` : b.name)}</title>` +
      `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="8" fill="var(--dg-card,#141812)" stroke="var(--dg-border,#3a4433)"/>` +
      `<path d="M${b.x} ${b.y + HEAD}V${b.y + 8}a8 8 0 0 1 8 -8H${b.x + b.width - 8}a8 8 0 0 1 8 8V${b.y + HEAD}Z" fill="${fill}"/>` +
      `<text x="${b.x + PAD_X}" y="${b.y + 20}" class="name k-${b.kind}"${fg}>${esc(b.name)}${b.note ? ' •' : ''}</text>` +
      (b.badge ? `<text x="${b.x + b.width - PAD_X}" y="${b.y + 19}" text-anchor="end" class="badge k-${b.kind}"${fg}>${esc(b.badge)}</text>` : '') +
      `${rows}</g>`
    );
  }).join('');
  const groups = frames.map((f) => {
    const c = safeColor(f.color) || 'var(--dg-group,#7cc4ff)';
    return (
      `<g class="group"><title>${esc(f.note ? `${f.name}\n${f.note}` : f.name)}</title>` +
      `<rect x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}" rx="12" fill="${c}" fill-opacity=".08" stroke="${c}" stroke-opacity=".7" stroke-dasharray="6 4"/>` +
      `<text x="${f.x + FRAME_PAD}" y="${f.y + 19}" class="gname" style="fill:${c}">${esc(f.name)}${f.note ? ' •' : ''}</text></g>`
    );
  }).join('');
  const stickies = notes.map((n) => {
    const c = safeColor(n.color) || 'var(--dg-note,#ffe58a)';
    const fg = safeColor(n.color) ? textOn(n.color) : 'var(--dg-note-fg,#2a2410)';
    return (
      `<g class="note"><title>${esc(n.name)}</title>` +
      `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="6" fill="${c}"/>` +
      `<text x="${n.x + 12}" y="${n.y + 20}" class="nname" style="fill:${fg}">${esc(n.name)}</text>` +
      n.lines.map((l, i) => `<text x="${n.x + 12}" y="${n.y + 42 + i * 18}" class="ntext" style="fill:${fg}">${esc(l)}</text>`).join('') +
      '</g>'
    );
  }).join('');
  const style =
    `text{font:${FONT}px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;fill:var(--dg-fg,#e7ecdf)}` +
    `.name{font-weight:700;fill:var(--dg-head-fg,#0b0d0a)}.badge{font-size:11px;fill:var(--dg-head-fg,#0b0d0a);opacity:.8}.k-collection{fill:var(--dg-head-fg-collection,#0b0d0a)}.k-vector{fill:var(--dg-head-fg-vector,#0b0d0a)}.pk{font-weight:700}.type{fill:var(--dg-mute,#9aa594)}` +
    `.flag{font-size:11px;fill:var(--dg-mute,#9aa594)}.card{font-size:12px;font-weight:700;fill:var(--dg-line,#7cc4ff)}` +
    `.more{font-style:italic;fill:var(--dg-mute,#9aa594)}.dot{fill:var(--dg-line,#7cc4ff)}.gname{font-weight:700}.nname{font-weight:700;font-size:12px}.ntext{font-size:12px}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="ER diagram: ${model.tables.length} tables, ${model.refs.length} relationships">` +
    `<style>${style}</style>${groups}${stickies}${edges.join('')}${tables}</svg>`
  );
}

/** DBML -> {valid, errors, svg, tables, refs, groups, notes}. opts.columns: all | keys | auto. */
export function diagram(dbml, opts = {}) {
  const p = parse(dbml);
  if (!p.valid) return { valid: false, errors: p.errors, svg: null };
  const m = p.model;
  return {
    valid: true, errors: [], tables: m.tables.length, refs: m.refs.length,
    groups: m.table_groups.length, notes: m.notes.length,
    columns: COLUMN_VIEWS.includes(opts.columns) ? opts.columns : 'all',
    svg: renderSvg(m, opts),
  };
}

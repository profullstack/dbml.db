/**
 * ER diagram: DBML in, a self-contained SVG out.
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

function boxFor(t) {
  const rows = t.columns.map((c) => {
    const flags = [c.pk ? 'PK' : '', c.unique && !c.pk ? 'UQ' : '', c.not_null && !c.pk ? 'NN' : ''].filter(Boolean).join(' ');
    // Document paths ("address.city", "items[].sku") draw indented under their parent.
    const parts = c.name.split('.');
    const label = parts.length > 1 ? `${'  '.repeat(parts.length - 2)}\u2514 ${parts[parts.length - 1]}` : c.name;
    return { name: c.name, label, type: c.type, flags, pk: c.pk };
  });
  const kind = t.kind || 'table';
  const badge = kind === 'collection' ? 'collection'
    : kind === 'vector' ? `vector${t.vector?.dimensions ? ` ${t.vector.dimensions}d` : ''}${t.vector?.metric ? ` ${t.vector.metric}` : ''}`
      : '';
  const nameW = Math.max(...rows.map((r) => r.label.length), 4);
  const typeW = Math.max(...rows.map((r) => r.type.length), 0);
  const flagW = Math.max(...rows.map((r) => r.flags.length), 0);
  const width = Math.max(
    t.name.length * (CHAR + 0.6) + PAD_X * 2 + (badge ? badge.length * 6.6 + 16 : 0),
    (nameW + typeW + flagW) * CHAR + PAD_X * 2 + 24 + (flagW ? 12 : 0),
    150,
  );
  return { name: t.name, kind, badge, rows, nameW, typeW, width: Math.ceil(width), height: HEAD + Math.max(rows.length, 1) * ROW + 6 };
}

/** Lay the model out: returns boxes with x/y and the overall size. */
export function layout(model) {
  const depth = depths(model.tables, model.refs);
  const boxes = model.tables.map(boxFor);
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
  let x = MARGIN;
  let height = 0;
  for (const col of columns) {
    const w = Math.max(...col.map((b) => b.width));
    let y = MARGIN;
    for (const b of col) {
      b.x = x;
      b.y = y;
      y += b.height + GAP_Y;
    }
    height = Math.max(height, y - GAP_Y + MARGIN);
    x += w + GAP_X;
  }
  return { boxes, width: Math.max(x - GAP_X + MARGIN, 200), height: Math.max(height, 100) };
}

function anchor(box, column) {
  const i = Math.max(0, box.rows.findIndex((r) => r.name === column));
  return box.y + HEAD + i * ROW + ROW / 2 + 3;
}

/** Render the parsed model as SVG markup. */
export function renderSvg(model) {
  const { boxes, width, height } = layout(model);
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
      return (
        (i % 2 ? `<rect x="${b.x + 1}" y="${b.y + HEAD + i * ROW}" width="${b.width - 2}" height="${ROW}" fill="var(--dg-zebra,#ffffff08)"/>` : '') +
        `<text x="${b.x + PAD_X}" y="${y}" class="${r.pk ? 'pk' : 'col'}">${esc(r.label)}</text>` +
        `<text x="${typeX}" y="${y}" class="type">${esc(r.type)}</text>` +
        (r.flags ? `<text x="${b.x + b.width - PAD_X}" y="${y}" text-anchor="end" class="flag">${esc(r.flags)}</text>` : '')
      );
    }).join('');
    return (
      `<g class="table"><title>${esc(b.name)}</title>` +
      `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="8" fill="var(--dg-card,#141812)" stroke="var(--dg-border,#3a4433)"/>` +
      `<path d="M${b.x} ${b.y + HEAD}V${b.y + 8}a8 8 0 0 1 8 -8H${b.x + b.width - 8}a8 8 0 0 1 8 8V${b.y + HEAD}Z" fill="${HEAD_FILL[b.kind] || HEAD_FILL.table}"/>` +
      `<text x="${b.x + PAD_X}" y="${b.y + 20}" class="name k-${b.kind}">${esc(b.name)}</text>` +
      (b.badge ? `<text x="${b.x + b.width - PAD_X}" y="${b.y + 19}" text-anchor="end" class="badge k-${b.kind}">${esc(b.badge)}</text>` : '') +
      `${rows}</g>`
    );
  }).join('');
  const style =
    `text{font:${FONT}px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;fill:var(--dg-fg,#e7ecdf)}` +
    `.name{font-weight:700;fill:var(--dg-head-fg,#0b0d0a)}.badge{font-size:11px;fill:var(--dg-head-fg,#0b0d0a);opacity:.8}.k-collection{fill:var(--dg-head-fg-collection,#0b0d0a)}.k-vector{fill:var(--dg-head-fg-vector,#0b0d0a)}.pk{font-weight:700}.type{fill:var(--dg-mute,#9aa594)}` +
    `.flag{font-size:11px;fill:var(--dg-mute,#9aa594)}.card{font-size:12px;font-weight:700;fill:var(--dg-line,#7cc4ff)}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="ER diagram: ${model.tables.length} tables, ${model.refs.length} relationships">` +
    `<style>${style}</style>${edges.join('')}${tables}</svg>`
  );
}

/** DBML -> {valid, errors, svg, tables, refs}. */
export function diagram(dbml) {
  const p = parse(dbml);
  if (!p.valid) return { valid: false, errors: p.errors, svg: null };
  return { valid: true, errors: [], tables: p.model.tables.length, refs: p.model.refs.length, svg: renderSvg(p.model) };
}

import { footerHtml } from '@profullstack/footer';
import { EXPORT_TARGET_NAMES, RULES, SQL_EXPORT_DIALECTS, SQL_IMPORT_DIALECTS } from './dbml.js';
import { WORKS_WITH } from './ecosystem.js';
import { TOOL_NAMES } from './mcp.js';
import { SYNTAX } from './syntax.js';
import { VERSION } from './version.js';
import { bindSpacePan } from '../playground/src/services/space-pan.js';

export const SITE = (process.env.SITE_URL || 'https://dbml.db.pit.world').replace(/\/$/, '') + '/';
const HOST = new URL(SITE).host;

export const h = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

let pitFooter = { html: '', at: 0 };
/** The pit.world network footer (pit.world, *.pit.world and Moshpit names only). Cached 1 h; never blocks a page. */
async function pitWorldFooter() {
  if (Date.now() - pitFooter.at < 3600_000) return pitFooter.html;
  try {
    const r = await fetch(`https://pit.world/snippets/footer.html?site=${encodeURIComponent(HOST)}`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) pitFooter = { html: await r.text(), at: Date.now() };
    else pitFooter.at = Date.now() - 3000_000;
  } catch {
    pitFooter.at = Date.now() - 3000_000; // retry in ~10 min
  }
  return pitFooter.html;
}

let ringFooter = { html: '', at: 0 };
/** Site links + the Profullstack webring row (server-rendered so the ring verifier sees it). */
async function siteFooter() {
  if (Date.now() - ringFooter.at < 900_000 && ringFooter.html) return ringFooter.html;
  try {
    const html = await footerHtml({
      site: SITE,
      name: 'dbml.db',
      since: 2026,
      links: [
        { label: 'Docs', href: '/docs' },
        { label: 'MCP', href: '/docs#mcp' },
        { label: 'llms.txt', href: '/llms.txt' },
        { label: 'Source', href: 'https://github.com/profullstack/dbml.db' },
      ],
    });
    ringFooter = { html, at: Date.now() };
  } catch {
    ringFooter = { html: '<footer><p>dbml.db · <a href="/docs">Docs</a> · <a href="/llms.txt">llms.txt</a></p></footer>', at: Date.now() - 600_000 };
  }
  return ringFooter.html;
}

const CSS = `
:root{--bg:#0b0d0a;--fg:#e7ecdf;--mute:#9aa594;--acc:#a6ff1a;--card:#141812;--line:#262d22;--err:#ff6b6b;--warn:#ffc35c;--info:#7cc4ff}
@media (prefers-color-scheme: light){:root{--bg:#fafbf7;--fg:#151a12;--mute:#5d6858;--acc:#3c7a00;--card:#fff;--line:#dfe5d8}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:var(--acc)}code,pre,textarea{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:14px}
header.top,main{max-width:1060px;margin:0 auto;padding:0 16px}
header.top{display:flex;justify-content:space-between;align-items:center;padding-top:18px;padding-bottom:6px;gap:12px;flex-wrap:wrap}
.brand{font-weight:800;font-size:20px;text-decoration:none;color:var(--fg)}.brand span{color:var(--acc)}
nav a{margin-left:16px;text-decoration:none}
h1{font-size:clamp(28px,5vw,44px);line-height:1.1;margin:28px 0 10px}
.lede{color:var(--mute);font-size:18px;max-width:760px}
pre{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;overflow:auto;white-space:pre}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:22px 0}
@media (max-width:760px){.grid{grid-template-columns:1fr}}
textarea{width:100%;min-height:340px;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:12px;resize:vertical}
.out{min-height:340px;max-height:560px;margin:0}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
button,select{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:8px 12px;font:inherit;cursor:pointer}
button.primary{background:var(--acc);color:#0b0d0a;border-color:var(--acc);font-weight:700}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
.card h3{margin:0 0 6px;font-size:16px}.card p{margin:0;color:var(--mute);font-size:14px}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.sev-error{color:var(--err)}.sev-warning{color:var(--warn)}.sev-info{color:var(--info)}
.tablewrap{overflow-x:auto}
.dg{background:var(--card);border:1px solid var(--line);border-radius:12px;margin:18px 0;overflow:hidden}
.dg .bar{margin:0;padding:10px 12px;border-bottom:1px solid var(--line);align-items:center}
.dg .bar h2{margin:0 auto 0 0;font-size:18px}
.dgview{overflow:auto;max-height:640px;padding:8px;--dg-card:var(--bg);--dg-fg:var(--fg);--dg-mute:var(--mute);--dg-head:var(--acc);--dg-line:var(--info);--dg-border:var(--line)}
.dgview svg{display:block;translate:var(--pan-x,0px) var(--pan-y,0px)}.dgview.fit svg{width:100%;height:auto;max-height:620px}
.dgview.space-panning{cursor:grabbing;user-select:none}
.dgmsg{color:var(--mute);padding:12px}
.dba{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:18px 0}
.dba textarea{min-height:90px;font-family:inherit;font-size:16px}
.dba .who{color:var(--mute);margin:6px 0}
#dbaout{white-space:pre-wrap;min-height:0;max-height:none}
.askbig{display:inline-block;margin:14px 0 4px;padding:18px 28px;font-size:24px;font-weight:800;background:var(--acc);color:#0b0d0a;border-radius:14px;text-decoration:none}
`;

export async function layout({ title, description, path = '/' }, body, script = '') {
  const [site, pit] = await Promise.all([siteFooter(), pitWorldFooter()]);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)}</title>
<meta name="description" content="${h(description)}">
<link rel="canonical" href="${h(SITE.replace(/\/$/, '') + path)}">
<meta property="og:title" content="${h(title)}">
<meta property="og:description" content="${h(description)}">
<meta property="og:site_name" content="dbml.db">
<meta name="theme-color" content="#0b0d0a">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='12' fill='%230b0d0a'/%3E%3Cpath d='M14 18h36v8H14zm0 14h16v14H14zm20 0h16v14H34z' fill='%23a6ff1a'/%3E%3C/svg%3E">
<link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebApplication', name: 'dbml.db', url: SITE, applicationCategory: 'DeveloperApplication', description, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, publisher: { '@type': 'Organization', name: 'Profullstack, Inc.', url: 'https://profullstack.com/' } })}</script>
<style>${CSS}</style>
<script type="module" data-webmcp src="https://cdn.jsdelivr.net/npm/@profullstack/webmcp@0.2.1/src/embed.js" data-mcp="/mcp" data-pages='{"home":"/","docs":"/docs"}'></script>
</head>
<body>
<header class="top"><a class="brand" href="/">dbml<span>.db</span></a><nav><a href="/playground/">Playground</a><a href="/databases">Databases</a><a href="/docs">Docs</a><a href="/docs#mcp">MCP</a><a href="https://github.com/profullstack/dbml.db">GitHub</a></nav></header>
<main>${body}</main>
${site}
${pit}
${script}
</body>
</html>`;
}

export const SAMPLE = `Project shop {
  database_type: 'PostgreSQL'
}

Table users {
  id integer [pk, increment]
  email varchar [unique, not null]
  created_at timestamp [default: \`now()\`]
}

Table orders {
  id bigint [pk]
  user_id integer [ref: > users.id]
  total float
  status order_status
  created_at timestamp
}

Table order_items {
  order_id bigint [ref: > orders.id]
  product_id integer
  qty integer [not null, default: 1]
}

Enum order_status {
  pending
  paid
  shipped
}
`;

export const SQL_SAMPLE = `CREATE TABLE customers (
  id serial PRIMARY KEY,
  email varchar(255) NOT NULL UNIQUE,
  created_at timestamp DEFAULT now()
);

CREATE TABLE orders (
  id serial PRIMARY KEY,
  customer_id int NOT NULL REFERENCES customers(id),
  total numeric(10,2) NOT NULL
);
`;

/** Same test as looksLikeDbml in dbml.js, for the browser. */
export const LOOKS_LIKE_DBML_JS = String.raw`/^\s*(\/\/[^\n]*\n\s*)*(Project|Table|Enum|Ref|TableGroup)\b/i.test(t) && !/^\s*(\/\/[^\n]*\n\s*)*create\s/i.test(t)`;

const PLAYGROUND_JS = `<script>
(() => {
  const $ = (s) => document.querySelector(s);
  const out = $('#out');
  const call = async (path, body) => {
    out.textContent = '...';
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      out.textContent = j.sql || (path.endsWith('format') && j.dbml) || (path.endsWith('sql-to-dbml') && j.dbml) || JSON.stringify(j, null, 2);
    } catch (e) { out.textContent = 'request failed: ' + e.message; }
  };
  const src = () => $('#src').value;
  const looksLikeDbml = (t) => ${LOOKS_LIKE_DBML_JS};
  const SQL_SAMPLE = ${JSON.stringify(SQL_SAMPLE)};
  document.querySelectorAll('[data-do]').forEach((b) => b.addEventListener('click', () => {
    const op = b.dataset.do;
    if (op === 'to-sql') return call('/api/v1/dbml-to-sql', { dbml: src(), dialect: $('#dialect').value });
    if (op === 'from-sql') {
      if (looksLikeDbml(src())) {
        out.innerHTML = "That's DBML. Paste SQL (CREATE TABLE ...) to convert it, or use DBML &rarr; SQL. <a href='#' id='loadsql'>Load an SQL example</a>";
        document.getElementById('loadsql').addEventListener('click', (e) => { e.preventDefault(); $('#src').value = SQL_SAMPLE; out.textContent = 'SQL example loaded. Press SQL \u2192 DBML.'; });
        return;
      }
      return call('/api/v1/sql-to-dbml', { sql: src(), dialect: $('#dialect').value });
    }
    call('/api/v1/' + op, { dbml: src() });
  }));

  // ------------------------------------------------------------ diagram --
  const view = $('#dgview'), info = $('#dginfo');
  const diagramPan = (${bindSpacePan.toString()})(view);
  let lastSvg = '', seq = 0, timer = 0;
  const draw = async () => {
    const mine = ++seq;
    if (!looksLikeDbml(src())) { info.textContent = ''; view.innerHTML = '<p class="dgmsg">The diagram draws DBML. For SQL, press SQL &rarr; DBML first.</p>'; return; }
    try {
      const r = await fetch('/api/v1/diagram', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dbml: src() }) });
      const j = await r.json();
      if (mine !== seq) return;
      if (!j.valid) {
        const e = (j.errors || [])[0] || {};
        info.textContent = 'schema has an error, showing the last good diagram';
        if (!lastSvg) view.innerHTML = '<p class="dgmsg"></p>', view.firstChild.textContent = (e.line ? 'Line ' + e.line + ': ' : '') + (e.message || j.error || 'invalid DBML');
        return;
      }
      lastSvg = j.svg; view.innerHTML = j.svg;
      info.textContent = j.tables + ' tables, ' + j.refs + ' relationships';
    } catch (e) { if (mine === seq) info.textContent = 'could not draw: ' + e.message; }
  };
  $('#src').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(draw, 500); });
  const mode = (fit) => { diagramPan.reset(); view.classList.toggle('fit', fit); $('#dgfit').setAttribute('aria-pressed', fit); $('#dgfull').setAttribute('aria-pressed', !fit); };
  $('#dgfit').addEventListener('click', () => mode(true));
  $('#dgfull').addEventListener('click', () => mode(false));
  $('#dgsave').addEventListener('click', () => {
    if (!lastSvg) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lastSvg], { type: 'image/svg+xml' }));
    a.download = 'schema.svg'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  window.dbmlLoad = (t) => { $('#src').value = t; draw(); $('#playground').scrollIntoView({ behavior: 'smooth' }); };
  draw();

  // ------------------------------------------------ DBA agent (paid Ask) --
  const who = $('#dbawho'), dout = $('#dbaout'), askb = $('#dbaask'), signb = $('#dbasignup');
  const money = (c) => '$' + (Math.max(0, c) / 100).toFixed(2);
  const topups = document.querySelectorAll('[data-dbatopup]');
  let acct = null;
  const show = (el, on) => { el.hidden = !on; };
  const render = () => {
    if (!acct) {
      who.textContent = 'You need a personal link to ask: it is your sign-in, no password. Bookmark it.';
      show(signb, true); topups.forEach((b) => show(b, false)); show($('#dbahistory'), false);
      return;
    }
    const low = acct.balance_cents < acct.price_cents;
    who.textContent = 'Signed in as ' + acct.name + '. Balance ' + money(acct.balance_cents) + '. ' + money(acct.price_cents) + ' per answer.' + (low ? ' Add money to ask.' : '');
    show(signb, false); topups.forEach((b) => show(b, low)); show($('#dbahistory'), true);
  };
  const load = async () => {
    try { const r = await fetch('/api/me', { credentials: 'same-origin' }); acct = r.ok ? await r.json() : null; } catch (e) { acct = null; }
    render();
  };
  const say = (t) => { show(dout, true); dout.textContent = t; };
  $('#todba').addEventListener('click', () => { $('#dba').scrollIntoView({ behavior: 'smooth' }); $('#dbaq').focus(); });
  signb.addEventListener('click', async () => {
    signb.disabled = true;
    try {
      const r = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (r.ok) say('Your personal link (bookmark it, it is your sign-in):\\n' + j.link + '\\n\\nAdd money below, then ask.');
      else say(j.error || 'That did not work. Please try again.');
    } catch (e) { say('Could not reach the service.'); }
    signb.disabled = false; load();
  });
  topups.forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const r = await fetch('/api/topup', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ amount: Number(b.dataset.dbatopup) }) });
      const j = await r.json();
      if (r.ok && j.url) { location.href = j.url; return; }
      say(j.error || 'The payment page did not open.');
    } catch (e) { say('The payment page did not open.'); }
    b.disabled = false;
  }));
  askb.addEventListener('click', async () => {
    const question = $('#dbaq').value.trim();
    if (!question) { $('#dbaq').focus(); return; }
    if (!acct) { say('Get a personal link first (button above).'); return; }
    askb.disabled = true;
    const t0 = Date.now();
    const tick = () => say('The DBA agent is working on it (up to 2 minutes). ' + Math.round((Date.now() - t0) / 1000) + ' s');
    tick(); const timer = setInterval(tick, 1000);
    const end = (t) => {
      clearInterval(timer); say(t); askb.disabled = false; load();
      const m = /\\x60\\x60\\x60dbml\\s*\\n([\\s\\S]*?)\\x60\\x60\\x60/i.exec(t || '');
      if (m) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'primary'; b.textContent = 'Use this schema (updates the diagram)';
        b.addEventListener('click', () => window.dbmlLoad(m[1].trim() + '\\n'));
        dout.appendChild(document.createElement('br')); dout.appendChild(b);
      }
    };
    try {
      const r = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ question, schema: src() }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return end(j.error || 'Something went wrong. You were not charged.');
      for (;;) {
        await new Promise((res) => setTimeout(res, 2500));
        let s;
        try { s = await (await fetch('/api/ask/' + j.id, { credentials: 'same-origin' })).json(); } catch (e) { continue; }
        if (s.status === 'working') continue;
        if (s.status === 'answered' && s.change && !s.change.suggested && window.dbmlLoad) {
          window.dbmlLoad(s.change.dbml);
          return end('Done. The schema above now has this change (the diagram is updated):\\n' + s.change.lines.map((l) => '- ' + l).join('\\n'));
        }
        return end(s.status === 'answered' ? s.answer : (s.error || 'No answer this time. You were not charged.') + (s.answer ? '\\n\\n' + s.answer : ''));
      }
    } catch (e) { end('Could not reach the service. You were not charged.'); }
  });
  load();
})();
</script>`;

const priceText = () => {
  const c = Number(process.env.ASK_PRICE_CENTS || 5);
  return c < 100 ? `${c} cents` : `$${(c / 100).toFixed(2)}`;
};
/** "10 free questions a day, then 5 cents per answer" (ASK_FREE_PER_DAY, ASK_PRICE_CENTS). */
export const freeText = () => {
  const n = Math.max(0, Math.trunc(Number(process.env.ASK_FREE_PER_DAY ?? 10)));
  return n ? `${n} free questions a day, then ${priceText()} per answer` : `${priceText()} per answer`;
};

export async function homePage() {
  const body = `
<h1>DBML for AI agents</h1>
<p class="lede"><strong>SQL, document and vector databases.</strong> Model Postgres tables, MongoDB collections and vector indexes (pgvector, Qdrant, Pinecone) in one schema with DBML-X: plain DBML plus <code>Metadata Table t { kind: 'collection' | 'vector' }</code>. <a href="/playground/">Open the editor</a> and pick New, or read the <a href="/api/v1/syntax">cheat sheet</a>.</p>
<p class="lede">Build, validate, review and convert database schemas written in <a href="https://dbml.dbdiagram.io/docs">DBML</a>. One HTTP API, an MCP server at <code>/mcp</code> and a CLI, so an agent can model a schema, get errors with line and column, fix what the review finds, and ship SQL for Postgres, MySQL, SQL Server or Oracle. Free, no account.</p>

<p><a class="askbig" href="/playground/?tab=diagram">Open visual editor</a> <a href="/playground/?library=1">Browse schemas</a> · <a href="/playground/?tab=reference">DBML syntax reference</a> · <a href="#dba">Ask the DBA agent</a></p>
<p class="lede">A DBA as a service: an AI agent that answers database questions in plain words, grounded in an exact check of your schema (the same review engine as the API), so table names, findings and SQL are real. Pay as you go: ${h(priceText())} a question from a prepaid balance, no subscription. Agents can ask it too, over the API and MCP.</p>

<div class="cards">
  <div class="card"><h3>Validate + parse</h3><p>Syntax and semantic errors with line/column, or a JSON model of every table, column, index, ref and enum.</p></div>
  <div class="card"><h3>Review</h3><p>${RULES.length} deterministic checks: missing primary keys, unindexed and nullable foreign keys, type mismatches, naming drift, reserved words and more. Score 0-100.</p></div>
  <div class="card"><h3>Convert</h3><p>DBML to ${SQL_EXPORT_DIALECTS.join(', ')} DDL. SQL (${SQL_IMPORT_DIALECTS.filter((d) => d !== 'json').join(', ')}) back to DBML.</p></div>
  <div class="card"><h3>MCP</h3><p>Streamable HTTP at <code>${h(SITE)}mcp</code>: ${TOOL_NAMES.length} tools, same answers as the API.</p></div>
</div>

<h2 id="playground">Quick DBML demo</h2>
<p><a href="/playground/?tab=diagram">Open Diagram Edit</a> or read the <a href="/playground/?tab=reference">inline syntax reference</a> in the full playground.</p>
<div class="grid">
  <div>
    <textarea id="src" spellcheck="false" aria-label="DBML or SQL input">${h(SAMPLE)}</textarea>
    <div class="bar">
      <button class="primary" data-do="review">Review</button>
      <button data-do="validate">Validate</button>
      <button data-do="summary">Summary</button>
      <button data-do="parse">Parse</button>
      <button data-do="format">Format</button>
      <select id="dialect" aria-label="SQL dialect">${SQL_EXPORT_DIALECTS.map((d) => `<option>${d}</option>`).join('')}</select>
      <button data-do="to-sql">DBML &rarr; SQL</button>
      <button data-do="from-sql">SQL &rarr; DBML</button>
      <button class="primary" type="button" id="todba">Ask the DBA agent</button>
    </div>
  </div>
  <pre id="out" class="out" aria-live="polite">Press Review.</pre>
</div>

<section class="dg" id="diagram">
  <div class="bar">
    <h2>Diagram</h2>
    <span class="dgmsg" id="dginfo" style="padding:0"></span>
    <button type="button" id="dgfit" aria-pressed="true">Fit</button>
    <button type="button" id="dgfull" aria-pressed="false">Full size</button>
    <button type="button" id="dgsave">Download SVG</button>
  </div>
  <div class="dgview fit" id="dgview" aria-live="polite" title="Hold Space and drag with the left mouse button to pan"><p class="dgmsg">Drawing...</p></div>
</section>

<section class="dba" id="dba">
<h2 style="margin-top:0">Ask the DBA agent</h2>
<p>Ask about the schema in the playground above: what is wrong with it, how to index it, how to migrate it, the SQL for your database. <strong>${h(freeText())}</strong>; a failed answer is free.</p>
<p class="who" id="dbawho">Checking your account...</p>
<textarea id="dbaq" aria-label="Your question for the DBA agent" placeholder="e.g. What would you change before this goes to production on PostgreSQL?"></textarea>
<div class="bar">
  <button class="primary" type="button" id="dbaask">Ask</button>
  <button type="button" id="dbasignup" hidden>Get a personal link</button>
  <button type="button" data-dbatopup="5" hidden>Add $5</button>
  <button type="button" data-dbatopup="10" hidden>Add $10</button>
  <a href="/ask" id="dbahistory" hidden>All my questions and answers</a>
</div>
<pre id="dbaout" class="out" aria-live="polite" hidden></pre>
</section>

<h2>Connect an agent</h2>
<pre>{
  "mcpServers": {
    "dbml": { "type": "http", "url": "${h(SITE)}mcp" }
  }
}</pre>
<pre>claude mcp add --transport http dbml ${h(SITE)}mcp</pre>
<pre>curl -s ${h(SITE)}api/v1/review -H 'content-type: application/json' \\
  -d '{"dbml":"Table users { id int [pk]\\n email varchar }"}'</pre>
<p>Full reference: <a href="/docs">docs</a> · <a href="/llms.txt">llms.txt</a> · CLI <code>npm i -g @profullstack/dbml</code></p>
`;
  return layout({ title: 'dbml.db: DBML API + MCP for AI agents', description: 'Validate, parse, review and convert DBML database schemas over an HTTP API, MCP server and CLI. Built for AI agents.' }, body, PLAYGROUND_JS);
}

export async function docsPage() {
  const endpoint = (method, path, req, res) => `<tr><td><code>${method} ${path}</code></td><td>${req}</td><td>${res}</td></tr>`;
  const body = `
<h1>Docs</h1>
<p class="lede">Every surface answers the same way. POST JSON, or send the schema as a raw text body (<code>--data-binary @schema.dbml</code>) with options in the query string. Inputs up to 512 KiB. Version ${h(VERSION)}.</p>

<h2 id="api">HTTP API</h2>
<div class="tablewrap"><table>
<tr><th>Endpoint</th><th>Body</th><th>Answer</th></tr>
${endpoint('POST', '/api/v1/validate', '<code>{dbml}</code>', '<code>{valid, errors[]}</code> (always 200)')}
${endpoint('POST', '/api/v1/parse', '<code>{dbml}</code>', '<code>{valid, errors, model}</code>')}
${endpoint('POST', '/api/v1/summary', '<code>{dbml}</code>', '<code>{valid, summary:{counts, tables, refs, enums, text}}</code>')}
${endpoint('POST', '/api/v1/review', '<code>{dbml, rules?}</code>', '<code>{valid, score, counts, findings[]}</code>')}
${endpoint('POST', '/api/v1/format', '<code>{dbml}</code>', '<code>{ok, dbml}</code>')}
${endpoint('POST', '/api/v1/dbml-to-sql', `<code>{dbml, dialect}</code> ${SQL_EXPORT_DIALECTS.join(' | ')}`, '<code>{ok, dialect, sql}</code>')}
${endpoint('POST', '/api/v1/sql-to-dbml', `<code>{sql, dialect}</code> ${SQL_IMPORT_DIALECTS.join(' | ')}`, '<code>{ok, dialect, dbml}</code>')}
${endpoint('POST', '/api/v1/export', `<code>{dbml, target}</code> ${EXPORT_TARGET_NAMES.join(' | ')}`, '<code>{ok, target, kind, filename, content}</code>')}
${endpoint('POST', '/api/v1/diagram', '<code>{dbml, columns?}</code> all | keys | auto', '<code>{valid, errors, tables, refs, groups, notes, svg}</code>')}
${endpoint('GET', '/api/v1/examples', '', '<code>{sql, document, vector}</code> starter schemas')}
${endpoint('GET', '/api/v1/schema-library', '', '<code>{schemas}</code> catalog metadata, counts and sources')}
${endpoint('GET', '/api/v1/schema-library/:id', '', 'DBML, ER diagram and table structure for a catalog schema')}
${endpoint('POST', '/api/v1/convert', '<code>{from, to, input}</code>, one side <code>dbml</code>', '<code>{ok, sql | dbml}</code>')}
${endpoint('GET', '/api/v1/rules', '', 'review rules')}
${endpoint('GET', '/api/v1/syntax', '', 'DBML cheat sheet (text)')}
</table></div>
<p>An invalid schema answers <code>422</code> with <code>errors: [{message, line, column, end_line, end_column, code}]</code>. A bad request (missing field, unknown dialect) answers <code>400</code>.</p>
<pre>curl -s ${h(SITE)}api/v1/dbml-to-sql?dialect=mysql --data-binary @schema.dbml -H 'content-type: text/plain'</pre>

<h3 id="diagram">Diagrams</h3>
<p>The SVG draws each <code>TableGroup</code> as a frame in its <code>color</code>, sticky notes (<code>Note name { '...' }</code>) as note cards, and table <code>headercolor</code>s. Hover a column for its note, default and enum values; a dot marks columns and tables that have a note. <code>columns: keys</code> shows only primary keys, foreign keys and unique columns, <code>auto</code> does that for tables wider than 12 columns, and relationships to a hidden column attach to the table header.</p>

<h3 id="llm-docs">Schema docs for LLMs</h3>
<p><code>target: markdown</code> turns a schema into one Markdown document an agent can read cold: an overview table, a Mermaid ER graph, every join written as SQL (<code>orders.user_id = users.id</code>), then each table with its columns, keys, defaults, enum values, indexes and what references it. <code>mermaid</code> gives just the <code>erDiagram</code>, <code>graph</code> gives nodes and edges as JSON. Same idea as <a href="https://github.com/verryp/dbmlgraph">dbmlgraph</a>, on the same API as everything else.</p>
<pre>dbml docs schema.dbml > SCHEMA.md</pre>

<h3 id="prisma">Import from Prisma</h3>
<p><code>dialect: prisma</code> reads a <code>schema.prisma</code>: models become tables under their database names (<code>@@map</code>, <code>@map</code>), native types (<code>@db.VarChar(255)</code>) win over Prisma's, <code>@relation(fields, references)</code> becomes a ref with its <code>onDelete</code>, implicit many-to-many becomes <code>&lt;&gt;</code>, <code>@@id</code>/<code>@@unique</code>/<code>@@index</code> become indexes and <code>///</code> comments become notes.</p>
<pre>dbml from-sql prisma/schema.prisma > schema.dbml    # .prisma picks the dialect</pre>

<h2 id="dba">DBA agent (paid)</h2>
<p>A plain-words answer to a database question, written by an AI model that is handed the engine's exact summary, findings and SQL first. ${h(priceText())} per answer from a prepaid balance; failures are free. Get a personal token at <a href="/ask">/ask</a> (the part of the link after <code>/ask/</code>), add money there, then:</p>
<pre>curl -s ${h(SITE)}api/ask -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \\
  -d '{"question":"What would you index?","schema":"Table users { id int [pk] }"}'      # {id}
curl -s ${h(SITE)}api/ask/$ID -H "authorization: Bearer $TOKEN"                        # {status, answer, change}</pre>
<p>Ask for a change ("add a posts table that references users") and <code>change.dbml</code> is the whole schema after it, checked valid, with <code>change.lines</code> saying what changed. A change that cannot be made valid fails, changes nothing and is not charged.</p>
<p>Over MCP: send the same <code>Authorization: Bearer</code> header on the connection and call <code>ask_dba</code> (returns an id within 12 s), then <code>ask_dba_result</code> every 5-10 s until the answer is in (usually 30-90 s).</p>
<pre>claude mcp add --transport http dbml ${h(SITE)}mcp --header "Authorization: Bearer $TOKEN"</pre>

<h2 id="databases">Databases on c0mpute (Postgres + pgvector + PostGIS)</h2>
<p>Sign in with c0mpute at <a href="/databases">/databases</a> and dbml.db manages real Postgres 17 databases (pgvector, PostGIS, pgRouting, H3) that run as copies on several computers on the <a href="https://c0mpute.com">c0mpute</a> network. You pay c0mpute for what each database uses (CPU, memory, disk, traffic, metered by the c0mpute apps meter); dbml.db adds no fee. Your c0mpute connection is a key limited to your databases, stored encrypted, and you can disconnect it any time.</p>
<ul>
<li><b>Deploy a schema:</b> dbml.db reads the live schema, diffs it against your DBML and shows the exact SQL (extensions such as <code>vector</code> and <code>postgis</code>, <code>CREATE TABLE</code>, <code>ALTER</code>, indexes, foreign keys). Steps that delete data are left out unless you allow them. Apply runs the whole plan in one transaction and records it in <code>_dbml_migrations</code>.</li>
<li><b>Pull live to DBML:</b> open a live schema in the editor (diagram and the 18 review rules).</li>
<li><b>Run SQL:</b> read-only by default (the database's read-only role); writes use the owner token only when you ask.</li>
</ul>
<div class="tablewrap"><table>
<tr><th>Endpoint</th><th>Body</th><th>Answer</th></tr>
${endpoint('GET', '/api/v1/databases', '', '<code>{databases:[{name, status, url, replicas, live:{healthy, copies, holders}}]}</code>')}
${endpoint('POST', '/api/v1/databases', '<code>{name, memory_mb?, cpus?, replicas?}</code>', '202 <code>{database}</code> (ready in a few minutes)')}
${endpoint('GET', '/api/v1/databases/:name', '', 'status, copies and regions, Postgres version and size, meter')}
${endpoint('GET', '/api/v1/databases/:name/connection', '', '<code>{sql_url, token, ro_token}</code>')}
${endpoint('GET', '/api/v1/databases/:name/schema', '', '<code>{dbml, review, schema, migrations}</code>')}
${endpoint('POST', '/api/v1/databases/:name/plan', '<code>{dbml, allow_destructive?}</code>', '<code>{plan_id, steps[{sql, kind, destructive}], sql, warnings}</code>')}
${endpoint('POST', '/api/v1/databases/:name/apply', '<code>{dbml, confirm: true, plan_id?, allow_destructive?}</code>', '<code>{applied, steps, ms, remaining}</code>; 409 when the live schema changed since the plan')}
${endpoint('POST', '/api/v1/databases/:name/sql', '<code>{query, params?, write?}</code>', '<code>{rows, count, ms}</code>')}
${endpoint('POST', '/api/v1/databases/:name/destroy', '<code>{confirm: "&lt;name&gt;"}</code>', '202: deleted with all its data')}
</table></div>
<p>Auth: the signed-in browser, or an API token from <a href="/databases">/databases</a> ("Make an API token") as <code>Authorization: Bearer</code>. The same token works for the MCP database tools (<code>list_databases</code>, <code>create_database</code>, <code>database_status</code>, <code>introspect_database</code>, <code>plan_migration</code>, <code>apply_migration</code>, <code>run_sql</code>, <code>destroy_database</code>) and the CLI:</p>
<pre>export DBML_TOKEN=...
dbml db create shop
dbml db status shop
dbml db plan shop schema.dbml          # the SQL, nothing changes
dbml db apply shop schema.dbml --yes   # one transaction
dbml db pull shop > live.dbml
dbml db sql shop "select count(*) from places"</pre>
<p>Limits today: HTTP SQL door only (no <code>postgres://</code> wire protocol yet), 15 s per request, 5 MiB per answer, up to 30 s of writes lost on failover, at most 3 databases per account. MariaDB is next: see the <a href="https://github.com/profullstack/dbml.db/blob/main/docs/roadmap.md">roadmap</a>.</p>

<h2 id="mcp">MCP server</h2>
<p>Streamable HTTP (stateless, JSON responses) at <code>${h(SITE)}mcp</code>. No key, except for the paid <code>ask_dba</code> tools. Tools:</p>
<ul>${TOOL_NAMES.map((t) => `<li><code>${t}</code></li>`).join('')}</ul>
<pre>claude mcp add --transport http dbml ${h(SITE)}mcp</pre>
<p>Over stdio (for clients without HTTP transport): <code>npx -y @profullstack/dbml mcp</code>. It proxies to this server.</p>

<h2 id="cli">CLI</h2>
<pre>npm i -g @profullstack/dbml
dbml validate schema.dbml
dbml review schema.dbml            # exits 1 when there are errors
dbml to-sql schema.dbml --dialect mysql > schema.sql
dbml from-sql dump.sql --dialect postgres > schema.dbml
dbml from-sql schema.prisma > schema.dbml
dbml diagram schema.dbml --columns keys > schema.svg
dbml docs schema.dbml > SCHEMA.md       # Markdown for people and LLMs
dbml export schema.dbml --to mermaid
dbml summary schema.dbml
cat schema.dbml | dbml format -
dbml mcp                           # MCP over stdio</pre>
<p>Set <code>DBML_API</code> to use another server.</p>

<h2 id="rules">Review rules</h2>
<div class="tablewrap"><table><tr><th>Rule</th><th>Severity</th><th>What it means</th></tr>
${RULES.map((r) => `<tr><td><code>${r.id}</code></td><td class="sev-${r.severity}">${r.severity}</td><td>${h(r.description)}</td></tr>`).join('\n')}
</table></div>
<p>Score: 100 minus a weighted penalty (error 15, warning 5, info 1), scaled by schema size. The review is deterministic: no AI model is called.</p>

<h2 id="syntax">DBML cheat sheet</h2>
<pre>${h(SYNTAX)}</pre>

<h2 id="limits">Limits and pricing</h2>
<p>Free: ${h(process.env.RATE_LIMIT_PER_MIN || 60)} requests a minute per caller. Over that, the answer is a <code>429</code>${process.env.COINPAY_X402_KEY ? ', or a <code>402</code> offering a $1 day pass (x402 USDC or CoinPay checkout)' : ''}.</p>

<h2 id="works-with">Works with</h2>
<p>Other DBML tools worth knowing. None of them are ours.</p>
${WORKS_WITH.map((g) => `<h3>${h(g.group)}</h3>${g.blurb ? `<p>${h(g.blurb)}</p>` : ''}<ul>${g.items.map((i) => `<li><a href="${h(i.url)}" rel="noopener">${h(i.name)}</a>: ${h(i.what)}</li>`).join('')}</ul>`).join('\n')}

<h2 id="credits">Credits</h2>
<p>Parsing and SQL conversion use <a href="https://github.com/holistics/dbml">@dbml/core</a> by Holistics (Apache-2.0). DBML is their language; this is an independent service by <a href="https://profullstack.com/">Profullstack, Inc.</a> Source: <a href="https://github.com/profullstack/dbml.db">github.com/profullstack/dbml.db</a>.</p>
`;
  return layout({ title: 'dbml.db docs: API, MCP tools, CLI, review rules', description: 'Reference for the dbml.db HTTP API, MCP tools, CLI and DBML review rules.', path: '/docs' }, body);
}

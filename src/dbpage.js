/**
 * /databases: "My databases" on c0mpute. One page, everything visible:
 * who you are, each database with its state, its connection details, the
 * schema deploy (DBML -> plan -> apply), pull live -> DBML, and a SQL box.
 * The page is a shell; the script talks to /api/v1/databases.
 */
import { layout } from './pages.js';

const CSS = `
<style>
.dbs .db{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:14px 0}
.dbs .db h2{margin:0 0 4px;font-size:20px}
.dbs .st{font-weight:700}.st-ready{color:var(--acc)}.st-failed{color:var(--err)}.st-queued,.st-creating,.st-destroying{color:var(--warn)}
.dbs .muted{color:var(--mute);font-size:14px}
.dbs input[type=text],.dbs input[type=number],.dbs select{background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:8px;font:inherit}
.dbs textarea{min-height:180px}
.dbs .sqlin{min-height:80px}
.dbs details{margin:10px 0}.dbs summary{cursor:pointer;font-weight:700}
.dbs .step-d{color:var(--err)}
.dbs .notice{padding:10px 12px;border-radius:8px;border:1px solid var(--line);margin:10px 0;white-space:pre-wrap}
.dbs .notice.err{border-color:var(--err);color:var(--err)}
.dbs .grid2{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:14px}
.dbs code.sec{word-break:break-all}
.dbs .results{max-height:420px;overflow:auto}
</style>`;

const BODY = `
<div class="dbs">
<h1>My databases</h1>
<p class="lede">Postgres 17 with pgvector and PostGIS, kept as copies on several computers on the c0mpute network. You pay c0mpute for what each database uses (CPU, memory, disk, traffic); dbml.db adds no fee.</p>
<div id="who" class="notice">Checking who you are...</div>
<div id="msg"></div>
<div id="create" hidden>
  <h2>New database</h2>
  <div class="bar">
    <label>Name <input type="text" id="cname" placeholder="shop" maxlength="40" pattern="[a-z][a-z0-9-]*"></label>
    <label>Memory <select id="cmem"><option>256</option><option selected>512</option><option>1024</option><option>2048</option></select> MB</label>
    <label>CPU <select id="ccpu"><option>0.25</option><option selected>0.5</option><option>1</option><option>2</option></select></label>
    <label>Copies <select id="crep"><option>2</option><option selected>3</option></select></label>
    <button class="primary" id="cgo">Create database</button>
  </div>
  <p class="muted">A new database takes a few minutes: the network builds it and starts the copies. This page shows where it is.</p>
</div>
<div id="list"></div>
</div>`;

const SCRIPT = String.raw`<script type="module">
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
async function api(path, init = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(b.error || ('HTTP ' + r.status)); e.status = r.status; e.body = b; throw e; }
  return b;
}
const say = (text, err = false) => { $('#msg').innerHTML = text ? '<div class="notice' + (err ? ' err' : '') + '">' + esc(text) + '</div>' : ''; };
const params = new URLSearchParams(location.search);
if (params.get('signin_error')) say(params.get('signin_error'), true);

const signinLink = '<a class="askbig" href="/auth/c0mpute?next=/databases">Sign in with c0mpute</a>';
let account = null;
const open = new Set(JSON.parse(sessionStorage.getItem('dbml-open') || '[]'));

async function whoami() {
  try { account = await api('/api/me'); } catch { account = null; }
  if (!account) {
    $('#who').innerHTML = 'You are not signed in. ' + signinLink + '<p class="muted">Signing in with c0mpute makes your dbml.db account (or links it, if you are signed in here already). Your databases live on your c0mpute account.</p>';
    return false;
  }
  if (!account.c0mpute) {
    $('#who').innerHTML = 'Signed in as <b>' + esc(account.name) + '</b>, but not connected to c0mpute yet. ' + signinLink;
    return false;
  }
  $('#who').innerHTML = 'Signed in as <b>' + esc(account.name) + '</b>, connected to c0mpute as <b>' + esc(account.c0mpute.name || 'you') + '</b>. <button id="disc">Disconnect c0mpute</button> <button id="tok">Make an API token</button> <a href="/signout?next=/databases">Sign out</a><div id="tokout"></div>';
  $('#tok').onclick = async () => {
    try {
      const t = await api('/api/v1/tokens', { method: 'POST', body: '{}' });
      $('#tokout').innerHTML = '<p>Your API token (shown once; keep it secret):</p><pre>export DBML_TOKEN=' + esc(t.token) + '\nnpx @profullstack/dbml db ls</pre><p class="muted">MCP: ' + esc(location.origin) + '/mcp with the header Authorization: Bearer &lt;token&gt;.</p>';
    } catch (e) { say(e.message, true); }
  };
  $('#disc').onclick = async () => { if (confirm('Disconnect c0mpute from dbml.db? Your databases stay on c0mpute.')) { await api('/api/c0mpute/disconnect', { method: 'POST', body: '{}' }); location.reload(); } };
  $('#create').hidden = false;
  return true;
}

function holdersText(d) {
  const l = d.live;
  if (!l) return d.status === 'ready' ? 'starting up (no copy answering yet)' : '';
  const hs = (l.holders || []).map((h) => esc(h.peer.slice(-8)) + ' ' + esc(h.role) + (h.healthy ? ' (healthy)' : ' (not answering)') + (h.region ? ' in ' + esc(h.region) : '')).join('<br>');
  return (l.healthy ? 'healthy' : 'not healthy') + ', ' + l.copies + ' of ' + d.replicas + ' copies<br>' + hs;
}

function card(d) {
  const ready = d.status === 'ready';
  return '<div class="db" data-name="' + esc(d.name) + '">' +
    '<h2>' + esc(d.name) + ' <span class="st st-' + esc(d.status) + '">' + esc(d.status) + '</span></h2>' +
    (d.progress ? '<div class="muted">' + esc(d.progress) + '</div>' : '') +
    (d.error ? '<div class="notice err">' + esc(d.error) + '</div>' : '') +
    '<div class="grid2"><span>Postgres</span><span>' + d.memory_mb + ' MB memory, ' + d.cpus + ' CPU, ' + d.replicas + ' copies</span>' +
    '<span>Copies</span><span>' + holdersText(d) + '</span>' +
    (d.url ? '<span>SQL endpoint</span><span><code>' + esc(d.url) + 'v1/sql</code></span>' : '') +
    '<span>Cost</span><span class="muted">' + esc(d.meter?.rates || '') + ' (' + esc(d.meter?.note || '') + ')</span></div>' +
    (ready ? '<div class="bar"><button data-act="open">Work on it</button><a href="/playground/#db=' + encodeURIComponent(d.name) + '">Open in editor</a></div><div class="work"></div>' : '') +
    '<details><summary>Delete this database</summary><p>This deletes <b>' + esc(d.name) + '</b> and all its data on every copy. It cannot be undone. Type the name to confirm:</p><div class="bar"><input type="text" class="dconf" placeholder="' + esc(d.name) + '"><button data-act="destroy">Delete for good</button></div></details>' +
    '</div>';
}

async function load() {
  if (!account?.c0mpute) return;
  let list = [];
  try { list = (await api('/api/v1/databases')).databases || []; }
  catch (e) { say(e.message, true); return; }
  $('#list').innerHTML = list.length ? list.map(card).join('') : '<p class="muted">No databases yet. Make one above.</p>';
  for (const d of list) if (open.has(d.name) && d.status === 'ready') work(d.name);
  if (list.some((d) => ['queued', 'creating', 'destroying'].includes(d.status) || (d.status === 'ready' && !d.live?.healthy))) setTimeout(load, 8000);
}

function rowsTable(rows) {
  if (!rows?.length) return '<p class="muted">No rows.</p>';
  const cols = Object.keys(rows[0]);
  const cell = (v) => esc(v === null ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : v);
  return '<div class="results"><table><tr>' + cols.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr>' +
    rows.map((r) => '<tr>' + cols.map((c) => '<td>' + cell(r[c]) + '</td>').join('') + '</tr>').join('') + '</table></div>';
}

async function work(name) {
  const box = document.querySelector('.db[data-name="' + CSS.escape(name) + '"] .work');
  if (!box) return;
  open.add(name); sessionStorage.setItem('dbml-open', JSON.stringify([...open]));
  const saved = localStorage.getItem('dbml-desired:' + name) || '';
  box.innerHTML =
    '<details open><summary>Connection</summary><div class="conn muted">Loading...</div></details>' +
    '<details open><summary>Schema: what is live now</summary><div class="live muted">Loading...</div></details>' +
    '<details open><summary>Deploy a schema (DBML)</summary><p class="muted">Paste or write the schema you want. Plan shows the exact SQL first; nothing changes until you press Apply.</p>' +
    '<textarea class="want" spellcheck="false" placeholder="Table places {\n  id bigint [pk, increment]\n  name text [not null]\n  location geometry(Point,4326)\n  embedding vector(384)\n}">' + esc(saved) + '</textarea>' +
    '<div class="bar"><button class="primary" data-act="plan">Plan</button><label><input type="checkbox" class="destr"> include steps that delete data</label></div><div class="plan"></div></details>' +
    '<details open><summary>Run SQL</summary><textarea class="sqlin" spellcheck="false">select now(), version()</textarea>' +
    '<div class="bar"><button data-act="sql">Run (read only)</button><label><input type="checkbox" class="write"> allow writes (uses the owner token)</label></div><div class="sqlout"></div></details>';
  try {
    const c = (await api('/api/v1/databases/' + name + '/connection')).connection;
    $('.conn', box).innerHTML = '<div class="grid2"><span>Endpoint</span><code class="sec">' + esc(c.sql_url) + '</code>' +
      '<span>Read-only token</span><code class="sec">' + esc(c.ro_token || '(none)') + '</code>' +
      '<span>Owner token</span><span><button data-act="reveal">Show owner token</button> <code class="sec owner" hidden>' + esc(c.token) + '</code></span></div>' +
      '<pre>curl -s ' + esc(c.sql_url) + " \\\n  -H 'authorization: Bearer &lt;read-only token&gt;' -H 'content-type: application/json' \\\n  -d '{\"query\":\"select now()\"}'</pre>";
  } catch (e) { $('.conn', box).textContent = e.message; }
  pull(name, box);
}

async function pull(name, box) {
  try {
    const s = await api('/api/v1/databases/' + name + '/schema');
    const f = s.review;
    box.dataset.live = s.dbml;
    $('.live', box).innerHTML = '<pre>' + esc(s.dbml) + '</pre>' +
      (f ? '<p>Review: score <b>' + esc(f.score) + '</b>/100, ' + (f.findings || []).length + ' findings</p>' + ((f.findings || []).length ? '<table>' + f.findings.map((x) => '<tr><td class="sev-' + esc(x.severity) + '">' + esc(x.severity) + '</td><td>' + esc(x.rule) + '</td><td>' + esc(x.message) + '</td></tr>').join('') + '</table>' : '') : '') +
      '<div class="bar"><button data-act="copylive">Use as the starting schema below</button><a href="/playground/#db=' + encodeURIComponent(name) + '">Open in editor (diagram + review)</a></div>' +
      (s.migrations?.length ? '<p class="muted">Deployed migrations: ' + s.migrations.map((m) => '#' + esc(m.id) + ' ' + esc(String(m.applied_at).slice(0, 19)) + ' (' + esc(m.steps) + ' steps)').join(', ') + '</p>' : '');
  } catch (e) { $('.live', box).textContent = e.message; }
}

async function plan(name, box) {
  const dbml = $('.want', box).value;
  localStorage.setItem('dbml-desired:' + name, dbml);
  const allow = $('.destr', box).checked;
  const out = $('.plan', box);
  out.innerHTML = '<p class="muted">Comparing with the live database...</p>';
  try {
    const p = await api('/api/v1/databases/' + name + '/plan', { method: 'POST', body: JSON.stringify({ dbml, allow_destructive: allow }) });
    const run = (p.steps || []).filter((s) => allow || !s.destructive);
    const skipped = (p.steps || []).filter((s) => s.destructive && !allow);
    out.innerHTML = (run.length ? '<p><b>' + run.length + ' change' + (run.length === 1 ? '' : 's') + '</b>, in one transaction:</p><pre>' + esc(p.sql) + '</pre>' : '<p>Nothing to change: the live database already matches.</p>') +
      (skipped.length ? '<div class="notice err">Not included (they delete data; tick "include steps that delete data" to add them):\n' + skipped.map((s) => s.sql).join('\n') + '</div>' : '') +
      ((p.warnings || []).length ? '<div class="notice">' + p.warnings.map(esc).join('\n') + '</div>' : '') +
      (run.length ? '<div class="bar"><button class="primary" data-act="apply" data-plan="' + esc(p.plan_id) + '">Apply these ' + run.length + ' changes</button></div>' : '');
  } catch (e) { out.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>'; }
}

async function apply(name, box, planId) {
  const allow = $('.destr', box).checked;
  if (allow && !confirm('This plan deletes data. Apply it anyway?')) return;
  const out = $('.plan', box);
  out.insertAdjacentHTML('beforeend', '<p class="muted">Applying...</p>');
  try {
    const r = await api('/api/v1/databases/' + name + '/apply', { method: 'POST', body: JSON.stringify({ dbml: $('.want', box).value, confirm: true, plan_id: planId, allow_destructive: allow }) });
    out.innerHTML = r.applied ? '<div class="notice">Applied ' + r.steps + ' changes in ' + r.ms + ' ms.' + (r.remaining ? ' ' + r.remaining + ' still differ:\n' + esc(r.remaining_sql) : ' The live database now matches.') + '</div>' : '<div class="notice">' + esc(r.message) + '</div>';
    pull(name, box);
  } catch (e) {
    out.innerHTML = '<div class="notice err">' + esc(e.message) + (e.status === 409 ? '\nPress Plan again.' : '') + '</div>';
  }
}

async function runSql(name, box) {
  const write = $('.write', box).checked;
  const out = $('.sqlout', box);
  out.innerHTML = '<p class="muted">Running...</p>';
  try {
    const r = await api('/api/v1/databases/' + name + '/sql', { method: 'POST', body: JSON.stringify({ query: $('.sqlin', box).value, write }) });
    out.innerHTML = '<p class="muted">' + esc(r.command || '') + ' ' + esc(r.count ?? (r.rows || []).length) + ' row(s), ' + esc(r.ms ?? '?') + ' ms, ' + (write ? 'owner token' : 'read-only') + (r.truncated ? ', truncated' : '') + '</p>' + rowsTable(r.rows);
  } catch (e) { out.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>'; }
}

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  const dbEl = b.closest('.db');
  const name = dbEl?.dataset.name;
  const box = dbEl?.querySelector('.work');
  const act = b.dataset.act;
  if (act === 'open') work(name);
  if (act === 'plan') plan(name, box);
  if (act === 'apply') apply(name, box, b.dataset.plan);
  if (act === 'sql') runSql(name, box);
  if (act === 'reveal') { $('.owner', box).hidden = false; b.remove(); }
  if (act === 'copylive') { $('.want', box).value = box.dataset.live || ''; }
  if (act === 'destroy') {
    const typed = $('.dconf', dbEl).value.trim();
    if (typed !== name) { say('Type the database name exactly to delete it.', true); return; }
    try { await api('/api/v1/databases/' + name + '/destroy', { method: 'POST', body: JSON.stringify({ confirm: name }) }); say(name + ' is being deleted.'); load(); }
    catch (e) { say(e.message, true); }
  }
});

$('#cgo').onclick = async () => {
  const name = $('#cname').value.trim().toLowerCase();
  try {
    await api('/api/v1/databases', { method: 'POST', body: JSON.stringify({ name, memory_mb: Number($('#cmem').value), cpus: Number($('#ccpu').value), replicas: Number($('#crep').value) }) });
    say(name + ' is on its way. This page updates by itself.');
    $('#cname').value = '';
    load();
  } catch (e) { say(e.message, true); }
};

if (await whoami()) load();
</script>`;

export async function databasesPage() {
  return layout(
    { title: 'My databases: Postgres + pgvector + PostGIS on c0mpute | dbml.db', description: 'Create Postgres databases on the c0mpute network, deploy DBML schemas as reviewed migrations, pull live schemas back to DBML and run SQL.', path: '/databases' },
    CSS + BODY,
    SCRIPT,
  );
}

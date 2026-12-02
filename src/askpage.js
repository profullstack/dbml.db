/**
 * The Ask page: one screen, big type, high contrast, plain words. Everything
 * the person has asked stays on the page, newest first, rendered on the
 * server, so nothing depends on remembering what happened last time.
 */
import { SITE, freeText } from './pages.js';

const h = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
export const dollars = (cents) => `$${(Math.max(0, cents) / 100).toFixed(2)}`;
const priceWords = (cents) => (cents < 100 ? `${cents} cents` : dollars(cents));

/** Small, safe Markdown: code blocks, bold, inline code, line breaks. Everything else is text. */
export function renderAnswer(text) {
  const out = [];
  const parts = String(text || '').split(/```[a-zA-Z]*\n?/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) out.push(`<pre><code>${h(part.replace(/\n$/, ''))}</code></pre>`);
    else if (part.trim()) {
      const html = h(part.trim())
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/^---$/gm, '<hr>')
        .replace(/^#{1,4} (.+)$/gm, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');
      out.push(`<p>${html}</p>`);
    }
  });
  return out.join('\n');
}

const when = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' }) + ' Pacific';

function card(q) {
  const status = q.status === 'answered'
    ? `<p class="meta">Answered. Cost ${priceWords(q.charged_cents)}.</p>`
    : q.status === 'working'
      ? '<p class="meta working">Still working on this one. Reload the page in a minute.</p>'
      : `<p class="meta failed">${h(q.error || 'This question did not get an answer. You were not charged.')}</p>`;
  return `<article class="qa" id="q-${h(q.id)}">
  <p class="when">${h(when(q.created_at))}</p>
  <h3>You asked:</h3>
  <p class="question">${h(q.question).replace(/\n/g, '<br>')}</p>
  ${q.answer ? `<h3>Answer:</h3><div class="answer">${renderAnswer(q.answer)}</div>` : ''}
  ${status}
</article>`;
}

const CSS = `
:root{--bg:#fff;--fg:#000;--mute:#333;--line:#000;--btn:#0b5d1e;--btnfg:#fff;--warn:#8a0000;--soft:#f2f5ef}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:20px/1.6 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif}
main{max-width:860px;margin:0 auto;padding:16px}
.who{font-size:22px;background:var(--soft);border:3px solid var(--line);border-radius:12px;padding:14px 16px;margin:8px 0 20px}
.who strong{font-size:24px}
h1{font-size:34px;margin:12px 0 8px}h2{font-size:28px;margin:34px 0 10px}h3{font-size:20px;margin:14px 0 4px}
label{display:block;font-weight:700;font-size:22px;margin:18px 0 6px}
.hint{font-size:18px;color:var(--mute);margin:0 0 8px}
textarea{width:100%;font:20px/1.5 system-ui,Arial,sans-serif;color:#000;background:#fff;border:3px solid var(--line);border-radius:10px;padding:12px}
textarea#schema{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:17px;min-height:220px}
textarea#question{min-height:130px}
button{font:inherit;cursor:pointer}
.ask{display:block;width:100%;margin:18px 0 8px;padding:20px;font-size:30px;font-weight:800;background:var(--btn);color:var(--btnfg);border:0;border-radius:14px}
.ask:disabled{opacity:.6;cursor:wait}
.status{font-size:24px;font-weight:700;padding:16px;border-radius:12px;margin:12px 0;display:none}
.status.on{display:block;background:#fff6d6;border:3px solid #7a5a00}
.status.bad{display:block;background:#ffe5e5;border:3px solid var(--warn);color:var(--warn)}
.status.good{display:block;background:#e4f6e4;border:3px solid var(--btn)}
.qa{border:3px solid var(--line);border-radius:12px;padding:12px 16px;margin:16px 0;background:#fff}
.qa .when{font-size:17px;color:var(--mute);margin:0}
.question{font-size:21px;font-weight:600;margin:0}
.answer p{margin:8px 0}
.meta{font-size:18px;color:var(--mute)}.meta.failed{color:var(--warn);font-weight:700}
pre{background:#111;color:#fff;padding:12px;border-radius:8px;overflow-x:auto;font-size:16px;line-height:1.4;white-space:pre}
code{font-family:ui-monospace,Menlo,Consolas,monospace}
.money{display:flex;gap:12px;flex-wrap:wrap}
.money button{flex:1 1 140px;padding:16px;font-size:26px;font-weight:800;background:#fff;color:#000;border:3px solid var(--line);border-radius:12px}
.low{color:var(--warn);font-weight:700}
footer{margin:40px 0 20px;font-size:17px;color:var(--mute)}
a{color:#0040a0}
`;

const JS = `<script>
(() => {
  const token = (location.pathname.match(/^\\/ask\\/([A-Za-z0-9_-]{20,})/) || [])[1] || '';
  const auth = token ? { authorization: 'Bearer ' + token } : {};
  const $ = (id) => document.getElementById(id);
  const status = $('status');
  const say = (cls, text) => { status.className = 'status ' + cls; status.textContent = text; };
  const KEY = 'dbml-ask-cache';
  try { const s = $('schema'); const c = JSON.parse(localStorage.getItem(KEY) || '{}'); if (s && !s.value && c.schema) s.value = c.schema; } catch (e) {}
  const form = $('askform');
  if (form) form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const question = $('question').value.trim();
    const schema = $('schema').value;
    if (!question) { say('bad', 'Please type your question in the first box.'); $('question').focus(); return; }
    try { localStorage.setItem(KEY, JSON.stringify({ schema })); } catch (e) {}
    const btn = $('askbtn'); btn.disabled = true; btn.textContent = 'Working...';
    const t0 = Date.now();
    const tick = () => say('on', 'Working on it, this can take up to 2 minutes. ' + Math.round((Date.now() - t0) / 1000) + ' seconds so far.');
    tick(); const timer = setInterval(tick, 1000);
    const done = (cls, text) => { clearInterval(timer); say(cls, text); btn.disabled = false; btn.textContent = 'Ask'; };
    let id;
    try {
      const r = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ question, schema }), credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return done('bad', j.error || 'Something went wrong. You were not charged. Please try again.');
      id = j.id;
    } catch (e) { return done('bad', 'Could not reach the service. Check the internet connection and press Ask again. You were not charged.'); }
    for (;;) {
      await new Promise((res) => setTimeout(res, 2500));
      let j;
      try { const r = await fetch('/api/ask/' + id, { headers: auth, credentials: 'same-origin' }); j = await r.json(); } catch (e) { continue; }
      if (j.status === 'working') continue;
      if (j.status === 'answered') done('good', 'Done. Your answer is below, at the top of the list.');
      else done('bad', j.error || 'The answer did not come through. You were not charged.');
      setTimeout(() => { location.hash = 'q-' + id; location.reload(); }, 1500);
      return;
    }
  });
  document.querySelectorAll('[data-topup]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    say('on', 'Opening the payment page...');
    try {
      const r = await fetch('/api/topup', { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ amount: Number(b.dataset.topup) }), credentials: 'same-origin' });
      const j = await r.json();
      if (r.ok && j.url) { location.href = j.url; return; }
      say('bad', j.error || 'The payment page did not open. Please try again.');
    } catch (e) { say('bad', 'The payment page did not open. Please try again.'); }
    b.disabled = false;
  }));
})();
</script>`;

export function askPage({ account, questions, priceCents, notice = '', topups = true, freeLeft = 0, freePerDay = 0 }) {
  const low = freeLeft <= 0 && account.balance_cents < priceCents;
  const free = freePerDay
    ? freeLeft > 0
      ? ` <strong>Free questions left today: ${freeLeft} of ${freePerDay}.</strong> After that, each question costs ${priceWords(priceCents)}.`
      : ` You have used your ${freePerDay} free questions for today (they come back at midnight UTC). Each question now costs ${priceWords(priceCents)}.`
    : ` Each question costs ${priceWords(priceCents)}.`;
  const body = `
<div class="who" role="status">You are signed in as <strong>${h(account.name)}</strong>. Balance: <strong>${dollars(account.balance_cents)}</strong>.${free}${low ? ' <span class="low">Your balance is too low to ask. Add money below, or come back tomorrow.</span>' : ''}</div>
${notice ? `<div class="status good" style="display:block">${h(notice)}</div>` : ''}
<h1>Ask the DBA agent</h1>
<form id="askform">
  <label for="question">1. Your question</label>
  <p class="hint">For example: "What is wrong with my schema?" or "Convert this to MySQL."</p>
  <textarea id="question" name="question" required></textarea>
  <label for="schema">2. Your schema (you can leave this as it is)</label>
  <p class="hint">Paste DBML or SQL CREATE TABLE statements. The last schema you used is already filled in.</p>
  <textarea id="schema" name="schema" spellcheck="false">${h(account.last_schema || '')}</textarea>
  <button id="askbtn" class="ask" type="submit"${low ? ' disabled' : ''}>Ask</button>
</form>
<div id="status" class="status" aria-live="polite"></div>

<h2>Your questions and answers (newest first)</h2>
${questions.length ? questions.map(card).join('\n') : '<p>You have not asked anything yet. Your questions and answers will stay here.</p>'}
${topups ? `
<h2>Add money</h2>
<p class="hint">You pay on the CoinPay page, with crypto or PayPal. Your balance goes up when the payment arrives. Nothing renews by itself.</p>
<div class="money"><button type="button" data-topup="5">Add $5</button><button type="button" data-topup="10">Add $10</button><button type="button" data-topup="20">Add $20</button></div>` : ''}
<footer>Keep this page bookmarked: the link is your sign-in and the only way back to your balance and answers. <a href="/">About dbml.db</a></footer>
`;
  return shell(`Ask: ${account.name}`, body, JS);
}

export function askSignedOut() {
  const body = `<h1>Ask the DBA agent</h1>
<p>Ask anything about your database schema in plain words. The AI DBA agent answers from an exact check of your schema, so table names, findings and SQL are real, not guesses.</p>
<p class="who"><strong>${h(freeText())}.</strong> No card, no wallet: just get your link and ask.</p>
<p>You need a personal link: it signs you in by itself, no password. Get one here, then bookmark the page it opens.</p>
<form id="signup">
  <label for="name">Your name (optional)</label>
  <textarea id="name" name="name" style="min-height:0;height:2.4em"></textarea>
  <button id="signupbtn" class="ask" type="submit">Get my personal link</button>
</form>
<div id="status" class="status" aria-live="polite"></div>
<p>Or <a class="ask" href="/signin?next=/ask">sign in with CoinPay</a>: one account on every device. Signing in the first time creates it; your password stays with CoinPay.</p>
<p>Already have a link? Open it again and you are back.</p>
<p><a href="/">About dbml.db</a></p>`;
  const js = `<script>
(() => {
  const f = document.getElementById('signup');
  const st = document.getElementById('status');
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = document.getElementById('signupbtn'); b.disabled = true;
    try {
      const r = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ name: document.getElementById('name').value }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.link) { location.href = j.link; return; }
      if (j.signed_in) { location.href = '/ask'; return; }
      st.className = 'status bad'; st.textContent = j.error || 'That did not work. Please try again.';
    } catch (e) { st.className = 'status bad'; st.textContent = 'Could not reach the service. Please try again.'; }
    b.disabled = false;
  });
})();
</script>`;
  return shell('Ask', body, js);
}

function shell(title, body, js) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>${h(title)} | dbml.db</title>
<link rel="canonical" href="${h(SITE)}ask">
<style>${CSS}</style>
</head><body><main>${body}</main>${js}</body></html>`;
}

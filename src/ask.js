/**
 * Ask: a question about a schema, answered by a model that is handed the
 * deterministic engine's exact results first (summary, every review finding,
 * SQL for the dialect asked about). Where the engine can answer outright
 * (convert this, what is wrong), its output is appended verbatim, so SQL and
 * findings in an answer are exact, not model guesses.
 *
 * Models: @profullstack/ai-providers, c0mpute first, OpenAI/Anthropic
 * alternating as fallback when keys are configured. A paid provider is only
 * offered for a question when what the asker pays covers at least
 * ASK_MIN_MARGIN (default 2) times its worst-case cost (see paidAllowed).
 */
import { createAiProviders } from '@profullstack/ai-providers';
import { fromSql, review, summarize, toSql, validate } from './dbml.js';
import { failQuestion, finishQuestion, freeUsedToday, startQuestion, workingQuestion } from './store.js';

export const PRICE_CENTS = () => Number(process.env.ASK_PRICE_CENTS || 5);
/** Free questions per account per UTC day (also capped per IP, so new signups do not reset it). */
export const FREE_PER_DAY = () => Math.max(0, Math.trunc(Number(process.env.ASK_FREE_PER_DAY ?? 10)));

/** Free questions this account may still ask today, from this IP. */
export function freeLeft(account, ip) {
  const per = FREE_PER_DAY();
  if (!per || !account) return 0;
  const { byAccount, byIp } = freeUsedToday(account.id, ip);
  return Math.max(0, per - Math.max(byAccount, byIp));
}
const MAX_QUESTION = 4000;
const MAX_SCHEMA = 200 * 1024;

const build = () => createAiProviders({
  env: {
    ...process.env,
    C0MPUTE_MODELS: process.env.C0MPUTE_MODELS || 'huihui_ai/qwen3.5-abliterated:4b,qwen3:4b',
    C0MPUTE_TIMEOUT_MS: process.env.C0MPUTE_TIMEOUT_MS || '110000',
  },
});
let ai = null;
let stub = null;
/**
 * The shared router, or a fresh one for a retry: the router parks c0mpute for
 * 30 s after a dropped job, which would fail an immediate retry unseen.
 */
const getAi = (fresh = false) => stub || (fresh ? build() : (ai ??= build()));
/** For tests: swap the model layer. */
export function setAi(x) {
  stub = x;
}

export function checkAskInput(question, schema) {
  const q = String(question ?? '').trim();
  if (!q) return 'Please type a question.';
  if (q.length > MAX_QUESTION) return `The question is too long. Please keep it under ${MAX_QUESTION} characters.`;
  if (schema && String(schema).length > MAX_SCHEMA) return 'The schema is too long (over 200 KB).';
  return null;
}

const DIALECTS = [
  [/\b(mysql|mariadb)\b/i, 'mysql'],
  [/\b(postgres(ql)?|psql|pg)\b/i, 'postgres'],
  [/\b(sql ?server|mssql|t-?sql|azure sql)\b/i, 'mssql'],
  [/\boracle\b/i, 'oracle'],
];
export const dialectIn = (text) => DIALECTS.find(([re]) => re.test(text))?.[1] || null;
const wantsSql = (q) => /\b(convert|translate|turn (it|this) into|ddl|create table|sql (script|code|for)|generate( the)? sql|migration)\b/i.test(q) || !!dialectIn(q);
const wantsReview = (q) => /\b(wrong|problem|issue|review|improve|mistake|fix|check|bad|lint|missing|better|optimi[sz]e|index(es)?)\b/i.test(q);

/** Work out what the pasted schema is: DBML, or SQL we convert to DBML. */
export function readSchema(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { kind: 'none', dbml: null, note: null, errors: [] };
  const v = validate(raw);
  if (v.valid) return { kind: 'dbml', dbml: raw, note: 'DBML', errors: [] };
  if (/\bcreate\s+(table|type)\b/i.test(raw) || /;\s*$/m.test(raw)) {
    for (const d of ['postgres', 'mysql', 'mssql']) {
      const r = fromSql(raw, d);
      if (r.ok && r.dbml && validate(r.dbml).valid) return { kind: 'sql', dbml: r.dbml, note: `SQL (read as ${d})`, dialect: d, errors: [] };
    }
  }
  return { kind: 'invalid', dbml: null, note: 'could not be read', errors: v.errors };
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + '\n... (cut for length)' : s);

/** The engine's results for this question, for the prompt and for the exact part of the answer. */
export function ground(question, schemaText) {
  const schema = readSchema(schemaText);
  const facts = { schema, summary: null, findings: [], sql: null, sqlDialect: null, exact: [] };
  if (!schema.dbml) {
    if (schema.kind === 'invalid') {
      facts.exact.push(`**Your schema could not be read.** The checker says:\n${schema.errors.slice(0, 8).map((e) => `- line ${e.line ?? '?'}, column ${e.column ?? '?'}: ${e.message}`).join('\n')}`);
    }
    return facts;
  }
  facts.summary = summarize(schema.dbml).summary;
  const r = review(schema.dbml);
  facts.findings = r.findings || [];
  facts.score = r.score;
  const dialect = dialectIn(question) || (wantsSql(question) ? schema.dialect || 'postgres' : null);
  if (dialect) {
    const s = toSql(schema.dbml, dialect);
    if (s.ok) {
      facts.sql = s.sql;
      facts.sqlDialect = dialect;
    }
  }
  if (facts.sql && wantsSql(question)) {
    facts.exact.push(`**Exact ${label(facts.sqlDialect)} SQL from the schema checker:**\n\`\`\`sql\n${facts.sql.trim()}\n\`\`\``);
  }
  if (wantsReview(question)) {
    const top = facts.findings.filter((f) => f.severity !== 'info');
    const list = (top.length ? top : facts.findings).slice(0, 25);
    facts.exact.push(list.length
      ? `**What the schema checker found** (score ${facts.score}/100):\n${list.map((f) => `- ${f.severity}: ${f.message}${f.line ? ` (line ${f.line})` : ''}`).join('\n')}`
      : `**The schema checker found no problems** (score ${facts.score}/100).`);
  }
  if (schema.kind === 'sql') {
    facts.exact.push(`**Your SQL as DBML** (${schema.note}):\n\`\`\`\n${clip(schema.dbml.trim(), 6000)}\n\`\`\``);
  }
  return facts;
}

const label = (d) => ({ postgres: 'PostgreSQL', mysql: 'MySQL', mssql: 'SQL Server', oracle: 'Oracle' })[d] || d;

export const SYSTEM = [
  'You are a senior database engineer answering a question from someone who knows SQL databases very well.',
  'Answer in plain, friendly words. Be direct and short: about 200 words unless the question needs more.',
  'You are given facts from an exact schema checker. Trust them over your own guesses.',
  'Use only table and column names that appear in the facts or the schema. Never invent tables or columns.',
  'Quote real table and column names. If the facts do not settle the question, say clearly that you are not sure.',
  'When SQL helps, put it in a ```sql code block. If the person did not name a database, write PostgreSQL SQL and say so.',
  'If the person asks you to change, fix, extend or design the schema, end with the complete revised schema as valid DBML in one ```dbml code block, so it can be loaded and drawn as a diagram.',
  'Tables can be SQL tables, document collections or vector indexes (DBML-X: the summary marks [collection] and [vector Nd metric]); answer for that kind of database (MongoDB modelling, embedding/index choices, payload filters) and keep revised schemas in DBML-X form.',
  'Otherwise do not repeat the whole schema back.',
].join(' ');

export function buildPrompt(question, facts) {
  const parts = [`Question:\n${question.trim()}`];
  if (!facts.schema.dbml) {
    parts.push(facts.schema.kind === 'invalid'
      ? `The person pasted a schema that could not be read. Errors:\n${facts.schema.errors.slice(0, 5).map((e) => `- line ${e.line}: ${e.message}`).join('\n')}`
      : 'No schema was given. Answer from general database knowledge and say so.');
    return parts.join('\n\n');
  }
  parts.push(`Schema summary (exact):\n${clip(facts.summary.text, 1800)}`);
  parts.push(facts.findings.length
    ? `Schema checker findings (exact, rule id in brackets), score ${facts.score}/100:\n${clip(facts.findings.map((f) => `- ${f.severity} [${f.rule}] ${f.message}`).join('\n'), 1800)}`
    : 'Schema checker findings: none.');
  if (facts.sql) parts.push(`Exact ${label(facts.sqlDialect)} SQL for this schema:\n\`\`\`sql\n${clip(facts.sql, 1500)}\n\`\`\``);
  parts.push(`Schema as DBML:\n\`\`\`\n${clip(facts.schema.dbml, 2200)}\n\`\`\``);
  // Qwen3's switch: answer directly, no visible reasoning.
  parts.push('Answer now, directly, without showing your reasoning. /no_think');
  return parts.join('\n\n');
}

/**
 * USD per million tokens, by provider; env overrides. c0mpute bills per job,
 * logged as 0 until priced. Defaults: gpt-5-mini, claude-haiku-5-5 (the
 * router's default fallback models).
 */
export function rates(provider) {
  const env = process.env;
  const d = { c0mpute: [0, 0], openai: [0.25, 2], anthropic: [0.1, 0.5] }[provider] || [0, 0];
  const up = String(provider || '').toUpperCase();
  return [Number(env[`AI_COST_${up}_IN`] ?? d[0]), Number(env[`AI_COST_${up}_OUT`] ?? d[1])];
}

export const MAX_TOKENS = 2500;
const PAID = ['openai', 'anthropic'];

/**
 * Worst-case cost in micro-USD of one call: the prompt counted at 3 chars a
 * token (code tokenizes denser than prose's 4) and every allowed output token.
 */
export function worstCaseMicroUsd(provider, promptChars, maxTokens = MAX_TOKENS) {
  const [rin, rout] = rates(provider);
  return Math.ceil(promptChars / 3) * rin + maxTokens * rout;
}

/**
 * The paid providers this question may use: price paid must be at least
 * ASK_MIN_MARGIN x (paid spend so far on it + this call's worst case).
 * c0mpute is always allowed.
 */
export function paidAllowed({ priceCents, promptChars, spentMicroUsd = 0, maxTokens = MAX_TOKENS }) {
  const margin = Number(process.env.ASK_MIN_MARGIN || 2);
  const paidMicroUsd = priceCents * 10000;
  return PAID.filter((p) => margin * (spentMicroUsd + worstCaseMicroUsd(p, promptChars, maxTokens)) <= paidMicroUsd);
}

/**
 * Drop a model's visible reasoning. Qwen3 can stream its thinking as plain
 * text ending in </think>; keep what follows. Text that is only reasoning
 * (no </think>, opens like a scratchpad) is not an answer.
 */
export function stripThink(t) {
  let s = String(t || '');
  const end = s.lastIndexOf('</think>');
  if (end >= 0) s = s.slice(end + '</think>'.length);
  s = s.replace(/<think>[\s\S]*$/i, '').trim();
  if (end < 0 && /^(okay|ok,|alright|hmm|let me|let's|first,? i|i need to|the user (wants|is asking))/i.test(s)) return '';
  return s;
}

/**
 * One model call, retried while there is time: a peer node can drop a job
 * (its model service exits, or the network is busy), and the router treats
 * that as final for the call. The retry asks for the other live 4B model.
 */
async function answerWithRetry(question, facts, t0, priceCents) {
  const budget = Number(process.env.ASK_BUDGET_MS || 170000);
  const alternates = (process.env.ASK_RETRY_MODELS || 'qwen3:4b,huihui_ai/qwen3.5-abliterated:4b').split(',').map((m) => m.trim()).filter(Boolean);
  const user = buildPrompt(question, facts);
  const promptChars = SYSTEM.length + user.length;
  // Paid spend on this question so far, counted at worst case for calls that failed.
  let spent = 0;
  let last;
  const delay = Number(process.env.ASK_RETRY_DELAY_MS ?? 8000);
  const maxAttempts = Number(process.env.ASK_MAX_ATTEMPTS || 8);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await new Promise((res) => setTimeout(res, delay));
    const left = budget - (Date.now() - t0);
    if (attempt > 0 && left < 45000) break;
    const only = ['c0mpute', ...paidAllowed({ priceCents, promptChars, spentMicroUsd: spent })];
    let used = null;
    try {
      const r = await getAi(attempt > 0).streamText({
        system: SYSTEM,
        user,
        only,
        maxTokens: MAX_TOKENS,
        temperature: 0.2,
        feature: 'ask',
        timeoutMs: Math.max(30000, left),
        ...(attempt > 0 ? { models: { c0mpute: alternates[(attempt - 1) % alternates.length] } } : {}),
      });
      used = r.provider;
      if (stripThink(r.text)) return r;
      last = new Error('no answer text (reasoning only or empty)');
    } catch (e) {
      last = e;
      // A paid provider may have billed before failing: count the worst case.
      for (const a of e?.attempts || []) if (PAID.includes(a.provider)) spent += worstCaseMicroUsd(a.provider, promptChars);
      console.error('ask attempt failed', attempt, String(e?.message || e).slice(0, 200));
    }
    if (used && PAID.includes(used)) spent += worstCaseMicroUsd(used, promptChars);
  }
  throw last || new Error('no answer');
}

/** Run one question to the end. Never throws; records the outcome. */
export async function runAsk(questionId, question, schemaText, priceCents = PRICE_CENTS()) {
  const t0 = Date.now();
  let facts;
  try {
    facts = ground(question, schemaText);
  } catch {
    facts = { schema: { dbml: null, kind: 'none', errors: [] }, exact: [], findings: [] };
  }
  const exact = facts.exact.join('\n\n');
  try {
    const r = await answerWithRetry(question, facts, t0, priceCents);
    const text = stripThink(r.text);
    const [rin, rout] = rates(r.provider);
    const inTok = r.usage?.inputTokens ?? null;
    const outTok = r.usage?.outputTokens ?? null;
    finishQuestion(questionId, {
      answer: exact ? `${text}\n\n---\n\n${exact}` : text,
      provider: r.provider,
      model: r.model,
      inputTokens: inTok,
      outputTokens: outTok,
      costMicroUsd: Math.round((inTok || 0) * rin + (outTok || 0) * rout),
      ms: Date.now() - t0,
      priceCents,
    });
  } catch (e) {
    console.error('ask failed', questionId, String(e?.message || e).slice(0, 300));
    failQuestion(questionId, {
      error: 'Sorry, the answer did not come through this time. You were not charged. Please press Ask again in a minute.',
      answer: exact || null,
      ms: Date.now() - t0,
    });
  }
}

/**
 * Start a question for an account: the checks every surface (page, API, MCP)
 * shares. Returns {id} or {error, status}. The answer runs in the background.
 */
export function startAsk(account, question, schema, { ip = null } = {}) {
  const q = String(question ?? '');
  const s = schema == null ? '' : String(schema);
  const bad = checkAskInput(q, s);
  if (bad) return { error: bad, status: 400 };
  if (workingQuestion(account.id)) return { error: 'Still working on your last question. Please wait for it to finish.', status: 409 };
  // The first FREE_PER_DAY questions each UTC day are free (c0mpute only: a
  // free question never reaches a paid provider); after that, the usual price.
  const free = freeLeft(account, ip) > 0;
  const price = free ? 0 : PRICE_CENTS();
  if (!free && account.balance_cents < price) {
    const per = FREE_PER_DAY();
    return {
      error: per
        ? `You have used your ${per} free questions for today. Add money to ask more now, or come back tomorrow (free questions reset at midnight UTC). You were not charged.`
        : 'Your balance is too low to ask. Please add money first. You were not charged.',
      status: 402,
    };
  }
  const id = startQuestion(account.id, q.trim(), s, { free, ip });
  const done = runAsk(id, q, s, price);
  return { id, done, free };
}

/**
 * Ask: a question about a schema, answered by a model that is handed the
 * deterministic engine's exact results first (summary, every review finding,
 * SQL for the dialect asked about). Where the engine can answer outright
 * (convert this, what is wrong), its output is appended verbatim, so SQL and
 * findings in an answer are exact, not model guesses.
 *
 * Models: @profullstack/ai-providers, c0mpute first, OpenAI/Anthropic
 * alternating as fallback when keys are configured.
 */
import { createAiProviders } from '@profullstack/ai-providers';
import { fromSql, review, summarize, toSql, validate } from './dbml.js';
import { failQuestion, finishQuestion } from './store.js';

export const PRICE_CENTS = () => Number(process.env.ASK_PRICE_CENTS || 5);
const MAX_QUESTION = 4000;
const MAX_SCHEMA = 200 * 1024;

let ai = null;
const getAi = () => (ai ??= createAiProviders({
  env: {
    ...process.env,
    C0MPUTE_MODELS: process.env.C0MPUTE_MODELS || 'huihui_ai/qwen3.5-abliterated:4b,qwen3:4b',
    C0MPUTE_TIMEOUT_MS: process.env.C0MPUTE_TIMEOUT_MS || '110000',
  },
}));
/** For tests: swap the model layer. */
export function setAi(x) {
  ai = x;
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
  'When SQL helps, put it in a ```sql code block. Do not repeat the whole schema back.',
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
  return parts.join('\n\n');
}

/** USD per million tokens, by provider; env overrides. c0mpute bills per job, logged as 0 until priced. */
function rates(provider) {
  const env = process.env;
  const d = { c0mpute: [0, 0], openai: [0.25, 2], anthropic: [1, 5] }[provider] || [0, 0];
  const up = String(provider || '').toUpperCase();
  return [Number(env[`AI_COST_${up}_IN`] ?? d[0]), Number(env[`AI_COST_${up}_OUT`] ?? d[1])];
}

const stripThink = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();

/** Run one question to the end. Never throws; records the outcome. */
export async function runAsk(questionId, question, schemaText) {
  const t0 = Date.now();
  let facts;
  try {
    facts = ground(question, schemaText);
  } catch {
    facts = { schema: { dbml: null, kind: 'none', errors: [] }, exact: [], findings: [] };
  }
  const exact = facts.exact.join('\n\n');
  try {
    const r = await getAi().streamText({
      system: SYSTEM,
      user: buildPrompt(question, facts),
      maxTokens: 900,
      temperature: 0.2,
      feature: 'ask',
      timeoutMs: Number(process.env.ASK_TIMEOUT_MS || 240000),
    });
    const text = stripThink(r.text);
    if (!text) throw new Error('empty answer');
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
      priceCents: PRICE_CENTS(),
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

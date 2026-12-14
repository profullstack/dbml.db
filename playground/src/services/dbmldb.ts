// dbml.db additions: talk to the dbml.db API this playground is served from.
// In dev (vite on :3001) set VITE_DBML_API=https://dbml.db.pit.world.
import { ref } from 'vue';

export const AGENT_NAME = 'c0mpute dbadmin';
/** A question typed in the header box, picked up and sent by the agent tab. */
export const pendingQuestion = ref('');

export const API = (import.meta.env.VITE_DBML_API as string | undefined)?.replace(/\/$/, '') ?? '';
export const SITE = API || window.location.origin;

type Diag = { message?: string; line?: number | null; column?: number | null };
/** The API's {error} or {errors:[{message,line,column}], hint} as one readable message. */
function errorText (body: unknown): string {
  const b = (body || {}) as { error?: string; errors?: Diag[]; hint?: string };
  if (b.error) return b.error;
  const lines = (b.errors || []).slice(0, 5).map((d) => `${d.line ? `Line ${d.line}${d.column ? `:${d.column}` : ''}: ` : ''}${d.message || 'error'}`);
  if ((b.errors || []).length > 5) lines.push(`(${(b.errors || []).length - 5} more)`);
  if (b.hint) lines.push(b.hint);
  return lines.join('\n');
}

async function json<T> (path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(API + path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(body) || `HTTP ${r.status}`);
  return body as T;
}

export interface DiagramResult {
  valid: boolean;
  errors: { message: string; line: number | null }[];
  svg: string | null;
  tables?: number;
  refs?: number;
  groups?: number;
  notes?: number;
}
/** columns: 'all' | 'keys' (PK, FK, unique) | 'auto' (all up to 12, else keys). */
export const diagram = (dbml: string, columns = 'all') => json<DiagramResult>('/api/v1/diagram', {
  method: 'POST',
  body: JSON.stringify({ dbml, columns }),
});

// Import/Export SQL go through the server so the browser never downloads
// @dbml/core's SQL parsers (~15 MB, too slow through the gateway).
export const sqlToDbml = (sql: string, dialect: string) => json<{ ok?: boolean; dbml?: string; error?: string; warnings?: { line: number; message: string }[] }>('/api/v1/sql-to-dbml', {
  method: 'POST',
  body: JSON.stringify({ sql, dialect }),
});
export interface ExportResult {
  ok: boolean; target: string; kind: string; filename: string | null; content: string | null; errors?: { message: string }[]; error?: string;
}
/** Any target: postgres|mysql|mssql|oracle|mongodb|pgvector|qdrant|pinecone|markdown|mermaid|graph (POST /api/v1/export). */
export const exportSchema = (dbml: string, target: string) => json<ExportResult>('/api/v1/export', {
  method: 'POST',
  body: JSON.stringify({ dbml, target }),
});

export interface Example {
  label: string; filename: string; dbml: string;
}
/** Starter schemas for SQL, document and vector databases (GET /api/v1/examples). */
export const getExamples = () => json<Record<string, Example>>('/api/v1/examples');

export interface LibrarySchema {
  id: string;
  name: string;
  description: string;
  topic: string;
  engine: string;
  tags: string[];
  filename: string;
  tableCount: number;
  relationshipCount: number;
  tableNames: string[];
  source?: { name: string; url: string; license: string; licenseUrl: string };
}

export interface LibrarySchemaDetail extends LibrarySchema {
  dbml: string;
  svg: string;
  tables: { name: string; columns: { name: string; type: string; pk: boolean }[] }[];
}

export interface LibraryResults {
  schemas: LibrarySchema[];
  total: number;
  catalogSize: number;
  page: number;
  pageSize: number;
  topics: string[];
  engines: string[];
}

export const getSchemaLibrary = (filters: { q: string; topic: string; engine: string; page: string }, signal?: AbortSignal) =>
  json<LibraryResults>(`/api/v1/schema-library?${new URLSearchParams(filters)}`, { signal });
export const getLibrarySchema = (id: string, signal?: AbortSignal) =>
  json<LibrarySchemaDetail>(`/api/v1/schema-library/${encodeURIComponent(id)}`, { signal });

export interface Account {
  id: string; name: string; coinpay?: boolean; balance_cents: number; price_cents: number; free_left?: number; free_per_day?: number;
}
export const me = async (): Promise<Account | null> => {
  try { return await json<Account>('/api/me'); } catch { return null; }
};
export const signout = () => json<{ ok: boolean }>('/api/signout', { method: 'POST', body: '{}' });
export const signup = () => json<{ link?: string; url?: string }>('/api/signup', {
  method: 'POST',
  body: '{}',
});
export const topup = (amount: number) => json<{ url?: string; checkout_url?: string }>('/api/topup', {
  method: 'POST',
  body: JSON.stringify({ amount }),
});

/** A schema change the dbadmin made: the whole file after it (checked valid) and what changed, in plain words. */
export interface AskChange {
  dbml: string; lines: string[]; mode: 'patch' | 'replace'; repaired?: boolean; suggested?: boolean;
}
export interface Question {
  id: string; status: 'working' | 'answered' | 'failed'; answer: string | null; error: string | null; change?: AskChange | null;
}
export const ask = (question: string, schema: string) => json<{ id: string }>('/api/ask', {
  method: 'POST',
  body: JSON.stringify({ question, schema }),
});
export const question = (id: string) => json<Question>(`/api/ask/${encodeURIComponent(id)}`);

export interface Tool {
  name: string; description?: string;
}
export async function mcpTools (): Promise<Tool[]> {
  const r = await fetch(API + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'accept': 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const text = await r.text();
  // Streamable HTTP may answer as SSE ("data: {...}") or plain JSON.
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const msg = JSON.parse(line ? line.slice(5) : text);
  return msg.result?.tools ?? [];
}

// ---- c0mpute databases (Postgres 17 + pgvector + PostGIS on the c0mpute network) ----
export interface LiveDb {
  name: string;
  status: string;
  url: string | null;
  replicas: number;
  progress?: string | null;
  error?: string | null;
  live?: { healthy: boolean; copies: number; holders: { peer: string; role: string; healthy: boolean; region: string | null }[] } | null;
}
export interface PlanStep {
  kind: string; sql: string; reason?: string; destructive: boolean; skipped?: boolean;
}
export interface Plan {
  plan_id: string; steps: PlanStep[]; sql: string; warnings?: string[]; extensions?: string[];
}
export interface Me extends Account {
  c0mpute?: { connected: boolean; name: string | null } | null;
}
export const me2 = async (): Promise<Me | null> => {
  try { return await json<Me>('/api/me'); } catch { return null; }
};
export const listDatabases = () => json<{ databases: LiveDb[] }>('/api/v1/databases');
export const pullSchema = (name: string) => json<{ dbml: string; review?: { score: number; findings: unknown[] } | null }>(`/api/v1/databases/${encodeURIComponent(name)}/schema`);
export const planDeploy = (name: string, dbml: string, allowDestructive: boolean) => json<Plan>(`/api/v1/databases/${encodeURIComponent(name)}/plan`, {
  method: 'POST',
  body: JSON.stringify({ dbml, allow_destructive: allowDestructive }),
});
export const applyDeploy = (name: string, dbml: string, planId: string, allowDestructive: boolean) => json<{ applied: boolean; steps?: number; ms?: number; remaining?: number; message?: string }>(`/api/v1/databases/${encodeURIComponent(name)}/apply`, {
  method: 'POST',
  body: JSON.stringify({ dbml, confirm: true, plan_id: planId, allow_destructive: allowDestructive }),
});
export const runSql = (name: string, query: string, write: boolean) => json<{ rows: Record<string, unknown>[]; count?: number; ms?: number; command?: string; truncated?: boolean }>(`/api/v1/databases/${encodeURIComponent(name)}/sql`, {
  method: 'POST',
  body: JSON.stringify({ query, write }),
});

// dbml.db addition: the c0mpute dbadmin does the change, it does not only talk about it.
//
// One ask ends in one of three visible states: the file was changed (and, when a
// database is attached, the change was built there), the change is waiting for
// one OK (a plan the person has to see first), or it failed and says so.
//
// The state lives here, not in the tab component: tabs unmount when another tab
// is opened, and an answer that arrives then must still be applied and shown.
import { reactive, type Ref } from 'vue';
import type * as monaco from 'monaco-editor';
import { useProjectStore } from '@/stores/projectStore';
import {
  applyDeploy, ask, diagram, listDatabases, me2, planDeploy, pullSchema, question,
  type AskChange, type LiveDb, type Me, type Plan, type PlanStep,
} from '@/services/dbmldb';

export type DbState = 'idle' | 'checking' | 'applying' | 'built' | 'uptodate' | 'needs_ok' | 'error';

interface LastChange {
  at: number; question: string; file: string; lines: string[]; database: string | null;
}
const LAST_KEY = 'dbml.db:dbadmin:last';

/** The gateway in front of the site answers 502/503 now and then (more right after a deploy): try a few times. */
async function retry<T> (fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= tries) throw e;
      await new Promise((res) => setTimeout(res, 1500 * i));
    }
  }
}
function loadLast (): LastChange | null {
  try { return JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch { return null; }
}

export const dba = reactive({
  account: null as Me | null,
  checked: false,
  // The database changes are built in ('' = the editor only).
  database: '',
  databases: [] as LiveDb[],
  build: true,

  busy: false,
  elapsed: 0,
  question: '',
  file: '',
  error: '',
  why: '',
  answer: null as string | null,

  change: null as AskChange | null,
  // The file as it was when the question was sent, and whether the change is in the editor.
  before: '',
  applied: false,
  undone: false,
  // The person edited the file while the dbadmin worked: never overwrite that silently.
  stale: false,
  svg: '',

  db: {
    state: 'idle' as DbState,
    name: '',
    message: '',
    sql: '',
    steps: 0,
    ms: 0,
    plan: null as Plan | null,
    plannedFor: '',
    skipped: [] as PlanStep[],
  },

  last: loadLast(),
  // Set when the attached database's schema could not be opened: said on screen.
  attachNote: '',
});

let editorRef: Ref<monaco.editor.IStandaloneCodeEditor | null> | undefined;
/** The editor, so a change goes through it and Ctrl/Cmd+Z undoes it. */
export function useEditor (ref: Ref<monaco.editor.IStandaloneCodeEditor | null> | undefined) {
  editorRef = ref;
}

const hashDb = () => /(?:^|[#&])db=([a-z0-9-]+)/.exec(window.location.hash)?.[1] || '';
const livePath = (name: string) => `/live/${name}.dbml`;

let started: Promise<void> | null = null;
/**
 * Who is signed in and which database is attached. /playground/#db=<name>
 * attaches that database and opens its live schema, so what is asked for is
 * built on what the database really has.
 */
export function initDbadmin (): Promise<void> {
  started ??= (async () => {
    await refreshAccount();
    if (!dba.account?.c0mpute) return;
    try {
      dba.databases = (await retry(listDatabases)).databases;
    } catch (e) {
      if (hashDb()) dba.attachNote = `Could not list your databases just now (${(e as Error).message}), so database ${hashDb()} is not attached. Reload the page to try again.`;
      return;
    }
    const want = hashDb();
    if (want && dba.databases.some((d) => d.name === want)) await attach(want, true);
  })();
  return started;
}

export async function refreshAccount () {
  dba.account = await me2();
  dba.checked = true;
}

/** Attach a database; with `open`, show its live schema (an existing /live file is kept as it is). */
export async function attach (name: string, open = false) {
  dba.database = name;
  dba.attachNote = '';
  if (!name || !open) return;
  const project = useProjectStore();
  const path = livePath(name);
  if (project.files[path] !== undefined) {
    project.setCurrentFile(path);
    return;
  }
  try {
    const r = await retry(() => pullSchema(name));
    // Always open what the database really has, even when it is empty: the file on
    // screen must match the database, or the first change could not be built at once
    // (and an unrelated sample schema would look like the database's).
    if (r.dbml != null) project.addFile(path, r.dbml);
  } catch (e) {
    dba.attachNote = `Could not read database ${name} just now (${(e as Error).message}), so the file open is NOT its schema. Reload the page to try again.`;
  }
}

function resetResult () {
  dba.error = '';
  dba.why = '';
  dba.answer = null;
  dba.change = null;
  dba.applied = false;
  dba.undone = false;
  dba.stale = false;
  dba.svg = '';
  Object.assign(dba.db, {
    state: 'idle', name: '', message: '', sql: '', steps: 0, ms: 0, plan: null, plannedFor: '', skipped: [],
  });
}

const nonDestructive = (p: Plan | null) => (p?.steps || []).filter((s) => !s.destructive && !s.skipped);
const destructive = (p: Plan | null) => (p?.steps || []).filter((s) => s.destructive);

/** Ask the dbadmin. A change request ends with the file changed (and the database, when attached). */
export async function send (text: string) {
  const q = text.trim();
  if (dba.busy || !q) return;
  const project = useProjectStore();
  resetResult();
  dba.busy = true;
  dba.elapsed = 0;
  dba.question = q;
  // #db=<name> opens the database's schema as the page loads: wait for that, or a
  // question asked at once would change whatever file happened to be open first.
  await initDbadmin().catch(() => {});
  dba.file = project.currentFile;
  dba.before = project.currentContent;
  const file = dba.file;
  const before = dba.before;
  const database = dba.build && dba.account?.c0mpute ? dba.database : '';
  // Was the file already different from the database before this change? Asked now, while the model works.
  const prePlan: Promise<Plan | null> = database && before.trim() ? planDeploy(database, before, false).catch(() => null) : Promise.resolve(null);
  const t0 = Date.now();
  const tick = setInterval(() => { dba.elapsed = Math.round((Date.now() - t0) / 1000); }, 1000);
  try {
    const { id } = await ask(q, before);
    for (;;) {
      await new Promise((res) => setTimeout(res, 2500));
      let s;
      try { s = await question(id); } catch { continue; }
      if (s.status === 'working') continue;
      if (s.status !== 'answered') {
        dba.error = s.error || 'No answer this time. You were not charged.';
        dba.why = s.answer || '';
        break;
      }
      dba.answer = s.answer;
      dba.change = s.change || null;
      if (s.change && !s.change.suggested) {
        if ((project.files[file] ?? '') !== before) dba.stale = true;
        else {
          writeFile(file, s.change.dbml);
          dba.applied = true;
          remember(q, file, s.change.lines, database || null);
          draw(s.change.dbml);
          if (database) await buildInDatabase(database, s.change.dbml, await prePlan, before);
        }
      }
      break;
    }
  } catch (e) {
    dba.error = (e as Error).message;
  } finally {
    clearInterval(tick);
    dba.busy = false;
    refreshAccount();
  }
}

function remember (q: string, file: string, lines: string[], database: string | null) {
  dba.last = {
    at: Date.now(), question: q, file, lines, database,
  };
  try { localStorage.setItem(LAST_KEY, JSON.stringify(dba.last)); } catch { /* private mode */ }
}

async function draw (dbml: string) {
  try {
    const r = await diagram(dbml);
    dba.svg = r.valid ? (r.svg || '') : '';
  } catch { dba.svg = ''; }
}

/** Put `text` in a file: through the editor when it shows that file (undoable), else in the store. */
function writeFile (path: string, text: string) {
  const project = useProjectStore();
  const editor = editorRef?.value;
  const model = editor?.getModel();
  if (editor && model && project.currentFile === path) {
    editor.pushUndoStop();
    editor.executeEdits('dbml.db-dbadmin', [{ range: model.getFullModelRange(), text }]);
    editor.pushUndoStop();
  } else if (project.files[path] !== undefined) {
    project.files[path] = text;
  } else {
    project.addFile(path, text);
  }
}

/** Apply a change that was held back: a suggestion, or one that arrived after the person edited the file. */
export async function applyHeld () {
  const c = dba.change;
  if (!c || dba.applied) return;
  const project = useProjectStore();
  const file = dba.file || project.currentFile;
  const before = project.files[file] ?? '';
  dba.before = before;
  writeFile(file, c.dbml);
  dba.applied = true;
  dba.stale = false;
  dba.undone = false;
  remember(dba.question, file, c.lines, dba.database || null);
  draw(c.dbml);
  const database = dba.build && dba.account?.c0mpute ? dba.database : '';
  if (database) {
    const pre = before.trim() ? await planDeploy(database, before, false).catch(() => null) : null;
    await buildInDatabase(database, c.dbml, pre, before);
  }
}

/** Put the file back as it was before the change (the database is not touched: say so). */
export function undo () {
  if (!dba.applied || !dba.change) return;
  const project = useProjectStore();
  if ((project.files[dba.file] ?? '') !== dba.change.dbml) return;
  writeFile(dba.file, dba.before);
  dba.applied = false;
  dba.undone = true;
}
export const canUndo = () => {
  const project = useProjectStore();
  return dba.applied && !!dba.change && (project.files[dba.file] ?? '') === dba.change.dbml;
};

/**
 * Build the changed file in the attached database. Steps that add are run at
 * once when the file matched the database before this change, so exactly what
 * was asked for is what gets built. Otherwise the plan waits for one OK.
 * Steps that delete data never run without a separate, explicit OK.
 */
async function buildInDatabase (name: string, dbml: string, pre: Plan | null, before: string) {
  const db = dba.db;
  db.name = name;
  db.state = 'checking';
  db.message = '';
  try {
    const plan = await planDeploy(name, dbml, false);
    const run = nonDestructive(plan);
    db.plan = plan;
    db.plannedFor = dbml;
    db.sql = run.map((s) => s.sql).join('\n');
    db.steps = run.length;
    db.skipped = destructive(plan);
    if (!run.length) {
      db.state = 'uptodate';
      db.message = db.skipped.length
        ? `Nothing to add in ${name}. ${db.skipped.length} step${db.skipped.length === 1 ? '' : 's'} would delete data and did not run.`
        : `Database ${name} already matches the file.`;
      return;
    }
    // In step before: the file had nothing to add to the database (or there was no file yet).
    const inStep = !before.trim() ? false : !!pre && nonDestructive(pre).length === 0;
    if (!inStep) {
      db.state = 'needs_ok';
      db.message = pre
        ? `The file already differed from database ${name} before this change, so nothing was built yet. Building it runs all ${run.length} steps below.`
        : `I could not compare the file with database ${name} before this change, so nothing was built yet. Building it runs the ${run.length} steps below.`;
      return;
    }
    await runPlan(false);
  } catch (e) {
    db.state = 'error';
    db.message = `The file was changed, but database ${name} was not: ${(e as Error).message}`;
  }
}

/** Run the plan on screen. `withDeletes` also runs the steps that delete data (asked for separately). */
export async function runPlan (withDeletes: boolean) {
  const db = dba.db;
  if (!db.plan || !db.name) return;
  const project = useProjectStore();
  if ((project.files[dba.file] ?? '') !== db.plannedFor) {
    db.state = 'error';
    db.message = `The file changed since this plan was made, so nothing was run in ${db.name}. Use the Live DB tab to plan it again.`;
    return;
  }
  db.state = 'applying';
  try {
    let plan = db.plan;
    if (withDeletes) {
      plan = await planDeploy(db.name, db.plannedFor, true);
      db.sql = (plan.steps || []).map((s) => s.sql).join('\n');
    }
    const r = await applyDeploy(db.name, db.plannedFor, plan.plan_id, withDeletes);
    if (!r.applied) {
      db.state = 'uptodate';
      db.message = r.message || `Database ${db.name} already matches the file.`;
      return;
    }
    db.steps = r.steps ?? db.steps;
    db.ms = r.ms ?? 0;
    db.state = 'built';
    if (withDeletes) db.skipped = [];
    db.message = `Built in database ${db.name}: ${db.steps} step${db.steps === 1 ? '' : 's'} ran in ${db.ms} ms, in one transaction.`
      + (r.remaining ? ` ${r.remaining} step${r.remaining === 1 ? '' : 's'} still differ: see the Live DB tab.` : db.skipped.length ? '' : ` ${db.name} matches the file.`);
    if (dba.last) remember(dba.last.question, dba.last.file, dba.last.lines, db.name);
  } catch (e) {
    db.state = 'error';
    db.message = `Database ${db.name} was not changed: ${(e as Error).message}`;
  }
}

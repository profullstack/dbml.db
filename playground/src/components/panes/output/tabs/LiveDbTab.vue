<!-- dbml.db addition: the open file against a live c0mpute database (Postgres + pgvector + PostGIS).
     Pull live -> editor, plan the deploy (SQL shown first), apply in one transaction, run SQL. -->
<template>
  <div class="h-full overflow-auto p-3 text-sm text-gray-800 flex flex-col gap-3">
    <p class="text-gray-600">
      Deploy <strong>{{ project.currentFile }}</strong> to a live Postgres database on the c0mpute network, or pull a live schema into the editor.
      <a
        :href="`${SITE}/databases`"
        target="_blank"
        class="text-blue-700 underline"
      >My databases</a>
    </p>

    <div
      v-if="!checked"
      class="text-xs text-gray-600"
    >
      Checking your account...
    </div>
    <div
      v-else-if="!account || !account.c0mpute"
      class="flex flex-col gap-2 text-xs text-gray-700"
    >
      <span v-if="account">Signed in as <strong>{{ account.name }}</strong>, not connected to c0mpute yet.</span>
      <a
        :href="`${SITE}/auth/c0mpute?next=${encodeURIComponent('/playground/')}`"
        class="self-start px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 no-underline"
      >Sign in with c0mpute</a>
    </div>

    <template v-else>
      <div class="flex flex-wrap gap-2 items-center text-xs">
        <label for="livedb-pick">Database</label>
        <select
          id="livedb-pick"
          v-model="selected"
          class="border border-gray-300 rounded px-2 py-1"
          @change="picked"
        >
          <option
            v-for="d in dbs"
            :key="d.name"
            :value="d.name"
          >
            {{ d.name }} ({{ d.status }}{{ d.live ? `, ${d.live.copies}/${d.replicas} copies${d.live.healthy ? '' : ', down'}` : '' }})
          </option>
        </select>
        <button
          class="px-2 py-1 rounded border border-gray-300 cursor-pointer hover:bg-gray-50"
          @click="loadDbs"
        >
          Refresh
        </button>
        <span
          v-if="!dbs.length"
          class="text-gray-600"
        >No databases yet: make one on <a
          :href="`${SITE}/databases`"
          target="_blank"
          class="underline"
        >My databases</a>.</span>
      </div>

      <div
        v-if="selected"
        class="flex flex-wrap gap-2"
      >
        <button
          class="px-3 py-1.5 rounded border border-gray-300 text-xs font-semibold cursor-pointer hover:bg-gray-50 disabled:opacity-50"
          :disabled="busy"
          @click="pull"
        >
          Pull live schema into a new file
        </button>
        <button
          class="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer hover:bg-blue-700 disabled:opacity-50"
          :disabled="busy"
          @click="plan"
        >
          Plan deploy of {{ project.currentFile }}
        </button>
        <label class="text-xs flex items-center gap-1"><input
          v-model="destructive"
          type="checkbox"
        > include steps that delete data</label>
      </div>

      <p
        v-if="note"
        class="text-xs whitespace-pre-wrap"
        :class="noteErr ? 'text-red-700' : 'text-gray-700'"
      >
        {{ note }}
      </p>

      <div
        v-if="planned"
        class="flex flex-col gap-2"
      >
        <p class="text-xs">
          <strong>{{ runSteps.length }}</strong> change{{ runSteps.length === 1 ? '' : 's' }} for <strong>{{ selected }}</strong>, in one transaction:
        </p>
        <pre class="bg-gray-50 border border-gray-200 rounded p-2 text-xs overflow-auto max-h-80">{{ runSteps.length ? planned.sql : '-- nothing to change: the live database matches' }}</pre>
        <p
          v-if="skipped.length"
          class="text-xs text-red-700 whitespace-pre-wrap"
        >
          Left out (they delete data):
          {{ skipped.map((s) => s.sql).join('\n') }}
        </p>
        <p
          v-for="w in planned.warnings || []"
          :key="w"
          class="text-xs text-amber-700"
        >
          {{ w }}
        </p>
        <button
          v-if="runSteps.length"
          class="self-start px-3 py-1.5 rounded bg-green-700 text-white text-xs font-semibold cursor-pointer hover:bg-green-800 disabled:opacity-50"
          :disabled="busy"
          @click="apply"
        >
          Apply these {{ runSteps.length }} changes
        </button>
      </div>

      <div
        v-if="selected"
        class="flex flex-col gap-2 border-t border-gray-200 pt-3"
      >
        <label
          class="text-xs font-semibold"
          for="livedb-sql"
        >Run SQL on {{ selected }}</label>
        <textarea
          id="livedb-sql"
          v-model="query"
          rows="3"
          class="w-full border border-gray-300 rounded p-2 text-xs font-mono"
          @keydown.meta.enter="run"
          @keydown.ctrl.enter="run"
        />
        <div class="flex gap-2 items-center text-xs">
          <button
            class="px-3 py-1.5 rounded border border-gray-300 font-semibold cursor-pointer hover:bg-gray-50 disabled:opacity-50"
            :disabled="busy"
            @click="run"
          >
            Run {{ write ? '(can write)' : '(read only)' }}
          </button>
          <label class="flex items-center gap-1"><input
            v-model="write"
            type="checkbox"
          > allow writes</label>
          <span
            v-if="result"
            class="text-gray-600"
          >{{ result.count ?? result.rows.length }} row(s), {{ result.ms ?? '?' }} ms{{ result.truncated ? ', truncated' : '' }}</span>
        </div>
        <div
          v-if="result && result.rows.length"
          class="overflow-auto max-h-80"
        >
          <table class="text-xs border-collapse">
            <thead>
              <tr>
                <th
                  v-for="c in cols"
                  :key="c"
                  class="border-b border-gray-300 px-2 py-1 text-left"
                >
                  {{ c }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(r, i) in result.rows"
                :key="i"
              >
                <td
                  v-for="c in cols"
                  :key="c"
                  class="border-b border-gray-100 px-2 py-1 align-top"
                >
                  {{ cell(r[c]) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { dba } from '@/services/dbadmin';
import { useProjectStore } from '@/stores/projectStore';
import {
  SITE, applyDeploy, listDatabases, me2, planDeploy, pullSchema, runSql, type LiveDb, type Me, type Plan,
} from '@/services/dbmldb';

const project = useProjectStore();
const account = ref<Me | null>(null);
const checked = ref(false);
const dbs = ref<LiveDb[]>([]);
const selected = ref('');
const busy = ref(false);
const note = ref('');
const noteErr = ref(false);
const destructive = ref(false);
const planned = ref<Plan | null>(null);
const plannedFor = ref('');
const query = ref('select now(), version()');
const write = ref(false);
const result = ref<{ rows: Record<string, unknown>[]; count?: number; ms?: number; truncated?: boolean } | null>(null);

const runSteps = computed(() => (planned.value?.steps || []).filter((s) => destructive.value || !s.destructive));
const skipped = computed(() => (planned.value?.steps || []).filter((s) => s.destructive && !destructive.value));
const cols = computed(() => Object.keys(result.value?.rows[0] || {}));
const cell = (v: unknown) => (v === null ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const say = (text: string, err = false) => { note.value = text; noteErr.value = err; };

async function loadDbs () {
  try {
    dbs.value = (await listDatabases()).databases;
    const fromHash = /(?:^|[#&])db=([a-z0-9-]+)/.exec(window.location.hash)?.[1];
    // The database the dbadmin tab is attached to wins, so both tabs talk about the same one.
    if (dba.database && dbs.value.some((d) => d.name === dba.database)) selected.value = dba.database;
    else if (fromHash && dbs.value.some((d) => d.name === fromHash)) selected.value = fromHash;
    else if (!selected.value && dbs.value.length) selected.value = (dbs.value.find((d) => d.status === 'ready') || dbs.value[0]).name;
  } catch (e) { say((e as Error).message, true); }
}

async function pull () {
  busy.value = true;
  say('Reading the live schema...');
  try {
    const r = await pullSchema(selected.value);
    let path = `/live/${selected.value}.dbml`;
    // Never overwrite a file the person is editing: number it.
    for (let i = 2; project.files[path] !== undefined; i++) path = `/live/${selected.value}-${i}.dbml`;
    project.addFile(path, r.dbml);
    say(`Opened ${path}${r.review ? ` (review score ${r.review.score}/100, ${r.review.findings.length} findings: see the Diagram and Problems panes)` : ''}.`);
  } catch (e) { say((e as Error).message, true); } finally { busy.value = false; }
}

async function plan () {
  busy.value = true;
  planned.value = null;
  say('Comparing with the live database...');
  try {
    planned.value = await planDeploy(selected.value, project.currentContent, destructive.value);
    plannedFor.value = project.currentContent;
    say('');
  } catch (e) { say((e as Error).message, true); } finally { busy.value = false; }
}

async function apply () {
  if (!planned.value) return;
  if (project.currentContent !== plannedFor.value) { say('The file changed since this plan. Press Plan again.', true); return; }
  if (destructive.value && !window.confirm('This plan deletes data. Apply it anyway?')) return;
  busy.value = true;
  say('Applying...');
  try {
    const r = await applyDeploy(selected.value, plannedFor.value, planned.value.plan_id, destructive.value);
    planned.value = null;
    say(r.applied ? `Applied ${r.steps} changes in ${r.ms} ms.${r.remaining ? ` ${r.remaining} still differ: plan again.` : ' The live database matches the file.'}` : (r.message || 'Nothing applied.'));
  } catch (e) { say((e as Error).message, true); } finally { busy.value = false; }
}

async function run () {
  busy.value = true;
  try {
    result.value = await runSql(selected.value, query.value, write.value);
    say('');
  } catch (e) { result.value = null; say((e as Error).message, true); } finally { busy.value = false; }
}

// Picking a database here by hand attaches the dbadmin to it too (never the automatic first pick).
function picked () { if (selected.value) dba.database = selected.value; }

onMounted(async () => {
  account.value = await me2();
  checked.value = true;
  if (account.value?.c0mpute) await loadDbs();
});
</script>

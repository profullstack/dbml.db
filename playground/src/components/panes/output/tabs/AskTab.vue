<!-- dbml.db addition: the c0mpute dbadmin. Ask for a schema change and it is made:
     the file in the editor is changed (checked valid first), the diagram is redrawn,
     and with a database attached the change is built there. State lives in
     services/dbadmin.ts so it survives switching tabs. -->
<template>
  <div class="h-full overflow-auto p-3 text-sm text-gray-800 flex flex-col gap-3">
    <p class="text-gray-600">
      Tell the <strong>{{ AGENT_NAME }}</strong> agent (AI on c0mpute.com) what to change in <strong>{{ project.currentFile }}</strong> and it makes the change:
      the file is updated, checked and drawn{{ dba.database ? `, and built in database ${dba.database}` : '' }}. Or ask it a question about the schema.
    </p>

    <div
      class="text-xs text-gray-600"
      aria-live="polite"
    >
      <template v-if="dba.account">
        Signed in as <strong>{{ dba.account.name || 'you' }}</strong>. Balance {{ money(dba.account.balance_cents) }};
        each answer after the free ones costs {{ money(dba.account.price_cents) }}. A failed answer is free.
        <a
          :href="`${SITE}/ask`"
          target="_blank"
          class="text-blue-700 underline"
        >All my questions and answers</a>
      </template>
      <template v-else-if="dba.checked">
        Sign in to ask: with CoinPay (works on any device), or get a personal link (no account, the link is your sign-in).
      </template>
      <template v-else>
        Checking your account...
      </template>
    </div>

    <div
      v-if="dba.checked && !dba.account"
      class="flex gap-2"
    >
      <a
        :href="`${SITE}/signin?next=${encodeURIComponent('/playground/')}`"
        class="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 no-underline"
      >
        Sign in with CoinPay
      </a>
      <button
        class="px-3 py-1.5 rounded border border-gray-300 text-gray-700 text-xs font-semibold cursor-pointer hover:bg-gray-50"
        @click="getLink"
      >
        Get a personal link
      </button>
    </div>

    <template v-if="dba.account">
      <!-- Where the change goes: always the file; the database too when one is attached. -->
      <div
        v-if="dba.account.c0mpute && dba.databases.length"
        class="text-xs border border-gray-200 rounded p-2 bg-gray-50 flex flex-wrap gap-2 items-center"
      >
        <label for="dba-db">Build changes in database</label>
        <select
          id="dba-db"
          v-model="dba.database"
          class="border border-gray-300 rounded px-2 py-1"
          :disabled="dba.busy"
        >
          <option value="">
            none (change the file only)
          </option>
          <option
            v-for="d in dba.databases"
            :key="d.name"
            :value="d.name"
          >
            {{ d.name }}
          </option>
        </select>
        <span
          v-if="dba.database"
          class="text-gray-600"
        >Each change you ask for is run in <strong>{{ dba.database }}</strong> as soon as it is made. Steps that delete data always ask first.</span>
      </div>

      <p
        v-if="dba.attachNote"
        class="text-xs border border-red-300 bg-red-50 text-red-800 rounded p-2 m-0"
        role="alert"
      >
        {{ dba.attachNote }}
      </p>

      <textarea
        v-model="q"
        rows="3"
        class="w-full border border-gray-300 rounded p-2 text-sm"
        placeholder="e.g. Add a posts table that references users"
        aria-label="What should the dbadmin change, or what do you want to know?"
        @keydown.meta.enter="go"
        @keydown.ctrl.enter="go"
      />
      <div class="flex flex-wrap gap-2 items-center">
        <button
          class="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer hover:bg-blue-700 disabled:opacity-50"
          :disabled="dba.busy || !q.trim()"
          @click="go"
        >
          {{ dba.busy ? `Working... ${dba.elapsed}s` : 'Ask' }}
        </button>
        <button
          v-for="a in [5, 10]"
          :key="a"
          class="px-2 py-1.5 rounded border border-gray-300 text-xs cursor-pointer hover:bg-gray-50"
          @click="addMoney(a)"
        >
          Add ${{ a }}
        </button>
      </div>
    </template>

    <p
      v-if="note"
      class="text-xs text-gray-700 whitespace-pre-wrap"
    >
      {{ note }}
    </p>

    <p
      v-if="dba.busy"
      class="text-xs text-gray-700"
      aria-live="polite"
    >
      Working on: "{{ dba.question }}". This usually takes 15 to 60 seconds. You can keep this tab open or look at another one; the change is applied when it arrives.
    </p>

    <!-- Failed: say so plainly. Nothing was changed. -->
    <div
      v-if="dba.error"
      class="border border-red-300 bg-red-50 rounded p-3 text-red-800"
      role="alert"
    >
      <p class="font-semibold m-0">
        Not done. {{ dba.error }}
      </p>
      <p
        v-if="dba.question"
        class="text-xs mt-1 mb-0"
      >
        You asked: "{{ dba.question }}"
      </p>
      <!-- eslint-disable-next-line vue/no-v-html -- sanitized markdown -->
      <div
        v-if="dba.why"
        class="text-xs mt-2 ask-answer"
        v-html="md(dba.why)"
      />
    </div>

    <!-- A change: what happened to the file. -->
    <div
      v-if="dba.change"
      class="border rounded p-3 flex flex-col gap-2"
      :class="dba.applied ? 'border-green-300 bg-green-50' : 'border-amber-300 bg-amber-50'"
      aria-live="polite"
    >
      <p class="font-semibold m-0">
        <template v-if="dba.applied">
          Done. {{ dba.file }} was changed.
        </template>
        <template v-else-if="dba.undone">
          Undone. {{ dba.file }} is back as it was before.
        </template>
        <template v-else-if="dba.stale">
          Not applied yet: you edited {{ dba.file }} while the dbadmin was working.
        </template>
        <template v-else>
          The dbadmin suggests a change to {{ dba.file }} (not applied).
        </template>
      </p>
      <p class="text-xs m-0 text-gray-700">
        You asked: "{{ dba.question }}"
      </p>
      <ul class="m-0 pl-5 list-disc">
        <li
          v-for="l in dba.change.lines"
          :key="l"
        >
          {{ l }}
        </li>
      </ul>
      <p
        v-if="dba.change.repaired"
        class="text-xs m-0 text-gray-600"
      >
        The checker corrected small syntax slips in the agent's DBML before applying it.
      </p>
      <div class="flex flex-wrap gap-2 items-center">
        <button
          v-if="!dba.applied"
          class="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer hover:bg-blue-700"
          @click="applyHeld"
        >
          {{ dba.stale ? `Apply the change anyway (replaces your edits to ${dba.file})` : dba.undone ? 'Apply it again' : `Apply this change to ${dba.file}` }}
        </button>
        <button
          v-if="canUndo()"
          class="px-3 py-1.5 rounded border border-gray-400 text-gray-800 text-xs font-semibold cursor-pointer hover:bg-white"
          @click="undo"
        >
          Undo this change in the file
        </button>
        <span
          v-if="dba.applied"
          class="text-xs text-gray-600"
        >The Diagram tab shows the new schema.</span>
      </div>

      <!-- The database. -->
      <div
        v-if="dba.db.state !== 'idle'"
        class="border-t border-gray-300 pt-2 flex flex-col gap-2"
        :class="dba.db.state === 'error' ? 'text-red-800' : ''"
      >
        <p class="font-semibold m-0">
          <template v-if="dba.db.state === 'checking'">
            Comparing with database {{ dba.db.name }}...
          </template>
          <template v-else-if="dba.db.state === 'applying'">
            Building in database {{ dba.db.name }}...
          </template>
          <template v-else>
            {{ dba.db.message }}
          </template>
        </p>
        <pre
          v-if="dba.db.sql && ['built', 'needs_ok', 'applying'].includes(dba.db.state)"
          class="bg-white border border-gray-200 rounded p-2 text-xs overflow-auto max-h-60 m-0"
        >{{ dba.db.sql }}</pre>
        <button
          v-if="dba.db.state === 'needs_ok'"
          class="self-start px-3 py-1.5 rounded bg-green-700 text-white text-xs font-semibold cursor-pointer hover:bg-green-800"
          @click="runPlan(false)"
        >
          Build these {{ dba.db.steps }} step{{ dba.db.steps === 1 ? '' : 's' }} in {{ dba.db.name }}
        </button>
        <template v-if="dba.db.skipped.length && ['built', 'uptodate', 'needs_ok'].includes(dba.db.state)">
          <p class="text-xs m-0 text-red-800">
            Not run, because they delete data in {{ dba.db.name }}:
          </p>
          <pre class="bg-white border border-red-200 rounded p-2 text-xs overflow-auto max-h-40 m-0">{{ dba.db.skipped.map((s) => s.sql).join('\n') }}</pre>
          <button
            class="self-start px-3 py-1.5 rounded border border-red-400 text-red-800 text-xs font-semibold cursor-pointer hover:bg-white"
            @click="runDeletes"
          >
            Run these too (deletes data in {{ dba.db.name }})
          </button>
        </template>
        <p
          v-if="dba.undone && dba.db.state === 'built'"
          class="text-xs m-0"
        >
          Undo changed the file only. Database {{ dba.db.name }} still has the change; plan the file again in the Live DB tab to take it out.
        </p>
      </div>

      <!-- eslint-disable-next-line vue/no-v-html -- server-escaped SVG from our own renderer -->
      <div
        v-if="dba.svg && dba.applied"
        class="dg fit border border-gray-200 rounded bg-white p-2 overflow-auto"
        v-html="dba.svg"
      />
    </div>

    <!-- A plain answer (a question, not a change). -->
    <div
      v-if="dba.answer && (!dba.change || dba.change.suggested)"
      class="border border-gray-200 rounded bg-white"
    >
      <!-- eslint-disable-next-line vue/no-v-html -- sanitized markdown -->
      <div
        class="prose prose-sm max-w-none p-3 ask-answer"
        v-html="md(dba.answer)"
      />
    </div>
    <details
      v-else-if="dba.answer"
      class="text-xs text-gray-600"
    >
      <summary class="cursor-pointer">
        The agent's full answer and the whole schema after the change
      </summary>
      <!-- eslint-disable-next-line vue/no-v-html -- sanitized markdown -->
      <div
        class="prose prose-sm max-w-none p-2 ask-answer"
        v-html="md(dba.answer)"
      />
    </details>

    <!-- Nothing on screen from this visit: say what the last change was. -->
    <p
      v-if="dba.last && !dba.change && !dba.busy && !dba.error"
      class="text-xs text-gray-600 border-t border-gray-200 pt-2"
    >
      Last change ({{ when(dba.last.at) }}), to {{ dba.last.file }}{{ dba.last.database ? ` and database ${dba.last.database}` : '' }}: you asked "{{ dba.last.question }}".
      {{ dba.last.lines.join(' ') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import {
  ref, onMounted, inject, watch, type Ref,
} from 'vue';
import type * as monaco from 'monaco-editor';
import { useProjectStore } from '@/stores/projectStore';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  SITE, AGENT_NAME, pendingQuestion, signup, topup,
} from '@/services/dbmldb';
import {
  dba, applyHeld, canUndo, initDbadmin, refreshAccount, runPlan, send, undo, useEditor,
} from '@/services/dbadmin';

const project = useProjectStore();
useEditor(inject<Ref<monaco.editor.IStandaloneCodeEditor | null>>('dbmlEditorRef'));

const q = ref('');
const note = ref('');

const money = (c: number) => '$' + (Math.max(0, c) / 100).toFixed(2);
const when = (ms: number) => new Date(ms).toLocaleString();
const md = (text: string) => DOMPurify.sanitize(marked.parse(text || '') as string, {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  ALLOWED_ATTR: ['href', 'title'],
});

function go () {
  const text = q.value.trim();
  if (!text || dba.busy) return;
  note.value = '';
  q.value = '';
  send(text);
}

// A question from the header box: send it once signed in.
async function takePending () {
  if (!pendingQuestion.value) return;
  q.value = pendingQuestion.value;
  pendingQuestion.value = '';
  await initDbadmin();
  if (dba.account) go();
}
onMounted(async () => { await initDbadmin(); takePending(); });
watch(pendingQuestion, takePending);

function runDeletes () {
  if (window.confirm(`This deletes data in database ${dba.db.name}. It cannot be undone. Run it?`)) runPlan(true);
}

async function getLink () {
  try {
    const r = await signup();
    note.value = `Your personal link (bookmark it, it is your sign-in):\n${r.link}`;
  } catch (e) {
    note.value = (e as Error).message;
  }
  await refreshAccount();
}

async function addMoney (amount: number) {
  try {
    const r = await topup(amount);
    if (r.url) window.location.href = r.url;
  } catch (e) {
    note.value = (e as Error).message;
  }
}
</script>

<style scoped>
.ask-answer :deep(pre) { background: var(--color-gray-50); padding: 8px; border-radius: 4px; overflow: auto; font-size: 12px; }
.ask-answer :deep(code) { font-size: 12px; }
.ask-answer :deep(p) { margin: 0 0 8px; }
.dg {
  --dg-card: var(--pf-color-surface); --dg-fg: var(--pf-color-ink); --dg-mute: var(--pf-color-ink-muted);
  --dg-head: var(--pf-color-primary); --dg-head-fg: var(--pf-color-on-primary); --dg-line: var(--pf-color-info);
  --dg-border: var(--pf-color-border); --dg-zebra: var(--color-gray-50);
  --dg-head-collection: color-mix(in oklab, var(--pf-color-accent) 75%, #fff); --dg-head-fg-collection: #1f1405;
  --dg-head-vector: color-mix(in oklab, var(--pf-color-info) 40%, #fff); --dg-head-fg-vector: #0b1a2a;
}
.dg :deep(svg) { display: block; }
.dg.fit :deep(svg) { width: 100%; height: auto; }
</style>

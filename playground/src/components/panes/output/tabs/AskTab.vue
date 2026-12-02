<!-- dbml.db addition: ask the DBA agent about the file open in the editor. -->
<template>
  <div class="h-full overflow-auto p-3 text-sm text-gray-800 flex flex-col gap-3">
    <p class="text-gray-600">
      Ask the <strong>{{ AGENT_NAME }}</strong> agent (AI on c0mpute.com) about <strong>{{ project.currentFile }}</strong>: what is wrong with it, how to index it,
      how to migrate it, the SQL for your database. Answers are grounded in an exact check of the schema.
      Ask it to change the schema and you can apply the result to the editor in one click.
    </p>

    <div
      class="text-xs text-gray-600"
      aria-live="polite"
    >
      <template v-if="account">
        Signed in as <strong>{{ account.name || 'you' }}</strong>. Balance {{ money(account.balance_cents) }};
        each answer after the free ones costs {{ money(account.price_cents) }}. A failed answer is free.
        <a
          :href="`${SITE}/ask`"
          target="_blank"
          class="text-blue-700 underline"
        >All my questions and answers</a>
      </template>
      <template v-else-if="checked">
        Sign in to ask: with CoinPay (works on any device), or get a personal link (no account, the link is your sign-in).
      </template>
      <template v-else>
        Checking your account...
      </template>
    </div>

    <div
      v-if="checked && !account"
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

    <template v-if="account">
      <textarea
        v-model="q"
        rows="3"
        class="w-full border border-gray-300 rounded p-2 text-sm"
        placeholder="e.g. Add soft deletes to orders and give me the revised schema"
        aria-label="Your question for the DBA agent"
        @keydown.meta.enter="send"
        @keydown.ctrl.enter="send"
      />
      <div class="flex flex-wrap gap-2 items-center">
        <button
          class="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer hover:bg-blue-700 disabled:opacity-50"
          :disabled="busy || !q.trim()"
          @click="send"
        >
          {{ busy ? `Working... ${elapsed}s` : 'Ask' }}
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

    <div
      v-if="answer"
      class="border border-gray-200 rounded bg-white"
    >
      <div
        class="prose prose-sm max-w-none p-3 ask-answer"
        v-html="answerHtml"
      />
      <div
        v-if="proposed"
        class="border-t border-gray-200 p-2 flex gap-2 items-center bg-blue-50"
      >
        <button
          class="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer hover:bg-blue-700"
          @click="apply"
        >
          Apply this schema to {{ project.currentFile }}
        </button>
        <span
          v-if="applied"
          class="text-xs text-gray-600"
        >Applied. Undo with Ctrl/Cmd+Z in the editor.</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  ref, computed, onMounted, inject, watch, type Ref,
} from 'vue';
import type * as monaco from 'monaco-editor';
import { useProjectStore } from '@/stores/projectStore';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  SITE, AGENT_NAME, pendingQuestion, me, signup, topup, ask, question, dbmlBlock, type Account,
} from '@/services/dbmldb';

const project = useProjectStore();
const editorRef = inject<Ref<monaco.editor.IStandaloneCodeEditor | null>>('dbmlEditorRef');

const account = ref<Account | null>(null);
const checked = ref(false);
const q = ref('');
const busy = ref(false);
const elapsed = ref(0);
const note = ref('');
const answer = ref<string | null>(null);
const applied = ref(false);

const money = (c: number) => '$' + (Math.max(0, c) / 100).toFixed(2);
const proposed = computed(() => dbmlBlock(answer.value));
const answerHtml = computed(() => DOMPurify.sanitize(marked.parse(answer.value || '') as string, {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  ALLOWED_ATTR: ['href', 'title'],
}));

async function refresh () {
  account.value = await me();
  checked.value = true;
}

// A question from the header box: put it in the textarea, and send it once signed in.
async function takePending () {
  if (!pendingQuestion.value) return;
  q.value = pendingQuestion.value;
  pendingQuestion.value = '';
  if (!checked.value) await refresh();
  if (account.value) send();
}
onMounted(async () => { await refresh(); takePending(); });
watch(pendingQuestion, takePending);

async function getLink () {
  try {
    const r = await signup();
    note.value = `Your personal link (bookmark it, it is your sign-in):\n${r.link}`;
  } catch (e) {
    note.value = (e as Error).message;
  }
  await refresh();
}

async function addMoney (amount: number) {
  try {
    const r = await topup(amount);
    if (r.url) window.location.href = r.url;
  } catch (e) {
    note.value = (e as Error).message;
  }
}

async function send () {
  if (busy.value || !q.value.trim()) return;
  busy.value = true;
  applied.value = false;
  answer.value = null;
  note.value = '';
  const t0 = Date.now();
  const tick = setInterval(() => { elapsed.value = Math.round((Date.now() - t0) / 1000); }, 1000);
  try {
    const { id } = await ask(q.value, project.currentContent);
    for (;;) {
      await new Promise((res) => setTimeout(res, 2500));
      let s;
      try { s = await question(id); } catch { continue; }
      if (s.status === 'working') continue;
      if (s.status === 'answered') answer.value = s.answer;
      else note.value = (s.error || 'No answer this time. You were not charged.') + (s.answer ? `\n\n${s.answer}` : '');
      break;
    }
  } catch (e) {
    note.value = (e as Error).message;
  } finally {
    clearInterval(tick);
    busy.value = false;
    refresh();
  }
}

function apply () {
  const text = proposed.value;
  if (!text) return;
  const editor = editorRef?.value;
  const model = editor?.getModel();
  if (editor && model) {
    // Through the editor so Ctrl/Cmd+Z undoes it.
    editor.pushUndoStop();
    editor.executeEdits('dbml.db-ask', [{
      range: model.getFullModelRange(),
      text,
    }]);
    editor.pushUndoStop();
  } else {
    project.currentContent = text;
  }
  applied.value = true;
}
</script>

<style scoped>
.ask-answer :deep(pre) { background: var(--color-gray-50); padding: 8px; border-radius: 4px; overflow: auto; font-size: 12px; }
.ask-answer :deep(code) { font-size: 12px; }
.ask-answer :deep(p) { margin: 0 0 8px; }
</style>

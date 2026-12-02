<!-- dbml.db addition: connect an AI agent (Claude, Cursor, any MCP client) to the same engine. -->
<template>
  <div class="h-full overflow-auto p-3 text-sm text-gray-800 flex flex-col gap-3">
    <p class="text-gray-600">
      Everything in this playground is also an MCP server, so an AI agent can write, check, review, draw and
      convert schemas with the same engine, and ask the DBA agent (paid, with your personal token).
    </p>

    <section>
      <h3 class="font-semibold text-xs uppercase text-gray-500 mb-1">
        Claude Code
      </h3>
      <Copyable :text="`claude mcp add --transport http dbml ${SITE}/mcp`" />
    </section>

    <section>
      <h3 class="font-semibold text-xs uppercase text-gray-500 mb-1">
        Any MCP client (mcp.json)
      </h3>
      <Copyable :text="config" />
      <p class="text-xs text-gray-500 mt-1">
        For ask_dba add <code>"headers": {"Authorization": "Bearer &lt;token&gt;"}</code>; the token is the part of your
        personal link after <code>/ask/</code>. Local stdio: <code>npx -y @profullstack/dbml mcp</code>.
      </p>
    </section>

    <section>
      <h3 class="font-semibold text-xs uppercase text-gray-500 mb-1">
        Tools ({{ tools.length || '...' }})
      </h3>
      <p
        v-if="err"
        class="text-xs text-red-600"
      >
        {{ err }}
      </p>
      <ul class="divide-y divide-gray-100 border border-gray-200 rounded bg-white">
        <li
          v-for="t in tools"
          :key="t.name"
          class="px-3 py-2"
        >
          <code class="text-blue-700 font-semibold">{{ t.name }}</code>
          <p class="text-xs text-gray-600 mt-0.5">
            {{ t.description }}
          </p>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import {
  ref, onMounted, defineComponent, h,
} from 'vue';
import { SITE, mcpTools, type Tool } from '@/services/dbmldb';

const config = JSON.stringify({ mcpServers: { dbml: { type: 'http', url: `${SITE}/mcp` } } }, null, 2);
const tools = ref<Tool[]>([]);
const err = ref('');

onMounted(async () => {
  try { tools.value = await mcpTools(); } catch (e) { err.value = `Could not list tools: ${(e as Error).message}`; }
});

const Copyable = defineComponent({
  props: { text: { type: String, required: true } },
  setup (props) {
    const done = ref(false);
    const copy = async () => {
      await navigator.clipboard.writeText(props.text);
      done.value = true;
      setTimeout(() => { done.value = false; }, 1500);
    };
    return () => h('div', { class: 'relative' }, [
      h('pre', { class: 'bg-gray-50 border border-gray-200 rounded p-2 pr-16 text-xs overflow-auto whitespace-pre' }, props.text),
      h('button', {
        class: 'absolute top-1 right-1 px-2 py-0.5 text-xs border border-gray-300 rounded bg-white cursor-pointer hover:bg-gray-50',
        onClick: copy,
      }, done.value ? 'Copied' : 'Copy'),
    ]);
  },
});
</script>

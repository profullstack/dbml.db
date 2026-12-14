<!-- dbml.db addition: ER diagram of the file open in the editor (POST /api/v1/diagram). -->
<template>
  <div class="h-full flex flex-col">
    <div class="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-gray-200 text-xs text-gray-600">
      <span
        class="flex-1"
        aria-live="polite"
      >{{ editing ? 'Click a table, column, or relationship to edit. Drag between column dots to connect.' : info }}</span>
      <button
        class="px-2 py-1 rounded border cursor-pointer whitespace-nowrap font-semibold"
        :class="editing ? 'border-gray-300 hover:bg-gray-50' : 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'"
        :aria-pressed="editing"
        @click="editing = !editing"
      >
        {{ editing ? 'Done editing' : 'Edit diagram' }}
      </button>
      <label
        v-if="!editing"
        class="inline-flex items-center gap-1"
        title="Which columns each table shows. Keys: primary keys, foreign keys and unique columns. Auto: all columns up to 12, keys beyond that."
      >
        Columns
        <select
          v-model="columns"
          class="px-1 py-1 rounded border border-gray-300 bg-transparent cursor-pointer"
        >
          <option value="all">All</option>
          <option value="auto">Auto</option>
          <option value="keys">Keys</option>
        </select>
      </label>
      <button
        v-if="!editing"
        class="px-2 py-1 rounded border border-gray-300 cursor-pointer hover:bg-gray-50"
        :class="fit ? 'bg-gray-100' : ''"
        @click="toggleFit"
      >
        {{ fit ? 'Full size' : 'Fit' }}
      </button>
      <button
        v-if="!editing"
        class="px-2 py-1 rounded border border-gray-300 cursor-pointer hover:bg-gray-50 disabled:opacity-50"
        :disabled="!svg"
        @click="save"
      >
        Download SVG
      </button>
    </div>
    <DiagramEditor v-if="editing" />
    <div
      v-else
      ref="preview"
      class="flex-1 overflow-auto p-3 dg"
      :class="fit ? 'fit' : ''"
      title="Hold Space and drag with the left mouse button to pan"
    >
      <!-- eslint-disable-next-line vue/no-v-html -- server-escaped SVG from our own renderer -->
      <div
        v-if="svg"
        v-html="svg"
      />
      <p
        v-else
        class="text-sm text-gray-500"
      >
        {{ message }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  defineAsyncComponent, ref, watch, onBeforeUnmount,
} from 'vue';
import { debounce } from 'lodash-es';
import { useProjectStore } from '@/stores/projectStore';
import { diagram } from '@/services/dbmldb';
import { bindSpacePan } from '@/services/space-pan.js';

const project = useProjectStore();
const DiagramEditor = defineAsyncComponent(() => import('./diagram/DiagramEditor.vue'));
const editing = ref(false);
const svg = ref('');
const info = ref('');
const message = ref('Drawing...');
const fit = ref(true);
const preview = ref<HTMLElement>();
let pan: ReturnType<typeof bindSpacePan> | undefined;
watch(preview, (canvas, _, onCleanup) => {
  if (!canvas) return;
  const binding = bindSpacePan(canvas);
  pan = binding;
  onCleanup(() => { binding.dispose(); pan = undefined; });
}, { flush: 'post' });
let seq = 0;
const COLUMN_KEY = 'dbmldb.diagramColumns';
const columns = ref(localStorage.getItem(COLUMN_KEY) || 'all');
watch(columns, (v) => { localStorage.setItem(COLUMN_KEY, v); draw(); });

async function draw () {
  if (editing.value) return;
  const mine = ++seq;
  try {
    const r = await diagram(project.currentContent, columns.value);
    if (mine !== seq) return;
    if (!r.valid) {
      const e = r.errors[0];
      info.value = svg.value ? 'Schema has an error, showing the last good diagram.' : '';
      if (!svg.value) message.value = (e?.line ? `Line ${e.line}: ` : '') + (e?.message || 'invalid DBML');
      return;
    }
    svg.value = r.svg || '';
    const extra = [r.groups ? `${r.groups} groups` : '', r.notes ? `${r.notes} notes` : ''].filter(Boolean).join(', ');
    info.value = `${project.currentFile}: ${r.tables} tables, ${r.refs} relationships${extra ? `, ${extra}` : ''}. Hover a column for its note, default and enum values.`;
  } catch (e) {
    if (mine === seq) info.value = `Could not draw: ${(e as Error).message}`;
  }
}
const later = debounce(draw, 700);
watch(() => project.currentContent, later);
watch(() => project.currentFile, () => { pan?.reset(); svg.value = ''; draw(); });
watch(editing, () => {
  ++seq;
  later.cancel();
  if (!editing.value) draw();
});
draw();
onBeforeUnmount(() => later.cancel());

function toggleFit () {
  pan?.reset();
  fit.value = !fit.value;
}

function save () {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([svg.value], { type: 'image/svg+xml' }));
  a.download = `${project.currentFile.replace(/[^\w.-]+/g, '_').replace(/\.dbml$/, '')}.svg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
</script>

<style scoped>
.dg {
  --dg-card: var(--pf-color-surface); --dg-fg: var(--pf-color-ink); --dg-mute: var(--pf-color-ink-muted);
  --dg-head: var(--pf-color-primary); --dg-head-fg: var(--pf-color-on-primary); --dg-line: var(--pf-color-info);
  --dg-border: var(--pf-color-border); --dg-zebra: var(--color-gray-50); --dg-group: var(--pf-color-info);
  /* DBML-X kinds: light headers with dark text in both color schemes. */
  --dg-head-collection: color-mix(in oklab, var(--pf-color-accent) 75%, #fff); --dg-head-fg-collection: #1f1405;
  --dg-head-vector: color-mix(in oklab, var(--pf-color-info) 40%, #fff); --dg-head-fg-vector: #0b1a2a;
}
.dg :deep(svg) { display: block; translate: var(--pan-x, 0px) var(--pan-y, 0px); }
.dg.fit :deep(svg) { width: 100%; height: auto; }
.dg.space-panning { cursor: grabbing; user-select: none; }
</style>

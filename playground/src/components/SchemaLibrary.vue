<template>
  <dialog
    ref="modal"
    aria-labelledby="schema-library-title"
    class="squircle fixed inset-0 m-auto h-[min(90dvh,46rem)] w-[calc(100%_-_1rem)] max-w-5xl rounded-xl border border-gray-200 bg-white text-gray-900 shadow-xl backdrop:bg-black/45"
    @close="emit('close')"
  >
    <div class="flex h-full min-h-0 flex-col">
      <header class="flex shrink-0 items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
        <h2 id="schema-library-title" class="flex items-center gap-2 text-base font-semibold">
          <PhBooks class="h-5 w-5 text-blue-700" />
          Schema library
        </h2>
        <button type="button" aria-label="Close schema library" class="cursor-pointer rounded p-1 hover:bg-gray-100" @click="modal?.close()">
          <PhX class="h-5 w-5" />
        </button>
      </header>

      <div class="grid shrink-0 grid-cols-2 gap-2 border-b border-gray-200 px-4 py-3 md:grid-cols-[minmax(0,1fr)_10rem_10rem]">
        <label class="col-span-2 text-xs font-semibold md:col-span-1">
          Search schemas
          <input
            v-model="query"
            autofocus
            type="search"
            maxlength="160"
            placeholder="E-commerce, MongoDB, PostGIS…"
            class="mt-1 block w-full rounded border border-gray-300 bg-white px-2.5 py-1.5 text-sm font-normal"
          >
        </label>
        <div class="text-xs">
          <label for="schema-library-topic" class="font-semibold">Topic</label>
          <select id="schema-library-topic" v-model="topic" class="mt-1 block w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm">
            <option value="">All topics</option>
            <option v-for="value in results?.topics" :key="value">{{ value }}</option>
          </select>
        </div>
        <div class="text-xs">
          <label for="schema-library-engine" class="font-semibold">Database</label>
          <select id="schema-library-engine" v-model="engine" class="mt-1 block w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm">
            <option value="">All databases</option>
            <option v-for="value in results?.engines" :key="value">{{ value }}</option>
          </select>
        </div>
      </div>

      <div class="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(14rem,0.85fr)_minmax(0,1.5fr)]">
        <section
          aria-label="Schema search results"
          class="min-h-0 min-w-0 flex-col md:border-r md:border-gray-200"
          :class="selected ? 'hidden md:flex' : 'flex'"
        >
          <p v-if="loading" role="status" class="p-3 text-sm text-gray-600">Loading schemas…</p>
          <div v-else-if="loadError" class="p-3 text-sm">
            <p role="alert" class="text-red-700">{{ loadError }}</p>
            <button type="button" class="mt-2 cursor-pointer text-blue-700 underline" @click="load(requestedPage)">Retry</button>
          </div>
          <div v-else-if="results" class="min-h-0 flex-1 overflow-auto px-3 pb-3">
            <p aria-live="polite" class="px-2 py-2 text-xs text-gray-600">
              {{ results.total.toLocaleString() }} {{ results.total === 1 ? 'schema' : 'schemas' }}
              <template v-if="results.total !== results.catalogSize"> of {{ results.catalogSize.toLocaleString() }}</template>
            </p>
            <div v-if="!results.schemas.length" class="px-2 text-sm">
              <p class="text-gray-600">No schemas match those filters.</p>
              <button type="button" class="mt-2 cursor-pointer text-blue-700 underline" @click="clearFilters">Clear filters</button>
            </div>
            <ul v-else class="space-y-2">
              <li v-for="schema in results.schemas" :key="schema.id">
                <button
                  type="button"
                  class="squircle block w-full cursor-pointer rounded-lg border px-3 py-2 text-left"
                  :aria-pressed="selectedId === schema.id"
                  :class="selectedId === schema.id ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'"
                  @click="choose(schema.id)"
                >
                  <span class="block break-words text-sm font-semibold">{{ schema.name }}</span>
                  <span class="mt-0.5 block text-xs text-gray-600">{{ schema.engine }} · {{ schema.topic }} · {{ schema.tableCount }} tables</span>
                  <span class="mt-1 block text-xs leading-relaxed text-gray-700">{{ schema.description }}</span>
                </button>
              </li>
            </ul>
          </div>
          <nav v-if="!loadError && results && pageCount > 1" aria-label="Schema pages" class="mt-auto flex shrink-0 items-center justify-between gap-1 border-t border-gray-200 px-3 py-2 text-xs">
            <button type="button" class="cursor-pointer rounded border border-gray-300 px-2 py-1 hover:bg-gray-100 disabled:opacity-50"
              :disabled="loading || results.page === 1" @click="load(results.page - 1)">Previous</button>
            <span>Page {{ results.page }} of {{ pageCount }}</span>
            <button type="button" class="cursor-pointer rounded border border-gray-300 px-2 py-1 hover:bg-gray-100 disabled:opacity-50"
              :disabled="loading || results.page === pageCount" @click="load(results.page + 1)">Next</button>
          </nav>
        </section>

        <section
          v-if="selected"
          aria-label="Schema preview"
          class="flex min-h-0 min-w-0 flex-col"
        >
          <div class="shrink-0 border-b border-gray-200 px-4 py-3">
            <button type="button" class="mb-2 cursor-pointer text-xs text-blue-700 underline md:hidden" @click="selectedId = ''">Back to results</button>
            <h3 class="text-base font-semibold">{{ selected.name }}</h3>
            <p class="mt-0.5 text-xs text-gray-600">{{ selected.tableCount }} tables · {{ selected.relationshipCount }} relationships</p>
            <p v-if="selected.source" class="mt-1 break-words text-xs text-gray-600">
              <a :href="selected.source.url" target="_blank" rel="noopener noreferrer" class="text-blue-700 underline">{{ selected.source.name }}</a>
              · <a :href="selected.source.licenseUrl" target="_blank" rel="noopener noreferrer" class="text-blue-700 underline">{{ selected.source.license }}</a>
            </p>
            <p v-else class="mt-1 text-xs text-gray-600">Built-in template</p>
          </div>

          <p v-if="detailLoading" role="status" class="p-4 text-sm text-gray-600">Loading preview…</p>
          <div v-else-if="detailError" class="p-4 text-sm">
            <p role="alert" class="text-red-700">{{ detailError }}</p>
            <button type="button" class="mt-2 cursor-pointer text-blue-700 underline" @click="retryDetail++">Retry preview</button>
          </div>
          <template v-else-if="detail">
            <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-gray-200 px-3 py-1.5">
              <button
                v-for="mode in modes"
                :key="mode"
                type="button"
                class="cursor-pointer rounded px-2 py-1 text-xs font-semibold"
                :aria-pressed="previewMode === mode"
                :class="previewMode === mode ? 'bg-blue-100 text-blue-800' : 'text-gray-700 hover:bg-gray-100'"
                @click="previewMode = mode"
              >{{ mode }}</button>
              <button
                v-if="previewMode === 'Diagram'"
                type="button"
                class="ml-auto cursor-pointer rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-100"
                @click="fit = !fit"
              >{{ fit ? 'Full size' : 'Fit diagram' }}</button>
            </div>
            <div class="min-h-0 flex-1 overflow-auto p-3">
              <!-- eslint-disable-next-line vue/no-v-html -- server renderer escapes the source schema -->
              <div
                v-if="previewMode === 'Diagram'"
                class="diagram-preview"
                :class="{ '[&_svg]:h-auto [&_svg]:w-full': fit }"
                v-html="detail.svg"
              />
              <div v-else-if="previewMode === 'Tables'" class="space-y-2">
                <details v-for="table in detail.tables" :key="table.name" class="accordion rounded border border-gray-200">
                  <summary class="cursor-pointer px-2 py-1.5 text-xs font-semibold">{{ table.name }} · {{ table.columns.length }} columns</summary>
                  <ul class="divide-y divide-gray-200 border-t border-gray-200 px-2">
                    <li v-for="column in table.columns" :key="column.name" class="flex justify-between gap-2 py-1 font-mono text-xs">
                      <span class="break-all">{{ column.name }}<span v-if="column.pk" class="ml-1 text-blue-700">PK</span></span>
                      <span class="break-all text-gray-600">{{ column.type }}</span>
                    </li>
                  </ul>
                </details>
              </div>
              <pre v-else class="font-mono text-xs leading-relaxed">{{ detail.dbml }}</pre>
            </div>
          </template>
          <div class="mt-auto flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-gray-200 px-4 py-3">
            <span class="text-xs text-gray-600">Imports as a new DBML file</span>
            <button
              type="button"
              class="cursor-pointer rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              :disabled="!detail || detail.id !== selectedId"
              @click="importSchema"
            >Import schema</button>
          </div>
        </section>
        <div v-else class="hidden place-items-center p-5 text-sm text-gray-600 md:grid">
          Select a schema to preview its diagram, tables and DBML.
        </div>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { PhBooks, PhX } from '@phosphor-icons/vue';
import '@profullstack/modern-css';
import { getLibrarySchema, getSchemaLibrary, type LibraryResults, type LibrarySchemaDetail } from '@/services/dbmldb';

const emit = defineEmits<{
  close: [];
  import: [schema: LibrarySchemaDetail];
}>();

const modal = ref<HTMLDialogElement>();
const results = shallowRef<LibraryResults>();
const query = ref('');
const topic = ref('');
const engine = ref('');
const selectedId = ref('');
const loading = ref(false);
const loadError = ref('');
const detail = shallowRef<LibrarySchemaDetail>();
const detailLoading = ref(false);
const detailError = ref('');
const retryDetail = ref(0);
const modes = ['Diagram', 'Tables', 'DBML'] as const;
const previewMode = ref<typeof modes[number]>('Diagram');
const fit = ref(true);

const selected = computed(() => results.value?.schemas.find((schema) => schema.id === selectedId.value));
const pageCount = computed(() => results.value ? Math.ceil(results.value.total / results.value.pageSize) : 0);

let catalogRequest: AbortController | undefined;
let requestedPage = 1;
async function load (page = 1) {
  catalogRequest?.abort();
  const request = new AbortController();
  catalogRequest = request;
  requestedPage = page;
  selectedId.value = '';
  loading.value = true;
  loadError.value = '';
  try {
    const result = await getSchemaLibrary({ q: query.value, topic: topic.value, engine: engine.value, page: String(page) }, request.signal);
    if (!request.signal.aborted) results.value = result;
  } catch {
    if (!request.signal.aborted) loadError.value = 'Could not load the schema library.';
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}

watch([query, topic, engine], (_, __, onCleanup) => {
  catalogRequest?.abort();
  selectedId.value = '';
  loading.value = true;
  loadError.value = '';
  const timeout = window.setTimeout(() => void load(), 180);
  onCleanup(() => window.clearTimeout(timeout));
});

watch([selectedId, retryDetail], async ([id], _, onCleanup) => {
  detail.value = undefined;
  detailError.value = '';
  detailLoading.value = !!id;
  if (!id) return;

  const request = new AbortController();
  onCleanup(() => request.abort());
  try {
    const result = await getLibrarySchema(id, request.signal);
    if (!request.signal.aborted) detail.value = result;
  } catch {
    if (!request.signal.aborted) detailError.value = 'Could not load this schema preview.';
  } finally {
    if (!request.signal.aborted) detailLoading.value = false;
  }
});

onMounted(() => {
  modal.value?.showModal();
  void load();
});
onBeforeUnmount(() => catalogRequest?.abort());

function choose (id: string) {
  selectedId.value = id;
  previewMode.value = 'Diagram';
  fit.value = true;
}

function clearFilters () {
  query.value = '';
  topic.value = '';
  engine.value = '';
}

function importSchema () {
  if (detail.value?.id !== selectedId.value) return;
  emit('import', detail.value);
  modal.value?.close();
}
</script>

<style scoped>
.diagram-preview {
  --dg-card: var(--pf-color-surface); --dg-fg: var(--pf-color-ink); --dg-mute: var(--pf-color-ink-muted);
  --dg-head: var(--pf-color-primary); --dg-head-fg: var(--pf-color-on-primary); --dg-line: var(--pf-color-info);
  --dg-border: var(--pf-color-border); --dg-zebra: var(--color-gray-50);
}
.diagram-preview :deep(svg) { display: block; max-width: none; }
</style>

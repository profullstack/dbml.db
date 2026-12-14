<template>
  <div class="h-screen flex flex-col bg-slate-100">
    <header class="bg-white border-b border-gray-200 flex-shrink-0 h-14">
      <div class="w-full h-full px-2 md:px-6 flex justify-between items-center">
        <div class="flex items-center gap-3">
          <a
            href="/"
            class="flex items-center gap-2 no-underline"
          >
            <img
              src="/dbmldb-logo.svg"
              alt=""
              class="h-6 w-6"
            >
            <span class="text-base font-semibold text-gray-900 whitespace-nowrap">dbml.db<span class="hidden sm:inline"> playground</span></span>
          </a>
          <span class="hidden lg:inline px-2 py-0.5 text-xs font-medium bg-blue-100 text-blue-800 rounded-full whitespace-nowrap">
            parser {{ displayVersion === 'development' ? 'development' : `v${displayVersion}` }}
          </span>
          <a
            href="https://github.com/holistics/dbml/tree/master/dbml-playground"
            target="_blank"
            rel="noopener"
            class="hidden 2xl:inline text-xs text-gray-500 hover:text-gray-800 whitespace-nowrap"
            title="Based on DBML Playground by Holistics (Apache-2.0). Diagram, Ask AI and MCP added by dbml.db."
          >based on DBML Playground by Holistics</a>
        </div>
        <!-- dbml.db: ask the c0mpute dbadmin agent about the open file -->
        <form
          class="hidden md:flex flex-1 max-w-lg min-w-0 mx-3 items-center gap-2"
          role="search"
          @submit.prevent="askAgent"
        >
          <input
            v-model="headerQuestion"
            type="text"
            class="flex-1 min-w-0 px-3 py-1.5 text-sm rounded-full border border-gray-300 bg-white text-gray-900 placeholder:text-gray-400 focus:outline-none focus:border-blue-500"
            :placeholder="`Ask the ${AGENT_NAME} agent about this schema...`"
            :aria-label="`Question for the ${AGENT_NAME} agent`"
          >
          <button
            type="submit"
            class="px-4 py-1.5 text-sm font-semibold rounded-full bg-blue-600 text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            :disabled="!headerQuestion.trim()"
          >
            Ask
          </button>
        </form>
        <div class="flex items-center gap-2">
          <!-- dbml.db: new file from a SQL, document or vector template (DBML-X) -->
          <VDropdown
            :distance="6"
            placement="bottom-end"
            :arrow-padding="0"
            no-auto-focus
          >
            <button
              class="inline-flex items-center gap-1.5 p-1 text-xs font-medium leading-none border border-gray-300 rounded transition-colors cursor-pointer text-gray-600 hover:bg-gray-50 hover:text-gray-900 hover:border-gray-400"
            >
              <PhFilePlus class="w-3.5 h-3.5 flex-shrink-0" />
              <span class="hidden md:inline whitespace-nowrap">New</span>
            </button>
            <template #popper="{ hide }">
              <div class="py-1 min-w-[14rem]">
                <p class="px-3 pt-1 pb-1 text-[11px] uppercase tracking-wide text-gray-500">
                  New schema from a template
                </p>
                <button
                  v-for="(ex, key) in examples"
                  :key="key"
                  class="w-full text-left px-3 py-2 text-xs text-gray-700 hover:bg-gray-50 cursor-pointer flex items-center gap-2"
                  @click="newFromTemplate(String(key)); hide()"
                >
                  <span
                    class="inline-block w-2.5 h-2.5 rounded-sm"
                    :style="{ background: KIND_SWATCH[String(key)] }"
                  />
                  {{ ex.label }}
                </button>
                <p
                  v-if="!Object.keys(examples).length"
                  class="px-3 py-2 text-xs text-gray-500"
                >
                  Loading...
                </p>
                <button
                  type="button"
                  class="flex w-full cursor-pointer items-center gap-2 border-t border-gray-200 px-3 py-2 text-left text-xs font-medium text-blue-700 hover:bg-gray-50"
                  @click="libraryOpen = true; hide()"
                >
                  <PhBooks class="h-3.5 w-3.5" />
                  Browse schema library
                </button>
              </div>
            </template>
          </VDropdown>

          <button
            type="button"
            aria-label="Browse schemas"
            title="Browse schemas"
            class="inline-flex cursor-pointer items-center gap-1.5 rounded border border-gray-300 p-1 text-xs font-medium text-gray-700 hover:border-blue-500 hover:text-blue-700"
            @click="libraryOpen = true"
          >
            <PhBooks class="h-3.5 w-3.5 shrink-0" />
            <span class="hidden whitespace-nowrap lg:inline">Schemas</span>
          </button>

          <!-- Import SQL -->
          <button
            class="inline-flex items-center gap-1.5 p-1 text-xs font-medium leading-none border border-gray-300 rounded transition-colors cursor-pointer text-gray-600 hover:bg-gray-50 hover:text-gray-900 hover:border-gray-400"
            @click="importModalOpen = true"
          >
            <PhUploadSimple class="w-3.5 h-3.5 flex-shrink-0" />
            <span class="hidden md:inline whitespace-nowrap">Import SQL</span>
          </button>

          <!-- Export SQL -->
          <VDropdown
            :distance="6"
            placement="bottom-end"
            :arrow-padding="0"
            no-auto-focus
          >
            <button
              class="inline-flex items-center gap-1.5 p-1 text-xs font-medium leading-none border border-gray-300 rounded transition-colors cursor-pointer text-gray-600 hover:bg-gray-50 hover:text-gray-900 hover:border-gray-400"
            >
              <PhDownloadSimple class="w-3.5 h-3.5 flex-shrink-0" />
              <span class="hidden md:inline whitespace-nowrap">Export</span>
            </button>
            <template #popper="{ hide }">
              <div class="py-1 min-w-[13rem]">
                <template
                  v-for="group in EXPORT_GROUPS"
                  :key="group.label"
                >
                  <p class="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wide text-gray-500">
                    {{ group.label }}
                  </p>
                  <button
                    v-for="fmt in group.targets"
                    :key="fmt.value"
                    class="w-full text-left px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 cursor-pointer"
                    @click="exportTo(fmt.value); hide()"
                  >
                    {{ fmt.label }}
                  </button>
                </template>
              </div>
            </template>
          </VDropdown>

          <button
            class="inline-flex items-center gap-1.5 p-1 text-xs font-medium leading-none border rounded transition-colors cursor-pointer"
            :class="copySuccess
              ? 'text-blue-700 border-blue-300 bg-blue-50'
              : 'text-gray-600 border-gray-300 hover:bg-gray-50 hover:text-gray-900 hover:border-gray-400'"
            @click="copyShareUrl"
          >
            <PhCheck
              v-if="copySuccess"
              class="w-3.5 h-3.5 flex-shrink-0"
            />
            <PhClipboardText
              v-else
              class="w-3.5 h-3.5 flex-shrink-0"
            />
            <span class="hidden md:inline whitespace-nowrap">{{ copySuccess ? 'Copied!' : 'Copy link' }}</span>
          </button>
          <a
            href="/docs"
            class="hidden sm:inline text-sm text-gray-600 hover:text-gray-900 transition-colors whitespace-nowrap"
          >
            API docs
          </a>
          <button
            type="button"
            class="text-sm text-gray-600 hover:text-gray-900 transition-colors whitespace-nowrap cursor-pointer"
            @click="user.set('activeOutputTab', OutputTabId.Reference)"
          >
            DBML syntax
          </button>
          <AccountMenu @error="signinError = $event" />
          <a
            href="https://github.com/profullstack/dbml.db"
            target="_blank"
            class="hidden sm:block text-gray-600 hover:text-gray-900 transition-colors"
            aria-label="GitHub"
          >
            <svg
              class="w-5 h-5"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
            </svg>
          </a>
        </div>
      </div>
    </header>

    <div
      v-if="signinError"
      class="flex-shrink-0 bg-red-50 border-b border-red-200 px-4 py-1.5 text-xs text-red-800 flex items-center gap-2"
      role="alert"
    >
      <span>{{ signinError }}</span>
      <button
        class="ml-auto underline cursor-pointer"
        @click="signinError = ''"
      >
        Dismiss
      </button>
    </div>

    <div
      v-if="project.isLarge"
      class="flex-shrink-0 bg-yellow-50 border-b border-yellow-200 px-4 py-1.5 text-xs text-yellow-800 flex items-center gap-2"
    >
      <span class="font-medium">Project too large to share.</span>
      <span>Reduce file sizes to enable the Copy link button.</span>
    </div>

    <div
      class="h-0.5 flex-shrink-0 transition-opacity duration-200"
      :class="parser.isLoading ? 'opacity-100' : 'opacity-0'"
    >
      <div class="h-full bg-blue-500 animate-pulse w-full" />
    </div>

    <main class="flex-1 overflow-auto p-2 md:overflow-hidden">
      <SplitPanel v-model="user.prefs.panelSizes">
        <template #panel-0>
          <FilesPane />
        </template>
        <template #panel-1>
          <EditorPane
            v-model="project.currentContent"
            @editor-mounted="onDbmlEditorMounted"
            @cursor-move="onEditorCursorMove"
          />
        </template>
        <template #panel-2>
          <div class="flex flex-col h-full bg-white rounded border border-gray-200 overflow-hidden">
            <OutputPane ref="outputPaneRef" />
          </div>
        </template>
      </SplitPanel>
    </main>
  </div>

  <ImportSqlModal
    v-model="importModalOpen"
    @import="onImportSql"
  />
  <SchemaLibrary
    v-if="libraryOpen"
    @close="libraryOpen = false"
    @import="onImportSchema"
  />
</template>

<script setup lang="ts">
import {
  defineAsyncComponent, ref, shallowRef, provide, onMounted, onBeforeUnmount,
} from 'vue';
import {
  PhBooks, PhClipboardText, PhCheck, PhUploadSimple, PhDownloadSimple, PhFilePlus,
} from '@phosphor-icons/vue';
import { useParserStore } from '@/stores/parserStore';
import { setupDbmlServices } from '@/components/editor/dbml_services';
import { useProjectStore } from '@/stores/projectStore';
import { useUserStore, OutputTabId } from '@/stores/userStore';
import {
  AGENT_NAME, pendingQuestion, exportSchema, getExamples, type Example, type LibrarySchemaDetail,
} from '@/services/dbmldb';
import { Filepath } from '@dbml/parse';
import SplitPanel from '@/components/SplitPanel.vue';
import FilesPane from '@/components/panes/files/FilesPane.vue';
import EditorPane from '@/components/panes/editor/EditorPane.vue';
import OutputPane from '@/components/panes/output/OutputPane.vue';
import ImportSqlModal from '@/components/ImportSqlModal.vue';
import AccountMenu from '@/components/AccountMenu.vue';

const signinError = ref('');
import * as monaco from 'monaco-editor';
import logger from '@/utils/logger';
import packageJson from '../package.json';

// dbml.db: SQL, document and vector targets (DBML-X), all exported by the API.
const EXPORT_GROUPS = [
  { label: 'SQL',
    targets: [
      { value: 'postgres', label: 'PostgreSQL' },
      { value: 'mysql', label: 'MySQL' },
      { value: 'mssql', label: 'SQL Server' },
      { value: 'oracle', label: 'Oracle' },
    ] },
  { label: 'Document',
    targets: [
      { value: 'mongodb', label: 'MongoDB ($jsonSchema + indexes)' },
    ] },
  { label: 'Vector',
    targets: [
      { value: 'pgvector', label: 'pgvector (PostgreSQL)' },
      { value: 'qdrant', label: 'Qdrant' },
      { value: 'pinecone', label: 'Pinecone' },
    ] },
  { label: 'Docs',
    targets: [
      { value: 'markdown', label: 'Markdown (for people and LLMs)' },
      { value: 'mermaid', label: 'Mermaid ER diagram' },
      { value: 'graph', label: 'Relationship graph (JSON)' },
    ] },
];
const KIND_SWATCH: Record<string, string> = {
  sql: 'var(--pf-color-primary)',
  document: 'color-mix(in oklab, var(--pf-color-accent) 75%, #fff)',
  vector: 'color-mix(in oklab, var(--pf-color-info) 40%, #fff)',
  gis: 'var(--pf-color-success)',
};

const parser = useParserStore();
const project = useProjectStore();
const user = useUserStore();

const copySuccess = ref(false);
const importModalOpen = ref(false);
const SchemaLibrary = defineAsyncComponent(() => import('@/components/SchemaLibrary.vue'));
const libraryOpen = ref(new URLSearchParams(window.location.search).get('library') === '1');

const headerQuestion = ref('');
function askAgent () {
  const text = headerQuestion.value.trim();
  if (!text) return;
  user.set('activeOutputTab', OutputTabId.Ask);
  pendingQuestion.value = text;
  headerQuestion.value = '';
}

async function exportTo (target: string) {
  try {
    const r = await exportSchema(project.currentContent, target);
    if (!r.ok || !r.content) throw new Error(r.errors?.[0]?.message || r.error || 'export failed');
    const blob = new Blob([r.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = r.filename || `schema.${target}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    logger.warn('Export failed:', e);
    window.alert(`Export failed: ${(e as Error).message}`);
  }
}

const examples = ref<Record<string, Example>>({});
onMounted(async () => {
  try { examples.value = await getExamples(); } catch (e) { logger.warn('Could not load templates', e); }
});
function newFromTemplate (key: string) {
  const ex = examples.value[key];
  if (ex) addSchemaFile(ex.filename, ex.dbml);
}

function addSchemaFile (filename: string, dbml: string) {
  const existing = new Set(Object.keys(project.files));
  const base = filename.replace(/\.dbml$/, '');
  let path = `/${base}.dbml`;
  let n = 2;
  while (existing.has(path)) path = `/${base}-${n++}.dbml`;
  project.addFile(path, dbml);
}

function onImportSchema (schema: LibrarySchemaDetail) {
  addSchemaFile(schema.filename, schema.dbml);
  user.set('activeOutputTab', OutputTabId.Diagram);
}

function onImportSql (dbml: string) {
  const existing = new Set(Object.keys(project.files));
  let path = '/imported.dbml';
  let n = 1;
  while (existing.has(path)) path = `/imported-${n++}.dbml`;
  project.addFile(path, dbml);
}

async function copyShareUrl () {
  const url = await project.getShareUrl();
  if (!url) {
    logger.warn('Project too large to share');
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    copySuccess.value = true;
    setTimeout(() => { copySuccess.value = false; }, 2000);
  } catch (err) {
    logger.warn('Failed to copy to clipboard:', err);
  }
}

function onKeyDown (e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    project.save();
  }
}

function onEditorCursorMove (pos: {
  line: number;
  column: number;
}) {
  dbmlCursorPos.value = pos;
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));

const dbmlEditorRef = shallowRef<monaco.editor.IStandaloneCodeEditor | null>(null);
const dbmlCursorPos = ref({
  line: 1,
  column: 1,
});
const outputPaneRef = ref<InstanceType<typeof OutputPane> | null>(null);

const onDbmlEditorMounted = (editor: monaco.editor.IStandaloneCodeEditor) => {
  dbmlEditorRef.value = editor;
  setupDbmlServices(parser.compiler);

  // This ensures the text model exists before switching to that model
  const codeEditorService = (editor as any)._codeEditorService;
  codeEditorService?.registerCodeEditorOpenHandler?.(async (input: {
    resource?: monaco.Uri;
    options?: { selection?: monaco.IRange };
  }) => {
    const resource = input?.resource;
    if (!resource) return null;

    const targetFilepath = Filepath.fromUri(resource.toString());
    // Let the default handler deal with same-file navigation.
    if (project.files[targetFilepath.absolute] === undefined) return null;
    if (targetFilepath.intern() === new Filepath(project.currentFile).intern()) return null;

    project.setCurrentFile(targetFilepath.absolute);
    // Wait for the filepath watcher -> createModel -> setModel chain.
    // onDidChangeModel fires synchronously when setModel is called
    await new Promise<void>((resolve) => {
      const d = editor.onDidChangeModel(() => {
        d.dispose();
        resolve();
      });
      setTimeout(resolve, 500);
    });

    const selection = input.options?.selection;
    if (selection) {
      if (
        typeof selection.endLineNumber === 'number'
        && typeof selection.endColumn === 'number'
      ) {
        editor.setSelection(selection);
        editor.revealRangeInCenter(selection);
      } else {
        const pos = {
          lineNumber: selection.startLineNumber,
          column: selection.startColumn,
        };
        editor.setPosition(pos);
        editor.revealPositionInCenter(pos);
      }
    }

    editor.focus();
    return editor;
  });
};

provide('dbmlEditorRef', dbmlEditorRef);
provide('dbmlCursorPos', dbmlCursorPos);

const version = packageJson.version;
const isUsingWorkspaceVersion = packageJson.dependencies['@dbml/parse'].startsWith('workspace:');
const displayVersion = isUsingWorkspaceVersion ? 'development' : version;
</script>

<style>
.v-popper--theme-dropdown .v-popper__arrow-container {
  display: none !important;
}
.v-popper--theme-dropdown .v-popper__inner {
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15), 0 0 1px rgba(0, 0, 0, 0.1) !important;
}
</style>

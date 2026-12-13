<template>
  <div class="diagram-editor">
    <div class="diagram-actions">
      <button type="button" :disabled="!ready" @click="editTable()">Add table</button>
      <button type="button" :disabled="!ready || !columnOptions.length" @click="editRef()">Add relationship</button>
      <button type="button" :disabled="!nodes.length" @click="flow.fitView({ padding: 0.15 })">Fit</button>
      <button type="button" :disabled="!nodes.length" @click="resetLayout">Reset layout</button>
    </div>

    <div v-if="!ready" class="diagram-message" role="status">
      {{ status || 'Fix the DBML errors to edit the diagram.' }}
    </div>
    <div v-else ref="canvas" class="canvas" title="Hold Space and drag with the left mouse button to pan">
      <VueFlow
        v-model:nodes="nodes"
        v-model:edges="edges"
        fit-view
        :fit-view-options="{ padding: 0.15 }"
        :min-zoom="0.15"
        :delete-key-code="null"
        :pan-activation-key-code="null"
        :edges-reconnectable="false"
        @node-drag-stop="rememberPositions"
        @edge-click="({ edge }) => editRef(relationships.get(edge.id))"
        @connect="connect"
      >
        <Background :gap="18" />
        <Controls :show-interactive="false" :show-fit-view="false" />
        <template #node-table="{ data, selected }">
          <TableNode
            :table="data.table"
            :label="tableLabel(data.table)"
            :editable="canEditTable(data.table)"
            :selected="selected"
            @edit-table="editTable(data.table)"
            @add-column="editColumn(data.table)"
            @edit-column="editColumn(data.table, $event)"
          />
        </template>
      </VueFlow>
      <p v-if="!nodes.length" class="canvas-empty">Add a table to start the diagram.</p>
    </div>

    <p v-if="message" class="diagram-message" role="alert">{{ message }}</p>
    <form v-if="draft && ready" class="diagram-form" @submit.prevent="save">
      <div class="form-title">{{ draftTitle }}</div>
      <div v-if="draft.kind === 'table'" class="form-fields">
        <label>Table name <input v-model="draft.name" required /></label>
        <label v-if="!draft.table">Schema <input v-model="draft.schema" placeholder="public" /></label>
      </div>

      <template v-if="draft.kind === 'column'">
        <div class="form-fields">
          <label>Column name <input v-model="draft.input.name" required /></label>
          <label>Type <input v-model="draft.input.type" placeholder="varchar(255)" required /></label>
          <label>Default <input v-model="draft.input.defaultValue" placeholder="DBML value" /></label>
        </div>
        <div class="form-flags">
          <label><input v-model="draft.input.pk" type="checkbox" /> Primary key</label>
          <label><input v-model="draft.input.notNull" type="checkbox" /> Not null</label>
          <label><input v-model="draft.input.unique" type="checkbox" /> Unique</label>
          <label><input v-model="draft.input.increment" type="checkbox" /> Auto increment</label>
        </div>
      </template>

      <div v-if="draft.kind === 'ref'" class="form-fields">
        <label>
          From
          <select v-model="draft.from" required>
            <option disabled value="">Choose column</option>
            <option v-for="option in refOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
          </select>
        </label>
        <label>
          Cardinality
          <select v-model="draft.op">
            <option value=">">Many to one (&gt;)</option>
            <option value="<">One to many (&lt;)</option>
            <option value="-">One to one (−)</option>
            <option value="<>">Many to many (&lt;&gt;)</option>
          </select>
        </label>
        <label>
          To
          <select v-model="draft.to" required>
            <option disabled value="">Choose column</option>
            <option v-for="option in refOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
          </select>
        </label>
      </div>

      <div class="form-actions">
        <template v-if="confirmDelete">
          <span>{{ deletePrompt }}</span>
          <button type="button" class="danger" @click="remove">Confirm delete</button>
          <button type="button" @click="confirmDelete = false">Keep</button>
        </template>
        <template v-else>
          <button type="submit" class="primary">Save</button>
          <button type="button" @click="closeDraft">Cancel</button>
          <button v-if="isExisting" type="button" class="danger" @click="confirmDelete = true">Delete</button>
        </template>
      </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, ref, shallowRef, watch, type Ref } from 'vue';
import { Background, Controls, VueFlow, setupVueFlow, type Connection, type Edge, type Node, type NodeDragEvent, type XYPosition } from '@xyflow/vue';
import type { editor as monacoEditor } from 'monaco-editor';
import '@xyflow/vue/style.css';
import TableNode from './TableNode.vue';
import {
  openDiagram, relationOf, tableId, tableLabel,
  type ColumnInput, type DiagramColumn, type DiagramRef, type DiagramTable, type Endpoint, type Relation,
} from '@/services/diagram-editor';
import { useProjectStore } from '@/stores/projectStore';
import { bindSpacePan } from '@/services/space-pan.js';

type TableNodeData = { table: DiagramTable };
type FlowTable = Node<TableNodeData, 'table'>;
type Draft =
  | { kind: 'table'; table?: DiagramTable; name: string; schema: string }
  | { kind: 'column'; table: DiagramTable; column?: DiagramColumn; input: ColumnInput }
  | { kind: 'ref'; ref?: DiagramRef; from: string; to: string; op: Relation };
type Option = { id: string; label: string; endpoint: Endpoint };

const project = useProjectStore();
const editor = inject<Ref<monacoEditor.IStandaloneCodeEditor | null>>('dbmlEditorRef');
const document = computed(() => {
  try {
    return { view: openDiagram({ ...project.files }, project.currentFile), error: '' };
  } catch (error) {
    return { view: undefined, error: (error as Error).message };
  }
});
const view = computed(() => document.value.view);
const ready = computed(() => !!view.value?.db && !view.value.problem);
const status = computed(() => document.value.error || view.value?.problem);
const nodes = ref<FlowTable[]>([]);
const edges = ref<Edge[]>([]);
const flow = setupVueFlow<FlowTable>();
const canvas = ref<HTMLElement>();
watch(canvas, (element, _, onCleanup) => {
  if (!element) return;
  const pan = bindSpacePan(element, (dx, dy) => {
    const { x, y, zoom } = flow.getViewport();
    void flow.setViewport({ x: x + dx, y: y + dy, zoom });
  });
  onCleanup(pan.dispose);
}, { flush: 'post' });
const draft = ref<Draft>();
const draftContext = shallowRef<typeof view.value>();
const confirmDelete = ref(false);
const message = ref('');
const storageKey = (file: string) => `dbml.db:diagram-positions:${file}`;
let positions = readPositions(project.currentFile);
const canvasId = (schema: string | null | undefined, name: string) => encodeURIComponent(tableId(schema, name));

function readPositions (file: string): Record<string, XYPosition> {
  try { return JSON.parse(localStorage.getItem(storageKey(file)) ?? '{}') ?? {}; } catch { return {}; }
}

function storePositions () {
  try { localStorage.setItem(storageKey(project.currentFile), JSON.stringify(positions)); } catch { /* Layout remains in memory. */ }
}

function rememberPositions ({ nodes: moved }: NodeDragEvent<FlowTable>) {
  for (const node of moved) positions[node.id] = { ...node.position };
  storePositions();
}

function defaultPositions (tables: DiagramTable[]) {
  const columns = Math.min(4, Math.ceil(Math.sqrt(tables.length)));
  const heights = Array.from({ length: columns }, () => 0);
  return tables.map((table, index) => {
    const column = index % columns;
    const position = { x: column * 320, y: heights[column] };
    heights[column] += Math.max(1, table.fields.length) * 25 + 90;
    return position;
  });
}

function placeTables (fresh = false) {
  const tables = view.value?.db?.tables ?? [];
  const previous = new Map(nodes.value.map((node) => [node.id, node]));
  const defaults = defaultPositions(tables);
  const placed = tables.flatMap((table) => {
    const nodeId = canvasId(table.schemaName, table.name);
    const position = positions[nodeId] ?? (!fresh ? previous.get(nodeId)?.position : undefined);
    return position && Number.isFinite(position.x) && Number.isFinite(position.y) ? [position] : [];
  });
  let nextY = placed.length ? Math.max(...placed.map((point) => point.y)) + 160 : 0;
  nodes.value = tables.map((table, index) => {
    const id = canvasId(table.schemaName, table.name);
    const prior = fresh ? undefined : previous.get(id);
    const saved = positions[id] ?? prior?.position;
    let position = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : defaults[index];
    if (placed.length && position === defaults[index]) {
      position = { x: 0, y: nextY };
      nextY += Math.max(1, table.fields.length) * 25 + 90;
    }
    return { id, type: 'table', position, selected: prior?.selected, data: { table } };
  });
}

const relationships = computed(() => new Map((view.value?.db?.refs ?? []).map((ref, index) => [`ref-${index}`, ref])));

function placeRelationships () {
  const columns = new Map(nodes.value.map((node) => [node.id, new Set(node.data!.table.fields.map((field) => field.name))]));
  edges.value = [...relationships.value].flatMap(([id, ref]) => {
    const [from, to] = ref.endpoints;
    const source = canvasId(from.schemaName, from.tableName);
    const target = canvasId(to.schemaName, to.tableName);
    if (!columns.get(source)?.has(from.fieldNames[0]) || !columns.get(target)?.has(to.fieldNames[0])) return [];
    return [{
      id, source, target, sourceHandle: from.fieldNames[0], targetHandle: to.fieldNames[0],
      type: 'smoothstep',
      label: `${from.relation === '*' ? 'N' : '1'} : ${to.relation === '*' ? 'N' : '1'}`,
      labelBgPadding: [5, 2],
      ariaLabel: `Relationship from ${from.tableName}.${from.fieldNames.join(', ')} to ${to.tableName}.${to.fieldNames.join(', ')}`,
      style: { stroke: ref.color?.startsWith('#') ? ref.color : 'var(--pf-color-info)', strokeWidth: 1.5 },
    }];
  });
}

watch(() => project.currentFile, (file) => {
  positions = readPositions(file);
  nodes.value = [];
  closeDraft();
  void nextTick(() => flow.fitView({ padding: 0.15 }));
});

watch(view, (current) => {
  if (draft.value && current !== draftContext.value) closeDraft();
  placeTables();
  placeRelationships();
  void nextTick(() => {
    if (ready.value) flow.updateNodeInternals(nodes.value.map((node) => node.id));
  });
}, { immediate: true });

function resetLayout () {
  positions = {};
  storePositions();
  placeTables(true);
  void nextTick(() => flow.fitView({ padding: 0.15 }));
}

const optionId = (end: Endpoint) => JSON.stringify([tableId(end.schemaName, end.tableName), end.fieldNames]);
function makeOption (endpoint: Endpoint): Option {
  const label = tableLabel({ name: endpoint.tableName, schemaName: endpoint.schemaName ?? null });
  const fields = endpoint.fieldNames.length === 1 ? endpoint.fieldNames[0] : `(${endpoint.fieldNames.join(', ')})`;
  return { id: optionId(endpoint), label: `${label}.${fields}`, endpoint };
}

const columnOptions = computed(() => (view.value?.db?.tables ?? []).flatMap((table) =>
  table.fields.map((field) => makeOption({ schemaName: table.schemaName, tableName: table.name, fieldNames: [field.name] }))));
const refOptions = computed(() => {
  const options = new Map(columnOptions.value.map((option) => [option.id, option]));
  const form = draft.value;
  if (form?.kind === 'ref') {
    for (const endpoint of form.ref?.endpoints ?? []) options.set(optionId(endpoint), makeOption(endpoint));
  }
  return [...options.values()];
});

function startDraft (form: Draft) {
  closeDraft();
  draftContext.value = view.value;
  draft.value = form;
}

function closeDraft () {
  draft.value = undefined;
  confirmDelete.value = false;
  message.value = '';
}

function canEditTable (table: DiagramTable) {
  return !!view.value?.isLocal(table.token);
}

function editTable (table?: DiagramTable) {
  if (table && !canEditTable(table)) {
    closeDraft();
    message.value = `Open ${table.token.filepath.absolute} to edit this table.`;
    return;
  }
  startDraft({ kind: 'table', table, name: table?.name ?? '', schema: table?.schemaName ?? '' });
}

function editColumn (table: DiagramTable, column?: DiagramColumn) {
  const current = view.value;
  if (!current || !canEditTable(table) || (column && !current.canEditColumn(table, column))) {
    closeDraft();
    message.value = column ? `Edit this column in its original DBML declaration (${column.token.filepath.absolute}).` : 'Open the table’s DBML file to edit it.';
    return;
  }
  startDraft({ kind: 'column', table, column, input: {
    name: column?.name ?? '',
    type: column ? current.typeFor(table, column) : '',
    pk: !!column?.pk,
    notNull: !!column?.not_null,
    unique: !!column?.unique,
    increment: !!column?.increment,
    defaultValue: column ? current.defaultFor(table, column) : '',
  } });
}

function editRef (ref?: DiagramRef) {
  if (ref && !view.value?.isLocal(ref.token)) {
    closeDraft();
    message.value = `Open ${ref.token.filepath.absolute} to edit this relationship.`;
    return;
  }
  startDraft({ kind: 'ref', ref, from: ref ? optionId(ref.endpoints[0]) : '',
    to: ref ? optionId(ref.endpoints[1]) : '', op: ref ? relationOf(ref) : '>' });
}

function connect (connection: Connection) {
  const from = nodes.value.find((node) => node.id === connection.source)?.data?.table;
  const to = nodes.value.find((node) => node.id === connection.target)?.data?.table;
  if (!from || !to || !connection.sourceHandle || !connection.targetHandle) return;
  startDraft({
    kind: 'ref', op: '>',
    from: optionId({ schemaName: from.schemaName, tableName: from.name, fieldNames: [connection.sourceHandle] }),
    to: optionId({ schemaName: to.schemaName, tableName: to.name, fieldNames: [connection.targetHandle] }),
  });
}

const draftTitle = computed(() => {
  const form = draft.value;
  if (form?.kind === 'table') return form.table ? `Edit ${tableLabel(form.table)}` : 'New table';
  if (form?.kind === 'column') return `${form.column ? 'Edit column in' : 'Add column to'} ${tableLabel(form.table)}`;
  return form?.ref ? 'Edit relationship' : 'New relationship';
});
const isExisting = computed(() => {
  const form = draft.value;
  if (form?.kind === 'table') return !!form.table;
  if (form?.kind === 'column') return !!form.column;
  return !!form?.ref;
});
const deletePrompt = computed(() => {
  if (draft.value?.kind === 'table') return 'Delete this table and its relationships?';
  if (draft.value?.kind === 'column') return 'Delete this column and its relationships and indexes?';
  return 'Delete this relationship?';
});

function write (text: string) {
  if (text === project.currentContent) return;
  const current = editor?.value;
  const model = current?.getModel();
  if (current && model?.uri.path === project.currentFile && model.getValue() === project.currentContent) {
    current.pushUndoStop();
    const applied = current.executeEdits('diagram-editor', [{ range: model.getFullModelRange(), text }]);
    current.pushUndoStop();
    if (applied) return;
  }
  project.currentContent = text;
}

function apply (change: (current: NonNullable<typeof view.value>, form: Draft) => string) {
  const current = view.value;
  const form = draft.value;
  if (!current || current !== draftContext.value || !form) return;
  try {
    const next = change(current, form);
    write(next);
    closeDraft();
    if (form.kind === 'table' && !form.table) void nextTick(() => flow.fitView({ padding: 0.15 }));
  } catch (error) {
    message.value = (error as Error).message;
    confirmDelete.value = false;
  }
}

function save () {
  apply((current, form) => {
    if (form.kind === 'table') {
      if (!form.table) return current.addTable(form.name, form.schema);
      const text = current.renameTable(form.table, form.name);
      const oldId = canvasId(form.table.schemaName, form.table.name);
      const newId = canvasId(form.table.schemaName, form.name.trim());
      const position = nodes.value.find((node) => node.id === oldId)?.position;
      if (oldId !== newId && position) {
        positions[newId] = { ...position };
        storePositions();
      }
      return text;
    }
    if (form.kind === 'column') return current.saveColumn(form.table, form.column ?? null, form.input);
    const from = refOptions.value.find((option) => option.id === form.from);
    const to = refOptions.value.find((option) => option.id === form.to);
    if (!from || !to) throw new Error('Choose a column on both sides.');
    return current.saveRef(form.ref ?? null, from.endpoint, form.op, to.endpoint);
  });
}

function remove () {
  apply((current, form) => {
    if (form.kind === 'table' && form.table) return current.removeTable(form.table);
    if (form.kind === 'column' && form.column) return current.removeColumn(form.table, form.column);
    if (form.kind === 'ref' && form.ref) return current.removeRef(form.ref);
    return current.source;
  });
}
</script>

<style scoped>
.canvas.space-panning :deep(.vue-flow__pane),
.canvas.space-panning :deep(.vue-flow__node) { cursor: grabbing; user-select: none; }
.diagram-editor { display: flex; min-height: 0; flex: 1; flex-direction: column; }
.diagram-actions, .diagram-form {
  color: var(--pf-color-ink);
  background: var(--pf-color-surface);
  font-size: 12px;
}
.diagram-actions { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 10px; border-bottom: 1px solid var(--pf-color-border); }
.diagram-actions button, .form-actions button {
  padding: 4px 8px;
  border: 1px solid var(--pf-color-border);
  border-radius: 4px;
  cursor: pointer;
}
.diagram-actions button:disabled { opacity: 0.5; cursor: default; }
.diagram-actions button:hover:enabled, .form-actions button:hover { background: var(--color-gray-100); }
.canvas { flex: 1; min-height: 100px; position: relative; background: var(--pf-color-canvas); }
.canvas-empty { position: absolute; top: 40%; width: 100%; padding: 10px; text-align: center; pointer-events: none; color: var(--pf-color-ink-muted); }
.diagram-message { padding: 6px 10px; color: var(--pf-color-ink); font-size: 12px; }
.diagram-message[role="alert"] { color: var(--color-red-600); }
.diagram-form { max-height: 55%; overflow: auto; padding: 8px 10px 10px; border-top: 1px solid var(--pf-color-border); }
.form-title { font-weight: 700; margin-bottom: 6px; overflow-wrap: anywhere; }
.form-fields { display: flex; flex-wrap: wrap; gap: 8px; }
.form-fields label { flex: 1 1 105px; min-width: 0; }
.form-fields input, .form-fields select {
  display: block;
  margin-top: 3px;
  width: 100%;
  padding: 4px 6px;
  border: 1px solid var(--pf-color-border);
  border-radius: 4px;
  background: var(--pf-color-surface);
}
.form-flags, .form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
.form-flags label { display: inline-flex; align-items: center; gap: 3px; }
.form-actions .primary { background: var(--pf-color-primary); color: var(--pf-color-on-primary); }
.form-actions .primary:hover { background: var(--pf-color-primary); filter: brightness(0.94); }
.form-actions .danger { color: var(--color-red-600); }
:deep(.vue-flow__edge.selected .vue-flow__edge-path) { stroke: var(--pf-color-ink) !important; stroke-width: 2.5 !important; }
:deep(.vue-flow__edge-textbg) { fill: var(--pf-color-surface); }
:deep(.vue-flow__edge-text) { fill: var(--pf-color-ink); }
</style>

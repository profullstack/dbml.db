<template>
  <article class="table-card" :class="{ selected }" :aria-label="label">
    <header class="table-heading">
      <button type="button" class="nodrag table-name" :title="label" @click="emit('edit-table')">
        {{ label }}
      </button>
      <button
        v-if="editable"
        type="button"
        class="nodrag add-column"
        :aria-label="`Add column to ${label}`"
        title="Add column"
        @click="emit('add-column')"
      >+</button>
    </header>
    <div
      v-for="column in table.fields"
      :key="column.name"
      class="column-row"
    >
      <Handle :id="column.name" type="target" :position="Position.Left" />
      <button
        type="button"
        class="nodrag column"
        :title="`${column.name} · ${columnType(column)}`"
        @click="emit('edit-column', column)"
      >
        <span v-if="column.pk" class="flag" title="Primary key">PK</span>
        <span v-else-if="column.unique" class="flag" title="Unique">UQ</span>
        <span class="column-name">{{ column.name }}</span>
        <span class="column-type">{{ columnType(column) }}</span>
      </button>
      <Handle :id="column.name" type="source" :position="Position.Right" />
    </div>
    <p v-if="!table.fields.length" class="empty">No columns</p>
    <p v-if="!editable" class="empty">From {{ table.token.filepath.absolute }}</p>
  </article>
</template>

<script setup lang="ts">
import { Handle, Position } from '@xyflow/vue';
import { columnType, type DiagramColumn, type DiagramTable } from '@/services/diagram-editor';

defineProps<{ table: DiagramTable; label: string; editable: boolean; selected?: boolean }>();
const emit = defineEmits<{
  'edit-table': [];
  'add-column': [];
  'edit-column': [column: DiagramColumn];
}>();
</script>

<style scoped>
.table-card {
  width: 232px;
  background: var(--pf-color-surface);
  color: var(--pf-color-ink);
  border: 1px solid var(--pf-color-border);
  border-radius: 7px;
  box-shadow: 0 2px 8px rgb(0 0 0 / 12%);
  font-size: 12px;
}
.table-card.selected {
  outline: 2px solid var(--pf-color-info);
  outline-offset: 2px;
}
.table-heading {
  display: flex;
  align-items: center;
  border-radius: 6px 6px 0 0;
  background: var(--pf-color-primary);
  color: var(--pf-color-on-primary);
  font-weight: 700;
  cursor: grab;
  padding: 0 8px;
  min-height: 34px;
}
.table-name {
  padding: 3px 5px;
  text-align: left;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.add-column { margin-left: auto; padding: 0 5px; font-size: 17px; }
.column-row { position: relative; border-top: 1px solid var(--pf-color-border); }
.column {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 5px;
  text-align: left;
  padding: 4px 11px;
  min-height: 25px;
  font-family: monospace;
}
.column:hover { background: var(--color-gray-100); }
.column-name { flex: 1; }
.column-type { color: var(--pf-color-ink-muted); max-width: 50%; }
.column-name, .column-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.flag { font-size: 9px; font-weight: 700; color: var(--pf-color-info); }
.empty { padding: 4px 11px; color: var(--pf-color-ink-muted); overflow-wrap: anywhere; }
button { cursor: pointer; }
button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
:deep(.vue-flow__handle) {
  width: 9px;
  height: 9px;
  background: var(--pf-color-info);
  border: 1px solid var(--pf-color-surface);
}
</style>

<template>
  <div class="flex min-h-0 flex-col bg-white">
    <div class="flex flex-wrap items-center gap-2 border-b border-gray-200 px-3 py-2 text-xs">
      <div class="flex min-w-0 flex-1 items-center gap-2 text-gray-700">
        <label class="shrink-0" for="dbml-reference-guide">Guide</label>
        <select
          id="dbml-reference-guide"
          v-model="selected"
          class="min-w-0 rounded border border-gray-300 bg-white px-1.5 py-1"
        >
          <option v-for="guide in guides" :key="guide.path" :value="guide.path">{{ guide.label }}</option>
        </select>
      </div>
      <a
        :href="guideUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="shrink-0 text-blue-700 hover:underline"
      >Open in new tab</a>
    </div>
    <iframe
      :src="guideUrl"
      title="Official DBML syntax documentation"
      class="min-h-0 w-full flex-1 border-0 bg-white"
      referrerpolicy="no-referrer"
      sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

const docs = 'https://dbml.dbdiagram.io';
const guides = [
  { label: 'Core Database Markup', path: '/docs/' },
  { label: 'Data Lineage Markup', path: '/syntax/data-lineage/' },
  { label: 'System Architecture Markup', path: '/syntax/system-architecture/' },
  { label: 'Architecture Roles and Types', path: '/syntax/architecture-roles-and-types/#roles' },
  { label: 'Enrichment and Visualization', path: '/syntax/enrichment-visualization/' },
  { label: 'Language Basics', path: '/syntax/language-basics/' },
  { label: 'Module System', path: '/syntax/module-system/' },
];

const selected = ref(guides[0].path);
const guideUrl = computed(() => docs + selected.value);
</script>

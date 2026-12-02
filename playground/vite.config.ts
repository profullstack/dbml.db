import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  base: '/playground/',
  plugins: [
    vue(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 3001,
    open: true,
  },
  build: {
    target: 'esnext',
    // dbml.db: the c0mpute gateway refuses response bodies over 5 MiB and does not
    // pass Accept-Encoding through, so every file must be under 5 MiB raw.
    rolldownOptions: {
      output: {
        // Keep module side effects in import order across the split chunks.
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            { name: 'monaco', test: /node_modules[\\/]monaco-editor/, maxSize: 3_000_000 },
            { name: 'dbml', test: /node_modules[\\/]@dbml/, maxSize: 3_000_000 },
            { name: 'vendor', test: /node_modules/, maxSize: 3_000_000 },
          ],
        },
      },
    },
  },
  optimizeDeps: {
    include: [
      'monaco-editor',
      'vue',
    ],
  },
});

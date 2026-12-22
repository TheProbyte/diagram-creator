import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react(), {
    name: 'retry-missing-assets', // see npRetry in index.html
    transformIndexHtml: { order: 'post', handler: (html) => html.replace(/<(script type="module"|link rel="stylesheet")/g, '<$1 onerror="npRetry(this)"') },
  }],
  build: { outDir: 'dist/client', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
});

import { defineConfig } from 'vite';

export default defineConfig({
  // Served from https://tetraspacew.github.io/superhumans/
  base: '/superhumans/',
  server: { port: 5173 },
  worker: { format: 'es' },
});

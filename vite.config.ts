import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Served from https://tetraspacew.github.io/superhumans/
  base: '/superhumans/',
  server: { port: 5173 },
  worker: { format: 'es' },
  // Some tests play out weeks of the campaign: a slow machine can take longer than the default 5 s without anything being wrong.
  test: { testTimeout: 30_000 },
});

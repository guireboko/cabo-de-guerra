import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: '/cabo-de-guerra/',
  build: { target: 'es2022' },
  test: { include: ['test/*.test.ts'] },
});

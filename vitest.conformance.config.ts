import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/conformance/**/*.test.ts'], fileParallelism: false, reporters: ['default'] },
});

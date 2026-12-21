import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    hookTimeout: 60000,
    testTimeout: 30000,
  },
});

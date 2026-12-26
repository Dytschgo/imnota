import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['electron/hosted-share-contract.test.ts'],
  },
});

import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 20000,
    setupFiles: ['dotenv/config'],
    // `vitest run --coverage` (CI): coverage of the app code, printed as a
    // summary. The thresholds are a floor that only moves up (docs/ASSURANCE.md,
    // section 7); raise them when coverage grows.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary'],
      thresholds: { statements: 29, lines: 30 },
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.ts', 'src/test/**', 'src/types/**', 'src/**/*.d.ts'],
    },
  },
});

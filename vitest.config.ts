import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['supabase/functions/**/*.test.ts', 'scripts/**/*.test.ts', 'aprile/app/**/*.test.{ts,tsx}'],
    // Só os testes do app usam jsdom; os do Supabase ficam em Node.
    environmentMatchGlobs: [['aprile/app/**', 'jsdom']],
  },
})

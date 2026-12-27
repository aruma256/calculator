import { defineConfig } from 'astro/config';

// アダプタ無し = 完全な静的サイト (dist/ に出力)
export default defineConfig({
  vite: { build: { chunkSizeWarningLimit: 900 } },
});

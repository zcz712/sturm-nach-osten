import { defineConfig } from 'vite';

export default defineConfig({
  // 相对 base：dist 可从任意静态目录/子路径托管（NFR-6）
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    // 大地图 JSON 静态打包（~300KB），不做代码切分
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
  },
});

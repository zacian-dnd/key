import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    target: 'es2022', // top-level await (models load before the scene is built)
  },
  server: { port: 5173, strictPort: true },
});

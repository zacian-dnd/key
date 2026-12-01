import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    target: 'es2022', // top-level await (models load before the scene is built)
    rollupOptions: {
      // the desktop HUD, and the phone remote served by Phone Link
      input: { main: 'src/renderer/index.html', remote: 'src/renderer/remote.html' },
    },
  },
  server: { port: 5173, strictPort: true },
});

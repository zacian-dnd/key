// Bundles the Electron main process (ESM), the preload script (CJS, required by
// sandboxed preloads) and the headless engine sidecar used by the native macOS app.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external: ['electron', '@anthropic-ai/claude-agent-sdk', '@openai/codex-sdk'],
  logLevel: 'info',
};

await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.mjs', format: 'esm' }),
  build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/main/preload.cjs', format: 'cjs' }),
  build({ ...common, entryPoints: ['src/engine/sidecar.ts'], outfile: 'dist/engine/sidecar.mjs', format: 'esm', external: ['@anthropic-ai/claude-agent-sdk', '@openai/codex-sdk'] }),
]);

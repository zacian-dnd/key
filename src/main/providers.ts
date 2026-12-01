import { app } from 'electron';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { type AppSettings, type ClaudeLoginStatus, type LocalModelsResult } from '../shared/events';
import { buildEngineEnv, describeLogin, normalizeBaseUrl } from './env';

export { normalizeBaseUrl, unsupportedTools } from './env';

export function buildEnv(s: AppSettings): Record<string, string | undefined> {
  return buildEngineEnv(s, process.env, `key-hud/${app.getVersion()}`);
}

const require = createRequire(import.meta.url);

/**
 * In a packaged app the SDK's native `claude` binary lives inside
 * app.asar.unpacked (see electron-builder.yml asarUnpack). The SDK would
 * resolve it to the app.asar path, which can't be executed, so we resolve it
 * ourselves and point the SDK at the real file.
 */
export function resolveClaudeBinary(): string | undefined {
  if (!app.isPackaged) return undefined;
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates =
    process.platform === 'linux' ? [`linux-${process.arch}`, `linux-${process.arch}-musl`] : [`${process.platform}-${process.arch}`];
  for (const c of candidates) {
    try {
      const p = require.resolve(`@anthropic-ai/claude-agent-sdk-${c}/claude${ext}`).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
      if (fs.existsSync(p)) return p;
    } catch {
      /* try next */
    }
  }
  return undefined;
}


export async function listLocalModels(baseUrl: string, token?: string): Promise<LocalModelsResult> {
  let base: string;
  try {
    const u = new URL(normalizeBaseUrl(baseUrl));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
    base = u.toString().replace(/\/+$/, '');
  } catch {
    return { ok: false, models: [], error: 'That doesn’t look like a server address (e.g. http://localhost:11434).' };
  }
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const errors: string[] = [];
  try {
    const r = await fetch(`${base}/v1/models`, { headers, signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const j = (await r.json()) as { data?: { id?: string }[] };
      const models = (j.data ?? []).map((m) => m.id).filter((x): x is string => Boolean(x));
      if (models.length) return { ok: true, models };
    } else errors.push(`/v1/models → HTTP ${r.status}`);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  try {
    const r = await fetch(`${base}/api/tags`, { headers, signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const j = (await r.json()) as { models?: { name?: string }[] };
      const models = (j.models ?? []).map((m) => m.name).filter((x): x is string => Boolean(x));
      return { ok: true, models };
    }
  } catch {
    /* not Ollama */
  }
  const refused = errors.some((e) => /ECONNREFUSED|fetch failed/i.test(e));
  return {
    ok: false,
    models: [],
    error: refused ? `Nothing is answering at ${base}. Is your local model server running?` : `Couldn’t list models (${errors.join('; ')}).`,
  };
}

/** Ask the bundled Claude Code engine who it is signed in as. No model request is sent. */
export async function checkClaudeLogin(s: AppSettings): Promise<ClaudeLoginStatus> {
  let release: () => void = () => {};
  const hold = new Promise<void>((r) => (release = r));
  // A prompt stream that never sends anything: we only want the engine's account info.
  async function* idle(): AsyncGenerator<SDKUserMessage> {
    await hold;
  }
  const q = query({
    prompt: idle(),
    options: {
      env: buildEnv({ ...s, provider: 'claude-plan' }),
      cwd: os.homedir(),
      settingSources: [],
      persistSession: false,
      pathToClaudeCodeExecutable: resolveClaudeBinary(),
    },
  });
  try {
    const info = await Promise.race([
      q.accountInfo(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('The Claude engine did not answer in time.')), 20000)),
    ]);
    return describeLogin(info);
  } catch (e) {
    return { signedIn: false, detail: e instanceof Error ? e.message : String(e) };
  } finally {
    release();
    q.close();
  }
}

export { fetchDeepseekBalance, SpendMeter } from './spend';

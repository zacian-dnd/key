import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, ProviderId, PublicSettings, SecretField } from '../shared/events';
import { defaultSkills, sanitizeCrew } from '../shared/crew';

const SECRET_FIELDS: SecretField[] = ['apiKey', 'openaiKey', 'deepseekKey', 'localToken'];
const PROVIDER_IDS: ProviderId[] = ['anthropic', 'claude-plan', 'openai', 'chatgpt', 'deepseek', 'local'];

type Plain = Omit<AppSettings, SecretField>;

interface StoredSettings extends Partial<Plain> {
  /** base64 of safeStorage-encrypted values (OS keychain / DPAPI) */
  secretsEnc?: Partial<Record<SecretField, string>>;
  /** fallback when OS encryption is unavailable */
  secretsPlain?: Partial<Record<SecretField, string>>;
  // v0.1 layout
  apiKeyEnc?: string;
  apiKeyPlain?: string;
}

const DEFAULTS: Plain = {
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  openaiModel: '',
  deepseekModel: 'deepseek-v4-pro',
  localBaseUrl: 'http://localhost:11434',
  localModel: '',
  permissionMode: 'default',
  cwd: os.homedir(),
  voice: false,
  crew: [],
  advisorId: null,
  crewMode: 'single',
  failover: true,
};

function file(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function decrypt(b64: string | undefined): string {
  if (!b64 || !safeStorage.isEncryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(b64, 'base64'));
  } catch {
    return '';
  }
}

let cache: AppSettings | null = null;

export function loadSettings(): AppSettings {
  if (cache) return cache;
  let st: StoredSettings = {};
  try {
    st = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    /* first run */
  }
  const secrets = {} as Record<SecretField, string>;
  for (const f of SECRET_FIELDS) secrets[f] = decrypt(st.secretsEnc?.[f]) || st.secretsPlain?.[f] || '';
  if (!secrets.apiKey) secrets.apiKey = decrypt(st.apiKeyEnc) || st.apiKeyPlain || '';

  cache = {
    provider: st.provider && PROVIDER_IDS.includes(st.provider) ? st.provider : DEFAULTS.provider,
    model: st.model || DEFAULTS.model,
    openaiModel: st.openaiModel ?? DEFAULTS.openaiModel,
    deepseekModel: st.deepseekModel || DEFAULTS.deepseekModel,
    localBaseUrl: st.localBaseUrl || DEFAULTS.localBaseUrl,
    localModel: st.localModel ?? DEFAULTS.localModel,
    permissionMode: st.permissionMode ?? DEFAULTS.permissionMode,
    cwd: st.cwd && fs.existsSync(st.cwd) ? st.cwd : DEFAULTS.cwd,
    voice: st.voice ?? DEFAULTS.voice,
    crew: sanitizeCrew(st.crew, PROVIDER_IDS),
    advisorId: typeof st.advisorId === 'string' ? st.advisorId : null,
    crewMode: st.crewMode === 'advisor' ? 'advisor' : 'single',
    failover: st.failover ?? DEFAULTS.failover,
    ...secrets,
  };
  // First run on a version with crews: start with the engine that was already set up.
  if (!cache.crew.length) {
    cache.crew = [{ id: 'm_lead', provider: cache.provider, model: '', skills: defaultSkills(cache.provider), enabled: true }];
  }
  if (!cache.crew.some((m) => m.id === cache!.advisorId)) cache.advisorId = cache.crew[0].id;
  return cache;
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  cache = next;
  const out: StoredSettings = {};
  const secretsEnc: Partial<Record<SecretField, string>> = {};
  const secretsPlain: Partial<Record<SecretField, string>> = {};
  for (const [k, v] of Object.entries(next) as [keyof AppSettings, unknown][]) {
    if ((SECRET_FIELDS as string[]).includes(k)) {
      const val = v as string;
      if (!val) continue;
      if (safeStorage.isEncryptionAvailable()) secretsEnc[k as SecretField] = safeStorage.encryptString(val).toString('base64');
      else secretsPlain[k as SecretField] = val;
    } else {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  if (Object.keys(secretsEnc).length) out.secretsEnc = secretsEnc;
  if (Object.keys(secretsPlain).length) out.secretsPlain = secretsPlain;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(out, null, 2), { mode: 0o600 });
  return next;
}

export function toPublic(s: AppSettings): PublicSettings {
  const { apiKey, openaiKey, deepseekKey, localToken, ...rest } = s;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey),
    hasOpenaiKey: Boolean(openaiKey),
    hasDeepseekKey: Boolean(deepseekKey),
    hasLocalToken: Boolean(localToken),
    envApiKey: Boolean(process.env.ANTHROPIC_API_KEY),
  };
}

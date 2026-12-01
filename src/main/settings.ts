import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, PublicSettings } from '../shared/events';

interface StoredSettings extends Omit<AppSettings, 'apiKey'> {
  apiKeyEnc?: string; // base64 of safeStorage-encrypted key
  apiKeyPlain?: string; // fallback when OS encryption is unavailable
}

const DEFAULTS: Omit<AppSettings, 'apiKey'> = {
  model: 'claude-opus-5-5',
  permissionMode: 'default',
  cwd: os.homedir(),
  voice: false,
};

function file(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

let cache: AppSettings | null = null;

export function loadSettings(): AppSettings {
  if (cache) return cache;
  let stored: Partial<StoredSettings> = {};
  try {
    stored = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    /* first run */
  }
  let apiKey = '';
  if (stored.apiKeyEnc && safeStorage.isEncryptionAvailable()) {
    try {
      apiKey = safeStorage.decryptString(Buffer.from(stored.apiKeyEnc, 'base64'));
    } catch {
      apiKey = '';
    }
  } else if (stored.apiKeyPlain) {
    apiKey = stored.apiKeyPlain;
  }
  cache = {
    ...DEFAULTS,
    model: stored.model ?? DEFAULTS.model,
    permissionMode: stored.permissionMode ?? DEFAULTS.permissionMode,
    cwd: stored.cwd && fs.existsSync(stored.cwd) ? stored.cwd : DEFAULTS.cwd,
    voice: stored.voice ?? DEFAULTS.voice,
    apiKey,
  };
  return cache;
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  cache = next;
  const { apiKey, ...rest } = next;
  const out: StoredSettings = { ...rest };
  if (apiKey) {
    if (safeStorage.isEncryptionAvailable()) out.apiKeyEnc = safeStorage.encryptString(apiKey).toString('base64');
    else out.apiKeyPlain = apiKey;
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(out, null, 2), { mode: 0o600 });
  return next;
}

export function toPublic(s: AppSettings): PublicSettings {
  const { apiKey, ...rest } = s;
  return { ...rest, hasApiKey: Boolean(apiKey), envApiKey: Boolean(process.env.ANTHROPIC_API_KEY) };
}

// What the engine needs from the app around it: where to keep data, which
// version it is, and how to keep secrets. The Electron app and the headless
// sidecar (used by the native macOS app) each provide one.
import crypto from 'node:crypto';

export interface Host {
  /** Folder for settings, replays, worktrees, skills. */
  userData: string;
  version: string;
  /** node_modules are packed in Electron's app.asar (binaries live in app.asar.unpacked). */
  asar: boolean;
  /** Print the engines' own stderr (dev builds). */
  verbose: boolean;
  encryptionAvailable(): boolean;
  /** Encrypt for settings.json; returns an opaque string. */
  encrypt(plain: string): string;
  /** Undo encrypt(); '' when the value can't be read (another host's format, a lost key). */
  decrypt(stored: string): string;
}

let current: Host | null = null;

export function setHost(h: Host): void {
  current = h;
}

export function host(): Host {
  if (!current) throw new Error('KEY engine: setHost() must run before the engine is used');
  return current;
}

const GCM = 'gcm1:';

/**
 * A host for plain Node. Secrets are sealed with AES-256-GCM under `secretKey`
 * (32 bytes), which the native app keeps in the macOS Keychain and hands over
 * at launch. Without a key, settings.ts falls back to a plaintext entry in its
 * 0600 settings file, exactly as it does under Electron without safeStorage.
 */
export function nodeHost(opts: { userData: string; version: string; secretKey?: Buffer | null; verbose?: boolean }): Host {
  const key = opts.secretKey && opts.secretKey.length === 32 ? opts.secretKey : null;
  return {
    userData: opts.userData,
    version: opts.version,
    asar: false,
    verbose: Boolean(opts.verbose),
    encryptionAvailable: () => key !== null,
    encrypt(plain) {
      if (!key) throw new Error('no secret key');
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return GCM + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
    },
    decrypt(stored) {
      if (!key || !stored.startsWith(GCM)) return '';
      try {
        const raw = Buffer.from(stored.slice(GCM.length), 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        d.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
      } catch {
        return '';
      }
    },
  };
}

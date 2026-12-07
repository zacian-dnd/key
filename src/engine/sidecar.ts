// KEY engine sidecar: the whole engine (src/main/core.ts) with no window,
// driven by the native macOS app over stdio. One JSON object per line.
//
//   app → engine   {"id":1,"method":"getSettings","params":[]}
//                  {"hostReply":7,"result":["/Users/me/project"]}
//   engine → app   {"ready":{"version":"0.2.0","protocol":1}}
//                  {"id":1,"result":{…}}   or   {"id":1,"error":"…"}
//                  {"event":{"kind":"tool_start",…}}
//                  {"host":7,"method":"pick","params":{…}}       (the app replies with hostReply)
//                  {"host":8,"method":"reveal","params":{"path":"…"}}   (no reply)
//
// Environment: KEY_USER_DATA (data folder), KEY_SECRET (base64, 32 bytes, from
// the Keychain), KEY_VERSION, KEY_REMOTE_ASSETS (built phone remote), KEY_VERBOSE.
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { nodeHost, setHost } from '../main/host';
import { fixPathFromLoginShell } from '../main/shellEnv';

export const PROTOCOL = 1;

// stdout belongs to the protocol. Anything else that prints (a library's
// console.log, a stray write) goes to stderr, which the app logs.
const out = process.stdout.write.bind(process.stdout) as (s: string) => boolean;
process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
  (process.stderr.write as (...a: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
console.log = console.error;
console.info = console.error;
console.debug = console.error;

function line(msg: unknown): void {
  out(JSON.stringify(msg) + '\n');
}

function defaultUserData(): string {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'KEY');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'KEY');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'KEY');
}

const here = path.dirname(fileURLToPath(import.meta.url));
const version = process.env.KEY_VERSION || '0.0.0';
const secret = process.env.KEY_SECRET ? Buffer.from(process.env.KEY_SECRET, 'base64') : null;
// the secret is in memory now; keep it away from every engine child process
delete process.env.KEY_SECRET;

fixPathFromLoginShell();
setHost(
  nodeHost({
    userData: process.env.KEY_USER_DATA || defaultUserData(),
    version,
    secretKey: secret,
    verbose: process.env.KEY_VERBOSE === '1',
  }),
);

// Imported after setHost(), in case a module reads the host while it loads.
const { createCore } = await import('../main/core');
const { checkForUpdate } = await import('../main/updates');

let nextHost = 1;
const waiting = new Map<number, (v: unknown) => void>();
function ask<T>(method: string, params: unknown): Promise<T> {
  const id = nextHost++;
  line({ host: id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve as (v: unknown) => void));
}
function tell(method: string, params: unknown): void {
  line({ host: nextHost++, method, params });
}

const core = createCore({
  toUi: (event) => line({ event }),
  pick: (req) => ask<string[] | null>('pick', req),
  reveal: (file) => tell('reveal', { path: file }),
  openFolder: (dir) => tell('openFolder', { path: dir }),
  remoteAssets: process.env.KEY_REMOTE_ASSETS || path.join(here, '../renderer'),
});

/** Extra calls only the native app makes. */
const extra: Record<string, (...a: never[]) => unknown> = {
  /** The app's window is up: read usage, restart Phone Link, look for a newer release. */
  appReady: () => {
    core.ready();
    core.startRemoteIfEnabled();
    if (process.env.KEY_CHECK_UPDATES === '1')
      void checkForUpdate(version).then((u) => {
        if (u) core.send({ kind: 'update', version: u.version, url: u.url });
      });
  },
  ping: () => 'pong',
};

async function dispatch(msg: { id?: number; method?: string; params?: unknown; hostReply?: number; result?: unknown }): Promise<void> {
  if (typeof msg.hostReply === 'number') {
    waiting.get(msg.hostReply)?.(msg.result ?? null);
    waiting.delete(msg.hostReply);
    return;
  }
  if (typeof msg.id !== 'number' || typeof msg.method !== 'string') return;
  const fn = Object.hasOwn(core.handlers, msg.method) ? core.handlers[msg.method] : Object.hasOwn(extra, msg.method) ? extra[msg.method] : null;
  if (!fn) return line({ id: msg.id, error: `Unknown method: ${msg.method}` });
  try {
    const params = Array.isArray(msg.params) ? msg.params : msg.params === undefined ? [] : [msg.params];
    const result = await (fn as (...a: unknown[]) => unknown)(...params);
    line({ id: msg.id, result: result === undefined ? null : result });
  } catch (e) {
    line({ id: msg.id, error: e instanceof Error ? e.message : String(e) });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (raw) => {
  if (!raw.trim()) return;
  let msg: Parameters<typeof dispatch>[0];
  try {
    msg = JSON.parse(raw);
  } catch {
    console.error('KEY engine: ignoring a line that is not JSON');
    return;
  }
  void dispatch(msg);
});

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await core.shutdown();
  } finally {
    process.exit(0);
  }
}
// The app quit (or crashed): stdin closes. Stop the crew and exit.
rl.on('close', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

line({ ready: { version, protocol: PROTOCOL } });

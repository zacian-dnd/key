import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { nodeHost } from '../src/main/host.ts';

test('nodeHost: AES-GCM round trip; wrong key or foreign format reads as empty', () => {
  const key = crypto.randomBytes(32);
  const h = nodeHost({ userData: '/x', version: '1', secretKey: key });
  assert.equal(h.encryptionAvailable(), true);
  const sealed = h.encrypt('sk-ant-secret');
  assert.match(sealed, /^gcm1:/);
  assert.ok(!sealed.includes('secret'));
  assert.equal(h.decrypt(sealed), 'sk-ant-secret');
  assert.notEqual(h.encrypt('same'), h.encrypt('same'), 'fresh IV every time');
  assert.equal(nodeHost({ userData: '/x', version: '1', secretKey: crypto.randomBytes(32) }).decrypt(sealed), '');
  assert.equal(h.decrypt(Buffer.from('an electron safeStorage blob').toString('base64')), '');
  assert.equal(nodeHost({ userData: '/x', version: '1' }).encryptionAvailable(), false);
});

let bundle = '';
let tmp = '';
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'key-sidecar-'));
  bundle = path.join(tmp, 'sidecar.mjs');
  await build({
    entryPoints: ['src/engine/sidecar.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['@anthropic-ai/claude-agent-sdk', '@openai/codex-sdk'],
    nodePaths: [path.resolve('node_modules')],
    logLevel: 'silent',
  });
  // the externals resolve from the repo's node_modules
  fs.symlinkSync(path.resolve('node_modules'), path.join(tmp, 'node_modules'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Drive one sidecar process over its stdio protocol. */
function engine(dataDir: string, secret: string) {
  const p: ChildProcessWithoutNullStreams = spawn(process.execPath, [bundle], {
    env: { ...process.env, KEY_USER_DATA: dataDir, KEY_SECRET: secret, KEY_VERSION: '9.9.9' },
  });
  const lines: Record<string, unknown>[] = [];
  const wake: (() => void)[] = [];
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
      wake.splice(0).forEach((w) => w());
    }
  });
  const next = async (pred: (l: Record<string, unknown>) => boolean) => {
    for (;;) {
      const i = lines.findIndex(pred);
      if (i >= 0) return lines.splice(i, 1)[0];
      await new Promise<void>((r) => wake.push(r));
    }
  };
  let id = 0;
  const call = async (method: string, ...params: unknown[]) => {
    const n = ++id;
    p.stdin.write(JSON.stringify({ id: n, method, params }) + '\n');
    const r = await next((l) => l.id === n);
    if (r.error) throw new Error(String(r.error));
    return r.result as Record<string, unknown>;
  };
  const close = () => {
    p.stdin.end();
    return new Promise((r) => p.on('exit', r));
  };
  return { p, call, next, close };
}

test('sidecar: handshake, calls, host callbacks, sealed keys that survive a restart', async () => {
  const data = fs.mkdtempSync(path.join(tmp, 'data-'));
  const secret = crypto.randomBytes(32).toString('base64');
  const e = engine(data, secret);
  const ready = (await e.next((l) => 'ready' in l)).ready as { version: string; protocol: number };
  assert.deepEqual(ready, { version: '9.9.9', protocol: 1 });
  assert.equal(await e.call('ping'), 'pong');

  const saved = await e.call('saveSettings', { apiKey: 'sk-ant-test-123' });
  assert.equal(saved.hasApiKey, true);
  assert.ok(!JSON.stringify(saved).includes('sk-ant-test-123'), 'secrets never go to the UI');

  // addProject without a folder asks the app to pick one
  const pending = e.call('addProject');
  const ask = await e.next((l) => 'host' in l);
  assert.equal(ask.method, 'pick');
  assert.equal((ask.params as { kind: string }).kind, 'folder');
  e.p.stdin.write(JSON.stringify({ hostReply: ask.host, result: [data] }) + '\n');
  const added = await pending;
  assert.equal((added.projects as unknown[]).length, 1);

  // the diff calls exist; with no mission running there is nothing to show
  assert.equal(await e.call('missionDiff'), null);
  assert.equal(await e.call('checkpointDiff', 'abc1234'), null);

  await assert.rejects(e.call('noSuchMethod'), /Unknown method/);
  await e.close();

  const disk = fs.readFileSync(path.join(data, 'settings.json'), 'utf8');
  assert.match(disk, /gcm1:/);
  assert.ok(!disk.includes('sk-ant-test-123'), 'not stored in plain text');

  const again = engine(data, secret);
  const s = await again.call('getSettings');
  assert.equal(s.hasApiKey, true);
  assert.equal((s.projects as unknown[]).length, 1);
  await again.close();
});

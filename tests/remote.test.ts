import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { isTailscaleIp, keysMatch, newPairingKey, RemoteServer, remoteUrls, slimEvent, type RemoteHandlers } from '../src/main/remote.ts';
import type { HudEvent } from '../src/shared/events.ts';

test('addresses: Tailscale first, then Wi-Fi; loopback ignored', () => {
  assert.equal(isTailscaleIp('100.101.2.3'), true);
  assert.equal(isTailscaleIp('100.200.2.3'), false);
  const urls = remoteUrls(7420, 'abc', {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as os.NetworkInterfaceInfo],
    en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false } as os.NetworkInterfaceInfo],
    tailscale0: [{ address: '100.88.1.2', family: 'IPv4', internal: false } as os.NetworkInterfaceInfo],
  });
  assert.deepEqual(urls.map((u) => [u.kind, u.url]), [
    ['tailscale', 'http://100.88.1.2:7420/#k=abc'],
    ['lan', 'http://192.168.1.20:7420/#k=abc'],
  ]);
  assert.equal(remoteUrls(7420, 'k', {})[0].kind, 'local');
});

test('pairing keys are long, random and compared exactly', () => {
  const a = newPairingKey();
  assert.ok(a.length >= 30);
  assert.notEqual(a, newPairingKey());
  assert.equal(keysMatch(a, a), true);
  assert.equal(keysMatch(a.slice(0, -1) + 'x', a), false);
  assert.equal(keysMatch('', ''), false);
});

test('phones get slim events (no whole files)', () => {
  const e = slimEvent({ kind: 'tool_start', id: '1', agentId: 'root', name: 'Write', op: 'write', target: { kind: 'file', key: 'a', label: 'a' }, input: { content: 'x'.repeat(5000), file_path: '/a' } });
  assert.ok(e.kind === 'tool_start' && (e.input.content as string).length < 500 && e.input.file_path === '/a');
});

function req(port: number, method: string, p: string, opts: { key?: string; body?: unknown } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(opts.key ? { Authorization: `Bearer ${opts.key}` } : {}), 'Content-Type': 'application/json' } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    r.on('error', reject);
    if (opts.body) r.write(JSON.stringify(opts.body));
    r.end();
  });
}

test('the server: auth, lockout, live events, tasks and approvals', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-remote-'));
  fs.writeFileSync(path.join(dir, 'remote.html'), '<html>remote</html>');
  fs.writeFileSync(path.join(os.tmpdir(), 'secret.txt'), 'nope');
  const calls: string[] = [];
  let running = false;
  const handlers: RemoteHandlers = {
    runTask: (p) => {
      calls.push('task:' + p);
      running = true;
    },
    stop: () => calls.push('stop'),
    respond: (id, d) => calls.push(`perm:${id}:${d}`),
    selectProject: async (id) => void calls.push('project:' + id),
    newSession: () => calls.push('new'),
    refreshUsage: () => calls.push('usage'),
    state: () => ({ projects: [{ id: 'p1', name: 'aurora', cwd: '/a' }], activeProjectId: 'p1', running }),
    onClients: (n) => calls.push('clients:' + n),
  };
  const key = newPairingKey();
  const srv = new RemoteServer(dir, handlers);
  const port = 20000 + Math.floor(Math.random() * 20000);
  await srv.start(port, key);
  try {
    // the page is public; the API is not
    assert.equal((await req(port, 'GET', '/')).body, '<html>remote</html>');
    assert.equal((await req(port, 'GET', '/assets/../../secret.txt')).status, 404);
    assert.equal((await req(port, 'POST', '/api/task', { body: { prompt: 'hi' } })).status, 401);

    // a phone connects and gets the snapshot, then live events
    srv.relay({ kind: 'text', agentId: 'root', text: 'earlier' });
    srv.relay({ kind: 'permission_request', requestId: 'r1', toolName: 'Bash', input: { command: 'npm test' }, canRemember: true });
    const got: string[] = [];
    const stream = await new Promise<http.IncomingMessage>((resolve) =>
      http.get({ host: '127.0.0.1', port, path: `/api/events?k=${key}` }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (c: string) => got.push(c));
        resolve(res);
      }),
    );
    await new Promise((r) => setTimeout(r, 150));
    assert.match(got.join(''), /event: snapshot[\s\S]*earlier[\s\S]*npm test/);
    srv.relay({ kind: 'text', agentId: 'root', text: 'live update' });
    await new Promise((r) => setTimeout(r, 100));
    assert.match(got.join(''), /event: hud[\s\S]*live update/);
    assert.ok(calls.includes('clients:1'));

    // commands
    assert.equal((await req(port, 'POST', '/api/task', { key, body: { prompt: 'Build a Blender animation' } })).status, 200);
    assert.equal((await req(port, 'POST', '/api/task', { key, body: { prompt: 'again' } })).status, 409); // already running
    assert.equal((await req(port, 'POST', '/api/permission', { key, body: { requestId: 'r1', decision: 'allow' } })).status, 200);
    assert.equal((await req(port, 'POST', '/api/permission', { key, body: { requestId: 'r1', decision: 'rm -rf' } })).status, 400);
    assert.equal((await req(port, 'POST', '/api/stop', { key })).status, 200);
    assert.deepEqual(calls.filter((c) => !c.startsWith('clients')), ['task:Build a Blender animation', 'perm:r1:allow', 'stop']);

    // rotating the key disconnects phones and old keys stop working
    const fresh = newPairingKey();
    srv.rotate(fresh);
    assert.equal((await req(port, 'POST', '/api/stop', { key })).status, 401);
    assert.equal((await req(port, 'POST', '/api/stop', { key: fresh })).status, 200);

    // ten wrong keys lock the address out
    for (let i = 0; i < 10; i++) await req(port, 'POST', '/api/stop', { key: 'wrong' + i });
    assert.equal((await req(port, 'POST', '/api/stop', { key: fresh })).status, 429);
    stream.destroy();
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true });
  }
});

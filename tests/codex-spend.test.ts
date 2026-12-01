import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { buildCodexEnv, codexLoginMethod, codexSafety, describeCodexLogin, parseDeepseekBalance, spentBetween } from '../src/main/env.ts';
import { fetchDeepseekBalance, SpendMeter } from '../src/main/spend.ts';
import { classifyTool, engineFor, isCodexNotice, unwrapShell, type HudEvent } from '../src/shared/events.ts';

test('openai and chatgpt run on the Codex engine, the rest on Claude Code', () => {
  assert.equal(engineFor('openai'), 'codex');
  assert.equal(engineFor('chatgpt'), 'codex');
  for (const p of ['anthropic', 'claude-plan', 'deepseek', 'local'] as const) assert.equal(engineFor(p), 'claude');
});

test('codex env drops OpenAI/Claude credentials but keeps CODEX_HOME', () => {
  const env = buildCodexEnv({ PATH: '/bin', OPENAI_API_KEY: 'x', OPENAI_BASE_URL: 'y', CODEX_API_KEY: 'z', CODEX_HOME: '/h', ANTHROPIC_API_KEY: 'a', CLAUDECODE: '1', U: undefined });
  assert.deepEqual(env, { PATH: '/bin', CODEX_HOME: '/h' });
});

test('autonomy maps onto the Codex sandbox', () => {
  assert.deepEqual(codexSafety('plan'), { sandboxMode: 'read-only', networkAccessEnabled: false });
  assert.deepEqual(codexSafety('default'), { sandboxMode: 'workspace-write', networkAccessEnabled: false });
  assert.deepEqual(codexSafety('acceptEdits'), { sandboxMode: 'workspace-write', networkAccessEnabled: false });
  assert.deepEqual(codexSafety('bypassPermissions'), { sandboxMode: 'danger-full-access', networkAccessEnabled: true });
  assert.equal(codexLoginMethod('chatgpt'), 'chatgpt');
  assert.equal(codexLoginMethod('openai'), 'api');
});

test('codex login status is interpreted correctly', () => {
  assert.equal(describeCodexLogin('Logged in using ChatGPT\n', 0).signedIn, true);
  assert.equal(describeCodexLogin('WARNING: x\nNot logged in\n', 1).signedIn, false);
  const api = describeCodexLogin('API key configured - sk-***\n', 0);
  assert.equal(api.signedIn, false);
  assert.match(api.detail, /API key/);
});

test('codex shell wrappers are unwrapped so commands map onto the file graph', () => {
  assert.equal(unwrapShell(`/bin/bash -lc 'cat src/a.ts'`), 'cat src/a.ts');
  assert.equal(unwrapShell(`bash -lc "rg foo src"`), 'rg foo src');
  assert.equal(unwrapShell('zsh -c "ls -la"'), 'ls -la');
  assert.equal(unwrapShell('npm test'), 'npm test');
  assert.equal(classifyTool('Bash', { command: unwrapShell(`/bin/bash -lc 'cat src/a.ts'`) }, '/p').target.key, 'src/a.ts');
});

test('recoverable codex messages become notices, real errors stay errors', () => {
  assert.equal(isCodexNotice('Reconnecting... 2/5 (unexpected status 404)'), true);
  assert.equal(isCodexNotice('Falling back from WebSockets to HTTPS transport.'), true);
  assert.equal(isCodexNotice('Model metadata for `x` not found.'), true);
  assert.equal(isCodexNotice('unexpected status 401 Unauthorized'), false);
});

test('deepseek balance parsing handles strings, numbers and currency choice', () => {
  assert.deepEqual(
    parseDeepseekBalance({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '0.00' }, { currency: 'USD', total_balance: '12.3456' }] }),
    { currency: 'USD', total: 12.3456 },
  );
  assert.deepEqual(parseDeepseekBalance({ balance_infos: [{ currency: 'CNY', total_balance: 88.5 }] }), { currency: 'CNY', total: 88.5 });
  assert.equal(parseDeepseekBalance({}), null);
  assert.equal(spentBetween({ currency: 'USD', total: 10 }, { currency: 'USD', total: 9.87655 }), 0.1235);
  assert.equal(spentBetween({ currency: 'USD', total: 10 }, { currency: 'USD', total: 10.5 }), 0); // top-up
  assert.equal(spentBetween({ currency: 'USD', total: 10 }, { currency: 'CNY', total: 1 }), 0);
});

test('fetchDeepseekBalance calls GET /user/balance with the bearer key', async () => {
  let seen = { url: '', auth: '' };
  const server = http.createServer((req, res) => {
    seen = { url: req.url ?? '', auth: req.headers.authorization ?? '' };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '4.20', granted_balance: '0', topped_up_balance: '4.20' }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const b = await fetchDeepseekBalance('sk-ds', `http://127.0.0.1:${port}`);
  server.close();
  assert.deepEqual(seen, { url: '/user/balance', auth: 'Bearer sk-ds' });
  assert.deepEqual(b, { currency: 'USD', total: 4.2 });
});

test('SpendMeter reports live spend from balance readings', async () => {
  const readings = [10, 9.99, 9.95, 9.9];
  const events: HudEvent[] = [];
  const meter = new SpendMeter((e) => events.push(e), async () => ({ currency: 'USD', total: readings.shift() ?? 9.9 }));
  await meter.begin('k', 10_000);
  await meter.poll();
  await meter.poll();
  meter.stop();
  const spends = events.filter((e) => e.kind === 'spend').map((e) => (e as { amount: number }).amount);
  assert.deepEqual(spends, [0, 0.01, 0.05]);
  // a new key (different account) starts a fresh baseline
  await meter.begin('other', 10_000);
  meter.stop();
  assert.equal((events.at(-1) as { amount: number }).amount, 0);
});

test('SpendMeter warns once and keeps going when the balance can’t be read', async () => {
  const events: HudEvent[] = [];
  const meter = new SpendMeter((e) => events.push(e), async () => {
    throw new Error('offline');
  });
  await meter.begin('k', 10_000);
  await meter.begin('k', 10_000);
  meter.stop();
  assert.equal(events.filter((e) => e.kind === 'error').length, 1);
});

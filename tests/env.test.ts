import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEngineEnv, normalizeBaseUrl, unsupportedTools } from '../src/main/env.ts';
import type { AppSettings } from '../src/shared/events.ts';

const base: AppSettings = {
  provider: 'anthropic',
  apiKey: 'sk-ant-saved',
  model: 'claude-opus-5-5',
  openaiKey: 'sk-openai',
  openaiModel: '',
  deepseekKey: 'sk-deepseek',
  deepseekModel: 'deepseek-v4-pro',
  localBaseUrl: 'http://localhost:11434/v1/',
  localModel: 'qwen3-coder',
  localToken: '',
  permissionMode: 'default',
  cwd: '/tmp',
  voice: false,
};

// What a shell inside another Claude Code session (or a cloud sandbox) looks like.
const parent = {
  PATH: '/usr/bin',
  HOME: '/home/me',
  ANTHROPIC_API_KEY: 'sk-ant-from-shell',
  ANTHROPIC_BASE_URL: 'https://somewhere-else.example',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-from-shell',
  CLAUDECODE: '1',
  CLAUDE_CODE_REMOTE: 'true',
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  CLAUDE_SESSION_INGRESS_TOKEN_FILE: '/secret',
  CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe',
};

const env = (over: Partial<AppSettings>) => buildEngineEnv({ ...base, ...over }, parent, 'key-hud/test');
const leaked = (e: Record<string, string | undefined>) =>
  Object.keys(e).filter((k) => /^(CLAUDECODE|CLAUDE_CODE_REMOTE|CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST|CLAUDE_SESSION_)/.test(k));

test('every provider drops inherited session/routing variables but keeps the basics', () => {
  for (const provider of ['anthropic', 'claude-plan', 'deepseek', 'local'] as const) {
    const e = env({ provider });
    assert.deepEqual(leaked(e), [], provider);
    assert.equal(e.PATH, '/usr/bin');
    assert.equal(e.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Git\\bin\\bash.exe');
    assert.equal(e.CLAUDE_AGENT_SDK_CLIENT_APP, 'key-hud/test');
    assert.notEqual(e.ANTHROPIC_BASE_URL, 'https://somewhere-else.example', provider);
  }
});

test('anthropic uses the saved key, falling back to the shell key', () => {
  assert.equal(env({}).ANTHROPIC_API_KEY, 'sk-ant-saved');
  assert.equal(env({ apiKey: '' }).ANTHROPIC_API_KEY, 'sk-ant-from-shell');
  assert.equal(env({}).CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(env({}).ANTHROPIC_BASE_URL, undefined);
});

test('claude plan sends no API key, so the engine uses its own Claude sign-in', () => {
  const e = env({ provider: 'claude-plan' });
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(e.ANTHROPIC_BASE_URL, undefined);
  assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-from-shell'); // the user's own setup-token, passed through untouched
});

test('deepseek points at DeepSeek with its own key and model, and never carries Claude credentials', () => {
  const e = env({ provider: 'deepseek' });
  assert.equal(e.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(e.ANTHROPIC_AUTH_TOKEN, 'sk-deepseek');
  assert.equal(e.ANTHROPIC_MODEL, 'deepseek-v4-pro');
  assert.equal(e.CLAUDE_CODE_SUBAGENT_MODEL, 'deepseek-v4-pro');
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, undefined);
});

test('local points every model tier at the local model and normalizes the URL', () => {
  const e = env({ provider: 'local' });
  assert.equal(e.ANTHROPIC_BASE_URL, 'http://localhost:11434');
  assert.equal(e.ANTHROPIC_AUTH_TOKEN, 'local');
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'])
    assert.equal(e[k], 'qwen3-coder', k);
  assert.equal(env({ provider: 'local', localToken: 'tok' }).ANTHROPIC_AUTH_TOKEN, 'tok');
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, undefined);
});

test('helpers', () => {
  assert.equal(normalizeBaseUrl(' http://127.0.0.1:1234/v1/ '), 'http://127.0.0.1:1234');
  assert.deepEqual(unsupportedTools({ provider: 'local' }), ['WebSearch']);
  assert.deepEqual(unsupportedTools({ provider: 'claude-plan' }), []);
});

test('sign-in check only counts real Claude plans', async () => {
  const { describeLogin } = await import('../src/main/env.ts');
  assert.equal(describeLogin({ subscriptionType: 'Claude API' }).signedIn, false);
  assert.equal(describeLogin({}).signedIn, false);
  assert.equal(describeLogin({ subscriptionType: 'max', apiKeySource: 'ANTHROPIC_API_KEY' }).signedIn, false);
  assert.deepEqual(describeLogin({ subscriptionType: 'max', email: 'a@b.c' }), { signedIn: true, detail: 'Max plan · a@b.c' });
  assert.equal(describeLogin({ subscriptionType: 'Claude Pro' }).detail, 'Pro plan');
});

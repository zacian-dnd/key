import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTool, relPath } from '../src/shared/events.ts';

const cwd = '/Users/me/proj';
const bash = (command: string) => classifyTool('Bash', { command }, cwd);

test('relPath keeps paths inside the project relative', () => {
  assert.equal(relPath('/Users/me/proj/src/a.ts', cwd), 'src/a.ts');
  assert.equal(relPath('/Users/me/proj', cwd), '.');
  assert.equal(relPath('src/a.ts', cwd), 'src/a.ts');
  assert.equal(relPath('/etc/hosts', cwd), '~ext/etc/hosts');
  assert.equal(relPath('C:\\Users\\me\\proj\\src\\a.ts', 'C:\\Users\\me\\proj'), 'src/a.ts');
});

test('file tools target file nodes', () => {
  assert.deepEqual(classifyTool('Read', { file_path: '/Users/me/proj/src/a.ts' }, cwd).target.key, 'src/a.ts');
  assert.equal(classifyTool('Edit', { file_path: '/Users/me/proj/x.md' }, cwd).op, 'write');
  assert.equal(classifyTool('Grep', { pattern: 'foo', path: '/Users/me/proj/src' }, cwd).target.key, 'src');
});

test('simple shell reads and searches map onto the file graph', () => {
  assert.deepEqual([bash('cat src/a.ts').op, bash('cat src/a.ts').target.key], ['read', 'src/a.ts']);
  assert.deepEqual([bash('head -n 20 /Users/me/proj/README.md').op, bash('head -n 20 /Users/me/proj/README.md').target.key], ['read', 'README.md']);
  assert.deepEqual([bash('ls -la').op, bash('ls -la').target.kind], ['search', 'dir']);
  assert.equal(bash('find src -name "*.ts"').target.key, 'src');
  assert.equal(bash('rg useTheme src').target.key, 'src');
  assert.equal(bash('grep -rn foo .').target.key, '.');
  assert.equal(bash('rg "use theme" src').target.key, 'src');
  assert.equal(bash('du -sh src').target.key, 'src');
  assert.equal(bash('find . -name x').target.key, '.');
  assert.deepEqual([bash("printf 'hi' > notes.txt && cat notes.txt").op, bash("printf 'hi' > notes.txt").target.key], ['write', 'notes.txt']);
});

test('other shell commands stay command nodes', () => {
  for (const c of ['npm test', 'git status', 'sed -i s/a/b/ file.txt', 'python3 -m pytest', 'echo hi 2>&1', 'make > /dev/null']) {
    assert.equal(bash(c).target.kind, 'command', c);
  }
});

test('mcp and web tools go to their hubs', () => {
  assert.equal(classifyTool('mcp__github__create_issue', {}, cwd).target.key, 'mcp:github');
  assert.equal(classifyTool('WebFetch', { url: 'https://example.com/a' }, cwd).target.key, 'web:example.com');
});

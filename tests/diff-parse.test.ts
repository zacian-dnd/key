import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDiff } from '../src/renderer/hud/diff-parse.ts';

test('empty input', () => {
  assert.deepEqual(parseDiff(''), { files: [], truncated: false });
});

test('multiple files, hunks and line numbers', () => {
  const raw = [
    'diff --git a/a.ts b/a.ts',
    'index 1..2 100644',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -1,3 +1,3 @@ fn',
    ' one',
    '-two',
    '+TWO',
    ' three',
    '@@ -10,2 +10,3 @@',
    ' x',
    '+y',
    ' z',
    'diff --git a/b.ts b/b.ts',
    '--- a/b.ts',
    '+++ b/b.ts',
    '@@ -5 +5 @@',
    '--- removed dashes',
    '+++ added pluses',
    '',
  ].join('\n');
  const { files, truncated } = parseDiff(raw);
  assert.equal(truncated, false);
  assert.equal(files.length, 2);
  const a = files[0];
  assert.equal(a.path, 'a.ts');
  assert.equal(a.status, 'modified');
  assert.equal(a.adds, 2);
  assert.equal(a.dels, 1);
  const del = a.lines.find((l) => l.kind === 'del')!;
  assert.equal(del.oldNo, 2);
  assert.equal(del.newNo, undefined);
  const add = a.lines.find((l) => l.kind === 'add')!;
  assert.equal(add.newNo, 2);
  const y = a.lines.find((l) => l.text === 'y')!;
  assert.equal(y.newNo, 11);
  assert.equal(a.lines.filter((l) => l.kind === 'hunk').length, 2);
  assert.equal(files[1].adds, 1);
  assert.equal(files[1].dels, 1);
  assert.equal(files[1].lines[1].text, '-- removed dashes');
});

test('new and deleted files', () => {
  const raw = [
    'diff --git a/n.txt b/n.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/n.txt',
    '@@ -0,0 +1,2 @@',
    '+a',
    '+b',
    'diff --git a/d.txt b/d.txt',
    'deleted file mode 100644',
    '--- a/d.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-gone',
  ].join('\n');
  const { files } = parseDiff(raw);
  assert.equal(files[0].status, 'added');
  assert.equal(files[0].adds, 2);
  assert.equal(files[1].status, 'deleted');
  assert.equal(files[1].path, 'd.txt');
  assert.equal(files[1].dels, 1);
});

test('rename with similarity', () => {
  const raw = [
    'diff --git a/old.ts b/new.ts',
    'similarity index 90%',
    'rename from old.ts',
    'rename to new.ts',
    '--- a/old.ts',
    '+++ b/new.ts',
    '@@ -1 +1 @@',
    '-x',
    '+y',
  ].join('\n');
  const { files } = parseDiff(raw);
  assert.equal(files.length, 1);
  assert.equal(files[0].status, 'renamed');
  assert.equal(files[0].path, 'new.ts');
  assert.equal(files[0].oldPath, 'old.ts');
  assert.equal(files[0].adds, 1);
  assert.ok(files[0].lines.some((l) => l.kind === 'meta' && l.text.includes('90%')));
});

test('pure rename without hunks', () => {
  const raw = 'diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n';
  const { files } = parseDiff(raw);
  assert.equal(files[0].status, 'renamed');
  assert.equal(files[0].path, 'b');
});

test('binary files', () => {
  const raw = 'diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n';
  const { files } = parseDiff(raw);
  assert.equal(files[0].status, 'binary');
  assert.equal(files[0].adds, 0);
  assert.equal(files[0].lines[0].kind, 'meta');
});

test('no newline marker and CRLF', () => {
  const raw = 'diff --git a/a b/a\r\n--- a/a\r\n+++ b/a\r\n@@ -1 +1 @@\r\n-old\r\n\\ No newline at end of file\r\n+new\r\n\\ No newline at end of file\r\n';
  const { files } = parseDiff(raw);
  const f = files[0];
  assert.equal(f.path, 'a');
  assert.deepEqual(f.lines.map((l) => l.kind), ['hunk', 'del', 'meta', 'add', 'meta']);
  assert.equal(f.lines[1].text, 'old');
  assert.equal(f.lines[3].text, 'new');
});

test('truncation marker', () => {
  const raw = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n… (diff truncated at 60000 characters)';
  const { files, truncated } = parseDiff(raw);
  assert.equal(truncated, true);
  assert.equal(files[0].lines.length, 3);
});

// Git checkpoints: every mission runs on its own branch in its own worktree,
// with a commit after every step. The user's working folder is only touched
// when a mission is applied.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { Checkpoint } from '../shared/missions.ts';
export type { Checkpoint };

/** A mission's isolated workspace. */
export interface Workspace {
  /** Worktree folder the agents work in. */
  path: string;
  branch: string;
  /** Commit the mission started from. */
  base: string;
  /** Branch it will be applied to (or the commit, when the repo was on a detached HEAD). */
  baseBranch: string;
  /** The user's project folder (main worktree). */
  repo: string;
}

export class GitError extends Error {
  readonly stderr: string;
  constructor(message: string, stderr = '') {
    super(message);
    this.stderr = stderr;
  }
}

export function git(cwd: string, args: string[], opts: { allowFail?: boolean; timeoutMs?: number; input?: string } = {}): Promise<{ out: string; err: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1) : 0;
        if (code !== 0 && !opts.allowFail) return reject(new GitError(`git ${args[0]} failed: ${String(stderr || error?.message).trim().split('\n').slice(-3).join(' ')}`, String(stderr)));
        resolve({ out: String(stdout), err: String(stderr), code });
      },
    );
    if (opts.input !== undefined) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(opts.input);
    }
  });
}

/** Commit identity: commits are labelled with the agent that made them. */
function who(author: string): string[] {
  const name = author.replace(/[<>\n]/g, '').slice(0, 80) || 'KEY';
  return ['-c', `user.name=KEY · ${name}`, '-c', 'user.email=key@localhost', '-c', 'commit.gpgsign=false'];
}

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'mission'
  );
}

export async function gitAvailable(): Promise<boolean> {
  try {
    await git(process.cwd(), ['--version']);
    return true;
  } catch {
    return false;
  }
}

export interface RepoStatus {
  git: boolean;
  isRepo: boolean;
  hasCommits: boolean;
  branch: string;
}

export async function repoStatus(cwd: string): Promise<RepoStatus> {
  if (!(await gitAvailable())) return { git: false, isRepo: false, hasCommits: false, branch: '' };
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFail: true });
  if (inside.code !== 0 || inside.out.trim() !== 'true') return { git: true, isRepo: false, hasCommits: false, branch: '' };
  const head = await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true });
  const br = await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true });
  return { git: true, isRepo: true, hasCommits: head.code === 0, branch: br.out.trim() };
}

/** Make a folder a git repository with a first commit (used by the "turn on checkpoints" button). */
export async function initRepo(cwd: string, maxFiles = 20000): Promise<void> {
  const st = await repoStatus(cwd);
  if (!st.git) throw new GitError('git is not installed on this computer.');
  if (!st.isRepo) await git(cwd, ['init', '-q']);
  if (!st.hasCommits) {
    if (!fs.existsSync(path.join(cwd, '.gitignore'))) {
      fs.writeFileSync(path.join(cwd, '.gitignore'), ['node_modules/', '.venv/', 'venv/', '__pycache__/', 'dist/', 'build/', '.DS_Store', '*.log', ''].join('\n'));
    }
    const files = await git(cwd, ['ls-files', '--others', '--exclude-standard']);
    const count = files.out.split('\n').filter(Boolean).length;
    if (count > maxFiles) throw new GitError(`This folder has ${count} files — too many to checkpoint automatically. Add a .gitignore first.`);
    await git(cwd, ['add', '-A']);
    await git(cwd, [...who('setup'), 'commit', '-q', '--allow-empty', '-m', 'KEY: first checkpoint']);
  }
}

/** Big folders that are git-ignored (dependencies, virtualenvs): shared into the worktree instead of reinstalled. */
const SHARED_DIRS = ['node_modules', '.venv', 'venv', 'vendor', '.yarn'];
/** Ignored local config the project needs to run (copied, never committed). */
const LOCAL_FILES = /^\.env(\..+)?$/;

/** Files the user changed but hasn't committed (modified, added, deleted, untracked). */
async function dirtyFiles(repo: string): Promise<{ changed: string[]; deleted: string[] }> {
  const r = await git(repo, ['status', '--porcelain', '-z', '--untracked-files=all']);
  const parts = r.out.split('\0');
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const x = e[0];
    const y = e[1];
    const file = e.slice(3);
    if (x === 'R' || x === 'C') {
      changed.push(file);
      if (x === 'R') deleted.push(parts[i + 1]);
      i++;
    } else if (x === 'D' || y === 'D') deleted.push(file);
    else changed.push(file);
  }
  return { changed, deleted };
}

/** Bring the user's uncommitted work into the worktree, so agents see the folder as it is now. */
async function carryOver(repo: string, wt: string, maxFiles = 3000): Promise<number> {
  const { changed, deleted } = await dirtyFiles(repo);
  if (changed.length + deleted.length > maxFiles) return 0;
  for (const f of changed) {
    const src = path.join(repo, f);
    const dst = path.join(wt, f);
    try {
      const st = fs.lstatSync(src);
      if (st.isDirectory()) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.rmSync(dst, { force: true });
      if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), dst);
      else fs.copyFileSync(src, dst);
    } catch {
      /* vanished meanwhile */
    }
  }
  for (const f of deleted) fs.rmSync(path.join(wt, f), { force: true });
  return changed.length + deleted.length;
}

/** Share ignored dependency folders and copy ignored .env files, so builds and tests work in the worktree. */
async function linkLocalStuff(repo: string, wt: string): Promise<void> {
  const common = (await git(repo, ['rev-parse', '--git-common-dir'])).out.trim();
  const excludeFile = path.resolve(repo, common, 'info', 'exclude');
  let exclude = '';
  try {
    exclude = fs.readFileSync(excludeFile, 'utf8');
  } catch {
    /* none yet */
  }
  const add: string[] = [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(repo);
  } catch {
    return;
  }
  for (const name of entries) {
    const shared = SHARED_DIRS.includes(name);
    if (!shared && !LOCAL_FILES.test(name)) continue;
    const src = path.join(repo, name);
    const dst = path.join(wt, name);
    if (fs.existsSync(dst)) continue;
    // only things the project itself ignores
    if ((await git(repo, ['check-ignore', '-q', name], { allowFail: true })).code !== 0) continue;
    try {
      if (shared) {
        if (!fs.statSync(src).isDirectory()) continue;
        fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
        // a symlink isn't a directory to git, so "node_modules/" patterns don't cover it
        if (!exclude.split(/\r?\n/).includes(`/${name}`)) add.push(`/${name}`);
      } else if (fs.statSync(src).isFile()) fs.copyFileSync(src, dst);
    } catch {
      /* best effort */
    }
  }
  if (add.length) {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    fs.appendFileSync(excludeFile, `${exclude && !exclude.endsWith('\n') ? '\n' : ''}# KEY mission worktrees share these\n${add.join('\n')}\n`);
  }
}

/**
 * Start a mission: a new branch from the current HEAD, checked out in its own
 * worktree. Uncommitted changes in the project folder are carried over as a
 * first "snapshot" commit, which becomes the mission's base — so the mission's
 * diff (and review) only shows what the agents did.
 */
export async function startMission(repo: string, worktreesDir: string, missionId: string, title: string): Promise<Workspace> {
  const st = await repoStatus(repo);
  if (!st.isRepo || !st.hasCommits) throw new GitError('Checkpoints need a git repository with at least one commit.');
  const head = (await git(repo, ['rev-parse', 'HEAD'])).out.trim();
  const branch = `key/${missionId}-${slug(title)}`;
  const wt = path.join(worktreesDir, missionId);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  await git(repo, ['worktree', 'add', '-q', '-b', branch, wt, head]);
  await linkLocalStuff(repo, wt).catch(() => {});
  let base = head;
  if (await carryOver(repo, wt)) {
    const snap = await commitAll({ path: wt }, 'Snapshot of your uncommitted changes', 'you');
    if (snap) base = snap.sha;
  }
  return { path: wt, branch, base, baseBranch: st.branch || head, repo };
}

/** Commit everything in a worktree. Returns null when there was nothing to commit. */
export async function commitAll(ws: Pick<Workspace, 'path'>, message: string, author: string): Promise<Checkpoint | null> {
  await git(ws.path, ['add', '-A']);
  const staged = await git(ws.path, ['diff', '--cached', '--quiet'], { allowFail: true });
  if (staged.code === 0) return null;
  const msg = message.replace(/\s+/g, ' ').trim().slice(0, 200) || 'checkpoint';
  await git(ws.path, [...who(author), 'commit', '-q', '--no-verify', '-m', msg]);
  const sha = (await git(ws.path, ['rev-parse', 'HEAD'])).out.trim();
  return { sha, message: msg, author: `KEY · ${author}`, time: Date.now() };
}

/** The mission's checkpoints, oldest first. */
export async function checkpoints(ws: Workspace): Promise<Checkpoint[]> {
  const r = await git(ws.path, ['log', '--reverse', '--format=%H%x1f%an%x1f%at%x1f%s', `${ws.base}..HEAD`]);
  return r.out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, author, at, message] = l.split('\x1f');
      return { sha, author, time: Number(at) * 1000, message };
    });
}

/** What the mission changed, relative to where it started. */
export async function missionDiff(ws: Workspace, maxChars = 60000): Promise<{ diff: string; stat: string; files: string[] }> {
  const stat = (await git(ws.path, ['diff', '--stat', `${ws.base}..HEAD`])).out.trim();
  const names = (await git(ws.path, ['diff', '--name-only', `${ws.base}..HEAD`])).out.split('\n').filter(Boolean);
  let diff = (await git(ws.path, ['diff', `${ws.base}..HEAD`])).out;
  if (diff.length > maxChars) diff = diff.slice(0, maxChars) + `\n… (diff truncated at ${maxChars} characters)`;
  return { diff, stat, files: names };
}

/** What one checkpoint (commit) changed. */
export async function commitDiff(ws: Workspace, sha: string, maxChars = 60000): Promise<{ diff: string; stat: string; files: string[] }> {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new GitError('Not a checkpoint id.');
  const stat = (await git(ws.path, ['show', '--format=', '--stat', sha])).out.trim();
  const names = (await git(ws.path, ['show', '--format=', '--name-only', sha])).out.split('\n').filter(Boolean);
  let diff = (await git(ws.path, ['show', '--format=', sha])).out;
  if (diff.length > maxChars) diff = diff.slice(0, maxChars) + `\n… (diff truncated at ${maxChars} characters)`;
  return { diff, stat, files: names };
}

/** Roll the mission back to a checkpoint (or to where it started). */
export async function rollback(ws: Workspace, sha: string): Promise<void> {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new GitError('Not a checkpoint id.');
  await git(ws.path, ['reset', '-q', '--hard', sha]);
  await git(ws.path, ['clean', '-q', '-fd']);
}

/**
 * Apply a mission to the user's folder. A clean folder gets a real merge of the
 * mission branch; a folder with uncommitted changes gets the mission's changes
 * as a patch on top (left uncommitted), so nothing of the user's is touched.
 */
export async function applyMission(ws: Workspace, title: string): Promise<{ ok: boolean; conflicts: string[]; message: string; merged: boolean }> {
  const st = await repoStatus(ws.repo);
  if (st.branch && st.branch !== ws.baseBranch) {
    return { ok: false, conflicts: [], merged: false, message: `Your project folder is on branch “${st.branch}”, but this mission started from “${ws.baseBranch}”. Switch back to apply it.` };
  }
  const dirty = (await git(ws.repo, ['status', '--porcelain', '--untracked-files=all'])).out.trim() !== '';
  if (dirty) {
    const patch = (await git(ws.path, ['diff', '--binary', ws.base, 'HEAD'])).out;
    if (!patch.trim()) return { ok: true, conflicts: [], merged: false, message: 'Nothing to apply.' };
    const check = await git(ws.repo, ['apply', '--check', '--whitespace=nowarn'], { allowFail: true, input: patch });
    if (check.code !== 0) {
      const conflicts = [...new Set([...check.err.matchAll(/(?:patch failed|already exists in working directory|does not exist in index|No such file or directory):?\s*([^\s:]+)/g)].map((m) => m[1]))];
      return {
        ok: false,
        conflicts,
        merged: false,
        message: `Your folder changed in the same places${conflicts.length ? `: ${conflicts.join(', ')}` : ''}. Commit or stash your own changes and press APPLY again.`,
      };
    }
    await git(ws.repo, ['apply', '--whitespace=nowarn'], { input: patch });
    return { ok: true, conflicts: [], merged: false, message: 'Applied as uncommitted changes, because your folder had uncommitted work of its own.' };
  }
  const r = await git(ws.repo, [...who('apply'), 'merge', '--no-ff', '-m', `KEY mission: ${title}`.slice(0, 200), ws.branch], { allowFail: true });
  if (r.code === 0) return { ok: true, conflicts: [], merged: true, message: 'Applied.' };
  const conflicts = (await git(ws.repo, ['diff', '--name-only', '--diff-filter=U'], { allowFail: true })).out.split('\n').filter(Boolean);
  await git(ws.repo, ['merge', '--abort'], { allowFail: true });
  return {
    ok: false,
    conflicts,
    merged: false,
    message: conflicts.length ? `Your folder changed in the same places: ${conflicts.join(', ')}.` : (r.err || r.out).trim().split('\n').slice(-2).join(' '),
  };
}

/** Worker worktrees left behind by an interrupted mission (KEY quit mid-delegation). */
async function removeStrayForks(ws: Workspace, dropBranches: boolean): Promise<void> {
  const list = (await git(ws.repo, ['worktree', 'list', '--porcelain'], { allowFail: true })).out;
  for (const line of list.split('\n')) {
    const wt = line.startsWith('worktree ') ? line.slice(9).trim() : '';
    if (!wt.startsWith(`${ws.path}--`)) continue;
    await git(ws.repo, ['worktree', 'remove', '--force', wt], { allowFail: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
  if (dropBranches) {
    const br = (await git(ws.repo, ['branch', '--list', '--format=%(refname:short)', `${ws.branch}--*`], { allowFail: true })).out.split('\n').filter(Boolean);
    for (const b of br) await git(ws.repo, ['branch', '-D', b], { allowFail: true });
  }
}

/** Throw a mission away: remove its worktree and branch. */
export async function discardMission(ws: Workspace): Promise<void> {
  await removeStrayForks(ws, true);
  await git(ws.repo, ['worktree', 'remove', '--force', ws.path], { allowFail: true });
  await git(ws.repo, ['branch', '-D', ws.branch], { allowFail: true });
  fs.rmSync(ws.path, { recursive: true, force: true });
  await git(ws.repo, ['worktree', 'prune'], { allowFail: true });
}

/** After applying: drop the worktree but keep the branch, so the history stays reachable. */
export async function closeWorktree(ws: Workspace): Promise<void> {
  await removeStrayForks(ws, false);
  await git(ws.repo, ['worktree', 'remove', '--force', ws.path], { allowFail: true });
  fs.rmSync(ws.path, { recursive: true, force: true });
  await git(ws.repo, ['worktree', 'prune'], { allowFail: true });
}

/** A side worktree for a parallel worker, branched from the mission's current state. */
export async function forkWorkspace(ws: Workspace, name: string): Promise<Workspace> {
  const head = (await git(ws.path, ['rev-parse', 'HEAD'])).out.trim();
  const branch = `${ws.branch}--${slug(name)}`;
  const wt = `${ws.path}--${slug(name)}`;
  await git(ws.repo, ['worktree', 'add', '-q', '-b', branch, wt, head]);
  await linkLocalStuff(ws.repo, wt).catch(() => {});
  return { path: wt, branch, base: head, baseBranch: ws.branch, repo: ws.repo };
}

/** Merge a worker's side branch back into the mission. On conflict nothing changes and the files are reported. */
export async function mergeFork(ws: Workspace, fork: Workspace, author: string): Promise<{ ok: boolean; conflicts: string[] }> {
  const r = await git(ws.path, [...who(author), 'merge', '--no-ff', '-m', `Merge ${author}'s work`.slice(0, 200), fork.branch], { allowFail: true });
  if (r.code === 0) {
    await closeWorktree(fork);
    await git(ws.repo, ['branch', '-D', fork.branch], { allowFail: true });
    return { ok: true, conflicts: [] };
  }
  const conflicts = (await git(ws.path, ['diff', '--name-only', '--diff-filter=U'], { allowFail: true })).out.split('\n').filter(Boolean);
  await git(ws.path, ['merge', '--abort'], { allowFail: true });
  await closeWorktree(fork); // the branch stays so the work isn't lost
  return { ok: false, conflicts };
}

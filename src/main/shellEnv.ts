import { execFileSync } from 'node:child_process';

/**
 * Apps launched from the macOS Dock/Finder (and some Linux launchers) get a
 * minimal PATH, so the agent's Bash tool can't find git, node, brew tools...
 * Ask the user's login shell for its PATH once at startup.
 */
export function fixPathFromLoginShell(): void {
  if (process.platform === 'win32') return;
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  try {
    const out = execFileSync(shell, ['-ilc', 'printf "__KEY_PATH__%s__KEY_PATH__" "$PATH"'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(/__KEY_PATH__(.*)__KEY_PATH__/);
    if (m && m[1]) process.env.PATH = m[1];
  } catch {
    // keep existing PATH, but make sure common locations are present
    const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
    const have = new Set((process.env.PATH || '').split(':'));
    process.env.PATH = [...(process.env.PATH ? [process.env.PATH] : []), ...extra.filter((p) => !have.has(p))].join(':');
  }
}

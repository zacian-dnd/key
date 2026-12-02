// Tell the user when a newer KEY is on the GitHub Releases page. Only asks
// GitHub's public API for the latest release; sends nothing about the user.
export const RELEASES_REPO = 'zacian-dnd/key';

/** a > b for versions like "0.2.1" / "v0.2.1" (pre-release suffixes ignored). */
export function newer(a: string, b: string): boolean {
  const parse = (v: string) => v.replace(/^v/, '').split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export interface UpdateInfo {
  version: string;
  url: string;
}

export async function checkForUpdate(current: string, repo = RELEASES_REPO): Promise<UpdateInfo | null> {
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'KEY-desktop' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean };
    if (!j.tag_name || j.draft || j.prerelease || !newer(j.tag_name, current)) return null;
    return { version: j.tag_name.replace(/^v/, ''), url: j.html_url ?? `https://github.com/${repo}/releases/latest` };
  } catch {
    return null; // offline: try again next launch
  }
}

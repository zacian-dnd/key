export interface DiffLine {
  kind: 'ctx' | 'add' | 'del' | 'hunk' | 'meta';
  text: string;
  oldNo?: number;
  newNo?: number;
}
export interface DiffFile {
  path: string;
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'binary';
  adds: number;
  dels: number;
  lines: DiffLine[];
}

const TRUNC_RE = /^… \(diff truncated at \d+ characters\)$/;
const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function stripPrefix(p: string): string {
  p = p.trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length > 1) p = p.slice(1, -1);
  return p.replace(/^[ab]\//, '');
}

export function parseDiff(raw: string): { files: DiffFile[]; truncated: boolean } {
  const files: DiffFile[] = [];
  let truncated = false;
  if (!raw) return { files, truncated };
  const src = raw.split('\n');
  let cur: DiffFile | null = null;
  let inHunk = false;
  let renamed = false;
  let isNew = false;
  let isDel = false;
  let oldNo = 0;
  let newNo = 0;

  const start = (path: string, oldPath?: string): DiffFile => {
    const f: DiffFile = { path, status: 'modified', adds: 0, dels: 0, lines: [] };
    if (oldPath !== undefined && oldPath !== path) f.oldPath = oldPath;
    files.push(f);
    inHunk = false;
    renamed = isNew = isDel = false;
    return f;
  };

  for (let i = 0; i < src.length; i++) {
    let line = src[i];
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (TRUNC_RE.test(line)) {
      truncated = true;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (.+?) b\/(.+)$/.exec(line);
      const rest = line.slice(11);
      if (m) cur = start(m[2].replace(/^"|"$/g, ''), stripPrefix(m[1]));
      else cur = start(stripPrefix(rest));
      continue;
    }
    if (inHunk && cur) {
      if (line.startsWith('+')) {
        cur.lines.push({ kind: 'add', text: line.slice(1), newNo: newNo++ });
        cur.adds++;
        continue;
      }
      if (line.startsWith('-')) {
        cur.lines.push({ kind: 'del', text: line.slice(1), oldNo: oldNo++ });
        cur.dels++;
        continue;
      }
      if (line.startsWith('\\')) {
        cur.lines.push({ kind: 'meta', text: line });
        continue;
      }
      const hm = HUNK_RE.exec(line);
      if (hm) {
        oldNo = parseInt(hm[1], 10);
        newNo = parseInt(hm[2], 10);
        cur.lines.push({ kind: 'hunk', text: line });
        continue;
      }
      if (line.startsWith(' ') || line === '') {
        // trailing empty string from final newline is not a context line
        if (line === '' && i === src.length - 1) continue;
        cur.lines.push({ kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
        continue;
      }
      // anything else ends the hunk
      inHunk = false;
    }
    // header region
    if (!cur) {
      if (line.startsWith('--- ')) {
        cur = start(stripPrefix(line.slice(4)));
      } else continue;
    }
    if (line.startsWith('new file mode')) {
      isNew = true;
      if (!renamed && cur.status !== 'binary') cur.status = 'added';
    } else if (line.startsWith('deleted file mode')) {
      isDel = true;
      if (!renamed && cur.status !== 'binary') cur.status = 'deleted';
    } else if (line.startsWith('rename from ')) {
      cur.oldPath = line.slice(12);
      renamed = true;
      if (cur.status !== 'binary') cur.status = 'renamed';
    } else if (line.startsWith('rename to ')) {
      cur.path = line.slice(10);
      renamed = true;
      if (cur.status !== 'binary') cur.status = 'renamed';
    } else if (line.startsWith('copy from ')) {
      cur.oldPath = line.slice(10);
    } else if (line.startsWith('copy to ')) {
      cur.path = line.slice(8);
    } else if (line.startsWith('similarity index ')) {
      cur.lines.push({ kind: 'meta', text: `similarity ${line.slice(17)}` });
    } else if (line.startsWith('--- ')) {
      const p = line.slice(4);
      if (p === '/dev/null') {
        if (!renamed && cur.status !== 'binary') cur.status = 'added';
      } else if (cur.oldPath === undefined && stripPrefix(p) !== cur.path) cur.oldPath = stripPrefix(p);
    } else if (line.startsWith('+++ ')) {
      const p = line.slice(4);
      if (p === '/dev/null') {
        if (!renamed && cur.status !== 'binary') cur.status = 'deleted';
        if (cur.oldPath) {
          cur.path = cur.oldPath;
          cur.oldPath = undefined;
        }
      }
    } else if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') {
      cur.status = 'binary';
      cur.lines.push({ kind: 'meta', text: line });
    } else {
      const hm = HUNK_RE.exec(line);
      if (hm) {
        inHunk = true;
        oldNo = parseInt(hm[1], 10);
        newNo = parseInt(hm[2], 10);
        cur.lines.push({ kind: 'hunk', text: line });
      }
    }
  }
  void isNew;
  void isDel;
  for (const f of files) if (f.oldPath === undefined) delete f.oldPath;
  return { files, truncated };
}

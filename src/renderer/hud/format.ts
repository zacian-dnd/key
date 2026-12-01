export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Tiny, safe markdown: fenced code, inline code, bold, line breaks. */
export function md(src: string): string {
  const parts = src.split(/```(?:[\w+-]*)\n?/);
  return parts
    .map((chunk, i) => {
      if (i % 2 === 1) return `<pre>${esc(chunk.replace(/\n$/, ''))}</pre>`;
      return esc(chunk)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/^#{1,6} (.*)$/gm, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');
    })
    .join('');
}

export function plain(src: string): string {
  return src
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*#_>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fmtTokens(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

export function fmtDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const pad = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

/** One-line summary of a tool input, for the feed and permission dialog. */
export function inputSummary(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return s('command');
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return s('file_path');
    case 'NotebookEdit':
      return s('notebook_path');
    case 'Glob':
    case 'Grep':
      return `${s('pattern')}${s('path') ? '  in ' + s('path') : ''}`;
    case 'WebFetch':
      return s('url');
    case 'WebSearch':
      return s('query');
    case 'Task':
    case 'Agent':
      return s('description');
    default:
      return JSON.stringify(input).slice(0, 160);
  }
}

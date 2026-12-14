import { esc } from './format';
import { parseDiff, type DiffFile, type DiffLine } from './diff-parse';

const LS_KEY = 'key.diffview.mode';
const BIG = 400;

const CSS = `
.dv{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--bg,#05080c);color:var(--text,#d6f6ff);font:12px/1.5 var(--mono,ui-monospace,Menlo,Consolas,monospace)}
.dv-head{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid var(--line,rgba(95,233,255,.22));flex:none}
.dv-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dv-sum{color:var(--muted,#6f9fb0);margin-left:auto;white-space:nowrap}
.dv-sum .a,.dv-fa{color:#4ade80}.dv-sum .d,.dv-fd{color:#f87171}
.dv-toggle{display:flex;border:1px solid var(--line,rgba(95,233,255,.22));border-radius:5px;overflow:hidden;flex:none}
.dv-toggle button{background:none;border:0;color:var(--muted,#6f9fb0);font:inherit;padding:2px 9px;cursor:pointer}
.dv-toggle button.on{background:rgba(95,233,255,.14);color:var(--text,#d6f6ff)}
.dv-main{display:flex;flex:1;min-height:0}
.dv-list{width:240px;flex:none;overflow:auto;border-right:1px solid var(--line,rgba(95,233,255,.22));padding:4px 0}
.dv-fi{display:flex;gap:6px;align-items:baseline;padding:3px 10px;cursor:pointer;white-space:nowrap}
.dv-fi:hover{background:rgba(95,233,255,.08)}
.dv-st{font-weight:700;width:1ch;flex:none}
.dv-st.A{color:#4ade80}.dv-st.M{color:#fbbf24}.dv-st.D{color:#f87171}.dv-st.R{color:#60a5fa}.dv-st.B{color:var(--muted,#6f9fb0)}
.dv-fp{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dv-dir{color:var(--muted,#6f9fb0)}
.dv-cnt{flex:none;font-size:11px;color:var(--muted,#6f9fb0)}
.dv-body{flex:1;min-width:0;overflow:auto}
.dv-empty{margin:auto;color:var(--muted,#6f9fb0);padding:40px;text-align:center}
.dv-file{border-bottom:1px solid var(--line,rgba(95,233,255,.22))}
.dv-fh{position:sticky;top:0;z-index:2;display:flex;gap:8px;align-items:baseline;padding:5px 12px;background:var(--bg,#05080c);border-bottom:1px solid var(--line,rgba(95,233,255,.22));cursor:pointer}
.dv-fh .car{color:var(--muted,#6f9fb0);width:1ch}
.dv-code{overflow-x:auto}
.dv-r{display:flex;min-width:max-content}
.dv-n{flex:none;width:5ch;padding:0 6px;text-align:right;color:var(--muted,#6f9fb0);opacity:.7;user-select:none}
.dv-t{white-space:pre;padding:0 8px;flex:1}
.dv-r.add,.dv-h.add{background:rgba(74,222,128,.13)}
.dv-r.del,.dv-h.del{background:rgba(248,113,113,.14)}
.dv-r.hunk,.dv-r.meta{color:var(--muted,#6f9fb0);background:rgba(95,233,255,.06)}
.dv-r.meta{font-style:italic}
.dv-sr{display:flex;min-width:max-content}
.dv-h{display:flex;flex:1 1 50%;min-width:50%}
.dv-h+.dv-h{border-left:1px solid var(--line,rgba(95,233,255,.22))}
.dv-h.pad{background:rgba(95,233,255,.03)}
.dv-more{display:block;margin:10px 12px;background:none;border:1px solid var(--line,rgba(95,233,255,.22));color:var(--text,#d6f6ff);font:inherit;padding:3px 12px;border-radius:5px;cursor:pointer}
.dv-note{padding:10px 12px;color:#fbbf24}
@media (max-width:640px){.dv-list{display:none}}
`;

function ensureStyle(): void {
  if (document.getElementById('dv-style')) return;
  const s = document.createElement('style');
  s.id = 'dv-style';
  s.textContent = CSS;
  document.head.appendChild(s);
}

const LETTER: Record<DiffFile['status'], string> = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', binary: 'B' };

function splitPath(p: string): [string, string] {
  const i = p.lastIndexOf('/');
  return i < 0 ? ['', p] : [p.slice(0, i + 1), p.slice(i + 1)];
}

function cell(cls: string, no: number | undefined, text: string, prefix: string): string {
  return `<div class="dv-h ${cls}"><span class="dv-n">${no ?? ''}</span><span class="dv-t">${prefix}${esc(text)}</span></div>`;
}

function unifiedRows(lines: DiffLine[]): string {
  const out: string[] = [];
  for (const l of lines) {
    if (l.kind === 'hunk' || l.kind === 'meta') {
      out.push(`<div class="dv-r ${l.kind}"><span class="dv-n"></span><span class="dv-n"></span><span class="dv-t">${esc(l.text)}</span></div>`);
    } else {
      const p = l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ';
      out.push(`<div class="dv-r ${l.kind}"><span class="dv-n">${l.oldNo ?? ''}</span><span class="dv-n">${l.newNo ?? ''}</span><span class="dv-t">${p}${esc(l.text)}</span></div>`);
    }
  }
  return out.join('');
}

function splitRows(lines: DiffLine[]): string {
  const out: string[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = (): void => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) {
      const d = dels[i];
      const a = adds[i];
      out.push(
        `<div class="dv-sr">${d ? cell('del', d.oldNo, d.text, '-') : cell('pad', undefined, '', '')}${a ? cell('add', a.newNo, a.text, '+') : cell('pad', undefined, '', '')}</div>`,
      );
    }
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === 'del') dels.push(l);
    else if (l.kind === 'add') adds.push(l);
    else {
      flush();
      if (l.kind === 'ctx') {
        out.push(`<div class="dv-sr">${cell('ctx', l.oldNo, l.text, ' ')}${cell('ctx', l.newNo, l.text, ' ')}</div>`);
      } else {
        out.push(`<div class="dv-r ${l.kind}"><span class="dv-n"></span><span class="dv-t">${esc(l.text)}</span></div>`);
      }
    }
  }
  flush();
  return out.join('');
}

export class DiffView {
  private root: HTMLElement;
  private titleEl: HTMLElement;
  private sumEl: HTMLElement;
  private listEl: HTMLElement;
  private bodyEl: HTMLElement;
  private btnU: HTMLButtonElement;
  private btnS: HTMLButtonElement;
  private files: DiffFile[] = [];
  private truncated = false;
  private open = new Set<number>();
  private _mode: 'unified' | 'split' = 'unified';
  private onClick: (e: Event) => void;

  constructor(host: HTMLElement) {
    ensureStyle();
    try {
      if (localStorage.getItem(LS_KEY) === 'split') this._mode = 'split';
    } catch {
      /* ignore */
    }
    this.root = document.createElement('div');
    this.root.className = 'dv';
    this.root.innerHTML =
      '<div class="dv-head"><span class="dv-title"></span><span class="dv-sum"></span>' +
      '<span class="dv-toggle"><button type="button" data-m="unified">Unified</button><button type="button" data-m="split">Split</button></span></div>' +
      '<div class="dv-main"><div class="dv-list"></div><div class="dv-body"></div></div>';
    this.titleEl = this.root.querySelector('.dv-title') as HTMLElement;
    this.sumEl = this.root.querySelector('.dv-sum') as HTMLElement;
    this.listEl = this.root.querySelector('.dv-list') as HTMLElement;
    this.bodyEl = this.root.querySelector('.dv-body') as HTMLElement;
    this.btnU = this.root.querySelector('[data-m="unified"]') as HTMLButtonElement;
    this.btnS = this.root.querySelector('[data-m="split"]') as HTMLButtonElement;
    this.onClick = (e: Event) => this.handleClick(e);
    this.root.addEventListener('click', this.onClick);
    host.appendChild(this.root);
    this.syncToggle();
    this.show(null);
  }

  get mode(): 'unified' | 'split' {
    return this._mode;
  }
  set mode(m: 'unified' | 'split') {
    if (m === this._mode) return;
    this._mode = m;
    try {
      localStorage.setItem(LS_KEY, m);
    } catch {
      /* ignore */
    }
    this.syncToggle();
    this.renderBody();
  }

  show(d: { diff: string; stat?: string; files?: string[] } | null, title?: string): void {
    this.titleEl.textContent = title ?? 'Changes';
    const parsed = d && d.diff ? parseDiff(d.diff) : { files: [], truncated: false };
    this.files = parsed.files;
    this.truncated = parsed.truncated;
    this.open = new Set();
    this.files.forEach((f, i) => {
      if (f.lines.length <= BIG) this.open.add(i);
    });
    if (!this.files.length) {
      this.sumEl.textContent = '';
      this.listEl.innerHTML = '';
      this.listEl.style.display = 'none';
      this.bodyEl.innerHTML = '<div class="dv-empty">No changes yet</div>';
      return;
    }
    this.listEl.style.display = '';
    let a = 0;
    let dl = 0;
    for (const f of this.files) {
      a += f.adds;
      dl += f.dels;
    }
    const n = this.files.length;
    this.sumEl.innerHTML = `${n} file${n === 1 ? '' : 's'} · <span class="a">+${a}</span> <span class="d">−${dl}</span>`;
    this.listEl.innerHTML = this.files
      .map((f, i) => {
        const [dir, base] = splitPath(f.path);
        const L = LETTER[f.status];
        return `<div class="dv-fi" data-i="${i}" title="${esc(f.path)}"><span class="dv-st ${L}">${L}</span><span class="dv-fp"><span class="dv-dir">${esc(dir)}</span>${esc(base)}</span><span class="dv-cnt"><span class="dv-fa">+${f.adds}</span> <span class="dv-fd">−${f.dels}</span></span></div>`;
      })
      .join('');
    this.renderBody();
    this.bodyEl.scrollTop = 0;
  }

  destroy(): void {
    this.root.removeEventListener('click', this.onClick);
    this.root.remove();
  }

  private syncToggle(): void {
    this.btnU.classList.toggle('on', this._mode === 'unified');
    this.btnS.classList.toggle('on', this._mode === 'split');
  }

  private fileHtml(f: DiffFile, i: number): string {
    const isOpen = this.open.has(i);
    const L = LETTER[f.status];
    const name = f.oldPath ? `${esc(f.oldPath)} → ${esc(f.path)}` : esc(f.path);
    let body = '';
    if (isOpen) {
      body = `<div class="dv-code">${this._mode === 'split' ? splitRows(f.lines) : unifiedRows(f.lines)}</div>`;
    } else {
      body = `<button type="button" class="dv-more" data-more="${i}">Show ${f.lines.length} lines</button>`;
    }
    return (
      `<section class="dv-file" id="dv-f${i}" data-i="${i}"><div class="dv-fh" data-toggle="${i}"><span class="car">${isOpen ? '▾' : '▸'}</span>` +
      `<span class="dv-st ${L}">${L}</span><span class="dv-fp">${name}</span>` +
      `<span class="dv-cnt"><span class="dv-fa">+${f.adds}</span> <span class="dv-fd">−${f.dels}</span></span></div>${body}</section>`
    );
  }

  private renderBody(): void {
    if (!this.files.length) return;
    const top = this.bodyEl.scrollTop;
    let html = this.files.map((f, i) => this.fileHtml(f, i)).join('');
    if (this.truncated) html += '<div class="dv-note">… Diff truncated — showing only the first part of the changes.</div>';
    this.bodyEl.innerHTML = html;
    this.bodyEl.scrollTop = top;
  }

  private rerenderFile(i: number): void {
    const el = this.bodyEl.querySelector(`#dv-f${i}`);
    if (!el) return;
    const t = document.createElement('template');
    t.innerHTML = this.fileHtml(this.files[i], i);
    el.replaceWith(t.content);
  }

  private handleClick(e: Event): void {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    const mb = t.closest('[data-m]') as HTMLElement | null;
    if (mb) {
      this.mode = mb.dataset.m === 'split' ? 'split' : 'unified';
      return;
    }
    const more = t.closest('[data-more]') as HTMLElement | null;
    const tog = t.closest('[data-toggle]') as HTMLElement | null;
    const idx = more?.dataset.more ?? tog?.dataset.toggle;
    if (idx !== undefined) {
      const i = Number(idx);
      if (more || !this.open.has(i)) this.open.add(i);
      else this.open.delete(i);
      this.rerenderFile(i);
      return;
    }
    const fi = t.closest('.dv-fi') as HTMLElement | null;
    if (fi) {
      const i = Number(fi.dataset.i);
      if (!this.open.has(i)) {
        this.open.add(i);
        this.rerenderFile(i);
      }
      const sec = this.bodyEl.querySelector(`#dv-f${i}`) as HTMLElement | null;
      if (sec) this.bodyEl.scrollTo({ top: sec.offsetTop - this.bodyEl.offsetTop });
    }
  }
}

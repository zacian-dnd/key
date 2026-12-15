import { esc } from './format';
import { parseDiff, type DiffFile, type DiffLine } from './diff-parse';

const LS_KEY = 'key.diffview.mode';
const BIG = 400;

const CSS = `
.dv{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--bg);color:var(--text);font:400 13px/1.4 var(--font)}
.dv-head{display:flex;align-items:center;gap:12px;padding:0 12px 0 16px;height:36px;flex:none;border-bottom:1px solid var(--sep)}
.dv-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dv-sub{color:var(--text-2);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dv-sum{color:var(--text-2);font-size:12px;margin-left:auto;white-space:nowrap;font-variant-numeric:tabular-nums}
.dv-sum .a,.dv-fa{color:var(--green)}.dv-sum .d,.dv-fd{color:var(--red)}
.dv-toggle{display:flex;padding:2px;gap:2px;border-radius:7px;background:var(--control);flex:none}
.dv-toggle button{height:24px;padding:0 10px;border:0;border-radius:5px;background:transparent;color:var(--text-2);font:500 12px var(--font)}
.dv-toggle button:hover{color:var(--text)}
.dv-toggle button.on{background:var(--seg-on);color:var(--text);box-shadow:var(--shadow-sm)}
.dv-main{display:flex;flex:1;min-height:0}
.dv-list{width:220px;flex:none;overflow:auto;border-right:1px solid var(--sep);padding:4px}
.dv-fi{display:flex;gap:8px;align-items:center;min-height:24px;padding:2px 8px;border-radius:6px;color:var(--text-2);white-space:nowrap;cursor:default}
.dv-fi:hover{background:var(--hover);color:var(--text)}
.dv-st{font-family:var(--mono);font-size:11px;width:1ch;flex:none;color:var(--text-2)}
.dv-st.A{color:var(--green)}.dv-st.D{color:var(--red)}.dv-st.M{color:var(--orange)}
.dv-fp{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--mono);font-size:12px}
.dv-dir{color:var(--text-2)}
.dv-cnt{flex:none;font-family:var(--mono);font-size:11px;color:var(--text-2)}
.dv-body{flex:1;min-width:0;overflow:auto}
.dv-empty{margin:auto;color:var(--text-2);padding:40px;text-align:center}
.dv-file{border-bottom:1px solid var(--sep)}
.dv-fh{position:sticky;top:0;z-index:2;display:flex;gap:8px;align-items:center;min-height:28px;padding:0 12px;background:var(--bg);border-bottom:1px solid var(--sep);color:var(--text-2);cursor:default}
.dv-fh .car{width:1ch;font-size:11px}
.dv-code{overflow-x:auto;font:400 12px/18px var(--mono)}
.dv-r{display:flex;min-width:max-content}
.dv-n{flex:none;width:5ch;padding:0 8px 0 0;text-align:right;color:var(--text-3);user-select:none}
.dv-t{white-space:pre;padding:0 8px;flex:1}
.dv-r.add,.dv-h.add{background:color-mix(in srgb,var(--green) 12%,transparent)}
.dv-r.del,.dv-h.del{background:color-mix(in srgb,var(--red) 12%,transparent)}
.dv-r.hunk,.dv-r.meta{color:var(--text-2);background:var(--surface)}
.dv-sr{display:flex;min-width:max-content}
.dv-h{display:flex;flex:1 1 50%;min-width:50%}
.dv-h+.dv-h{border-left:1px solid var(--sep)}
.dv-h.pad{background:var(--surface)}
.dv-more{display:block;margin:8px 12px;height:24px;padding:0 10px;border:0;border-radius:6px;background:var(--control);color:var(--text);font:500 12px var(--font)}
.dv-more:hover{background:var(--control-hover)}
.dv-note{padding:8px 12px;color:var(--orange)}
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
  private subEl: HTMLElement;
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
      '<div class="dv-head"><span class="dv-title"></span><span class="dv-sub"></span><span class="dv-sum"></span>' +
      '<span class="dv-toggle"><button type="button" data-m="unified">Unified</button><button type="button" data-m="split">Split</button></span></div>' +
      '<div class="dv-main"><div class="dv-list"></div><div class="dv-body"></div></div>';
    this.titleEl = this.root.querySelector('.dv-title') as HTMLElement;
    this.subEl = this.root.querySelector('.dv-sub') as HTMLElement;
    this.sumEl = this.root.querySelector('.dv-sum') as HTMLElement;
    this.listEl = this.root.querySelector('.dv-list') as HTMLElement;
    this.bodyEl = this.root.querySelector('.dv-body') as HTMLElement;
    this.btnU = this.root.querySelector('[data-m="unified"]') as HTMLButtonElement;
    this.btnS = this.root.querySelector('[data-m="split"]') as HTMLButtonElement;
    this.onClick = (e: Event) => this.handleClick(e);
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if ((e.key === 'Enter' || e.key === ' ') && (t.matches('.dv-fi') || t.matches('.dv-fh'))) {
        e.preventDefault();
        t.click();
      }
    });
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

  show(d: { diff: string; stat?: string; files?: string[] } | null, title?: string, sub?: string): void {
    this.titleEl.textContent = title ?? 'Changes';
    this.subEl.textContent = sub ?? '';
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
        return `<div class="dv-fi" data-i="${i}" tabindex="0" role="button" title="${esc(f.path)}"><span class="dv-st ${L}">${L}</span><span class="dv-fp"><span class="dv-dir">${esc(dir)}</span>${esc(base)}</span><span class="dv-cnt"><span class="dv-fa">+${f.adds}</span> <span class="dv-fd">−${f.dels}</span></span></div>`;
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
      `<section class="dv-file" id="dv-f${i}" data-i="${i}"><div class="dv-fh" data-toggle="${i}" tabindex="0" role="button" aria-expanded="${isOpen}"><span class="car">${isOpen ? '▾' : '▸'}</span>` +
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

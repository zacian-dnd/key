// Timeline Workbench view: swimlane timeline rendered as SVG. Step-based x axis, virtualized to the visible slots.

import type { ProviderId, ToolOp } from '../../shared/events.ts';
import type { TimelineModel, TlLink, TlNode } from './timeline-model.ts';

const SLOT = 34;
const PAD_L = 22;
const PAD_R = 60;
const ROW = 40;
const TOP = 6;
const GAP_MS = 20000;
const GAP_W = 40;
const BUFFER = 300;

const OP_COLOR: Record<ToolOp, string> = {
  read: '#5fe9ff',
  write: '#ffb547',
  exec: '#6dffb3',
  search: '#b48cff',
  fetch: '#7aa2ff',
  spawn: '#ff7ae0',
  plan: '#9fb3c0',
  other: '#9fb3c0',
};
const PROVIDER_COLOR: Record<ProviderId, string> = {
  anthropic: '#ff9b6b',
  'claude-plan': '#ff9b6b',
  openai: '#6dffb3',
  chatgpt: '#6dffb3',
  deepseek: '#7aa2ff',
  local: '#b48cff',
};
const LINK_COLOR: Record<TlLink['kind'], string> = { delegate: '#ff7ae0', handoff: '#ffb547', review: '#6dffb3' };

const CSS = `
.tl-root{position:relative;display:flex;width:100%;background:var(--bg,#05080c);color:var(--text,#d6f6ff);font:12px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;border-bottom:1px solid var(--line,rgba(95,233,255,.22));user-select:none;overflow:hidden}
.tl-labels{position:relative;flex:0 0 150px;width:150px;border-right:1px solid var(--line,rgba(95,233,255,.22));background:var(--bg,#05080c);z-index:2}
.tl-label{position:absolute;left:0;right:0;height:${ROW}px;display:flex;align-items:center;gap:7px;padding:0 10px;color:var(--text,#d6f6ff);white-space:nowrap}
.tl-label span.n{overflow:hidden;text-overflow:ellipsis}
.tl-dot{flex:0 0 8px;width:8px;height:8px;border-radius:50%;background:var(--muted,#6f9fb0)}
.tl-scroll{position:relative;flex:1;min-width:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}
.tl-svg{display:block}
.tl-lane-line{stroke:var(--line,rgba(95,233,255,.22));stroke-width:1;stroke-dasharray:2 5;opacity:.7}
.tl-brk{stroke:var(--line,rgba(95,233,255,.22));stroke-width:1;stroke-dasharray:1 4}
.tl-brk-t{fill:var(--muted,#6f9fb0);font-size:10px;text-anchor:middle}
.tl-node{cursor:pointer}
.tl-node .hit{fill:transparent}
.tl-node:hover .shape{filter:brightness(1.4)}
.tl-dim{opacity:.22}
.tl-sel{fill:none;stroke:var(--text,#d6f6ff);stroke-width:1.5}
.tl-run .shape{animation:tl-pulse 1.1s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
@keyframes tl-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(1.35)}}
.tl-link{fill:none;stroke-width:1.4;opacity:.75}
.tl-link.handoff{stroke-dasharray:5 4}
.tl-playhead{stroke:#ff5d6c;stroke-width:1.5}
.tl-live{position:absolute;right:10px;bottom:8px;z-index:3;border:1px solid var(--line,rgba(95,233,255,.22));background:var(--bg,#05080c);color:#ff5d6c;font:700 10px system-ui,sans-serif;letter-spacing:.08em;padding:3px 9px;border-radius:10px;cursor:pointer;display:none}
.tl-live:hover{background:rgba(255,93,108,.15)}
.tl-tip{position:fixed;z-index:1000;max-width:360px;padding:6px 9px;border:1px solid var(--line,rgba(95,233,255,.22));border-radius:6px;background:var(--bg,#05080c);color:var(--text,#d6f6ff);box-shadow:0 4px 18px rgba(0,0,0,.5);pointer-events:none;display:none;white-space:pre-wrap;word-break:break-word}
.tl-tip b{display:block;font-weight:600}
.tl-tip i{display:block;font-style:normal;color:var(--muted,#6f9fb0);font-size:11px}
.tl-menu{position:fixed;z-index:1001;min-width:150px;padding:4px;border:1px solid var(--line,rgba(95,233,255,.22));border-radius:6px;background:var(--bg,#05080c);box-shadow:0 4px 18px rgba(0,0,0,.5);display:none}
.tl-menu button{display:block;width:100%;text-align:left;background:none;border:0;color:var(--text,#d6f6ff);font:inherit;padding:6px 9px;border-radius:4px;cursor:pointer}
.tl-menu button:hover{background:rgba(95,233,255,.14)}
@media (prefers-reduced-motion:reduce){.tl-run .shape{animation:none}}
`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function fmtGap(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

interface Layout {
  x: Map<string, number>;
  breaks: { x: number; ms: number }[];
  width: number;
}

export class TimelineView {
  selected: string | null = null;
  onSelect: ((node: TlNode | null) => void) | null = null;
  onRollback: ((sha: string) => void) | null = null;

  private model: TimelineModel;
  private root: HTMLElement;
  private labels: HTMLElement;
  private scroll: HTMLElement;
  private svg: SVGSVGElement;
  private liveBtn: HTMLButtonElement;
  private tip: HTMLElement;
  private menu: HTMLElement;
  private menuSha: string | null = null;
  private playhead: number | null = null;
  private _follow = true;
  private raf = 0;
  private programmatic = false;
  private lastLaneKey = '';
  private dead = false;

  constructor(host: HTMLElement, model: TimelineModel) {
    this.model = model;
    if (!document.getElementById('tl-style')) {
      const st = document.createElement('style');
      st.id = 'tl-style';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    this.root = document.createElement('div');
    this.root.className = 'tl-root';
    this.root.innerHTML = `<div class="tl-labels"></div><div class="tl-scroll"><svg class="tl-svg" xmlns="http://www.w3.org/2000/svg"></svg></div><button class="tl-live" type="button" title="Follow the newest step">LIVE</button>`;
    this.labels = this.root.querySelector('.tl-labels') as HTMLElement;
    this.scroll = this.root.querySelector('.tl-scroll') as HTMLElement;
    this.svg = this.root.querySelector('svg') as SVGSVGElement;
    this.liveBtn = this.root.querySelector('.tl-live') as HTMLButtonElement;
    this.tip = document.createElement('div');
    this.tip.className = 'tl-tip';
    this.menu = document.createElement('div');
    this.menu.className = 'tl-menu';
    this.menu.innerHTML = '<button type="button">Roll back to here</button>';
    host.appendChild(this.root);
    document.body.append(this.tip, this.menu);

    this.scroll.addEventListener('scroll', this.onScroll, { passive: true });
    this.svg.addEventListener('click', this.onClick);
    this.svg.addEventListener('mouseover', this.onOver);
    this.svg.addEventListener('mousemove', this.onMove);
    this.svg.addEventListener('mouseleave', this.hideTip);
    this.svg.addEventListener('contextmenu', this.onContext);
    this.liveBtn.addEventListener('click', () => (this.follow = true));
    this.menu.firstElementChild!.addEventListener('click', () => {
      const sha = this.menuSha;
      this.hideMenu();
      if (sha) this.onRollback?.(sha);
    });
    document.addEventListener('keydown', this.onKey);
    document.addEventListener('mousedown', this.onDocDown, true);
    model.onChange = () => this.schedule();
    this.render();
  }

  get follow(): boolean {
    return this._follow;
  }
  set follow(v: boolean) {
    this._follow = v;
    this.liveBtn.style.display = v ? 'none' : 'block';
    if (v) this.scrollToEnd();
  }

  setPlayhead(t: number | null): void {
    this.playhead = t;
    this.render();
    if (t === null) return;
    const lay = this.layout();
    let x = PAD_L;
    for (const n of this.model.nodes) {
      if (n.t > t) break;
      x = lay.x.get(n.id) ?? x;
    }
    const left = this.scroll.scrollLeft;
    const w = this.scroll.clientWidth;
    if (x < left + 20 || x > left + w - 20) this.setScroll(Math.max(0, x - w / 2));
  }

  render(): void {
    if (this.dead) return;
    this.raf = 0;
    const m = this.model;
    const lay = this.layout();
    const nLanes = Math.max(1, m.lanes.length);
    const height = nLanes * ROW + TOP * 2;
    this.root.style.height = height + 12 + 'px';
    this.svg.setAttribute('width', String(lay.width));
    this.svg.setAttribute('height', String(height));

    // lane labels (only rebuilt when lanes change)
    const key = m.lanes.map((l) => `${l.id}|${l.provider ?? ''}`).join('\n');
    if (key !== this.lastLaneKey) {
      this.lastLaneKey = key;
      this.labels.innerHTML = m.lanes
        .map(
          (l, i) =>
            `<div class="tl-label" style="top:${TOP + i * ROW}px" title="${esc(l.label)}"><i class="tl-dot" style="background:${l.provider ? PROVIDER_COLOR[l.provider] : 'var(--muted,#6f9fb0)'}"></i><span class="n">${esc(l.label)}</span></div>`,
        )
        .join('');
    }

    // follow the newest node
    if (this._follow && this.playhead === null) this.scrollToEnd(lay.width);

    const left = this.scroll.scrollLeft;
    const vw = this.scroll.clientWidth || 800;
    const lo = left - BUFFER;
    const hi = left + vw + BUFFER;
    const laneIdx = new Map(m.lanes.map((l, i) => [l.id, i]));
    const yOf = (lane: string) => TOP + (laneIdx.get(lane) ?? 0) * ROW + ROW / 2;
    const byId = new Map<string, TlNode>();
    for (const n of m.nodes) byId.set(n.id, n);

    const out: string[] = [];
    out.push(
      `<defs>${(Object.keys(LINK_COLOR) as TlLink['kind'][])
        .map((k) => `<marker id="tl-ar-${k}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="${LINK_COLOR[k]}"/></marker>`)
        .join('')}</defs>`,
    );
    for (let i = 0; i < m.lanes.length; i++) {
      const y = TOP + i * ROW + ROW / 2;
      out.push(`<line class="tl-lane-line" x1="0" x2="${lay.width}" y1="${y}" y2="${y}"/>`);
    }
    for (const b of lay.breaks) {
      if (b.x < lo || b.x > hi) continue;
      out.push(`<line class="tl-brk" x1="${b.x}" x2="${b.x}" y1="0" y2="${height}"/><text class="tl-brk-t" x="${b.x}" y="${TOP + 9}">⋯ ${fmtGap(b.ms)}</text>`);
    }
    // links
    for (const l of m.links) {
      const a = byId.get(l.from);
      const b = byId.get(l.to);
      if (!a || !b) continue;
      const x1 = lay.x.get(a.id)!;
      const x2 = lay.x.get(b.id)!;
      if (Math.max(x1, x2) < lo || Math.min(x1, x2) > hi) continue;
      const y1 = yOf(a.lane);
      const y2 = yOf(b.lane);
      const dx = Math.max(18, Math.abs(x2 - x1) / 2);
      const dim = this.playhead !== null && b.t > this.playhead ? ' tl-dim' : '';
      out.push(
        `<path class="tl-link ${l.kind}${dim}" d="M${x1 + 7} ${y1} C${x1 + 7 + dx} ${y1} ${x2 - 9 - dx} ${y2} ${x2 - 9} ${y2}" stroke="${LINK_COLOR[l.kind]}" marker-end="url(#tl-ar-${l.kind})"/>`,
      );
    }
    // nodes (visible slots only)
    for (const n of m.nodes) {
      const x = lay.x.get(n.id)!;
      if (x < lo) continue;
      if (x > hi) break; // nodes are in slot order
      out.push(this.nodeSvg(n, x, yOf(n.lane)));
    }
    // playhead
    if (this.playhead !== null) {
      let px = PAD_L - SLOT / 2;
      for (const n of m.nodes) {
        if (n.t > this.playhead) break;
        px = (lay.x.get(n.id) ?? px) + SLOT / 2;
      }
      out.push(`<line class="tl-playhead" x1="${px}" x2="${px}" y1="0" y2="${height}"/>`);
    }
    this.svg.innerHTML = out.join('');
  }

  destroy(): void {
    this.dead = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    document.removeEventListener('keydown', this.onKey);
    document.removeEventListener('mousedown', this.onDocDown, true);
    if (this.model.onChange) this.model.onChange = null;
    this.tip.remove();
    this.menu.remove();
    this.root.remove();
  }

  // ---------- drawing ----------

  private nodeSvg(n: TlNode, x: number, y: number): string {
    const cls = ['tl-node'];
    if (n.status === 'running') cls.push('tl-run');
    if (this.playhead !== null && n.t > this.playhead) cls.push('tl-dim');
    const col = n.op ? OP_COLOR[n.op] : '#9fb3c0';
    let shape: string;
    switch (n.kind) {
      case 'checkpoint':
        shape = `<polygon class="shape" points="${x},${y - 8} ${x + 7},${y} ${x},${y + 8} ${x - 7},${y}" fill="#5fe9ff" stroke="#05080c" stroke-width="1"/>`;
        break;
      case 'review': {
        const c = n.approved === true ? '#6dffb3' : n.approved === false ? '#ffb547' : '#9fb3c0';
        shape = `<rect class="shape" x="${x - 5.5}" y="${y - 5.5}" width="11" height="11" rx="1.5" fill="${c}"/>`;
        break;
      }
      case 'error':
        shape = `<path class="shape" d="M${x - 5} ${y - 5}L${x + 5} ${y + 5}M${x + 5} ${y - 5}L${x - 5} ${y + 5}" stroke="#ff5d6c" stroke-width="2.4" stroke-linecap="round"/>`;
        break;
      case 'result': {
        const c = n.status === 'error' ? '#ff5d6c' : '#6dffb3';
        shape = `<path class="shape" d="M${x - 4} ${y + 8}V${y - 8}M${x - 4} ${y - 8}H${x + 7}L${x + 4} ${y - 4}L${x + 7} ${y}H${x - 4}" fill="${c}" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/>`;
        break;
      }
      case 'prompt':
        shape = `<rect class="shape" x="${x - 11}" y="${y - 6}" width="22" height="12" rx="6" fill="#5fe9ff"/>`;
        break;
      case 'delegate':
        shape = `<circle class="shape" cx="${x}" cy="${y}" r="6.5" fill="${OP_COLOR.spawn}" stroke="#05080c" stroke-width="1"/><circle cx="${x}" cy="${y}" r="2.2" fill="#05080c"/>`;
        break;
      case 'handoff':
        shape = `<circle class="shape" cx="${x}" cy="${y}" r="6" fill="none" stroke="#ffb547" stroke-width="2" stroke-dasharray="3 2"/>`;
        break;
      case 'routed':
        shape = `<circle class="shape" cx="${x}" cy="${y}" r="5" fill="none" stroke="#b48cff" stroke-width="1.8"/>`;
        break;
      case 'text':
        shape = `<circle class="shape" cx="${x}" cy="${y}" r="3.5" fill="#6f9fb0"/>`;
        break;
      case 'notice':
        shape = `<circle class="shape" cx="${x}" cy="${y}" r="3" fill="#ffb547" opacity=".7"/>`;
        break;
      default: {
        const err = n.status === 'error' ? ' stroke="#ff5d6c" stroke-width="2"' : '';
        shape = `<circle class="shape" cx="${x}" cy="${y}" r="5.5" fill="${col}"${err}/>`;
      }
    }
    const ring = this.selected === n.id ? `<circle class="tl-sel" cx="${x}" cy="${y}" r="${n.kind === 'prompt' ? 14 : 11}"/>` : '';
    return `<g class="${cls.join(' ')}" data-id="${esc(n.id)}"><circle class="hit" cx="${x}" cy="${y}" r="${SLOT / 2 - 3}"/>${shape}${ring}</g>`;
  }

  private layout(): Layout {
    const x = new Map<string, number>();
    const breaks: { x: number; ms: number }[] = [];
    let cur = PAD_L;
    let prev: TlNode | null = null;
    for (const n of this.model.nodes) {
      if (prev) {
        cur += SLOT;
        if (n.t - prev.t > GAP_MS) {
          breaks.push({ x: cur - SLOT / 2 + GAP_W / 2, ms: n.t - prev.t });
          cur += GAP_W;
        }
      }
      x.set(n.id, cur);
      prev = n;
    }
    return { x, breaks, width: cur + PAD_R };
  }

  // ---------- interaction ----------

  private schedule(): void {
    if (this.raf || this.dead) return;
    this.raf = requestAnimationFrame(() => this.render());
  }

  private setScroll(v: number): void {
    this.programmatic = true;
    this.scroll.scrollLeft = v;
    // the scroll event fires asynchronously; clear the flag after it
    requestAnimationFrame(() => (this.programmatic = false));
  }

  private scrollToEnd(width?: number): void {
    const w = width ?? this.scroll.scrollWidth;
    this.setScroll(Math.max(0, w - this.scroll.clientWidth));
  }

  private onScroll = (): void => {
    if (!this.programmatic) {
      const atEnd = this.scroll.scrollWidth - this.scroll.scrollLeft - this.scroll.clientWidth < 40;
      if (!atEnd && this._follow) this.follow = false;
    }
    this.schedule();
  };

  private nodeAt(ev: Event): TlNode | null {
    const g = (ev.target as Element | null)?.closest?.('[data-id]');
    const id = g?.getAttribute('data-id');
    return id ? (this.model.nodes.find((n) => n.id === id) ?? null) : null;
  }

  private onClick = (ev: MouseEvent): void => {
    this.hideMenu();
    const n = this.nodeAt(ev);
    this.select(n ? n.id : null, n);
  };

  private select(id: string | null, n: TlNode | null): void {
    this.selected = id;
    this.render();
    this.onSelect?.(n);
  }

  private onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    this.hideMenu();
    if (this.selected !== null) this.select(null, null);
  };

  private onDocDown = (ev: MouseEvent): void => {
    if (this.menu.style.display === 'block' && !this.menu.contains(ev.target as Node)) this.hideMenu();
  };

  private onContext = (ev: MouseEvent): void => {
    const n = this.nodeAt(ev);
    if (!n || n.kind !== 'checkpoint' || !n.sha) return;
    ev.preventDefault();
    this.hideTip();
    this.menuSha = n.sha;
    this.menu.style.display = 'block';
    this.menu.style.left = Math.min(ev.clientX, window.innerWidth - 170) + 'px';
    this.menu.style.top = Math.min(ev.clientY, window.innerHeight - 50) + 'px';
  };

  private hideMenu(): void {
    this.menu.style.display = 'none';
    this.menuSha = null;
  }

  private onOver = (ev: MouseEvent): void => {
    const n = this.nodeAt(ev);
    if (!n) return this.hideTip();
    const detail = n.detail ? (n.detail.length > 400 ? n.detail.slice(0, 400) + '…' : n.detail) : '';
    this.tip.innerHTML = `<b>${esc(n.label)}</b>${detail ? `<span>${esc(detail)}</span>` : ''}<i>${esc(n.lane)} · ${esc(new Date(n.t).toLocaleTimeString())}${n.status ? ' · ' + n.status : ''}</i>`;
    this.tip.style.display = 'block';
    this.onMove(ev);
  };

  private onMove = (ev: MouseEvent): void => {
    if (this.tip.style.display !== 'block') return;
    const w = this.tip.offsetWidth;
    const h = this.tip.offsetHeight;
    let x = ev.clientX + 14;
    let y = ev.clientY + 16;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - 14;
    if (y + h > window.innerHeight - 8) y = ev.clientY - h - 14;
    this.tip.style.left = Math.max(4, x) + 'px';
    this.tip.style.top = Math.max(4, y) + 'px';
  };

  private hideTip = (): void => {
    this.tip.style.display = 'none';
  };
}

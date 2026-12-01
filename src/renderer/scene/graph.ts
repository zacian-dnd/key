import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { ToolOp, ToolTarget } from '../../shared/events';
import { AgentCore, type CoreState } from './core';
import { glowTexture, lockTexture, ringTexture } from './textures';

export type NodeKind = 'agent' | 'root' | 'dir' | 'file' | 'command' | 'web' | 'mcp' | 'hub' | 'other';

export interface ActionRecord {
  t: number;
  tool: string;
  op: ToolOp;
  detail: string;
  status: 'running' | 'ok' | 'error';
  summary?: string;
}

export interface GNode {
  id: string;
  kind: NodeKind;
  label: string;
  detail: string;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  fixed: boolean;
  obj: THREE.Object3D;
  pick: THREE.Object3D;
  mat?: THREE.MeshBasicMaterial | THREE.LineBasicMaterial;
  halo?: THREE.Sprite;
  label3d: CSS2DObject;
  labelEl: HTMLDivElement;
  labelShown: boolean;
  base: THREE.Color;
  flash: THREE.Color;
  heat: number;
  seen: boolean; // discovered (e.g. listed by Glob) but not touched yet
  written: boolean;
  error: boolean;
  counts: Record<string, number>;
  history: ActionRecord[];
  lastActive: number;
  core?: AgentCore;
  createdAt: number;
}

interface Link {
  a: GNode;
  b: GNode;
  rest: number;
  k: number;
}

interface Pulse {
  line: THREE.Line;
  head: THREE.Sprite;
  curve: THREE.QuadraticBezierCurve3;
  from: GNode;
  to: GNode;
  t: number;
  dur: number;
  onArrive?: () => void;
  color: THREE.Color;
}

interface Shock {
  sprite: THREE.Sprite;
  t: number;
  dur: number;
  max: number;
}

export const OP_COLORS: Record<ToolOp | 'error' | 'return', number> = {
  read: 0x5fe9ff,
  search: 0x8fb8ff,
  write: 0xffa53d,
  exec: 0xffd166,
  fetch: 0x6dffb3,
  plan: 0xb48cff,
  spawn: 0xb48cff,
  other: 0xc9f6ff,
  error: 0xff4d5e,
  return: 0x9ff7ff,
};

const KIND_COLORS: Record<NodeKind, number> = {
  agent: 0x5fe9ff,
  root: 0x5fe9ff,
  dir: 0x3fb8e0,
  file: 0x56d9ff,
  command: 0xffc15e,
  web: 0x6dffb3,
  mcp: 0xd59cff,
  hub: 0x5fe9ff,
  other: 0xa9c7d6,
};

const HUBS: Record<string, { label: string; color: number; dir: THREE.Vector3 }> = {
  'hub:shell': { label: 'SHELL', color: 0xffc15e, dir: new THREE.Vector3(1, -0.15, 0.6) },
  'hub:net': { label: 'NETWORK', color: 0x6dffb3, dir: new THREE.Vector3(-1, 0.25, 0.7) },
  'hub:mcp': { label: 'MCP LINKS', color: 0xd59cff, dir: new THREE.Vector3(-0.6, -0.3, -1) },
  'hub:tools': { label: 'TOOLS', color: 0xa9c7d6, dir: new THREE.Vector3(0.7, 0.4, -1) },
};

const MAX_LINKS = 4000;
const MAX_COMMANDS = 16;

export class Graph {
  readonly group = new THREE.Group();
  readonly nodes = new Map<string, GNode>();
  private links: Link[] = [];
  private linkGeo: THREE.BufferGeometry;
  private linkPos: Float32Array;
  private linkCol: Float32Array;
  private pulses: Pulse[] = [];
  private shocks: Shock[] = [];
  private locks = new Map<string, { sprite: THREE.Sprite; node: GNode; color: THREE.Color }>();
  private alpha = 1;
  private clock = 0;
  selected: GNode | null = null;
  hovered: GNode | null = null;
  showAllLabels = false;
  private selectRing: THREE.Sprite;
  private commandOrder: string[] = [];

  constructor() {
    this.linkPos = new Float32Array(MAX_LINKS * 6);
    this.linkCol = new Float32Array(MAX_LINKS * 6);
    this.linkGeo = new THREE.BufferGeometry();
    this.linkGeo.setAttribute('position', new THREE.BufferAttribute(this.linkPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.linkGeo.setAttribute('color', new THREE.BufferAttribute(this.linkCol, 3).setUsage(THREE.DynamicDrawUsage));
    const linkMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    const lines = new THREE.LineSegments(this.linkGeo, linkMat);
    lines.frustumCulled = false;
    this.group.add(lines);

    this.selectRing = new THREE.Sprite(new THREE.SpriteMaterial({ map: lockTexture(), color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.selectRing.visible = false;
    this.group.add(this.selectRing);

    this.ensureAgent('root', null, 'KEY');
  }

  // ---------------------------------------------------------------- nodes

  private makeLabel(text: string, kind: NodeKind): { obj: CSS2DObject; el: HTMLDivElement } {
    const el = document.createElement('div');
    el.className = `node-label k-${kind}`;
    el.textContent = text;
    const obj = new CSS2DObject(el);
    return { obj, el };
  }

  private addNode(id: string, kind: NodeKind, label: string, detail: string, near?: GNode): GNode {
    const base = new THREE.Color(KIND_COLORS[kind]);
    let obj: THREE.Object3D;
    let mat: GNode['mat'];
    let halo: THREE.Sprite | undefined;
    let pick: THREE.Object3D;
    let core: AgentCore | undefined;
    let labelOffset = 0.45;

    if (kind === 'agent') {
      core = new AgentCore(near ? 0.42 : 1);
      obj = core.group;
      pick = core.hit;
      labelOffset = near ? 1.1 : 2.6;
    } else {
      const g = new THREE.Group();
      const size = kind === 'root' ? 0.55 : kind === 'hub' ? 0.5 : kind === 'dir' ? 0.3 : kind === 'file' ? 0.15 : 0.2;
      if (kind === 'dir' || kind === 'root') {
        mat = new THREE.LineBasicMaterial({ color: base.clone(), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending });
        const m = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(size, 0)), mat);
        g.add(m);
        const dot = new THREE.Mesh(new THREE.OctahedronGeometry(size * 0.35, 0), new THREE.MeshBasicMaterial({ color: base }));
        g.add(dot);
      } else if (kind === 'hub') {
        mat = new THREE.MeshBasicMaterial({ color: base.clone(), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
        const torus = new THREE.Mesh(new THREE.TorusGeometry(size, 0.03, 6, 48), mat);
        const torus2 = new THREE.Mesh(new THREE.TorusGeometry(size * 0.7, 0.015, 6, 48, Math.PI * 1.4), mat);
        torus2.rotation.x = Math.PI / 2;
        g.add(torus, torus2);
        g.add(new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), new THREE.MeshBasicMaterial({ color: base })));
        labelOffset = 0.8;
      } else if (kind === 'command') {
        mat = new THREE.MeshBasicMaterial({ color: base.clone() });
        g.add(new THREE.Mesh(new THREE.BoxGeometry(size, size, size), mat));
      } else if (kind === 'web' || kind === 'mcp') {
        mat = new THREE.LineBasicMaterial({ color: base.clone(), transparent: true, blending: THREE.AdditiveBlending });
        g.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(size * 1.3, 0)), mat));
        g.add(new THREE.Mesh(new THREE.SphereGeometry(size * 0.4, 8, 8), new THREE.MeshBasicMaterial({ color: base })));
      } else {
        mat = new THREE.MeshBasicMaterial({ color: base.clone() });
        g.add(new THREE.Mesh(new THREE.SphereGeometry(size, 14, 14), mat));
      }
      halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: base.clone(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      halo.scale.setScalar(size * 8);
      g.add(halo);
      const hit = new THREE.Mesh(new THREE.SphereGeometry(Math.max(size * 1.6, 0.35), 8, 8), new THREE.MeshBasicMaterial({ visible: false }));
      g.add(hit);
      pick = hit;
      obj = g;
    }

    const { obj: label3d, el: labelEl } = this.makeLabel(label, kind);
    label3d.position.set(0, labelOffset, 0);
    labelEl.classList.add('hidden');
    obj.add(label3d);

    const pos = new THREE.Vector3();
    if (near) {
      const r = kind === 'agent' ? 5 : 1.6;
      pos.copy(near.pos).add(new THREE.Vector3((Math.random() - 0.5) * r, (Math.random() - 0.5) * r * 0.6, (Math.random() - 0.5) * r));
    }
    obj.position.copy(pos);

    const node: GNode = {
      id,
      kind,
      label,
      detail,
      pos,
      vel: new THREE.Vector3(),
      fixed: false,
      obj,
      pick,
      mat,
      halo,
      label3d,
      labelEl,
      labelShown: false,
      base,
      flash: new THREE.Color(0xffffff),
      heat: kind === 'agent' ? 0 : 0.8,
      seen: false,
      written: false,
      error: false,
      counts: {},
      history: [],
      lastActive: this.clock,
      core,
      createdAt: this.clock,
    };
    pick.userData.nodeId = id;
    this.nodes.set(id, node);
    this.group.add(obj);
    this.alpha = 1;
    return node;
  }

  private link(a: GNode, b: GNode, rest: number, k = 0.05): void {
    if (this.links.length >= MAX_LINKS) return;
    this.links.push({ a, b, rest, k });
  }

  private removeNode(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    this.group.remove(n.obj);
    n.label3d.element.remove();
    n.obj.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
    });
    this.links = this.links.filter((l) => l.a !== n && l.b !== n);
    this.nodes.delete(id);
    if (this.selected === n) this.selected = null;
  }

  ensureAgent(id: string, parentId: string | null, label: string): GNode {
    const key = 'agent:' + id;
    let n = this.nodes.get(key);
    if (n) return n;
    const parent = parentId ? this.nodes.get('agent:' + parentId) ?? this.root : undefined;
    n = this.addNode(key, 'agent', label, parentId ? 'Subagent' : 'Main agent', parent);
    if (!parent) n.fixed = true;
    else this.link(parent, n, 5.5, 0.03);
    return n;
  }

  get root(): GNode {
    return this.nodes.get('agent:root')!;
  }

  setAgentState(id: string, s: CoreState): void {
    this.nodes.get('agent:' + id)?.core?.setState(s);
  }

  private ensureHub(hubId: string): GNode {
    let n = this.nodes.get(hubId);
    if (n) return n;
    const def = HUBS[hubId];
    n = this.addNode(hubId, 'hub', def.label, def.label, this.root);
    n.base.setHex(def.color);
    n.pos.copy(def.dir).normalize().multiplyScalar(7.5);
    this.link(this.root, n, 7.5, 0.02);
    return n;
  }

  private ensureDir(rel: string): GNode {
    const clean = rel.replace(/^\.\/?/, '').replace(/\/+$/, '');
    if (!clean || clean === '.') {
      let r = this.nodes.get('dir:.');
      if (!r) {
        r = this.addNode('dir:.', 'root', 'PROJECT', '.', this.root);
        r.pos.set(0, 1.5, -6.5);
        this.link(this.root, r, 6.5, 0.03);
      }
      return r;
    }
    const id = 'dir:' + clean;
    const existing = this.nodes.get(id);
    if (existing) return existing;
    const idx = clean.lastIndexOf('/');
    const parent = this.ensureDir(idx >= 0 ? clean.slice(0, idx) : '.');
    const name = idx >= 0 ? clean.slice(idx + 1) : clean;
    const n = this.addNode(id, 'dir', name + '/', clean, parent);
    this.link(parent, n, 2.6, 0.06);
    return n;
  }

  private ensureFile(rel: string, detail: string): GNode {
    const id = 'file:' + rel;
    const existing = this.nodes.get(id);
    if (existing) return existing;
    const idx = rel.lastIndexOf('/');
    const parent = this.ensureDir(idx >= 0 ? rel.slice(0, idx) : '.');
    const n = this.addNode(id, 'file', idx >= 0 ? rel.slice(idx + 1) : rel, detail || rel, parent);
    this.link(parent, n, 1.5, 0.08);
    return n;
  }

  /** Get or create the node a tool call is aimed at. */
  ensureTarget(t: ToolTarget): GNode {
    switch (t.kind) {
      case 'file':
        return this.ensureFile(t.key, t.detail ?? t.key);
      case 'dir':
        return this.ensureDir(t.key);
      case 'command': {
        const hub = this.ensureHub('hub:shell');
        const id = 'cmd:' + t.key;
        let n = this.nodes.get(id);
        if (!n) {
          n = this.addNode(id, 'command', t.label, t.detail ?? t.label, hub);
          this.link(hub, n, 1.7, 0.08);
          this.commandOrder.push(id);
          while (this.commandOrder.length > MAX_COMMANDS) this.removeNode(this.commandOrder.shift()!);
        }
        return n;
      }
      case 'web': {
        const hub = this.ensureHub('hub:net');
        const id = t.key;
        let n = this.nodes.get(id);
        if (!n) {
          n = this.addNode(id, 'web', t.label, t.detail ?? t.label, hub);
          this.link(hub, n, 1.9, 0.07);
        }
        return n;
      }
      case 'mcp': {
        const hub = this.ensureHub('hub:mcp');
        let n = this.nodes.get(t.key);
        if (!n) {
          n = this.addNode(t.key, 'mcp', t.label, t.detail ?? t.label, hub);
          this.link(hub, n, 1.9, 0.07);
        }
        return n;
      }
      case 'agent':
        return this.root;
      default: {
        if (t.key === 'plan') return this.root;
        const hub = this.ensureHub('hub:tools');
        let n = this.nodes.get(t.key);
        if (!n) {
          n = this.addNode(t.key, 'other', t.label, t.detail ?? t.label, hub);
          this.link(hub, n, 1.7, 0.07);
        }
        return n;
      }
    }
  }

  /** Files discovered by Glob/Grep output show up dimmed until touched. */
  addSeenFile(rel: string): void {
    if (this.nodes.has('file:' + rel) || this.nodes.size > 900) return;
    const n = this.ensureFile(rel, rel);
    n.seen = true;
    n.heat = 0.25;
  }

  // ---------------------------------------------------------------- effects

  record(node: GNode, rec: ActionRecord): void {
    node.history.unshift(rec);
    if (node.history.length > 30) node.history.pop();
    node.counts[rec.op] = (node.counts[rec.op] ?? 0) + 1;
    node.seen = false;
    node.lastActive = this.clock;
  }

  pulse(from: GNode, to: GNode, colorHex: number, opts: { dur?: number; onArrive?: () => void; width?: number } = {}): void {
    if (from === to) {
      to.heat = 1;
      to.flash.setHex(colorHex);
      from.core?.kick(0.5);
      opts.onArrive?.();
      return;
    }
    const color = new THREE.Color(colorHex);
    const curve = new THREE.QuadraticBezierCurve3(from.pos.clone(), new THREE.Vector3(), to.pos.clone());
    const pts = curve.getPoints(48);
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
    line.frustumCulled = false;
    const head = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    head.scale.setScalar(opts.width ?? 0.9);
    this.group.add(line, head);
    from.core?.kick(0.35);
    this.pulses.push({ line, head, curve, from, to, t: 0, dur: opts.dur ?? 0.75, onArrive: opts.onArrive, color });
  }

  shock(node: GNode, colorHex: number, max = 2.6): void {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTexture(), color: colorHex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.position.copy(node.pos);
    s.scale.setScalar(0.1);
    this.group.add(s);
    this.shocks.push({ sprite: s, t: 0, dur: 0.9, max });
  }

  flash(node: GNode, colorHex: number): void {
    node.heat = 1;
    node.flash.setHex(colorHex);
    node.lastActive = this.clock;
  }

  lock(toolId: string, node: GNode, colorHex: number): void {
    if (node.kind === 'agent') return;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: lockTexture(), color: colorHex, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    sprite.scale.setScalar(node.kind === 'file' ? 1.0 : 1.4);
    this.group.add(sprite);
    this.locks.set(toolId, { sprite, node, color: new THREE.Color(colorHex) });
  }

  unlock(toolId: string): void {
    const l = this.locks.get(toolId);
    if (!l) return;
    this.group.remove(l.sprite);
    l.sprite.material.dispose();
    this.locks.delete(toolId);
  }

  select(n: GNode | null): void {
    this.selected = n;
  }

  reset(): void {
    for (const id of [...this.nodes.keys()]) if (id !== 'agent:root') this.removeNode(id);
    for (const l of this.locks.keys()) this.unlock(l);
    this.links = [];
    this.commandOrder = [];
    this.root.core?.setState('idle');
  }

  // ---------------------------------------------------------------- simulation

  private simulate(dt: number): void {
    const arr = [...this.nodes.values()];
    const n = arr.length;
    const step = Math.min(dt, 1 / 30) * 60;
    const a = Math.max(this.alpha, 0.08);
    const tmp = new THREE.Vector3();

    for (let i = 0; i < n; i++) {
      const ni = arr[i];
      for (let j = i + 1; j < n; j++) {
        const nj = arr[j];
        tmp.subVectors(ni.pos, nj.pos);
        let d2 = tmp.lengthSq();
        if (d2 > 160) continue;
        if (d2 < 0.01) {
          tmp.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
          d2 = 0.01;
        }
        const big = (ni.kind === 'agent' && !ni.fixed) || (nj.kind === 'agent' && !nj.fixed) ? 3 : 1;
        const f = (0.9 * big * a) / d2;
        tmp.normalize().multiplyScalar(f * step * 0.05);
        ni.vel.add(tmp);
        nj.vel.sub(tmp);
      }
    }
    for (const l of this.links) {
      tmp.subVectors(l.b.pos, l.a.pos);
      const d = tmp.length() || 0.001;
      const f = (d - l.rest) * l.k * a * step * 0.05;
      tmp.multiplyScalar(f / d);
      l.a.vel.add(tmp);
      l.b.vel.sub(tmp);
    }
    for (const nd of arr) {
      if (nd.fixed) {
        nd.vel.set(0, 0, 0);
        continue;
      }
      // gentle pull toward the centre and toward a flattened disc (holo-table look)
      nd.vel.addScaledVector(nd.pos, -0.0006 * step);
      nd.vel.y -= nd.pos.y * 0.0025 * step;
      nd.vel.multiplyScalar(0.86);
      if (nd.vel.lengthSq() > 1) nd.vel.setLength(1);
      nd.pos.addScaledVector(nd.vel, step * 0.6);
      nd.obj.position.copy(nd.pos);
    }
    this.alpha = Math.max(0, this.alpha - dt * 0.12);
  }

  // ---------------------------------------------------------------- frame

  update(dt: number, t: number, camera: THREE.Camera): void {
    this.clock = t;
    this.simulate(dt);

    // nodes
    for (const nd of this.nodes.values()) {
      nd.heat = Math.max(nd.seen ? 0.12 : 0, nd.heat - dt * 0.55);
      if (nd.core) {
        nd.core.update(dt, t);
      } else if (nd.mat) {
        const c = nd.mat.color;
        const base = nd.written ? TMP_WRITTEN : nd.base;
        c.copy(base).multiplyScalar(nd.seen ? 0.35 : 0.8).lerp(nd.flash, nd.heat * 0.85);
        if (nd.error && nd.heat < 0.05) c.lerp(TMP_ERROR, 0.6);
        if (nd.halo) {
          const hm = nd.halo.material as THREE.SpriteMaterial;
          hm.opacity = nd.heat * 0.9 + (nd.written ? 0.18 : 0) + (nd.kind === 'hub' || nd.kind === 'root' ? 0.25 : 0);
          hm.color.copy(nd.heat > 0.05 ? nd.flash : nd.written ? TMP_WRITTEN : nd.base);
        }
        nd.obj.rotation.y += dt * (nd.kind === 'hub' ? 0.6 : 0.3 + nd.heat * 3);
        if (nd.kind === 'hub') nd.obj.lookAt(camera.position);
      }
      // labels
      const want =
        nd.kind === 'agent' ||
        nd.kind === 'hub' ||
        nd.kind === 'root' ||
        this.showAllLabels ||
        nd === this.hovered ||
        nd === this.selected ||
        (!nd.seen && t - nd.lastActive < 9) ||
        (nd.kind === 'dir' && !nd.seen);
      if (want !== nd.labelShown) {
        nd.labelShown = want;
        nd.labelEl.classList.toggle('hidden', !want);
      }
      nd.labelEl.classList.toggle('hot', nd.heat > 0.4);
    }

    // links
    let i = 0;
    for (const l of this.links) {
      if (i >= MAX_LINKS) break;
      const o = i * 6;
      this.linkPos[o] = l.a.pos.x;
      this.linkPos[o + 1] = l.a.pos.y;
      this.linkPos[o + 2] = l.a.pos.z;
      this.linkPos[o + 3] = l.b.pos.x;
      this.linkPos[o + 4] = l.b.pos.y;
      this.linkPos[o + 5] = l.b.pos.z;
      const ha = 0.12 + l.a.heat * 0.6 - (l.a.seen ? 0.05 : 0);
      const hb = 0.12 + l.b.heat * 0.6 - (l.b.seen ? 0.06 : 0);
      this.linkCol[o] = 0.25 * ha;
      this.linkCol[o + 1] = 0.85 * ha;
      this.linkCol[o + 2] = 1.0 * ha;
      this.linkCol[o + 3] = 0.25 * hb;
      this.linkCol[o + 4] = 0.85 * hb;
      this.linkCol[o + 5] = 1.0 * hb;
      i++;
    }
    this.linkGeo.setDrawRange(0, i * 2);
    (this.linkGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.linkGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    // pulses
    for (let p = this.pulses.length - 1; p >= 0; p--) {
      const pu = this.pulses[p];
      pu.t += dt / pu.dur;
      // follow moving endpoints
      const mid = pu.curve.v1;
      pu.curve.v0.copy(pu.from.pos);
      pu.curve.v2.copy(pu.to.pos);
      mid.addVectors(pu.from.pos, pu.to.pos).multiplyScalar(0.5);
      mid.y += pu.from.pos.distanceTo(pu.to.pos) * 0.28;
      const pts = pu.curve.getPoints(48);
      const attr = pu.line.geometry.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < pts.length; k++) attr.setXYZ(k, pts[k].x, pts[k].y, pts[k].z);
      attr.needsUpdate = true;
      const head = Math.min(pu.t, 1);
      const tail = Math.max(0, pu.t - 0.45);
      pu.line.geometry.setDrawRange(Math.floor(tail * 48), Math.max(2, Math.ceil((head - tail) * 48) + 1));
      pu.head.position.copy(pu.curve.getPoint(head));
      if (pu.t >= 1 && pu.onArrive) {
        pu.onArrive();
        pu.onArrive = undefined;
      }
      if (pu.t >= 1.45) {
        this.group.remove(pu.line, pu.head);
        pu.line.geometry.dispose();
        (pu.line.material as THREE.Material).dispose();
        pu.head.material.dispose();
        this.pulses.splice(p, 1);
      } else if (pu.t > 1) {
        (pu.head.material as THREE.SpriteMaterial).opacity = Math.max(0, 1 - (pu.t - 1) * 3);
      }
    }

    // shockwaves
    for (let s = this.shocks.length - 1; s >= 0; s--) {
      const sh = this.shocks[s];
      sh.t += dt / sh.dur;
      sh.sprite.scale.setScalar(0.2 + sh.t * sh.max);
      sh.sprite.material.opacity = Math.max(0, 1 - sh.t);
      if (sh.t >= 1) {
        this.group.remove(sh.sprite);
        sh.sprite.material.dispose();
        this.shocks.splice(s, 1);
      }
    }

    // lock-on reticles
    for (const l of this.locks.values()) {
      l.sprite.position.copy(l.node.pos);
      l.sprite.material.rotation += dt * 2.2;
      l.sprite.material.opacity = 0.6 + Math.sin(t * 8) * 0.3;
    }

    // selection reticle
    const sel = this.selected;
    this.selectRing.visible = Boolean(sel);
    if (sel) {
      this.selectRing.position.copy(sel.pos);
      this.selectRing.material.rotation -= dt * 0.8;
      this.selectRing.scale.setScalar(sel.kind === 'agent' ? (sel.core!.scale > 0.5 ? 6 : 2.6) : 1.7);
    }
  }

  pickables(): THREE.Object3D[] {
    return [...this.nodes.values()].map((n) => n.pick);
  }

  stats(): { files: number; written: number; dirs: number; commands: number; agents: number } {
    let files = 0,
      written = 0,
      dirs = 0,
      commands = 0,
      agents = 0;
    for (const n of this.nodes.values()) {
      if (n.kind === 'file' && !n.seen) files++;
      if (n.written) written++;
      if (n.kind === 'dir') dirs++;
      if (n.kind === 'command') commands++;
      if (n.kind === 'agent') agents++;
    }
    return { files, written, dirs, commands, agents: agents - 1 };
  }
}

const TMP_WRITTEN = new THREE.Color(0xffa53d);
const TMP_ERROR = new THREE.Color(0xff4d5e);

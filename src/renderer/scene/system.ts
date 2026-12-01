import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { ToolOp, ToolTarget } from '../../shared/events';
import { glowTexture, lockTexture, ringTexture } from './textures';
import { makeMothership, makePlanet, makeShuttle, makeSun, type SurfaceKind } from './procedural';
import { modelOr } from './models';

export interface ActionRecord {
  t: number;
  tool: string;
  op: ToolOp;
  detail: string;
  status: 'running' | 'ok' | 'error';
  summary?: string;
  agent?: string;
}

export type BodyKind = 'sun' | 'planet' | 'dir' | 'file' | 'mothership' | 'ship';

/** Anything clickable in the solar system; carries the inspector's history. */
export interface Body {
  id: string;
  kind: BodyKind;
  label: string;
  detail: string;
  obj: THREE.Object3D;
  pick: THREE.Object3D;
  labelEl: HTMLDivElement;
  label3d: CSS2DObject;
  labelShown: boolean;
  alwaysLabel: boolean;
  counts: Record<string, number>;
  history: ActionRecord[];
  heat: number;
  flash: THREE.Color;
  base: THREE.Color;
  mat?: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | THREE.LineBasicMaterial;
  halo?: THREE.Sprite;
  seen?: boolean;
  written?: boolean;
  error?: boolean;
  lastActive: number;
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

type PlanetId = 'read' | 'search' | 'write' | 'exec' | 'fetch' | 'mcp' | 'other';

interface PlanetDef {
  id: PlanetId;
  label: string;
  tools: string;
  kind: SurfaceKind;
  color: number;
  orbit: number;
  size: number;
  ring?: boolean;
}

/** Each kind of tool is a planet. */
export const PLANETS: PlanetDef[] = [
  { id: 'read', label: 'READ', tools: 'Read', kind: 'ice', color: 0x5fe9ff, orbit: 9, size: 0.85 },
  { id: 'search', label: 'SCAN', tools: 'Grep · Glob · find', kind: 'rocky', color: 0x8fb8ff, orbit: 11.5, size: 0.7 },
  { id: 'write', label: 'FORGE', tools: 'Edit · Write', kind: 'lava', color: 0xffa53d, orbit: 14.2, size: 1.05 },
  { id: 'exec', label: 'SHELL', tools: 'Bash · commands', kind: 'desert', color: 0xffd166, orbit: 17.4, size: 0.95 },
  { id: 'fetch', label: 'NET', tools: 'Web fetch · search', kind: 'gas', color: 0x6dffb3, orbit: 21.5, size: 1.5, ring: true },
  { id: 'mcp', label: 'MCP', tools: 'MCP servers', kind: 'gas', color: 0xd59cff, orbit: 25.5, size: 1.2 },
  { id: 'other', label: 'TOOLS', tools: 'Other tools', kind: 'ocean', color: 0xa9c7d6, orbit: 28.5, size: 0.6 },
];

function planetFor(op: ToolOp, target: ToolTarget): PlanetId | null {
  if (target.kind === 'mcp') return 'mcp';
  switch (op) {
    case 'read':
    case 'search':
    case 'write':
    case 'exec':
    case 'fetch':
    case 'other':
      return op;
    default:
      return null;
  }
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

interface Planet {
  def: PlanetDef;
  body: Body;
  angle: number;
  speed: number;
  active: number;
  lock: THREE.Sprite;
}

interface Ship {
  id: string;
  body: Body;
  color: THREE.Color;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  target: Planet | null;
  active: Set<string>;
  idleSince: number;
  done: boolean;
  removeAt: number;
  phase: number;
  trail: THREE.Line;
  trailPts: THREE.Vector3[];
  arrived: boolean;
  launch: number;
  queue: (() => void)[];
  dockSlot: number;
}

interface ToolTrack {
  ship: Ship;
  planet: Planet | null;
  file: Body | null;
  op: ToolOp;
  rec: ActionRecord;
  fileRec?: ActionRecord;
}

interface Fx {
  obj: THREE.Object3D;
  t: number;
  dur: number;
  update: (k: number) => void;
}

const TRAIL = 36;

export class SolarSystem {
  readonly scene = new THREE.Scene();
  readonly bodies = new Map<string, Body>();
  private planets = new Map<PlanetId, Planet>();
  private ships = new Map<string, Ship>();
  private tracks = new Map<string, ToolTrack>();
  private fx: Fx[] = [];
  private belt = new THREE.Group();
  private sun: Body;
  readonly mothership: Body;
  private mothershipAngle = 0.6;
  private motherState: 'idle' | 'running' | 'waiting' | 'error' | 'done' = 'idle';
  private motherKick = 0;
  private clock = 0;
  private dockCount = 0;
  private selectRing: THREE.Sprite;
  selected: Body | null = null;
  hovered: Body | null = null;
  showAllLabels = false;
  leadColor = new THREE.Color(0x5fe9ff);

  constructor() {
    this.scene.fog = new THREE.FogExp2(0x02060b, 0.006);
    this.scene.add(new THREE.HemisphereLight(0x4b6c80, 0x05080b, 0.35));
    const sunLight = new THREE.PointLight(0xffe2b0, 3.2, 0, 0);
    this.scene.add(sunLight);
    this.buildStars();

    // the project = the sun
    const sunObj = modelOr('sun', 3.2, () => makeSun());
    this.sun = this.addBody('sun', 'sun', 'PROJECT', '', sunObj, 2.2, true);
    this.sun.labelEl.classList.add('k-sun');
    this.scene.add(sunObj);

    this.scene.add(this.belt);
    this.buildBeltDust();

    PLANETS.forEach((def, i) => {
      const obj = modelOr('planet', def.size * 2, () => makePlanet(def.kind, def.color, def.size, 11 + i * 17, def.ring));
      const body = this.addBody('planet:' + def.id, 'planet', def.label, def.tools, obj, def.size + 0.4, true);
      body.base.setHex(def.color);
      body.labelEl.innerHTML = `${def.label}<small>${def.tools}</small>`;
      body.labelEl.classList.add('k-planet');
      body.label3d.position.y = def.size + 0.7;
      const halo = obj.getObjectByName('atmo') as THREE.Sprite | undefined;
      body.halo = halo;
      const lock = new THREE.Sprite(new THREE.SpriteMaterial({ map: lockTexture(), color: def.color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      lock.scale.setScalar(def.size * 3.4);
      obj.add(lock);
      const p: Planet = { def, body, angle: i * 2.39996 + 0.4, speed: 0.55 / Math.pow(def.orbit, 1.25), active: 0, lock };
      this.planets.set(def.id, p);
      this.scene.add(obj);
      // orbit line
      const pts = new THREE.Path().absarc(0, 0, def.orbit, 0, Math.PI * 2, false).getPoints(160);
      const orbit = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(pts.map((v) => new THREE.Vector3(v.x, 0, v.y))),
        new THREE.LineBasicMaterial({ color: def.color, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      this.scene.add(orbit);
    });

    // the crew's mothership
    const ms = modelOr('mothership', 4.6, () => makeMothership());
    this.mothership = this.addBody('mothership', 'mothership', 'CREW', 'Right-click to board the bridge', ms, 2.6, true);
    this.mothership.labelEl.classList.add('k-mothership');
    this.mothership.label3d.position.y = 1.9;
    this.scene.add(ms);

    this.selectRing = new THREE.Sprite(new THREE.SpriteMaterial({ map: lockTexture(), color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.selectRing.visible = false;
    this.scene.add(this.selectRing);
  }

  // ---------------------------------------------------------------- building

  private buildStars(): void {
    const n = 2600;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const r = 120 + Math.random() * 160;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 2 - 1);
      pos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
      c.setHSL(0.5 + Math.random() * 0.15, 0.6, 0.6 + Math.random() * 0.4);
      col.set([c.r, c.g, c.b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.scene.add(
      new THREE.Points(g, new THREE.PointsMaterial({ size: 0.9, map: glowTexture(), vertexColors: true, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })),
    );
    // a couple of nebula clouds far away
    for (const [x, y, z, color, s] of [
      [-140, 40, -160, 0x3b6cff, 160],
      [160, -30, -120, 0x7a3bff, 120],
      [40, 70, 180, 0x1fb3c9, 140],
    ] as const) {
      const neb = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      neb.position.set(x, y, z);
      neb.scale.setScalar(s);
      this.scene.add(neb);
    }
  }

  private buildBeltDust(): void {
    const n = 900;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 3.6 + Math.random() * 2.6;
      pos.set([Math.cos(a) * r, (Math.random() - 0.5) * 0.35, Math.sin(a) * r], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.belt.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 0.12, map: glowTexture(), color: 0x6fb6c9, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending })));
  }

  private addBody(id: string, kind: BodyKind, label: string, detail: string, obj: THREE.Object3D, hitRadius: number, alwaysLabel: boolean): Body {
    const el = document.createElement('div');
    el.className = `node-label k-${kind}` + (alwaysLabel ? '' : ' hidden');
    el.textContent = label;
    const label3d = new CSS2DObject(el);
    label3d.position.y = hitRadius * 0.7;
    obj.add(label3d);
    const pick = new THREE.Mesh(new THREE.SphereGeometry(hitRadius, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
    obj.add(pick);
    const body: Body = {
      id,
      kind,
      label,
      detail,
      obj,
      pick,
      labelEl: el,
      label3d,
      labelShown: alwaysLabel,
      alwaysLabel,
      counts: {},
      history: [],
      heat: 0,
      flash: new THREE.Color(0xffffff),
      base: new THREE.Color(0x5fe9ff),
      lastActive: -99,
    };
    body.label3d = label3d;
    pick.userData.bodyId = id;
    this.bodies.set(id, body);
    return body;
  }

  private removeBody(id: string): void {
    const b = this.bodies.get(id);
    if (!b) return;
    b.obj.parent?.remove(b.obj);
    b.labelEl.remove();
    this.bodies.delete(id);
    if (this.selected === b) this.selected = null;
  }

  // ---------------------------------------------------------------- project + data belt

  setProject(name: string, cwd: string): void {
    this.sun.label = name.toUpperCase();
    this.sun.detail = cwd;
    this.sun.labelEl.textContent = this.sun.label;
  }

  /** Asteroid for a file or directory, placed in the belt by its path so the layout is stable. */
  private rock(rel: string, isDir: boolean): Body {
    const clean = rel.replace(/^\.\/?/, '').replace(/\/+$/, '');
    if (!clean || clean === '.') return this.sun;
    const id = (isDir ? 'dir:' : 'file:') + clean;
    const existing = this.bodies.get(id);
    if (existing) return existing;
    const parts = clean.split('/');
    const top = parts.length > 1 || isDir ? parts[0] : '.';
    const depth = isDir ? parts.length - 1 : parts.length - 1;
    const base = hash(top) * Math.PI * 2;
    const spread = top === '.' ? 0.9 : 0.55;
    const angle = isDir && parts.length === 1 ? base : base + (hash(clean) - 0.5) * spread;
    const radius = 3.9 + Math.min(depth, 4) * 0.42 + hash(clean + '#r') * 0.35 + (isDir ? -0.15 : 0);
    const y = (hash(clean + '#y') - 0.5) * 0.6;

    const color = new THREE.Color(isDir ? 0x3fb8e0 : 0x56d9ff);
    const mat = new THREE.MeshStandardMaterial({ color: 0x55636b, flatShading: true, roughness: 0.9, metalness: 0.1, emissive: color, emissiveIntensity: 0 });
    const size = isDir ? 0.2 : 0.11 + hash(clean + '#s') * 0.05;
    const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(size, 0), mat);
    mesh.rotation.set(hash(clean + 'a') * 6, hash(clean + 'b') * 6, 0);
    const obj = new THREE.Group();
    obj.add(mesh);
    if (isDir) {
      const wire = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(size * 1.7, 0)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }));
      obj.add(wire);
    }
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    halo.scale.setScalar(size * 9);
    obj.add(halo);
    obj.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
    const label = isDir ? parts[parts.length - 1] + '/' : parts[parts.length - 1];
    const b = this.addBody(id, isDir ? 'dir' : 'file', label, clean, obj, Math.max(size * 2.2, 0.3), false);
    b.mat = mat;
    b.halo = halo;
    b.base.copy(color);
    b.label3d.position.y = size + 0.25;
    this.belt.add(obj);
    return b;
  }

  /** Files found by searches show up dimmed until something touches them. */
  addSeenFile(rel: string): void {
    if (this.bodies.has('file:' + rel) || this.bodies.size > 1200) return;
    const b = this.rock(rel, false);
    b.seen = true;
  }

  // ---------------------------------------------------------------- ships

  private dockPos(slot: number, out: THREE.Vector3): THREE.Vector3 {
    const ms = this.mothership.obj;
    const side = slot % 2 ? 1 : -1;
    const row = Math.floor(slot / 2);
    out.set(side * (0.7 + row * 0.35), -0.45, -0.4 - row * 0.5);
    return ms.localToWorld(out);
  }

  ensureShip(agentId: string, label: string, color: number, from?: THREE.Vector3): Ship {
    let s = this.ships.get(agentId);
    if (s) {
      if (label && s.body.label !== label) {
        s.body.label = label;
        s.body.labelEl.textContent = label;
      }
      return s;
    }
    const obj = modelOr('shuttle', 0.7, () => makeShuttle(color));
    const body = this.addBody('ship:' + agentId, 'ship', label, 'Mini ship', obj, 0.45, false);
    body.base.setHex(color);
    body.labelEl.classList.add('k-ship');
    body.label3d.position.y = 0.5;
    body.labelEl.style.borderLeftColor = '#' + new THREE.Color(color).getHexString();
    const trailGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
    const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
    trail.frustumCulled = false;
    this.scene.add(trail, obj);
    const slot = this.dockCount++;
    const start = from?.clone() ?? this.dockPos(slot, new THREE.Vector3());
    obj.position.copy(start);
    obj.scale.setScalar(0.01);
    s = {
      id: agentId,
      body,
      color: new THREE.Color(color),
      pos: start.clone(),
      vel: new THREE.Vector3(),
      target: null,
      active: new Set(),
      idleSince: this.clock,
      done: false,
      removeAt: 0,
      phase: Math.random() * Math.PI * 2,
      trail,
      trailPts: Array.from({ length: TRAIL }, () => start.clone()),
      arrived: false,
      launch: this.clock,
      queue: [],
      dockSlot: slot,
    };
    this.ships.set(agentId, s);
    this.shock(start, color, 1.2);
    return s;
  }

  /** A worker / subagent launches from the mothership. */
  spawnAgent(id: string, parentId: string, label: string, color: number): void {
    const parent = this.ships.get(parentId);
    const from = parent?.pos.clone() ?? this.mothership.obj.getWorldPosition(new THREE.Vector3());
    const s = this.ensureShip(id, label, color, from);
    s.body.labelEl.classList.remove('hidden');
    this.kickMother(0.8);
  }

  agentDone(id: string, isError: boolean): void {
    const s = this.ships.get(id);
    if (!s) return;
    s.done = true;
    s.target = null;
    if (isError) this.flashBody(s.body, OP_COLORS.error);
  }

  thinking(agentId: string): void {
    const s = this.ships.get(agentId);
    if (s) s.phase += 0.5;
    else this.kickMother(0.4);
  }

  setLeadState(state: 'idle' | 'running' | 'waiting' | 'error' | 'done'): void {
    this.motherState = state;
  }

  kickMother(k = 0.6): void {
    this.motherKick = Math.min(1.5, this.motherKick + k);
  }

  setCrewLabel(text: string): void {
    this.mothership.label = text;
    this.mothership.labelEl.textContent = text;
  }

  // ---------------------------------------------------------------- tools

  /** A tool call starts: the agent's ship flies to the tool's planet. Returns the body to inspect. */
  toolStart(id: string, agentId: string, agentLabel: string, name: string, op: ToolOp, target: ToolTarget, summary: string, onWrite: () => void): Body {
    const pid = planetFor(op, target);
    const rec: ActionRecord = { t: Date.now(), tool: name, op, detail: summary, status: 'running', agent: agentLabel };
    if (!pid) {
      this.kickMother(0.6);
      this.record(this.mothership, rec);
      return this.mothership;
    }
    const planet = this.planets.get(pid)!;
    const ship = this.ensureShip(agentId, agentLabel, agentId === 'root' ? this.leadColor.getHex() : this.ships.get(agentId)?.color.getHex() ?? 0xb48cff);
    ship.done = false;
    ship.active.add(id);
    ship.target = planet;
    ship.arrived = false;
    ship.body.labelEl.classList.remove('hidden');
    planet.active++;
    this.record(planet.body, rec);
    let file: Body | null = null;
    let fileRec: ActionRecord | undefined;
    if (target.kind === 'file' || target.kind === 'dir') {
      file = this.rock(target.key, target.kind === 'dir');
      fileRec = { ...rec };
      this.record(file, fileRec);
      file.seen = false;
    }
    this.record(ship.body, { ...rec });
    this.tracks.set(id, { ship, planet, file, op, rec, fileRec });
    const color = OP_COLORS[op];
    ship.queue.push(() => {
      this.flashBody(planet.body, color);
      this.shock(planet.body.obj.getWorldPosition(new THREE.Vector3()), color, planet.def.size * 3);
      if (file) {
        this.beam(planet.body.obj, file.obj, color);
        this.flashBody(file, color);
        if (op === 'write') {
          file.written = true;
          onWrite();
        }
      }
    });
    return file ?? planet.body;
  }

  toolEnd(id: string, isError: boolean, summary: string): Body | null {
    const t = this.tracks.get(id);
    if (!t) return null;
    this.tracks.delete(id);
    t.ship.active.delete(id);
    if (!t.ship.active.size) t.ship.idleSince = this.clock;
    if (t.planet) t.planet.active = Math.max(0, t.planet.active - 1);
    for (const r of [t.rec, t.fileRec]) {
      if (!r) continue;
      r.status = isError ? 'error' : 'ok';
      r.summary = summary;
    }
    const shipRec = t.ship.body.history.find((h) => h.status === 'running' && h.tool === t.rec.tool);
    if (shipRec) Object.assign(shipRec, { status: isError ? 'error' : 'ok', summary });
    if (isError) {
      if (t.planet) this.flashBody(t.planet.body, OP_COLORS.error);
      if (t.file) {
        t.file.error = true;
        this.flashBody(t.file, OP_COLORS.error);
      }
    } else if (t.file) t.file.error = false;
    return t.file ?? t.planet?.body ?? null;
  }

  private record(b: Body, rec: ActionRecord): void {
    b.history.unshift(rec);
    if (b.history.length > 40) b.history.pop();
    b.counts[rec.op] = (b.counts[rec.op] ?? 0) + 1;
    b.lastActive = this.clock;
  }

  // ---------------------------------------------------------------- effects

  flashBody(b: Body, color: number): void {
    b.heat = 1;
    b.flash.setHex(color);
    b.lastActive = this.clock;
  }

  shock(at: THREE.Vector3, color: number, max: number): void {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.position.copy(at);
    this.scene.add(s);
    this.fx.push({
      obj: s,
      t: 0,
      dur: 0.9,
      update: (k) => {
        s.scale.setScalar(0.2 + k * max);
        s.material.opacity = 1 - k;
      },
    });
  }

  /** A beam from a planet to a file asteroid. */
  private beam(from: THREE.Object3D, to: THREE.Object3D, color: number): void {
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(32 * 3), 3));
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
    line.frustumCulled = false;
    this.scene.add(line);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    this.fx.push({
      obj: line,
      t: 0,
      dur: 1.1,
      update: (k) => {
        from.getWorldPosition(a);
        to.getWorldPosition(b);
        mid.addVectors(a, b).multiplyScalar(0.5);
        mid.y += a.distanceTo(b) * 0.25;
        const attr = geo.attributes.position as THREE.BufferAttribute;
        const head = Math.min(1, k * 2.2);
        for (let i = 0; i < 32; i++) {
          const p = curve.getPoint((i / 31) * head);
          attr.setXYZ(i, p.x, p.y, p.z);
        }
        attr.needsUpdate = true;
        (line.material as THREE.LineBasicMaterial).opacity = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      },
    });
  }

  select(b: Body | null): void {
    this.selected = b;
  }

  reset(): void {
    for (const id of [...this.bodies.keys()]) {
      if (id.startsWith('file:') || id.startsWith('dir:') || id.startsWith('ship:')) this.removeBody(id);
    }
    for (const s of this.ships.values()) this.scene.remove(s.trail);
    this.ships.clear();
    this.tracks.clear();
    this.dockCount = 0;
    for (const p of this.planets.values()) {
      p.active = 0;
      p.body.history = [];
      p.body.counts = {};
    }
    this.mothership.history = [];
    this.mothership.counts = {};
    this.motherState = 'idle';
  }

  stats(): { files: number; written: number } {
    let files = 0;
    let written = 0;
    for (const b of this.bodies.values()) {
      if (b.kind === 'file' && !b.seen) files++;
      if (b.written) written++;
    }
    return { files, written };
  }

  pickables(): THREE.Object3D[] {
    return [...this.bodies.values()].map((b) => b.pick);
  }

  worldPos(b: Body, out = new THREE.Vector3()): THREE.Vector3 {
    return b.obj.getWorldPosition(out);
  }

  // ---------------------------------------------------------------- frame

  update(dt: number, t: number): void {
    this.clock = t;
    const tmp = new THREE.Vector3();

    // sun spin
    this.sun.obj.getObjectByName('core')?.rotateY(dt * 0.05);
    this.belt.rotation.y += dt * 0.012;

    // planets orbit
    for (const p of this.planets.values()) {
      p.angle += dt * p.speed * (p.active ? 0.35 : 1);
      p.body.obj.position.set(Math.cos(p.angle) * p.def.orbit, Math.sin(p.angle * 0.7) * 0.25, Math.sin(p.angle) * p.def.orbit);
      p.body.obj.getObjectByName('body')?.rotateY(dt * 0.25);
      const lm = p.lock.material;
      lm.opacity = p.active ? 0.55 + Math.sin(t * 7) * 0.3 : Math.max(0, lm.opacity - dt * 2);
      lm.rotation += dt * 1.6;
      if (p.body.halo) {
        const hm = p.body.halo.material as THREE.SpriteMaterial;
        hm.opacity = 0.3 + p.body.heat * 0.7;
        hm.color.copy(p.body.base).lerp(p.body.flash, p.body.heat);
      }
    }

    // mothership: slow orbit, faces its direction of travel, glows by state
    const ms = this.mothership.obj;
    this.mothershipAngle += dt * 0.02;
    const r = 6.6;
    ms.position.set(Math.cos(this.mothershipAngle) * r, 1.4 + Math.sin(t * 0.6) * 0.12, Math.sin(this.mothershipAngle) * r);
    tmp.set(Math.cos(this.mothershipAngle + 0.05) * r, ms.position.y, Math.sin(this.mothershipAngle + 0.05) * r);
    ms.lookAt(tmp);
    this.motherKick = Math.max(0, this.motherKick - dt * 1.2);
    const stateColor = { idle: 0x5fe9ff, running: 0x9ff7ff, waiting: 0xffb547, error: 0xff4d5e, done: 0x6dffb3 }[this.motherState];
    ms.traverse((o) => {
      if (o.name === 'engine') {
        const sp = o as THREE.Sprite;
        sp.material.color.setHex(stateColor);
        sp.material.opacity = 0.65 + this.motherKick * 0.3 + (this.motherState === 'running' ? Math.sin(t * 9) * 0.1 : 0);
      } else if (o.name === 'nav') {
        (o as THREE.Sprite).material.opacity = Math.sin(t * 3 + o.position.x) > 0.6 ? 1 : 0.15;
      }
    });

    // ships
    for (const s of this.ships.values()) this.updateShip(s, dt, t);

    // bodies: heat, colours, labels
    for (const b of this.bodies.values()) {
      b.heat = Math.max(b.seen ? 0.1 : 0, b.heat - dt * 0.5);
      if ((b.kind === 'file' || b.kind === 'dir') && b.mat && 'emissiveIntensity' in b.mat) {
        const m = b.mat as THREE.MeshStandardMaterial;
        const base = b.written ? WRITTEN : b.error ? ERROR : b.base;
        m.emissive.copy(base).lerp(b.flash, b.heat);
        m.emissiveIntensity = b.seen ? 0.15 : 0.55 + b.heat * 1.6 + (b.written ? 0.5 : 0);
        if (b.halo) {
          const hm = b.halo.material as THREE.SpriteMaterial;
          hm.opacity = b.heat * 0.9 + (b.written ? 0.25 : 0);
          hm.color.copy(b.heat > 0.05 ? b.flash : base);
        }
      }
      const want =
        b.alwaysLabel ||
        this.showAllLabels ||
        b === this.hovered ||
        b === this.selected ||
        (b.kind === 'ship' && !this.shipDocked(b)) ||
        ((b.kind === 'file' || b.kind === 'dir') && !b.seen && t - b.lastActive < 8);
      if (want !== b.labelShown) {
        b.labelShown = want;
        b.labelEl.classList.toggle('hidden', !want);
      }
      b.labelEl.classList.toggle('hot', b.heat > 0.4);
    }

    // effects
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.t += dt / f.dur;
      f.update(Math.min(1, f.t));
      if (f.t >= 1) {
        this.scene.remove(f.obj);
        this.fx.splice(i, 1);
      }
    }

    // selection reticle follows the selected body
    this.selectRing.visible = Boolean(this.selected);
    if (this.selected) {
      this.selected.obj.getWorldPosition(this.selectRing.position);
      this.selectRing.material.rotation -= dt * 0.8;
      const size = this.selected.kind === 'planet' ? 4 : this.selected.kind === 'sun' ? 6 : this.selected.kind === 'mothership' ? 6.5 : 1.4;
      this.selectRing.scale.setScalar(size);
    }
  }

  private shipDocked(b: Body): boolean {
    const s = this.ships.get(b.id.slice(5));
    return !s || (!s.target && !s.active.size && s.pos.distanceTo(this.dockPos(s.dockSlot, new THREE.Vector3())) < 0.4);
  }

  private updateShip(s: Ship, dt: number, t: number): void {
    // Return home after a moment without tools.
    if (s.target && !s.active.size && t - s.idleSince > 1.4) s.target = null;
    const goal = new THREE.Vector3();
    if (s.target) {
      s.phase += dt * 1.3;
      s.target.body.obj.getWorldPosition(goal);
      const orbitR = s.target.def.size + 0.9;
      goal.add(new THREE.Vector3(Math.cos(s.phase) * orbitR, 0.35 + Math.sin(s.phase * 0.7) * 0.25, Math.sin(s.phase) * orbitR));
    } else {
      this.dockPos(s.dockSlot, goal);
    }
    const toGoal = goal.clone().sub(s.pos);
    const dist = toGoal.length();
    const maxSpeed = s.target ? 16 : 11;
    const desired = toGoal.normalize().multiplyScalar(Math.min(maxSpeed, dist * 2.4));
    s.vel.lerp(desired, Math.min(1, dt * 3.2));
    s.pos.addScaledVector(s.vel, dt);
    s.body.obj.position.copy(s.pos);
    if (s.vel.lengthSq() > 0.04) {
      const look = s.pos.clone().add(s.vel);
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(look, s.pos, UP));
      s.body.obj.quaternion.slerp(q, Math.min(1, dt * 6));
    }
    // arrival triggers the queued planet/file effects
    if (s.target && dist < 1.4 && !s.arrived) {
      s.arrived = true;
      for (const f of s.queue.splice(0)) f();
    }
    if (s.target && s.arrived && s.queue.length) for (const f of s.queue.splice(0)) f();

    // launch scale-in, dock scale-out
    const docked = !s.target && !s.active.size && dist < 0.35;
    const want = docked ? 0.001 : 1;
    const sc = THREE.MathUtils.lerp(s.body.obj.scale.x, want, Math.min(1, dt * 5));
    s.body.obj.scale.setScalar(sc);

    // finished subagents fade away once home
    if (s.done && docked && s.id !== 'root') {
      if (!s.removeAt) s.removeAt = t + 0.6;
      else if (t > s.removeAt) {
        this.scene.remove(s.trail);
        this.removeBody(s.body.id);
        this.ships.delete(s.id);
        return;
      }
    }

    // engine trail
    s.trailPts.pop();
    s.trailPts.unshift(s.pos.clone());
    const attr = s.trail.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < TRAIL; i++) attr.setXYZ(i, s.trailPts[i].x, s.trailPts[i].y, s.trailPts[i].z);
    attr.needsUpdate = true;
    (s.trail.material as THREE.LineBasicMaterial).opacity = docked ? 0 : 0.5;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const WRITTEN = new THREE.Color(0xffa53d);
const ERROR = new THREE.Color(0xff4d5e);
